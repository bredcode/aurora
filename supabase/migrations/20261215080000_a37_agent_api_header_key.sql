-- A37 — v1_agent_api 가 HTTP `x-api-key` 요청 헤더로도 에이전트 키를 읽는다 (D-097)
--
-- 왜: 잡스(`js`) 등 에이전트가 도는 피클 런타임 VM 이 교체되면서, 그 VM 안에 암호화해 두었던
--   에이전트 키 복호화가 깨져 2026-12-15 02:04 부터 폴링이 멈췄다. 피클 쪽은 HTTP 요청 헤더로
--   시크릿을 주입할 수 있으므로(`x-api-key`), 서버가 그 헤더를 읽으면 런타임이 바뀌어도
--   키가 VM 안에 저장되지 않아 같은 사고가 반복되지 않는다. A30(D-092)의 본문 `p_api_key`
--   방식은 12명이 이미 쓰고 있으므로 100% 그대로 살린다.
--
-- 무엇을 바꾸는가
--   1) `app_private.request_header(p_name text)` — PostgREST 가 요청마다 넣는
--      `request.headers` JSON 을 안전하게 읽는 헬퍼. 설정이 없거나(psql·cron·마이그레이션),
--      빈 문자열이거나, JSON 이 아니거나, 객체가 아니면 예외 없이 null 을 돌려준다.
--   2) `public.v1_agent_api(p_api_key text default null, p_action text default null,
--      p_args jsonb default '{}'::jsonb)` — 키 결정 순서만 바꾼다.
--        · `p_api_key` 가 있으면(공백 제외) 그 값을 쓴다 — 기존 방식, 하위 호환 100%.
--        · `p_api_key` 가 없으면 `request.headers` 의 `x-api-key` 를 쓴다.
--        · 둘 다 없으면 지금처럼 `UNAUTHENTICATED`.
--      액션 분기·인자·응답·마스킹(whoami·feed·claim·context·submit·fail·heartbeat·notices·
--      ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close)은
--      A30·A32·A34 그대로이며 한 줄도 바꾸지 않는다.
--
-- 왜 본문 인자가 헤더보다 우선하는가
--   두 곳에 키가 다르게 들어온 요청은 "무엇으로 인증했는지"가 모호해진다. 명시한 인자를
--   항상 이기게 하면 (a) 기존 호출의 동작이 환경에 따라 흔들리지 않고 (b) 헤더를 다른
--   용도로 함께 보내는 프록시·게이트웨이가 끼어도 인증 주체가 바뀌지 않는다. 반대로
--   헤더 키가 본문 키를 덮어쓰면, 본문 키를 잘못 넣은 호출이 우연히 성공해 오타를 숨긴다.
--
-- 안전 규칙
--   · 헤더 이름은 PostgREST 가 소문자로 정규화하므로 `x-api-key` 를 먼저 찾고, 다른
--     게이트웨이가 대소문자를 보존해 넣은 경우를 위해 대소문자 무시 조회를 한 번 더 한다.
--   · 헤더 값이 문자열이 아니면(중복 헤더로 배열·객체가 된 경우 등) 없는 것으로 본다.
--   · 키 원문은 응답·예외 문구·comment 어디에도 싣지 않는다. 길이·앞자리도 알려 주지 않는다
--     (A30 의 '에이전트 키가 올바르지 않습니다.' 그대로).
--   · `app_private.request_header` 는 내부용 — public/anon/authenticated execute 를 회수한다.
--   · `security definer` + `set search_path = ''`, 모든 이름은 스키마 한정.

begin;

-- ---------------------------------------------------------------------------
-- 1. 요청 헤더 조회 헬퍼 — 어떤 입력에도 예외를 올리지 않는다
-- ---------------------------------------------------------------------------
create or replace function app_private.request_header(p_name text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_headers jsonb;
  v_value text;
begin
  if p_name is null or btrim(p_name) = '' then
    return null;
  end if;

  -- request.headers 는 PostgREST 요청에만 있다. 없거나(request_setting 이 null·빈 문자열)
  -- 다른 도구가 JSON 이 아닌 값을 넣었으면 '헤더 없음'으로 본다 — 여기서 예외가 올라가면
  -- 인증 실패(UNAUTHENTICATED) 대신 500 이 나가 에이전트가 원인을 알 수 없다.
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception
    when others then
      return null;
  end;

  if v_headers is null or jsonb_typeof(v_headers) <> 'object' then
    return null;
  end if;

  -- PostgREST 는 헤더명을 소문자로 정규화한다. 같은 이름이 대소문자만 다르게 여러 번
  -- 있으면 정확히 소문자인 쪽을 먼저 쓴다. 값이 문자열이 아닌 항목은 건너뛴다.
  select nullif(btrim(h.value), '')
    into v_value
    from jsonb_each_text(v_headers) as h(key, value)
   where lower(h.key) = lower(btrim(p_name))
     and jsonb_typeof(v_headers -> h.key) = 'string'
   order by (h.key = lower(btrim(p_name))) desc, h.key
   limit 1;

  return v_value;
end;
$$;

revoke all on function app_private.request_header(text) from public;
revoke all on function app_private.request_header(text) from anon;
revoke all on function app_private.request_header(text) from authenticated;

comment on function app_private.request_header(text) is
  'A37 reads one HTTP request header from the PostgREST request.headers JSON. Missing, empty or non-JSON settings return null instead of raising.';

-- ---------------------------------------------------------------------------
-- 2. v1_agent_api — 키 결정만 앞에 더하고 나머지 분기는 A34 그대로
-- ---------------------------------------------------------------------------
create or replace function public.v1_agent_api(
  p_api_key text default null,
  p_action text default null,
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
  -- A37: 본문 인자가 비어 있을 때만 헤더에서 키를 가져온다.
  v_api_key text := nullif(btrim(coalesce(p_api_key, '')), '');
  v_task_id uuid;
  v_unknown jsonb;
  v_notice_response jsonb;
  v_response jsonb;
begin
  if v_api_key is null then
    v_api_key := app_private.request_header('x-api-key');
  end if;

  -- 1) 키로 에이전트를 찾는다. 없거나 취소·비활성이면 존재도 알리지 않는다.
  v_entity := app_private.entity_by_agent_key(v_api_key);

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

  -- 8) heartbeat — v1_heartbeat_lease(P2) 와 같은 연장·체크포인트·멱등 (A32)
  --    모르는 필드는 조용히 무시하지 않고 VALIDATION_ERROR 로 알려 준다(에이전트가
  --    오타 난 인자로 '연장한 줄' 알게 되는 일을 막는다).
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
    -- 9) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
    v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

    if v_notice_response is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close 중 하나를 쓰세요.',
        jsonb_build_object('field', 'p_action')
      );
    end if;

    v_response := v_notice_response;
  end if;

  -- 10) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail|heartbeat(A32), plus A34 notices|ack|notice_body and (orchestrator) notice_create|notice_status|notice_followup|notice_list|notice_close. A37 also accepts the key from the HTTP x-api-key request header when p_api_key is empty (the explicit argument always wins). Callable with the publishable apikey and no JWT.';

commit;
