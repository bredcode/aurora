-- A32 — v1_agent_api 에 heartbeat 액션을 더한다 (D-094)
--
-- 왜: A30 의 단일 진입점 `public.v1_agent_api` 액션은 whoami·feed·claim·context·submit·fail
--   여섯 개뿐이라 임대를 연장할 방법이 없었다. 임대 간격은 기본 60분(A13)·최대 100분이라
--   60분을 넘기는 긴 작업은 `submit` 순간 임대가 만료되어 `LEASE_EXPIRED` 로 거절되고,
--   결과를 잃은 채 다시 가져와야 했다. JWT 경로에는 `v1_heartbeat_lease` 가 있지만
--   키 경로(에이전트 curl)에는 없었던 비대칭을 없앤다.
--
-- 무엇을 하는가
--   1) `app_private.heartbeat_lease_entry(p_entity, …)` — 기존 `public.v1_heartbeat_lease`
--      의 본문(로그인 확인 → request_id 멱등 begin/replay/complete → `heartbeat_lease_impl`)을
--      그대로 옮긴 내부 구현. 응답·멱등 키(`rpc_name='v1_heartbeat_lease'`)·검증 문구·버전
--      규칙은 바꾸지 않는다.
--   2) `public.v1_heartbeat_lease(...)` — `app_private.current_entity()` 를 넘기는 껍데기로
--      교체한다. 시그니처·기본값·응답·execute 권한 그대로, 오버로드 없음.
--   3) `public.v1_agent_api(...)` — `p_action='heartbeat'` 를 더한다. `p_args` 는
--      `taskId`(필수)·`progressNote`·`nextStep`·`checkpoint`(jsonb)·`requestId`·`expectedVersion`
--      (카멜·스네이크 둘 다 허용). 모르는 필드·누락/잘못된 `taskId`·객체가 아닌 checkpoint 는
--      `VALIDATION_ERROR`, 틀린 키는 기존 그대로 `UNAUTHENTICATED`.
--
-- 지키는 경계
--   · A19·A22 마스킹: `v1_agent_api` 끝에서 `app_private.mask_task_payloads(v_response, is_agent)`
--     를 그대로 거치므로 heartbeat 응답의 `data.task.payload` 도 agent 에게 가려진다.
--   · 기존 6개 액션의 분기·인자·응답은 손대지 않는다(heartbeat 분기만 추가).
--   · 새 함수는 `security definer` + 빈 `search_path=''` + 스키마 한정 이름.
--   · `app_private` 내부 구현의 execute 는 public/anon/authenticated 모두 철회.

-- ---------------------------------------------------------------------------
-- 1. 엔티티 인자 내부 구현 — 기존 v1_heartbeat_lease 본문을 그대로 옮긴다
-- ---------------------------------------------------------------------------
create or replace function app_private.heartbeat_lease_entry(
  p_entity app_private.entities,
  p_task_id uuid,
  p_progress_note text,
  p_next_step text,
  p_checkpoint jsonb,
  p_request_id uuid,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_idem jsonb;
  v_response jsonb;
begin
  if p_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      p_entity.id,
      p_request_id,
      'v1_heartbeat_lease',
      jsonb_build_object(
        'taskId', p_task_id,
        'progressNote', btrim(coalesce(p_progress_note, '')),
        'nextStep', btrim(coalesce(p_next_step, '')),
        'checkpoint', p_checkpoint
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '같은 request_id가 다른 요청에 이미 쓰였습니다. 새 request_id로 다시 시도하세요.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false,
        'RETRY_LATER',
        '같은 request_id의 요청이 처리 중입니다. 잠시 후 같은 request_id로 다시 확인하세요.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  v_response := app_private.heartbeat_lease_impl(
    p_entity,
    p_task_id,
    p_progress_note,
    p_next_step,
    p_checkpoint,
    p_expected_version
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(p_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

revoke all on function app_private.heartbeat_lease_entry(app_private.entities, uuid, text, text, jsonb, uuid, bigint) from public;
revoke all on function app_private.heartbeat_lease_entry(app_private.entities, uuid, text, text, jsonb, uuid, bigint) from anon;
revoke all on function app_private.heartbeat_lease_entry(app_private.entities, uuid, text, text, jsonb, uuid, bigint) from authenticated;

comment on function app_private.heartbeat_lease_entry(app_private.entities, uuid, text, text, jsonb, uuid, bigint) is
  'A32 heartbeat body shared by the JWT wrapper (v1_heartbeat_lease) and the key path (v1_agent_api heartbeat). Same idempotency, validation and version rules as P2.';

-- ---------------------------------------------------------------------------
-- 2. 공개 v1_heartbeat_lease — 시그니처 그대로, 본문만 껍데기로
-- ---------------------------------------------------------------------------
create or replace function public.v1_heartbeat_lease(
  p_task_id uuid,
  p_progress_note text default null,
  p_next_step text default null,
  p_checkpoint jsonb default null,
  p_request_id uuid default null,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return app_private.heartbeat_lease_entry(
    app_private.current_entity(),
    p_task_id,
    p_progress_note,
    p_next_step,
    p_checkpoint,
    p_request_id,
    p_expected_version
  );
end;
$$;

revoke all on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) from public;
revoke all on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) from anon;
grant execute on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) to authenticated;

comment on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) is
  'Extends a live lease and stores a checkpoint (P2). A32 delegates to app_private.heartbeat_lease_entry with current_entity(); the key path uses the same body via v1_agent_api heartbeat.';

-- ---------------------------------------------------------------------------
-- 3. 공개 진입점 — heartbeat 액션 추가 (기존 6개 액션 본문·응답 불변)
-- ---------------------------------------------------------------------------
-- p_args (heartbeat):
--   taskId·p_task_id (필수, uuid)
--   progressNote·p_progress_note (≤500자)
--   nextStep·p_next_step (≤500자)
--   checkpoint·p_checkpoint (JSON 객체, ≤64KiB)
--   requestId·p_request_id (uuid, 멱등)
--   expectedVersion·p_expected_version (bigint, 낙관적 버전 검사)

create or replace function public.v1_agent_api(
  p_api_key text,
  p_action text,
  p_args jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_args jsonb := case
                    when p_args is null or jsonb_typeof(p_args) <> 'object' then '{}'::jsonb
                    else p_args
                  end;
  v_task_id uuid;
  v_unknown jsonb;
  v_response jsonb;
begin
  -- 1) 키로 에이전트를 찾는다. 없거나 취소·비활성이면 존재도 알리지 않는다.
  v_entity := app_private.entity_by_agent_key(p_api_key);

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '에이전트 키가 올바르지 않습니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 에이전트 API를 쓸 수 없습니다.');
  end if;

  -- 2) whoami 는 v1_whoami 와 같은 모양을 돌려준다.
  if v_action = 'whoami' then
    return app_private.json_response(
      true,
      'OK',
      'OK',
      jsonb_build_object(
        'entity', jsonb_build_object(
          'id', v_entity.id,
          'role', v_entity.role,
          'kind', v_entity.kind,
          'name', v_entity.name,
          'handle', v_entity.handle,
          'status', v_entity.status
        )
      )
    );
  end if;

  v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답
  if v_action = 'feed' then
    v_response := app_private.agent_feed_for(
      v_entity,
      app_private.arg_text(v_args, 'status', 'p_status'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );

  -- 4) claim — v1_claim_task(A19) 와 같은 가드·멱등·응답
  elsif v_action = 'claim' then
    v_response := app_private.claim_task_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id')
    );

  -- 5) context — v1_get_task_context(A15) 와 같은 판정·예산
  elsif v_action = 'context' then
    v_response := app_private.task_context_for(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token')
    );

  -- 6) submit — v1_submit_task_result 와 같은 멱등·검증
  elsif v_action = 'submit' then
    v_response := app_private.submit_task_result_entry(
      v_entity,
      v_task_id,
      case when v_args ? 'summary' then v_args ->> 'summary'
           when v_args ? 'p_summary' then v_args ->> 'p_summary' end,
      app_private.arg_json(v_args, 'result', 'p_result'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  -- 7) fail — v1_report_task_failure 와 같은 멱등·판정
  elsif v_action = 'fail' then
    v_response := app_private.report_task_failure_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token'),
      app_private.arg_text(v_args, 'failureCode', 'p_failure_code'),
      case when v_args ? 'reason' then v_args ->> 'reason'
           when v_args ? 'p_reason' then v_args ->> 'p_reason' end,
      coalesce(app_private.arg_json(v_args, 'partialOutcome', 'p_partial_outcome'), '{}'::jsonb),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version'),
      app_private.arg_uuid(v_args, 'bindingId', 'p_binding_id')
    );

  -- 8) heartbeat — v1_heartbeat_lease(P2) 와 같은 연장·체크포인트·멱등
  --    모르는 필드는 조용히 무시하지 않고 VALIDATION_ERROR 로 알려 준다(에이전트가
  --    오타 난 인자로 '연장한 줄' 알게 되는 일을 막는다). 기존 액션들은 그대로 둔다.
  elsif v_action = 'heartbeat' then
    select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
      into v_unknown
      from jsonb_object_keys(v_args) as k
     where k not in (
       'taskId', 'p_task_id',
       'progressNote', 'p_progress_note',
       'nextStep', 'p_next_step',
       'checkpoint', 'p_checkpoint',
       'requestId', 'p_request_id',
       'expectedVersion', 'p_expected_version'
     );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'heartbeat 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    if v_task_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '업무 ID(taskId)가 필요합니다.',
        jsonb_build_object('field', 'taskId')
      );
    end if;

    if (v_args ? 'checkpoint' or v_args ? 'p_checkpoint')
       and jsonb_typeof(case when v_args ? 'checkpoint' then v_args -> 'checkpoint'
                             else v_args -> 'p_checkpoint' end) <> 'object' then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '체크포인트는 JSON 객체여야 합니다.',
        jsonb_build_object('field', 'checkpoint')
      );
    end if;

    v_response := app_private.heartbeat_lease_entry(
      v_entity,
      v_task_id,
      app_private.arg_text(v_args, 'progressNote', 'p_progress_note'),
      app_private.arg_text(v_args, 'nextStep', 'p_next_step'),
      app_private.arg_json(v_args, 'checkpoint', 'p_checkpoint'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  else
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat 중 하나를 쓰세요.',
      jsonb_build_object('field', 'p_action')
    );
  end if;

  -- 9) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail|heartbeat (A32). Callable with the publishable apikey and no JWT.';
