-- A44: 외부 서비스 인증 실패를 운영센터 바인딩 잠금에서 분리하고, connection_error_confirmed
-- 바인딩을 성공한 실행자 API 호출에서 자동 복구한다 (D-105).
--
-- 배경(2026-12-21 17:43 KST): 실행자 js 가 외부 서비스(인스타그램) 미로그인을 AUTH_REQUIRED 로
--   보고했더니 P3 의 failure_availability('AUTH_REQUIRED')='connection_error_confirmed' 가 그의
--   운영센터 바인딩을 잠갔고, binding_claim_guard·claim_task_eligible 이 그 바인딩을 사용 불가로
--   보아 같은 실행자의 모든 claim 이 APP_UNAVAILABLE / NO_USABLE_BINDING 으로 막혔다.
--   외부 서비스 로그인·권한 문제는 운영센터 바인딩 연결 오류가 아니다.
--
-- 변경:
--   1) 외부 인증 누락 전용 failureCode 'BLOCKED_EXTERNAL_AUTH' 를 추가한다.
--      - failure_code_allowed(15개), failure_disposition(blocked), failure_availability(null).
--      - tasks_failure_code_check CHECK 제약: 기존 14개를 그대로 두고 새 코드만 추가한다.
--   2) AUTH_REQUIRED 는 호환을 위해 계속 허용하되 failure_availability 를 null 로 바꿔 잠금을 없앤다.
--   3) claim 가드(binding_claim_guard)와 claim_task_eligible 의 잠금 목록은 그대로 둔다.
--      대신 성공한 v1_agent_api 호출(ok=true)이 있으면 그 실행자의 connection_error_confirmed
--      바인딩만 available_observed 로 복구하고 binding.availability_observed 이벤트를 남긴다
--      (recover_connection_error_bindings). quota_exhausted_confirmed·blocked·eos·user_disabled 는
--      건드리지 않는다.
--   4) QUOTA_CONFIRMED→quota_exhausted_confirmed, EOS_CONFIRMED→eos/blocked,
--      POLICY_BLOCK·BLOCKED_COST→blocked 차단은 그대로 유지한다.
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수·제약만 교체한다.
-- 호스팅 DB 적용은 하지 않는다(적용은 머지 후 별도 운영 절차).

begin;

-- ---------------------------------------------------------------------------
-- 1. tasks.failure_code CHECK — 기존 14개 코드 유지 + BLOCKED_EXTERNAL_AUTH
--    drop/add 를 한 트랜잭션에서 순서대로 한다. 기존 행의 코드는 모두 새 목록에 포함되므로
--    제약을 다시 걸어도 과거 기록·백업 복원이 깨지지 않는다.
-- ---------------------------------------------------------------------------
alter table app_private.tasks drop constraint if exists tasks_failure_code_check;
alter table app_private.tasks
  add constraint tasks_failure_code_check check (
    failure_code is null or failure_code in (
      'QUOTA_CONFIRMED', 'NO_CONTACT', 'LEASE_TIMEOUT', 'AUTH_REQUIRED',
      'BLOCKED_EXTERNAL_AUTH',
      'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH', 'INVALID_OUTPUT', 'MISSING_INPUT',
      'APPROVAL_REQUIRED', 'POLICY_BLOCK', 'BLOCKED_COST',
      'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED', 'DB_UNAVAILABLE'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. failure_code_allowed — §10.2 14개 + BLOCKED_EXTERNAL_AUTH(A44)
-- ---------------------------------------------------------------------------
create or replace function app_private.failure_code_allowed(p_code text)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce(p_code in (
    'QUOTA_CONFIRMED', 'NO_CONTACT', 'LEASE_TIMEOUT', 'AUTH_REQUIRED',
    'BLOCKED_EXTERNAL_AUTH',
    'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH', 'INVALID_OUTPUT', 'MISSING_INPUT',
    'APPROVAL_REQUIRED', 'POLICY_BLOCK', 'BLOCKED_COST',
    'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED', 'DB_UNAVAILABLE'
  ), false);
$$;

comment on function app_private.failure_code_allowed(text) is
  'The §10.2 failure-code vocabulary plus BLOCKED_EXTERNAL_AUTH (A44, D-105). A code outside it is refused, not stored as free text.';

-- ---------------------------------------------------------------------------
-- 3. failure_disposition — BLOCKED_EXTERNAL_AUTH 는 blocked (일감은 차단, 바인딩은 안 잠금)
-- ---------------------------------------------------------------------------
create or replace function app_private.failure_disposition(p_code text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case
    when p_code in (
      'QUOTA_CONFIRMED', 'AUTH_REQUIRED', 'BLOCKED_EXTERNAL_AUTH', 'APPROVAL_REQUIRED',
      'POLICY_BLOCK', 'BLOCKED_COST', 'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED'
    ) then 'blocked'
    when p_code in (
      'NO_CONTACT', 'LEASE_TIMEOUT', 'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH',
      'INVALID_OUTPUT', 'MISSING_INPUT', 'DB_UNAVAILABLE'
    ) then 'retry'
    else null
  end;
$$;

comment on function app_private.failure_disposition(text) is
  'Constraint failures block; transient / re-assignable failures retry while the attempt budget lasts. BLOCKED_EXTERNAL_AUTH blocks the task without locking the operating-center binding (A44, D-105).';

-- ---------------------------------------------------------------------------
-- 4. failure_availability — 외부 인증 코드는 운영센터 바인딩 가용성의 증거가 아니다(null)
--    예전 AUTH_REQUIRED→connection_error_confirmed 가 실행자 바인딩을 잠근 원인이었다.
--    null 이면 report_task_failure_impl 이 바인딩을 자동 선택하지 않고,
--    bindingId 를 명시해도 availability 는 바꾸지 않는다.
--    잠금 목록(binding_claim_guard·claim_task_eligible)은 그대로 유지한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.failure_availability(p_code text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case
    when p_code = 'QUOTA_CONFIRMED' then 'quota_exhausted_confirmed'
    when p_code in ('POLICY_BLOCK', 'BLOCKED_COST', 'EOS_CONFIRMED') then 'blocked'
    when p_code = 'APPROVAL_REQUIRED' then 'waiting'
    when p_code in ('NO_CONTACT', 'LEASE_TIMEOUT') then 'unknown'
    else null
  end;
$$;

comment on function app_private.failure_availability(text) is
  'Binding availability a failure report is explicit evidence for. Null means the code says nothing about availability (AUTH_REQUIRED and BLOCKED_EXTERNAL_AUTH are external-service auth problems, not operating-center binding failures — A44, D-105).';

revoke all on function app_private.failure_code_allowed(text) from public, anon, authenticated;
revoke all on function app_private.failure_disposition(text) from public, anon, authenticated;
revoke all on function app_private.failure_availability(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. report_task_failure_impl (A25 본문) 호환
--    A25 의 본문은 실패 코드 분류를 failure_code_allowed·failure_disposition·failure_availability
--    에 위임하고 AUTH_REQUIRED 를 직접 다루지 않으므로 교체 없이 새 정책을 그대로 따른다.
--    (BLOCKED_EXTERNAL_AUTH → disposition blocked → task blocked, availability null → 바인딩 미잠금)
--
-- 6. 자동 복구 — recover_connection_error_bindings
--    성공한 v1_agent_api 호출(ok=true)에서 그 실행자의 connection_error_confirmed 바인딩만
--    available_observed 로 되돌리고 binding.availability_observed 이벤트를 남긴다.
--    - active·user_disabled=false·lifecycle in (candidate,probation,active,reserve) 인 바인딩만 복구한다.
--      disabled/eos/비활성 바인딩은 되살리지 않는다(§9.3).
--    - quota_exhausted_confirmed·blocked·stale 등 다른 가용 상태는 건드리지 않는다.
--    - 반복 연결 오류를 숨기지 않도록 이전 관측 시각(previousObservedAt)과 최근 24시간 복구 횟수
--      (recoveries24h)를 이벤트 payload 에 남긴다.
-- ---------------------------------------------------------------------------
create or replace function app_private.recover_connection_error_bindings(
  p_entity app_private.entities,
  p_action text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_binding app_private.entities;
  v_recovered integer := 0;
  v_previous_observed_at timestamptz;
  v_recoveries_24h integer;
begin
  if p_entity.id is null or p_entity.role not in ('agent', 'admin') then
    return 0;
  end if;

  for v_binding in
    select b.*
      from app_private.entities b
     where b.kind = 'binding'
       and b.agent_id = p_entity.id
       and b.status = 'active'
       and b.user_disabled = false
       and b.lifecycle in ('candidate', 'probation', 'active', 'reserve')
       and b.availability = 'connection_error_confirmed'
     order by b.created_at, b.id
     for update
  loop
    v_previous_observed_at := v_binding.availability_observed_at;

    select count(*)::integer
      into v_recoveries_24h
      from app_private.events e
     where e.event_type = 'binding.availability_observed'
       and e.target_type = 'entity'
       and e.target_id = v_binding.id
       and e.payload ->> 'recoveredFrom' = 'connection_error_confirmed'
       and e.created_at > now() - interval '24 hours';

    update app_private.entities b
       set availability = 'available_observed',
           availability_observed_at = now(),
           last_contact_at = now(),
           version = b.version + 1
     where b.id = v_binding.id
    returning * into v_binding;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (
      p_entity.id,
      'binding.availability_observed',
      'entity',
      v_binding.id,
      jsonb_build_object(
        'availability', v_binding.availability,
        'lifecycle', v_binding.lifecycle,
        'observedAt', now(),
        'source', 'v1_agent_api_success',
        'action', coalesce(p_action, ''),
        'recoveredFrom', 'connection_error_confirmed',
        'previousObservedAt', v_previous_observed_at,
        'recoveries24h', v_recoveries_24h + 1,
        'version', v_binding.version
      )
    );

    v_recovered := v_recovered + 1;
  end loop;

  return v_recovered;
end;
$$;

revoke all on function app_private.recover_connection_error_bindings(app_private.entities, text) from public, anon, authenticated;

comment on function app_private.recover_connection_error_bindings(app_private.entities, text) is
  'A44 (D-105) auto-recovery: turns the caller''s connection_error_confirmed bindings (active, not user-disabled, non-terminal lifecycle) into available_observed and records a binding.availability_observed event. Called from v1_agent_api only after a successful (ok=true) response.';

-- ---------------------------------------------------------------------------
-- 7. public.v1_agent_api — A43 본문 유지 + 성공 응답 뒤 자동 복구 훅
--    (whoami 의 early return 을 v_response 대입으로 바꿔 같은 훅을 지나게 한다)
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
  v_report_response jsonb;
  v_approval_response jsonb;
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

  v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');

  -- 2) whoami 는 v1_whoami 와 같은 모양을 돌려준다.
  --    A44: 성공 응답 뒤의 자동 복구 훅이 whoami 에도 돌도록 early return 대신 v_response 에 담는다.
  if v_action = 'whoami' then
    v_response := app_private.json_response(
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

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답 (+ A43 approvals)
  elsif v_action = 'feed' then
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

  -- 9) 보고서 조회 (A39) — 앞 단계 결과 보고서를 키 하나로 읽는다.
  elsif v_action in ('reports', 'report') then
    v_response := app_private.agent_report_action(v_entity, v_action, v_args);

  else
    -- 10) 승인·질문 (A43) — request_approval·approval_status·approvals·approval_resolve.
    v_approval_response := app_private.agent_approval_action(v_entity, v_action, v_args);

    if v_approval_response is not null then
      v_response := v_approval_response;
    else
      -- 11) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
      v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

      if v_notice_response is null then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·reports·report·request_approval·approval_status·approvals·approval_resolve·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close 중 하나를 쓰세요.',
          jsonb_build_object('field', 'p_action')
        );
      end if;

      v_response := v_notice_response;
    end if;
  end if;

  -- 12) A44 자동 복구: 인증된 호출이 성공(ok=true)하면 그 실행자의 연결 오류 확인
  --     (connection_error_confirmed) 바인딩을 새 접촉 관측(available_observed)으로 되돌린다.
  --     실패·거절 응답에서는 복구하지 않으며, 무엇을 복구했는지는
  --     binding.availability_observed 이벤트(recoveredFrom·action·previousObservedAt)로 남는다(D-105).
  if coalesce((v_response ->> 'ok')::boolean, false) then
    perform app_private.recover_connection_error_bindings(v_entity, v_action);
  end if;

  -- 13) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail|heartbeat(A32)|reports|report(A39)|request_approval|approval_status|approvals|approval_resolve(A43), plus A34 notices|ack|notice_body and (orchestrator) notice_create|notice_status|notice_followup|notice_list|notice_close. A37 also accepts the key from the HTTP x-api-key request header when p_api_key is empty (the explicit argument always wins). A44 recovers the caller''s connection_error_confirmed bindings to available_observed after a successful call. Callable with the publishable apikey and no JWT.';

commit;
