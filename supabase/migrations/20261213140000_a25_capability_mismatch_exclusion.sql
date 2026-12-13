-- A25 — CAPABILITY_MISMATCH 반납 에이전트 자동 제외 및 교차검증 보강 (D-087)
--
-- 사고(2026-12-13): 리뷰 일감에서 같은 에이전트가 CAPABILITY_MISMATCH 로 반납한 뒤
--   곧바로 재선점하는 루프가 반복됐다. 반납해도 제외 기록이 없고, 선점마다
--   attempt_count 가 올라 결국 시도 횟수 소진으로 failed 가 될 수 있었다.
--   또 review_coding_authors 는 오로라 코딩 일감으로만 작성자를 찾아, 오로라 일감
--   없이 로컬 브랜치에서 직접 푸시한 커밋 작성자는 DB 가 알 수 없었다.
--
-- 바뀌는 것 (함수 정의만, 새 테이블·컬럼·공개 RPC 표면 변경 없음)
--   1) app_private.report_task_failure_impl — CAPABILITY_MISMATCH(retry) 반납이면
--      반납자를 tasks.payload->'excludedAgentIds' 에 중복 없이 누적하고,
--      attempt_count 를 greatest(attempt_count - 1, 0) 으로 되돌리며(목표 상태
--      판정도 되돌린 값 기준), assigned_to 가 반납자 본인이면 null 로 푼다.
--      진입점 public.v1_report_task_failure(멱등 래퍼)는 본문 변경 없이 그대로
--      이 impl 을 부른다.
--   2) app_private.claim_task_eligible — payload.excludedAgentIds 에 든 실행자는
--      그 일감을 가져갈 수 없다(관리자 role='admin' 예외). 제외는 그 일감
--      1건에만 적용되고 전역 차단·바인딩·availability 는 건드리지 않는다.
--   3) app_private.review_coding_authors — 기존 경로(depends_on·검증 대상·
--      payload.fixTaskId 등·부모·같은 PR) 뒤에 payload.codingAuthorIds(uuid[])·
--      codingAuthorHandles(handle[])·codingAuthorEmails(meta.email[]) 경로를
--      더한다. 알 수 없는 값은 무시하고, 한 이메일에 여러 실행자가 걸리거나
--      공용 메일함·GitHub noreply 처럼 개인 식별자가 아닌 주소면 그 이메일로는
--      아무도 막지 않는다(개인 주소를 코드에 박지 않는다).
--
-- 바꾸지 않는 것: v1_list_agent_tasks(목록에는 보일 수 있고 수령만 거절된다),
--   blocked 코드 동작, A21 교차검증·역량·depends_on 판정 순서와 의미.

begin;

create or replace function app_private.review_coding_authors(p_task app_private.tasks)
returns uuid[]
language sql stable
set search_path = ''
as $$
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
       nullif(p_task.payload ->> 'fixTaskId', '')::uuid,
       nullif(p_task.payload ->> 'codingTaskId', '')::uuid,
       nullif(p_task.payload ->> 'targetTaskId', '')::uuid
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
      on e.id = v.value::uuid
   where v.value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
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
$$;

create or replace function app_private.claim_task_eligible(p_entity app_private.entities, p_task app_private.tasks)
returns boolean
language sql stable
set search_path = ''
as $$
  select p_task.status = 'open'
    and p_entity.role in ('admin','agent')
    and p_entity.status = 'active'
    and (p_task.assigned_to is null or p_task.assigned_to = p_entity.id or p_entity.role = 'admin')
    and p_task.risk <> 'BLOCKED'
    and not exists (
      select 1 from unnest(p_task.depends_on) dep(id)
      left join app_private.tasks d on d.id = dep.id
      where d.id is null or not (d.status = 'done' or
        (p_task.kind = 'VERIFY' and d.id = p_task.verification_target_task_id and d.status = 'submitted'))
    )
    -- A25: CAPABILITY_MISMATCH 로 반납한 실행자는 같은 일감을 다시 가져갈 수 없다(관리자 예외).
    --   단, A12 고정배정 PLAN 의 총괄(planOwnerHandle)은 제외 대상이어도 수령할 수 있다:
    --   고정 담당을 제외하면 아무도 가져갈 수 없는 open 으로 좌초하기 때문이다.
    --   (반납 시점에는 아래 report 경로가 blocked 로 보내 루프를 끊는다.)
    and (
      p_entity.role = 'admin'
      or (p_task.kind = 'PLAN'
          and p_entity.handle is not null
          and p_task.payload ->> 'planOwnerHandle' = p_entity.handle)
      or not coalesce(
        jsonb_typeof(p_task.payload -> 'excludedAgentIds') = 'array'
        and (p_task.payload -> 'excludedAgentIds') ? p_entity.id::text,
        false
      )
    )
    -- A21 교차검증: 리뷰 일감은 리뷰 대상 코드를 쓴 실행자가 가져갈 수 없다.
    --   A(머스크)가 코딩 → B·C(뮤즈)만, B 가 코딩 → A·C 만, C 가 코딩 → A·B 만.
    and (
      not app_private.is_cross_review_task(p_task)
      or p_entity.role = 'admin'
      or not (p_entity.id = any (app_private.review_coding_authors(p_task)))
    )
    and (
      p_entity.role = 'admin' or cardinality(p_task.required_capabilities) = 0
      or (jsonb_typeof(p_entity.meta -> 'capabilities') = 'array'
          and (p_entity.meta -> 'capabilities') ?& p_task.required_capabilities)
      or exists (
        select 1 from app_private.entities b
        where b.kind = 'binding' and b.agent_id = p_entity.id and b.status = 'active'
          and b.lifecycle in ('candidate','probation','active','reserve')
          and not b.user_disabled
          and b.availability not in ('quota_exhausted_confirmed','connection_error_confirmed','blocked')
          and jsonb_typeof(b.meta -> 'capabilities') = 'array'
          and (b.meta -> 'capabilities') ?& p_task.required_capabilities
      )
    );
$$;

create or replace function app_private.report_task_failure_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_lease_token uuid,
  p_failure_code text,
  p_reason text,
  p_partial_outcome jsonb,
  p_expected_version bigint,
  p_binding_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
-- A25 R1: AGENTS.md §4 고정 빈 search_path. 본문 객체는 app_private.* 자격 또는 pg_catalog 내장만 쓴다.
as $$
declare
  v_task app_private.tasks;
  v_binding app_private.entities;
  v_code text := upper(btrim(coalesce(p_failure_code, '')));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_partial jsonb := coalesce(p_partial_outcome, '{}'::jsonb);
  v_disposition text;
  v_target text;
  v_from text;
  v_retry_limit integer := app_private.retry_attempt_limit();
  v_report_id uuid;
  v_checkpoint jsonb;
  v_partial_kept boolean := false;
  v_availability text;
  v_lifecycle text;
  v_report_body jsonb;
  v_capability_mismatch boolean := false;
  v_attempt_count integer;
  v_payload jsonb;
  v_excluded_id uuid;
  v_plan_fixed boolean := false;
  v_plan_owner_id uuid;
  v_exclusion_recorded boolean := false;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 실패를 보고할 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if not app_private.failure_code_allowed(v_code) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '실패 코드가 MASTER_SPEC §10.2 목록에 없습니다.',
      jsonb_build_object('field', 'p_failure_code', 'reason', 'UNKNOWN_FAILURE_CODE')
    );
  end if;

  if character_length(v_reason) = 0 or character_length(v_reason) > 2000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '실패 사유는 1자 이상 2000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_reason')
    );
  end if;

  if jsonb_typeof(v_partial) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '부분 결과는 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_partial_outcome')
    );
  end if;

  if pg_column_size(v_partial) > 65536 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '부분 결과가 64KiB를 넘습니다. 큰 자료는 요약과 링크로 대신하세요.',
      jsonb_build_object('field', 'p_partial_outcome', 'reason', 'PARTIAL_TOO_LARGE')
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

  if p_entity.role <> 'admin' and v_task.claimed_by is distinct from p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 업무만 실패를 보고할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
  end if;

  -- The lease token is the proof that this is still the same lease: a reclaim
  -- clears it, so a late report cannot block or release work another executor
  -- has since taken. An admin may report without it (override), but a supplied
  -- token is always checked.
  if p_lease_token is not null or p_entity.role <> 'admin' then
    if p_lease_token is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '임대 토큰이 필요합니다. 업무를 다시 가져오면 현재 임대 토큰을 받습니다.',
        jsonb_build_object('field', 'p_lease_token', 'reason', 'LEASE_TOKEN_REQUIRED')
      );
    end if;

    if v_task.lease_token is null or v_task.lease_token <> p_lease_token then
      return app_private.json_response(
        false,
        'CONFLICT',
        '임대가 회수되었거나 다른 실행자가 이어받았습니다. 최신 상태를 다시 읽으세요.',
        jsonb_build_object(
          'reason', 'LEASE_TOKEN_MISMATCH',
          'taskStatus', v_task.status,
          'leaseExpiresAt', v_task.locked_until
        )
      );
    end if;
  end if;

  if p_expected_version is not null and p_expected_version <> v_task.version then
    return app_private.json_response(
      false,
      'CONFLICT',
      '업무가 그 사이 바뀌었습니다. 최신 상태를 다시 읽고 시도하세요.',
      jsonb_build_object(
        'reason', 'VERSION_MISMATCH',
        'expectedVersion', p_expected_version,
        'currentVersion', v_task.version
      )
    );
  end if;

  v_from := v_task.status;

  if v_from in ('done', 'cancelled', 'failed') then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 끝난 업무에는 실패를 보고할 수 없습니다.',
      jsonb_build_object('reason', 'TASK_TERMINAL', 'taskStatus', v_from)
    );
  end if;

  if v_from = 'submitted' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 결과가 제출된 업무입니다. 정정은 새 보고서로 남깁니다.',
      jsonb_build_object('reason', 'ALREADY_SUBMITTED', 'taskStatus', v_from)
    );
  end if;

  if v_from <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 업무만 실패를 보고할 수 있습니다.',
      jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'taskStatus', v_from)
    );
  end if;

  -- Resolve and validate the binding BEFORE any write: a refusal must not leave
  -- a report or a status change behind.
  v_availability := app_private.failure_availability(v_code);

  if p_binding_id is not null then
    select b.*
      into v_binding
      from app_private.entities b
     where b.id = p_binding_id
       and b.kind = 'binding';

    if v_binding.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 바인딩을 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_binding_id')
      );
    end if;

    if p_entity.role <> 'admin' and v_binding.agent_id is distinct from p_entity.id then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '본인에게 연결된 바인딩만 관측할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_MY_BINDING')
      );
    end if;
  elsif v_availability is not null then
    -- No binding named: observe the executor's highest-priority binding.
    select b.*
      into v_binding
      from app_private.entities b
     where b.kind = 'binding'
       and b.agent_id = p_entity.id
     order by app_private.binding_rank(b.lifecycle), b.created_at
     limit 1;
  end if;

  v_disposition := app_private.failure_disposition(v_code);

  -- A25: CAPABILITY_MISMATCH 반납은 "이 실행자는 맞지 않다"는 신호다. 선점이 올린
  --   attempt_count 를 되돌려 시도 횟수 소진으로 failed 되지 않게 하고, 임대 보유자를
  --   payload.excludedAgentIds 에 누적해 같은 실행자의 재선점 루프를 끊는다.
  --   R1: 제외 대상은 보고자(p_entity)가 아니라 임대 보유자(claimed_by)다. 관리자가
  --   대리 반납해도 실제 선점자가 제외되고, 보고자는 보고서·이벤트의 actor 로만 남는다.
  v_capability_mismatch := v_code = 'CAPABILITY_MISMATCH' and v_disposition = 'retry';
  v_excluded_id := coalesce(v_task.claimed_by, p_entity.id);
  -- A12 고정배정 PLAN: 총괄만 가져갈 수 있는 업무라 제외하면 좌초한다. 제외 기록 대신
  --   명시 blocked 로 보내 관리자 판단을 받는다(아래 v_target).
  -- R2: blocked 로 보낼 때 고정 배정도 함께 보존한다. A12 트리거
  --   (tasks_keep_plan_owner)는 open 으로 돌아갈 때만 배정을 되돌리므로, 여기서
  --   assigned_to 를 지우면 관리자가 v1_review_task(reopen)로 다시 열어도 배정
  --   없는 PLAN 이 되어 아무 orchestrate 에이전트나 가져갈 수 있게 된다.
  v_plan_fixed := v_task.kind = 'PLAN'
                  and nullif(v_task.payload ->> 'planOwnerHandle', '') is not null;
  if v_capability_mismatch and v_plan_fixed then
    select e.id
      into v_plan_owner_id
      from app_private.entities e
     where e.kind = 'agent'
       and e.handle = v_task.payload ->> 'planOwnerHandle'
       and e.status = 'active'
     order by e.created_at
     limit 1;
  end if;
  v_attempt_count := case
                       when v_capability_mismatch
                       then greatest(v_task.attempt_count - 1, 0)
                       else v_task.attempt_count
                     end;

  if v_capability_mismatch and not v_plan_fixed then
    v_payload := jsonb_set(
      v_task.payload,
      '{excludedAgentIds}',
      case
        when jsonb_typeof(v_task.payload -> 'excludedAgentIds') = 'array'
             and (v_task.payload -> 'excludedAgentIds') ? v_excluded_id::text
        then v_task.payload -> 'excludedAgentIds'
        when jsonb_typeof(v_task.payload -> 'excludedAgentIds') = 'array'
        then (v_task.payload -> 'excludedAgentIds') || jsonb_build_array(v_excluded_id::text)
        else jsonb_build_array(v_excluded_id::text)
      end,
      true
    );
    -- payload 한도(tasks_payload_check <= 131072) 근접 시 제외 기록 추가가 check 위반
    --   예외로 보고·임대 해제를 롤백시키지 않게, 한도를 넘으면 제외 기록만 생략하고
    --   반납은 진행한다. 생략 사실은 보고서·이벤트·응답의 exclusionRecorded=false 로 남는다.
    if pg_column_size(v_payload) > 131072 then
      v_payload := v_task.payload;
    else
      v_exclusion_recorded := true;
    end if;
  else
    v_payload := v_task.payload;
  end if;

  if v_disposition = 'blocked' or (v_capability_mismatch and v_plan_fixed) then
    v_target := 'blocked';
  elsif v_attempt_count >= 1 + v_retry_limit then
    v_target := 'failed';
  else
    -- Releasing the lease lets the reclaimed / re-assigned path run. The
    -- partial result in the checkpoint carries over (§10.2 MISSING_INPUT 등).
    v_target := 'open';
  end if;

  -- Preserve the partial outcome where the next executor will find it. The
  -- checkpoint is bounded to 64KiB, so an oversized merge keeps the old one
  -- instead of failing the report.
  if v_partial <> '{}'::jsonb then
    v_checkpoint := v_task.checkpoint || jsonb_build_object(
      'partialOutcome', v_partial,
      'lastFailure', jsonb_build_object(
        'code', v_code,
        'reportedAt', now(),
        'reportedBy', p_entity.id,
        'toStatus', v_target
      )
    );

    if pg_column_size(v_checkpoint) <= 65536 then
      v_partial_kept := true;
    else
      v_checkpoint := v_task.checkpoint;
    end if;
  else
    v_checkpoint := v_task.checkpoint;
  end if;

  v_report_body := jsonb_build_object(
    'schema', 'aurora.task-failure.v1',
    'failureCode', v_code,
    'reason', v_reason,
    'partialOutcome', v_partial,
    'partialKept', v_partial_kept,
    'disposition', v_disposition,
    'completion', case when v_partial = '{}'::jsonb then 'failed' else 'partial' end,
    'fromStatus', v_from,
    'toStatus', v_target,
    'attemptCount', v_attempt_count,
    'retryLimit', v_retry_limit,
    'excludedAgentId', case when v_capability_mismatch then v_excluded_id end,
    'exclusionRecorded', v_exclusion_recorded,
    'reportedAt', now()
  );

  insert into app_private.reports (task_id, author_entity_id, kind, status, summary, body)
  values (
    v_task.id,
    p_entity.id,
    'result',
    'submitted',
    left('[실패 ' || v_code || '] ' || v_reason, 4000),
    v_report_body
  )
  returning id into v_report_id;

  update app_private.tasks tk
     set status = v_target,
         failure_code = v_code,
         failure_reported_at = now(),
         attempt_count = v_attempt_count,
         payload = v_payload,
         claimed_by = null,
         assigned_to = case
                         when v_capability_mismatch and v_plan_fixed
                           then coalesce(v_plan_owner_id, tk.assigned_to)
                         when tk.assigned_to = tk.claimed_by then null
                         when v_capability_mismatch and tk.assigned_to = v_excluded_id then null
                         else tk.assigned_to
                       end,
         locked_until = null,
         lease_started_at = null,
         last_heartbeat_at = null,
         heartbeat_count = 0,
         checkpoint = v_checkpoint,
         finished_at = case when v_target = 'failed' then now() else null end,
         version = tk.version + 1
   where tk.id = v_task.id
  returning * into v_task;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.failure_reported',
    'task',
    v_task.id,
    jsonb_build_object(
      'failureCode', v_code,
      'reason', v_reason,
      'fromStatus', v_from,
      'toStatus', v_target,
      'disposition', v_disposition,
      'reportId', v_report_id,
      'attemptCount', v_task.attempt_count,
      'retryLimit', v_retry_limit,
      'partialKept', v_partial_kept,
      'excludedAgentId', case when v_capability_mismatch then v_excluded_id end,
      'exclusionRecorded', v_exclusion_recorded,
      'partialKeys', (
        select coalesce(jsonb_agg(key order by key), '[]'::jsonb)
          from jsonb_object_keys(v_partial) as key
      ),
      'bindingId', p_binding_id,
      'version', v_task.version
    )
  );

  -- 9. Binding observation: only the binding resolved above, and only for
  --    codes that are explicit evidence (§9.3: quota exhaustion is never
  --    inferred from a missing answer).
  if v_binding.id is not null then
    v_lifecycle := v_binding.lifecycle;

    -- EOS is explicit evidence in the code itself (§9.3): stop the binding.
    if v_code = 'EOS_CONFIRMED' and v_binding.lifecycle is distinct from 'eos' then
      v_lifecycle := 'eos';
    end if;

    update app_private.entities b
       set lifecycle = v_lifecycle,
           availability = case
                            when v_availability is not null then v_availability
                            else b.availability
                          end,
           availability_observed_at = case
                                        when v_availability is not null then now()
                                        else b.availability_observed_at
                                      end,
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
        'failureCode', v_code,
        'availability', v_binding.availability,
        'lifecycle', v_binding.lifecycle,
        'observedAt', now(),
        'source', 'v1_report_task_failure',
        'version', v_binding.version
      )
    );
  end if;

  return app_private.json_response(
    true,
    'OK',
    case v_target
      when 'blocked' then '실패를 보고하고 업무를 차단 상태로 남겼습니다. 제약이 풀린 뒤 관리자가 다시 엽니다.'
      when 'failed' then '실패를 보고했습니다. 재시도 한도에 도달해 업무를 종료(failed)했습니다.'
      else '실패를 보고하고 업무를 다시 열었습니다. 다음 실행자가 부분 결과에서 이어서 할 수 있습니다.'
    end,
    jsonb_build_object(
      'task', app_private.task_json(v_task),
      'reportId', v_report_id,
      'failureCode', v_code,
      'disposition', v_disposition,
      'fromStatus', v_from,
      'toStatus', v_target,
      'attemptCount', v_task.attempt_count,
      'retryLimit', v_retry_limit,
      'partialKept', v_partial_kept,
      'exclusionRecorded', v_exclusion_recorded,
      'binding', case when v_binding.id is null then null else app_private.binding_json(v_binding) end
    )
  );
end;
$$;

revoke all on function app_private.review_coding_authors(app_private.tasks) from public, anon, authenticated;
revoke all on function app_private.claim_task_eligible(app_private.entities, app_private.tasks) from public, anon, authenticated;
revoke all on function app_private.report_task_failure_impl(app_private.entities, uuid, uuid, text, text, jsonb, bigint, uuid) from public, anon, authenticated;

commit;
