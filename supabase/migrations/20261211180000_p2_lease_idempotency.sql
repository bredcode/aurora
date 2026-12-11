-- AURORA — P2 execution core: lease heartbeat, expiry reclaim, idempotency,
-- enforced state transitions, concurrency limits and admin review
-- (MASTER_SPEC.md §4.3, §5.1–§5.5, §6.1, §10, §11)
--
-- This migration builds on the P1 schema and RPCs without changing them:
--   1. `tasks` gains lease bookkeeping (lease_started_at, last_heartbeat_at,
--      heartbeat_count, attempt_count, checkpoint, finished_at).
--   2. The whole status graph open → claimed → submitted → done / blocked /
--      cancelled is enforced by a BEFORE UPDATE trigger, so no caller — UI,
--      RPC or ad-hoc SQL — can perform a transition the graph forbids. The
--      RPC layer still decides *who* may perform an allowed transition.
--   3. `v1_heartbeat_lease` extends a live lease and stores a checkpoint.
--   4. `v1_reclaim_expired_leases` (admin) and
--      `v1_reclaim_expired_leases_scheduler` (service_role/cron only) return
--      expired `claimed` work to `open` with an audit event.
--   5. `p_request_id` makes every state-changing RPC idempotent: the same
--      request replayed returns the stored answer instead of acting twice.
--      The optional argument keeps the P1 call shape working unchanged.
--   6. A per-entity (and per-quota-group) concurrent-claim limit is enforced
--      server-side; default stays at 1 live lease (P1 behaviour).
--   7. `v1_review_task` / `v1_cancel_task` close the lifecycle for admins.
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and
-- no grant to anon/authenticated; access is only through the SECURITY DEFINER
-- `public.v1_*` functions with a fixed search_path and auth.uid() identity.

begin;

-- ---------------------------------------------------------------------------
-- 1. tasks — lease, heartbeat, checkpoint, attempt bookkeeping
-- ---------------------------------------------------------------------------
alter table app_private.tasks
  add column lease_started_at timestamptz,
  add column last_heartbeat_at timestamptz,
  add column heartbeat_count integer not null default 0,
  add column attempt_count integer not null default 0,
  add column checkpoint jsonb not null default '{}'::jsonb,
  add column finished_at timestamptz;

alter table app_private.tasks
  add constraint tasks_heartbeat_count_nonneg check (heartbeat_count >= 0),
  add constraint tasks_attempt_count_nonneg check (attempt_count >= 0),
  add constraint tasks_checkpoint_shape check (
    jsonb_typeof(checkpoint) = 'object' and pg_column_size(checkpoint) <= 65536
  );

comment on column app_private.tasks.lease_started_at is
  'Server time the current lease began. The maximum total lease is measured from here, not from the last heartbeat.';
comment on column app_private.tasks.last_heartbeat_at is
  'Server time of the last accepted heartbeat. A browser refresh is not a heartbeat.';
comment on column app_private.tasks.heartbeat_count is
  'Heartbeats accepted for the current lease. Reset when a lease is claimed or reclaimed.';
comment on column app_private.tasks.attempt_count is
  'How many times this task has been claimed. Incremented on claim, never by a late submit.';
comment on column app_private.tasks.checkpoint is
  'Resumable partial result written by v1_heartbeat_lease. Bounded to 64KiB; never holds secrets or tokens.';
comment on column app_private.tasks.finished_at is
  'Server time the task reached done or cancelled.';

-- ---------------------------------------------------------------------------
-- 2. Idempotency records
--    One row per (actor, request_id). `payload_hash` is md5 of the canonical
--    jsonb argument set, so a reused request_id with a different payload is a
--    CONFLICT instead of silently returning another request's answer.
--    This is RPC bookkeeping, not a seventh user work table (D-004 keeps the
--    six work tables; this table holds no user content).
-- ---------------------------------------------------------------------------
create table app_private.idempotency_keys (
  actor_entity_id uuid not null references app_private.entities (id) on delete cascade,
  request_id uuid not null,
  rpc_name text not null check (character_length(rpc_name) between 1 and 80),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{32}$'),
  outcome text not null default 'in_progress' check (outcome in ('in_progress', 'completed')),
  code text check (code is null or character_length(code) between 1 and 40),
  response jsonb not null default '{}'::jsonb check (jsonb_typeof(response) = 'object'),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (actor_entity_id, request_id)
);

comment on table app_private.idempotency_keys is
  'Replay record for state-changing v1 RPCs. A repeat of (actor, request_id) returns the stored envelope; a different payload under the same id is refused.';
comment on column app_private.idempotency_keys.response is
  'The exact envelope returned the first time. It contains only the task/report projection, never a secret or lease token.';

create index idempotency_created_idx on app_private.idempotency_keys (created_at);
create index idempotency_completed_idx
  on app_private.idempotency_keys (completed_at)
  where outcome = 'completed';

alter table app_private.idempotency_keys enable row level security;

revoke all on table app_private.idempotency_keys from public;
revoke all on table app_private.idempotency_keys from anon;
revoke all on table app_private.idempotency_keys from authenticated;

-- ---------------------------------------------------------------------------
-- 3. State machine — one authority for the allowed edges
--    `open → claimed → submitted → done / blocked / cancelled`, plus the
--    recovery edges (claimed → open on reclaim/rework, blocked → open).
--    Terminal states have no outgoing edge. Actor rules live in the RPCs.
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
    when p_from = 'claimed'   and p_to in ('submitted', 'open', 'blocked', 'cancelled') then true
    when p_from = 'submitted' and p_to in ('done', 'open', 'blocked', 'cancelled') then true
    when p_from = 'blocked'   and p_to in ('open', 'cancelled') then true
    else false
  end;
$$;

comment on function app_private.task_transition_allowed(text, text) is
  'The only place the allowed task status graph is defined. The trigger below enforces it for every writer.';

create or replace function app_private.tasks_enforce_transition()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status
     and not app_private.task_transition_allowed(old.status, new.status) then
    raise exception 'task status transition % -> % is not allowed', old.status, new.status
      using errcode = '23514',
            hint = 'Use the v1_* RPC that owns this transition (MASTER_SPEC.md §5.1).';
  end if;

  if new.status = 'claimed'
     and (new.claimed_by is null or new.locked_until is null) then
    raise exception 'a claimed task must keep its claimant and lease deadline'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger tasks_enforce_transition
  before update on app_private.tasks
  for each row execute function app_private.tasks_enforce_transition();

-- ---------------------------------------------------------------------------
-- 4. Limits — policy row first, then the entity override in meta.limits
--    `policies(kind='limit', policy_key=..., data = {"max": n})`.
-- ---------------------------------------------------------------------------
create or replace function app_private.policy_limit(p_key text, p_default integer)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select greatest(1, least(100, (p.data ->> 'max')::integer))
        from app_private.policies p
       where p.policy_key = p_key
         and p.kind = 'limit'
         and p.state = 'active'
         and jsonb_typeof(p.data -> 'max') = 'number'
         and (p.expires_at is null or p.expires_at > now())
       order by p.version desc
       limit 1
    ),
    p_default
  );
$$;

create or replace function app_private.meta_limit(p_meta jsonb, p_key text, p_default integer)
returns integer
language sql
immutable
set search_path = public
as $$
  select greatest(
    1,
    least(
      100,
      coalesce(
        (
          select e.value::integer
            from jsonb_each_text(coalesce(p_meta -> 'limits', '{}'::jsonb)) as e(key, value)
           where e.key = p_key
             and e.value ~ '^[0-9]{1,3}$'
           limit 1
        ),
        p_default
      )
    )
  );
$$;

create or replace function app_private.live_lease_limit(p_entity app_private.entities)
returns integer
language sql
stable
set search_path = public
as $$
  select app_private.meta_limit(
    p_entity.meta,
    'concurrent_claims',
    app_private.policy_limit('limit.agent_concurrent_claims', 1)
  );
$$;

create or replace function app_private.lease_interval_minutes(p_entity app_private.entities)
returns integer
language sql
stable
set search_path = public
as $$
  select app_private.meta_limit(
    p_entity.meta,
    'lease_interval_minutes',
    app_private.policy_limit('limit.lease_interval_minutes', 20)
  );
$$;

create or replace function app_private.lease_max_minutes(p_entity app_private.entities)
returns integer
language sql
stable
set search_path = public
as $$
  select app_private.meta_limit(
    p_entity.meta,
    'lease_max_minutes',
    app_private.policy_limit('limit.lease_max_minutes', 120)
  );
$$;

create or replace function app_private.quota_group_of(p_entity app_private.entities)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(btrim(coalesce(p_entity.meta ->> 'quota_group', '')), '');
$$;

-- ---------------------------------------------------------------------------
-- 5. Idempotency helpers
--    `idempotency_begin` is the atomic gate: the first caller inserts the row
--    and owns the request; a concurrent duplicate waits on the primary key and
--    then reads the completed row (or, if the first transaction rolled back,
--    becomes the owner itself).
-- ---------------------------------------------------------------------------
create or replace function app_private.idempotency_begin(
  p_actor uuid,
  p_request_id uuid,
  p_rpc text,
  p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text := md5(p_payload);
  v_row app_private.idempotency_keys;
begin
  insert into app_private.idempotency_keys (actor_entity_id, request_id, rpc_name, payload_hash)
  values (p_actor, p_request_id, p_rpc, v_hash)
  on conflict (actor_entity_id, request_id) do nothing;

  if found then
    return jsonb_build_object('outcome', 'owner');
  end if;

  select k.*
    into v_row
    from app_private.idempotency_keys k
   where k.actor_entity_id = p_actor
     and k.request_id = p_request_id;

  if v_row.request_id is null then
    -- The conflicting transaction rolled back between our insert and read.
    return jsonb_build_object('outcome', 'pending');
  end if;

  if v_row.rpc_name <> p_rpc or v_row.payload_hash <> v_hash then
    return jsonb_build_object('outcome', 'conflict');
  end if;

  if v_row.outcome <> 'completed' then
    return jsonb_build_object('outcome', 'pending');
  end if;

  return jsonb_build_object('outcome', 'replay', 'response', v_row.response);
end;
$$;

create or replace function app_private.idempotency_complete(
  p_actor uuid,
  p_request_id uuid,
  p_response jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  update app_private.idempotency_keys
     set outcome = 'completed',
         code = p_response ->> 'code',
         response = p_response,
         completed_at = now()
   where actor_entity_id = p_actor
     and request_id = p_request_id;
$$;

-- ---------------------------------------------------------------------------
-- 6. Task projections
--    The list view stays small (no checkpoint body); the claim/heartbeat view
--    carries the resumable checkpoint because that is what the worker needs.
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
    'dueAt', t.due_at,
    'finishedAt', t.finished_at,
    'payload', t.payload,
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
    'dueAt', t.due_at,
    'finishedAt', t.finished_at,
    'payload', t.payload,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

-- ---------------------------------------------------------------------------
-- 7. v1_claim_task — atomic claim with reconnect, limits, idempotency
-- ---------------------------------------------------------------------------
create or replace function app_private.claim_task_impl(
  p_entity app_private.entities,
  p_task_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_existing app_private.tasks;
  v_limit integer := app_private.live_lease_limit(p_entity);
  v_group text := app_private.quota_group_of(p_entity);
  v_group_limit integer;
  v_group_count integer;
  v_live_count integer;
  v_interval integer := app_private.lease_interval_minutes(p_entity);
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 작업을 가져올 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  -- Re-entry: the same task with a live lease is the same lease.
  select tk.*
    into v_existing
    from app_private.tasks tk
   where tk.claimed_by = p_entity.id
     and tk.status = 'claimed'
     and tk.locked_until > now()
     and tk.id = p_task_id;

  if v_existing.id is not null then
    return app_private.json_response(
      true,
      'OK',
      '이미 가져간 작업입니다. 같은 임대를 이어서 씁니다.',
      jsonb_build_object(
        'task', app_private.task_json(v_existing),
        'leaseExpiresAt', v_existing.locked_until,
        'leaseMaxAt', v_existing.lease_started_at + make_interval(mins => app_private.lease_max_minutes(p_entity)),
        'limits', jsonb_build_object('concurrentClaims', v_limit, 'quotaGroup', v_group),
        'reconnected', true
      )
    );
  end if;

  -- Concurrency: one executor holds at most `concurrent_claims` live leases.
  select count(*)::integer
    into v_live_count
    from app_private.tasks tk
   where tk.claimed_by = p_entity.id
     and tk.status = 'claimed'
     and tk.locked_until > now();

  if v_live_count >= v_limit then
    select tk.*
      into v_existing
      from app_private.tasks tk
     where tk.claimed_by = p_entity.id
       and tk.status = 'claimed'
       and tk.locked_until > now()
     order by tk.locked_until desc
     limit 1;

    return app_private.json_response(
      false,
      'ACTIVE_LEASE_EXISTS',
      '이미 가져간 작업이 있습니다. 그 작업을 제출하거나 임대가 끝난 뒤 다시 시도하세요.',
      jsonb_build_object(
        'reason', 'CONCURRENCY_LIMIT',
        'task', app_private.task_json(v_existing),
        'leaseExpiresAt', v_existing.locked_until,
        'limit', v_limit
      )
    );
  end if;

  -- Quota group: several agents may share one provider account limit.
  if v_group is not null then
    v_group_limit := app_private.policy_limit('limit.quota_group_concurrent_claims', 1);

    select count(*)::integer
      into v_group_count
      from app_private.tasks tk
      join app_private.entities e on e.id = tk.claimed_by
     where tk.status = 'claimed'
       and tk.locked_until > now()
       and e.meta ->> 'quota_group' = v_group;

    if v_group_count >= v_group_limit then
      return app_private.json_response(
        false,
        'QUOTA_EXCEEDED',
        '같은 quota group에서 동시에 실행할 수 있는 한도에 도달했습니다.',
        jsonb_build_object(
          'reason', 'QUOTA_GROUP_LIMIT',
          'quotaGroup', v_group,
          'limit', v_group_limit,
          'inUse', v_group_count
        )
      );
    end if;
  end if;

  update app_private.tasks tk
     set status = 'claimed',
         claimed_by = p_entity.id,
         assigned_to = coalesce(tk.assigned_to, p_entity.id),
         locked_until = now() + make_interval(mins => v_interval),
         lease_started_at = now(),
         last_heartbeat_at = now(),
         heartbeat_count = 0,
         attempt_count = tk.attempt_count + 1,
         version = tk.version + 1
   where tk.id = p_task_id
     and tk.status = 'open'
     and (tk.assigned_to is null or tk.assigned_to = p_entity.id or p_entity.role = 'admin')
  returning * into v_task;

  if not found then
    select tk.* into v_existing from app_private.tasks tk where tk.id = p_task_id;

    if v_existing.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    end if;

    if v_existing.status <> 'open' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '이미 다른 실행자가 가져갔거나 종료된 업무입니다.',
        jsonb_build_object(
          'reason', 'TASK_NOT_OPEN',
          'task', app_private.task_json(v_existing)
        )
      );
    end if;

    return app_private.json_response(
      false,
      'FORBIDDEN',
      '다른 실행자에게 배정된 업무입니다.',
      jsonb_build_object('reason', 'TASK_NOT_ASSIGNED')
    );
  end if;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.claimed',
    'task',
    v_task.id,
    jsonb_build_object(
      'leaseExpiresAt', v_task.locked_until,
      'leaseStartedAt', v_task.lease_started_at,
      'attemptCount', v_task.attempt_count,
      'checkpointCarried', v_task.checkpoint <> '{}'::jsonb,
      'version', v_task.version
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '업무를 가져왔습니다.',
    jsonb_build_object(
      'task', app_private.task_json(v_task),
      'leaseExpiresAt', v_task.locked_until,
      'leaseMaxAt', v_task.lease_started_at + make_interval(mins => app_private.lease_max_minutes(p_entity)),
      'limits', jsonb_build_object(
        'concurrentClaims', v_limit,
        'quotaGroup', v_group,
        'quotaGroupLimit', v_group_limit
      ),
      'reconnected', false
    )
  );
end;
$$;

drop function public.v1_claim_task(uuid);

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

  v_response := app_private.claim_task_impl(v_entity, p_task_id);

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. v1_heartbeat_lease — extend a live lease, keep progress and checkpoint
-- ---------------------------------------------------------------------------
create or replace function app_private.heartbeat_lease_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_progress_note text,
  p_next_step text,
  p_checkpoint jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_start timestamptz;
  v_max integer := app_private.lease_max_minutes(p_entity);
  v_interval integer := app_private.lease_interval_minutes(p_entity);
  v_lease_max_at timestamptz;
  v_new_until timestamptz;
  v_note text := nullif(btrim(coalesce(p_progress_note, '')), '');
  v_next text := nullif(btrim(coalesce(p_next_step, '')), '');
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 임대를 연장할 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_note is not null and character_length(v_note) > 500 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '진행 요약은 500자 이하여야 합니다.',
      jsonb_build_object('field', 'p_progress_note')
    );
  end if;

  if v_next is not null and character_length(v_next) > 500 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '다음 단계는 500자 이하여야 합니다.',
      jsonb_build_object('field', 'p_next_step')
    );
  end if;

  if p_checkpoint is not null then
    if jsonb_typeof(p_checkpoint) <> 'object' then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '체크포인트는 JSON 객체여야 합니다.',
        jsonb_build_object('field', 'p_checkpoint')
      );
    end if;

    if pg_column_size(p_checkpoint) > 65536 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '체크포인트가 64KiB를 넘습니다. 큰 자료는 요약과 링크로 대신하세요.',
        jsonb_build_object('field', 'p_checkpoint', 'reason', 'CHECKPOINT_TOO_LARGE')
      );
    end if;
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

  if v_task.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 업무만 임대를 연장할 수 있습니다.',
      jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'task', app_private.task_brief_json(v_task))
    );
  end if;

  if p_entity.role <> 'admin' and v_task.claimed_by is distinct from p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 업무의 임대만 연장할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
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

  if p_entity.role <> 'admin'
     and v_task.locked_until is not null
     and v_task.locked_until <= now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 이어서 하세요.',
      jsonb_build_object(
        'reason', 'LEASE_EXPIRED',
        'leaseExpiresAt', v_task.locked_until
      )
    );
  end if;

  v_start := coalesce(v_task.lease_started_at, now());
  v_lease_max_at := v_start + make_interval(mins => v_max);

  if now() >= v_lease_max_at then
    return app_private.json_response(
      false,
      'CONFLICT',
      '한 번의 임대에서 연장할 수 있는 최대 시간에 도달했습니다. 결과를 제출하고 다시 가져오세요.',
      jsonb_build_object(
        'reason', 'LEASE_MAX_REACHED',
        'leaseStartedAt', v_start,
        'leaseMaxAt', v_lease_max_at,
        'maxMinutes', v_max
      )
    );
  end if;

  v_new_until := least(now() + make_interval(mins => v_interval), v_lease_max_at);

  update app_private.tasks tk
     set locked_until = v_new_until,
         lease_started_at = v_start,
         last_heartbeat_at = now(),
         heartbeat_count = tk.heartbeat_count + 1,
         checkpoint = coalesce(p_checkpoint, tk.checkpoint),
         version = tk.version + 1
   where tk.id = v_task.id
  returning * into v_task;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.heartbeat',
    'task',
    v_task.id,
    jsonb_build_object(
      'leaseExpiresAt', v_task.locked_until,
      'leaseMaxAt', v_lease_max_at,
      'heartbeatCount', v_task.heartbeat_count,
      'progressNote', v_note,
      'nextStep', v_next,
      'checkpointSaved', p_checkpoint is not null
    )
  );

  if p_checkpoint is not null then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (
      p_entity.id,
      'task.checkpoint_saved',
      'task',
      v_task.id,
      jsonb_build_object(
        'bytes', pg_column_size(v_task.checkpoint),
        'keys', (
          select coalesce(jsonb_agg(key order by key), '[]'::jsonb)
            from jsonb_object_keys(v_task.checkpoint) as key
        ),
        'nextStep', v_next
      )
    );
  end if;

  return app_private.json_response(
    true,
    'OK',
    case
      when p_checkpoint is not null then '임대를 연장하고 체크포인트를 저장했습니다.'
      else '임대를 연장했습니다.'
    end,
    jsonb_build_object(
      'task', app_private.task_json(v_task),
      'leaseExpiresAt', v_task.locked_until,
      'leaseMaxAt', v_lease_max_at,
      'heartbeatCount', v_task.heartbeat_count,
      'checkpointSaved', p_checkpoint is not null
    )
  );
end;
$$;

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
    v_entity,
    p_task_id,
    p_progress_note,
    p_next_step,
    p_checkpoint,
    p_expected_version
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. v1_submit_task_result — same contract as P1 plus idempotency
-- ---------------------------------------------------------------------------
create or replace function app_private.submit_task_result_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_summary text,
  p_result jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_report_id uuid;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 결과를 제출할 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if p_summary is null
     or character_length(btrim(p_summary)) = 0
     or character_length(p_summary) > 4000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '요약은 1자 이상 4000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_summary')
    );
  end if;

  if p_result is null or jsonb_typeof(p_result) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결과 본문은 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_result')
    );
  end if;

  if pg_column_size(p_result) > 131072 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결과 본문이 128KiB를 넘습니다. 큰 자료는 요약과 링크로 대신하세요.',
      jsonb_build_object('field', 'p_result', 'reason', 'RESULT_TOO_LARGE')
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
      '본인이 가져간 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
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

  if v_task.status in ('submitted', 'done') then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 제출된 업무입니다. 정정은 새 보고서로 남깁니다.',
      jsonb_build_object('reason', 'ALREADY_SUBMITTED', 'task', app_private.task_brief_json(v_task))
    );
  end if;

  if v_task.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'task', app_private.task_brief_json(v_task))
    );
  end if;

  if p_entity.role <> 'admin'
     and v_task.locked_until is not null
     and v_task.locked_until <= now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
      jsonb_build_object('reason', 'LEASE_EXPIRED', 'leaseExpiresAt', v_task.locked_until)
    );
  end if;

  insert into app_private.reports (task_id, author_entity_id, kind, status, summary, body)
  values (v_task.id, p_entity.id, 'result', 'submitted', btrim(p_summary), p_result)
  returning id into v_report_id;

  update app_private.tasks tk
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = tk.version + 1
   where tk.id = v_task.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.submitted',
    'task',
    v_task.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'fromStatus', v_task.status,
      'heartbeatCount', v_task.heartbeat_count,
      'attemptCount', v_task.attempt_count
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '결과를 제출했습니다.',
    jsonb_build_object(
      'reportId', v_report_id,
      'taskStatus', 'submitted',
      'version', v_task.version + 1
    )
  );
end;
$$;

drop function public.v1_submit_task_result(uuid, text, jsonb);

create or replace function public.v1_submit_task_result(
  p_task_id uuid,
  p_summary text,
  p_result jsonb,
  p_request_id uuid default null,
  p_expected_version bigint default null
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
      'v1_submit_task_result',
      jsonb_build_object(
        'taskId', p_task_id,
        'summary', btrim(coalesce(p_summary, '')),
        'result', p_result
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

  v_response := app_private.submit_task_result_impl(
    v_entity,
    p_task_id,
    p_summary,
    p_result,
    p_expected_version
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Reclaim — expired `claimed` work goes back to `open`
--     Same implementation for the admin RPC and the scheduler entry point.
-- ---------------------------------------------------------------------------
create or replace function app_private.reclaim_expired_leases_impl(
  p_actor uuid,
  p_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row app_private.tasks;
  v_updated app_private.tasks;
  v_ids uuid[] := array[]::uuid[];
  v_count integer := 0;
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
    update app_private.tasks tk
       set status = 'open',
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
        'reason', 'LEASE_EXPIRED',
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
$$;

create or replace function public.v1_reclaim_expired_leases(
  p_limit integer default 50,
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
  v_response jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 만료 임대를 회수할 수 있습니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_reclaim_expired_leases',
      jsonb_build_object('limit', p_limit)::text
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

  v_response := app_private.reclaim_expired_leases_impl(v_entity.id, coalesce(p_limit, 50));

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- Scheduler entry point: cron has no end-user JWT (auth.uid() is null), and the
-- execute grant is limited to service_role. An authenticated session must use
-- the admin RPC above.
create or replace function public.v1_reclaim_expired_leases_scheduler(
  p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '스케줄러 전용 함수입니다. 관리자 세션은 v1_reclaim_expired_leases를 쓰세요.'
    );
  end if;

  return app_private.reclaim_expired_leases_impl(null, coalesce(p_limit, 50));
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Admin review / cancel — close the lifecycle
-- ---------------------------------------------------------------------------
create or replace function app_private.review_task_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_decision text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_from text;
  v_to text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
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

  if p_decision is null or p_decision not in ('done', 'rework', 'blocked', 'reopen') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결정은 done, rework, blocked, reopen 중 하나여야 합니다.',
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
     or (p_decision = 'reopen' and v_from <> 'blocked') then
    return app_private.json_response(
      false,
      'CONFLICT',
      case p_decision
        when 'reopen' then '차단(blocked) 상태의 업무만 다시 열 수 있습니다.'
        else '제출(submitted)된 업무만 검수할 수 있습니다.'
      end,
      jsonb_build_object(
        'reason', 'INVALID_TRANSITION',
        'fromStatus', v_from,
        'toStatus', v_to,
        'task', app_private.task_brief_json(v_task)
      )
    );
  end if;

  update app_private.tasks tk
     set status = v_to,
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
$$;

create or replace function public.v1_review_task(
  p_task_id uuid,
  p_decision text,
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
      'v1_review_task',
      jsonb_build_object(
        'taskId', p_task_id,
        'decision', p_decision,
        'note', btrim(coalesce(p_note, ''))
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

  v_response := app_private.review_task_impl(v_entity, p_task_id, p_decision, p_note);

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function app_private.cancel_task_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_from text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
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
    jsonb_build_object('task', app_private.task_brief_json(v_task), 'fromStatus', v_from, 'toStatus', 'cancelled')
  );
end;
$$;

create or replace function public.v1_cancel_task(
  p_task_id uuid,
  p_reason text default null,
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
      'v1_cancel_task',
      jsonb_build_object('taskId', p_task_id, 'reason', btrim(coalesce(p_reason, '')))::text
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

  v_response := app_private.cancel_task_impl(v_entity, p_task_id, p_reason);

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. v1_task_state_machine — read the graph the server enforces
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
                          when t.status = 'submitted' then 'claimant'
                          when f.status = 'claimed' and t.status = 'open' then 'scheduler'
                          else 'admin'
                        end
             )
             order by f.status, t.status
           ),
           '[]'::jsonb
         )
    into v_transitions
    from unnest(array['open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled']) as f(status)
    cross join unnest(array['open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled']) as t(status)
   where f.status <> t.status
     and app_private.task_transition_allowed(f.status, t.status);

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'statuses', jsonb_build_array('open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled'),
      'terminal', jsonb_build_array('done', 'cancelled'),
      'transitions', v_transitions
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. v1_list_agent_tasks — same visibility, brief projection (no checkpoint body)
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_agent_tasks(p_status text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_tasks jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 작업 목록을 조회할 수 없습니다.');
  end if;

  if p_status is not null
     and p_status not in ('open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 상태 값입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  select coalesce(
           jsonb_agg(
             app_private.task_brief_json(t)
             order by t.priority desc, t.created_at asc
           ),
           '[]'::jsonb
         )
    into v_tasks
    from (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
         and (
           v_entity.role = 'admin'
           or tk.claimed_by = v_entity.id
           or (
             tk.status = 'open'
             and (tk.assigned_to is null or tk.assigned_to = v_entity.id)
           )
           or (
             tk.status = 'submitted'
             and tk.claimed_by = v_entity.id
           )
         )
       order by tk.priority desc, tk.created_at asc
       limit 50
    ) t;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('tasks', v_tasks, 'count', jsonb_array_length(v_tasks))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 14. Grants — authenticated may call the worker/admin RPCs only; the
--     scheduler entry point belongs to service_role.
-- ---------------------------------------------------------------------------
revoke all on function app_private.task_transition_allowed(text, text) from public;
revoke all on function app_private.task_transition_allowed(text, text) from anon;
revoke all on function app_private.task_transition_allowed(text, text) from authenticated;

revoke all on function app_private.tasks_enforce_transition() from public;
revoke all on function app_private.tasks_enforce_transition() from anon;
revoke all on function app_private.tasks_enforce_transition() from authenticated;

revoke all on function app_private.policy_limit(text, integer) from public;
revoke all on function app_private.policy_limit(text, integer) from anon;
revoke all on function app_private.policy_limit(text, integer) from authenticated;

revoke all on function app_private.meta_limit(jsonb, text, integer) from public;
revoke all on function app_private.meta_limit(jsonb, text, integer) from anon;
revoke all on function app_private.meta_limit(jsonb, text, integer) from authenticated;

revoke all on function app_private.live_lease_limit(app_private.entities) from public;
revoke all on function app_private.live_lease_limit(app_private.entities) from anon;
revoke all on function app_private.live_lease_limit(app_private.entities) from authenticated;

revoke all on function app_private.lease_interval_minutes(app_private.entities) from public;
revoke all on function app_private.lease_interval_minutes(app_private.entities) from anon;
revoke all on function app_private.lease_interval_minutes(app_private.entities) from authenticated;

revoke all on function app_private.lease_max_minutes(app_private.entities) from public;
revoke all on function app_private.lease_max_minutes(app_private.entities) from anon;
revoke all on function app_private.lease_max_minutes(app_private.entities) from authenticated;

revoke all on function app_private.quota_group_of(app_private.entities) from public;
revoke all on function app_private.quota_group_of(app_private.entities) from anon;
revoke all on function app_private.quota_group_of(app_private.entities) from authenticated;

revoke all on function app_private.idempotency_begin(uuid, uuid, text, text) from public;
revoke all on function app_private.idempotency_begin(uuid, uuid, text, text) from anon;
revoke all on function app_private.idempotency_begin(uuid, uuid, text, text) from authenticated;

revoke all on function app_private.idempotency_complete(uuid, uuid, jsonb) from public;
revoke all on function app_private.idempotency_complete(uuid, uuid, jsonb) from anon;
revoke all on function app_private.idempotency_complete(uuid, uuid, jsonb) from authenticated;

revoke all on function app_private.task_brief_json(app_private.tasks) from public;
revoke all on function app_private.task_brief_json(app_private.tasks) from anon;
revoke all on function app_private.task_brief_json(app_private.tasks) from authenticated;

revoke all on function app_private.claim_task_impl(app_private.entities, uuid) from public;
revoke all on function app_private.claim_task_impl(app_private.entities, uuid) from anon;
revoke all on function app_private.claim_task_impl(app_private.entities, uuid) from authenticated;

revoke all on function app_private.heartbeat_lease_impl(app_private.entities, uuid, text, text, jsonb, bigint) from public;
revoke all on function app_private.heartbeat_lease_impl(app_private.entities, uuid, text, text, jsonb, bigint) from anon;
revoke all on function app_private.heartbeat_lease_impl(app_private.entities, uuid, text, text, jsonb, bigint) from authenticated;

revoke all on function app_private.submit_task_result_impl(app_private.entities, uuid, text, jsonb, bigint) from public;
revoke all on function app_private.submit_task_result_impl(app_private.entities, uuid, text, jsonb, bigint) from anon;
revoke all on function app_private.submit_task_result_impl(app_private.entities, uuid, text, jsonb, bigint) from authenticated;

revoke all on function app_private.reclaim_expired_leases_impl(uuid, integer) from public;
revoke all on function app_private.reclaim_expired_leases_impl(uuid, integer) from anon;
revoke all on function app_private.reclaim_expired_leases_impl(uuid, integer) from authenticated;

revoke all on function app_private.review_task_impl(app_private.entities, uuid, text, text) from public;
revoke all on function app_private.review_task_impl(app_private.entities, uuid, text, text) from anon;
revoke all on function app_private.review_task_impl(app_private.entities, uuid, text, text) from authenticated;

revoke all on function app_private.cancel_task_impl(app_private.entities, uuid, text) from public;
revoke all on function app_private.cancel_task_impl(app_private.entities, uuid, text) from anon;
revoke all on function app_private.cancel_task_impl(app_private.entities, uuid, text) from authenticated;

revoke all on function public.v1_claim_task(uuid, uuid) from public;
revoke all on function public.v1_claim_task(uuid, uuid) from anon;
grant execute on function public.v1_claim_task(uuid, uuid) to authenticated;

revoke all on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) from public;
revoke all on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) from anon;
grant execute on function public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint) to authenticated;

revoke all on function public.v1_submit_task_result(uuid, text, jsonb, uuid, bigint) from public;
revoke all on function public.v1_submit_task_result(uuid, text, jsonb, uuid, bigint) from anon;
grant execute on function public.v1_submit_task_result(uuid, text, jsonb, uuid, bigint) to authenticated;

revoke all on function public.v1_reclaim_expired_leases(integer, uuid) from public;
revoke all on function public.v1_reclaim_expired_leases(integer, uuid) from anon;
grant execute on function public.v1_reclaim_expired_leases(integer, uuid) to authenticated;

revoke all on function public.v1_reclaim_expired_leases_scheduler(integer) from public;
revoke all on function public.v1_reclaim_expired_leases_scheduler(integer) from anon;
revoke all on function public.v1_reclaim_expired_leases_scheduler(integer) from authenticated;
grant execute on function public.v1_reclaim_expired_leases_scheduler(integer) to service_role;

revoke all on function public.v1_review_task(uuid, text, text, uuid) from public;
revoke all on function public.v1_review_task(uuid, text, text, uuid) from anon;
grant execute on function public.v1_review_task(uuid, text, text, uuid) to authenticated;

revoke all on function public.v1_cancel_task(uuid, text, uuid) from public;
revoke all on function public.v1_cancel_task(uuid, text, uuid) from anon;
grant execute on function public.v1_cancel_task(uuid, text, uuid) to authenticated;

revoke all on function public.v1_task_state_machine() from public;
revoke all on function public.v1_task_state_machine() from anon;
grant execute on function public.v1_task_state_machine() to authenticated;

commit;
