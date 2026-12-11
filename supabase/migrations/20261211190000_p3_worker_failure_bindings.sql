-- AURORA — P3 AI worker: failure / partial-result reporting, lease token,
-- app·account·binding connection state and the claim availability gate
-- (MASTER_SPEC.md §4.2, §5.1, §5.2, §9.2–§9.4, §10.2, §12.2)
--
-- This migration builds on P1 and P2 without changing their contracts:
--   1. `tasks` gains `lease_token`, `failure_code`, `failure_reported_at` and
--      the terminal status `failed` (§5.1 FAILED). The lease token is issued by
--      a BEFORE UPDATE trigger and cleared whenever the task leaves `claimed`,
--      so every writer keeps the same behaviour without re-implementing claim.
--   2. `v1_report_task_failure` records a failure or a partial outcome with
--      `MASTER_SPEC.md` §10.2 codes, validates the lease token and the
--      claimant, replays safely through `p_request_id`, preserves the partial
--      result in the checkpoint and in a report row, and moves the task with
--      the state graph: blocked for constraint failures, open (retry) while the
--      attempt budget allows, failed once it is exhausted.
--   3. `entities` gains the binding columns from §4.2/§9.3: lifecycle and
--      availability stay independent, the app/account links are explicit and a
--      user-disabled binding cannot be re-activated implicitly.
--   4. `v1_list_my_bindings`, `v1_list_bindings`,
--      `v1_update_binding_state` and `v1_observe_binding_availability` are the
--      minimum read/observe/admin surface for the `/apps` and `/agent` pages.
--   5. `v1_claim_task` refuses an executor whose only bindings are disabled,
--      EOS, blocked, in connection error or confirmed quota-exhausted — the
--      §5.2 step 2 availability filter the P2 queue was missing.
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and
-- no grant to anon/authenticated; access is only through SECURITY DEFINER
-- `public.v1_*` functions with a fixed search_path and auth.uid() identity.

begin;

-- ---------------------------------------------------------------------------
-- 1. tasks — lease token, failure bookkeeping, `failed` status
-- ---------------------------------------------------------------------------
alter table app_private.tasks
  add column lease_token uuid,
  add column failure_code text,
  add column failure_reported_at timestamptz;

comment on column app_private.tasks.lease_token is
  'Opaque id of the current lease, issued on claim and cleared when the task leaves claimed. Required to report a failure; never shown in the page text or in copied instructions.';
comment on column app_private.tasks.failure_code is
  'Last failure reported by the lease owner (MASTER_SPEC.md §10.2). Cleared on a successful submit.';
comment on column app_private.tasks.failure_reported_at is
  'Server time of the last accepted failure report.';

alter table app_private.tasks
  add constraint tasks_failure_code_check check (
    failure_code is null or failure_code in (
      'QUOTA_CONFIRMED', 'NO_CONTACT', 'LEASE_TIMEOUT', 'AUTH_REQUIRED',
      'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH', 'INVALID_OUTPUT', 'MISSING_INPUT',
      'APPROVAL_REQUIRED', 'POLICY_BLOCK', 'BLOCKED_COST',
      'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED', 'DB_UNAVAILABLE'
    )
  );

-- The P1 column check only knew the six P0/P1/P2 statuses.
alter table app_private.tasks drop constraint tasks_status_check;
alter table app_private.tasks
  add constraint tasks_status_check check (
    status in ('open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed')
  );

comment on column app_private.tasks.status is
  'Queue state. `failed` is terminal (retry budget exhausted); resuming it means creating a new task (§5.1).';

-- ---------------------------------------------------------------------------
-- 2. State graph — add claimed → failed; failed stays terminal
-- ---------------------------------------------------------------------------
create or replace function app_private.task_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_from is null or p_to is null then false
    when p_from = p_to then true
    when p_from = 'open'      and p_to in ('claimed', 'blocked', 'cancelled') then true
    when p_from = 'claimed'   and p_to in ('submitted', 'open', 'blocked', 'cancelled', 'failed') then true
    when p_from = 'submitted' and p_to in ('done', 'open', 'blocked', 'cancelled') then true
    when p_from = 'blocked'   and p_to in ('open', 'cancelled') then true
    else false
  end;
$$;

comment on function app_private.task_transition_allowed(text, text) is
  'The only place the allowed task status graph is defined. `failed` is terminal; the trigger enforces it for every writer.';

-- ---------------------------------------------------------------------------
-- 3. Lease token + failure bookkeeping trigger
--    Keeps the P2 claim/submit/reclaim implementations untouched:
--      * entering `claimed` without a token issues one,
--      * leaving `claimed` always clears it (a stale worker cannot report
--        against a reclaimed or re-claimed task),
--      * a successful submit clears the previous failure code.
-- ---------------------------------------------------------------------------
create or replace function app_private.tasks_lease_bookkeeping()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'claimed' then
    if new.lease_token is null then
      new.lease_token := gen_random_uuid();
    end if;
  else
    new.lease_token := null;
  end if;

  if new.status = 'submitted' and old.status is distinct from 'submitted' then
    new.failure_code := null;
  end if;

  return new;
end;
$$;

create trigger tasks_lease_bookkeeping
  before update on app_private.tasks
  for each row execute function app_private.tasks_lease_bookkeeping();

-- ---------------------------------------------------------------------------
-- 4. Projections — lease token is returned only where the worker needs it
--    `task_json` answers claim/heartbeat/review/submit; `task_brief_json` is the
--    small list projection. Both now carry the last failure for context.
-- ---------------------------------------------------------------------------
create or replace function app_private.task_json(t app_private.tasks)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', t.id,
    'title', t.title,
    'kind', t.kind,
    'status', t.status,
    'priority', t.priority,
    'claimedBy', t.claimed_by,
    'assignedTo', t.assigned_to,
    'lockedUntil', t.locked_until,
    'leaseStartedAt', t.lease_started_at,
    'lastHeartbeatAt', t.last_heartbeat_at,
    'heartbeatCount', t.heartbeat_count,
    'attemptCount', t.attempt_count,
    'checkpoint', case when t.checkpoint = '{}'::jsonb then null else t.checkpoint end,
    'checkpointSavedAt', t.checkpoint #>> '{meta,savedAt}',
    'hasCheckpoint', t.checkpoint <> '{}'::jsonb,
    'failureCode', t.failure_code,
    'failureReportedAt', t.failure_reported_at,
    'dueAt', t.due_at,
    'finishedAt', t.finished_at,
    'payload', t.payload,
    'leaseToken', t.lease_token,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

create or replace function app_private.task_brief_json(t app_private.tasks)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', t.id,
    'title', t.title,
    'kind', t.kind,
    'status', t.status,
    'priority', t.priority,
    'claimedBy', t.claimed_by,
    'assignedTo', t.assigned_to,
    'lockedUntil', t.locked_until,
    'lastHeartbeatAt', t.last_heartbeat_at,
    'heartbeatCount', t.heartbeat_count,
    'attemptCount', t.attempt_count,
    'hasCheckpoint', t.checkpoint <> '{}'::jsonb,
    'failureCode', t.failure_code,
    'failureReportedAt', t.failure_reported_at,
    'dueAt', t.due_at,
    'finishedAt', t.finished_at,
    'payload', t.payload,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. Failure-code helpers (§10.2)
-- ---------------------------------------------------------------------------
create or replace function app_private.failure_code_allowed(p_code text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_code in (
    'QUOTA_CONFIRMED', 'NO_CONTACT', 'LEASE_TIMEOUT', 'AUTH_REQUIRED',
    'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH', 'INVALID_OUTPUT', 'MISSING_INPUT',
    'APPROVAL_REQUIRED', 'POLICY_BLOCK', 'BLOCKED_COST',
    'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED', 'DB_UNAVAILABLE'
  ), false);
$$;

comment on function app_private.failure_code_allowed(text) is
  'The §10.2 failure-code vocabulary. A code outside it is refused, not stored as free text.';

create or replace function app_private.failure_disposition(p_code text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_code in (
      'QUOTA_CONFIRMED', 'AUTH_REQUIRED', 'APPROVAL_REQUIRED', 'POLICY_BLOCK',
      'BLOCKED_COST', 'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED'
    ) then 'blocked'
    when p_code in (
      'NO_CONTACT', 'LEASE_TIMEOUT', 'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH',
      'INVALID_OUTPUT', 'MISSING_INPUT', 'DB_UNAVAILABLE'
    ) then 'retry'
    else null
  end;
$$;

comment on function app_private.failure_disposition(text) is
  'Constraint failures block; transient / re-assignable failures retry while the attempt budget lasts.';

create or replace function app_private.failure_availability(p_code text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_code = 'QUOTA_CONFIRMED' then 'quota_exhausted_confirmed'
    when p_code = 'AUTH_REQUIRED' then 'connection_error_confirmed'
    when p_code in ('POLICY_BLOCK', 'BLOCKED_COST', 'EOS_CONFIRMED') then 'blocked'
    when p_code = 'APPROVAL_REQUIRED' then 'waiting'
    when p_code in ('NO_CONTACT', 'LEASE_TIMEOUT') then 'unknown'
    else null
  end;
$$;

comment on function app_private.failure_availability(text) is
  'Binding availability a failure report is explicit evidence for. Null means the code says nothing about availability.';

create or replace function app_private.retry_attempt_limit()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select app_private.policy_limit('limit.task_retry_attempts', 2);
$$;

comment on function app_private.retry_attempt_limit() is
  'Retries after the first attempt (MASTER_SPEC.md §10.2 default 2). Configurable by policy, never by an executor.';

-- ---------------------------------------------------------------------------
-- 6. entities — app / app_account / binding state (§4.2, §9.3)
-- ---------------------------------------------------------------------------
alter table app_private.entities
  add column lifecycle text,
  add column availability text not null default 'unknown',
  add column availability_observed_at timestamptz,
  add column last_contact_at timestamptz,
  add column agent_id uuid references app_private.entities (id) on delete set null,
  add column app_id uuid references app_private.entities (id) on delete set null,
  add column app_account_id uuid references app_private.entities (id) on delete set null,
  add column user_disabled boolean not null default false;

alter table app_private.entities
  add constraint entities_lifecycle_check check (
    lifecycle is null
    or lifecycle in ('candidate', 'probation', 'active', 'reserve', 'disabled', 'eos')
  ),
  add constraint entities_availability_check check (
    availability in (
      'unknown', 'available_observed', 'busy', 'waiting',
      'quota_exhausted_confirmed', 'connection_error_confirmed', 'stale', 'blocked'
    )
  ),
  add constraint entities_binding_shape check (
    kind <> 'binding'
    or (lifecycle is not null and agent_id is not null and app_account_id is not null)
  );

comment on column app_private.entities.lifecycle is
  'Binding lifecycle (§9.3): candidate · probation · active · reserve · disabled · eos. Independent from availability.';
comment on column app_private.entities.availability is
  'Last observed availability (§9.3), not a promise of continuous availability. quota_exhausted_confirmed needs explicit evidence.';
comment on column app_private.entities.availability_observed_at is
  'When availability was last observed. Old observations should be shown as stale, not as current.';
comment on column app_private.entities.user_disabled is
  'True when the human owner disabled this binding. Only an explicit re-enable may move it back to active.';

create unique index entities_binding_unique
  on app_private.entities (agent_id, app_account_id)
  where kind = 'binding';

create index entities_binding_lifecycle_idx
  on app_private.entities (lifecycle, availability)
  where kind = 'binding';

create index entities_binding_agent_idx
  on app_private.entities (agent_id)
  where kind = 'binding' and agent_id is not null;

-- ---------------------------------------------------------------------------
-- 7. Binding projections
-- ---------------------------------------------------------------------------
create or replace function app_private.binding_rank(p_lifecycle text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_lifecycle
    when 'active' then 0
    when 'probation' then 1
    when 'reserve' then 2
    when 'candidate' then 3
    when 'disabled' then 4
    else 5
  end;
$$;

create or replace function app_private.binding_json(b app_private.entities)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', b.id,
    'name', b.name,
    'lifecycle', b.lifecycle,
    'availability', b.availability,
    'availabilityObservedAt', b.availability_observed_at,
    'lastContactAt', b.last_contact_at,
    'agentId', b.agent_id,
    'agentName', (select a.name from app_private.entities a where a.id = b.agent_id),
    'appId', b.app_id,
    'appName', (select p.name from app_private.entities p where p.id = b.app_id),
    'appAccountId', b.app_account_id,
    'accountLabel', (select c.name from app_private.entities c where c.id = b.app_account_id),
    'mode', b.meta ->> 'mode',
    'priority', case
                  when coalesce(b.meta ->> 'priority', '') ~ '^[0-9]{1,3}$'
                  then (b.meta ->> 'priority')::integer
                  else null
                end,
    'scheduleEvidence', b.meta ->> 'schedule_evidence',
    'capabilities', coalesce(b.meta -> 'capabilities', '[]'::jsonb),
    'quotaGroup', b.meta ->> 'quota_group',
    'userDisabled', b.user_disabled,
    'entityStatus', b.status,
    'version', b.version,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  );
$$;

create or replace function app_private.binding_vocabulary()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'lifecycle', jsonb_build_array('candidate', 'probation', 'active', 'reserve', 'disabled', 'eos'),
    'availability', jsonb_build_array(
      'unknown', 'available_observed', 'busy', 'waiting',
      'quota_exhausted_confirmed', 'connection_error_confirmed', 'stale', 'blocked'
    ),
    'terminalLifecycle', jsonb_build_array('eos')
  );
$$;

-- ---------------------------------------------------------------------------
-- 8. v1_report_task_failure — failure / partial result from the lease owner
-- ---------------------------------------------------------------------------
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
set search_path = public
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

  if v_disposition = 'blocked' then
    v_target := 'blocked';
  elsif v_task.attempt_count >= 1 + v_retry_limit then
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
    'attemptCount', v_task.attempt_count,
    'retryLimit', v_retry_limit,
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
         claimed_by = null,
         assigned_to = case when tk.assigned_to = tk.claimed_by then null else tk.assigned_to end,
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
      'binding', case when v_binding.id is null then null else app_private.binding_json(v_binding) end
    )
  );
end;
$$;

create or replace function public.v1_report_task_failure(
  p_task_id uuid,
  p_lease_token uuid,
  p_failure_code text,
  p_reason text,
  p_partial_outcome jsonb default '{}'::jsonb,
  p_request_id uuid default null,
  p_expected_version bigint default null,
  p_binding_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_report_task_failure',
      jsonb_build_object(
        'taskId', p_task_id,
        'leaseToken', p_lease_token,
        'failureCode', upper(btrim(coalesce(p_failure_code, ''))),
        'reason', btrim(coalesce(p_reason, '')),
        'partialOutcome', coalesce(p_partial_outcome, '{}'::jsonb),
        'bindingId', p_binding_id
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

  v_response := app_private.report_task_failure_impl(
    v_entity,
    p_task_id,
    p_lease_token,
    p_failure_code,
    p_reason,
    p_partial_outcome,
    p_expected_version,
    p_binding_id
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Claim availability gate (§5.2 step 2)
--     An executor with binding rows may only claim when at least one binding is
--     usable. Executors without binding rows (P1/P2 fixtures, admin smoke) keep
--     working unchanged, so this is additive.
-- ---------------------------------------------------------------------------
create or replace function app_private.binding_claim_guard(p_entity app_private.entities)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_usable integer;
  v_quota integer;
begin
  select count(*)::integer
    into v_total
    from app_private.entities b
   where b.kind = 'binding'
     and b.agent_id = p_entity.id;

  if v_total = 0 then
    return null;
  end if;

  select count(*)::integer
    into v_usable
    from app_private.entities b
   where b.kind = 'binding'
     and b.agent_id = p_entity.id
     and b.status = 'active'
     and b.lifecycle in ('candidate', 'probation', 'active', 'reserve')
     and b.availability not in (
       'quota_exhausted_confirmed', 'connection_error_confirmed', 'blocked'
     );

  if v_usable > 0 then
    return null;
  end if;

  select count(*)::integer
    into v_quota
    from app_private.entities b
   where b.kind = 'binding'
     and b.agent_id = p_entity.id
     and b.availability = 'quota_exhausted_confirmed';

  if v_quota > 0 then
    return app_private.json_response(
      false,
      'QUOTA_CONFIRMED',
      '연결된 바인딩의 무료 한도 소진이 확인되어 새 업무를 가져오지 않습니다. 한도가 확인되면 관리자가 다시 엽니다.',
      jsonb_build_object('reason', 'BINDING_QUOTA_CONFIRMED', 'bindings', v_total)
    );
  end if;

  return app_private.json_response(
    false,
    'APP_UNAVAILABLE',
    '연결된 바인딩이 모두 비활성·차단·연결 오류 상태입니다. 관리자가 상태를 확인해야 합니다.',
    jsonb_build_object('reason', 'NO_USABLE_BINDING', 'bindings', v_total)
  );
end;
$$;

create or replace function public.v1_claim_task(
  p_task_id uuid,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_guard jsonb;
  v_response jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_claim_task',
      jsonb_build_object('taskId', p_task_id)::text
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

  v_guard := app_private.binding_claim_guard(v_entity);

  if v_guard is not null then
    v_response := v_guard;
  else
    v_response := app_private.claim_task_impl(v_entity, p_task_id);
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Binding reads
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_my_bindings(
  p_lifecycle text default null,
  p_limit integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := coalesce(p_limit, 25);
  v_bindings jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_lifecycle is not null
     and p_lifecycle not in ('candidate', 'probation', 'active', 'reserve', 'disabled', 'eos') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 lifecycle 값입니다.',
      jsonb_build_object('field', 'p_lifecycle')
    );
  end if;

  if v_limit < 1 or v_limit > 100 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '개수는 1건 이상 100건 이하여야 합니다.',
      jsonb_build_object('field', 'p_limit')
    );
  end if;

  select coalesce(
           jsonb_agg(app_private.binding_json(b) order by app_private.binding_rank(b.lifecycle), b.name),
           '[]'::jsonb
         )
    into v_bindings
    from (
      select en.*
        from app_private.entities en
       where en.kind = 'binding'
         and en.agent_id = v_entity.id
         and (p_lifecycle is null or en.lifecycle = p_lifecycle)
       order by app_private.binding_rank(en.lifecycle), en.name
       limit v_limit
    ) b;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'bindings', v_bindings,
      'count', jsonb_array_length(v_bindings),
      'agentId', v_entity.id,
      'vocabulary', app_private.binding_vocabulary()
    )
  );
end;
$$;

create or replace function public.v1_list_bindings(
  p_lifecycle text default null,
  p_availability text default null,
  p_limit integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := coalesce(p_limit, 25);
  v_bindings jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 전체 바인딩을 볼 수 있습니다.');
  end if;

  if p_lifecycle is not null
     and p_lifecycle not in ('candidate', 'probation', 'active', 'reserve', 'disabled', 'eos') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 lifecycle 값입니다.',
      jsonb_build_object('field', 'p_lifecycle')
    );
  end if;

  if p_availability is not null
     and p_availability not in (
       'unknown', 'available_observed', 'busy', 'waiting',
       'quota_exhausted_confirmed', 'connection_error_confirmed', 'stale', 'blocked'
     ) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 availability 값입니다.',
      jsonb_build_object('field', 'p_availability')
    );
  end if;

  if v_limit < 1 or v_limit > 100 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '개수는 1건 이상 100건 이하여야 합니다.',
      jsonb_build_object('field', 'p_limit')
    );
  end if;

  select coalesce(
           jsonb_agg(app_private.binding_json(b) order by app_private.binding_rank(b.lifecycle), b.name),
           '[]'::jsonb
         )
    into v_bindings
    from (
      select en.*
        from app_private.entities en
       where en.kind = 'binding'
         and (p_lifecycle is null or en.lifecycle = p_lifecycle)
         and (p_availability is null or en.availability = p_availability)
       order by app_private.binding_rank(en.lifecycle), en.name
       limit v_limit
    ) b;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'bindings', v_bindings,
      'count', jsonb_array_length(v_bindings),
      'vocabulary', app_private.binding_vocabulary()
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. Binding state management (admin) and observation (owner / admin)
-- ---------------------------------------------------------------------------
create or replace function app_private.update_binding_state_impl(
  p_entity app_private.entities,
  p_binding_id uuid,
  p_lifecycle text,
  p_availability text,
  p_reason text,
  p_expected_version bigint,
  p_confirm_user_reenable boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_binding app_private.entities;
  v_lifecycle text := nullif(btrim(coalesce(p_lifecycle, '')), '');
  v_availability text := nullif(btrim(coalesce(p_availability, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_from_lifecycle text;
  v_from_availability text;
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 바인딩 상태를 바꿀 수 있습니다.');
  end if;

  if p_binding_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '바인딩 ID가 필요합니다.',
      jsonb_build_object('field', 'p_binding_id')
    );
  end if;

  if v_reason is not null and character_length(v_reason) > 1000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '사유는 1000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_reason')
    );
  end if;

  if v_lifecycle is null and v_availability is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'lifecycle 또는 availability 중 하나는 바꿔야 합니다.',
      jsonb_build_object('field', 'p_lifecycle')
    );
  end if;

  if v_lifecycle is not null
     and v_lifecycle not in ('candidate', 'probation', 'active', 'reserve', 'disabled', 'eos') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 lifecycle 값입니다.',
      jsonb_build_object('field', 'p_lifecycle')
    );
  end if;

  if v_availability is not null
     and v_availability not in (
       'unknown', 'available_observed', 'busy', 'waiting',
       'quota_exhausted_confirmed', 'connection_error_confirmed', 'stale', 'blocked'
     ) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 availability 값입니다.',
      jsonb_build_object('field', 'p_availability')
    );
  end if;

  select b.*
    into v_binding
    from app_private.entities b
   where b.id = p_binding_id
     and b.kind = 'binding'
     for update;

  if v_binding.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 바인딩을 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_binding_id')
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_binding.version then
    return app_private.json_response(
      false,
      'CONFLICT',
      '바인딩이 그 사이 바뀌었습니다. 최신 상태를 다시 읽고 시도하세요.',
      jsonb_build_object(
        'reason', 'VERSION_MISMATCH',
        'expectedVersion', p_expected_version,
        'currentVersion', v_binding.version
      )
    );
  end if;

  v_from_lifecycle := v_binding.lifecycle;
  v_from_availability := v_binding.availability;

  if v_lifecycle is not null and v_lifecycle <> v_from_lifecycle then
    if v_from_lifecycle = 'eos' then
      return app_private.json_response(
        false,
        'CONFLICT',
        'EOS로 종료된 바인딩은 되살리지 않습니다. 새 바인딩을 등록하세요.',
        jsonb_build_object('reason', 'BINDING_EOS_TERMINAL', 'lifecycle', v_from_lifecycle)
      );
    end if;

    -- §9.3: a binding the user disabled is never re-activated implicitly.
    if v_binding.user_disabled
       and v_from_lifecycle = 'disabled'
       and v_lifecycle <> 'disabled'
       and not coalesce(p_confirm_user_reenable, false) then
      return app_private.json_response(
        false,
        'CONFLICT',
        '사용자가 비활성화한 바인딩입니다. 다시 켜려면 명시적인 재활성 확인이 필요합니다.',
        jsonb_build_object('reason', 'USER_DISABLED_BINDING', 'field', 'p_confirm_user_reenable')
      );
    end if;
  end if;

  update app_private.entities b
     set lifecycle = coalesce(v_lifecycle, b.lifecycle),
         availability = coalesce(v_availability, b.availability),
         availability_observed_at = case
                                      when v_availability is not null then now()
                                      else b.availability_observed_at
                                    end,
         user_disabled = case
                           when v_lifecycle = 'disabled' then true
                           when v_lifecycle is not null and v_lifecycle <> 'disabled'
                                and b.user_disabled and coalesce(p_confirm_user_reenable, false) then false
                           else b.user_disabled
                         end,
         version = b.version + 1
   where b.id = v_binding.id
  returning * into v_binding;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'binding.state_changed',
    'entity',
    v_binding.id,
    jsonb_build_object(
      'fromLifecycle', v_from_lifecycle,
      'toLifecycle', v_binding.lifecycle,
      'fromAvailability', v_from_availability,
      'toAvailability', v_binding.availability,
      'reason', v_reason,
      'userDisabled', v_binding.user_disabled,
      'version', v_binding.version
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '바인딩 상태를 바꿨습니다.',
    jsonb_build_object(
      'binding', app_private.binding_json(v_binding),
      'fromLifecycle', v_from_lifecycle,
      'toLifecycle', v_binding.lifecycle,
      'fromAvailability', v_from_availability,
      'toAvailability', v_binding.availability
    )
  );
end;
$$;

create or replace function public.v1_update_binding_state(
  p_binding_id uuid,
  p_lifecycle text default null,
  p_availability text default null,
  p_reason text default null,
  p_request_id uuid default null,
  p_expected_version bigint default null,
  p_confirm_user_reenable boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_update_binding_state',
      jsonb_build_object(
        'bindingId', p_binding_id,
        'lifecycle', nullif(btrim(coalesce(p_lifecycle, '')), ''),
        'availability', nullif(btrim(coalesce(p_availability, '')), ''),
        'reason', nullif(btrim(coalesce(p_reason, '')), ''),
        'confirmUserReenable', coalesce(p_confirm_user_reenable, false)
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

  v_response := app_private.update_binding_state_impl(
    v_entity,
    p_binding_id,
    p_lifecycle,
    p_availability,
    p_reason,
    p_expected_version,
    p_confirm_user_reenable
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_observe_binding_availability(
  p_binding_id uuid,
  p_availability text,
  p_note text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_binding app_private.entities;
  v_availability text := nullif(btrim(coalesce(p_availability, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_response jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_observe_binding_availability',
      jsonb_build_object(
        'bindingId', p_binding_id,
        'availability', v_availability,
        'note', v_note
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

  if p_binding_id is null then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '바인딩 ID가 필요합니다.',
      jsonb_build_object('field', 'p_binding_id')
    );
  elsif v_availability is null
        or v_availability not in (
          'unknown', 'available_observed', 'busy', 'waiting',
          'quota_exhausted_confirmed', 'connection_error_confirmed', 'stale', 'blocked'
        ) then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 availability 값입니다.',
      jsonb_build_object('field', 'p_availability')
    );
  elsif v_note is not null and character_length(v_note) > 500 then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '관측 메모는 500자 이하여야 합니다.',
      jsonb_build_object('field', 'p_note')
    );
  else
    select b.*
      into v_binding
      from app_private.entities b
     where b.id = p_binding_id
       and b.kind = 'binding'
       for update;

    if v_binding.id is null then
      v_response := app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 바인딩을 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_binding_id')
      );
    elsif v_entity.role <> 'admin' and v_binding.agent_id is distinct from v_entity.id then
      v_response := app_private.json_response(
        false,
        'FORBIDDEN',
        '본인에게 연결된 바인딩만 관측할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_MY_BINDING')
      );
    else
      update app_private.entities b
         set availability = v_availability,
             availability_observed_at = now(),
             last_contact_at = now(),
             version = b.version + 1
       where b.id = v_binding.id
      returning * into v_binding;

      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
      values (
        v_entity.id,
        'binding.availability_observed',
        'entity',
        v_binding.id,
        jsonb_build_object(
          'availability', v_binding.availability,
          'note', v_note,
          'source', 'v1_observe_binding_availability',
          'version', v_binding.version
        )
      );

      v_response := app_private.json_response(
        true,
        'OK',
        '가용 상태를 관측값으로 기록했습니다. 연결이 켜졌다는 뜻은 아닙니다.',
        jsonb_build_object('binding', app_private.binding_json(v_binding))
      );
    end if;
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. State machine read — include `failed`
-- ---------------------------------------------------------------------------
create or replace function public.v1_task_state_machine()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_transitions jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'from', f.status,
               'to', t.status,
               'actor', case
                          when f.status = 'open' and t.status = 'claimed' then 'executor'
                          when f.status = 'claimed' and t.status = 'open' then 'scheduler'
                          when f.status = 'claimed'
                               and t.status in ('submitted', 'blocked', 'failed') then 'claimant'
                          else 'admin'
                        end
             )
             order by f.status, t.status
           ),
           '[]'::jsonb
         )
    into v_transitions
    from unnest(array['open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled', 'failed']) as f(status)
    cross join unnest(array['open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled', 'failed']) as t(status)
   where f.status <> t.status
     and app_private.task_transition_allowed(f.status, t.status);

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'statuses', jsonb_build_array('open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled', 'failed'),
      'terminal', jsonb_build_array('done', 'cancelled', 'failed'),
      'transitions', v_transitions
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 14. Grants — authenticated reaches only the public v1 surface
-- ---------------------------------------------------------------------------
revoke all on function app_private.failure_code_allowed(text) from public;
revoke all on function app_private.failure_code_allowed(text) from anon;
revoke all on function app_private.failure_code_allowed(text) from authenticated;

revoke all on function app_private.failure_disposition(text) from public;
revoke all on function app_private.failure_disposition(text) from anon;
revoke all on function app_private.failure_disposition(text) from authenticated;

revoke all on function app_private.failure_availability(text) from public;
revoke all on function app_private.failure_availability(text) from anon;
revoke all on function app_private.failure_availability(text) from authenticated;

revoke all on function app_private.retry_attempt_limit() from public;
revoke all on function app_private.retry_attempt_limit() from anon;
revoke all on function app_private.retry_attempt_limit() from authenticated;

revoke all on function app_private.binding_rank(text) from public;
revoke all on function app_private.binding_rank(text) from anon;
revoke all on function app_private.binding_rank(text) from authenticated;

revoke all on function app_private.binding_json(app_private.entities) from public;
revoke all on function app_private.binding_json(app_private.entities) from anon;
revoke all on function app_private.binding_json(app_private.entities) from authenticated;

revoke all on function app_private.binding_vocabulary() from public;
revoke all on function app_private.binding_vocabulary() from anon;
revoke all on function app_private.binding_vocabulary() from authenticated;

revoke all on function app_private.binding_claim_guard(app_private.entities) from public;
revoke all on function app_private.binding_claim_guard(app_private.entities) from anon;
revoke all on function app_private.binding_claim_guard(app_private.entities) from authenticated;

revoke all on function app_private.tasks_lease_bookkeeping() from public;
revoke all on function app_private.tasks_lease_bookkeeping() from anon;
revoke all on function app_private.tasks_lease_bookkeeping() from authenticated;

revoke all on function app_private.report_task_failure_impl(app_private.entities, uuid, uuid, text, text, jsonb, bigint, uuid) from public;
revoke all on function app_private.report_task_failure_impl(app_private.entities, uuid, uuid, text, text, jsonb, bigint, uuid) from anon;
revoke all on function app_private.report_task_failure_impl(app_private.entities, uuid, uuid, text, text, jsonb, bigint, uuid) from authenticated;

revoke all on function app_private.update_binding_state_impl(app_private.entities, uuid, text, text, text, bigint, boolean) from public;
revoke all on function app_private.update_binding_state_impl(app_private.entities, uuid, text, text, text, bigint, boolean) from anon;
revoke all on function app_private.update_binding_state_impl(app_private.entities, uuid, text, text, text, bigint, boolean) from authenticated;

revoke all on function public.v1_report_task_failure(uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from public;
revoke all on function public.v1_report_task_failure(uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from anon;
grant execute on function public.v1_report_task_failure(uuid, uuid, text, text, jsonb, uuid, bigint, uuid) to authenticated;

revoke all on function public.v1_list_my_bindings(text, integer) from public;
revoke all on function public.v1_list_my_bindings(text, integer) from anon;
grant execute on function public.v1_list_my_bindings(text, integer) to authenticated;

revoke all on function public.v1_list_bindings(text, text, integer) from public;
revoke all on function public.v1_list_bindings(text, text, integer) from anon;
grant execute on function public.v1_list_bindings(text, text, integer) to authenticated;

revoke all on function public.v1_update_binding_state(uuid, text, text, text, uuid, bigint, boolean) from public;
revoke all on function public.v1_update_binding_state(uuid, text, text, text, uuid, bigint, boolean) from anon;
grant execute on function public.v1_update_binding_state(uuid, text, text, text, uuid, bigint, boolean) to authenticated;

revoke all on function public.v1_observe_binding_availability(uuid, text, text, uuid) from public;
revoke all on function public.v1_observe_binding_availability(uuid, text, text, uuid) from anon;
grant execute on function public.v1_observe_binding_availability(uuid, text, text, uuid) to authenticated;

commit;
