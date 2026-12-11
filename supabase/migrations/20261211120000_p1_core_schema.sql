-- AURORA — P1 core schema (MASTER_SPEC.md §4, §11)
--
-- Six user work tables live in the private schema `app_private`:
--   entities · tasks · knowledge · reports · events · policies
--
-- Design rules enforced here:
--   1. `app_private` is NOT exposed through the Data API. Nothing is readable
--      or writable through PostgREST; access happens only through the
--      SECURITY DEFINER RPCs in `public` (see the next migration).
--   2. RLS is enabled on all six tables. No policy grants access to `anon` or
--      `authenticated`, and all table/schema privileges are revoked from them,
--      so a future accidental GRANT still fails closed instead of opening data.
--   3. `events` is an append-only audit log; UPDATE and DELETE raise.
--   4. No secret, token, cookie or personal data is stored in this file.
--
-- Target: Supabase PostgreSQL (roles `anon`, `authenticated`, `service_role`
-- and schema `auth` must exist — they do on every Supabase project).

begin;

create schema if not exists app_private;

comment on schema app_private is
  'AURORA work tables. Not exposed via the Data API; access only through public.v1_* SECURITY DEFINER RPCs.';

-- ---------------------------------------------------------------------------
-- Shared trigger: updated_at is server time, never client time.
-- `version` is bumped explicitly by the RPC that changes the row so a stale
-- writer can be detected (MASTER_SPEC.md §4.1).
-- ---------------------------------------------------------------------------
create or replace function app_private.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- entities — principals, agents, brands, system rows
-- ---------------------------------------------------------------------------
create table app_private.entities (
  id uuid primary key default gen_random_uuid(),
  -- Exactly one Auth user may map to an entity; the RPC layer trusts only this
  -- link, never a client-supplied entity id (MASTER_SPEC.md §11).
  auth_user_id uuid unique references auth.users (id) on delete set null,
  role text not null default 'viewer' check (role in ('admin', 'agent', 'viewer')),
  kind text not null default 'human' check (character_length(kind) between 1 and 40),
  name text not null check (character_length(name) between 1 and 120),
  handle text check (handle is null or handle ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.entities is
  'Principals of the system. role=admin is the human owner; role=agent is an AI executor; viewer is read-only.';
comment on column app_private.entities.auth_user_id is
  'Supabase Auth user bound to this entity. Server-side RPCs resolve the caller from auth.uid() only.';

create unique index entities_handle_key on app_private.entities (handle) where handle is not null;
create index entities_kind_status_idx on app_private.entities (kind, status);
create index entities_auth_user_idx on app_private.entities (auth_user_id) where auth_user_id is not null;

-- ---------------------------------------------------------------------------
-- tasks — the work queue
-- ---------------------------------------------------------------------------
create table app_private.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (character_length(title) between 1 and 200),
  kind text not null default 'EXECUTE'
    check (kind in ('PLAN', 'EXECUTE', 'VERIFY', 'SYNTHESIZE', 'MAINTENANCE', 'SMOKE')),
  status text not null default 'open'
    check (status in ('open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled')),
  priority smallint not null default 50 check (priority between 0 and 100),
  assigned_to uuid references app_private.entities (id) on delete set null,
  claimed_by uuid references app_private.entities (id) on delete set null,
  locked_until timestamptz,
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 131072),
  due_at timestamptz,
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A claimed row must carry its claimant and a lease deadline. This keeps a
  -- partially written claim from being readable as "free".
  constraint tasks_claimed_shape check (
    status <> 'claimed' or (claimed_by is not null and locked_until is not null)
  )
);

comment on table app_private.tasks is
  'Work queue. Status is changed only by v1_* RPCs; the UI never writes status directly.';
comment on column app_private.tasks.locked_until is
  'Lease deadline (server time). An expired lease no longer authorises submission without admin override.';

create index tasks_queue_idx on app_private.tasks (status, priority desc, created_at);
create index tasks_claimant_idx on app_private.tasks (claimed_by, status) where claimed_by is not null;
create index tasks_lease_idx on app_private.tasks (locked_until) where status = 'claimed';
create index tasks_kind_status_idx on app_private.tasks (kind, status);

-- ---------------------------------------------------------------------------
-- knowledge — layered memory (user / global / workspace / project / agent / task)
-- ---------------------------------------------------------------------------
create table app_private.knowledge (
  id uuid primary key default gen_random_uuid(),
  scope text not null default 'workspace'
    check (scope in ('user', 'global', 'workspace', 'project', 'agent', 'task')),
  key text not null check (character_length(key) between 1 and 200),
  title text check (title is null or character_length(title) <= 200),
  body_md text not null default '' check (character_length(body_md) <= 65536),
  truth_state text not null default 'unverified'
    check (truth_state in ('user_directive', 'verified_fact', 'observed', 'inference', 'unverified', 'disputed', 'deprecated')),
  sensitivity text not null default 'internal'
    check (sensitivity in ('public', 'internal', 'restricted', 'sensitive', 'secret')),
  confidence numeric(4, 3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  status text not null default 'active' check (status in ('active', 'superseded', 'archived')),
  -- FK added after `reports` exists (see below).
  source_report_id uuid,
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.knowledge is
  'Layered memory. truth_state separates a user directive from a verified fact, an observation and an inference.';

create index knowledge_scope_idx on app_private.knowledge (scope, status);
create index knowledge_key_idx on app_private.knowledge (key, version desc);

-- ---------------------------------------------------------------------------
-- reports — submitted results and messages
-- ---------------------------------------------------------------------------
create table app_private.reports (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references app_private.tasks (id) on delete set null,
  author_entity_id uuid not null references app_private.entities (id) on delete restrict,
  kind text not null default 'result'
    check (kind in ('result', 'checkpoint_summary', 'verification', 'rebuttal', 'correction',
                    'briefing', 'message', 'finding', 'notification', 'evaluation')),
  status text not null default 'submitted'
    check (status in ('draft', 'submitted', 'verified', 'disputed', 'superseded', 'archived')),
  summary text not null check (character_length(summary) between 1 and 4000),
  body jsonb not null default '{}'::jsonb
    check (jsonb_typeof(body) = 'object' and pg_column_size(body) <= 131072),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.reports is
  'Submitted work output. A submitted result is immutable; corrections are new rows linked by later revisions.';

create index reports_task_created_idx on app_private.reports (task_id, created_at desc);
create index reports_author_idx on app_private.reports (author_entity_id, created_at desc);

alter table app_private.knowledge
  add constraint knowledge_source_report_fk
  foreign key (source_report_id) references app_private.reports (id) on delete set null;

-- ---------------------------------------------------------------------------
-- events — append-only audit / observation log
-- ---------------------------------------------------------------------------
create table app_private.events (
  id uuid primary key default gen_random_uuid(),
  actor_entity_id uuid references app_private.entities (id) on delete set null,
  event_type text not null check (character_length(event_type) between 1 and 80),
  target_type text check (target_type is null or character_length(target_type) between 1 and 40),
  target_id uuid,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now()
);

comment on table app_private.events is
  'Append-only audit log. Rows are written in the same transaction as the state change they describe.';
comment on column app_private.events.payload is
  'Never store tokens, passwords, cookies, full prompts or personal data here (MASTER_SPEC.md §4.6).';

create index events_created_idx on app_private.events (created_at desc);
create index events_target_idx on app_private.events (target_type, target_id, created_at desc);
create index events_actor_idx on app_private.events (actor_entity_id, created_at desc);
create index events_type_idx on app_private.events (event_type, created_at desc);

create or replace function app_private.events_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'app_private.events is append-only: % is not allowed', tg_op
    using errcode = '42501',
          hint = 'Write a new event row instead of changing an existing one.';
end;
$$;

create trigger events_no_update_delete
  before update or delete on app_private.events
  for each row execute function app_private.events_append_only();

-- ---------------------------------------------------------------------------
-- policies — operating policy, approval, grant and limit records
-- ---------------------------------------------------------------------------
create table app_private.policies (
  id uuid primary key default gen_random_uuid(),
  policy_key text not null check (character_length(policy_key) between 1 and 120),
  kind text not null default 'rule'
    check (kind in ('rule', 'approval', 'grant', 'limit', 'risk_map')),
  state text not null default 'active'
    check (state in ('draft', 'active', 'expired', 'revoked')),
  version integer not null default 1 check (version > 0),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  approved_by uuid references app_private.entities (id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.policies is
  'Policy records keep every version. Only the human owner (and approved SQL) changes policy; AI executors never do.';

create unique index policies_key_version_key on app_private.policies (policy_key, version);
create index policies_expiry_idx on app_private.policies (expires_at) where state = 'active' and expires_at is not null;

-- ---------------------------------------------------------------------------
-- Shared updated_at triggers
-- ---------------------------------------------------------------------------
create trigger entities_touch_updated_at
  before update on app_private.entities
  for each row execute function app_private.touch_updated_at();

create trigger tasks_touch_updated_at
  before update on app_private.tasks
  for each row execute function app_private.touch_updated_at();

create trigger knowledge_touch_updated_at
  before update on app_private.knowledge
  for each row execute function app_private.touch_updated_at();

create trigger reports_touch_updated_at
  before update on app_private.reports
  for each row execute function app_private.touch_updated_at();

create trigger policies_touch_updated_at
  before update on app_private.policies
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Access boundary: RLS on every table, no grant to anon/authenticated.
-- The absence of a policy is deliberate — these tables are reachable only
-- inside SECURITY DEFINER functions (MASTER_SPEC.md §11).
-- ---------------------------------------------------------------------------
alter table app_private.entities  enable row level security;
alter table app_private.tasks     enable row level security;
alter table app_private.knowledge enable row level security;
alter table app_private.reports   enable row level security;
alter table app_private.events    enable row level security;
alter table app_private.policies  enable row level security;

revoke all on schema app_private from public;
revoke all on schema app_private from anon;
revoke all on schema app_private from authenticated;

revoke all on all tables in schema app_private from public;
revoke all on all tables in schema app_private from anon;
revoke all on all tables in schema app_private from authenticated;

revoke all on all functions in schema app_private from public;
revoke all on all functions in schema app_private from anon;
revoke all on all functions in schema app_private from authenticated;

-- Future objects in this schema start closed as well.
alter default privileges in schema app_private revoke all on tables from public;
alter default privileges in schema app_private revoke all on tables from anon;
alter default privileges in schema app_private revoke all on tables from authenticated;
alter default privileges in schema app_private revoke all on functions from public;
alter default privileges in schema app_private revoke all on functions from anon;
alter default privileges in schema app_private revoke all on functions from authenticated;

commit;
