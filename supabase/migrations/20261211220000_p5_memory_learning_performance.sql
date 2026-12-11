-- AURORA — P5 memory, organisational learning, performance evaluation
-- and app lifecycle (MASTER_SPEC.md §4.2, §4.4, §8.1–§8.4, §9.3, §14 P5,
-- §15 T13·T16·T28)
--
-- This migration builds on P1–P4 without changing their contracts:
--   1. `knowledge` gains the §4.4 fields it was still missing: workspace /
--      project / agent links, the scope entity, the validity window and the
--      `supersedes_id` version chain. The status set adds `proposed` so a
--      conflicting claim waits for an explicit resolution instead of quietly
--      replacing an active fact.
--   2. `v1_search_knowledge` is the layered recall path (§8.1): scope and
--      sensitivity filter first, then scope → truth_state → freshness order,
--      an expiry rule and a hard packet budget (8–20 items, 8–12KiB).
--      `secret` rows are never returned to anyone.
--   3. `v1_propose_knowledge` / `v1_resolve_knowledge` implement §8.2: an
--      executor proposes, a key conflict becomes `disputed` plus a VERIFY task,
--      a version is linked by `supersedes_id`, and an earlier version can be
--      restored. A user directive or policy change is admin-only.
--   4. `learning_proposals` stores versioned improvement proposals with a
--      baseline, a validation sample, success/failure criteria and the version
--      to roll back to. `v1_submit_learning_proposal`,
--      `v1_evaluate_learning_proposal` and `v1_rollback_learning_proposal`
--      enforce the experiment freeze policy, block automatic promotion of
--      security/cost/user-goal/core-code/approval-policy changes, and roll a
--      regression back while keeping the failure reason (§8.3).
--   5. `evaluations` records the six weighted dimensions of §8.4 with measured
--      / estimated / unmeasured labels. An unmeasured dimension can never carry
--      a 0 or a full score; the total reports coverage instead.
--   6. `v1_register_app_binding` (admin) registers a new app, its account and a
--      candidate/probation binding atomically (§9.1, §9.3). A trigger keeps the
--      lifecycle path candidate → probation → active → reserve → disabled → eos
--      and, on `eos`, revokes the connection artefact, blocks availability and
--      keeps the entity, memory and work history intact (T16).
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and
-- no grant to anon/authenticated; access is only through SECURITY DEFINER
-- `public.v1_*` functions with a fixed search_path and auth.uid() identity.

begin;

-- ---------------------------------------------------------------------------
-- 1. knowledge — the remaining §4.4 fields
-- ---------------------------------------------------------------------------
alter table app_private.knowledge
  add column workspace_id uuid references app_private.entities (id) on delete set null,
  add column project_id uuid references app_private.entities (id) on delete set null,
  add column agent_id uuid references app_private.entities (id) on delete set null,
  -- For scope=agent this is the agent entity; for scope=task it is a task id, so
  -- no single foreign key can express it. The RPC layer validates the meaning.
  add column scope_entity_id uuid,
  add column valid_from timestamptz not null default now(),
  add column valid_until timestamptz,
  add column supersedes_id uuid references app_private.knowledge (id) on delete set null,
  add column resolved_at timestamptz,
  add column resolved_by uuid references app_private.entities (id) on delete set null;

alter table app_private.knowledge
  add constraint knowledge_valid_window check (valid_until is null or valid_until > valid_from),
  add constraint knowledge_body_len check (character_length(body_md) <= 32768),
  add constraint knowledge_resolution_shape check (
    (resolved_at is null and resolved_by is null)
    or (resolved_at is not null and resolved_by is not null)
  );

comment on column app_private.knowledge.scope_entity_id is
  'Entity a scoped memory belongs to (agent/project/workspace entity, or a task id for scope=task).';
comment on column app_private.knowledge.valid_from is
  'Start of validity. A memory before its valid_from is not injected into a work packet.';
comment on column app_private.knowledge.valid_until is
  'End of validity. Expired memory is excluded from recall unless explicitly requested, and is marked stale when shown.';
comment on column app_private.knowledge.supersedes_id is
  'Previous version this row replaced. The chain is never destroyed, so an earlier fact can be inspected and restored.';
comment on column app_private.knowledge.status is
  'proposed waits for v1_resolve_knowledge; active is the current version; superseded/archived stay readable as history.';

-- `proposed` joins the status set: a conflicting proposal must not become the
-- active fact by itself (T13).
alter table app_private.knowledge drop constraint knowledge_status_check;
alter table app_private.knowledge
  add constraint knowledge_status_check check (
    status in ('proposed', 'active', 'superseded', 'archived')
  );

-- At most one active version per (scope, scope entity, key). Conflict handling
-- depends on this, so two active rows for one key cannot exist even by a
-- direct SQL mistake.
create unique index knowledge_active_key_uq
  on app_private.knowledge (
    scope,
    coalesce(scope_entity_id, '00000000-0000-0000-0000-000000000000'::uuid),
    key
  )
  where status = 'active';

create index knowledge_status_scope_idx
  on app_private.knowledge (status, scope, key);
create index knowledge_agent_idx
  on app_private.knowledge (agent_id)
  where agent_id is not null;
create index knowledge_project_idx
  on app_private.knowledge (project_id)
  where project_id is not null;
create index knowledge_supersedes_idx
  on app_private.knowledge (supersedes_id)
  where supersedes_id is not null;
create index knowledge_validity_idx
  on app_private.knowledge (valid_until)
  where status = 'active' and valid_until is not null;

-- ---------------------------------------------------------------------------
-- 2. learning_proposals — versioned organisational learning (§8.3)
-- ---------------------------------------------------------------------------
create table app_private.learning_proposals (
  id uuid primary key default gen_random_uuid(),
  kind text not null
    check (kind in ('directive', 'research_method', 'report_format', 'assignment_weight', 'procedure')),
  title text not null check (character_length(title) between 1 and 200),
  rationale text not null check (character_length(rationale) between 1 and 8000),
  risk_class text not null default 'low'
    check (risk_class in ('low', 'security', 'cost', 'user_goal', 'core_code', 'approval_policy')),
  target_entity_id uuid references app_private.entities (id) on delete set null,
  target_knowledge_id uuid references app_private.knowledge (id) on delete set null,
  proposed_body_md text check (proposed_body_md is null or character_length(proposed_body_md) <= 32768),
  baseline jsonb not null check (jsonb_typeof(baseline) = 'object'),
  sample jsonb not null check (jsonb_typeof(sample) = 'object'),
  success_criteria jsonb not null check (jsonb_typeof(success_criteria) = 'object'),
  failure_criteria jsonb not null check (jsonb_typeof(failure_criteria) = 'object'),
  rollback_version text not null check (character_length(rollback_version) between 1 and 200),
  rollback_knowledge_id uuid references app_private.knowledge (id) on delete set null,
  state text not null default 'proposed'
    check (state in ('proposed', 'evaluating', 'promoted', 'rejected', 'rolled_back')),
  proposed_by uuid not null references app_private.entities (id) on delete restrict,
  decided_by uuid references app_private.entities (id) on delete set null,
  sample_size integer check (sample_size is null or sample_size >= 0),
  metrics jsonb not null default '[]'::jsonb check (jsonb_typeof(metrics) = 'array'),
  applied_knowledge_id uuid references app_private.knowledge (id) on delete set null,
  failure_reason text check (failure_reason is null or character_length(failure_reason) <= 2000),
  evaluated_at timestamptz,
  promoted_at timestamptz,
  rolled_back_at timestamptz,
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.learning_proposals is
  'Versioned instruction / method / weighting improvements. Never a model retrain; a rejected or rolled-back proposal keeps its baseline, sample, metrics and failure reason.';
comment on column app_private.learning_proposals.sample is
  'Validation sample: {"minSampleSize": n, "method": "ab"|"fixed_set"|"shadow", "note": "..."}.';
comment on column app_private.learning_proposals.rollback_version is
  'The instruction/knowledge version this proposal must return to on a regression.';
comment on column app_private.learning_proposals.risk_class is
  'Only low may be promoted automatically. security/cost/user_goal/core_code/approval_policy always need the human owner.';

create index learning_proposals_state_idx
  on app_private.learning_proposals (state, created_at desc);
create index learning_proposals_proposer_idx
  on app_private.learning_proposals (proposed_by, created_at desc);
create index learning_proposals_target_idx
  on app_private.learning_proposals (target_entity_id)
  where target_entity_id is not null;

-- ---------------------------------------------------------------------------
-- 3. evaluations — multi-dimensional performance (§8.4)
-- ---------------------------------------------------------------------------
create table app_private.evaluations (
  id uuid primary key default gen_random_uuid(),
  subject_agent_id uuid not null references app_private.entities (id) on delete restrict,
  evaluator_entity_id uuid not null references app_private.entities (id) on delete restrict,
  period_start timestamptz not null,
  period_end timestamptz not null,
  items jsonb not null
    check (jsonb_typeof(items) = 'array' and pg_column_size(items) <= 131072),
  total_score numeric(6, 2) check (total_score is null or (total_score >= 0 and total_score <= 100)),
  measured_weight integer not null default 0 check (measured_weight between 0 and 100),
  coverage numeric(4, 3) not null default 0 check (coverage >= 0 and coverage <= 1),
  sample_size integer check (sample_size is null or sample_size >= 0),
  evidence jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  note text check (note is null or character_length(note) <= 2000),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint evaluations_period check (period_end > period_start)
);

comment on table app_private.evaluations is
  'One evaluation per agent and period. Each item is measured, estimated or unmeasured; an unmeasured item keeps a null score and is excluded from the total.';
comment on column app_private.evaluations.coverage is
  'Share of the 100-point weight actually measured or estimated. A low coverage is shown, never filled with 0 or full marks.';

create index evaluations_subject_idx
  on app_private.evaluations (subject_agent_id, period_end desc);
create index evaluations_period_idx on app_private.evaluations (period_end desc);

-- RLS and privilege boundary for the two new tables. The absence of a policy
-- is deliberate: they are reachable only inside SECURITY DEFINER functions.
alter table app_private.learning_proposals enable row level security;
alter table app_private.evaluations enable row level security;

revoke all on table app_private.learning_proposals from public;
revoke all on table app_private.learning_proposals from anon;
revoke all on table app_private.learning_proposals from authenticated;
revoke all on table app_private.evaluations from public;
revoke all on table app_private.evaluations from anon;
revoke all on table app_private.evaluations from authenticated;

create trigger learning_proposals_touch_updated_at
  before update on app_private.learning_proposals
  for each row execute function app_private.touch_updated_at();

create trigger evaluations_touch_updated_at
  before update on app_private.evaluations
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Lifecycle guard for a binding (§9.3, T16)
--    A binding walks candidate → probation → active → reserve → disabled → eos.
--    Demotion back to probation is allowed; eos is terminal. On eos the
--    connection artefact is revoked and availability is blocked, while the
--    entity, its memory and every report/task row stay untouched.
-- ---------------------------------------------------------------------------
create or replace function app_private.lifecycle_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_from is null then true
    when p_from = p_to then true
    when p_from = 'eos' then false
    when p_to = 'eos' then true
    when p_from = 'candidate' then p_to in ('probation', 'disabled')
    when p_from = 'probation' then p_to in ('active', 'reserve', 'disabled')
    when p_from = 'active' then p_to in ('probation', 'reserve', 'disabled')
    when p_from = 'reserve' then p_to in ('active', 'probation', 'disabled')
    when p_from = 'disabled' then p_to in ('active', 'probation', 'reserve')
    else false
  end;
$$;

comment on function app_private.lifecycle_transition_allowed(text, text) is
  'Allowed binding lifecycle edges (§9.3). eos is terminal; candidate never jumps straight to active.';

create or replace function app_private.entities_binding_lifecycle_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.kind <> 'binding' or new.lifecycle is not distinct from old.lifecycle then
    return new;
  end if;

  if not app_private.lifecycle_transition_allowed(old.lifecycle, new.lifecycle) then
    raise exception '허용되지 않은 바인딩 생애주기 전이입니다: % → %', old.lifecycle, new.lifecycle
      using errcode = '23514',
            hint = 'candidate → probation → active → reserve → disabled → eos 순서로만 이동합니다.';
  end if;

  if new.lifecycle = 'eos' then
    -- The credential itself is never stored here; revoking means recording that
    -- the account must not be used again and closing every automatic path.
    new.availability := 'blocked';
    new.availability_observed_at := now();
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object(
      'authRevokedAt', now(),
      'eosAt', now()
    );
  end if;

  return new;
end;
$$;

create trigger entities_binding_lifecycle_guard
  before update of lifecycle on app_private.entities
  for each row execute function app_private.entities_binding_lifecycle_guard();

-- ---------------------------------------------------------------------------
-- 5. Knowledge helpers
-- ---------------------------------------------------------------------------
create or replace function app_private.knowledge_scope_rank(p_scope text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_scope
    when 'user' then 0
    when 'global' then 1
    when 'workspace' then 2
    when 'project' then 3
    when 'agent' then 4
    when 'task' then 5
    else 9
  end;
$$;

create or replace function app_private.knowledge_truth_rank(p_truth_state text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_truth_state
    when 'user_directive' then 0
    when 'verified_fact' then 1
    when 'observed' then 2
    when 'inference' then 3
    when 'unverified' then 4
    when 'disputed' then 5
    when 'deprecated' then 6
    else 9
  end;
$$;

comment on function app_private.knowledge_truth_rank(text) is
  'Order for a work memory packet: an approved user directive before a verified fact, an inference after an observation (§8.1).';

create or replace function app_private.knowledge_visible(
  p_entity app_private.entities,
  p_row app_private.knowledge
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  -- A secret value never leaves the vault, not even to the owner through memory.
  if p_row.sensitivity = 'secret' then
    return false;
  end if;

  if p_entity.role = 'admin' then
    return true;
  end if;

  if p_row.sensitivity in ('restricted', 'sensitive') then
    return p_row.agent_id = p_entity.id or p_row.scope_entity_id = p_entity.id;
  end if;

  if p_row.scope = 'user' then
    -- Approved user directives are operating instructions; other user-scope
    -- material is the owner's own memory.
    return p_row.truth_state = 'user_directive';
  end if;

  if p_row.scope = 'agent' then
    return p_row.agent_id = p_entity.id or p_row.scope_entity_id = p_entity.id;
  end if;

  if p_row.scope = 'task' then
    return exists (
      select 1
        from app_private.tasks t
       where t.id = p_row.scope_entity_id
         and (
           t.claimed_by = p_entity.id
           or t.assigned_to = p_entity.id
           or t.author_agent_id = p_entity.id
           or (t.status = 'open' and t.assigned_to is null)
         )
    );
  end if;

  return p_row.scope in ('global', 'workspace', 'project');
end;
$$;

comment on function app_private.knowledge_visible(app_private.entities, app_private.knowledge) is
  'Sensitivity and scope gate applied before any knowledge leaves the server (§8.1, §11).';

create or replace function app_private.knowledge_json(p_row app_private.knowledge, p_expired boolean)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'scope', p_row.scope,
    'scopeEntityId', p_row.scope_entity_id,
    'key', p_row.key,
    'title', p_row.title,
    'bodyMd', p_row.body_md,
    'truthState', p_row.truth_state,
    'sensitivity', p_row.sensitivity,
    'confidence', p_row.confidence,
    'status', p_row.status,
    'validFrom', p_row.valid_from,
    'validUntil', p_row.valid_until,
    'expired', p_expired,
    'notYetValid', p_row.valid_from > now(),
    'supersedesId', p_row.supersedes_id,
    'sourceReportId', p_row.source_report_id,
    'workspaceId', p_row.workspace_id,
    'projectId', p_row.project_id,
    'agentId', p_row.agent_id,
    'resolvedAt', p_row.resolved_at,
    'resolvedBy', p_row.resolved_by,
    'metadata', p_row.meta,
    'version', p_row.version,
    'createdAt', p_row.created_at,
    'updatedAt', p_row.updated_at
  );
$$;

-- Restores a historical version: the current active row of the same identity is
-- superseded first, then the older row becomes active again. Both rows stay.
create or replace function app_private.restore_knowledge_version(
  p_row app_private.knowledge,
  p_actor app_private.entities
)
returns app_private.knowledge
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current app_private.knowledge;
  v_restored app_private.knowledge;
begin
  select k.*
    into v_current
    from app_private.knowledge k
   where k.status = 'active'
     and k.scope = p_row.scope
     and k.scope_entity_id is not distinct from p_row.scope_entity_id
     and k.key = p_row.key
     and k.id <> p_row.id
     for update;

  if v_current.id is not null then
    update app_private.knowledge k
       set status = 'superseded'
     where k.id = v_current.id;
  end if;

  update app_private.knowledge k
     set status = 'active',
         truth_state = case when k.truth_state = 'deprecated' then 'verified_fact' else k.truth_state end,
         resolved_at = now(),
         resolved_by = p_actor.id,
         version = coalesce(v_current.version, k.version) + 1
   where k.id = p_row.id
  returning * into v_restored;

  return v_restored;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. v1_search_knowledge — layered recall with an input budget (§8.1)
-- ---------------------------------------------------------------------------
create or replace function public.v1_search_knowledge(
  p_scopes text[] default null,
  p_query text default null,
  p_truth_states text[] default null,
  p_include_expired boolean default false,
  p_limit integer default 12,
  p_offset integer default 0,
  p_budget_bytes integer default 12288,
  p_project_id uuid default null,
  p_agent_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_scopes text[];
  v_truth_states text[];
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_budget integer;
  v_total integer := 0;
  v_count integer := 0;
  v_used integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_row app_private.knowledge;
  v_size integer;
  v_expired boolean;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_scopes is not null then
    select array_agg(distinct s) into v_scopes from unnest(p_scopes) as s;
    if exists (
      select 1
        from unnest(v_scopes) as s
       where s not in ('user', 'global', 'workspace', 'project', 'agent', 'task')
    ) then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '알 수 없는 기억 스코프입니다.',
        jsonb_build_object('field', 'p_scopes')
      );
    end if;
  end if;

  if p_truth_states is not null then
    select array_agg(distinct s) into v_truth_states from unnest(p_truth_states) as s;
    if exists (
      select 1
        from unnest(v_truth_states) as s
       where s not in (
         'user_directive', 'verified_fact', 'observed', 'inference', 'unverified', 'disputed', 'deprecated'
       )
    ) then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '알 수 없는 truth_state입니다.',
        jsonb_build_object('field', 'p_truth_states')
      );
    end if;
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  -- Initial packet policy: at most 20 memories and 12KiB of body text.
  v_limit := greatest(1, least(20, coalesce(p_limit, 12)));
  v_budget := greatest(1024, least(12288, coalesce(p_budget_bytes, 12288)));

  select count(*)::integer
    into v_total
    from app_private.knowledge k
   where k.status = 'active'
     and (v_scopes is null or k.scope = any (v_scopes))
     and (v_truth_states is null or k.truth_state = any (v_truth_states))
     and (p_project_id is null or k.project_id = p_project_id)
     and (p_agent_id is null or k.agent_id = p_agent_id)
     and (
       p_include_expired
       or (k.valid_from <= now() and (k.valid_until is null or k.valid_until > now()))
     )
     and (
       v_query is null
       or k.key ilike '%' || v_query || '%'
       or coalesce(k.title, '') ilike '%' || v_query || '%'
       or k.body_md ilike '%' || v_query || '%'
     )
     and app_private.knowledge_visible(v_entity, k);

  for v_row in
    select k.*
      from app_private.knowledge k
     where k.status = 'active'
       and (v_scopes is null or k.scope = any (v_scopes))
       and (v_truth_states is null or k.truth_state = any (v_truth_states))
       and (p_project_id is null or k.project_id = p_project_id)
       and (p_agent_id is null or k.agent_id = p_agent_id)
       and (
         p_include_expired
         or (k.valid_from <= now() and (k.valid_until is null or k.valid_until > now()))
       )
       and (
         v_query is null
         or k.key ilike '%' || v_query || '%'
         or coalesce(k.title, '') ilike '%' || v_query || '%'
         or k.body_md ilike '%' || v_query || '%'
       )
       and app_private.knowledge_visible(v_entity, k)
     order by app_private.knowledge_scope_rank(k.scope) asc,
              app_private.knowledge_truth_rank(k.truth_state) asc,
              k.valid_from desc,
              k.version desc,
              k.key asc
     limit v_limit
    offset v_offset
  loop
    v_size := octet_length(v_row.body_md) + 256;
    -- Stop before a row that would overflow the budget. The very first row is
    -- always included (otherwise a page could be empty while total > 0); the
    -- answer then reports overBudget so the caller knows the packet is larger
    -- than the initial limit.
    if v_count > 0 and v_used + v_size > v_budget then
      exit;
    end if;

    v_expired := v_row.valid_until is not null and v_row.valid_until <= now();
    v_used := v_used + v_size;
    v_count := v_count + 1;
    v_items := v_items || jsonb_build_array(app_private.knowledge_json(v_row, v_expired));
  end loop;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'items', v_items,
      'count', v_count,
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_total > v_offset + v_count then v_offset + v_count else null end,
      'truncated', v_total > v_offset + v_count,
      'budgetBytes', v_budget,
      'usedBytes', v_used,
      'overBudget', v_used > v_budget,
      'scopes', coalesce(to_jsonb(v_scopes), 'null'::jsonb),
      'truthStates', coalesce(to_jsonb(v_truth_states), 'null'::jsonb),
      'includeExpired', coalesce(p_include_expired, false),
      'budgetPolicy', jsonb_build_object('maxItems', 20, 'maxBytes', 12288)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. v1_propose_knowledge — an executor proposes, never overwrites (§8.2, T13)
-- ---------------------------------------------------------------------------
create or replace function app_private.propose_knowledge_impl(
  p_entity app_private.entities,
  p_scope text,
  p_key text,
  p_body_md text,
  p_title text,
  p_truth_state text,
  p_sensitivity text,
  p_confidence numeric,
  p_scope_entity_id uuid,
  p_project_id uuid,
  p_agent_id uuid,
  p_valid_from timestamptz,
  p_valid_until timestamptz,
  p_source_report_id uuid,
  p_supersedes_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := nullif(btrim(coalesce(p_scope, '')), '');
  v_key text := nullif(btrim(coalesce(p_key, '')), '');
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_truth text := coalesce(nullif(btrim(coalesce(p_truth_state, '')), ''), 'observed');
  v_sensitivity text := coalesce(nullif(btrim(coalesce(p_sensitivity, '')), ''), 'internal');
  v_valid_from timestamptz := coalesce(p_valid_from, now());
  v_agent_id uuid := p_agent_id;
  v_existing app_private.knowledge;
  v_target app_private.knowledge;
  v_row app_private.knowledge;
  v_task app_private.tasks;
  v_status text := 'active';
  v_conflict jsonb := null;
  v_next_version integer := 1;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '관리자와 실행자만 기억을 제안할 수 있습니다.');
  end if;

  if v_scope is null or v_scope not in ('user', 'global', 'workspace', 'project', 'agent', 'task') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 스코프가 올바르지 않습니다.',
      jsonb_build_object('field', 'p_scope')
    );
  end if;

  if p_entity.role = 'agent' and v_scope in ('user', 'global') then
    return app_private.json_response(
      false,
      'POLICY_PROTECTED',
      '사용자 지시와 전역 정책 기억은 관리자만 만들 수 있습니다.',
      jsonb_build_object('reason', 'POLICY_SCOPE_ADMIN_ONLY', 'scope', v_scope)
    );
  end if;

  if v_key is null or character_length(v_key) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 키는 1자 이상 200자 이하여야 합니다.',
      jsonb_build_object('field', 'p_key')
    );
  end if;

  if p_body_md is null or character_length(btrim(p_body_md)) = 0 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 본문이 필요합니다.',
      jsonb_build_object('field', 'p_body_md')
    );
  end if;

  if character_length(p_body_md) > 32768 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 본문은 32KiB 이하여야 합니다.',
      jsonb_build_object('field', 'p_body_md')
    );
  end if;

  if v_title is not null and character_length(v_title) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '제목은 200자 이하여야 합니다.',
      jsonb_build_object('field', 'p_title')
    );
  end if;

  if v_truth not in (
    'user_directive', 'verified_fact', 'observed', 'inference', 'unverified', 'disputed', 'deprecated'
  ) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 truth_state입니다.',
      jsonb_build_object('field', 'p_truth_state')
    );
  end if;

  if v_truth in ('disputed', 'deprecated') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'disputed·deprecated는 제안으로 만들 수 없고 충돌·해제 절차로만 정해집니다.',
      jsonb_build_object('field', 'p_truth_state')
    );
  end if;

  if v_sensitivity not in ('public', 'internal', 'restricted', 'sensitive', 'secret') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 sensitivity입니다.',
      jsonb_build_object('field', 'p_sensitivity')
    );
  end if;

  if v_sensitivity = 'secret' then
    return app_private.json_response(
      false,
      'SECRET_NOT_STORED',
      '비밀값은 기억에 저장하지 않습니다. 필요한 비밀은 볼트에 두고 참조만 남깁니다.',
      jsonb_build_object('reason', 'SECRET_NOT_STORED', 'field', 'p_sensitivity')
    );
  end if;

  if p_confidence is not null and (p_confidence < 0 or p_confidence > 1) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'confidence는 0~1 사이여야 합니다.',
      jsonb_build_object('field', 'p_confidence')
    );
  end if;

  if p_valid_until is not null and p_valid_until <= v_valid_from then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '유효 종료 시각은 시작 시각보다 뒤여야 합니다.',
      jsonb_build_object('field', 'p_valid_until')
    );
  end if;

  if v_truth = 'user_directive' and p_entity.role <> 'admin' then
    return app_private.json_response(
      false,
      'POLICY_PROTECTED',
      '사용자 지시·정책 기억은 관리자 승인으로만 만들 수 있습니다.',
      jsonb_build_object('reason', 'USER_DIRECTIVE_ADMIN_ONLY')
    );
  end if;

  if v_truth = 'verified_fact'
     and p_entity.role = 'agent'
     and p_source_report_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증된 사실로 제안하려면 근거 보고서(source_report_id)가 필요합니다.',
      jsonb_build_object('field', 'p_source_report_id')
    );
  end if;

  if p_source_report_id is not null
     and not exists (select 1 from app_private.reports r where r.id = p_source_report_id) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '근거 보고서를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_source_report_id')
    );
  end if;

  if v_scope = 'task' and p_scope_entity_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'task 스코프에는 업무 ID(scope_entity_id)가 필요합니다.',
      jsonb_build_object('field', 'p_scope_entity_id')
    );
  end if;

  if v_scope = 'agent' then
    if v_agent_id is null and p_entity.role = 'agent' then
      v_agent_id := p_entity.id;
    end if;
    if v_agent_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'agent 스코프에는 agent_id가 필요합니다.',
        jsonb_build_object('field', 'p_agent_id')
      );
    end if;
    if p_entity.role = 'agent' and v_agent_id <> p_entity.id then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '다른 실행자의 기억을 만들 수 없습니다.',
        jsonb_build_object('reason', 'AGENT_SCOPE_FORBIDDEN')
      );
    end if;
  end if;

  if p_project_id is not null
     and not exists (select 1 from app_private.entities e where e.id = p_project_id) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '프로젝트를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_project_id')
    );
  end if;

  -- Explicit version replacement: link, never overwrite.
  if p_supersedes_id is not null then
    select k.*
      into v_target
      from app_private.knowledge k
     where k.id = p_supersedes_id
     for update;

    if v_target.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '이전 버전 기억을 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_supersedes_id')
      );
    end if;

    if v_target.scope <> v_scope
       or v_target.scope_entity_id is distinct from p_scope_entity_id
       or v_target.key <> v_key then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '이전 버전과 스코프·키가 같아야 버전으로 연결할 수 있습니다.',
        jsonb_build_object('field', 'p_supersedes_id')
      );
    end if;

    if v_target.status <> 'active' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '활성 상태인 버전만 교체할 수 있습니다. 버전 이력을 확인하세요.',
        jsonb_build_object('reason', 'SUPERSEDES_NOT_ACTIVE', 'knowledgeId', v_target.id)
      );
    end if;

    if p_entity.role = 'agent' and v_target.agent_id is distinct from p_entity.id then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '다른 실행자의 기억 버전을 교체할 수 없습니다.',
        jsonb_build_object('reason', 'AGENT_SCOPE_FORBIDDEN')
      );
    end if;

    if v_target.truth_state = 'user_directive' and p_entity.role <> 'admin' then
      return app_private.json_response(
        false,
        'POLICY_PROTECTED',
        '사용자 지시 기억은 관리자만 갱신할 수 있습니다.',
        jsonb_build_object('reason', 'USER_DIRECTIVE_PROTECTED', 'knowledgeId', v_target.id)
      );
    end if;

    update app_private.knowledge k
       set status = 'superseded'
     where k.id = v_target.id;
  else
    select k.*
      into v_existing
      from app_private.knowledge k
     where k.status = 'active'
       and k.scope = v_scope
       and k.scope_entity_id is not distinct from p_scope_entity_id
       and k.key = v_key
       for update;

    if v_existing.id is not null then
      if v_existing.truth_state = 'user_directive' and p_entity.role <> 'admin' then
        return app_private.json_response(
          false,
          'POLICY_PROTECTED',
          '활성 사용자 지시와 같은 키입니다. 관리자만 갱신할 수 있습니다.',
          jsonb_build_object(
            'reason', 'USER_DIRECTIVE_PROTECTED',
            'knowledgeId', v_existing.id
          )
        );
      end if;

      -- A conflicting claim never becomes the active fact on its own. It waits
      -- as `proposed`/`disputed` and a verification task is opened (§8.2, T13).
      v_status := 'proposed';
      v_conflict := jsonb_build_object(
        'knowledgeId', v_existing.id,
        'existingTruthState', v_existing.truth_state,
        'proposedTruthState', v_truth,
        'existingVersion', v_existing.version
      );

      -- One open verification task per conflicting claim, not one per retry.
      select t.*
        into v_task
        from app_private.tasks t
       where t.kind = 'VERIFY'
         and t.status in ('open', 'claimed')
         and t.payload ->> 'source' = 'knowledge_conflict'
         and t.payload ->> 'existingKnowledgeId' = v_existing.id::text
         and t.payload ->> 'proposedTruthState' = v_truth
       order by t.created_at asc
       limit 1;

      if v_task.id is null then
        insert into app_private.tasks (
          title, kind, status, priority, payload, risk, depth, author_agent_id
        )
        values (
          left('기억 충돌 검증: ' || v_key, 200),
          'VERIFY',
          'open',
          60,
          jsonb_build_object(
            'source', 'knowledge_conflict',
            'key', v_key,
            'scope', v_scope,
            'scopeEntityId', p_scope_entity_id,
            'existingKnowledgeId', v_existing.id,
            'existingTruthState', v_existing.truth_state,
            'proposedTruthState', v_truth
          ),
          'MEDIUM',
          0,
          p_entity.id
        )
        returning * into v_task;
      end if;
    end if;
  end if;

  -- The next chain number comes from every existing row for this key, not just
  -- the active one, so two conflict proposals cannot share a version number.
  select coalesce(max(k.version), 0) + 1
    into v_next_version
    from app_private.knowledge k
   where k.scope = v_scope
     and k.scope_entity_id is not distinct from p_scope_entity_id
     and k.key = v_key;

  insert into app_private.knowledge (
    scope, scope_entity_id, key, title, body_md, truth_state, sensitivity, confidence,
    status, source_report_id, meta, valid_from, valid_until, supersedes_id,
    workspace_id, project_id, agent_id, version
  )
  values (
    v_scope,
    p_scope_entity_id,
    v_key,
    v_title,
    p_body_md,
    case when v_status = 'proposed' then 'disputed' else v_truth end,
    v_sensitivity,
    p_confidence,
    v_status,
    p_source_report_id,
    jsonb_build_object('proposedBy', p_entity.id)
      || case when v_conflict is null then '{}'::jsonb
              else jsonb_build_object('conflict', v_conflict) end,
    v_valid_from,
    p_valid_until,
    coalesce(p_supersedes_id, v_existing.id),
    null,
    p_project_id,
    v_agent_id,
    v_next_version
  )
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload, severity)
  values (
    p_entity.id,
    case when v_status = 'proposed' then 'knowledge.conflict_recorded' else 'knowledge.proposed' end,
    'knowledge',
    v_row.id,
    jsonb_build_object(
      'scope', v_row.scope,
      'key', v_row.key,
      'truthState', v_row.truth_state,
      'sensitivity', v_row.sensitivity,
      'supersedesId', v_row.supersedes_id,
      'conflict', v_conflict,
      'verifyTaskId', v_task.id
    ),
    case when v_status = 'proposed' then 'warning' else 'info' end
  );

  return app_private.json_response(
    true,
    case when v_status = 'proposed' then 'CONFLICT_RECORDED' else 'OK' end,
    case when v_status = 'proposed'
         then '같은 키의 활성 기억과 충돌합니다. 검증 업무가 생성되었고, 관리자가 승인해야 활성화됩니다.'
         else '기억을 제안했습니다.' end,
    jsonb_build_object(
      'knowledge', app_private.knowledge_json(v_row, false),
      'conflict', v_status = 'proposed',
      'conflictWith', v_conflict,
      'verifyTaskId', v_task.id,
      'supersededId', case when p_supersedes_id is not null then p_supersedes_id else null end
    )
  );
end;
$$;

create or replace function public.v1_propose_knowledge(
  p_scope text,
  p_key text,
  p_body_md text,
  p_title text default null,
  p_truth_state text default 'observed',
  p_sensitivity text default 'internal',
  p_confidence numeric default null,
  p_scope_entity_id uuid default null,
  p_project_id uuid default null,
  p_agent_id uuid default null,
  p_valid_from timestamptz default null,
  p_valid_until timestamptz default null,
  p_source_report_id uuid default null,
  p_supersedes_id uuid default null,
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
      'v1_propose_knowledge',
      jsonb_build_object(
        'scope', p_scope,
        'key', btrim(coalesce(p_key, '')),
        'body', left(coalesce(p_body_md, ''), 4000),
        'truthState', p_truth_state,
        'sensitivity', p_sensitivity,
        'scopeEntityId', p_scope_entity_id,
        'agentId', p_agent_id,
        'supersedesId', p_supersedes_id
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

  v_response := app_private.propose_knowledge_impl(
    v_entity,
    p_scope,
    p_key,
    p_body_md,
    p_title,
    p_truth_state,
    p_sensitivity,
    p_confidence,
    p_scope_entity_id,
    p_project_id,
    p_agent_id,
    p_valid_from,
    p_valid_until,
    p_source_report_id,
    p_supersedes_id
  );

  if p_request_id is not null and (v_response ->> 'ok')::boolean then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. v1_resolve_knowledge — admin approves, rejects, deprecates or restores
-- ---------------------------------------------------------------------------
create or replace function app_private.resolve_knowledge_impl(
  p_entity app_private.entities,
  p_knowledge_id uuid,
  p_decision text,
  p_truth_state text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row app_private.knowledge;
  v_current app_private.knowledge;
  v_restored app_private.knowledge;
  v_decision text := nullif(btrim(coalesce(p_decision, '')), '');
  v_truth text := nullif(btrim(coalesce(p_truth_state, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 기억 충돌을 승인·원복할 수 있습니다.');
  end if;

  if p_knowledge_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 ID가 필요합니다.',
      jsonb_build_object('field', 'p_knowledge_id')
    );
  end if;

  if v_decision is null or v_decision not in ('accept', 'reject', 'deprecate', 'restore') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결정은 accept·reject·deprecate·restore 중 하나여야 합니다.',
      jsonb_build_object('field', 'p_decision')
    );
  end if;

  if v_truth is not null
     and v_truth not in ('user_directive', 'verified_fact', 'observed', 'inference', 'unverified') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '승인 시 지정할 수 없는 truth_state입니다.',
      jsonb_build_object('field', 'p_truth_state')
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

  select k.*
    into v_row
    from app_private.knowledge k
   where k.id = p_knowledge_id
   for update;

  if v_row.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억을 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_knowledge_id')
    );
  end if;

  if v_decision = 'accept' then
    if v_row.status <> 'proposed' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '제안 상태인 기억만 승인할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_PROPOSED', 'status', v_row.status)
      );
    end if;

    select k.*
      into v_current
      from app_private.knowledge k
     where k.status = 'active'
       and k.scope = v_row.scope
       and k.scope_entity_id is not distinct from v_row.scope_entity_id
       and k.key = v_row.key
       and k.id <> v_row.id
       for update;

    if v_current.id is not null then
      update app_private.knowledge k
         set status = 'superseded'
       where k.id = v_current.id;
    end if;

    update app_private.knowledge k
       set status = 'active',
           truth_state = coalesce(v_truth, 'verified_fact'),
           supersedes_id = coalesce(k.supersedes_id, v_current.id),
           resolved_at = now(),
           resolved_by = p_entity.id,
           meta = k.meta || jsonb_build_object('resolution', 'accept', 'note', v_note)
     where k.id = v_row.id
    returning * into v_row;
  elsif v_decision = 'reject' then
    if v_row.status <> 'proposed' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '제안 상태인 기억만 반려할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_PROPOSED', 'status', v_row.status)
      );
    end if;

    update app_private.knowledge k
       set status = 'archived',
           resolved_at = now(),
           resolved_by = p_entity.id,
           meta = k.meta || jsonb_build_object('resolution', 'reject', 'note', v_note)
     where k.id = v_row.id
    returning * into v_row;
  elsif v_decision = 'deprecate' then
    if v_row.status <> 'active' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '활성 기억만 폐기 표시할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_ACTIVE', 'status', v_row.status)
      );
    end if;

    update app_private.knowledge k
       set truth_state = 'deprecated',
           status = 'archived',
           resolved_at = now(),
           resolved_by = p_entity.id,
           meta = k.meta || jsonb_build_object('resolution', 'deprecate', 'note', v_note)
     where k.id = v_row.id
    returning * into v_row;
  else
    if v_row.status not in ('superseded', 'archived') then
      return app_private.json_response(
        false,
        'CONFLICT',
        '이전 버전만 원복할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_HISTORICAL', 'status', v_row.status)
      );
    end if;

    if v_row.truth_state = 'disputed' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '충돌 상태로 남은 제안은 원복 대상이 아닙니다. 승인 또는 반려로 정리하세요.',
        jsonb_build_object('reason', 'DISPUTED_NOT_RESTORABLE')
      );
    end if;

    v_restored := app_private.restore_knowledge_version(v_row, p_entity);
    v_row := v_restored;
  end if;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload, severity)
  values (
    p_entity.id,
    'knowledge.resolved',
    'knowledge',
    v_row.id,
    jsonb_build_object(
      'decision', v_decision,
      'scope', v_row.scope,
      'key', v_row.key,
      'truthState', v_row.truth_state,
      'status', v_row.status,
      'supersedesId', v_row.supersedes_id,
      'note', v_note
    ),
    case when v_decision in ('reject', 'deprecate') then 'warning' else 'info' end
  );

  return app_private.json_response(
    true,
    'OK',
    case v_decision
      when 'accept' then '기억을 승인해 활성화했습니다.'
      when 'reject' then '기억 제안을 반려했습니다.'
      when 'deprecate' then '기억을 폐기 표시했습니다.'
      else '이전 기억 버전을 원복했습니다.'
    end,
    jsonb_build_object(
      'decision', v_decision,
      'knowledge', app_private.knowledge_json(v_row, false)
    )
  );
end;
$$;

create or replace function public.v1_resolve_knowledge(
  p_knowledge_id uuid,
  p_decision text,
  p_truth_state text default null,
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
      'v1_resolve_knowledge',
      jsonb_build_object(
        'knowledgeId', p_knowledge_id,
        'decision', p_decision,
        'truthState', p_truth_state,
        'note', left(coalesce(p_note, ''), 2000)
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

  v_response := app_private.resolve_knowledge_impl(
    v_entity,
    p_knowledge_id,
    p_decision,
    p_truth_state,
    p_note
  );

  if p_request_id is not null and (v_response ->> 'ok')::boolean then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Knowledge history and conflict inbox
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_knowledge_versions(
  p_scope text,
  p_key text,
  p_scope_entity_id uuid default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_scope text := nullif(btrim(coalesce(p_scope, '')), '');
  v_key text := nullif(btrim(coalesce(p_key, '')), '');
  v_limit integer;
  v_rows jsonb;
  v_count integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_scope is null or v_scope not in ('user', 'global', 'workspace', 'project', 'agent', 'task') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 스코프가 올바르지 않습니다.',
      jsonb_build_object('field', 'p_scope')
    );
  end if;

  if v_key is null or character_length(v_key) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기억 키가 필요합니다.',
      jsonb_build_object('field', 'p_key')
    );
  end if;

  v_limit := greatest(1, least(50, coalesce(p_limit, 20)));

  select coalesce(jsonb_agg(item order by version desc), '[]'::jsonb), count(*)::integer
    into v_rows, v_count
    from (
      select app_private.knowledge_json(
               k,
               k.valid_until is not null and k.valid_until <= now()
             ) as item,
             k.version
        from app_private.knowledge k
       where k.scope = v_scope
         and k.scope_entity_id is not distinct from p_scope_entity_id
         and k.key = v_key
         and app_private.knowledge_visible(v_entity, k)
       order by k.version desc
       limit v_limit
    ) versions;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'scope', v_scope,
      'key', v_key,
      'versions', v_rows,
      'count', v_count
    )
  );
end;
$$;

create or replace function public.v1_list_knowledge_conflicts(p_limit integer default 25)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer;
  v_rows jsonb;
  v_count integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 기억 충돌을 볼 수 있습니다.');
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb), count(*)::integer
    into v_rows, v_count
    from (
      select app_private.knowledge_json(
               k,
               k.valid_until is not null and k.valid_until <= now()
             ) as item,
             k.created_at
        from app_private.knowledge k
       where (k.status = 'proposed' or k.truth_state = 'disputed')
       order by k.created_at desc
       limit v_limit
    ) conflicts;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('conflicts', v_rows, 'count', v_count)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Learning proposals (§8.3, T28)
-- ---------------------------------------------------------------------------
create or replace function app_private.learning_freeze_state()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select jsonb_build_object(
               'frozen', true,
               'policyId', p.id,
               'until', p.expires_at,
               'reason', p.data ->> 'reason',
               'policyVersion', p.version
             )
        from app_private.policies p
       where p.policy_key = 'policy.learning_experiment_freeze'
         and p.state = 'active'
         and (p.expires_at is null or p.expires_at > now())
         and p.data ->> 'frozen' = 'true'
       order by p.version desc
       limit 1
    ),
    jsonb_build_object('frozen', false)
  );
$$;

comment on function app_private.learning_freeze_state() is
  'Operating-experiment freeze (§8.3). While frozen, no learning proposal may be evaluated into a promotion.';

create or replace function app_private.learning_risk_auto_promotable(p_risk text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_risk = 'low';
$$;

create or replace function app_private.learning_proposal_json(p_row app_private.learning_proposals)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'kind', p_row.kind,
    'title', p_row.title,
    'rationale', p_row.rationale,
    'riskClass', p_row.risk_class,
    'state', p_row.state,
    'targetEntityId', p_row.target_entity_id,
    'targetKnowledgeId', p_row.target_knowledge_id,
    'proposedBodyMd', p_row.proposed_body_md,
    'baseline', p_row.baseline,
    'sample', p_row.sample,
    'successCriteria', p_row.success_criteria,
    'failureCriteria', p_row.failure_criteria,
    'rollbackVersion', p_row.rollback_version,
    'rollbackKnowledgeId', p_row.rollback_knowledge_id,
    'appliedKnowledgeId', p_row.applied_knowledge_id,
    'sampleSize', p_row.sample_size,
    'metrics', p_row.metrics,
    'failureReason', p_row.failure_reason,
    'autoPromotable', app_private.learning_risk_auto_promotable(p_row.risk_class),
    'proposedBy', p_row.proposed_by,
    'proposedByName', (select e.name from app_private.entities e where e.id = p_row.proposed_by),
    'decidedBy', p_row.decided_by,
    'evaluatedAt', p_row.evaluated_at,
    'promotedAt', p_row.promoted_at,
    'rolledBackAt', p_row.rolled_back_at,
    'version', p_row.version,
    'createdAt', p_row.created_at,
    'updatedAt', p_row.updated_at
  );
$$;

-- Applies the proposed instruction as the next knowledge version. Only called
-- after the proposal passed its criteria and the promotion gate.
create or replace function app_private.promote_knowledge_for_proposal(
  p_proposal app_private.learning_proposals,
  p_actor app_private.entities
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target app_private.knowledge;
  v_new app_private.knowledge;
begin
  if p_proposal.target_knowledge_id is null
     or p_proposal.proposed_body_md is null
     or character_length(btrim(p_proposal.proposed_body_md)) = 0 then
    return null;
  end if;

  select k.*
    into v_target
    from app_private.knowledge k
   where k.id = p_proposal.target_knowledge_id
   for update;

  if v_target.id is null then
    return null;
  end if;

  if v_target.status = 'active' then
    update app_private.knowledge k
       set status = 'superseded'
     where k.id = v_target.id;
  end if;

  insert into app_private.knowledge (
    scope, scope_entity_id, key, title, body_md, truth_state, sensitivity, confidence,
    status, source_report_id, meta, valid_from, valid_until, supersedes_id,
    workspace_id, project_id, agent_id, version
  )
  values (
    v_target.scope,
    v_target.scope_entity_id,
    v_target.key,
    v_target.title,
    p_proposal.proposed_body_md,
    case when v_target.truth_state = 'user_directive' then 'user_directive' else 'verified_fact' end,
    case when v_target.sensitivity = 'secret' then 'internal' else v_target.sensitivity end,
    null,
    'active',
    null,
    jsonb_build_object(
      'source', 'learning_proposal',
      'learningProposalId', p_proposal.id,
      'rollbackVersion', p_proposal.rollback_version,
      'promotedBy', p_actor.id
    ),
    now(),
    v_target.valid_until,
    v_target.id,
    v_target.workspace_id,
    v_target.project_id,
    v_target.agent_id,
    v_target.version + 1
  )
  returning * into v_new;

  return v_new.id;
end;
$$;

create or replace function app_private.rollback_applied_knowledge(p_applied_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_applied app_private.knowledge;
  v_previous app_private.knowledge;
begin
  if p_applied_id is null then
    return null;
  end if;

  select k.*
    into v_applied
    from app_private.knowledge k
   where k.id = p_applied_id
   for update;

  if v_applied.id is null or v_applied.status <> 'active' then
    return null;
  end if;

  update app_private.knowledge k
     set status = 'superseded'
   where k.id = v_applied.id;

  if v_applied.supersedes_id is null then
    return null;
  end if;

  select k.*
    into v_previous
    from app_private.knowledge k
   where k.id = v_applied.supersedes_id
   for update;

  if v_previous.id is null then
    return null;
  end if;

  update app_private.knowledge k
     set status = 'active',
         meta = k.meta || jsonb_build_object('restoredAt', now()),
         version = v_applied.version + 1
   where k.id = v_previous.id;

  return v_previous.id;
end;
$$;

create or replace function app_private.submit_learning_proposal_impl(
  p_entity app_private.entities,
  p_kind text,
  p_title text,
  p_rationale text,
  p_risk_class text,
  p_baseline jsonb,
  p_sample jsonb,
  p_success_criteria jsonb,
  p_failure_criteria jsonb,
  p_rollback_version text,
  p_target_knowledge_id uuid,
  p_proposed_body_md text,
  p_rollback_knowledge_id uuid,
  p_target_entity_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_rationale text := nullif(btrim(coalesce(p_rationale, '')), '');
  v_risk text := coalesce(nullif(btrim(coalesce(p_risk_class, '')), ''), 'low');
  v_rollback text := nullif(btrim(coalesce(p_rollback_version, '')), '');
  v_min_sample integer;
  v_row app_private.learning_proposals;
  v_target app_private.knowledge;
  v_declared_risk text;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '관리자와 실행자만 학습 제안을 올릴 수 있습니다.');
  end if;

  if v_kind is null
     or v_kind not in ('directive', 'research_method', 'report_format', 'assignment_weight', 'procedure') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '학습 제안 종류가 올바르지 않습니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if v_title is null or character_length(v_title) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '제목은 1자 이상 200자 이하여야 합니다.',
      jsonb_build_object('field', 'p_title')
    );
  end if;

  if v_rationale is null or character_length(v_rationale) > 8000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '근거는 1자 이상 8000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_rationale')
    );
  end if;

  if v_risk not in ('low', 'security', 'cost', 'user_goal', 'core_code', 'approval_policy') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '위험 분류가 올바르지 않습니다.',
      jsonb_build_object('field', 'p_risk_class')
    );
  end if;

  if p_baseline is null or jsonb_typeof(p_baseline) <> 'object' or p_baseline = '{}'::jsonb then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기준선(baseline)이 필요합니다.',
      jsonb_build_object('field', 'p_baseline')
    );
  end if;

  if p_sample is null or jsonb_typeof(p_sample) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증 표본(sample)이 필요합니다.',
      jsonb_build_object('field', 'p_sample')
    );
  end if;

  if jsonb_typeof(p_sample -> 'minSampleSize') is distinct from 'number' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '검증 표본에는 minSampleSize(숫자)가 필요합니다.',
      jsonb_build_object('field', 'p_sample')
    );
  end if;

  v_min_sample := (p_sample ->> 'minSampleSize')::integer;

  if v_min_sample < 1 or v_min_sample > 10000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'minSampleSize는 1~10000 사이여야 합니다.',
      jsonb_build_object('field', 'p_sample')
    );
  end if;

  if p_success_criteria is null
     or jsonb_typeof(p_success_criteria) <> 'object'
     or p_success_criteria = '{}'::jsonb then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '성공 기준이 필요합니다.',
      jsonb_build_object('field', 'p_success_criteria')
    );
  end if;

  if p_failure_criteria is null
     or jsonb_typeof(p_failure_criteria) <> 'object'
     or p_failure_criteria = '{}'::jsonb then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '실패 기준이 필요합니다.',
      jsonb_build_object('field', 'p_failure_criteria')
    );
  end if;

  if v_rollback is null or character_length(v_rollback) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '원복할 버전(rollback_version)이 필요합니다.',
      jsonb_build_object('field', 'p_rollback_version')
    );
  end if;

  if p_target_knowledge_id is not null then
    select k.*
      into v_target
      from app_private.knowledge k
     where k.id = p_target_knowledge_id;

    if v_target.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '대상 기억을 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_target_knowledge_id')
      );
    end if;

    if p_entity.role = 'agent' and v_target.truth_state = 'user_directive' then
      return app_private.json_response(
        false,
        'POLICY_PROTECTED',
        '사용자 지시 변경은 관리자만 제안할 수 있습니다.',
        jsonb_build_object('reason', 'USER_DIRECTIVE_PROTECTED')
      );
    end if;

    if p_entity.role = 'agent'
       and v_target.agent_id is not null
       and v_target.agent_id <> p_entity.id then
      return app_private.json_response(
        false,
        'FORBIDDEN',
        '다른 실행자의 기억을 학습 제안 대상으로 쓸 수 없습니다.',
        jsonb_build_object('reason', 'AGENT_SCOPE_FORBIDDEN')
      );
    end if;

    -- A change to an approved user directive is never a low-risk automatic
    -- promotion, whatever the submitter declared.
    if v_target.truth_state = 'user_directive' then
      v_declared_risk := v_risk;
      v_risk := 'user_goal';
    end if;
  end if;

  if p_proposed_body_md is not null and character_length(p_proposed_body_md) > 32768 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '제안 본문은 32KiB 이하여야 합니다.',
      jsonb_build_object('field', 'p_proposed_body_md')
    );
  end if;

  if p_target_entity_id is not null
     and not exists (select 1 from app_private.entities e where e.id = p_target_entity_id) then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '대상 엔티티를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_target_entity_id')
    );
  end if;

  insert into app_private.learning_proposals (
    kind, title, rationale, risk_class, target_entity_id, target_knowledge_id,
    proposed_body_md, baseline, sample, success_criteria, failure_criteria,
    rollback_version, rollback_knowledge_id, proposed_by, meta
  )
  values (
    v_kind, v_title, v_rationale, v_risk, p_target_entity_id, p_target_knowledge_id,
    p_proposed_body_md, p_baseline, p_sample, p_success_criteria, p_failure_criteria,
    v_rollback, p_rollback_knowledge_id, p_entity.id,
    case when v_declared_risk is null then '{}'::jsonb
         else jsonb_build_object('declaredRiskClass', v_declared_risk, 'riskAdjusted', true) end
  )
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'learning_proposal.submitted',
    'learning_proposal',
    v_row.id,
    jsonb_build_object(
      'kind', v_row.kind,
      'riskClass', v_row.risk_class,
      'autoPromotable', app_private.learning_risk_auto_promotable(v_row.risk_class),
      'minSampleSize', v_min_sample,
      'rollbackVersion', v_row.rollback_version
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '학습 제안을 등록했습니다.',
    jsonb_build_object(
      'proposal', app_private.learning_proposal_json(v_row),
      'freeze', app_private.learning_freeze_state()
    )
  );
end;
$$;

create or replace function public.v1_submit_learning_proposal(
  p_kind text,
  p_title text,
  p_rationale text,
  p_risk_class text,
  p_baseline jsonb,
  p_sample jsonb,
  p_success_criteria jsonb,
  p_failure_criteria jsonb,
  p_rollback_version text,
  p_target_knowledge_id uuid default null,
  p_proposed_body_md text default null,
  p_rollback_knowledge_id uuid default null,
  p_target_entity_id uuid default null,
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
      'v1_submit_learning_proposal',
      jsonb_build_object(
        'kind', p_kind,
        'title', left(coalesce(p_title, ''), 200),
        'riskClass', p_risk_class,
        'baseline', p_baseline,
        'sample', p_sample,
        'rollbackVersion', p_rollback_version,
        'targetKnowledgeId', p_target_knowledge_id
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

  v_response := app_private.submit_learning_proposal_impl(
    v_entity, p_kind, p_title, p_rationale, p_risk_class, p_baseline, p_sample,
    p_success_criteria, p_failure_criteria, p_rollback_version, p_target_knowledge_id,
    p_proposed_body_md, p_rollback_knowledge_id, p_target_entity_id
  );

  if p_request_id is not null and (v_response ->> 'ok')::boolean then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. v1_evaluate_learning_proposal — sample, metrics, freeze and promotion
-- ---------------------------------------------------------------------------
create or replace function app_private.evaluate_learning_proposal_impl(
  p_entity app_private.entities,
  p_proposal_id uuid,
  p_sample_size integer,
  p_metrics jsonb,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposal app_private.learning_proposals;
  v_freeze jsonb;
  v_required integer;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_metric jsonb;
  v_name text;
  v_baseline numeric;
  v_candidate numeric;
  v_higher boolean;
  v_tolerance numeric;
  v_regression jsonb := '[]'::jsonb;
  v_regressed boolean := false;
  v_promoted boolean := false;
  v_applied uuid;
  v_restored uuid;
  v_state text;
  v_outcome text;
  v_auto_ok boolean;
  v_self_review boolean := false;
  v_report_id uuid;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '관리자와 실행자만 학습 제안을 평가할 수 있습니다.');
  end if;

  if p_proposal_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '제안 ID가 필요합니다.',
      jsonb_build_object('field', 'p_proposal_id')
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

  if p_metrics is null or jsonb_typeof(p_metrics) <> 'array' or jsonb_array_length(p_metrics) = 0 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '비교 지표(metrics)가 필요합니다.',
      jsonb_build_object('field', 'p_metrics')
    );
  end if;

  select l.*
    into v_proposal
    from app_private.learning_proposals l
   where l.id = p_proposal_id
   for update;

  if v_proposal.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '학습 제안을 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_proposal_id')
    );
  end if;

  if v_proposal.state = 'rolled_back' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 원복된 제안입니다. 새 제안으로 다시 시도하세요.',
      jsonb_build_object('reason', 'ALREADY_ROLLED_BACK', 'state', v_proposal.state)
    );
  end if;

  if p_entity.role = 'agent' and v_proposal.proposed_by <> p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '다른 실행자가 올린 학습 제안은 관리자만 평가할 수 있습니다.',
      jsonb_build_object('reason', 'PROPOSAL_NOT_YOURS')
    );
  end if;

  v_freeze := app_private.learning_freeze_state();

  if (v_freeze ->> 'frozen')::boolean then
    return app_private.json_response(
      false,
      'EXPERIMENT_FROZEN',
      '운영 실험 동결 기간입니다. 동결이 끝난 뒤 평가와 승격을 다시 시도하세요.',
      jsonb_build_object(
        'reason', 'EXPERIMENT_FROZEN',
        'freeze', v_freeze
      )
    );
  end if;

  v_required := coalesce((v_proposal.sample ->> 'minSampleSize')::integer, 0);

  if p_sample_size is null or p_sample_size < v_required then
    update app_private.learning_proposals l
       set state = case when l.state = 'proposed' then 'evaluating' else l.state end,
           sample_size = coalesce(p_sample_size, l.sample_size),
           metrics = p_metrics,
           evaluated_at = now(),
           version = l.version + 1
     where l.id = v_proposal.id;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload, severity)
    values (
      p_entity.id,
      'learning_proposal.insufficient_sample',
      'learning_proposal',
      v_proposal.id,
      jsonb_build_object('required', v_required, 'actual', p_sample_size, 'note', v_note),
      'warning'
    );

    return app_private.json_response(
      false,
      'INSUFFICIENT_SAMPLE',
      '검증 표본이 최소 기준에 모자라 아직 승격하지 않습니다.',
      jsonb_build_object(
        'reason', 'INSUFFICIENT_SAMPLE',
        'requiredSampleSize', v_required,
        'actualSampleSize', p_sample_size,
        'state', case when v_proposal.state = 'proposed' then 'evaluating' else v_proposal.state end
      )
    );
  end if;

  -- Validate and compare every metric. A metric without both numbers is a
  -- validation error: an unmeasured comparison cannot pass.
  for v_metric in select value from jsonb_array_elements(p_metrics) loop
    v_name := nullif(btrim(coalesce(v_metric ->> 'name', '')), '');
    if v_name is null
       or jsonb_typeof(v_metric -> 'baseline') is distinct from 'number'
       or jsonb_typeof(v_metric -> 'candidate') is distinct from 'number' then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '각 지표에는 name·baseline·candidate 숫자가 필요합니다.',
        jsonb_build_object('field', 'p_metrics', 'metric', v_metric)
      );
    end if;

    v_baseline := (v_metric ->> 'baseline')::numeric;
    v_candidate := (v_metric ->> 'candidate')::numeric;
    v_higher := coalesce((v_metric ->> 'higherIsBetter')::boolean, true);
    v_tolerance := coalesce((v_metric ->> 'tolerance')::numeric, 0);

    if (v_higher and v_candidate < v_baseline - v_tolerance)
       or (not v_higher and v_candidate > v_baseline + v_tolerance) then
      v_regressed := true;
      v_regression := v_regression || jsonb_build_array(
        jsonb_build_object(
          'name', v_name,
          'baseline', v_baseline,
          'candidate', v_candidate,
          'tolerance', v_tolerance,
          'higherIsBetter', v_higher
        )
      );
    end if;
  end loop;

  if v_regressed then
    v_restored := null;

    if v_proposal.state = 'promoted' then
      v_restored := app_private.rollback_applied_knowledge(v_proposal.applied_knowledge_id);
      v_state := 'rolled_back';
    else
      v_state := 'rejected';
    end if;

    update app_private.learning_proposals l
       set state = v_state,
           sample_size = p_sample_size,
           metrics = p_metrics,
           failure_reason = coalesce(
             v_note,
             '회귀 실패: ' || (select string_agg(m ->> 'name', ', ') from jsonb_array_elements(v_regression) m)
           ),
           decided_by = p_entity.id,
           evaluated_at = now(),
           promoted_at = case when v_state = 'rolled_back' then l.promoted_at else null end,
           rolled_back_at = case when v_state = 'rolled_back' then now() else l.rolled_back_at end,
           applied_knowledge_id = case when v_state = 'rolled_back' then l.applied_knowledge_id else null end,
           version = l.version + 1
     where l.id = v_proposal.id
    returning * into v_proposal;

    insert into app_private.reports (author_entity_id, kind, status, summary, body)
    values (
      p_entity.id,
      'evaluation',
      'submitted',
      left('학습 제안 회귀: ' || v_proposal.title, 4000),
      jsonb_build_object(
        'proposalId', v_proposal.id,
        'outcome', 'regression',
        'state', v_state,
        'sampleSize', p_sample_size,
        'regressions', v_regression,
        'restoredKnowledgeId', v_restored,
        'note', v_note
      )
    )
    returning id into v_report_id;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload, severity)
    values (
      p_entity.id,
      'learning_proposal.regressed',
      'learning_proposal',
      v_proposal.id,
      jsonb_build_object(
        'state', v_state,
        'regressions', v_regression,
        'restoredKnowledgeId', v_restored,
        'reportId', v_report_id
      ),
      'warning'
    );

    return app_private.json_response(
      false,
      'REGRESSION',
      case when v_state = 'rolled_back'
           then '회귀가 확인되어 이전 버전으로 원복했습니다.'
           else '회귀가 확인되어 제안을 채택하지 않습니다.' end,
      jsonb_build_object(
        'reason', 'REGRESSION',
        'proposal', app_private.learning_proposal_json(v_proposal),
        'regressions', v_regression,
        'restoredKnowledgeId', v_restored,
        'reportId', v_report_id
      )
    );
  end if;

  v_auto_ok := app_private.learning_risk_auto_promotable(v_proposal.risk_class);

  if v_auto_ok and p_entity.role = 'agent' and v_proposal.proposed_by = p_entity.id then
    v_self_review := true;
  end if;

  if v_auto_ok and not v_self_review then
    v_applied := app_private.promote_knowledge_for_proposal(v_proposal, p_entity);
    v_promoted := true;
    v_state := 'promoted';
    v_outcome := 'promoted';
  elsif not v_auto_ok and p_entity.role = 'admin' then
    v_applied := app_private.promote_knowledge_for_proposal(v_proposal, p_entity);
    v_promoted := true;
    v_state := 'promoted';
    v_outcome := 'promoted_with_approval';
  else
    v_state := 'evaluating';
    v_outcome := 'manual_approval_required';
  end if;

  update app_private.learning_proposals l
     set state = v_state,
         sample_size = p_sample_size,
         metrics = p_metrics,
         decided_by = case when v_promoted then p_entity.id else l.decided_by end,
         evaluated_at = now(),
         promoted_at = case when v_promoted then now() else l.promoted_at end,
         applied_knowledge_id = case when v_promoted then v_applied else l.applied_knowledge_id end,
         failure_reason = null,
         version = l.version + 1
   where l.id = v_proposal.id
  returning * into v_proposal;

  insert into app_private.reports (author_entity_id, kind, status, summary, body)
  values (
    p_entity.id,
    'evaluation',
    'submitted',
    left('학습 제안 평가: ' || v_proposal.title, 4000),
    jsonb_build_object(
      'proposalId', v_proposal.id,
      'outcome', v_outcome,
      'state', v_state,
      'sampleSize', p_sample_size,
      'metrics', p_metrics,
      'appliedKnowledgeId', v_applied,
      'autoPromotable', v_auto_ok,
      'note', v_note
    )
  )
  returning id into v_report_id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload, severity)
  values (
    p_entity.id,
    'learning_proposal.evaluated',
    'learning_proposal',
    v_proposal.id,
    jsonb_build_object(
      'state', v_state,
      'outcome', v_outcome,
      'riskClass', v_proposal.risk_class,
      'autoPromotable', v_auto_ok,
      'selfReview', v_self_review,
      'appliedKnowledgeId', v_applied,
      'reportId', v_report_id
    ),
    case when v_promoted then 'info' else 'warning' end
  );

  return app_private.json_response(
    v_promoted,
    case when v_promoted then 'OK' else 'MANUAL_APPROVAL_REQUIRED' end,
    case
      when v_promoted then '검증 기준을 통과해 제안을 승격했습니다.'
      when v_self_review then '자가 검토만으로는 승격하지 않습니다. 관리자나 다른 실행자의 평가가 필요합니다.'
      else '위험 분류상 자동 승격할 수 없습니다. 관리자 승인이 필요합니다.'
    end,
    jsonb_build_object(
      'outcome', v_outcome,
      'proposal', app_private.learning_proposal_json(v_proposal),
      'autoPromotable', v_auto_ok,
      'selfReview', v_self_review,
      'appliedKnowledgeId', v_applied,
      'reportId', v_report_id
    )
  );
end;
$$;

create or replace function public.v1_evaluate_learning_proposal(
  p_proposal_id uuid,
  p_sample_size integer,
  p_metrics jsonb,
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
      'v1_evaluate_learning_proposal',
      jsonb_build_object(
        'proposalId', p_proposal_id,
        'sampleSize', p_sample_size,
        'metrics', p_metrics,
        'note', left(coalesce(p_note, ''), 2000)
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

  v_response := app_private.evaluate_learning_proposal_impl(
    v_entity, p_proposal_id, p_sample_size, p_metrics, p_note
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_rollback_learning_proposal(
  p_proposal_id uuid,
  p_reason text,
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
  v_proposal app_private.learning_proposals;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_restored uuid;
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
      'v1_rollback_learning_proposal',
      jsonb_build_object('proposalId', p_proposal_id, 'reason', left(coalesce(p_reason, ''), 2000))::text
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

  if v_entity.role <> 'admin' then
    v_response := app_private.json_response(false, 'FORBIDDEN', '관리자만 학습 제안을 원복할 수 있습니다.');
  elsif p_proposal_id is null then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '제안 ID가 필요합니다.',
      jsonb_build_object('field', 'p_proposal_id')
    );
  elsif v_reason is null or character_length(v_reason) > 2000 then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '원복 사유는 1자 이상 2000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_reason')
    );
  else
    select l.*
      into v_proposal
      from app_private.learning_proposals l
     where l.id = p_proposal_id
     for update;

    if v_proposal.id is null then
      v_response := app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '학습 제안을 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_proposal_id')
      );
    elsif v_proposal.state <> 'promoted' then
      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '승격된 제안만 원복할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_PROMOTED', 'state', v_proposal.state)
      );
    else
      v_restored := app_private.rollback_applied_knowledge(v_proposal.applied_knowledge_id);

      update app_private.learning_proposals l
         set state = 'rolled_back',
             failure_reason = v_reason,
             decided_by = v_entity.id,
             rolled_back_at = now(),
             meta = l.meta || jsonb_build_object('rollbackReason', v_reason, 'restoredKnowledgeId', v_restored),
             version = l.version + 1
       where l.id = v_proposal.id
      returning * into v_proposal;

      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload, severity)
      values (
        v_entity.id,
        'learning_proposal.rolled_back',
        'learning_proposal',
        v_proposal.id,
        jsonb_build_object(
          'reason', v_reason,
          'appliedKnowledgeId', v_proposal.applied_knowledge_id,
          'restoredKnowledgeId', v_restored,
          'rollbackVersion', v_proposal.rollback_version
        ),
        'warning'
      );

      v_response := app_private.json_response(
        true,
        'OK',
        '학습 제안을 원복하고 이전 버전을 되돌렸습니다.',
        jsonb_build_object(
          'proposal', app_private.learning_proposal_json(v_proposal),
          'restoredKnowledgeId', v_restored
        )
      );
    end if;
  end if;

  if p_request_id is not null and (v_response ->> 'ok')::boolean then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_list_learning_proposals(
  p_state text default null,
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
  v_state text := nullif(btrim(coalesce(p_state, '')), '');
  v_limit integer;
  v_rows jsonb;
  v_count integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_state is not null
     and v_state not in ('proposed', 'evaluating', 'promoted', 'rejected', 'rolled_back') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 상태입니다.',
      jsonb_build_object('field', 'p_state')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb), count(*)::integer
    into v_rows, v_count
    from (
      select app_private.learning_proposal_json(l) as item, l.created_at
        from app_private.learning_proposals l
       where (p_state is null or l.state = v_state)
         and (v_entity.role = 'admin' or l.proposed_by = v_entity.id)
       order by l.created_at desc
       limit v_limit
    ) proposals;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'proposals', v_rows,
      'count', v_count,
      'freeze', app_private.learning_freeze_state()
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. Performance evaluations (§8.4, T28)
-- ---------------------------------------------------------------------------
create or replace function app_private.evaluation_weights()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'accuracy', 25,
    'goal_contribution', 25,
    'leverage', 20,
    'success_rate', 10,
    'free_resource_efficiency', 10,
    'user_time_saved', 10
  );
$$;

create or replace function app_private.evaluation_label(p_key text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_key
    when 'accuracy' then '업무 정확성·품질'
    when 'goal_contribution' then '목표 기여도'
    when 'leverage' then '활용 가치'
    when 'success_rate' then '실행 성공률'
    when 'free_resource_efficiency' then '무료 자원 효율'
    when 'user_time_saved' then '사용자 시간 절감'
    else p_key
  end;
$$;

create or replace function app_private.evaluation_json(p_row app_private.evaluations)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'subjectAgentId', p_row.subject_agent_id,
    'subjectName', (select e.name from app_private.entities e where e.id = p_row.subject_agent_id),
    'evaluatorEntityId', p_row.evaluator_entity_id,
    'evaluatorName', (select e.name from app_private.entities e where e.id = p_row.evaluator_entity_id),
    'periodStart', p_row.period_start,
    'periodEnd', p_row.period_end,
    'items', p_row.items,
    'totalScore', p_row.total_score,
    'maxScore', 100,
    'measuredWeight', p_row.measured_weight,
    'coverage', p_row.coverage,
    'sampleSize', p_row.sample_size,
    'evidence', p_row.evidence,
    'note', p_row.note,
    'version', p_row.version,
    'createdAt', p_row.created_at
  );
$$;

create or replace function app_private.record_evaluation_impl(
  p_entity app_private.entities,
  p_subject_agent_id uuid,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_items jsonb,
  p_sample_size integer,
  p_evidence jsonb,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_weights jsonb := app_private.evaluation_weights();
  v_subject app_private.entities;
  v_key text;
  v_weight integer;
  v_item jsonb;
  v_measurement text;
  v_score numeric;
  v_items jsonb := '[]'::jsonb;
  v_total numeric := 0;
  v_measured integer := 0;
  v_any_measured boolean := false;
  v_distinct integer;
  v_row app_private.evaluations;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '평가는 관리자(사용자)만 기록할 수 있습니다.');
  end if;

  if p_subject_agent_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '평가 대상 에이전트가 필요합니다.',
      jsonb_build_object('field', 'p_subject_agent_id')
    );
  end if;

  select e.*
    into v_subject
    from app_private.entities e
   where e.id = p_subject_agent_id
     and e.kind = 'agent';

  if v_subject.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '평가 대상 에이전트를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_subject_agent_id')
    );
  end if;

  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '평가 기간은 시작보다 종료가 뒤여야 합니다.',
      jsonb_build_object('field', 'p_period_end')
    );
  end if;

  if p_sample_size is not null and p_sample_size < 0 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '표본 수는 0 이상이어야 합니다.',
      jsonb_build_object('field', 'p_sample_size')
    );
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '평가 항목 배열이 필요합니다.',
      jsonb_build_object('field', 'p_items')
    );
  end if;

  if jsonb_array_length(p_items) <> 6 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '기본 배점 6개 항목을 모두 제출해야 합니다.',
      jsonb_build_object('field', 'p_items', 'expected', v_weights)
    );
  end if;

  select count(distinct value ->> 'key')::integer
    into v_distinct
    from jsonb_array_elements(p_items);

  if v_distinct <> 6 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '평가 항목 키가 중복되었거나 빠졌습니다.',
      jsonb_build_object('field', 'p_items')
    );
  end if;

  if p_evidence is not null and jsonb_typeof(p_evidence) <> 'array' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '근거는 배열이어야 합니다.',
      jsonb_build_object('field', 'p_evidence')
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

  for v_key, v_weight in select key, (value)::integer from jsonb_each_text(v_weights) loop
    select e.value
      into v_item
      from jsonb_array_elements(p_items) e
     where e.value ->> 'key' = v_key
     limit 1;

    if v_item is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '기본 배점 항목이 빠졌습니다: ' || v_key,
        jsonb_build_object('field', 'p_items', 'missing', v_key)
      );
    end if;

    v_measurement := coalesce(nullif(btrim(coalesce(v_item ->> 'measurement', '')), ''), 'unmeasured');

    if v_measurement not in ('measured', 'estimated', 'unmeasured') then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '측정 구분은 measured·estimated·unmeasured 중 하나여야 합니다.',
        jsonb_build_object('field', 'p_items', 'item', v_key)
      );
    end if;

    if v_measurement = 'unmeasured' then
      -- §8.4: an unmeasured item must never be recorded as 0 or as full marks.
      if jsonb_typeof(v_item -> 'score') = 'number' then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '미확인 항목에는 점수를 넣을 수 없습니다. 미측정으로 남겨야 합니다.',
          jsonb_build_object('field', 'p_items', 'item', v_key, 'reason', 'UNMEASURED_SCORE')
        );
      end if;

      v_score := null;
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', v_key,
          'label', app_private.evaluation_label(v_key),
          'weight', v_weight,
          'score', null,
          'measurement', 'unmeasured',
          'evidence', coalesce(v_item -> 'evidence', 'null'::jsonb)
        )
      );
    else
      if jsonb_typeof(v_item -> 'score') is distinct from 'number' then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '측정·추정 항목에는 점수가 필요합니다.',
          jsonb_build_object('field', 'p_items', 'item', v_key, 'reason', 'SCORE_REQUIRED')
        );
      end if;

      v_score := (v_item ->> 'score')::numeric;

      if v_score < 0 or v_score > v_weight then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '항목 점수는 0~배점 사이여야 합니다.',
          jsonb_build_object('field', 'p_items', 'item', v_key, 'weight', v_weight)
        );
      end if;

      v_total := v_total + v_score;
      v_measured := v_measured + v_weight;
      v_any_measured := true;
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', v_key,
          'label', app_private.evaluation_label(v_key),
          'weight', v_weight,
          'score', v_score,
          'measurement', v_measurement,
          'evidence', coalesce(v_item -> 'evidence', 'null'::jsonb)
        )
      );
    end if;
  end loop;

  insert into app_private.evaluations (
    subject_agent_id, evaluator_entity_id, period_start, period_end, items,
    total_score, measured_weight, coverage, sample_size, evidence, note
  )
  values (
    v_subject.id,
    p_entity.id,
    p_period_start,
    p_period_end,
    v_items,
    case when v_any_measured then round(v_total, 2) else null end,
    v_measured,
    round(v_measured::numeric / 100, 3),
    p_sample_size,
    coalesce(p_evidence, '[]'::jsonb),
    v_note
  )
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'evaluation.recorded',
    'evaluation',
    v_row.id,
    jsonb_build_object(
      'subjectAgentId', v_subject.id,
      'totalScore', v_row.total_score,
      'measuredWeight', v_row.measured_weight,
      'coverage', v_row.coverage,
      'sampleSize', v_row.sample_size
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '성과 평가를 기록했습니다.',
    jsonb_build_object('evaluation', app_private.evaluation_json(v_row))
  );
end;
$$;

create or replace function public.v1_record_evaluation(
  p_subject_agent_id uuid,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_items jsonb,
  p_sample_size integer default null,
  p_evidence jsonb default '[]'::jsonb,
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
      'v1_record_evaluation',
      jsonb_build_object(
        'subjectAgentId', p_subject_agent_id,
        'periodStart', p_period_start,
        'periodEnd', p_period_end,
        'items', p_items,
        'sampleSize', p_sample_size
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

  v_response := app_private.record_evaluation_impl(
    v_entity, p_subject_agent_id, p_period_start, p_period_end, p_items, p_sample_size, p_evidence, p_note
  );

  if p_request_id is not null and (v_response ->> 'ok')::boolean then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_list_evaluations(
  p_subject_agent_id uuid default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer;
  v_rows jsonb;
  v_count integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 20)));

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb), count(*)::integer
    into v_rows, v_count
    from (
      select app_private.evaluation_json(ev) as item, ev.created_at
        from app_private.evaluations ev
       where (p_subject_agent_id is null or ev.subject_agent_id = p_subject_agent_id)
         and (v_entity.role = 'admin' or ev.subject_agent_id = v_entity.id)
       order by ev.created_at desc
       limit v_limit
    ) evaluations;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'evaluations', v_rows,
      'count', v_count,
      'weights', app_private.evaluation_weights()
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. App registration (§9.1, §9.3, T16)
-- ---------------------------------------------------------------------------
create or replace function app_private.register_app_binding_impl(
  p_entity app_private.entities,
  p_app jsonb,
  p_account jsonb,
  p_binding jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app_name text;
  v_app_handle text;
  v_provider text;
  v_app_url text;
  v_free_policy_url text;
  v_free_checked text;
  v_eos_evidence text;
  v_app app_private.entities;
  v_account_label text;
  v_quota_group text;
  v_reset_rule text;
  v_account app_private.entities;
  v_binding_name text;
  v_agent_id uuid;
  v_agent app_private.entities;
  v_lifecycle text;
  v_mode text;
  v_priority integer;
  v_capabilities text[] := '{}';
  v_schedule_evidence text;
  v_binding app_private.entities;
  v_existing app_private.entities;
  v_created_app boolean := false;
  v_created_account boolean := false;
begin
  if p_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 새 앱과 바인딩을 등록할 수 있습니다.');
  end if;

  if p_app is null or jsonb_typeof(p_app) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '앱 정보(app)가 필요합니다.',
      jsonb_build_object('field', 'p_app')
    );
  end if;

  if p_account is null or jsonb_typeof(p_account) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '계정 정보(account)가 필요합니다.',
      jsonb_build_object('field', 'p_account')
    );
  end if;

  if p_binding is null or jsonb_typeof(p_binding) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '바인딩 정보(binding)가 필요합니다.',
      jsonb_build_object('field', 'p_binding')
    );
  end if;

  v_app_name := nullif(btrim(coalesce(p_app ->> 'name', '')), '');
  v_app_handle := nullif(btrim(coalesce(p_app ->> 'handle', '')), '');
  v_provider := nullif(btrim(coalesce(p_app ->> 'provider', '')), '');
  v_app_url := nullif(btrim(coalesce(p_app ->> 'url', '')), '');
  v_free_policy_url := nullif(btrim(coalesce(p_app ->> 'freePolicyUrl', '')), '');
  v_free_checked := nullif(btrim(coalesce(p_app ->> 'freePolicyCheckedAt', '')), '');
  v_eos_evidence := nullif(btrim(coalesce(p_app ->> 'eosEvidence', '')), '');

  if v_app_name is null or character_length(v_app_name) > 120 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '앱 이름은 1자 이상 120자 이하여야 합니다.',
      jsonb_build_object('field', 'p_app.name')
    );
  end if;

  if v_app_handle is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '앱의 안정 식별자(handle)가 필요합니다.',
      jsonb_build_object('field', 'p_app.handle')
    );
  end if;

  if v_app_handle !~ '^[a-z0-9][a-z0-9_-]{1,31}$' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'handle은 소문자·숫자·-·_ 2~32자입니다.',
      jsonb_build_object('field', 'p_app.handle')
    );
  end if;

  if v_free_checked is not null and v_free_checked !~ '^\d{4}-\d{2}-\d{2}$' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '무료 정책 확인일은 YYYY-MM-DD 형식이어야 합니다.',
      jsonb_build_object('field', 'p_app.freePolicyCheckedAt')
    );
  end if;

  v_account_label := nullif(btrim(coalesce(p_account ->> 'label', '')), '');
  v_quota_group := nullif(btrim(coalesce(p_account ->> 'quotaGroup', '')), '');
  v_reset_rule := nullif(btrim(coalesce(p_account ->> 'resetRule', '')), '');

  if v_account_label is null or character_length(v_account_label) > 120 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '계정 label은 1자 이상 120자 이하여야 합니다.',
      jsonb_build_object('field', 'p_account.label')
    );
  end if;

  v_binding_name := nullif(btrim(coalesce(p_binding ->> 'name', '')), '');
  v_lifecycle := coalesce(nullif(btrim(coalesce(p_binding ->> 'lifecycle', '')), ''), 'candidate');
  v_mode := coalesce(nullif(btrim(coalesce(p_binding ->> 'mode', '')), ''), 'web_pull');
  v_priority := case when jsonb_typeof(p_binding -> 'priority') = 'number'
                     then (p_binding ->> 'priority')::integer else 50 end;
  v_schedule_evidence := nullif(btrim(coalesce(p_binding ->> 'scheduleEvidence', '')), '');

  if jsonb_typeof(p_binding -> 'agentId') is distinct from 'string'
     or nullif(btrim(p_binding ->> 'agentId'), '') is null
     or (p_binding ->> 'agentId') !~
        '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '바인딩할 에이전트(agentId)가 필요합니다.',
      jsonb_build_object('field', 'p_binding.agentId')
    );
  end if;

  v_agent_id := (p_binding ->> 'agentId')::uuid;

  select e.*
    into v_agent
    from app_private.entities e
   where e.id = v_agent_id
     and e.kind = 'agent'
     and e.status = 'active';

  if v_agent.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '활성 상태인 에이전트를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_binding.agentId')
    );
  end if;

  if v_lifecycle not in ('candidate', 'probation') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '신규 바인딩은 candidate 또는 probation으로만 등록합니다.',
      jsonb_build_object('field', 'p_binding.lifecycle')
    );
  end if;

  if v_mode not in ('web_pull', 'scheduled', 'manual', 'api') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '연결 방식(mode)이 올바르지 않습니다.',
      jsonb_build_object('field', 'p_binding.mode')
    );
  end if;

  if v_priority < 0 or v_priority > 100 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '우선순위는 0~100 사이여야 합니다.',
      jsonb_build_object('field', 'p_binding.priority')
    );
  end if;

  if p_binding ? 'capabilities' and jsonb_typeof(p_binding -> 'capabilities') = 'array' then
    select coalesce(array_agg(value), '{}')
      into v_capabilities
      from jsonb_array_elements_text(p_binding -> 'capabilities');

    if cardinality(v_capabilities) > 12 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '능력은 12개 이하여야 합니다.',
        jsonb_build_object('field', 'p_binding.capabilities')
      );
    end if;
  end if;

  if v_schedule_evidence is not null and character_length(v_schedule_evidence) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '예약 증거는 200자 이하여야 합니다.',
      jsonb_build_object('field', 'p_binding.scheduleEvidence')
    );
  end if;

  -- Refuse a duplicate binding before touching app/account rows, so a failed
  -- registration leaves no partial metadata update behind.
  select b.*
    into v_existing
    from app_private.entities b
    join app_private.entities acc
      on acc.id = b.app_account_id
     and acc.kind = 'app_account'
     and acc.name = v_account_label
    join app_private.entities app
      on app.id = acc.app_id
     and app.kind = 'app'
     and (app.handle = v_app_handle or app.name = v_app_name)
   where b.kind = 'binding'
     and b.agent_id = v_agent.id
   limit 1;

  if v_existing.id is not null then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이 에이전트와 계정의 바인딩이 이미 있습니다.',
      jsonb_build_object(
        'reason', 'BINDING_EXISTS',
        'bindingId', v_existing.id,
        'lifecycle', v_existing.lifecycle
      )
    );
  end if;

  -- Reuse an existing registry row instead of duplicating the app (§4.2).
  select e.*
    into v_app
    from app_private.entities e
   where e.kind = 'app'
     and (e.handle = v_app_handle or e.name = v_app_name)
   order by (e.handle = v_app_handle) desc, e.created_at asc
   limit 1;

  if v_app.id is null then
    insert into app_private.entities (kind, name, handle, role, meta)
    values (
      'app',
      v_app_name,
      v_app_handle,
      'viewer',
      jsonb_build_object(
        'provider', v_provider,
        'url', v_app_url,
        'freePolicyUrl', v_free_policy_url,
        'freePolicyCheckedAt', v_free_checked,
        'eosEvidence', v_eos_evidence,
        'registeredAt', now(),
        'registeredBy', p_entity.id
      )
    )
    returning * into v_app;
    v_created_app := true;
  else
    update app_private.entities e
       set meta = e.meta || jsonb_build_object(
                    'provider', coalesce(v_provider, e.meta ->> 'provider'),
                    'url', coalesce(v_app_url, e.meta ->> 'url'),
                    'freePolicyUrl', coalesce(v_free_policy_url, e.meta ->> 'freePolicyUrl'),
                    'freePolicyCheckedAt', coalesce(v_free_checked, e.meta ->> 'freePolicyCheckedAt'),
                    'eosEvidence', coalesce(v_eos_evidence, e.meta ->> 'eosEvidence')
                  ),
           version = e.version + 1
     where e.id = v_app.id
    returning * into v_app;
  end if;

  select e.*
    into v_account
    from app_private.entities e
   where e.kind = 'app_account'
     and e.app_id = v_app.id
     and e.name = v_account_label
   limit 1;

  if v_account.id is null then
    insert into app_private.entities (kind, name, app_id, role, meta)
    values (
      'app_account',
      v_account_label,
      v_app.id,
      'viewer',
      jsonb_build_object(
        'quotaGroup', v_quota_group,
        'resetRule', v_reset_rule,
        'known', p_account -> 'known' = 'true'::jsonb,
        'registeredAt', now(),
        'registeredBy', p_entity.id
      )
    )
    returning * into v_account;
    v_created_account := true;
  else
    update app_private.entities e
       set meta = e.meta || jsonb_build_object(
                    'quotaGroup', coalesce(v_quota_group, e.meta ->> 'quotaGroup'),
                    'resetRule', coalesce(v_reset_rule, e.meta ->> 'resetRule'),
                    'known', case when jsonb_typeof(p_account -> 'known') = 'boolean'
                                  then p_account -> 'known'
                                  else coalesce(e.meta -> 'known', 'false'::jsonb) end
                  ),
           version = e.version + 1
     where e.id = v_account.id
    returning * into v_account;
  end if;

  select b.*
    into v_existing
    from app_private.entities b
   where b.kind = 'binding'
     and b.agent_id = v_agent.id
     and b.app_account_id = v_account.id
   limit 1;

  if v_existing.id is not null then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이 에이전트와 계정의 바인딩이 이미 있습니다.',
      jsonb_build_object(
        'reason', 'BINDING_EXISTS',
        'bindingId', v_existing.id,
        'lifecycle', v_existing.lifecycle
      )
    );
  end if;

  insert into app_private.entities (
    kind, name, lifecycle, availability, agent_id, app_id, app_account_id, role, meta
  )
  values (
    'binding',
    coalesce(v_binding_name, v_app_name || ' · ' || v_account_label),
    v_lifecycle,
    'unknown',
    v_agent.id,
    v_app.id,
    v_account.id,
    'viewer',
    jsonb_build_object(
      'mode', v_mode,
      'priority', v_priority,
      'capabilities', to_jsonb(v_capabilities),
      'quotaGroup', v_quota_group,
      'scheduleEvidence', v_schedule_evidence,
      'registeredAt', now(),
      'registeredBy', p_entity.id
    )
  )
  returning * into v_binding;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'app.registered',
    'entity',
    v_app.id,
    jsonb_build_object(
      'app', v_app.name,
      'handle', v_app.handle,
      'created', v_created_app,
      'accountId', v_account.id,
      'accountCreated', v_created_account,
      'bindingId', v_binding.id,
      'lifecycle', v_binding.lifecycle,
      'agentId', v_agent.id,
      'freePolicyUrl', v_free_policy_url,
      'freePolicyCheckedAt', v_free_checked
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '새 앱·계정·바인딩을 등록했습니다. 수습(probation)에서 저위험 업무로 검증한 뒤 active로 올리세요.',
    jsonb_build_object(
      'app', jsonb_build_object(
        'id', v_app.id,
        'name', v_app.name,
        'handle', v_app.handle,
        'meta', v_app.meta,
        'created', v_created_app
      ),
      'account', jsonb_build_object(
        'id', v_account.id,
        'name', v_account.name,
        'created', v_created_account
      ),
      'binding', app_private.binding_json(v_binding),
      'lifecycle', v_binding.lifecycle
    )
  );
end;
$$;

create or replace function public.v1_register_app_binding(
  p_app jsonb,
  p_account jsonb,
  p_binding jsonb,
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
      'v1_register_app_binding',
      jsonb_build_object('app', p_app, 'account', p_account, 'binding', p_binding)::text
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

  v_response := app_private.register_app_binding_impl(v_entity, p_app, p_account, p_binding);

  if p_request_id is not null and (v_response ->> 'ok')::boolean then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_list_agents(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer;
  v_rows jsonb;
  v_count integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 50)));

  select coalesce(jsonb_agg(item order by name), '[]'::jsonb), count(*)::integer
    into v_rows, v_count
    from (
      select jsonb_build_object(
               'id', e.id,
               'name', e.name,
               'handle', e.handle,
               'kind', e.kind,
               'status', e.status
             ) as item,
             e.name
        from app_private.entities e
       where e.kind = 'agent'
         and e.status <> 'archived'
       order by e.name
       limit v_limit
    ) agents;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('agents', v_rows, 'count', v_count)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 14. Privileges
--    public RPCs: authenticated only (never anon); private helpers: nobody.
-- ---------------------------------------------------------------------------
revoke all on function app_private.lifecycle_transition_allowed(text, text) from public;
revoke all on function app_private.lifecycle_transition_allowed(text, text) from anon;
revoke all on function app_private.lifecycle_transition_allowed(text, text) from authenticated;

revoke all on function app_private.entities_binding_lifecycle_guard() from public;
revoke all on function app_private.entities_binding_lifecycle_guard() from anon;
revoke all on function app_private.entities_binding_lifecycle_guard() from authenticated;

revoke all on function app_private.knowledge_scope_rank(text) from public;
revoke all on function app_private.knowledge_scope_rank(text) from anon;
revoke all on function app_private.knowledge_scope_rank(text) from authenticated;

revoke all on function app_private.knowledge_truth_rank(text) from public;
revoke all on function app_private.knowledge_truth_rank(text) from anon;
revoke all on function app_private.knowledge_truth_rank(text) from authenticated;

revoke all on function app_private.knowledge_visible(app_private.entities, app_private.knowledge) from public;
revoke all on function app_private.knowledge_visible(app_private.entities, app_private.knowledge) from anon;
revoke all on function app_private.knowledge_visible(app_private.entities, app_private.knowledge) from authenticated;

revoke all on function app_private.knowledge_json(app_private.knowledge, boolean) from public;
revoke all on function app_private.knowledge_json(app_private.knowledge, boolean) from anon;
revoke all on function app_private.knowledge_json(app_private.knowledge, boolean) from authenticated;

revoke all on function app_private.restore_knowledge_version(app_private.knowledge, app_private.entities) from public;
revoke all on function app_private.restore_knowledge_version(app_private.knowledge, app_private.entities) from anon;
revoke all on function app_private.restore_knowledge_version(app_private.knowledge, app_private.entities) from authenticated;

revoke all on function app_private.propose_knowledge_impl(app_private.entities, text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid) from public;
revoke all on function app_private.propose_knowledge_impl(app_private.entities, text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid) from anon;
revoke all on function app_private.propose_knowledge_impl(app_private.entities, text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid) from authenticated;

revoke all on function app_private.resolve_knowledge_impl(app_private.entities, uuid, text, text, text) from public;
revoke all on function app_private.resolve_knowledge_impl(app_private.entities, uuid, text, text, text) from anon;
revoke all on function app_private.resolve_knowledge_impl(app_private.entities, uuid, text, text, text) from authenticated;

revoke all on function app_private.learning_freeze_state() from public;
revoke all on function app_private.learning_freeze_state() from anon;
revoke all on function app_private.learning_freeze_state() from authenticated;

revoke all on function app_private.learning_risk_auto_promotable(text) from public;
revoke all on function app_private.learning_risk_auto_promotable(text) from anon;
revoke all on function app_private.learning_risk_auto_promotable(text) from authenticated;

revoke all on function app_private.learning_proposal_json(app_private.learning_proposals) from public;
revoke all on function app_private.learning_proposal_json(app_private.learning_proposals) from anon;
revoke all on function app_private.learning_proposal_json(app_private.learning_proposals) from authenticated;

revoke all on function app_private.promote_knowledge_for_proposal(app_private.learning_proposals, app_private.entities) from public;
revoke all on function app_private.promote_knowledge_for_proposal(app_private.learning_proposals, app_private.entities) from anon;
revoke all on function app_private.promote_knowledge_for_proposal(app_private.learning_proposals, app_private.entities) from authenticated;

revoke all on function app_private.rollback_applied_knowledge(uuid) from public;
revoke all on function app_private.rollback_applied_knowledge(uuid) from anon;
revoke all on function app_private.rollback_applied_knowledge(uuid) from authenticated;

revoke all on function app_private.submit_learning_proposal_impl(app_private.entities, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid) from public;
revoke all on function app_private.submit_learning_proposal_impl(app_private.entities, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid) from anon;
revoke all on function app_private.submit_learning_proposal_impl(app_private.entities, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid) from authenticated;

revoke all on function app_private.evaluate_learning_proposal_impl(app_private.entities, uuid, integer, jsonb, text) from public;
revoke all on function app_private.evaluate_learning_proposal_impl(app_private.entities, uuid, integer, jsonb, text) from anon;
revoke all on function app_private.evaluate_learning_proposal_impl(app_private.entities, uuid, integer, jsonb, text) from authenticated;

revoke all on function app_private.evaluation_weights() from public;
revoke all on function app_private.evaluation_weights() from anon;
revoke all on function app_private.evaluation_weights() from authenticated;

revoke all on function app_private.evaluation_label(text) from public;
revoke all on function app_private.evaluation_label(text) from anon;
revoke all on function app_private.evaluation_label(text) from authenticated;

revoke all on function app_private.evaluation_json(app_private.evaluations) from public;
revoke all on function app_private.evaluation_json(app_private.evaluations) from anon;
revoke all on function app_private.evaluation_json(app_private.evaluations) from authenticated;

revoke all on function app_private.record_evaluation_impl(app_private.entities, uuid, timestamptz, timestamptz, jsonb, integer, jsonb, text) from public;
revoke all on function app_private.record_evaluation_impl(app_private.entities, uuid, timestamptz, timestamptz, jsonb, integer, jsonb, text) from anon;
revoke all on function app_private.record_evaluation_impl(app_private.entities, uuid, timestamptz, timestamptz, jsonb, integer, jsonb, text) from authenticated;

revoke all on function app_private.register_app_binding_impl(app_private.entities, jsonb, jsonb, jsonb) from public;
revoke all on function app_private.register_app_binding_impl(app_private.entities, jsonb, jsonb, jsonb) from anon;
revoke all on function app_private.register_app_binding_impl(app_private.entities, jsonb, jsonb, jsonb) from authenticated;

revoke all on function public.v1_search_knowledge(text[], text, text[], boolean, integer, integer, integer, uuid, uuid) from public;
revoke all on function public.v1_search_knowledge(text[], text, text[], boolean, integer, integer, integer, uuid, uuid) from anon;
grant execute on function public.v1_search_knowledge(text[], text, text[], boolean, integer, integer, integer, uuid, uuid) to authenticated;

revoke all on function public.v1_propose_knowledge(text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, uuid) from public;
revoke all on function public.v1_propose_knowledge(text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, uuid) from anon;
grant execute on function public.v1_propose_knowledge(text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, uuid) to authenticated;

revoke all on function public.v1_resolve_knowledge(uuid, text, text, text, uuid) from public;
revoke all on function public.v1_resolve_knowledge(uuid, text, text, text, uuid) from anon;
grant execute on function public.v1_resolve_knowledge(uuid, text, text, text, uuid) to authenticated;

revoke all on function public.v1_list_knowledge_versions(text, text, uuid, integer) from public;
revoke all on function public.v1_list_knowledge_versions(text, text, uuid, integer) from anon;
grant execute on function public.v1_list_knowledge_versions(text, text, uuid, integer) to authenticated;

revoke all on function public.v1_list_knowledge_conflicts(integer) from public;
revoke all on function public.v1_list_knowledge_conflicts(integer) from anon;
grant execute on function public.v1_list_knowledge_conflicts(integer) to authenticated;

revoke all on function public.v1_submit_learning_proposal(text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid, uuid) from public;
revoke all on function public.v1_submit_learning_proposal(text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid, uuid) from anon;
grant execute on function public.v1_submit_learning_proposal(text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid, uuid) to authenticated;

revoke all on function public.v1_evaluate_learning_proposal(uuid, integer, jsonb, text, uuid) from public;
revoke all on function public.v1_evaluate_learning_proposal(uuid, integer, jsonb, text, uuid) from anon;
grant execute on function public.v1_evaluate_learning_proposal(uuid, integer, jsonb, text, uuid) to authenticated;

revoke all on function public.v1_rollback_learning_proposal(uuid, text, uuid) from public;
revoke all on function public.v1_rollback_learning_proposal(uuid, text, uuid) from anon;
grant execute on function public.v1_rollback_learning_proposal(uuid, text, uuid) to authenticated;

revoke all on function public.v1_list_learning_proposals(text, integer) from public;
revoke all on function public.v1_list_learning_proposals(text, integer) from anon;
grant execute on function public.v1_list_learning_proposals(text, integer) to authenticated;

revoke all on function public.v1_record_evaluation(uuid, TIMESTAMPTZ, TIMESTAMPTZ, jsonb, integer, jsonb, text, uuid) from public;
revoke all on function public.v1_record_evaluation(uuid, TIMESTAMPTZ, TIMESTAMPTZ, jsonb, integer, jsonb, text, uuid) from anon;
grant execute on function public.v1_record_evaluation(uuid, TIMESTAMPTZ, TIMESTAMPTZ, jsonb, integer, jsonb, text, uuid) to authenticated;

revoke all on function public.v1_list_evaluations(uuid, integer) from public;
revoke all on function public.v1_list_evaluations(uuid, integer) from anon;
grant execute on function public.v1_list_evaluations(uuid, integer) to authenticated;

revoke all on function public.v1_register_app_binding(jsonb, jsonb, jsonb, uuid) from public;
revoke all on function public.v1_register_app_binding(jsonb, jsonb, jsonb, uuid) from anon;
grant execute on function public.v1_register_app_binding(jsonb, jsonb, jsonb, uuid) to authenticated;

revoke all on function public.v1_list_agents(integer) from public;
revoke all on function public.v1_list_agents(integer) from anon;
grant execute on function public.v1_list_agents(integer) to authenticated;

commit;
