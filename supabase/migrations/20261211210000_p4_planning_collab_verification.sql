-- AURORA — P4 planning, collaboration and verification engine
-- (MASTER_SPEC.md §4.3, §4.5, §5.1, §5.5, §7.1–§7.3, §14 P4, §15 T06·T09·T10·T12·T24)
--
-- This migration builds on P1–P3 without changing their contracts:
--   1. `tasks` gains the planning columns from §4.3: parent/root/thread links,
--      objective, risk, verification_level, required_capabilities, depends_on,
--      depth, verification_round, author identity, verification target,
--      effect_key and the approval binding.
--   2. The status graph gains `waiting_dependency` and `waiting_approval`
--      (§5.1). The allowed edge list stays in one function so the trigger,
--      the RPCs and `v1_task_state_machine` cannot drift apart.
--   3. `v1_submit_user_input` records free text as a thread message and routes
--      meaning-dependent input to a PLAN task (§7.1).
--   4. `v1_send_message` / `v1_list_thread_messages` are the asynchronous
--      collaboration inbox (§7.2). A submitted report is immutable; a
--      correction is a new row linked by `revision_of`.
--   5. `v1_submit_plan` registers a whole task DAG atomically with server-side
--      cycle, depth, count and root-budget validation. Dependency completion
--      releases the next task automatically, dependency failure blocks it.
--   6. `v1_submit_verification` records a verdict, enforces an independent
--      verifier for verification_level >= 2, limits rebuttal rounds and opens
--      the approval gate (§7.3).
--   7. `v1_decide_approval` binds an approval to one payload hash and expiry;
--      a changed payload or an expired approval is refused and audited.
--   8. `v1_emergency_stop` blocks new claims, approvals and effect preparation
--      (T24); `v1_prepare_effect` / `v1_commit_effect_receipt` deduplicate an
--      external action by `effect_key` (§5.5).
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and
-- no grant to anon/authenticated; access is only through SECURITY DEFINER
-- `public.v1_*` functions with a fixed search_path and auth.uid() identity.

begin;

-- ---------------------------------------------------------------------------
-- 1. tasks — planning, dependency, verification and approval columns
-- ---------------------------------------------------------------------------
alter table app_private.tasks
  add column objective text,
  add column parent_task_id uuid references app_private.tasks (id) on delete set null,
  add column root_task_id uuid references app_private.tasks (id) on delete set null,
  add column thread_id uuid references app_private.entities (id) on delete set null,
  add column risk text not null default 'LOW',
  add column verification_level smallint not null default 0,
  add column required_capabilities text[] not null default '{}',
  add column depends_on uuid[] not null default '{}',
  add column depth smallint not null default 0,
  add column verification_round smallint not null default 0,
  add column author_agent_id uuid references app_private.entities (id) on delete set null,
  add column author_binding_id uuid references app_private.entities (id) on delete set null,
  add column verification_target_task_id uuid references app_private.tasks (id) on delete set null,
  add column effect_key text,
  add column approval_payload_hash text,
  add column approval_report_id uuid references app_private.reports (id) on delete set null,
  add column approval_requested_at timestamptz,
  add column approval_expires_at timestamptz,
  add column approval_decision text,
  add column approval_decided_at timestamptz,
  add column approval_decided_by uuid references app_private.entities (id) on delete set null;

alter table app_private.tasks
  add constraint tasks_objective_len check (objective is null or character_length(objective) <= 2000),
  add constraint tasks_risk_check check (risk in ('LOW', 'MEDIUM', 'HIGH', 'BLOCKED')),
  add constraint tasks_verification_level_check check (verification_level between 0 and 4),
  add constraint tasks_verification_round_check check (verification_round between 0 and 12),
  add constraint tasks_depth_check check (depth between 0 and 3),
  add constraint tasks_depends_on_card check (cardinality(depends_on) <= 20),
  add constraint tasks_capabilities_card check (cardinality(required_capabilities) <= 12),
  add constraint tasks_effect_key_check check (
    effect_key is null or effect_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'
  ),
  add constraint tasks_approval_decision_check check (
    approval_decision is null or approval_decision in ('approve', 'reject')
  );

comment on column app_private.tasks.objective is
  'What the task must achieve (§4.3). Empty for legacy rows; never used for authorisation.';
comment on column app_private.tasks.parent_task_id is
  'The PLAN task that created this task. Structure only; execution order comes from depends_on.';
comment on column app_private.tasks.root_task_id is
  'Root of the workflow this task belongs to. The root budget (§4.3) is counted per root.';
comment on column app_private.tasks.thread_id is
  'Collaboration thread (an entities row with kind=thread). Messages never replace a task result.';
comment on column app_private.tasks.risk is
  'Effective risk after the server policy is applied; a planner-submitted value is only a proposal.';
comment on column app_private.tasks.verification_level is
  '0 format · 1 self check · 2 independent · 3 rebuttal rounds · 4 user approval (§7.3).';
comment on column app_private.tasks.depends_on is
  'Predecessor task ids. A task is not claimable until every predecessor is done.';
comment on column app_private.tasks.depth is
  'Distance from the top-level request. The server refuses a plan deeper than the policy limit (initial 3).';
comment on column app_private.tasks.verification_round is
  'Verification rounds already spent on this task. Capped by policy (initial 3).';
comment on column app_private.tasks.author_agent_id is
  'Executor who submitted the current result. An independent verifier must not be this entity.';
comment on column app_private.tasks.verification_target_task_id is
  'For kind=VERIFY: the task whose result is being verified.';
comment on column app_private.tasks.effect_key is
  'External-effect dedupe key (§5.5). Unique; set by v1_prepare_effect only.';
comment on column app_private.tasks.approval_payload_hash is
  'md5 of the exact payload+result an approval was requested for. A later change blocks the approval (T06).';
comment on column app_private.tasks.approval_expires_at is
  'Approval must be decided before this time; afterwards it is refused and audited.';

-- The P3 column check did not know the planning wait states.
alter table app_private.tasks drop constraint tasks_status_check;
alter table app_private.tasks
  add constraint tasks_status_check check (
    status in (
      'waiting_dependency', 'waiting_approval',
      'open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed'
    )
  );

create index tasks_root_idx on app_private.tasks (root_task_id) where root_task_id is not null;
create index tasks_parent_idx on app_private.tasks (parent_task_id) where parent_task_id is not null;
create index tasks_thread_idx on app_private.tasks (thread_id) where thread_id is not null;
create index tasks_approval_idx
  on app_private.tasks (approval_expires_at)
  where status = 'waiting_approval';
create index tasks_waiting_dependency_idx
  on app_private.tasks (root_task_id)
  where status = 'waiting_dependency';

create unique index tasks_effect_key_unique
  on app_private.tasks (effect_key)
  where effect_key is not null;

-- The P1 audit table carried no severity; §4.6 lists one, and the P4 approval
-- and stop events must be distinguishable from routine traffic.
alter table app_private.events
  add column severity text not null default 'info'
    check (severity in ('debug', 'info', 'warning', 'critical'));

comment on column app_private.events.severity is
  'Audit importance. A denied approval or an emergency stop is warning/critical, not routine info.';

create index events_severity_idx on app_private.events (severity, created_at desc)
  where severity in ('warning', 'critical');

-- ---------------------------------------------------------------------------
-- 2. reports — thread link, revision link, evidence and metadata
-- ---------------------------------------------------------------------------
alter table app_private.reports
  add column thread_id uuid references app_private.entities (id) on delete set null,
  add column author_binding_id uuid references app_private.entities (id) on delete set null,
  add column revision_of uuid references app_private.reports (id) on delete set null,
  add column evidence jsonb not null default '[]'::jsonb,
  add column metadata jsonb not null default '{}'::jsonb;

alter table app_private.reports
  add constraint reports_evidence_shape check (
    jsonb_typeof(evidence) in ('array', 'object')
    and pg_column_size(evidence) <= 65536
  ),
  add constraint reports_metadata_shape check (
    jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 16384
  );

comment on column app_private.reports.revision_of is
  'A correction/rebuttal points at the report it answers. The original row is never updated (§4.5).';
comment on column app_private.reports.evidence is
  'Evidence objects (§4.5). A URL string is not proof that the page was read.';
comment on column app_private.reports.metadata is
  'Small structured annotations (verdict, round, independence). Never a place for secrets.';

create index reports_thread_created_idx on app_private.reports (thread_id, created_at desc);
create index reports_revision_idx on app_private.reports (revision_of) where revision_of is not null;

-- ---------------------------------------------------------------------------
-- 3. effect_keys — external-effect bookkeeping (§5.5)
--    Like `idempotency_keys`, this is RPC bookkeeping, not a seventh user work
--    table: it holds no user content, only the dedupe key, an action hash and
--    the receipt.
-- ---------------------------------------------------------------------------
create table app_private.effect_keys (
  effect_key text primary key check (effect_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'),
  task_id uuid not null references app_private.tasks (id) on delete cascade,
  action_hash text not null check (action_hash ~ '^[0-9a-f]{32}$'),
  state text not null default 'prepared' check (state in ('prepared', 'committed', 'failed')),
  prepared_by uuid not null references app_private.entities (id) on delete restrict,
  receipt jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  constraint effect_receipt_shape check (
    jsonb_typeof(receipt) = 'object' and pg_column_size(receipt) <= 32768
  )
);

comment on table app_private.effect_keys is
  'One external action per effect_key. A second prepare with the same key is refused or replayed, never executed twice.';

alter table app_private.effect_keys enable row level security;
revoke all on table app_private.effect_keys from public;
revoke all on table app_private.effect_keys from anon;
revoke all on table app_private.effect_keys from authenticated;

create index effect_keys_task_idx on app_private.effect_keys (task_id);

-- ---------------------------------------------------------------------------
-- 4. Helpers — risk → verification level, emergency stop, threads, messages
-- ---------------------------------------------------------------------------

-- The floor is a policy value first (`risk_map.verification`), then the §7.3
-- default. AI-submitted risk is a proposal; the server decides the level.
create or replace function app_private.risk_verification_default(p_risk text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_risk
    when 'HIGH' then 4
    when 'BLOCKED' then 4
    when 'MEDIUM' then 2
    else 1
  end;
$$;

create or replace function app_private.effective_verification_level(
  p_risk text,
  p_proposed integer,
  p_kind text
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with policy as (
    select coalesce(
             (
               select greatest(0, least(4, (p.data ->> upper(coalesce(p_risk, 'LOW')))::integer))
                 from app_private.policies p
                where p.policy_key = 'risk_map.verification'
                  and p.kind = 'risk_map'
                  and p.state = 'active'
                  and (p.expires_at is null or p.expires_at > now())
                  and jsonb_typeof(p.data -> upper(coalesce(p_risk, 'LOW'))) = 'number'
                order by p.version desc
                limit 1
             ),
             app_private.risk_verification_default(coalesce(p_risk, 'LOW'))
           ) as floor
  )
  select case
    when p_kind = 'VERIFY' then
      jsonb_build_object(
        'level', 0,
        'proposed', coalesce(p_proposed, 0),
        'floor', 0,
        'adjusted', coalesce(p_proposed, 0) <> 0,
        'reason', 'VERIFIER_NOT_SELF_VERIFIED'
      )
    else
      jsonb_build_object(
        'level', greatest(coalesce(p_proposed, 0), policy.floor),
        'proposed', coalesce(p_proposed, 0),
        'floor', policy.floor,
        'adjusted', greatest(coalesce(p_proposed, 0), policy.floor) <> coalesce(p_proposed, 0),
        'reason', case
                    when greatest(coalesce(p_proposed, 0), policy.floor) <> coalesce(p_proposed, 0)
                    then 'POLICY_MIN_LEVEL'
                    else null
                  end
      )
  end
  from policy;
$$;

-- An active stop is global, or bound to one binding. Workspace scope needs a
-- membership registry that P1–P3 do not have yet, so it is refused loudly
-- instead of being stored as a stop that could never match (D-040).
create or replace function app_private.emergency_stop_active(
  p_entity app_private.entities,
  p_binding_id uuid default null
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'scope', s.data ->> 'scope',
           'targetId', s.data ->> 'targetId',
           'reason', s.data ->> 'reason',
           'version', s.version,
           'activatedAt', s.created_at
         )
    from app_private.policies s
   where s.policy_key = 'system.emergency_stop'
     and s.state = 'active'
     and (s.expires_at is null or s.expires_at > now())
     and (
       (s.data ->> 'scope') = 'global'
       or ((s.data ->> 'scope') = 'binding' and p_binding_id is not null
           and (s.data ->> 'targetId')::uuid = p_binding_id)
       or ((s.data ->> 'scope') = 'binding'
           and exists (
                select 1
                  from app_private.entities b
                 where b.kind = 'binding'
                   and b.id = (s.data ->> 'targetId')::uuid
                   and b.agent_id = p_entity.id
               ))
     )
   order by s.version desc
   limit 1;
$$;

create or replace function app_private.thread_json(e app_private.entities)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', e.id,
    'title', e.name,
    'status', e.status,
    'workspaceId', e.meta ->> 'workspaceId',
    'createdBy', e.meta ->> 'createdBy',
    'createdAt', e.created_at
  );
$$;

create or replace function app_private.message_json(r app_private.reports)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', r.id,
    'threadId', r.thread_id,
    'taskId', r.task_id,
    'kind', r.kind,
    'status', r.status,
    'summary', r.summary,
    'text', coalesce(r.body ->> 'text', r.summary),
    'body', r.body,
    'revisionOf', r.revision_of,
    'authorEntityId', r.author_entity_id,
    'authorName', (select e.name from app_private.entities e where e.id = r.author_entity_id),
    'authorAgentId', (select e.agent_id from app_private.entities e where e.id = r.author_binding_id),
    'createdAt', r.created_at
  );
$$;

-- A thread is readable by an admin, by anyone who authored a message in it,
-- and by an executor who can already see a task linked to it.
create or replace function app_private.thread_visible(p_entity app_private.entities, p_thread uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select p_entity.role = 'admin'
      or exists (
           select 1
             from app_private.reports r
            where r.thread_id = p_thread
              and r.author_entity_id = p_entity.id
         )
      or exists (
           select 1
             from app_private.tasks t
            where t.thread_id = p_thread
              and (
                t.status = 'open'
                or t.claimed_by = p_entity.id
                or t.assigned_to = p_entity.id
                or t.author_agent_id = p_entity.id
              )
         );
$$;

create or replace function app_private.approval_required_for(p_task app_private.tasks)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_task.verification_level >= 4 or p_task.risk = 'HIGH';
$$;

create or replace function app_private.approval_ttl_minutes()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select app_private.policy_limit('limit.approval_ttl_minutes', 1440);
$$;

-- The payload hash covers the task payload and its latest result report, so a
-- correction to either one invalidates an approval that was requested earlier.
create or replace function app_private.approval_payload_hash(
  p_task app_private.tasks,
  out report_id uuid,
  out hash text
)
language plpgsql
stable
set search_path = public
as $$
declare
  v_body jsonb;
begin
  select r.id, r.body
    into report_id, v_body
    from app_private.reports r
   where r.task_id = p_task.id
   order by r.created_at desc, r.id desc
   limit 1;

  hash := md5(coalesce(p_task.payload::text, '{}') || coalesce(v_body::text, '{}'));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. State graph — waiting_dependency and waiting_approval (§5.1)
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
    when p_from = 'waiting_dependency' and p_to in ('open', 'blocked', 'cancelled') then true
    when p_from = 'waiting_approval'   and p_to in ('done', 'open', 'blocked', 'cancelled') then true
    when p_from = 'open'      and p_to in ('claimed', 'blocked', 'cancelled') then true
    when p_from = 'claimed'   and p_to in ('submitted', 'open', 'blocked', 'cancelled', 'failed') then true
    when p_from = 'submitted' and p_to in ('done', 'open', 'blocked', 'cancelled', 'waiting_approval') then true
    when p_from = 'blocked'   and p_to in ('open', 'cancelled') then true
    else false
  end;
$$;

comment on function app_private.task_transition_allowed(text, text) is
  'The only place the allowed task status graph is defined. `waiting_dependency` is released by the dependency trigger; `waiting_approval` only by v1_decide_approval.';

-- ---------------------------------------------------------------------------
-- 6. Author bookkeeping — a submitted result records who wrote it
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
    new.author_agent_id := coalesce(new.claimed_by, old.author_agent_id, new.author_agent_id);
  end if;

  if new.status in ('done', 'cancelled', 'failed') and new.finished_at is null then
    new.finished_at := now();
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Dependency release — completion opens the next task, failure blocks it
-- ---------------------------------------------------------------------------
create or replace function app_private.tasks_release_dependents()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status in ('submitted', 'done') and old.status is distinct from new.status then
    with released as (
      update app_private.tasks d
         set status = 'open',
             version = d.version + 1
       where d.status = 'waiting_dependency'
         and new.id = any (d.depends_on)
         and not exists (
           select 1
             from unnest(d.depends_on) as dep(id)
             left join app_private.tasks p on p.id = dep.id
            where p.id is null
               or not (
                 p.status = 'done'
                 -- A VERIFY task starts as soon as its target has a result to
                 -- judge; the target itself is completed by that verification.
                 or (d.kind = 'VERIFY'
                     and p.id = d.verification_target_task_id
                     and p.status = 'submitted')
               )
         )
      returning d.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.dependencies_met', 'task', r.id,
           jsonb_build_object('completedDependency', new.id, 'dependencyStatus', new.status)
      from released r;
  end if;

  if new.status in ('failed', 'cancelled') and old.status is distinct from new.status then
    with blocked as (
      update app_private.tasks d
         set status = 'blocked',
             version = d.version + 1
       where d.status = 'waiting_dependency'
         and new.id = any (d.depends_on)
      returning d.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.dependency_blocked', 'task', b.id,
           jsonb_build_object('failedDependency', new.id, 'dependencyStatus', new.status)
      from blocked b;
  end if;

  return null;
end;
$$;

create trigger tasks_release_dependents
  after update of status on app_private.tasks
  for each row execute function app_private.tasks_release_dependents();

-- ---------------------------------------------------------------------------
-- 8. Projections — the planning fields are part of every task read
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
    'objective', t.objective,
    'parentTaskId', t.parent_task_id,
    'rootTaskId', t.root_task_id,
    'threadId', t.thread_id,
    'risk', t.risk,
    'verificationLevel', t.verification_level,
    'verificationRound', t.verification_round,
    'requiredCapabilities', to_jsonb(t.required_capabilities),
    'dependsOn', to_jsonb(t.depends_on),
    'depth', t.depth,
    'authorAgentId', t.author_agent_id,
    'authorBindingId', t.author_binding_id,
    'verificationTargetTaskId', t.verification_target_task_id,
    'effectKey', t.effect_key,
    'approvalRequestedAt', t.approval_requested_at,
    'approvalExpiresAt', t.approval_expires_at,
    'approvalDecision', t.approval_decision,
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
    'objective', t.objective,
    'parentTaskId', t.parent_task_id,
    'rootTaskId', t.root_task_id,
    'threadId', t.thread_id,
    'risk', t.risk,
    'verificationLevel', t.verification_level,
    'verificationRound', t.verification_round,
    'requiredCapabilities', to_jsonb(t.required_capabilities),
    'dependsOn', to_jsonb(t.depends_on),
    'depth', t.depth,
    'authorAgentId', t.author_agent_id,
    'verificationTargetTaskId', t.verification_target_task_id,
    'effectKey', t.effect_key,
    'approvalRequestedAt', t.approval_requested_at,
    'approvalExpiresAt', t.approval_expires_at,
    'approvalDecision', t.approval_decision,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

-- ---------------------------------------------------------------------------
-- 9. v1_submit_user_input — free text in, thread message + PLAN task out (§7.1)
-- ---------------------------------------------------------------------------
create or replace function app_private.first_line(p_text text, p_max integer)
returns text
language sql
immutable
set search_path = public
as $$
  select left(
    coalesce(
      nullif(btrim(split_part(replace(coalesce(p_text, ''), E'\r', ''), E'\n', 1)), ''),
      '대화'
    ),
    p_max
  );
$$;

create or replace function app_private.submit_user_input_impl(
  p_entity app_private.entities,
  p_text text,
  p_thread_id uuid,
  p_title text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread app_private.entities;
  v_workspace jsonb;
  v_message_id uuid;
  v_task_id uuid;
  v_title text;
  v_text text := btrim(coalesce(p_text, ''));
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '자유 텍스트 접수는 관리자만 할 수 있습니다.'
    );
  end if;

  if character_length(v_text) = 0 or character_length(v_text) > 4000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '요청 내용은 1자 이상 4000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_text')
    );
  end if;

  if p_thread_id is not null then
    select e.* into v_thread
      from app_private.entities e
     where e.id = p_thread_id
       and e.kind = 'thread';

    if v_thread.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 대화(thread)를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_thread_id')
      );
    end if;
  else
    insert into app_private.entities (role, kind, name, meta)
    values (
      'viewer',
      'thread',
      app_private.first_line(coalesce(p_title, v_text), 80),
      jsonb_build_object('createdBy', p_entity.id)
    )
    returning * into v_thread;
  end if;

  -- Workspace matching is a suggestion only; the task is created in the global
  -- scope until an admin confirms it (§7.1).
  select jsonb_build_object('id', e.id, 'name', e.name)
    into v_workspace
    from app_private.entities e
   where e.kind = 'workspace'
     and e.status = 'active'
     and position(lower(e.name) in lower(v_text)) > 0
   order by character_length(e.name) desc
   limit 1;

  insert into app_private.reports (thread_id, author_entity_id, kind, status, summary, body)
  values (
    v_thread.id,
    p_entity.id,
    'message',
    'submitted',
    left(v_text, 4000),
    jsonb_build_object('text', v_text, 'source', 'user', 'classification', 'PLAN')
  )
  returning id into v_message_id;

  v_title := '요청: ' || app_private.first_line(v_text, 120);

  if character_length(v_title) > 200 then
    v_title := left(v_title, 200);
  end if;

  insert into app_private.tasks (
    title, kind, status, priority, objective, risk, verification_level,
    depth, thread_id, payload
  )
  values (
    v_title,
    'PLAN',
    'open',
    60,
    left(v_text, 2000),
    'LOW',
    (app_private.effective_verification_level('LOW', 1, 'PLAN') ->> 'level')::smallint,
    0,
    v_thread.id,
    jsonb_build_object(
      'source', 'user_input',
      'messageReportId', v_message_id,
      'threadId', v_thread.id,
      'requestedBy', p_entity.id,
      'workspaceCandidate', v_workspace
    )
  )
  returning id into v_task_id;

  update app_private.tasks
     set root_task_id = id
   where id = v_task_id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'user.input_received',
    'task',
    v_task_id,
    jsonb_build_object(
      'threadId', v_thread.id,
      'messageReportId', v_message_id,
      'classification', 'PLAN',
      'workspaceCandidate', v_workspace
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '요청을 기록하고 기획(PLAN) 업무를 만들었습니다.',
    jsonb_build_object(
      'thread', app_private.thread_json(v_thread),
      'message', app_private.message_json(
        (select r from app_private.reports r where r.id = v_message_id)
      ),
      'task', app_private.task_brief_json(
        (select t from app_private.tasks t where t.id = v_task_id)
      ),
      'classification', 'PLAN',
      'workspaceCandidate', v_workspace
    )
  );
end;
$$;

create or replace function public.v1_submit_user_input(
  p_text text,
  p_thread_id uuid default null,
  p_title text default null,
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
      'v1_submit_user_input',
      jsonb_build_object(
        'text', left(btrim(coalesce(p_text, '')), 4000),
        'threadId', p_thread_id,
        'title', p_title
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

  v_response := app_private.submit_user_input_impl(v_entity, p_text, p_thread_id, p_title);

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. v1_send_message / v1_list_thread_messages — async collaboration (§7.2)
-- ---------------------------------------------------------------------------
create or replace function app_private.send_message_impl(
  p_entity app_private.entities,
  p_thread_id uuid,
  p_text text,
  p_parent_task_id uuid,
  p_kind text,
  p_revision_of uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread app_private.entities;
  v_task app_private.tasks;
  v_original app_private.reports;
  v_text text := btrim(coalesce(p_text, ''));
  v_kind text := coalesce(p_kind, 'message');
  v_report_id uuid;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 메시지를 보낼 수 없습니다.');
  end if;

  if v_kind not in ('message', 'rebuttal', 'correction') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '메시지 종류는 message·rebuttal·correction 중 하나입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if character_length(v_text) = 0 or character_length(v_text) > 4000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '메시지는 1자 이상 4000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_text')
    );
  end if;

  if p_parent_task_id is not null then
    select t.* into v_task from app_private.tasks t where t.id = p_parent_task_id;

    if v_task.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '연결할 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_parent_task_id')
      );
    end if;

    if p_entity.role <> 'admin'
       and v_task.claimed_by is distinct from p_entity.id
       and v_task.assigned_to is distinct from p_entity.id
       and v_task.status <> 'open'
       and v_task.author_agent_id is distinct from p_entity.id then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '이 업무의 대화에 참여할 수 없습니다.',
        jsonb_build_object('reason', 'TASK_NOT_VISIBLE')
      );
    end if;
  end if;

  if p_thread_id is not null then
    select e.* into v_thread from app_private.entities e
     where e.id = p_thread_id and e.kind = 'thread';

    if v_thread.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 대화(thread)를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_thread_id')
      );
    end if;

    if not app_private.thread_visible(p_entity, v_thread.id) then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '이 대화를 읽을 권한이 없습니다.',
        jsonb_build_object('reason', 'THREAD_NOT_VISIBLE')
      );
    end if;
  else
    if p_parent_task_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '새 대화를 열려면 연결할 업무가 필요합니다.',
        jsonb_build_object('field', 'p_parent_task_id')
      );
    end if;

    if v_task.thread_id is not null then
      select e.* into v_thread from app_private.entities e
       where e.id = v_task.thread_id and e.kind = 'thread';
    end if;

    if v_thread.id is null then
      insert into app_private.entities (role, kind, name, meta)
      values (
        'viewer',
        'thread',
        left('업무 대화: ' || v_task.title, 120),
        jsonb_build_object('createdBy', p_entity.id, 'parentTaskId', v_task.id)
      )
      returning * into v_thread;
    end if;
  end if;

  if p_revision_of is not null then
    select r.* into v_original from app_private.reports r where r.id = p_revision_of;

    if v_original.id is null
       or (v_original.thread_id is not null and v_original.thread_id <> v_thread.id)
       or (v_original.thread_id is null
           and (v_task.id is null or v_original.task_id is distinct from v_task.id)) then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '정정·반론 대상은 같은 대화(또는 같은 업무)의 보고서여야 합니다.',
        jsonb_build_object('field', 'p_revision_of')
      );
    end if;
  elsif v_kind in ('rebuttal', 'correction') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '반론·정정은 원본 보고서(revision_of)를 가리켜야 합니다. 원본은 수정하지 않습니다.',
      jsonb_build_object('field', 'p_revision_of', 'reason', 'REVISION_TARGET_REQUIRED')
    );
  end if;

  insert into app_private.reports (
    task_id, thread_id, author_entity_id, author_binding_id, kind, status,
    summary, body, revision_of
  )
  values (
    coalesce(p_parent_task_id, v_task.id),
    v_thread.id,
    p_entity.id,
    null,
    v_kind,
    'submitted',
    left(v_text, 4000),
    jsonb_build_object('text', v_text, 'source', case when p_entity.role = 'admin' then 'admin' else 'agent' end),
    p_revision_of
  )
  returning id into v_report_id;

  if v_task.id is not null and v_task.thread_id is null then
    update app_private.tasks
       set thread_id = v_thread.id,
           version = version + 1
     where id = v_task.id;
  end if;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'thread.message_sent',
    'thread',
    v_thread.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'kind', v_kind,
      'taskId', v_task.id,
      'revisionOf', p_revision_of
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '메시지를 남겼습니다.',
    jsonb_build_object(
      'message', app_private.message_json(
        (select r from app_private.reports r where r.id = v_report_id)
      ),
      'thread', app_private.thread_json(v_thread),
      'threadId', v_thread.id
    )
  );
end;
$$;

create or replace function public.v1_send_message(
  p_thread_id uuid,
  p_text text,
  p_parent_task_id uuid default null,
  p_kind text default 'message',
  p_revision_of uuid default null,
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
      'v1_send_message',
      jsonb_build_object(
        'threadId', p_thread_id,
        'taskId', p_parent_task_id,
        'kind', coalesce(p_kind, 'message'),
        'revisionOf', p_revision_of,
        'text', left(btrim(coalesce(p_text, '')), 4000)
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

  v_response := app_private.send_message_impl(
    v_entity,
    p_thread_id,
    p_text,
    p_parent_task_id,
    p_kind,
    p_revision_of
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_list_thread_messages(
  p_thread_id uuid,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
      select app_private.message_json(r) as message, r.created_at
        from app_private.reports r
       where r.thread_id = v_thread.id
         and r.kind in ('message', 'rebuttal', 'correction', 'verification')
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
$$;

-- ---------------------------------------------------------------------------
-- 11. v1_submit_plan — atomic DAG registration (§4.3, §7.1, T09·T10)
-- ---------------------------------------------------------------------------
create or replace function app_private.plan_graph_error(p_reason text, p_detail jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select app_private.json_response(
    false,
    'VALIDATION_ERROR',
    case p_reason
      when 'CYCLE' then '계획에 순환 의존성이 있습니다. 선행 관계를 다시 정하세요.'
      when 'DEPTH_EXCEEDED' then '계획 깊이가 허용 한도를 넘습니다. 단계를 줄이거나 나눠서 제출하세요.'
      when 'CHILD_LIMIT' then '한 계획의 하위 업무 수가 허용 한도를 넘습니다.'
      when 'ROOT_BUDGET' then '이 최상위 요청의 전체 업무 수가 허용 한도를 넘습니다.'
      when 'UNKNOWN_DEPENDENCY' then '존재하지 않는 하위 업무를 선행으로 가리켰습니다.'
      when 'BAD_NODE' then '하위 업무 정의가 올바르지 않습니다.'
      when 'VERIFY_TARGET' then '검증 업무는 검증 대상(verify_target)을 선행으로 가져야 합니다.'
      else '계획을 등록할 수 없습니다.'
    end,
    p_detail || jsonb_build_object('reason', p_reason)
  );
$$;

create or replace function app_private.submit_plan_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_task_graph jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan app_private.tasks;
  v_root uuid;
  v_root_count integer;
  v_nodes jsonb;
  v_node jsonb;
  v_row record;
  v_keys text[];
  v_key text;
  v_dep text;
  v_deps uuid[];
  v_levels jsonb := '{}'::jsonb;
  v_ids jsonb := '{}'::jsonb;
  v_changed boolean;
  v_pass integer;
  v_count integer;
  v_level integer;
  v_max_level integer := 0;
  v_max_depth integer := app_private.policy_limit('limit.plan_max_depth', 3);
  v_max_children integer := app_private.policy_limit('limit.plan_child_tasks', 12);
  v_max_root integer := app_private.policy_limit('limit.root_workflow_tasks', 40);
  v_round_limit integer := app_private.policy_limit('limit.verification_rounds', 3);
  v_eff jsonb;
  v_status text;
  v_priority smallint;
  v_child uuid;
  v_child_ids uuid[] := '{}'::uuid[];
  v_adjustments jsonb := '[]'::jsonb;
  v_verify_targets uuid[] := '{}'::uuid[];
  v_verify_target uuid;
  v_target jsonb;
  v_report_id uuid;
  v_created jsonb;
  v_summary text;
  v_node_kind text;
  v_node_risk text;
  v_proposed smallint;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 계획을 등록할 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '계획 업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  -- Lock the PLAN row: one registration per plan task, and root budget is
  -- counted under the same lock (§4.3 "잠금 후 원자적으로 차감").
  select t.* into v_plan from app_private.tasks t where t.id = p_task_id for update;

  if v_plan.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 계획 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_plan.kind <> 'PLAN' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'PLAN 업무만 계획을 등록할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_A_PLAN_TASK')
    );
  end if;

  if p_entity.role <> 'admin' and v_plan.claimed_by is distinct from p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 계획 업무만 등록할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
  end if;

  if v_plan.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 계획 업무만 등록할 수 있습니다. 먼저 가져오세요.',
      jsonb_build_object('reason', 'PLAN_NOT_CLAIMED', 'status', v_plan.status)
    );
  end if;

  if p_entity.role <> 'admin'
     and v_plan.locked_until is not null
     and v_plan.locked_until <= now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
      jsonb_build_object('reason', 'LEASE_EXPIRED')
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_plan.version then
    return app_private.json_response(
      false,
      'CONFLICT',
      '업무가 그 사이 바뀌었습니다. 최신 상태를 다시 읽고 시도하세요.',
      jsonb_build_object('reason', 'VERSION_MISMATCH', 'currentVersion', v_plan.version)
    );
  end if;

  if exists (select 1 from app_private.tasks t where t.parent_task_id = v_plan.id) then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 하위 업무가 등록된 계획입니다.',
      jsonb_build_object('reason', 'PLAN_ALREADY_REGISTERED')
    );
  end if;

  if p_task_graph is null
     or coalesce(jsonb_typeof(p_task_graph), 'null') <> 'object'
     or pg_column_size(p_task_graph) > 65536 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '계획 본문은 64KiB 이하의 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_task_graph')
    );
  end if;

  v_nodes := p_task_graph -> 'nodes';

  if coalesce(jsonb_typeof(v_nodes), 'null') <> 'array' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'task_graph.nodes 배열이 필요합니다.',
      jsonb_build_object('field', 'p_task_graph', 'reason', 'NODES_REQUIRED')
    );
  end if;

  v_count := jsonb_array_length(v_nodes);

  if v_count < 1 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '하위 업무가 최소 1개 필요합니다.',
      jsonb_build_object('reason', 'NO_NODES')
    );
  end if;

  if v_count > v_max_children then
    return app_private.plan_graph_error(
      'CHILD_LIMIT',
      jsonb_build_object('count', v_count, 'limit', v_max_children)
    );
  end if;

  -- Node shape, keys and dependency names.
  v_keys := '{}'::text[];

  for v_node in select value from jsonb_array_elements(v_nodes) loop
    if coalesce(jsonb_typeof(v_node), 'null') <> 'object' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('index', v_keys));
    end if;

    v_key := v_node ->> 'key';

    if v_key is null or v_key !~ '^[a-z0-9][a-z0-9_-]{0,31}$' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('field', 'key', 'value', v_key));
    end if;

    if v_key = any (v_keys) then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('field', 'key', 'reason', 'DUPLICATE_KEY', 'value', v_key));
    end if;

    v_keys := v_keys || v_key;
  end loop;

  for v_node in select value from jsonb_array_elements(v_nodes) loop
    v_key := v_node ->> 'key';

    if character_length(coalesce(v_node ->> 'title', '')) = 0
       or character_length(v_node ->> 'title') > 200 then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'title'));
    end if;

    v_node_kind := coalesce(v_node ->> 'kind', 'EXECUTE');

    if v_node_kind not in ('EXECUTE', 'VERIFY', 'SYNTHESIZE') then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'kind', 'value', v_node_kind)
      );
    end if;

    v_node_risk := coalesce(v_node ->> 'risk', 'LOW');

    if coalesce(jsonb_typeof(v_node -> 'verification_level'), 'null') not in ('null', 'number') then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'verification_level')
      );
    end if;

    if v_node_risk not in ('LOW', 'MEDIUM', 'HIGH', 'BLOCKED') then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'risk', 'value', v_node_risk)
      );
    end if;

    if character_length(coalesce(v_node ->> 'objective', '')) > 2000 then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'objective'));
    end if;

    if coalesce(jsonb_typeof(v_node -> 'depends_on'), 'null') not in ('null', 'array') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on'));
    end if;

    if jsonb_typeof(v_node -> 'depends_on') = 'array' then
      if jsonb_array_length(v_node -> 'depends_on') > 20 then
        return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on', 'reason', 'TOO_MANY'));
      end if;

      for v_dep in select jsonb_array_elements_text(v_node -> 'depends_on') loop
        if v_dep = v_key then
          return app_private.plan_graph_error('CYCLE', jsonb_build_object('key', v_key, 'selfDependency', true));
        end if;

        if not (v_dep = any (v_keys)) then
          return app_private.plan_graph_error(
            'UNKNOWN_DEPENDENCY',
            jsonb_build_object('key', v_key, 'dependency', v_dep)
          );
        end if;
      end loop;
    end if;

    if coalesce(jsonb_typeof(v_node -> 'required_capabilities'), 'null') not in ('null', 'array') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'required_capabilities'));
    end if;

    if jsonb_typeof(v_node -> 'required_capabilities') = 'array'
       and jsonb_array_length(v_node -> 'required_capabilities') > 12 then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'required_capabilities', 'reason', 'TOO_MANY')
      );
    end if;

    if v_node_kind = 'VERIFY' then
      if coalesce(v_node ->> 'verify_target', '') = '' then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'MISSING'));
      end if;

      if not (coalesce(v_node -> 'depends_on', '[]'::jsonb) ? (v_node ->> 'verify_target')) then
        return app_private.plan_graph_error(
          'VERIFY_TARGET',
          jsonb_build_object('key', v_key, 'target', v_node ->> 'verify_target', 'reason', 'NOT_A_DEPENDENCY')
        );
      end if;

      if not ((v_node ->> 'verify_target') = any (v_keys)) then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'UNKNOWN_TARGET'));
      end if;
    elsif coalesce(v_node ->> 'verify_target', '') <> '' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'verify_target'));
    end if;
  end loop;

  -- DAG levels; a level that keeps growing means a cycle.
  for v_pass in 1 .. (v_count + 1) loop
    v_changed := false;

    for v_node in select value from jsonb_array_elements(v_nodes) loop
      v_key := v_node ->> 'key';
      v_level := 1;

      for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
        v_level := greatest(v_level, coalesce((v_levels ->> v_dep)::integer, 0) + 1);
      end loop;

      if coalesce((v_levels ->> v_key)::integer, 0) <> v_level then
        v_levels := jsonb_set(v_levels, array[v_key], to_jsonb(v_level), true);
        v_changed := true;
      end if;
    end loop;

    if not v_changed then
      exit;
    end if;
  end loop;

  if v_changed then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  select coalesce(max(x.v::integer), 0)
    into v_max_level
    from jsonb_each_text(v_levels) as x(k, v);

  if v_max_level > v_count then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  if v_plan.depth + v_max_level > v_max_depth then
    return app_private.plan_graph_error(
      'DEPTH_EXCEEDED',
      jsonb_build_object('planDepth', v_plan.depth, 'graphDepth', v_max_level, 'limit', v_max_depth)
    );
  end if;

  v_root := coalesce(v_plan.root_task_id, v_plan.id);

  if v_root <> v_plan.id then
    perform 1 from app_private.tasks t where t.id = v_root for update;
  end if;

  select count(*)::integer
    into v_root_count
    from app_private.tasks t
   where t.id = v_root or t.root_task_id = v_root;

  if v_root_count + v_count > v_max_root then
    return app_private.plan_graph_error(
      'ROOT_BUDGET',
      jsonb_build_object('existing', v_root_count, 'new', v_count, 'limit', v_max_root)
    );
  end if;

  v_priority := v_plan.priority;

  -- Insert in level order so a dependency id always exists first.
  for v_row in
    select n.value as node, coalesce((v_levels ->> (n.value ->> 'key'))::integer, 1) as lvl
      from jsonb_array_elements(v_nodes) as n(value)
     order by lvl asc, (n.value ->> 'key') asc
  loop
    v_node := v_row.node;
    v_key := v_node ->> 'key';
    v_node_kind := coalesce(v_node ->> 'kind', 'EXECUTE');
    v_node_risk := coalesce(v_node ->> 'risk', 'LOW');
    v_proposed := least(greatest(coalesce((v_node ->> 'verification_level')::smallint, 0), 0), 4);

    v_eff := app_private.effective_verification_level(v_node_risk, v_proposed, v_node_kind);

    if (v_eff ->> 'adjusted')::boolean then
      v_adjustments := v_adjustments || jsonb_build_array(
        jsonb_build_object(
          'key', v_key,
          'field', 'verification_level',
          'proposed', v_proposed,
          'effective', (v_eff ->> 'level')::integer,
          'reason', v_eff ->> 'reason'
        )
      );
    end if;

    v_deps := '{}'::uuid[];

    for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
      v_deps := v_deps || (v_ids ->> v_dep)::uuid;
    end loop;

    v_verify_target := null;

    if v_node_kind = 'VERIFY' then
      v_verify_target := (v_ids ->> (v_node ->> 'verify_target'))::uuid;
      v_verify_targets := v_verify_targets || v_verify_target;
    end if;

    v_status := case when cardinality(v_deps) = 0 then 'open' else 'waiting_dependency' end;

    insert into app_private.tasks (
      title, kind, status, priority, objective, risk, verification_level,
      required_capabilities, depends_on, depth, parent_task_id, root_task_id,
      thread_id, payload, verification_target_task_id
    )
    values (
      btrim(v_node ->> 'title'),
      v_node_kind,
      v_status,
      v_priority,
      nullif(left(coalesce(v_node ->> 'objective', ''), 2000), ''),
      v_node_risk,
      (v_eff ->> 'level')::smallint,
      coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(coalesce(v_node -> 'required_capabilities', '[]'::jsonb)) as value),
        '{}'::text[]
      ),
      v_deps,
      (v_plan.depth + v_row.lvl)::smallint,
      v_plan.id,
      v_root,
      v_plan.thread_id,
      jsonb_build_object(
        'source', 'plan',
        'planTaskId', v_plan.id,
        'planKey', v_key
      ),
      v_verify_target
    )
    returning id into v_child;

    v_ids := jsonb_set(v_ids, array[v_key], to_jsonb(v_child), true);
    v_child_ids := v_child_ids || v_child;
  end loop;

  -- An explicit VERIFY node means the target gets independent verification at
  -- least (level 2). A higher level the planner already requested is kept.
  if cardinality(v_verify_targets) > 0 then
    with bumped as (
      update app_private.tasks t
         set verification_level = 2,
             version = t.version + 1
       where t.id = any (v_verify_targets)
         and t.verification_level < 2
      returning t.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.verification_raised', 'task', b.id,
           jsonb_build_object('to', 2, 'reason', 'EXPLICIT_VERIFIER')
      from bumped b;

  end if;

  v_summary := left(
    '계획 등록: ' || v_count || '개 하위 업무'
      || coalesce(' · ' || nullif(p_task_graph ->> 'goal', ''), '')
      || coalesce(' · ' || nullif(p_task_graph ->> 'intent', ''), ''),
    4000
  );

  insert into app_private.reports (
    task_id, thread_id, author_entity_id, kind, status, summary, body, metadata
  )
  values (
    v_plan.id,
    v_plan.thread_id,
    p_entity.id,
    'result',
    'submitted',
    v_summary,
    p_task_graph,
    jsonb_build_object(
      'schema', 'aurora.plan-graph.v1',
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'policyAdjustments', v_adjustments
    )
  )
  returning id into v_report_id;

  update app_private.tasks
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = version + 1
   where id = v_plan.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.plan_registered',
    'task',
    v_plan.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'childTaskIds', to_jsonb(v_child_ids),
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'rootTaskId', v_root,
      'rootTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments
    )
  );

  select coalesce(jsonb_agg(app_private.task_brief_json(t) order by t.depth asc, t.created_at asc), '[]'::jsonb)
    into v_created
    from app_private.tasks t
   where t.id = any (v_child_ids);

  return app_private.json_response(
    true,
    'OK',
    '계획을 등록했습니다.',
    jsonb_build_object(
      'planTaskId', v_plan.id,
      'reportId', v_report_id,
      'nodes', v_created,
      'createdCount', v_count,
      'rootTaskId', v_root,
      'rootWorkflowTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments,
      'budget', jsonb_build_object(
        'maxChildTasks', v_max_children,
        'maxDepth', v_max_depth,
        'maxRootWorkflowTasks', v_max_root,
        'verificationRounds', v_round_limit
      )
    )
  );
end;
$$;

create or replace function public.v1_submit_plan(
  p_task_id uuid,
  p_task_graph jsonb,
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
      'v1_submit_plan',
      jsonb_build_object(
        'taskId', p_task_id,
        'graphHash', md5(coalesce(p_task_graph::text, 'null'))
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

  v_response := app_private.submit_plan_impl(v_entity, p_task_id, p_task_graph, p_expected_version);

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. v1_submit_verification — verdict, independence, rounds, approval gate
-- ---------------------------------------------------------------------------
create or replace function app_private.submit_verification_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_verdict text,
  p_summary text,
  p_claims jsonb,
  p_evidence jsonb,
  p_target_task_id uuid,
  p_binding_id uuid,
  p_lease_token uuid,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
      'verifyTaskStatus', 'submitted'
    )
  );
end;
$$;

create or replace function public.v1_submit_verification(
  p_task_id uuid,
  p_verdict text,
  p_summary text,
  p_claims jsonb default '[]'::jsonb,
  p_evidence jsonb default '[]'::jsonb,
  p_target_task_id uuid default null,
  p_binding_id uuid default null,
  p_lease_token uuid default null,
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
      'v1_submit_verification',
      jsonb_build_object(
        'taskId', p_task_id,
        'verdict', coalesce(p_verdict, ''),
        'summary', left(btrim(coalesce(p_summary, '')), 4000),
        'targetTaskId', p_target_task_id,
        'bindingId', p_binding_id,
        'claimsHash', md5(coalesce(p_claims::text, 'null')),
        'evidenceHash', md5(coalesce(p_evidence::text, 'null'))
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

  v_response := app_private.submit_verification_impl(
    v_entity,
    p_task_id,
    p_verdict,
    p_summary,
    p_claims,
    p_evidence,
    p_target_task_id,
    p_binding_id,
    p_lease_token,
    p_expected_version
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. v1_decide_approval — bound to one payload hash and expiry (T06)
-- ---------------------------------------------------------------------------
create or replace function public.v1_decide_approval(
  p_task_id uuid,
  p_decision text,
  p_note text default null,
  p_payload_hash text default null,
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

  if v_decision not in ('approve', 'reject') then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결정은 approve 또는 reject입니다.',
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
    elsif v_task.approval_expires_at is not null and v_task.approval_expires_at <= now() then
      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
      values (v_entity.id, 'approval.denied', 'task', v_task.id, 'warning',
              jsonb_build_object('reason', 'APPROVAL_EXPIRED', 'expiresAt', v_task.approval_expires_at));

      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '승인 요청이 만료되었습니다. 검증을 다시 받아 새 승인을 요청하세요.',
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
$$;

-- ---------------------------------------------------------------------------
-- 14. v1_review_task — an admin cannot skip verification or approval
--     The P2 implementation is kept; only the gate in front of it is added.
-- ---------------------------------------------------------------------------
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
  v_task app_private.tasks;
  v_verified boolean;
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

  v_response := null;

  if p_decision = 'done' and p_task_id is not null then
    select t.* into v_task from app_private.tasks t where t.id = p_task_id;

    if v_task.id is not null then
      if app_private.approval_required_for(v_task) then
        v_response := app_private.json_response(
          false,
          'APPROVAL_REQUIRED',
          '검증 레벨 4 또는 HIGH 위험 업무는 독립 검증 뒤 관리자 승인(v1_decide_approval)이 필요합니다.',
          jsonb_build_object(
            'reason', 'APPROVAL_REQUIRED',
            'verificationLevel', v_task.verification_level,
            'risk', v_task.risk,
            'status', v_task.status
          )
        );
      elsif v_task.verification_level >= 2 then
        select exists (
                 select 1
                   from app_private.reports r
                  where r.kind = 'verification'
                    and r.body ->> 'targetTaskId' = v_task.id::text
                    and (r.body ->> 'verdict') in ('pass', 'pass_with_caveat')
                    and (r.body ->> 'independent')::boolean is true
               )
          into v_verified;

        if not v_verified then
          v_response := app_private.json_response(
            false,
            'CONFLICT',
            '독립 검증(pass) 없이 완료할 수 없습니다.',
            jsonb_build_object(
              'reason', 'INDEPENDENT_VERIFICATION_REQUIRED',
              'verificationLevel', v_task.verification_level
            )
          );
        end if;
      end if;
    end if;
  end if;

  if v_response is null then
    v_response := app_private.review_task_impl(v_entity, p_task_id, p_decision, p_note);
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 15. Emergency stop (T24)
-- ---------------------------------------------------------------------------
create or replace function public.v1_emergency_stop(
  p_scope text default 'global',
  p_target_id uuid default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_scope text := coalesce(p_scope, 'global');
  v_target app_private.entities;
  v_version integer;
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '긴급 정지는 관리자만 켤 수 있습니다.');
  end if;

  if v_scope not in ('global', 'binding') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '정지 범위는 global 또는 binding입니다. workspace 범위는 멤버십 레지스트리가 생기기 전까지 지원하지 않습니다.',
      jsonb_build_object('field', 'p_scope')
    );
  end if;

  if v_scope = 'binding' then
    if p_target_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'binding 범위에는 대상 바인딩 ID가 필요합니다.',
        jsonb_build_object('field', 'p_target_id')
      );
    end if;

    select e.* into v_target from app_private.entities e
     where e.id = p_target_id and e.kind = 'binding';

    if v_target.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 바인딩을 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_target_id')
      );
    end if;
  end if;

  select coalesce(max(version), 0) + 1 into v_version
    from app_private.policies p
   where p.policy_key = 'system.emergency_stop';

  insert into app_private.policies (policy_key, kind, state, version, data, approved_by)
  values (
    'system.emergency_stop',
    'rule',
    'active',
    v_version,
    jsonb_build_object(
      'scope', v_scope,
      'targetId', p_target_id,
      'reason', v_reason,
      'activatedBy', v_entity.id
    ),
    v_entity.id
  );

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'system.emergency_stop_activated',
    'policy',
    null,
    'critical',
    jsonb_build_object('scope', v_scope, 'targetId', p_target_id, 'reason', v_reason, 'version', v_version)
  );

  return app_private.json_response(
    true,
    'OK',
    '긴급 정지를 켰습니다. 신규 선점·승인·외부 효과 준비가 차단됩니다.',
    jsonb_build_object(
      'stop', jsonb_build_object(
        'scope', v_scope,
        'targetId', p_target_id,
        'reason', v_reason,
        'version', v_version,
        'active', true
      )
    )
  );
end;
$$;

create or replace function public.v1_clear_emergency_stop(p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_stop app_private.policies;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '긴급 정지 해제는 관리자만 할 수 있습니다.');
  end if;

  select p.* into v_stop
    from app_private.policies p
   where p.policy_key = 'system.emergency_stop'
     and p.state = 'active'
   order by p.version desc
   limit 1;

  if v_stop.id is null then
    return app_private.json_response(
      false,
      'CONFLICT',
      '활성 긴급 정지가 없습니다.',
      jsonb_build_object('reason', 'NO_ACTIVE_STOP')
    );
  end if;

  update app_private.policies
     set state = 'revoked'
   where id = v_stop.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'system.emergency_stop_cleared',
    'policy',
    v_stop.id,
    'warning',
    jsonb_build_object('version', v_stop.version, 'reason', left(btrim(coalesce(p_reason, '')), 500))
  );

  return app_private.json_response(
    true,
    'OK',
    '긴급 정지를 해제했습니다.',
    jsonb_build_object('clearedVersion', v_stop.version)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 16. v1_prepare_effect / v1_commit_effect_receipt — one external action per key
-- ---------------------------------------------------------------------------
create or replace function public.v1_prepare_effect(
  p_task_id uuid,
  p_effect_key text,
  p_action jsonb,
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
  v_task app_private.tasks;
  v_stop jsonb;
  v_key text := btrim(coalesce(p_effect_key, ''));
  v_hash text;
  v_existing app_private.effect_keys;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_prepare_effect',
      jsonb_build_object(
        'taskId', p_task_id,
        'effectKey', v_key,
        'actionHash', md5(coalesce(p_action::text, 'null'))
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

  if v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$' then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'effect_key는 영문·숫자로 시작하는 1~200자( . _ : - 허용)여야 합니다.',
      jsonb_build_object('field', 'p_effect_key')
    );
  elsif p_action is null or coalesce(jsonb_typeof(p_action), 'null') <> 'object'
        or pg_column_size(p_action) > 32768 then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '외부 효과 내용은 32KiB 이하의 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_action')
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
    elsif v_entity.role <> 'admin' and v_task.claimed_by is distinct from v_entity.id then
      v_response := app_private.json_response(
        false,
        'FORBIDDEN',
        '본인이 가져간 업무만 외부 효과를 준비할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
      );
    elsif v_task.status <> 'claimed' then
      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '가져온(claimed) 상태의 업무만 외부 효과를 준비할 수 있습니다.',
        jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'status', v_task.status)
      );
    else
      v_stop := app_private.emergency_stop_active(v_entity, null);

      if v_stop is not null then
        v_response := app_private.json_response(
          false,
          'BLOCKED',
          '긴급 정지가 켜져 있어 외부 효과를 준비할 수 없습니다.',
          jsonb_build_object('reason', 'EMERGENCY_STOP_ACTIVE', 'stop', v_stop)
        );
      else
        v_hash := md5(p_action::text);

        insert into app_private.effect_keys (effect_key, task_id, action_hash, prepared_by)
        values (v_key, v_task.id, v_hash, v_entity.id)
        on conflict (effect_key) do nothing;

        if not found then
          select k.* into v_existing from app_private.effect_keys k where k.effect_key = v_key;

          if v_existing.task_id = v_task.id and v_existing.action_hash = v_hash then
            v_response := app_private.json_response(
              true,
              'OK',
              '이미 준비된 외부 효과입니다. 같은 키로 다시 실행하지 않습니다.',
              jsonb_build_object(
                'effectKey', v_key,
                'taskId', v_task.id,
                'state', v_existing.state,
                'actionHash', v_hash,
                'replayed', true
              )
            );
          else
            insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
            values (v_entity.id, 'effect.denied', 'task', v_task.id, 'warning',
                    jsonb_build_object(
                      'reason', case when v_existing.action_hash <> v_hash
                                     then 'EFFECT_KEY_CONFLICT' else 'EFFECT_KEY_TAKEN' end,
                      'effectKey', v_key,
                      'existingTaskId', v_existing.task_id
                    ));

            v_response := app_private.json_response(
              false,
              'CONFLICT',
              case when v_existing.action_hash <> v_hash
                   then '같은 effect_key로 다른 내용을 실행할 수 없습니다.'
                   else '이미 다른 업무가 그 effect_key를 사용했습니다.' end,
              jsonb_build_object(
                'reason', case when v_existing.action_hash <> v_hash
                               then 'EFFECT_KEY_CONFLICT' else 'EFFECT_KEY_TAKEN' end,
                'effectKey', v_key,
                'existingTaskId', v_existing.task_id
              )
            );
          end if;
        else
          update app_private.tasks t
             set effect_key = v_key,
                 version = t.version + 1
           where t.id = v_task.id;

          insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
          values (v_entity.id, 'task.effect_prepared', 'task', v_task.id,
                  jsonb_build_object('effectKey', v_key, 'actionHash', v_hash));

          v_response := app_private.json_response(
            true,
            'OK',
            '외부 효과를 준비했습니다. 승인·실행 뒤 영수증을 남기세요.',
            jsonb_build_object(
              'effectKey', v_key,
              'taskId', v_task.id,
              'state', 'prepared',
              'actionHash', v_hash,
              'preparedAt', now()
            )
          );
        end if;
      end if;
    end if;
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_commit_effect_receipt(
  p_task_id uuid,
  p_effect_key text,
  p_receipt jsonb,
  p_request_id uuid default null,
  p_lease_token uuid default null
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
  v_task app_private.tasks;
  v_effect app_private.effect_keys;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_commit_effect_receipt',
      jsonb_build_object(
        'taskId', p_task_id,
        'effectKey', btrim(coalesce(p_effect_key, '')),
        'receiptHash', md5(coalesce(p_receipt::text, 'null'))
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

  if p_receipt is null or coalesce(jsonb_typeof(p_receipt), 'null') <> 'object'
     or pg_column_size(p_receipt) > 32768 then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '영수증은 32KiB 이하의 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_receipt')
    );
  else
    select t.* into v_task from app_private.tasks t where t.id = p_task_id for update;

    select k.* into v_effect from app_private.effect_keys k
     where k.effect_key = btrim(coalesce(p_effect_key, ''))
       for update;

    if v_task.id is null or v_effect.effect_key is null or v_effect.task_id <> v_task.id then
      v_response := app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 업무에 준비된 effect_key가 아닙니다.',
        jsonb_build_object('reason', 'EFFECT_NOT_PREPARED')
      );
    elsif v_entity.role <> 'admin' and v_task.claimed_by is distinct from v_entity.id then
      v_response := app_private.json_response(
        false,
        'FORBIDDEN',
        '본인이 가져간 업무만 영수증을 남길 수 있습니다.',
        jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
      );
    elsif p_lease_token is not null and v_task.lease_token is distinct from p_lease_token then
      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '임대 토큰이 맞지 않습니다.',
        jsonb_build_object('reason', 'LEASE_TOKEN_MISMATCH')
      );
    else
      update app_private.effect_keys
         set state = 'committed',
             receipt = p_receipt,
             committed_at = now()
       where effect_key = v_effect.effect_key;

      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
      values (v_entity.id, 'effect_receipt', 'task', v_task.id,
              jsonb_build_object('effectKey', v_effect.effect_key, 'state', 'committed'));

      v_response := app_private.json_response(
        true,
        'OK',
        '외부 효과 영수증을 기록했습니다.',
        jsonb_build_object(
          'effectKey', v_effect.effect_key,
          'taskId', v_task.id,
          'state', 'committed',
          'committedAt', now()
        )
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
-- 17. Claim gate — emergency stop blocks new claims but not a live reconnect
--     (the P3 binding guard and P2 claim body are reused unchanged)
-- ---------------------------------------------------------------------------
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
  v_stop jsonb;
  v_live boolean;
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

  v_stop := app_private.emergency_stop_active(v_entity, null);

  if v_stop is not null then
    select exists (
             select 1
               from app_private.tasks t
              where t.id = p_task_id
                and t.claimed_by = v_entity.id
                and t.status = 'claimed'
                and t.locked_until > now()
           )
      into v_live;

    if not v_live then
      v_response := app_private.json_response(
        false,
        'BLOCKED',
        '긴급 정지가 켜져 있어 새 작업을 가져올 수 없습니다.',
        jsonb_build_object('reason', 'EMERGENCY_STOP_ACTIVE', 'stop', v_stop)
      );

      if p_request_id is not null then
        perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
      end if;

      return v_response;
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
-- 18. Planning read surface — plan list, graph, approval queue
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_plan_tasks(p_limit integer default 25)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_plans jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '계획 목록은 관리자만 조회합니다.');
  end if;

  select coalesce(jsonb_agg(x.plan order by x.created_at desc), '[]'::jsonb)
    into v_plans
    from (
      select app_private.task_brief_json(t)
               || jsonb_build_object(
                    'childCount', (select count(*) from app_private.tasks c where c.parent_task_id = t.id),
                    'openChildCount', (select count(*) from app_private.tasks c where c.parent_task_id = t.id and c.status in ('open', 'claimed')),
                    'waitingApprovalCount', (select count(*) from app_private.tasks c where c.root_task_id = coalesce(t.root_task_id, t.id) and c.status = 'waiting_approval')
                  ) as plan,
             t.created_at
        from app_private.tasks t
       where t.kind = 'PLAN'
       order by t.created_at desc
       limit v_limit
    ) x;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('plans', v_plans, 'count', jsonb_array_length(v_plans))
  );
end;
$$;

create or replace function public.v1_get_plan_graph(p_root_task_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_root app_private.tasks;
  v_root_id uuid;
  v_tasks jsonb;
  v_edges jsonb;
  v_approvals jsonb;
  v_counts jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '계획 그래프는 관리자만 조회합니다.');
  end if;

  if p_root_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '최상위 업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_root_task_id')
    );
  end if;

  select t.* into v_root from app_private.tasks t where t.id = p_root_task_id;

  if v_root.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_root_task_id')
    );
  end if;

  v_root_id := coalesce(v_root.root_task_id, v_root.id);

  select coalesce(jsonb_agg(app_private.task_brief_json(t) order by t.depth asc, t.created_at asc), '[]'::jsonb)
    into v_tasks
    from app_private.tasks t
   where t.id = v_root_id or t.root_task_id = v_root_id;

  select coalesce(
           jsonb_agg(DISTINCT jsonb_build_object('from', dep.id, 'to', t.id)),
           '[]'::jsonb
         )
    into v_edges
    from app_private.tasks t
    cross join lateral unnest(t.depends_on) as dep(id)
   where t.id = v_root_id or t.root_task_id = v_root_id;

  select coalesce(jsonb_agg(app_private.task_brief_json(t) order by t.approval_requested_at asc), '[]'::jsonb)
    into v_approvals
    from app_private.tasks t
   where (t.id = v_root_id or t.root_task_id = v_root_id)
     and t.status = 'waiting_approval';

  select coalesce(jsonb_object_agg(s.status, s.count), '{}'::jsonb)
    into v_counts
    from (
      select t.status, count(*)::integer as count
        from app_private.tasks t
       where t.id = v_root_id or t.root_task_id = v_root_id
       group by t.status
    ) s;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'root', app_private.task_brief_json(v_root),
      'rootTaskId', v_root_id,
      'tasks', v_tasks,
      'edges', v_edges,
      'approvals', v_approvals,
      'counts', v_counts
    )
  );
end;
$$;

create or replace function public.v1_list_approvals(p_limit integer default 25)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_rows jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '승인 대기 목록은 관리자만 조회합니다.');
  end if;

  select coalesce(jsonb_agg(x.item order by x.requested_at asc nulls last), '[]'::jsonb)
    into v_rows
    from (
      select app_private.task_brief_json(t)
               || jsonb_build_object(
                    'approvalPayloadHash', t.approval_payload_hash,
                    'approvalReportId', t.approval_report_id,
                    'latestSummary', (
                      select left(r.summary, 500)
                        from app_private.reports r
                       where r.task_id = t.id
                       order by r.created_at desc
                       limit 1
                    )
                  ) as item,
             t.approval_requested_at as requested_at
        from app_private.tasks t
       where t.status = 'waiting_approval'
       order by t.approval_requested_at asc nulls last
       limit v_limit
    ) x;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('approvals', v_rows, 'count', jsonb_array_length(v_rows))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 19. State machine read — includes the two wait states and their actors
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
  v_statuses text[] := array[
    'waiting_dependency', 'waiting_approval',
    'open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed'
  ];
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
                          when f.status = 'waiting_dependency' and t.status = 'open' then 'scheduler'
                          when f.status = 'waiting_dependency' and t.status = 'blocked' then 'scheduler'
                          when f.status = 'submitted' and t.status = 'waiting_approval' then 'verifier'
                          when f.status = 'waiting_approval' and t.status = 'done' then 'admin'
                          else 'admin'
                        end
             )
             order by f.status, t.status
           ),
           '[]'::jsonb
         )
    into v_transitions
    from unnest(v_statuses) as f(status)
    cross join unnest(v_statuses) as t(status)
   where f.status <> t.status
     and app_private.task_transition_allowed(f.status, t.status);

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'statuses', to_jsonb(v_statuses),
      'terminal', jsonb_build_array('done', 'cancelled', 'failed'),
      'transitions', v_transitions
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 20. v1_list_agent_tasks — accept the new statuses in the filter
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
  v_statuses text[] := array[
    'waiting_dependency', 'waiting_approval',
    'open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed'
  ];
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 작업 목록을 조회할 수 없습니다.');
  end if;

  if p_status is not null and not (p_status = any (v_statuses)) then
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
           or (
             tk.status in ('waiting_dependency', 'waiting_approval')
             and (tk.claimed_by = v_entity.id or tk.author_agent_id = v_entity.id)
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
-- 21. Grants — only the public v1 surface is reachable
-- ---------------------------------------------------------------------------
revoke all on function app_private.risk_verification_default(text) from public;
revoke all on function app_private.risk_verification_default(text) from anon;
revoke all on function app_private.risk_verification_default(text) from authenticated;

revoke all on function app_private.effective_verification_level(text, integer, text) from public;
revoke all on function app_private.effective_verification_level(text, integer, text) from anon;
revoke all on function app_private.effective_verification_level(text, integer, text) from authenticated;

revoke all on function app_private.emergency_stop_active(app_private.entities, uuid) from public;
revoke all on function app_private.emergency_stop_active(app_private.entities, uuid) from anon;
revoke all on function app_private.emergency_stop_active(app_private.entities, uuid) from authenticated;

revoke all on function app_private.thread_json(app_private.entities) from public;
revoke all on function app_private.thread_json(app_private.entities) from anon;
revoke all on function app_private.thread_json(app_private.entities) from authenticated;

revoke all on function app_private.message_json(app_private.reports) from public;
revoke all on function app_private.message_json(app_private.reports) from anon;
revoke all on function app_private.message_json(app_private.reports) from authenticated;

revoke all on function app_private.thread_visible(app_private.entities, uuid) from public;
revoke all on function app_private.thread_visible(app_private.entities, uuid) from anon;
revoke all on function app_private.thread_visible(app_private.entities, uuid) from authenticated;

revoke all on function app_private.approval_required_for(app_private.tasks) from public;
revoke all on function app_private.approval_required_for(app_private.tasks) from anon;
revoke all on function app_private.approval_required_for(app_private.tasks) from authenticated;

revoke all on function app_private.approval_ttl_minutes() from public;
revoke all on function app_private.approval_ttl_minutes() from anon;
revoke all on function app_private.approval_ttl_minutes() from authenticated;

revoke all on function app_private.approval_payload_hash(app_private.tasks) from public;
revoke all on function app_private.approval_payload_hash(app_private.tasks) from anon;
revoke all on function app_private.approval_payload_hash(app_private.tasks) from authenticated;

revoke all on function app_private.first_line(text, integer) from public;
revoke all on function app_private.first_line(text, integer) from anon;
revoke all on function app_private.first_line(text, integer) from authenticated;

revoke all on function app_private.plan_graph_error(text, jsonb) from public;
revoke all on function app_private.plan_graph_error(text, jsonb) from anon;
revoke all on function app_private.plan_graph_error(text, jsonb) from authenticated;

revoke all on function app_private.tasks_release_dependents() from public;
revoke all on function app_private.tasks_release_dependents() from anon;
revoke all on function app_private.tasks_release_dependents() from authenticated;

revoke all on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) from public;
revoke all on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) from anon;
revoke all on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) from authenticated;

revoke all on function app_private.send_message_impl(app_private.entities, uuid, text, uuid, text, uuid) from public;
revoke all on function app_private.send_message_impl(app_private.entities, uuid, text, uuid, text, uuid) from anon;
revoke all on function app_private.send_message_impl(app_private.entities, uuid, text, uuid, text, uuid) from authenticated;

revoke all on function app_private.submit_plan_impl(app_private.entities, uuid, jsonb, bigint) from public;
revoke all on function app_private.submit_plan_impl(app_private.entities, uuid, jsonb, bigint) from anon;
revoke all on function app_private.submit_plan_impl(app_private.entities, uuid, jsonb, bigint) from authenticated;

revoke all on function app_private.submit_verification_impl(app_private.entities, uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, bigint) from public;
revoke all on function app_private.submit_verification_impl(app_private.entities, uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, bigint) from anon;
revoke all on function app_private.submit_verification_impl(app_private.entities, uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, bigint) from authenticated;

revoke all on function public.v1_submit_user_input(text, uuid, text, uuid) from public;
revoke all on function public.v1_submit_user_input(text, uuid, text, uuid) from anon;
grant execute on function public.v1_submit_user_input(text, uuid, text, uuid) to authenticated;

revoke all on function public.v1_send_message(uuid, text, uuid, text, uuid, uuid) from public;
revoke all on function public.v1_send_message(uuid, text, uuid, text, uuid, uuid) from anon;
grant execute on function public.v1_send_message(uuid, text, uuid, text, uuid, uuid) to authenticated;

revoke all on function public.v1_list_thread_messages(uuid, integer) from public;
revoke all on function public.v1_list_thread_messages(uuid, integer) from anon;
grant execute on function public.v1_list_thread_messages(uuid, integer) to authenticated;

revoke all on function public.v1_submit_plan(uuid, jsonb, uuid, bigint) from public;
revoke all on function public.v1_submit_plan(uuid, jsonb, uuid, bigint) from anon;
grant execute on function public.v1_submit_plan(uuid, jsonb, uuid, bigint) to authenticated;

revoke all on function public.v1_submit_verification(uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, uuid, bigint) from public;
revoke all on function public.v1_submit_verification(uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, uuid, bigint) from anon;
grant execute on function public.v1_submit_verification(uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, uuid, bigint) to authenticated;

revoke all on function public.v1_decide_approval(uuid, text, text, text, uuid) from public;
revoke all on function public.v1_decide_approval(uuid, text, text, text, uuid) from anon;
grant execute on function public.v1_decide_approval(uuid, text, text, text, uuid) to authenticated;

revoke all on function public.v1_list_plan_tasks(integer) from public;
revoke all on function public.v1_list_plan_tasks(integer) from anon;
grant execute on function public.v1_list_plan_tasks(integer) to authenticated;

revoke all on function public.v1_get_plan_graph(uuid) from public;
revoke all on function public.v1_get_plan_graph(uuid) from anon;
grant execute on function public.v1_get_plan_graph(uuid) to authenticated;

revoke all on function public.v1_list_approvals(integer) from public;
revoke all on function public.v1_list_approvals(integer) from anon;
grant execute on function public.v1_list_approvals(integer) to authenticated;

revoke all on function public.v1_emergency_stop(text, uuid, text) from public;
revoke all on function public.v1_emergency_stop(text, uuid, text) from anon;
grant execute on function public.v1_emergency_stop(text, uuid, text) to authenticated;

revoke all on function public.v1_clear_emergency_stop(text) from public;
revoke all on function public.v1_clear_emergency_stop(text) from anon;
grant execute on function public.v1_clear_emergency_stop(text) to authenticated;

revoke all on function public.v1_prepare_effect(uuid, text, jsonb, uuid) from public;
revoke all on function public.v1_prepare_effect(uuid, text, jsonb, uuid) from anon;
grant execute on function public.v1_prepare_effect(uuid, text, jsonb, uuid) to authenticated;

revoke all on function public.v1_commit_effect_receipt(uuid, text, jsonb, uuid, uuid) from public;
revoke all on function public.v1_commit_effect_receipt(uuid, text, jsonb, uuid, uuid) from anon;
grant execute on function public.v1_commit_effect_receipt(uuid, text, jsonb, uuid, uuid) to authenticated;

commit;
