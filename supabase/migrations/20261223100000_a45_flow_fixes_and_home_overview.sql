-- A45: 업무 흐름이 멈추는 문제와 화면에 틀린 수를 주던 집계를 고치고, 휴대폰 홈이 쓸 조회를 더한다 (D-106).
--
-- 바꾸는 것(번호는 아래 절 번호와 같다)
--   흐름  1 잘못된 UUID 하나가 전체 수령을 막음 · 2 재작업 회차의 시도 횟수 · 3·4 검증 업무 자동 완료·재검증·
--         본인 검증 거절 시 임대 반환 · 5 이전 결과 superseded · 6 기한 지난 승인 · 7 계획 중지 전파 ·
--         8 시작할 수 없는 재개 · 9 임대 만료 재시도 한도
--   정보  10 잘린 문맥 표시 · 11 관제 임대 지표 · 12 업무 찾기·정렬 · 13 대화에 결과 표시 ·
--         14·16 알림 해결·재알림·중복 · 15 브리핑
--   추가  17 v1_home_overview · 18 v1_request_verification · 19 v1_list_agent_requests/v1_resolve_agent_request ·
--         20 멱등키 정리 · 21 기존 데이터 보정
--
-- 지키는 것
--   - 상태 전이표(task_transition_allowed)와 권한 판정은 바꾸지 않는다.
--   - v1_agent_api·failure_*·claim_task_eligible·agent_feed_for(A25·A26·A43·A44)는 다시 정의하지 않는다.
--   - 다시 정의하는 SECURITY DEFINER 함수는 빈 search_path 로 바꾼다(AGENTS.md §4).
--   - 기존 마이그레이션 파일은 수정하지 않는다. 여러 번 실행해도 결과가 같다.
-- 호스팅 DB 적용은 머지 후 별도 운영 절차로 한다(docs/RUNBOOK.md 2-9).

begin;

-- ---------------------------------------------------------------------------
-- 1. 잘못된 UUID 문자열이 전체 수령을 멈추지 않게 한다
-- payload.fixTaskId 같은 값이 UUID 가 아니면 22P02 예외가 나서, 그 일감을 건너뛰지 못하고
-- 모든 실행자의 claim_next·feed 가 실패했다. 형식이 맞을 때만 형변환한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.safe_uuid(p_value text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
           when btrim(coalesce(p_value, ''))
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then btrim(p_value)::uuid
         end;
$$;

revoke all on function app_private.safe_uuid(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1-1. review_coding_authors — A25 본문에서 형변환만 safe_uuid 로 바꾼다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.review_coding_authors(p_task app_private.tasks)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with dep as (
  -- (a) 선행 코딩 일감 전부 — 의존이 남아 있으면 그 일감이 리뷰 대상이다.
  select coalesce(d.claimed_by, d.assigned_to) as author_id
    from unnest(p_task.depends_on) as dep(id)
    join app_private.tasks d on d.id = dep.id
   where d.required_capabilities && app_private.coding_capabilities()
),
vt as (
  -- 검증 일감(VERIFY)은 검증 대상 일감을 직접 가리킬 수 있다 — 그 실행자가 검증자 본인인지 본다.
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and p_task.kind = 'VERIFY'
     and c.id = p_task.verification_target_task_id
),
pay as (
  -- (b) payload 가 직접 가리키는 코딩 일감(fixTaskId·codingTaskId·targetTaskId).
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and not exists (select 1 from vt)
     and c.required_capabilities && app_private.coding_capabilities()
     and c.id in (
       app_private.safe_uuid(p_task.payload ->> 'fixTaskId'),
       app_private.safe_uuid(p_task.payload ->> 'codingTaskId'),
       app_private.safe_uuid(p_task.payload ->> 'targetTaskId')
     )
),
par as (
  -- (c) 부모가 코딩 일감 — 충돌 해결처럼 코딩 일감 아래에 리뷰 자식이 붙는 모양.
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and not exists (select 1 from vt)
     and not exists (select 1 from pay)
     and c.id = p_task.parent_task_id
     and c.id <> p_task.id
     and c.required_capabilities && app_private.coding_capabilities()
),
same_pr as (
  -- (d) 같은 PR 의 가장 최근 코딩 일감 — 자동 해제로 depends_on 이 비워진 뒤의 안전망.
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and not exists (select 1 from vt)
     and not exists (select 1 from pay)
     and not exists (select 1 from par)
     and coalesce(p_task.payload ->> 'prNumber', '') ~ '^[0-9]+$'
     and c.payload ->> 'prNumber' = p_task.payload ->> 'prNumber'
     and c.id <> p_task.id
     and c.required_capabilities && app_private.coding_capabilities()
     and (c.claimed_by is not null or c.assigned_to is not null)
   order by c.updated_at desc, c.created_at desc
   limit 1
),
-- A25: GitHub 커밋 작성자처럼 오로라 코딩 일감 없이 푸시한 작성자를 payload 로 직접 가리키는 경로.
--   기존 경로(dep/vt/pay/par/same_pr) 뒤에 더한다 — 기존 경로가 있어도 이 작성자들은 함께 막는다.
pay_ids as (
  select e.id as author_id
    from jsonb_array_elements_text(
           case when jsonb_typeof(p_task.payload -> 'codingAuthorIds') = 'array'
                then p_task.payload -> 'codingAuthorIds' else '[]'::jsonb end
         ) as v(value)
    join app_private.entities e
      on e.id = app_private.safe_uuid(v.value)
),
pay_handles as (
  select e.id as author_id
    from jsonb_array_elements_text(
           case when jsonb_typeof(p_task.payload -> 'codingAuthorHandles') = 'array'
                then p_task.payload -> 'codingAuthorHandles' else '[]'::jsonb end
         ) as v(value)
    join app_private.entities e
      on e.handle = v.value
     and e.kind in ('agent', 'human')
),
pay_emails as (
  -- 이메일은 entities.meta->>'email' 로만 매핑한다. 한 이메일에 여러 실행자가 걸리면
  -- 모호하므로 아무도 막지 않고, 개인 식별자가 아닌 공용 메일함·GitHub noreply 주소도
  -- 차단에 쓰지 않는다. 특정 개인 주소를 코드에 박지 않고 아래 일반 규칙으로 거른다
  -- (배포별 예외가 필요하면 관리자 DB 설정으로 다룬다).
  select e.id as author_id
    from jsonb_array_elements_text(
           case when jsonb_typeof(p_task.payload -> 'codingAuthorEmails') = 'array'
                then p_task.payload -> 'codingAuthorEmails' else '[]'::jsonb end
         ) as v(value)
    join app_private.entities e
      on lower(e.meta ->> 'email') = lower(btrim(v.value))
     and e.kind in ('agent', 'human')
   where split_part(lower(btrim(v.value)), '@', 1) not in (
           'noreply', 'no-reply', 'donotreply', 'do-not-reply',
           'admin', 'administrator', 'info', 'support', 'help', 'contact',
           'hello', 'team', 'office', 'security', 'webmaster', 'postmaster',
           'bot', 'system', 'service', 'mail'
         )
     and lower(btrim(v.value)) !~ '@users\.noreply\.github\.com$'
     and (
       select count(distinct e2.id)
         from app_private.entities e2
        where e2.kind in ('agent', 'human')
          and lower(e2.meta ->> 'email') = lower(btrim(v.value))
     ) = 1
)
select coalesce(array_agg(distinct a order by a), '{}'::uuid[])
  from (
    select author_id as a from dep
    union all select author_id from vt
    union all select author_id from pay
    union all select author_id from par
    union all select author_id from same_pr
    union all select author_id from pay_ids
    union all select author_id from pay_handles
    union all select author_id from pay_emails
  ) s
 where a is not null;
$function$;

-- ---------------------------------------------------------------------------
-- 2. 새 회차에서는 시도 횟수를 다시 센다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.tasks_lease_bookkeeping()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.status = 'claimed' then
    if new.lease_token is null then
      new.lease_token := gen_random_uuid();
    end if;
  else
    new.lease_token := null;
  end if;

  -- A45: 결과가 되돌아왔거나(검증 수정 요청·승인 반려·검수 재작업) 관리자가 차단을 풀면
  --   새 회차다. 지난 회차의 시도 횟수를 그대로 두면 첫 실패에서 바로 한도 초과가 된다.
  if new.status = 'open' and old.status in ('submitted', 'waiting_approval', 'blocked') then
    new.attempt_count := 0;
  end if;

  if new.status = 'submitted' and old.status is distinct from 'submitted' then
    new.failure_code := null;
    new.author_agent_id := coalesce(new.claimed_by, old.author_agent_id, new.author_agent_id);
  end if;

  if new.status in ('done', 'cancelled', 'failed') and new.finished_at is null then
    new.finished_at := now();
  end if;

  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. 검증(VERIFY) 업무를 대상 업무와 함께 움직인다
-- - 검증을 통과해 대상이 done 이 되면 검증 업무도 done 이 된다(전에는 submitted 로 남아 뒤 업무가
--   열리지 않았다).
-- - 대상이 다시 submitted 가 되면(수정·재작업 뒤 재제출) 이미 쓴 검증 업무를 다시 연다(전에는
--   두 번째 제출을 검증할 업무가 없었다). 회차 상한은 기존 limit.verification_rounds 가 지킨다.
-- - 판정이 엇갈린(disputed) 상태는 자동으로 넘기지 않는다. 사람이 본다.
-- ---------------------------------------------------------------------------
create or replace function app_private.tasks_sync_verification()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is not distinct from old.status then
    return null;
  end if;

  -- (a) 대상이 끝났다 → 판정을 낸 검증 업무도 끝낸다.
  if new.kind <> 'VERIFY' and new.status = 'done' then
    update app_private.tasks v
       set status = 'done',
           version = v.version + 1
     where v.kind = 'VERIFY'
       and v.verification_target_task_id = new.id
       and v.status = 'submitted';
  end if;

  -- (b) 검증 업무가 판정을 냈고 대상은 이미 끝나 있다(통과) → 검증 업무를 끝낸다.
  if new.kind = 'VERIFY'
     and new.status = 'submitted'
     and exists (
       select 1 from app_private.tasks t
        where t.id = new.verification_target_task_id and t.status = 'done'
     ) then
    update app_private.tasks v
       set status = 'done',
           version = v.version + 1
     where v.id = new.id
       and v.status = 'submitted';
  end if;

  -- (c) 대상이 새 결과를 냈다 → 지난 회차에 쓴 검증 업무를 다시 연다.
  if new.kind <> 'VERIFY' and new.status = 'submitted' then
    with reopened as (
      update app_private.tasks v
         set status = 'open',
             assigned_to = case when v.assigned_to = v.claimed_by then null else v.assigned_to end,
             claimed_by = null,
             locked_until = null,
             lease_started_at = null,
             last_heartbeat_at = null,
             heartbeat_count = 0,
             version = v.version + 1
       where v.kind = 'VERIFY'
         and v.verification_target_task_id = new.id
         and v.status = 'submitted'
      returning v.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.reverification_opened', 'task', r.id,
           jsonb_build_object('targetTaskId', new.id, 'round', new.verification_round + 1)
      from reopened r;
  end if;

  return null;
end;
$$;

revoke all on function app_private.tasks_sync_verification() from public, anon, authenticated;

drop trigger if exists tasks_sync_verification on app_private.tasks;
create trigger tasks_sync_verification
  after update of status on app_private.tasks
  for each row execute function app_private.tasks_sync_verification();

-- ---------------------------------------------------------------------------
-- 4. submit_verification_impl — 본인 검증 거절 시 임대를 돌려놓고, 통과한 보고서를 verified 로 표시
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.submit_verification_impl(p_entity app_private.entities, p_task_id uuid, p_verdict text, p_summary text, p_claims jsonb, p_evidence jsonb, p_target_task_id uuid, p_binding_id uuid, p_lease_token uuid, p_expected_version bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_verify app_private.tasks;
  v_target app_private.tasks;
  v_author uuid;
  v_round_limit integer := app_private.policy_limit('limit.verification_rounds', 3);
  v_round integer;
  v_independent boolean;
  v_independent_binding boolean := false;
  v_hash record;
  v_report_id uuid;
  v_new_status text;
  v_summary text := btrim(coalesce(p_summary, ''));
  v_verdict text := coalesce(p_verdict, '');
  v_claims jsonb := coalesce(p_claims, '[]'::jsonb);
  v_evidence jsonb := coalesce(p_evidence, '[]'::jsonb);
  v_binding app_private.entities;
  v_approval boolean;
  v_payload jsonb;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 검증을 제출할 수 없습니다.');
  end if;

  if v_verdict not in ('pass', 'pass_with_caveat', 'needs_revision', 'disputed', 'unverifiable') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증 결과는 pass·pass_with_caveat·needs_revision·disputed·unverifiable 중 하나입니다.',
      jsonb_build_object('field', 'p_verdict')
    );
  end if;

  if character_length(v_summary) = 0 or character_length(v_summary) > 4000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증 요약은 1자 이상 4000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_summary')
    );
  end if;

  if coalesce(jsonb_typeof(v_claims), 'null') <> 'array' or pg_column_size(v_claims) > 32768 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'claims는 32KiB 이하의 배열이어야 합니다.',
      jsonb_build_object('field', 'p_claims')
    );
  end if;

  if coalesce(jsonb_typeof(v_evidence), 'null') not in ('array', 'object')
     or pg_column_size(v_evidence) > 65536 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'evidence는 64KiB 이하의 배열 또는 객체여야 합니다.',
      jsonb_build_object('field', 'p_evidence')
    );
  end if;

  select t.* into v_verify from app_private.tasks t where t.id = p_task_id for update;

  if v_verify.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_verify.kind <> 'VERIFY' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'VERIFY 업무만 검증 결과를 제출할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_A_VERIFY_TASK')
    );
  end if;

  if p_entity.role <> 'admin' and v_verify.claimed_by is distinct from p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 검증 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
  end if;

  if v_verify.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 검증 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'status', v_verify.status)
    );
  end if;

  if p_entity.role <> 'admin'
     and v_verify.locked_until is not null
     and v_verify.locked_until <= now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
      jsonb_build_object('reason', 'LEASE_EXPIRED')
    );
  end if;

  if p_lease_token is not null and v_verify.lease_token is distinct from p_lease_token then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대 토큰이 맞지 않습니다. 이 업무의 현재 임대를 다시 확인하세요.',
      jsonb_build_object('reason', 'LEASE_TOKEN_MISMATCH')
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_verify.version then
    return app_private.json_response(
      false,
      'CONFLICT',
      '검증 업무가 그 사이 바뀌었습니다. 최신 상태를 다시 읽고 시도하세요.',
      jsonb_build_object('reason', 'VERSION_MISMATCH', 'currentVersion', v_verify.version)
    );
  end if;

  select t.* into v_target
    from app_private.tasks t
   where t.id = coalesce(p_target_task_id, v_verify.verification_target_task_id)
     for update;

  if v_target.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증 대상 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_target_task_id')
    );
  end if;

  if v_verify.verification_target_task_id is not null
     and v_target.id <> v_verify.verification_target_task_id then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '이 검증 업무에 지정된 대상과 다른 업무입니다.',
      jsonb_build_object('reason', 'TARGET_MISMATCH')
    );
  end if;

  if v_target.status <> 'submitted' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '검증 대기(submitted) 상태의 업무만 검증할 수 있습니다.',
      jsonb_build_object('reason', 'TARGET_NOT_SUBMITTED', 'targetStatus', v_target.status)
    );
  end if;

  v_author := coalesce(v_target.author_agent_id, v_target.claimed_by);
  -- A self check (level 0/1) is allowed but is never recorded as independent.
  v_independent := v_author is null or v_author <> p_entity.id;

  -- Independence is enforced by the server, not by the caller's claim (§7.2).
  if v_target.verification_level >= 2 and v_author is not null and v_author = p_entity.id then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
    values (
      p_entity.id,
      'verification.denied',
      'task',
      v_target.id,
      'warning',
      jsonb_build_object('reason', 'SELF_VERIFICATION_NOT_INDEPENDENT', 'verifyTaskId', v_verify.id)
    );

    -- A45: 거절만 하면 작성자가 검증 임대를 계속 쥐고 있어 다른 실행자가 가져갈 수 없다.
    --   A25 의 excludedAgentIds 와 같은 방식으로 작성자를 제외하고 바로 돌려놓는다.
    --   (독립성 판정 자체는 D-082·D-087 대로 제출 시점에 한다.)
    if v_verify.claimed_by = p_entity.id then
      v_payload := v_verify.payload || jsonb_build_object(
        'excludedAgentIds',
        case
          when jsonb_typeof(v_verify.payload -> 'excludedAgentIds') = 'array'
               and (v_verify.payload -> 'excludedAgentIds') ? p_entity.id::text
            then v_verify.payload -> 'excludedAgentIds'
          when jsonb_typeof(v_verify.payload -> 'excludedAgentIds') = 'array'
            then (v_verify.payload -> 'excludedAgentIds') || jsonb_build_array(p_entity.id::text)
          else jsonb_build_array(p_entity.id::text)
        end
      );

      update app_private.tasks t
         set status = 'open',
             claimed_by = null,
             assigned_to = case when t.assigned_to = t.claimed_by then null else t.assigned_to end,
             locked_until = null,
             lease_started_at = null,
             last_heartbeat_at = null,
             heartbeat_count = 0,
             attempt_count = greatest(t.attempt_count - 1, 0),
             payload = case when pg_column_size(v_payload) <= 131072 then v_payload else t.payload end,
             version = t.version + 1
       where t.id = v_verify.id;
    end if;

    return app_private.json_response(
      false,
      'FORBIDDEN',
      '중요 업무(레벨 2 이상)는 작성자 본인이 독립 검증할 수 없습니다. 다른 에이전트가 검증해야 합니다.',
      jsonb_build_object(
        'reason', 'SELF_VERIFICATION_NOT_INDEPENDENT',
        'authorAgentId', v_author,
        'verificationLevel', v_target.verification_level
      )
    );
  end if;

  if p_binding_id is not null then
    select e.* into v_binding
      from app_private.entities e
     where e.id = p_binding_id
       and e.kind = 'binding';

    if v_binding.id is null or (v_binding.agent_id is not null and v_binding.agent_id <> p_entity.id) then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '본인 바인딩이 아닙니다.',
        jsonb_build_object('field', 'p_binding_id', 'reason', 'BINDING_NOT_OWNED')
      );
    end if;

    if v_target.author_binding_id is not null and v_target.author_binding_id = p_binding_id then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '작성자와 같은 실행 바인딩은 독립 검증으로 인정되지 않습니다.',
        jsonb_build_object('reason', 'BINDING_NOT_INDEPENDENT')
      );
    end if;

    v_independent_binding := true;
  end if;

  v_round := v_target.verification_round + 1;

  if v_verdict in ('pass', 'pass_with_caveat') then
    v_approval := app_private.approval_required_for(v_target);

    if v_approval then
      select * into v_hash from app_private.approval_payload_hash(v_target);
      v_new_status := 'waiting_approval';

      update app_private.tasks t
         set status = 'waiting_approval',
             verification_round = v_round,
             approval_payload_hash = v_hash.hash,
             approval_report_id = v_hash.report_id,
             approval_requested_at = now(),
             approval_expires_at = now() + make_interval(mins => app_private.approval_ttl_minutes()),
             approval_decision = null,
             approval_decided_at = null,
             approval_decided_by = null,
             version = t.version + 1
       where t.id = v_target.id;
    else
      v_new_status := 'done';

      update app_private.tasks t
         set status = 'done',
             verification_round = v_round,
             finished_at = now(),
             version = t.version + 1
       where t.id = v_target.id;
    end if;
  elsif v_verdict = 'needs_revision' then
    if v_round > v_round_limit then
      v_new_status := 'blocked';

      update app_private.tasks t
         set status = 'blocked',
             verification_round = v_round,
             version = t.version + 1
       where t.id = v_target.id;
    else
      v_new_status := 'open';

      update app_private.tasks t
         set status = 'open',
             claimed_by = null,
             locked_until = null,
             lease_started_at = null,
             verification_round = v_round,
             version = t.version + 1
       where t.id = v_target.id;
    end if;
  elsif v_verdict = 'disputed' then
    if v_round > v_round_limit then
      v_new_status := 'blocked';

      update app_private.tasks t
         set status = 'blocked',
             verification_round = v_round,
             version = t.version + 1
       where t.id = v_target.id;
    else
      v_new_status := 'submitted';

      update app_private.tasks t
         set verification_round = v_round,
             version = t.version + 1
       where t.id = v_target.id;
    end if;
  else
    -- unverifiable: never promote to success; hand it back to a human with the
    -- limitation recorded.
    v_new_status := 'blocked';

    update app_private.tasks t
       set status = 'blocked',
           verification_round = v_round,
           version = t.version + 1
     where t.id = v_target.id;
  end if;

  insert into app_private.reports (
    task_id, thread_id, author_entity_id, author_binding_id, kind, status,
    summary, body, evidence, metadata
  )
  values (
    v_verify.id,
    coalesce(v_verify.thread_id, v_target.thread_id),
    p_entity.id,
    p_binding_id,
    'verification',
    'submitted',
    v_summary,
    jsonb_build_object(
      'targetTaskId', v_target.id,
      'verdict', v_verdict,
      'round', v_round,
      'roundsLimit', v_round_limit,
      'independent', v_independent,
      'independentBinding', v_independent_binding,
      'verifierAgentId', p_entity.id,
      'authorAgentId', v_author,
      'claims', v_claims
    ),
    v_evidence,
    jsonb_build_object('schema', 'aurora.verification.v1', 'verificationLevel', v_target.verification_level)
  )
  returning id into v_report_id;

  -- A45: 통과한 결과 보고서는 verified 로 표시한다(브리핑의 '검증된 보고서'가 늘 0 이던 원인).
  if v_verdict in ('pass', 'pass_with_caveat') and v_independent then
    update app_private.reports r
       set status = 'verified'
     where r.id = (
       select latest.id from app_private.reports latest
        where latest.task_id = v_target.id and latest.kind = 'result'
        order by latest.created_at desc, latest.id desc limit 1
     )
       and r.status = 'submitted';
  end if;

  update app_private.tasks t
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = t.version + 1
   where t.id = v_verify.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    p_entity.id,
    'verification.submitted',
    'task',
    v_target.id,
    case when v_verdict in ('pass', 'pass_with_caveat') then 'info' else 'warning' end,
    jsonb_build_object(
      'verifyTaskId', v_verify.id,
      'reportId', v_report_id,
      'verdict', v_verdict,
      'round', v_round,
      'independent', v_independent,
      'targetStatus', v_new_status
    )
  );

  if v_verdict = 'needs_revision' and v_new_status = 'open' then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (p_entity.id, 'task.reopened_for_revision', 'task', v_target.id,
            jsonb_build_object('round', v_round, 'verifyTaskId', v_verify.id));
  end if;

  if v_round > v_round_limit and v_new_status = 'blocked' then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (p_entity.id, 'verification.rounds_exhausted', 'task', v_target.id,
            jsonb_build_object('round', v_round, 'limit', v_round_limit, 'verdict', v_verdict));
  end if;

  if v_new_status = 'waiting_approval' then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (p_entity.id, 'approval.requested', 'task', v_target.id,
            jsonb_build_object(
              'payloadHash', v_hash.hash,
              'expiresAt', now() + make_interval(mins => app_private.approval_ttl_minutes()),
              'verificationLevel', v_target.verification_level,
              'risk', v_target.risk
            ));
  end if;

  return app_private.json_response(
    true,
    'OK',
    '검증 결과를 제출했습니다.',
    jsonb_build_object(
      'reportId', v_report_id,
      'verdict', v_verdict,
      'targetTaskId', v_target.id,
      'targetStatus', v_new_status,
      'verificationRound', v_round,
      'roundsLimit', v_round_limit,
      'independent', v_independent,
      'independentBinding', v_independent_binding,
      'approvalRequired', v_new_status = 'waiting_approval',
      'approvalExpiresAt', case when v_new_status = 'waiting_approval'
                                 then (select t.approval_expires_at from app_private.tasks t where t.id = v_target.id)
                                 else null end,
      'verifyTaskStatus', (select t.status from app_private.tasks t where t.id = v_verify.id)
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 5. 같은 업무의 결과가 새로 오면 이전 결과는 superseded 로 표시한다
-- 보존 정리(P7)는 superseded·archived 만 대상으로 보는데, 이 상태로 바꾸는 코드가 없었다.
-- 삭제는 여전히 관리자가 검증된 백업 뒤에만 한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.reports_supersede_previous()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kind = 'result' and new.task_id is not null then
    update app_private.reports r
       set status = 'superseded'
     where r.task_id = new.task_id
       and r.kind = 'result'
       and r.id <> new.id
       -- 검증을 통과했더라도 반려돼 다시 제출됐으면 이전 결과다.
       and r.status in ('submitted', 'verified')
       and r.created_at <= new.created_at;
  end if;

  return null;
end;
$$;

revoke all on function app_private.reports_supersede_previous() from public, anon, authenticated;

drop trigger if exists reports_supersede_previous on app_private.reports;
create trigger reports_supersede_previous
  after insert on app_private.reports
  for each row execute function app_private.reports_supersede_previous();

-- ---------------------------------------------------------------------------
-- 6. v1_decide_approval — 기한이 지난 승인도 반려할 수 있고, renew 로 기한을 다시 시작한다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_decide_approval(p_task_id uuid, p_decision text, p_note text DEFAULT NULL::text, p_payload_hash text DEFAULT NULL::text, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_task app_private.tasks;
  v_hash record;
  v_decision text := coalesce(p_decision, '');
  v_note text := left(btrim(coalesce(p_note, '')), 2000);
  v_stop jsonb;
  v_from text;
  v_to text;
  v_policy_version integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '승인·반려는 관리자만 할 수 있습니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_decide_approval',
      jsonb_build_object(
        'taskId', p_task_id,
        'decision', coalesce(p_decision, ''),
        'note', left(btrim(coalesce(p_note, '')), 2000),
        'payloadHash', p_payload_hash
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false,
        'RETRY_LATER',
        '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  if v_decision not in ('approve', 'reject', 'renew') then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결정은 approve·reject·renew 중 하나입니다.',
      jsonb_build_object('field', 'p_decision')
    );
  elsif p_task_id is null then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  else
    select t.* into v_task from app_private.tasks t where t.id = p_task_id for update;

    if v_task.id is null then
      v_response := app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    elsif v_task.status <> 'waiting_approval' then
      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '승인 대기(waiting_approval) 상태의 업무만 결정할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_AWAITING_APPROVAL', 'status', v_task.status)
      );
    elsif v_decision = 'renew' then
      -- A45: 기한(기본 24시간)이 지나면 승인·반려·검수가 모두 막혀 취소밖에 할 수 없었다.
      --   내용이 요청 때와 같을 때만 기한을 다시 준다. 승인 자체는 아니다.
      select * into v_hash from app_private.approval_payload_hash(v_task);

      if v_task.approval_payload_hash is null or v_task.approval_payload_hash <> v_hash.hash then
        v_response := app_private.json_response(
          false,
          'CONFLICT',
          '승인 요청 뒤에 내용이 바뀌어 기한을 늘릴 수 없습니다. 반려하면 다시 작업·검증합니다.',
          jsonb_build_object('reason', 'APPROVAL_PAYLOAD_CHANGED')
        );
      else
        update app_private.tasks t
           set approval_requested_at = now(),
               approval_expires_at = now() + make_interval(mins => app_private.approval_ttl_minutes()),
               version = t.version + 1
         where t.id = v_task.id
        returning * into v_task;

        insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
        values (v_entity.id, 'approval.renewed', 'task', v_task.id,
                jsonb_build_object('payloadHash', v_task.approval_payload_hash,
                                   'expiresAt', v_task.approval_expires_at, 'note', v_note));

        v_response := app_private.json_response(
          true,
          'OK',
          '승인 기한을 다시 시작했습니다.',
          jsonb_build_object(
            'task', app_private.task_json(v_task),
            'decision', 'renew',
            'fromStatus', v_task.status,
            'toStatus', v_task.status,
            'approvalExpiresAt', v_task.approval_expires_at
          )
        );
      end if;
    elsif v_decision = 'approve'
          and v_task.approval_expires_at is not null and v_task.approval_expires_at <= now() then
      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
      values (v_entity.id, 'approval.denied', 'task', v_task.id, 'warning',
              jsonb_build_object('reason', 'APPROVAL_EXPIRED', 'expiresAt', v_task.approval_expires_at));

      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '승인 기한이 지났습니다. 기한을 다시 시작한 뒤 승인하거나 반려하세요.',
        jsonb_build_object('reason', 'APPROVAL_EXPIRED', 'expiresAt', v_task.approval_expires_at)
      );
    elsif v_decision = 'approve' then
      v_stop := app_private.emergency_stop_active(v_entity, null);

      if v_stop is not null then
        v_response := app_private.json_response(
          false,
          'BLOCKED',
          '긴급 정지가 켜져 있어 승인할 수 없습니다. 정지를 해제한 뒤 다시 결정하세요.',
          jsonb_build_object('reason', 'EMERGENCY_STOP_ACTIVE', 'stop', v_stop)
        );
      else
        select * into v_hash from app_private.approval_payload_hash(v_task);
        if v_task.approval_payload_hash is null
           or v_task.approval_payload_hash <> v_hash.hash
           or (p_payload_hash is not null and p_payload_hash <> v_task.approval_payload_hash) then
          insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
          values (v_entity.id, 'approval.denied', 'task', v_task.id, 'warning',
                  jsonb_build_object(
                    'reason', 'APPROVAL_PAYLOAD_CHANGED',
                    'requestedHash', v_task.approval_payload_hash,
                    'currentHash', v_hash.hash
                  ));

          v_response := app_private.json_response(
            false,
            'CONFLICT',
            '승인 요청 이후 payload·결과가 바뀌어 승인할 수 없습니다. 새 검증·승인을 요청하세요.',
            jsonb_build_object('reason', 'APPROVAL_PAYLOAD_CHANGED')
          );
        else
          v_from := v_task.status;
          v_to := 'done';

          update app_private.tasks t
             set status = 'done',
                 finished_at = now(),
                 approval_decision = 'approve',
                 approval_decided_at = now(),
                 approval_decided_by = v_entity.id,
                 version = t.version + 1
           where t.id = v_task.id;

          select coalesce(max(version), 0) + 1 into v_policy_version
            from app_private.policies p
           where p.policy_key = 'approval.' || v_task.id::text;

          insert into app_private.policies (policy_key, kind, state, version, data, approved_by)
          values (
            'approval.' || v_task.id::text,
            'approval',
            'active',
            v_policy_version,
            jsonb_build_object(
              'taskId', v_task.id,
              'decision', 'approve',
              'payloadHash', v_task.approval_payload_hash,
              'approvalRequestedAt', v_task.approval_requested_at,
              'note', v_note,
              'by', v_entity.id
            ),
            v_entity.id
          );

          insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
          values (v_entity.id, 'approval.granted', 'task', v_task.id,
                  jsonb_build_object(
                    'fromStatus', v_from,
                    'toStatus', v_to,
                    'payloadHash', v_task.approval_payload_hash,
                    'verificationLevel', v_task.verification_level,
                    'risk', v_task.risk
                  ));

          v_response := app_private.json_response(
            true,
            'OK',
            '승인했습니다.',
            jsonb_build_object(
              'task', app_private.task_json((select t from app_private.tasks t where t.id = v_task.id)),
              'decision', 'approve',
              'fromStatus', v_from,
              'toStatus', v_to,
              'payloadHash', v_task.approval_payload_hash
            )
          );
        end if;
      end if;
    else
      v_from := v_task.status;
      v_to := 'open';

      update app_private.tasks t
         set status = 'open',
             claimed_by = null,
             locked_until = null,
             lease_started_at = null,
             approval_decision = 'reject',
             approval_decided_at = now(),
             approval_decided_by = v_entity.id,
             version = t.version + 1
       where t.id = v_task.id;

      select coalesce(max(version), 0) + 1 into v_policy_version
        from app_private.policies p
       where p.policy_key = 'approval.' || v_task.id::text;

      insert into app_private.policies (policy_key, kind, state, version, data, approved_by)
      values (
        'approval.' || v_task.id::text,
        'approval',
        'active',
        v_policy_version,
        jsonb_build_object(
          'taskId', v_task.id,
          'decision', 'reject',
          'payloadHash', v_task.approval_payload_hash,
          'note', v_note,
          'by', v_entity.id
        ),
        v_entity.id
      );

      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
      values (v_entity.id, 'approval.rejected', 'task', v_task.id,
              jsonb_build_object('fromStatus', v_from, 'toStatus', v_to, 'note', v_note));

      v_response := app_private.json_response(
        true,
        'OK',
        '반려했습니다. 업무를 다시 열어 재작업할 수 있게 했습니다.',
        jsonb_build_object(
          'task', app_private.task_json((select t from app_private.tasks t where t.id = v_task.id)),
          'decision', 'reject',
          'fromStatus', v_from,
          'toStatus', v_to
        )
      );
    end if;
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 7. cancel_task_impl — 계획을 중지하면 하위 업무도 멈춘다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.cancel_task_impl(p_entity app_private.entities, p_task_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_task app_private.tasks;
  v_from text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_children integer := 0;
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 업무를 취소할 수 있습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_reason is not null and character_length(v_reason) > 1000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '취소 사유는 1000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_reason')
    );
  end if;

  select tk.*
    into v_task
    from app_private.tasks tk
   where tk.id = p_task_id
     for update;

  if not found then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  v_from := v_task.status;

  -- A45: 계획(PLAN)을 중지하면 아직 끝나지 않은 하위 업무도 함께 멈춘다. 전에는 계획만 취소되고
  --   하위 업무는 열린 채로 남아 실행자가 계속 가져갔다. 이미 제출된 결과는 버리지 않는다.
  if v_task.kind = 'PLAN' and v_from <> 'cancelled' then
    with stopped as (
      update app_private.tasks c
         set status = 'cancelled',
             locked_until = null,
             lease_started_at = null,
             finished_at = now(),
             version = c.version + 1
       where c.id <> v_task.id
         and (c.root_task_id = v_task.id or c.parent_task_id = v_task.id)
         and c.status in ('waiting_dependency', 'waiting_approval', 'open', 'claimed', 'blocked')
      returning c.id
    ), logged as (
      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
      select p_entity.id, 'task.cancelled', 'task', s.id,
             jsonb_build_object('reason', v_reason, 'cancelledWithPlan', v_task.id)
        from stopped s
      returning 1
    )
    select count(*)::integer into v_children from logged;

    if v_from = 'done' and v_children > 0 then
      return app_private.json_response(
        true,
        'OK',
        '계획은 이미 끝났고, 남은 하위 업무를 취소했습니다.',
        jsonb_build_object('task', app_private.task_brief_json(v_task), 'fromStatus', v_from,
                           'toStatus', v_from, 'cancelledChildren', v_children)
      );
    end if;
  end if;

  if v_from in ('done', 'cancelled') or not app_private.task_transition_allowed(v_from, 'cancelled') then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 끝난 업무는 취소할 수 없습니다.',
      jsonb_build_object(
        'reason', 'TASK_TERMINAL',
        'fromStatus', v_from,
        'task', app_private.task_brief_json(v_task)
      )
    );
  end if;

  update app_private.tasks tk
     set status = 'cancelled',
         locked_until = null,
         lease_started_at = null,
         finished_at = now(),
         version = tk.version + 1
   where tk.id = v_task.id
  returning * into v_task;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.cancelled',
    'task',
    v_task.id,
    jsonb_build_object(
      'fromStatus', v_from,
      'reason', v_reason,
      'previousClaimedBy', v_task.claimed_by,
      'version', v_task.version
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '업무를 취소했습니다.',
    jsonb_build_object('task', app_private.task_brief_json(v_task), 'fromStatus', v_from, 'toStatus', 'cancelled',
                       'cancelledChildren', v_children)
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. review_task_impl — 시작할 수 없는 상태로 다시 여는 것을 막고, 실패한 선행 업무를 빼고 여는 선택지를 준다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.review_task_impl(p_entity app_private.entities, p_task_id uuid, p_decision text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_task app_private.tasks;
  v_from text;
  v_to text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_dead uuid[];
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 검수·완료 처리할 수 있습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if p_decision is null or p_decision not in ('done', 'rework', 'blocked', 'reopen', 'reopen_without_failed') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결정은 done, rework, blocked, reopen, reopen_without_failed 중 하나여야 합니다.',
      jsonb_build_object('field', 'p_decision')
    );
  end if;

  if v_note is not null and character_length(v_note) > 2000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '메모는 2000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_note')
    );
  end if;

  select tk.*
    into v_task
    from app_private.tasks tk
   where tk.id = p_task_id
     for update;

  if not found then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  v_from := v_task.status;
  v_to := case p_decision
            when 'done' then 'done'
            when 'rework' then 'open'
            when 'blocked' then 'blocked'
            else 'open'
          end;

  if (p_decision in ('done', 'rework', 'blocked') and v_from <> 'submitted')
     or (p_decision in ('reopen', 'reopen_without_failed') and v_from <> 'blocked') then
    return app_private.json_response(
      false,
      'CONFLICT',
      case p_decision
        when 'done' then '제출(submitted)된 업무만 검수할 수 있습니다.'
        when 'rework' then '제출(submitted)된 업무만 검수할 수 있습니다.'
        when 'blocked' then '제출(submitted)된 업무만 검수할 수 있습니다.'
        else '차단(blocked) 상태의 업무만 다시 열 수 있습니다.'
      end,
      jsonb_build_object(
        'reason', 'INVALID_TRANSITION',
        'fromStatus', v_from,
        'toStatus', v_to,
        'task', app_private.task_brief_json(v_task)
      )
    );
  end if;

  -- A45: 선행 업무가 취소·실패로 끝났으면 다시 열어도 아무도 가져갈 수 없는 open 이 된다.
  --   조용히 열지 않고 알려 주며, 관리자가 원하면 그 선행 업무를 빼고 연다.
  if v_to = 'open' then
    select coalesce(array_agg(d.id), '{}'::uuid[])
      into v_dead
      from app_private.tasks d
     where d.id = any (v_task.depends_on)
       and d.status in ('cancelled', 'failed');

    if cardinality(v_dead) > 0 then
      if p_decision <> 'reopen_without_failed'
         or (v_task.kind = 'VERIFY' and v_task.verification_target_task_id = any (v_dead)) then
        return app_private.json_response(
          false,
          'CONFLICT',
          case when v_task.kind = 'VERIFY' and v_task.verification_target_task_id = any (v_dead)
               then '검증할 대상 업무가 끝나 버려 다시 열 수 없습니다.'
               else '먼저 끝나야 할 업무가 취소되었거나 실패해서, 그대로 열면 아무도 시작할 수 없습니다.' end,
          jsonb_build_object(
            'reason', 'DEPENDENCY_DEAD',
            'canSkip', not (v_task.kind = 'VERIFY' and v_task.verification_target_task_id = any (v_dead)),
            'dependencies', (
              select jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'status', d.status))
                from app_private.tasks d where d.id = any (v_dead)
            )
          )
        );
      end if;
    end if;
  end if;

  update app_private.tasks tk
     set status = v_to,
         depends_on = case
                        when p_decision = 'reopen_without_failed'
                        then array(select x from unnest(tk.depends_on) x where not (x = any (v_dead)))
                        else tk.depends_on
                      end,
         claimed_by = case when v_to = 'open' then null else tk.claimed_by end,
         assigned_to = case
                         when v_to = 'open' and tk.assigned_to = tk.claimed_by then null
                         else tk.assigned_to
                       end,
         locked_until = case when v_to = 'open' then null else tk.locked_until end,
         lease_started_at = case when v_to = 'open' then null else tk.lease_started_at end,
         last_heartbeat_at = case when v_to = 'open' then null else tk.last_heartbeat_at end,
         heartbeat_count = case when v_to = 'open' then 0 else tk.heartbeat_count end,
         finished_at = case when v_to = 'done' then now() else null end,
         version = tk.version + 1
   where tk.id = v_task.id
  returning * into v_task;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.reviewed',
    'task',
    v_task.id,
    jsonb_build_object(
      'decision', p_decision,
      'fromStatus', v_from,
      'toStatus', v_task.status,
      'note', v_note,
      'skippedDependencies', case when p_decision = 'reopen_without_failed' then to_jsonb(v_dead) end,
      'version', v_task.version
    )
  );

  return app_private.json_response(
    true,
    'OK',
    case p_decision
      when 'done' then '업무를 완료 처리했습니다.'
      when 'rework' then '업무를 다시 열었습니다. 다음 실행자가 가져갈 수 있습니다.'
      when 'blocked' then '업무를 차단 상태로 남겼습니다.'
      else '차단된 업무를 다시 열었습니다.'
    end,
    jsonb_build_object(
      'task', app_private.task_json(v_task),
      'decision', p_decision,
      'fromStatus', v_from,
      'toStatus', v_task.status
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 9. reclaim_expired_leases_impl — 임대 만료 재시도에도 한도를 둔다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.reclaim_expired_leases_impl(p_actor uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row app_private.tasks;
  v_updated app_private.tasks;
  v_ids uuid[] := array[]::uuid[];
  v_count integer := 0;
  v_effect_pending boolean;
  v_next_status text;
  v_exhausted boolean;
  v_max_attempts integer := 1 + app_private.retry_attempt_limit();
begin
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '회수 건수는 1건 이상 200건 이하여야 합니다.',
      jsonb_build_object('field', 'p_limit')
    );
  end if;

  for v_row in
    select tk.*
      from app_private.tasks tk
     where tk.status = 'claimed'
       and tk.locked_until is not null
       and tk.locked_until <= now()
     order by tk.locked_until asc
     limit p_limit
     for update skip locked
  loop
    select exists(select 1 from app_private.effect_keys e where e.task_id=v_row.id and e.state in ('prepared','committed'))
      into v_effect_pending;
    -- A45: 명세 §10(기본 재시도 2회)을 임대 만료에도 적용한다. 전에는 응답 없이 끝나는 업무가
    --   끝없이 다시 열렸다. 한도를 넘으면 blocked 로 보내 사람이 다시 열 수 있게 둔다.
    v_exhausted := not v_effect_pending and v_row.attempt_count >= v_max_attempts;
    v_next_status := case when v_effect_pending or v_exhausted then 'blocked' else 'open' end;
    update app_private.tasks tk
       set status = v_next_status,
           failure_code = case when v_effect_pending then 'EXTERNAL_EFFECT_UNKNOWN'
                               when v_exhausted then 'LEASE_TIMEOUT'
                               else tk.failure_code end,
           failure_reported_at = case when v_effect_pending or v_exhausted then now()
                                      else tk.failure_reported_at end,
           claimed_by = null,
           -- `v1_claim_task` copies the claimant into assigned_to; drop that
           -- implicit assignment so the reclaimed task is really available.
           assigned_to = case when tk.assigned_to = tk.claimed_by then null else tk.assigned_to end,
           locked_until = null,
           lease_started_at = null,
           last_heartbeat_at = null,
           heartbeat_count = 0,
           version = tk.version + 1
     where tk.id = v_row.id
    returning * into v_updated;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (
      p_actor,
      'task.lease_reclaimed',
      'task',
      v_updated.id,
      jsonb_build_object(
        'reason', case when v_effect_pending then 'EXTERNAL_EFFECT_UNKNOWN'
                       when v_exhausted then 'RETRY_EXHAUSTED'
                       else 'LEASE_EXPIRED' end,
        'retryLimit', v_max_attempts - 1,
        'nextStatus', v_next_status,
        'previousClaimedBy', v_row.claimed_by,
        'leaseExpiredAt', v_row.locked_until,
        'lastHeartbeatAt', v_row.last_heartbeat_at,
        'heartbeatCount', v_row.heartbeat_count,
        'attemptCount', v_updated.attempt_count,
        'checkpointKept', v_updated.checkpoint <> '{}'::jsonb,
        'version', v_updated.version
      )
    );

    v_ids := v_ids || v_updated.id;
    v_count := v_count + 1;
  end loop;

  return app_private.json_response(
    true,
    'OK',
    case when v_count = 0 then '회수할 만료 임대가 없습니다.' else '만료된 임대를 회수했습니다.' end,
    jsonb_build_object(
      'reclaimed', v_count,
      'taskIds', to_jsonb(v_ids),
      'batchLimit', p_limit
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 10. task_context_for — 잘린 본문을 잘렸다고 알린다. 검증 대상은 먼저, 더 길게 준다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.task_context_for(p_entity app_private.entities, p_task_id uuid, p_lease_token uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor app_private.entities := p_entity;
  v_task app_private.tasks;
  v_record record;
  v_item jsonb;
  v_used integer := 0;
  v_budget integer := 12288;
  v_memory jsonb := '[]'::jsonb;
  v_predecessors jsonb := '[]'::jsonb;
  v_truncated boolean := false;
  v_text text;
  v_text_limit integer;
begin
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  select t.* into v_task from app_private.tasks t where t.id = p_task_id;
  if v_task.id is null or v_actor.role not in ('admin', 'agent')
     or v_task.status <> 'claimed' or v_task.locked_until <= now()
     or (v_actor.role <> 'admin' and (
       v_task.claimed_by is distinct from v_actor.id or p_lease_token is null
       or v_task.lease_token is distinct from p_lease_token
     )) then
    return app_private.json_response(false, 'FORBIDDEN', '유효한 업무 임대가 필요합니다.');
  end if;

  -- Explicit dependencies in the same root and thread only. Do not return raw
  -- result JSON or unrelated thread messages. A VERIFY target can be submitted
  -- rather than done, as the verifier exists to decide its result.
  for v_record in
    select distinct on (t.id = v_task.verification_target_task_id, r.task_id) r.id, r.task_id, t.title, r.summary, r.status,
           r.body ->> 'body' as body_text, r.body ->> 'sourceUrl' as source_url,
           r.body ->> 'observedAt' as observed_at, r.created_at
      from app_private.tasks t join app_private.reports r on r.task_id = t.id
     where t.id = any(v_task.depends_on)
       and v_task.root_task_id is not null and t.root_task_id = v_task.root_task_id
       and t.thread_id is not distinct from v_task.thread_id
       and (t.status = 'done' or (v_task.kind = 'VERIFY' and t.id = v_task.verification_target_task_id and t.status = 'submitted'))
       and r.kind in ('result', 'correction') and r.status in ('submitted', 'verified')
       and (v_actor.role = 'admin' or not app_private.restricted_to_admin(t.payload))
       and (v_actor.role = 'admin' or not app_private.restricted_to_admin(r.body))
       and not app_private.looks_like_secret(r.summary)
       and not app_private.looks_like_secret(coalesce(r.body ->> 'body',''))
       and not app_private.looks_like_secret(coalesce(r.body ->> 'sourceUrl',''))
     order by t.id = v_task.verification_target_task_id desc nulls last, r.task_id, r.created_at desc, r.id
     limit 13
  loop
    if jsonb_array_length(v_predecessors) >= 12 then v_truncated := true; exit; end if;
    -- A45: 본문을 자르고도 truncated=false 로 알려 검증자가 일부만 보고 판정했다. 잘랐으면
    --   항목과 전체에 표시한다. 전문은 v1_agent_api 의 report(sourceReportId)로 읽는다.
    v_text := v_record.summary || E'\n' || coalesce(v_record.body_text, '');
    v_text_limit := case when v_record.task_id = v_task.verification_target_task_id then 3000 else 1200 end;
    if character_length(v_text) > v_text_limit then v_truncated := true; end if;
    v_item := jsonb_build_object('id', v_record.id, 'title', left(v_record.title, 200),
      'text', left(v_text, v_text_limit),
      'truncated', character_length(v_text) > v_text_limit,
      'fullLength', character_length(v_text),
      'state', v_record.status, 'sourceReportId', v_record.id,
      'sourceUrl', left(v_record.source_url, 512),
      'observedAt', left(coalesce(v_record.observed_at, v_record.created_at::text), 64));
    if v_used + octet_length(v_item::text) > v_budget then v_truncated := true; exit; end if;
    v_used := v_used + octet_length(v_item::text);
    v_predecessors := v_predecessors || jsonb_build_array(v_item);
  end loop;

  for v_record in
    select k.id,k.title,k.key,k.body_md,k.truth_state,k.source_report_id,k.version
      from app_private.knowledge k
     where k.status = 'active' and k.valid_from <= now()
       and (k.valid_until is null or k.valid_until > now())
       and k.truth_state in ('user_directive','verified_fact','observed')
       and k.sensitivity in ('public','internal')
       and (
         (k.scope = 'task' and k.scope_entity_id = v_task.id)
         or (k.scope = 'agent' and k.workspace_id is null and k.project_id is null
             and (k.agent_id = v_actor.id or k.scope_entity_id = v_actor.id))
         or (k.scope = 'global' and k.sensitivity = 'public' and k.workspace_id is null
             and k.project_id is null and k.scope_entity_id is null and k.agent_id is null)
       )
       and not app_private.looks_like_secret(k.body_md)
       and not app_private.looks_like_secret(coalesce(k.title,k.key))
     order by case k.scope when 'task' then 0 when 'agent' then 1 else 2 end,
              case k.truth_state when 'user_directive' then 0 when 'verified_fact' then 1 else 2 end,
              k.valid_from desc,k.version desc,k.id
     limit 13
  loop
    if jsonb_array_length(v_memory) >= 12 then v_truncated := true; exit; end if;
    if character_length(v_record.body_md) > 1000 then v_truncated := true; end if;
    v_item := jsonb_build_object('id',v_record.id,'title',left(coalesce(v_record.title,v_record.key),200),
      'text',left(v_record.body_md,1000),'truncated',character_length(v_record.body_md) > 1000,'state',v_record.truth_state,
      'sourceReportId',v_record.source_report_id,'version',v_record.version);
    if v_used + octet_length(v_item::text) > v_budget then v_truncated := true; exit; end if;
    v_used := v_used + octet_length(v_item::text);
    v_memory := v_memory || jsonb_build_array(v_item);
  end loop;
  return app_private.json_response(true,'OK','OK',jsonb_build_object(
    'taskId',v_task.id,'memory',v_memory,'predecessors',v_predecessors,
    'usedBytes',v_used,'budgetBytes',v_budget,'truncated',v_truncated,
    'scopeNote','업무·본인 에이전트·공개 전역 기억만 자동 제공. workspace/project 및 민감 기억은 별도 권한 검증 전 제외.'
  ));
end;
$function$;

-- ---------------------------------------------------------------------------
-- 11. v1_get_ops_summary — 실제로 쓰는 이벤트 이름으로 임대 지표를 센다(전에는 항상 0)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.v1_get_ops_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_ready integer := 0;
  v_oldest_ready timestamptz;
  v_queue jsonb;
  v_claims integer := 0;
  v_lease_expired integer := 0;
  v_done integer := 0;
  v_failed integer := 0;
  v_retried integer := 0;
  v_retry_sum integer := 0;
  v_approvals integer := 0;
  v_approval_oldest timestamptz;
  v_effect_unknown integer := 0;
  v_prepared integer := 0;
  v_verified integer := 0;
  v_bindings integer := 0;
  v_events jsonb;
  v_last_event timestamptz;
  v_size bigint;
  v_limit bigint := app_private.db_free_limit_bytes();
  v_ratio numeric;
  v_incidents jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관제 화면은 관리자만 조회합니다.');
  end if;

  -- Ready backlog: open and not waiting on an unfinished predecessor.
  select count(*)::integer, min(t.created_at)
    into v_ready, v_oldest_ready
    from app_private.tasks t
   where t.status = 'open'
     and not exists (
       select 1
         from unnest(t.depends_on) as dep(id)
         join app_private.tasks d on d.id = dep.id
        where d.status <> 'done'
     );

  select jsonb_build_object(
           'open', count(*) filter (where status = 'open')::integer,
           'waitingDependency', count(*) filter (where status = 'waiting_dependency')::integer,
           'waitingApproval', count(*) filter (where status = 'waiting_approval')::integer,
           'claimed', count(*) filter (where status = 'claimed')::integer,
           'submitted', count(*) filter (where status = 'submitted')::integer,
           'blocked', count(*) filter (where status = 'blocked')::integer,
           'oldestOpenAgeSeconds', coalesce(
             extract(epoch from now() - min(created_at) filter (where status in ('open', 'waiting_dependency')))::integer,
             null
           ),
           'staleLeases', count(*) filter (where status = 'claimed' and locked_until is not null and locked_until <= now())::integer,
           'activeLeases', count(*) filter (where status = 'claimed' and locked_until > now())::integer
         )
    into v_queue
    from app_private.tasks;

  select count(*) filter (where event_type in ('task.claimed', 'task_claimed'))::integer,
         count(*) filter (where event_type in ('task.lease_reclaimed', 'lease_expired'))::integer
    into v_claims, v_lease_expired
    from app_private.events
   where created_at > now() - interval '7 days';

  select count(*) filter (where status = 'done')::integer,
         count(*) filter (where status = 'failed')::integer
    into v_done, v_failed
    from app_private.tasks
   where finished_at is not null
     and finished_at > now() - interval '7 days';

  select count(*)::integer, coalesce(sum(greatest(attempt_count - 1, 0)), 0)::integer
    into v_retried, v_retry_sum
    from app_private.tasks
   where attempt_count > 1
     and updated_at > now() - interval '7 days';

  select count(*)::integer, min(approval_requested_at)
    into v_approvals, v_approval_oldest
    from app_private.tasks
   where status = 'waiting_approval';

  select count(*)::integer into v_effect_unknown
    from app_private.tasks
   where failure_code = 'EXTERNAL_EFFECT_UNKNOWN';

  select count(*)::integer into v_prepared
    from app_private.effect_keys
   where state = 'prepared';

  select count(*) filter (
           where lifecycle in ('active', 'probation', 'reserve')
             and availability = 'available_observed'
             and availability_observed_at is not null
             and availability_observed_at > now() - interval '7 days'
         )::integer,
         count(*) filter (where lifecycle is distinct from 'eos')::integer
    into v_verified, v_bindings
    from app_private.entities
   where kind = 'binding';

  select jsonb_build_object(
           'last24h', count(*) filter (where created_at > now() - interval '24 hours')::integer,
           'errorsLast24h', count(*) filter (
             where created_at > now() - interval '24 hours' and severity in ('warning', 'critical')
           )::integer,
           'bySeverity', jsonb_build_object(
             'debug', count(*) filter (where created_at > now() - interval '24 hours' and severity = 'debug')::integer,
             'info', count(*) filter (where created_at > now() - interval '24 hours' and severity = 'info')::integer,
             'warning', count(*) filter (where created_at > now() - interval '24 hours' and severity = 'warning')::integer,
             'critical', count(*) filter (where created_at > now() - interval '24 hours' and severity = 'critical')::integer
           )
         ),
         max(created_at)
    into v_events, v_last_event
    from app_private.events;

  v_size := app_private.db_size_bytes();
  if v_size is not null and v_limit > 0 then
    v_ratio := round(v_size::numeric / v_limit::numeric, 4);
  end if;

  v_incidents := coalesce((
    select jsonb_agg(item order by at desc)
      from (
        select jsonb_build_object(
                 'type', 'failed_task',
                 'severity', 'important',
                 'title', t.title,
                 'detail', coalesce(t.failure_code, '실패'),
                 'taskId', t.id,
                 'at', coalesce(t.finished_at, t.updated_at)
               ) as item,
               coalesce(t.finished_at, t.updated_at) as at
          from app_private.tasks t
         where t.status = 'failed'
        union all
        select jsonb_build_object(
                 'type', 'blocked_task',
                 'severity', 'important',
                 'title', t.title,
                 'detail', coalesce(t.failure_code, '차단'),
                 'taskId', t.id,
                 'at', t.updated_at
               ),
               t.updated_at
          from app_private.tasks t
         where t.status = 'blocked'
        union all
        select jsonb_build_object(
                 'type', 'effect_unknown',
                 'severity', 'critical',
                 'title', t.title,
                 'detail', '외부 효과 결과 미확인',
                 'taskId', t.id,
                 'at', coalesce(t.failure_reported_at, t.updated_at)
               ),
               coalesce(t.failure_reported_at, t.updated_at)
          from app_private.tasks t
         where t.failure_code = 'EXTERNAL_EFFECT_UNKNOWN'
        union all
        select jsonb_build_object(
                 'type', 'stale_lease',
                 'severity', 'important',
                 'title', t.title,
                 'detail', '임대 ' || to_char(t.locked_until, 'MM-DD HH24:MI') || ' 만료',
                 'taskId', t.id,
                 'at', t.locked_until
               ),
               t.locked_until
          from app_private.tasks t
         where t.status = 'claimed'
           and t.locked_until is not null
           and t.locked_until <= now()
        union all
        select jsonb_build_object(
                 'type', 'quota_confirmed',
                 'severity', 'important',
                 'title', b.name,
                 'detail', '한도 소진 확인',
                 'bindingId', b.id,
                 'at', coalesce(b.availability_observed_at, b.updated_at)
               ),
               coalesce(b.availability_observed_at, b.updated_at)
          from app_private.entities b
         where b.kind = 'binding'
           and b.availability = 'quota_exhausted_confirmed'
       ) incidents
     limit 20
  ), '[]'::jsonb);

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'observedAt', now(),
      'window', jsonb_build_object('days', 7, 'hours24', 24),
      'tasks', jsonb_build_object(
        'readyBacklog', v_ready,
        'oldestReadyAgeSeconds', case
          when v_oldest_ready is null then null
          else extract(epoch from now() - v_oldest_ready)::integer
        end,
        'queue', v_queue
      ),
      'leasing', jsonb_build_object(
        'claims7d', v_claims,
        'leaseExpired7d', v_lease_expired,
        'timeoutRate', case
          when v_claims = 0 then null
          else round(v_lease_expired::numeric / v_claims::numeric, 4)
        end,
        'note', '최근 7일에 가져간 횟수 중 시간 안에 끝내지 못해 회수된 비율입니다. 기록이 없으면 비워 둡니다.'
      ),
      'completion', jsonb_build_object(
        'measured', (v_done + v_failed) > 0,
        'rate', case
          when (v_done + v_failed) = 0 then null
          else round(v_done::numeric / (v_done + v_failed)::numeric, 4)
        end,
        'done7d', v_done,
        'failed7d', v_failed,
        'note', '최근 7일에 끝난 업무 중 done 비율입니다. 제출 후 검수 대기는 분모에서 뺍니다.'
      ),
      'retries', jsonb_build_object(
        'tasksRetried7d', v_retried,
        'retryCount7d', v_retry_sum
      ),
      'approvals', jsonb_build_object(
        'waiting', v_approvals,
        'oldestWaitingSeconds', case
          when v_approval_oldest is null then null
          else extract(epoch from now() - v_approval_oldest)::integer
        end
      ),
      'effects', jsonb_build_object(
        'effectUnknownTasks', v_effect_unknown,
        'preparedEffects', v_prepared,
        'note', '외부 효과가 확인되지 않은 업무는 읽기 전용 확인 전까지 재실행하지 않습니다.'
      ),
      'connections', jsonb_build_object(
        'verified', v_verified,
        'totalBindings', v_bindings,
        'windowHours', 168,
        'note', '최근 7일 안에 available_observed로 관측된 활성·수습·예비 바인딩만 셉니다. EOS·사용자 비활성은 제외합니다.'
      ),
      'events', v_events || jsonb_build_object('lastEventAt', v_last_event),
      'freeResources', jsonb_build_object(
        'db', jsonb_build_object(
          'observed', v_size is not null,
          'observedBytes', v_size,
          'observedAt', case when v_size is null then null else now() end,
          'limitBytes', v_limit,
          'limitSource', 'policy limit.db_free_bytes (기본 500MB, Supabase Free 2026-12-11 확인)',
          'ratio', v_ratio,
          'percent', case when v_ratio is null then null else round(v_ratio * 100, 2) end,
          'band', app_private.db_usage_band(v_ratio),
          'thresholds', jsonb_build_object(
            'normal', 0.5, 'tidyReview', 0.6, 'longTermRetention', 0.7,
            'backupVerify', 0.8, 'protect', 0.9
          )
        ),
        'providerQuota', jsonb_build_object(
          'state', 'unconfirmed',
          'note', 'Supabase 대시보드의 실제 사용량(egress·storage·Edge 호출)은 이 서버에서 조회할 수 없습니다. 확인값은 직접 입력 전에는 미확인으로 표시합니다.'
        ),
        'note', '용량은 서버가 측정한 DB 크기이며, 공급자 청구·쿼터와 같다고 주장하지 않습니다.'
      ),
      'incidents', v_incidents,
      'unobservable', jsonb_build_array(
        'AI 앱 내부에서 일어나는 행동(클릭·게시 완료 시점)은 서버에서 관측할 수 없습니다.',
        '외부 앱의 실제 예약 실행 여부는 마지막으로 관측된 값과 증거로만 표시합니다.',
        'Supabase egress·Storage·Edge 호출·CI 사용량은 대시보드 확인 전까지 미확인입니다.'
      )
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 12. v1_list_tasks — 업무·대화 ID 로도 찾고, 끝난 목록은 최근 것부터 보여 준다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_list_tasks(p_status text DEFAULT NULL::text, p_kind text DEFAULT NULL::text, p_ready_only boolean DEFAULT false, p_query text DEFAULT NULL::text, p_thread_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_query_id uuid := app_private.safe_uuid(p_query);
  v_newest boolean := false;
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 대기열 현황을 읽을 수 있다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '업무 대기열은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if v_status is not null and v_status not in (
    'waiting_dependency', 'waiting_approval', 'open', 'claimed', 'submitted',
    'done', 'blocked', 'cancelled', 'failed'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 업무 상태입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  if v_kind is not null and v_kind not in (
    'PLAN', 'EXECUTE', 'VERIFY', 'SYNTHESIZE', 'MAINTENANCE', 'SMOKE'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 업무 종류입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));
  -- A45: 끝난 쪽 목록은 최근 것이 먼저 보여야 한다. 오래된 것부터면 새 결과가 마지막 쪽에 묻힌다.
  v_newest := coalesce(v_status in ('submitted', 'done', 'cancelled', 'failed'), false);

  select count(*)::integer into v_total
    from app_private.tasks t
   where (v_status is null or t.status = v_status)
     and (v_kind is null or t.kind = v_kind)
     and (v_entity.role = 'admin' or coalesce(t.payload -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
     and (p_thread_id is null or t.thread_id = p_thread_id)
     and (
       v_query is null
       or t.title ilike '%' || v_query || '%'
       or coalesce(t.objective, '') ilike '%' || v_query || '%'
       or t.id = v_query_id
       or t.thread_id = v_query_id
       or t.root_task_id = v_query_id
     )
     and (
       not coalesce(p_ready_only, false)
       or (t.status = 'open' and not exists (
             select 1 from app_private.tasks d
              where d.id = any (t.depends_on) and d.status <> 'done'
           ))
     );

  select coalesce(jsonb_agg(item order by recent_at desc nulls last, status_rank, priority desc, created_at asc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.admin_task_json(t) || case
               -- R1: 선행 일감(dependsOn)에 restricted 가 섞이면 agent 에게는 그 제목·상태와 집계를 숨긴다.
               when v_entity.role <> 'admin' then jsonb_build_object(
                 'dependsOn', coalesce((
                   select jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'status', d.status)
                                    order by d.created_at asc)
                     from app_private.tasks d
                    where d.id = any (t.depends_on)
                      and not app_private.restricted_to_admin(d.payload)
                 ), '[]'::jsonb),
                 'waitingOn', (
                   select count(*)::integer
                     from app_private.tasks d
                    where d.id = any (t.depends_on)
                      and d.status <> 'done'
                      and not app_private.restricted_to_admin(d.payload)
                 )
               )
               else '{}'::jsonb
             end as item,
             case t.status
               when 'waiting_approval' then 0
               when 'failed' then 1
               when 'blocked' then 2
               when 'open' then 3
               when 'claimed' then 4
               when 'submitted' then 5
               when 'waiting_dependency' then 6
               when 'done' then 7
               else 8
             end as status_rank,
             case when v_newest then coalesce(t.finished_at, t.updated_at) end as recent_at,
             t.priority,
             t.created_at
        from app_private.tasks t
       where (v_status is null or t.status = v_status)
         and (v_kind is null or t.kind = v_kind)
         and (v_entity.role = 'admin' or coalesce(t.payload -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
         and (p_thread_id is null or t.thread_id = p_thread_id)
         and (
           v_query is null
           or t.title ilike '%' || v_query || '%'
           or coalesce(t.objective, '') ilike '%' || v_query || '%'
       or t.id = v_query_id
       or t.thread_id = v_query_id
       or t.root_task_id = v_query_id
         )
         and (
           not coalesce(p_ready_only, false)
           or (t.status = 'open' and not exists (
                 select 1 from app_private.tasks d
                  where d.id = any (t.depends_on) and d.status <> 'done'
               ))
         )
       order by recent_at desc nulls last, status_rank, t.priority desc, t.created_at asc, t.id
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'tasks', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 13. v1_list_thread_messages — 실행 결과도 대화에 보여 준다(전에는 완료된 종합만 보였다)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_list_thread_messages(p_thread_id uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_thread app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_messages jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_thread_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '대화 ID가 필요합니다.',
      jsonb_build_object('field', 'p_thread_id')
    );
  end if;

  select e.* into v_thread from app_private.entities e
   where e.id = p_thread_id and e.kind = 'thread';

  if v_thread.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 대화를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_thread_id')
    );
  end if;

  if not app_private.thread_visible(v_entity, v_thread.id) then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '이 대화를 읽을 권한이 없습니다.',
      jsonb_build_object('reason', 'THREAD_NOT_VISIBLE')
    );
  end if;

  select coalesce(jsonb_agg(m.message order by m.created_at asc), '[]'::jsonb)
    into v_messages
    from (
      select case when r.kind = 'result' then app_private.message_json(r) ||
          jsonb_build_object('threadId', v_thread.id, 'text', coalesce(r.body ->> 'body', r.summary),
            'taskTitle', t.title, 'taskStatus', t.status)
        else app_private.message_json(r) end as message, r.created_at
        from app_private.reports r
        left join app_private.tasks t on t.id = r.task_id
       where ((r.thread_id = v_thread.id and r.kind in ('message', 'rebuttal', 'correction', 'verification'))
          or (v_entity.role = 'admin' and t.thread_id = v_thread.id and t.kind not in ('PLAN', 'VERIFY')
              and t.status in ('submitted', 'waiting_approval', 'done')
              and r.kind = 'result' and r.status in ('submitted','verified')
              and coalesce(r.body ->> 'schema', '') <> 'aurora.task-failure.v1'
              and r.id = (select latest.id from app_private.reports latest where latest.task_id=t.id
                  and latest.kind='result' order by latest.created_at desc, latest.id desc limit 1)))
         and (v_entity.role = 'admin' or not app_private.restricted_to_admin(r.body))
       order by r.created_at desc
       limit v_limit
    ) m;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'thread', app_private.thread_json(v_thread),
      'messages', v_messages,
      'count', jsonb_array_length(v_messages)
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 14. 알림 — 해결된 알림은 스스로 정리되고, 확인한 알림은 같은 일로 다시 뜨지 않는다
--   전에는 ① 확인한 알림이 10분 뒤 다시 '안 읽음'이 되고 ② 이미 해결된 일이 계속 '안 읽음'으로
--   세어지고 ③ 닫은 알림은 같은 일이 정말 다시 생겨도 돌아오지 않았다(안내 문구와 반대).
-- ---------------------------------------------------------------------------
alter table app_private.notifications add column if not exists resolved_at timestamptz;

comment on column app_private.notifications.resolved_at is
  'A45: 원인이 사라진 것을 확인한 시각. null 이면 아직 해당 상태다. 다시 관측되면 null 로 돌아가고 안 읽음이 된다.';

create index if not exists notifications_open_idx
  on app_private.notifications (recipient_entity_id, state)
  where resolved_at is null;

-- ---------------------------------------------------------------------------
-- 14-1. 원인이 풀리는 순간 알림도 해결로 표시한다
-- 아래 sync_notifications 는 알림이나 홈을 열 때만 돈다. 확인한 문제가 풀렸다가 그 사이 화면을 열지
-- 않은 채 다시 생기면 같은 일이 이어진 것으로 보여, 새 문제가 '확인함'에 묻힌다. 그래서 상태가
-- 바뀔 때 바로 표시한다. 다시 관측되면 sync_notifications 가 안 읽음으로 돌린다.
-- ---------------------------------------------------------------------------
create or replace function app_private.tasks_close_notifications()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_kinds text[] := '{}'::text[];
begin
  if new.status is distinct from old.status then
    v_kinds := array_append(v_kinds, case old.status
      when 'waiting_approval' then 'approval'
      when 'blocked' then 'blocked'
      when 'failed' then 'failure'
      when 'claimed' then 'stale_lease'
      when 'open' then 'backlog'
    end);
  end if;

  -- 외부 효과 미확인은 업무를 다시 열어도 이어진다. 새로 보고되면 새 일로 본다.
  if old.failure_code = 'EXTERNAL_EFFECT_UNKNOWN'
     and (new.failure_code is distinct from old.failure_code
          or new.failure_reported_at is distinct from old.failure_reported_at
          or new.status in ('done', 'cancelled')) then
    v_kinds := array_append(v_kinds, 'effect_unknown');
  end if;

  update app_private.notifications n
     set resolved_at = now()
   where n.task_id = new.id
     and n.resolved_at is null
     and n.fingerprint in (select k || ':' || new.id::text from unnest(v_kinds) k where k is not null);

  return null;
end;
$$;

revoke all on function app_private.tasks_close_notifications() from public, anon, authenticated;

drop trigger if exists tasks_close_notifications on app_private.tasks;
create trigger tasks_close_notifications
  after update of status, failure_code, failure_reported_at on app_private.tasks
  for each row execute function app_private.tasks_close_notifications();

create or replace function app_private.bindings_close_notifications()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update app_private.notifications n
     set resolved_at = now()
   where n.resolved_at is null
     and ((n.fingerprint = 'quota:' || new.id::text
           and new.availability is distinct from 'quota_exhausted_confirmed')
       or (n.fingerprint = 'connection:' || new.id::text
           and new.availability is distinct from 'connection_error_confirmed'
           and new.lifecycle is distinct from 'eos'));

  return null;
end;
$$;

revoke all on function app_private.bindings_close_notifications() from public, anon, authenticated;

drop trigger if exists bindings_close_notifications on app_private.entities;
create trigger bindings_close_notifications
  after update of availability, lifecycle on app_private.entities
  for each row
  when (new.kind = 'binding'
        and (new.availability is distinct from old.availability or new.lifecycle is distinct from old.lifecycle))
  execute function app_private.bindings_close_notifications();

-- ---------------------------------------------------------------------------
-- 14-2. sync_notifications
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.sync_notifications(p_entity app_private.entities)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_cooldown integer := app_private.notification_cooldown_minutes();
  v_count integer := 0;
  c record;
  v_active text[] := '{}'::text[];
begin
  for c in select * from app_private.notification_candidates() loop
    insert into app_private.notifications (
      recipient_entity_id, fingerprint, severity, category, title, summary,
      task_id, report_id, requires_ack, meta
    )
    values (
      p_entity.id, c.fingerprint, c.severity, c.category, c.title, c.summary,
      c.task_id, c.report_id, c.requires_ack, c.meta
    )
    on conflict (recipient_entity_id, fingerprint) do update
      set severity = excluded.severity,
          category = excluded.category,
          title = excluded.title,
          summary = excluded.summary,
          task_id = excluded.task_id,
          report_id = excluded.report_id,
          requires_ack = excluded.requires_ack,
          meta = excluded.meta,
          last_seen_at = case
            when app_private.notifications.last_seen_at
                 < now() - make_interval(mins => v_cooldown)
            then now()
            else app_private.notifications.last_seen_at
          end,
          occurrence_count = case
            when app_private.notifications.resolved_at is not null
            then app_private.notifications.occurrence_count + 1
            else app_private.notifications.occurrence_count
          end,
          -- A45: 해결됐다가 다시 생긴 경우에만 안 읽음으로 돌린다. 같은 일이 이어지는 동안에는
          --   사용자가 확인·닫기 한 상태를 그대로 둔다.
          state = case
            when app_private.notifications.resolved_at is not null then 'unread'
            else app_private.notifications.state
          end,
          acked_at = case
            when app_private.notifications.resolved_at is not null then null
            else app_private.notifications.acked_at
          end,
          acked_by = case
            when app_private.notifications.resolved_at is not null then null
            else app_private.notifications.acked_by
          end,
          snoozed_until = case
            when app_private.notifications.resolved_at is not null then null
            else app_private.notifications.snoozed_until
          end,
          resolved_at = null;

    v_active := v_active || c.fingerprint;
    v_count := v_count + 1;
  end loop;

  update app_private.notifications n
     set resolved_at = now()
   where n.recipient_entity_id = p_entity.id
     and n.resolved_at is null
     and not (n.fingerprint = any (v_active));

  return v_count;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 14-3. v1_list_notifications
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_list_notifications(p_state text DEFAULT NULL::text, p_severity text DEFAULT NULL::text, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_state text := nullif(btrim(coalesce(p_state, '')), '');
  v_severity text := nullif(btrim(coalesce(p_severity, '')), '');
  v_limit integer;
  v_offset integer;
  v_settings app_private.notification_settings;
  v_local_time time;
  v_in_quiet boolean := false;
  v_active text[];
  v_rows jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_counts jsonb;
  v_groups jsonb;
  v_suppressed integer := 0;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '알림 센터는 관리자만 조회합니다.');
  end if;

  if v_state is not null and v_state not in ('unread', 'acknowledged', 'dismissed', 'resolved') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 확인 상태입니다.',
      jsonb_build_object('field', 'p_state')
    );
  end if;

  if v_severity is not null and v_severity not in ('critical', 'important', 'normal', 'trend', 'auto') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 중요도입니다.',
      jsonb_build_object('field', 'p_severity')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));

  -- §12.3: the centre is the source. Observation happens on read, deduplicated.
  perform app_private.sync_notifications(v_entity);

  v_settings := app_private.ensure_notification_settings(v_entity.id);
  v_local_time := (now() at time zone v_settings.timezone)::time;
  v_in_quiet := case
    when v_settings.quiet_start = v_settings.quiet_end then false
    when v_settings.quiet_start < v_settings.quiet_end then
      v_local_time >= v_settings.quiet_start and v_local_time < v_settings.quiet_end
    else
      v_local_time >= v_settings.quiet_start or v_local_time < v_settings.quiet_end
  end;

  select coalesce(array_agg(fingerprint), '{}'::text[])
    into v_active
    from app_private.notification_candidates();

  select count(*)::integer into v_total
    from app_private.notifications n
   where n.recipient_entity_id = v_entity.id
     and (v_state is null
          or (v_state = 'resolved' and n.resolved_at is not null)
          or (v_state <> 'resolved' and n.state = v_state and (v_state = 'dismissed' or n.resolved_at is null)))
     and (v_severity is null or n.severity = v_severity);

  select coalesce(jsonb_agg(item order by resolved, handled, severity_rank, last_seen_at desc), '[]'::jsonb)
    into v_rows
    from (
      select
        jsonb_build_object(
          'id', n.id,
          'fingerprint', n.fingerprint,
          'severity', n.severity,
          'category', n.category,
          'title', n.title,
          'summary', n.summary,
          'state', n.state,
          'requiresAck', n.requires_ack,
          'taskId', n.task_id,
          'taskTitle', (select t.title from app_private.tasks t where t.id = n.task_id),
          'reportId', n.report_id,
          'occurrenceCount', n.occurrence_count,
          'firstSeenAt', n.first_seen_at,
          'lastSeenAt', n.last_seen_at,
          'ackedAt', n.acked_at,
          'snoozedUntil', n.snoozed_until,
          'snoozed', n.snoozed_until is not null and n.snoozed_until > now(),
          'reopened', n.state = 'unread' and n.occurrence_count > 1,
          'resolvedAt', n.resolved_at,
          'stillActive', n.fingerprint = any (v_active),
          'meta', n.meta
        ) as item,
        n.resolved_at is not null as resolved,
        n.state <> 'unread' as handled,
        case n.severity
          when 'critical' then 0 when 'important' then 1 when 'normal' then 2
          when 'trend' then 3 else 4
        end as severity_rank,
        n.last_seen_at
        from app_private.notifications n
       where n.recipient_entity_id = v_entity.id
         and (v_state is null
          or (v_state = 'resolved' and n.resolved_at is not null)
          or (v_state <> 'resolved' and n.state = v_state and (v_state = 'dismissed' or n.resolved_at is null)))
         and (v_severity is null or n.severity = v_severity)
       order by
         (n.resolved_at is not null),
         (n.state <> 'unread'),
         case n.severity
           when 'critical' then 0 when 'important' then 1 when 'normal' then 2
           when 'trend' then 3 else 4
         end,
         n.last_seen_at desc,
         n.id
       limit v_limit
      offset v_offset
    ) x;

  select jsonb_build_object(
           'total', count(*)::integer,
           'unread', count(*) filter (where state = 'unread' and resolved_at is null)::integer,
           'resolved', count(*) filter (where resolved_at is not null)::integer,
           'acknowledged', count(*) filter (where state = 'acknowledged')::integer,
           'dismissed', count(*) filter (where state = 'dismissed')::integer,
           'bySeverity', jsonb_build_object(
             'critical', count(*) filter (where severity = 'critical')::integer,
             'important', count(*) filter (where severity = 'important')::integer,
             'normal', count(*) filter (where severity = 'normal')::integer,
             'trend', count(*) filter (where severity = 'trend')::integer,
             'auto', count(*) filter (where severity = 'auto')::integer
           )
         )
    into v_counts
    from app_private.notifications
   where recipient_entity_id = v_entity.id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'category', category, 'count', total, 'unread', unread
         ) order by unread desc, total desc), '[]'::jsonb)
    into v_groups
    from (
      select category,
             count(*)::integer as total,
             count(*) filter (where state = 'unread' and resolved_at is null)::integer as unread
        from app_private.notifications
       where recipient_entity_id = v_entity.id
       group by category
    ) g;

  -- Non-critical alerts due during quiet hours are kept in the centre but not
  -- pushed externally; external delivery is not connected at all.
  select count(*)::integer into v_suppressed
    from app_private.notifications n
   where n.recipient_entity_id = v_entity.id
     and n.state = 'unread'
     and n.resolved_at is null
     and n.severity in ('normal', 'trend', 'auto')
     and v_in_quiet
     and (n.snoozed_until is null or n.snoozed_until <= now());

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'notifications', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end,
      'counts', v_counts,
      'groups', v_groups,
      'quiet', jsonb_build_object(
        'start', to_char(v_settings.quiet_start, 'HH24:MI'),
        'end', to_char(v_settings.quiet_end, 'HH24:MI'),
        'timezone', v_settings.timezone,
        'criticalBypass', v_settings.critical_bypass,
        'inQuietHours', v_in_quiet,
        'localTime', to_char(v_local_time, 'HH24:MI'),
        'suppressedCount', v_suppressed,
        'note', '방해 금지 시간에도 웹 알림 센터에는 표시됩니다. 외부 전송은 연결되어 있지 않습니다.'
      ),
      'settings', app_private.notification_settings_json(v_settings),
      'delivery', jsonb_build_object(
        'webCenter', jsonb_build_object('state', 'active', 'note', '이 화면이 유일한 실제 표시 경로입니다.'),
        'email', jsonb_build_object('state', 'not_connected', 'note', '이메일 알림은 발송 서비스 연결·수신 테스트 후에만 켭니다.'),
        'push', jsonb_build_object('state', 'not_connected', 'note', '웹푸시는 사용자 승인과 수신 테스트 전에는 켜지 않습니다.')
      ),
      'syncedAt', now()
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 15. v1_briefing — 해결된 알림을 빼고, 지금 남아 있는 실패·차단 수를 함께 준다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_briefing(p_for_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_day date;
  v_start timestamptz;
  v_end timestamptz;
  v_day_end timestamptz;
  v_completed jsonb;
  v_failures jsonb;
  v_unfinished jsonb;
  v_today_plan jsonb;
  v_counts jsonb;
  v_last_event timestamptz;
  v_size bigint := app_private.db_size_bytes();
  v_limit bigint := app_private.db_free_limit_bytes();
  v_ratio numeric;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '브리핑은 관리자만 조회합니다.');
  end if;

  v_day := coalesce(p_for_date, (now() at time zone 'Asia/Seoul')::date);
  v_start := (v_day - 1)::timestamp at time zone 'Asia/Seoul';
  v_end := v_day::timestamp at time zone 'Asia/Seoul';
  v_day_end := (v_day + 1)::timestamp at time zone 'Asia/Seoul';

  select coalesce(jsonb_agg(item order by finished_at desc), '[]'::jsonb)
    into v_completed
    from (
      select jsonb_build_object(
               'id', t.id, 'title', t.title, 'kind', t.kind,
               'finishedAt', t.finished_at,
               'agentName', coalesce(
                 (select e.name from app_private.entities e where e.id = t.claimed_by),
                 (select e.name from app_private.entities e where e.id = t.assigned_to)
               )
             ) as item,
             t.finished_at
        from app_private.tasks t
       where t.status = 'done'
         and t.finished_at >= v_start
         and t.finished_at < v_end
       order by t.finished_at desc
       limit 8
    ) x;

  select coalesce(jsonb_agg(item order by at desc), '[]'::jsonb)
    into v_failures
    from (
      select jsonb_build_object(
               'id', t.id, 'title', t.title, 'status', t.status,
               'failureCode', t.failure_code,
               'at', coalesce(t.finished_at, t.updated_at)
             ) as item,
             coalesce(t.finished_at, t.updated_at) as at
        from app_private.tasks t
       where (t.status = 'failed' or t.status = 'blocked')
         and coalesce(t.finished_at, t.updated_at) >= v_start
         and coalesce(t.finished_at, t.updated_at) < v_end
       order by coalesce(t.finished_at, t.updated_at) desc
       limit 8
    ) x;

  select coalesce(jsonb_agg(item order by created_at asc), '[]'::jsonb)
    into v_unfinished
    from (
      select jsonb_build_object(
               'id', t.id, 'title', t.title, 'status', t.status,
               'createdAt', t.created_at,
               'oldest', t.created_at < now() - interval '24 hours'
             ) as item,
             t.created_at
        from app_private.tasks t
       where t.status in ('open', 'waiting_dependency', 'waiting_approval', 'claimed', 'submitted')
         and t.created_at < v_end
       order by t.created_at asc
       limit 8
    ) x;

  select coalesce(jsonb_agg(item order by due_at asc nulls last), '[]'::jsonb)
    into v_today_plan
    from (
      select jsonb_build_object(
               'id', t.id, 'title', t.title, 'status', t.status,
               'dueAt', t.due_at, 'priority', t.priority
             ) as item,
             t.due_at
        from app_private.tasks t
       where t.status in ('open', 'waiting_dependency', 'waiting_approval', 'claimed')
         and t.due_at >= v_end
         and t.due_at < v_day_end
       order by t.due_at asc
       limit 8
    ) x;

  select jsonb_build_object(
           'completed', (select count(*)::integer from app_private.tasks
                          where status = 'done' and finished_at >= v_start and finished_at < v_end),
           'failures', (select count(*)::integer from app_private.tasks
                         where status in ('failed', 'blocked')
                           and coalesce(finished_at, updated_at) >= v_start
                           and coalesce(finished_at, updated_at) < v_end),
           'newReports', (select count(*)::integer from app_private.reports
                           where created_at >= v_start and created_at < v_end),
           'verifiedReports', (select count(*)::integer from app_private.reports
                                where status = 'verified' and updated_at >= v_start and updated_at < v_end),
           'knowledgeActivated', (select count(*)::integer from app_private.knowledge
                                   where status = 'active' and updated_at >= v_start and updated_at < v_end),
           -- A45: 어제 창과 별개로 '지금 풀어야 할' 실패·차단 수. 오늘 생긴 것과 오래된 차단이
           --   어디에도 세어지지 않던 문제를 막는다.
           'openProblems', (select count(*)::integer from app_private.tasks
                             where status = 'blocked'
                                or (status = 'failed'
                                    and coalesce(finished_at, updated_at) > now() - interval '7 days')),
           'approvalsWaiting', (select count(*)::integer from app_private.tasks
                                 where status = 'waiting_approval'),
           'unreadCritical', (select count(*)::integer from app_private.notifications
                               where recipient_entity_id = v_entity.id and state = 'unread'
                                 and resolved_at is null
                                 and severity = 'critical'),
           'unreadImportant', (select count(*)::integer from app_private.notifications
                                where recipient_entity_id = v_entity.id and state = 'unread'
                                 and resolved_at is null
                                  and severity = 'important')
         )
    into v_counts;

  select max(created_at) into v_last_event from app_private.events;

  if v_size is not null and v_limit > 0 then
    v_ratio := round(v_size::numeric / v_limit::numeric, 4);
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'forDate', v_day,
      'window', jsonb_build_object('start', v_start, 'end', v_end, 'timezone', 'Asia/Seoul'),
      'facts', jsonb_build_object(
        'counts', v_counts,
        'completed', v_completed,
        'failures', v_failures,
        'unfinished', v_unfinished,
        'todayPlan', v_today_plan,
        'freeResource', jsonb_build_object(
          'observed', v_size is not null,
          'observedBytes', v_size,
          'limitBytes', v_limit,
          'percent', case when v_ratio is null then null else round(v_ratio * 100, 2) end,
          'band', app_private.db_usage_band(v_ratio)
        )
      ),
      'observation', jsonb_build_object(
        'source', 'sql_facts',
        'aiGenerated', false,
        'aiSummaryAvailable', false,
        'generatedAt', now(),
        'lastEventAt', v_last_event,
        'observationDelaySeconds', case
          when v_last_event is null then null
          else extract(epoch from now() - v_last_event)::integer
        end,
        'note', '요약 AI가 연결되어 있지 않아 SQL 집계만 표시합니다. 이 화면은 AI가 작성한 요약이 아닙니다.'
      )
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 16. notification_candidates — 한 업무를 두 번 알리지 않고, 끝난 업무의 알림을 남기지 않으며, 사유를 말로 보여 준다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.notification_candidates()
 RETURNS TABLE(fingerprint text, category text, severity text, title text, summary text, task_id uuid, report_id uuid, requires_ack boolean, meta jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- Approval waiting (§12.3 important; HIGH risk escalates to critical)
  select
    'approval:' || t.id::text,
    'approval',
    case when t.risk = 'HIGH' then 'critical' else 'important' end,
    '승인 대기 · ' || t.title,
    case when t.approval_expires_at is not null and t.approval_expires_at <= now()
         then '승인 기한이 지났습니다. 기한을 다시 시작하거나 반려하세요.'
         else '승인하면 완료되고, 반려하면 다시 작업합니다.' end
      || coalesce(' 기한 ' || to_char(t.approval_expires_at at time zone 'Asia/Seoul', 'MM-DD HH24:MI'), '')
      || case when t.risk = 'HIGH' then ' · 위험도 높음' when t.risk = 'MEDIUM' then ' · 위험도 보통' else '' end,
    t.id,
    null::uuid,
    true,
    jsonb_build_object(
      'payloadHash', t.approval_payload_hash,
      'requestedAt', t.approval_requested_at,
      'expiresAt', t.approval_expires_at,
      'risk', t.risk,
      'verificationLevel', t.verification_level
    )
  from app_private.tasks t
  where t.status = 'waiting_approval'

  union all

  -- External effect with unknown outcome (§10.2 must not be retried blindly)
  select
    'effect_unknown:' || t.id::text,
    'effect_unknown',
    'critical',
    '외부 효과 확인 필요 · ' || t.title,
    '외부 게시 결과가 확인되지 않았습니다. 읽기 전용 확인 전에는 재실행하지 않습니다.',
    t.id,
    null::uuid,
    true,
    jsonb_build_object('failureCode', t.failure_code, 'reportedAt', t.failure_reported_at)
  from app_private.tasks t
  where t.failure_code = 'EXTERNAL_EFFECT_UNKNOWN'
    and t.status not in ('done', 'cancelled')

  union all

  -- Failed tasks in the last 7 days
  select
    'failure:' || t.id::text,
    'failure',
    'important',
    '실패 · ' || t.title,
    coalesce((
        select left(coalesce(nullif(r.body ->> 'reason', ''), r.summary), 300)
          from app_private.reports r
         where r.task_id = t.id
         order by r.created_at desc
         limit 1
      ), '기록된 이유가 없습니다.'),
    t.id,
    null::uuid,
    true,
    jsonb_build_object('failureCode', t.failure_code, 'reportedAt', t.failure_reported_at)
  from app_private.tasks t
  where t.status = 'failed'
    and t.failure_code is distinct from 'EXTERNAL_EFFECT_UNKNOWN'
    and coalesce(t.failure_reported_at, t.updated_at) > now() - interval '7 days'

  union all

  -- Blocked tasks
  select
    'blocked:' || t.id::text,
    'blocked',
    'important',
    '멈춤 · ' || t.title,
    coalesce((
        select left(coalesce(nullif(r.body ->> 'reason', ''), r.summary), 300)
          from app_private.reports r
         where r.task_id = t.id and r.kind = 'result'
         order by r.created_at desc
         limit 1
      ), '기록된 이유가 없습니다.'),
    t.id,
    null::uuid,
    false,
    jsonb_build_object('failureCode', t.failure_code)
  from app_private.tasks t
  where t.status = 'blocked'
    -- 위의 '외부 효과 확인 필요'와 같은 업무를 두 번 알리지 않는다.
    and t.failure_code is distinct from 'EXTERNAL_EFFECT_UNKNOWN'

  union all

  -- Confirmed quota exhaustion on a binding
  select
    'quota:' || b.id::text,
    'quota',
    'important',
    '한도 소진 확인 · ' || b.name,
    '확인된 소진입니다. 다음 확인된 리셋 시각까지 신규 배정을 중단합니다. 리셋 시각은 확인된 경우에만 표시합니다.',
    null::uuid,
    null::uuid,
    false,
    jsonb_build_object('bindingId', b.id, 'observedAt', b.availability_observed_at)
  from app_private.entities b
  where b.kind = 'binding'
    and b.availability = 'quota_exhausted_confirmed'

  union all

  -- Confirmed connection error or ended binding
  select
    'connection:' || b.id::text,
    'connection',
    'normal',
    '연결 확인 필요 · ' || b.name,
    case
      when b.lifecycle = 'eos' then 'EOS로 종료된 바인딩입니다. 인증 재사용을 금지합니다.'
      else '연결 오류가 확인되었습니다. 로그인·권한을 확인해야 합니다.'
    end,
    null::uuid,
    null::uuid,
    false,
    jsonb_build_object('bindingId', b.id, 'lifecycle', b.lifecycle, 'availability', b.availability)
  from app_private.entities b
  where b.kind = 'binding'
    and (b.availability = 'connection_error_confirmed' or b.lifecycle = 'eos')

  union all

  -- Lease expired but the row still says claimed (recovery not run yet)
  select
    'stale_lease:' || t.id::text,
    'queue',
    'important',
    '응답 없음 · ' || t.title,
    '맡은 AI가 정해진 시간 안에 응답하지 않았습니다. 관제 화면에서 회수하면 다른 AI가 이어받습니다.',
    t.id,
    null::uuid,
    false,
    jsonb_build_object('lockedUntil', t.locked_until, 'claimedBy', t.claimed_by)
  from app_private.tasks t
  where t.status = 'claimed'
    and t.locked_until is not null
    and t.locked_until <= now()

  union all

  -- Ready backlog older than a day (trend, not an incident)
  select
    'backlog:' || t.id::text,
    'queue',
    'trend',
    '대기 24시간 초과 · ' || t.title,
    '생성 ' || to_char(t.created_at, 'YYYY-MM-DD HH24:MI') || ' · 아직 가져가지 않았습니다.',
    t.id,
    null::uuid,
    false,
    jsonb_build_object('createdAt', t.created_at, 'priority', t.priority)
  from app_private.tasks t
  where t.status = 'open'
    and t.created_at < now() - interval '24 hours'

  union all

  -- Critical audit events of the last 24 hours
  select
    'event:' || ev.id::text,
    'system',
    'critical',
    '보안·정지 이벤트 · ' || ev.event_type,
    left(coalesce(ev.payload ->> 'reason', ev.payload ->> 'note', ev.event_type), 500),
    ev.target_id,
    null::uuid,
    true,
    jsonb_build_object('eventType', ev.event_type, 'occurredAt', ev.created_at, 'severity', ev.severity)
  from app_private.events ev
  where ev.severity = 'critical'
    and ev.created_at > now() - interval '24 hours'

  union all

  -- Knowledge conflict awaiting an admin decision
  select
    'knowledge_conflict:' || k.id::text,
    'knowledge',
    'normal',
    '기억 충돌 검토 · ' || k.key,
    left(k.body_md, 300),
    null::uuid,
    k.source_report_id,
    false,
    jsonb_build_object('knowledgeId', k.id, 'scope', k.scope, 'truthState', k.truth_state)
  from app_private.knowledge k
  where k.status = 'proposed'
    and k.truth_state = 'disputed';
$function$;

-- ---------------------------------------------------------------------------
-- 17. v1_home_overview — 홈이 필요한 것만 한 번에 받는다
-- 휴대폰에서 홈을 열 때 요청 4개를 보내고도 '무엇을 해야 하는지'를 알 수 없었다.
-- 내가 할 일 · 새 결과 · 지금 하는 일을 한 응답으로 준다. 알림을 먼저 맞추므로 volatile 이다.
-- ---------------------------------------------------------------------------
create or replace function public.v1_home_overview(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 20)));
  v_day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
  v_attention jsonb;
  v_counts jsonb;
  v_results jsonb;
  v_active jsonb;
  v_agents jsonb;
  v_stop jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '홈 요약은 관리자만 조회합니다.');
  end if;

  perform app_private.sync_notifications(v_entity);

  with items as (
    -- 1) 결과 승인
    select 1 as rank, 'approval'::text as kind, t.id, t.id as task_id, t.title,
           (select left(r.summary, 300) from app_private.reports r
             where r.task_id = t.id and r.kind = 'result'
             order by r.created_at desc, r.id desc limit 1) as detail,
           case when t.risk = 'HIGH' then 'critical' else 'important' end as severity,
           t.approval_requested_at as at,
           t.approval_expires_at as expires_at,
           coalesce(t.approval_expires_at <= now(), false) as expired,
           (select e.name from app_private.entities e
             where e.id = coalesce(t.author_agent_id, t.claimed_by, t.assigned_to)) as actor_name,
           null::text as action_type, null::text as failure_code
      from app_private.tasks t
     where t.status = 'waiting_approval'
    union all
    -- 2) 에이전트가 올린 승인 요청·질문(A43)
    select 0, 'agent_request', a.id, a.task_id, a.title, left(a.summary, 300),
           'important', a.created_at, a.expires_at, false,
           (select e.name from app_private.entities e where e.id = a.requester_agent_id),
           a.action_type, null
      from app_private.agent_approvals a
     where a.status = 'pending' and a.expires_at > now()
    union all
    -- 3) 검증자가 이견을 낸 결과 — 자동으로 넘기지 않으므로 사람이 정한다
    select 2, 'check', t.id, t.id, t.title,
           (select left(r.summary, 300) from app_private.reports r
             where r.kind = 'verification' and r.body ->> 'targetTaskId' = t.id::text
             order by r.created_at desc, r.id desc limit 1),
           'important', t.updated_at, null, false,
           (select e.name from app_private.entities e where e.id = coalesce(t.author_agent_id, t.claimed_by)),
           null, null
      from app_private.tasks t
     where t.status = 'submitted' and t.kind <> 'VERIFY'
       and exists (select 1 from app_private.tasks v
                    where v.kind = 'VERIFY' and v.verification_target_task_id = t.id and v.status = 'submitted')
    union all
    -- 4) 아직 확인하지 않은 실패·멈춤·긴급 알림. 확인하면 목록에서 빠진다.
    select 3, 'problem', n.id, n.task_id, coalesce(t.title, n.title), nullif(n.summary, '기록된 이유가 없습니다.'),
           n.severity, n.last_seen_at, null, false,
           (select e.name from app_private.entities e
             where e.id = coalesce(t.claimed_by, t.author_agent_id, t.assigned_to)),
           n.category, t.failure_code
      from app_private.notifications n
      left join app_private.tasks t on t.id = n.task_id
     where n.recipient_entity_id = v_entity.id
       and n.state = 'unread' and n.resolved_at is null
       and (n.snoozed_until is null or n.snoozed_until <= now())
       and n.category in ('failure', 'blocked', 'effect_unknown', 'system', 'quota')
  ), counted as (
    select count(*)::integer as total,
           count(*) filter (where kind = 'approval')::integer as approvals,
           count(*) filter (where kind = 'agent_request')::integer as agent_requests,
           count(*) filter (where kind = 'check')::integer as checks,
           count(*) filter (where kind = 'problem')::integer as problems
      from items
  ), top as (
    select * from items
     order by (severity = 'critical') desc, rank, at desc nulls last, id
     limit v_limit
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
            'kind', i.kind, 'id', i.id, 'taskId', i.task_id, 'title', i.title, 'detail', i.detail,
            'severity', i.severity, 'at', i.at, 'expiresAt', i.expires_at, 'expired', i.expired,
            'agentName', i.actor_name, 'actionType', i.action_type, 'failureCode', i.failure_code)
            order by (i.severity = 'critical') desc, i.rank, i.at desc nulls last, i.id) from top i), '[]'::jsonb),
         to_jsonb(c)
    into v_attention, v_counts
    from counted c;

  select coalesce(jsonb_agg(x.item order by x.created_at desc), '[]'::jsonb)
    into v_results
    from (
      select jsonb_build_object(
               'reportId', r.id, 'taskId', t.id, 'title', coalesce(t.title, left(r.summary, 80)),
               'summary', left(r.summary, 300),
               'agentName', (select e.name from app_private.entities e where e.id = r.author_entity_id),
               'taskStatus', t.status, 'verified', r.status = 'verified',
               'createdAt', r.created_at
             ) as item, r.created_at
        from app_private.reports r
        left join app_private.tasks t on t.id = r.task_id
       where r.kind = 'result'
         and r.status in ('submitted', 'verified')
         and coalesce(r.body ->> 'schema', '') <> 'aurora.task-failure.v1'
         and coalesce(t.kind, 'EXECUTE') not in ('PLAN', 'VERIFY', 'SMOKE')
       order by r.created_at desc, r.id desc
       limit least(v_limit, 10)
    ) x;

  select coalesce(jsonb_agg(x.item order by x.started desc nulls last), '[]'::jsonb)
    into v_active
    from (
      select jsonb_build_object(
               'taskId', t.id, 'title', t.title, 'kind', t.kind,
               'agentName', (select e.name from app_private.entities e where e.id = t.claimed_by),
               'startedAt', t.lease_started_at, 'lastHeartbeatAt', t.last_heartbeat_at,
               'progressNote', (
                 select left(ev.payload ->> 'progressNote', 200) from app_private.events ev
                  where ev.target_id = t.id and ev.event_type = 'task.heartbeat'
                    and ev.created_at >= coalesce(t.lease_started_at, t.created_at)
                    and nullif(ev.payload ->> 'progressNote', '') is not null
                  order by ev.created_at desc limit 1)
             ) as item, t.lease_started_at as started
        from app_private.tasks t
       where t.status = 'claimed' and (t.locked_until is null or t.locked_until > now())
       order by t.lease_started_at desc nulls last
       limit least(v_limit, 10)
    ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'name', e.name, 'handle', e.handle,
           'lastSeenAt', app_private.agent_last_seen(e.id) ->> 'at',
           'working', exists (select 1 from app_private.tasks t
                               where t.claimed_by = e.id and t.status = 'claimed' and t.locked_until > now())
         ) order by e.name), '[]'::jsonb)
    into v_agents
    from app_private.entities e
   where e.kind = 'agent' and e.status = 'active';

  select jsonb_build_object('reason', p.data ->> 'reason', 'scope', p.data ->> 'scope', 'activatedAt', p.created_at)
    into v_stop
    from app_private.policies p
   where p.policy_key = 'system.emergency_stop' and p.state = 'active'
     and (p.expires_at is null or p.expires_at > now())
   -- 연결 하나만 멈춘 것보다 전체 정지를 먼저 알린다.
   order by case when p.data ->> 'scope' = 'global' then 0 else 1 end, p.version desc
   limit 1;

  select v_counts || jsonb_build_object(
           'active', (select count(*)::integer from app_private.tasks
                       where status = 'claimed' and (locked_until is null or locked_until > now())),
           'waiting', (select count(*)::integer from app_private.tasks
                        where status in ('open', 'waiting_dependency')),
           'resultsToday', (select count(*)::integer from app_private.reports r
                              left join app_private.tasks t on t.id = r.task_id
                             where r.kind = 'result' and r.created_at >= v_day_start
                               and coalesce(r.body ->> 'schema', '') <> 'aurora.task-failure.v1'
                               and coalesce(t.kind, 'EXECUTE') not in ('PLAN', 'VERIFY', 'SMOKE')),
           'unreadNotifications', (select count(*)::integer from app_private.notifications n
                                    where n.recipient_entity_id = v_entity.id
                                      and n.state = 'unread' and n.resolved_at is null
                                      and (n.snoozed_until is null or n.snoozed_until <= now()))
         )
    into v_counts;

  return app_private.json_response(true, 'OK', 'OK', jsonb_build_object(
    'attention', v_attention,
    'counts', v_counts,
    'results', v_results,
    'active', v_active,
    'agents', v_agents,
    'emergencyStop', v_stop,
    'generatedAt', now()
  ));
end;
$$;

revoke all on function public.v1_home_overview(integer) from public, anon;
grant execute on function public.v1_home_overview(integer) to authenticated;
comment on function public.v1_home_overview(integer) is
  'A45 home screen in one call (admin): attention items, newest results, running work, agents. SQL facts only.';

create index if not exists reports_verification_target_idx
  on app_private.reports ((body ->> 'targetTaskId'))
  where kind = 'verification';
create index if not exists tasks_verification_target_idx
  on app_private.tasks (verification_target_task_id)
  where verification_target_task_id is not null;

-- ---------------------------------------------------------------------------
-- 18. v1_request_verification — 화면의 '다시 검증' 버튼이 실제로 동작하게 한다
-- 전에는 대화 메시지(rebuttal)로 보내려다 항상 VALIDATION_ERROR 였다.
-- ---------------------------------------------------------------------------
create or replace function public.v1_request_verification(p_task_id uuid, p_note text default null, p_request_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_task app_private.tasks;
  v_verify app_private.tasks;
  v_dead jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '검증 요청은 관리자만 할 수 있습니다.');
  end if;

  if v_note is not null and character_length(v_note) > 1000 then
    return app_private.json_response(false, 'VALIDATION_ERROR', '메모는 1000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_note'));
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(v_entity.id, p_request_id, 'v1_request_verification',
      jsonb_build_object('taskId', p_task_id, 'note', coalesce(v_note, ''))::text);

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id'));
    elsif v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(false, 'RETRY_LATER', '같은 요청을 처리하고 있습니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS'));
    elsif v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  select t.* into v_task from app_private.tasks t where t.id = p_task_id for update;

  if v_task.id is null then
    v_response := app_private.json_response(false, 'VALIDATION_ERROR', '그 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id'));
  elsif v_task.kind in ('PLAN', 'VERIFY') or v_task.status <> 'submitted' then
    v_response := app_private.json_response(false, 'CONFLICT', '결과가 제출된 업무만 다시 검증할 수 있습니다.',
      jsonb_build_object('reason', 'TARGET_NOT_SUBMITTED', 'status', v_task.status));
  else
    select t.* into v_verify
      from app_private.tasks t
     where t.kind = 'VERIFY' and t.verification_target_task_id = v_task.id
       and t.status in ('open', 'claimed', 'submitted', 'waiting_dependency', 'blocked')
     order by (t.status in ('open', 'claimed')) desc, t.created_at desc
     limit 1
     for update;

    -- 검증 업무가 기다리던 다른 앞 업무가 취소·실패로 끝났으면 열어도 아무도 가져갈 수 없다.
    --   다시 열기(review_task_impl)와 같은 규칙으로, 조용히 열지 않고 알려 준다.
    select jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'status', d.status))
      into v_dead
      from app_private.tasks d
     where d.id = any (v_verify.depends_on)
       and d.status in ('cancelled', 'failed');

    if v_dead is not null and v_verify.status <> 'claimed' then
      v_response := app_private.json_response(
        false, 'CONFLICT',
        '이 결과를 검증할 업무 ‘' || left(v_verify.title, 80) || '’가 기다리던 앞 업무가 취소되었거나 실패했습니다. '
          || case when v_verify.status = 'blocked'
                  then '업무 화면에서 그 검증 업무를 열어 앞 업무를 빼고 다시 여세요.'
                  else '업무 화면에서 그 검증 업무를 취소한 뒤 다시 맡기세요.' end,
        jsonb_build_object('reason', 'DEPENDENCY_DEAD', 'verifyTaskId', v_verify.id, 'status', v_verify.status,
                           'canSkip', v_verify.status = 'blocked', 'dependencies', v_dead));
    elsif v_verify.id is not null and v_verify.status in ('open', 'claimed', 'waiting_dependency') then
      v_response := app_private.json_response(true, 'OK', '이미 검증을 기다리고 있습니다.',
        jsonb_build_object('verifyTaskId', v_verify.id, 'status', v_verify.status, 'created', false));
    else
      if v_verify.id is not null then
        update app_private.tasks t
           set status = 'open',
               assigned_to = case when t.assigned_to = t.claimed_by then null else t.assigned_to end,
               claimed_by = null, locked_until = null, lease_started_at = null,
               last_heartbeat_at = null, heartbeat_count = 0,
               version = t.version + 1
         where t.id = v_verify.id
        returning * into v_verify;
      else
        insert into app_private.tasks (
          title, kind, status, priority, objective, risk, verification_level, depends_on, depth,
          parent_task_id, root_task_id, thread_id, payload, verification_target_task_id
        )
        values (
          left('검증 · ' || v_task.title, 200), 'VERIFY', 'open', v_task.priority,
          coalesce(v_note, '제출된 결과를 원문과 대조해 확인합니다.'),
          'LOW', 0, array[v_task.id], v_task.depth,
          v_task.parent_task_id, coalesce(v_task.root_task_id, v_task.id), v_task.thread_id,
          jsonb_build_object('source', 'admin_request',
                             'excludedAgentIds', case when coalesce(v_task.author_agent_id, v_task.claimed_by) is null
                                                      then '[]'::jsonb
                                                      else jsonb_build_array(coalesce(v_task.author_agent_id, v_task.claimed_by)::text) end),
          v_task.id
        )
        returning * into v_verify;

        -- 검증 문맥(task_context_for)은 같은 root 안의 선행 결과만 준다.
        if v_task.root_task_id is null then
          update app_private.tasks t set root_task_id = t.id, version = t.version + 1 where t.id = v_task.id;
        end if;
      end if;

      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
      values (v_entity.id, 'verification.requested', 'task', v_task.id,
              jsonb_build_object('verifyTaskId', v_verify.id, 'note', v_note));

      v_response := app_private.json_response(true, 'OK', '다른 AI에게 검증을 맡겼습니다.',
        jsonb_build_object('verifyTaskId', v_verify.id, 'status', v_verify.status, 'created', true));
    end if;
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

revoke all on function public.v1_request_verification(uuid, text, uuid) from public, anon;
grant execute on function public.v1_request_verification(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 19. 에이전트 승인·질문(A43)을 관리자 화면에서 읽고 답한다
-- A43 은 API 만 만들고 화면을 범위 밖에 두어, 사용자가 볼 수 있는 곳이 없었다.
-- 판정·기록은 A43 의 resolve_agent_approval_impl 을 그대로 쓴다.
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_agent_requests(p_status text default 'pending', p_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_status text := lower(coalesce(nullif(btrim(coalesce(p_status, '')), ''), 'pending'));
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 30)));
  v_rows jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '에이전트 요청은 관리자만 조회합니다.');
  end if;

  if v_status not in ('pending', 'decided', 'all') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '상태는 pending·decided·all 중 하나입니다.',
      jsonb_build_object('field', 'p_status'));
  end if;

  select coalesce(jsonb_agg(x.item order by x.pending desc, x.at desc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.agent_approval_detail_json(a)
             || jsonb_build_object('taskTitle', (select t.title from app_private.tasks t where t.id = a.task_id)) as item,
             (a.status = 'pending' and a.expires_at > now()) as pending,
             coalesce(a.decided_at, a.created_at) as at
        from app_private.agent_approvals a
       where v_status = 'all'
          or (v_status = 'pending' and a.status = 'pending' and a.expires_at > now())
          or (v_status = 'decided' and not (a.status = 'pending' and a.expires_at > now()))
       order by pending desc, at desc
       limit v_limit
    ) x;

  return app_private.json_response(true, 'OK', 'OK',
    jsonb_build_object('requests', v_rows, 'count', jsonb_array_length(v_rows)));
end;
$$;

revoke all on function public.v1_list_agent_requests(text, integer) from public, anon;
grant execute on function public.v1_list_agent_requests(text, integer) to authenticated;

create or replace function public.v1_resolve_agent_request(p_approval_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '에이전트 요청에는 관리자만 답할 수 있습니다.');
  end if;

  return app_private.resolve_agent_approval_impl(v_entity.id, p_approval_id, p_decision, p_note);
end;
$$;

revoke all on function public.v1_resolve_agent_request(uuid, text, text) from public, anon;
grant execute on function public.v1_resolve_agent_request(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 20. v1_reclaim_expired_leases_scheduler — 오래된 멱등키도 함께 정리한다
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_reclaim_expired_leases_scheduler(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is not null then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '스케줄러 전용 함수입니다. 관리자 세션은 v1_reclaim_expired_leases를 쓰세요.'
    );
  end if;

  -- A45: 끝난 멱등키는 30일 뒤 조금씩 지운다. 지우는 코드가 없어 계속 쌓이기만 했다.
  --   감사 이벤트(events)는 추가 전용 기록이라 여기서 지우지 않는다.
  delete from app_private.idempotency_keys k
   where k.ctid in (
     select x.ctid from app_private.idempotency_keys x
      where x.outcome = 'completed' and x.created_at < now() - interval '30 days'
      limit 500
   );

  return app_private.reclaim_expired_leases_impl(null, coalesce(p_limit, 50));
end;
$function$;

-- ---------------------------------------------------------------------------
-- 21. 이미 어긋나 있는 데이터를 한 번 맞춘다(다시 실행해도 결과가 같다)
-- ---------------------------------------------------------------------------
-- 대상이 이미 끝난 검증 업무
update app_private.tasks v
   set status = 'done', version = v.version + 1
  from app_private.tasks t
 where v.kind = 'VERIFY' and v.status = 'submitted'
   and t.id = v.verification_target_task_id and t.status = 'done';

-- 취소된 계획 아래에 아직 열려 있는 업무
update app_private.tasks c
   set status = 'cancelled', locked_until = null, lease_started_at = null,
       finished_at = now(), version = c.version + 1
  from app_private.tasks p
 where p.kind = 'PLAN' and p.status = 'cancelled'
   and (c.root_task_id = p.id or c.parent_task_id = p.id)
   and c.id <> p.id
   and c.status in ('waiting_dependency', 'open', 'blocked');

commit;
