-- AURORA — P8 legacy work migration, read-only comparison run, per-unit cutover
-- and rollback (MASTER_SPEC.md §14 P8, §14.2, §15 T26·T30, D-020)
--
-- What this builds on P1–P7 without changing any earlier answer:
--   1. A migration ledger (`legacy_migration_batches` / `legacy_migration_items` /
--      `legacy_migration_comparisons`) that remembers, for every legacy row of
--      the existing `event-entries` work table:
--        * where it came from (`source_system`, `source_id`) and the hash of the
--          exact row that was read (`source_hash`, so a changed legacy row is
--          detected instead of silently overwritten),
--        * whether the source was actually confirmed (`source_verified`),
--        * which step it reached — `imported_readonly` → `shadow_compared` →
--          `cutover_approved` → `active_in_aurora`, or `rolled_back`,
--        * a stable `idempotency_key` and, for work that causes an external
--          side effect (출석/응모/게시), one `effect_key` per unit.
--   2. `v1_import_legacy_batch` imports a batch **read-only**: it copies a
--      legacy row into a central task that is parked in `blocked` (so the
--      pull-queue cannot claim it) plus one observed memory packet. It never
--      updates or deletes anything in the legacy system, and a re-import of the
--      same row is a duplicate, not a second task.
--   3. `v1_record_shadow_comparison` records, field by field, what the legacy
--      row and the central task say, and counts matches itself instead of
--      trusting a number sent by the caller.
--   4. `v1_approve_cutover_unit` activates one unit at a time and refuses unless
--      the latest comparison is a full match, the source was confirmed, the
--      task is still parked, no other task holds its effect key, and the caller
--      explicitly confirms that the **legacy schedule for that unit is stopped**
--      (`p_legacy_stopped`). The confirmation is stored in the audit event.
--   5. `v1_rollback_cutover_unit` puts the unit back: an `open`/`claimed`/
--      `submitted` central task is parked or cancelled, and the item returns to
--      `rolled_back`. It says plainly that an external action already performed
--      (a post, an application) is not undone by this.
--   6. `v1_list_migration_batches` reports per-batch stage counts, the latest
--      comparison per item and the exact blockers that would refuse a cutover,
--      so the screen can disable a button with a real reason (T23).
--
-- Boundaries kept: nothing here stops a legacy schedule, writes to the legacy
-- database, or performs an external action. §14.2 forbids both sides running at
-- once; the cutover confirmation is how a human says the legacy side is off, and
-- the rollback path is always one call away.
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and no
-- grant to anon/authenticated; every public RPC is SECURITY DEFINER with a fixed
-- search_path, resolves the caller from auth.uid() and is admin-only.

begin;

-- ---------------------------------------------------------------------------
-- 1. Ledger tables
-- ---------------------------------------------------------------------------
create table app_private.legacy_migration_batches (
  id uuid primary key default gen_random_uuid(),
  source_system text not null
    check (source_system ~ '^[a-z0-9][a-z0-9._-]{1,59}$'),
  batch_key text not null
    check (batch_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
  label text check (label is null or character_length(label) between 1 and 200),
  -- The furthest step *not yet passed* by every item. A batch is complete only
  -- when nothing lags behind (§14.2 per-unit cutover).
  stage text not null default 'imported_readonly'
    check (stage in ('imported_readonly', 'shadow_compared', 'cutover_approved',
                     'active_in_aurora', 'rolled_back')),
  import_idempotency_key text not null
    check (import_idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'),
  note text check (note is null or character_length(note) <= 2000),
  meta jsonb not null default '{}'::jsonb
    check (jsonb_typeof(meta) = 'object' and pg_column_size(meta) <= 16384),
  created_by uuid references app_private.entities (id) on delete set null,
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_system, batch_key),
  unique (import_idempotency_key)
);

comment on table app_private.legacy_migration_batches is
  'One import of legacy work (initially the event-entries table). Holds no legacy secret: only keys, counts, hashes and the step reached.';
comment on column app_private.legacy_migration_batches.stage is
  'The earliest step still outstanding among the batch items, so a batch never reads as finished while one unit lags.';

create index legacy_batches_stage_idx on app_private.legacy_migration_batches (stage, created_at desc);

create table app_private.legacy_migration_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references app_private.legacy_migration_batches (id) on delete cascade,
  source_system text not null
    check (source_system ~ '^[a-z0-9][a-z0-9._-]{1,59}$'),
  source_id text not null check (character_length(source_id) between 1 and 160),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{32,64}$'),
  source_verified boolean not null default false,
  stage text not null default 'imported_readonly'
    check (stage in ('imported_readonly', 'shadow_compared', 'cutover_approved',
                     'active_in_aurora', 'rolled_back')),
  idempotency_key text not null
    check (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'),
  -- External side effect of this unit: 응모 제출, 게시, 알림 발송. One key per
  -- unit, unique below, so the same legacy action cannot be executed twice.
  action_kind text not null default 'respond'
    check (action_kind in ('respond', 'publish', 'track', 'none')),
  effect_key text
    check (effect_key is null or effect_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'),
  task_id uuid references app_private.tasks (id) on delete set null,
  knowledge_id uuid references app_private.knowledge (id) on delete set null,
  -- The legacy row exactly as read (bounded) and the mapping that was applied.
  legacy_snapshot jsonb not null default '{}'::jsonb
    check (jsonb_typeof(legacy_snapshot) = 'object' and pg_column_size(legacy_snapshot) <= 32768),
  mapped jsonb not null default '{}'::jsonb
    check (jsonb_typeof(mapped) = 'object' and pg_column_size(mapped) <= 32768),
  cutover_approved_at timestamptz,
  cutover_approved_by uuid references app_private.entities (id) on delete set null,
  activated_at timestamptz,
  rolled_back_at timestamptz,
  rolled_back_by uuid references app_private.entities (id) on delete set null,
  rollback_reason text check (rollback_reason is null or character_length(rollback_reason) <= 500),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_system, source_id),
  unique (idempotency_key),
  constraint legacy_item_cutover_shape check (
    cutover_approved_at is null or cutover_approved_by is not null
  ),
  constraint legacy_item_rollback_shape check (
    rolled_back_at is null or (rolled_back_by is not null and rollback_reason is not null)
  ),
  constraint legacy_item_effect_shape check (
    action_kind in ('respond', 'publish') or effect_key is null
  )
);

comment on table app_private.legacy_migration_items is
  'One legacy work unit and where it is in the §14.2 path. source_hash detects a changed legacy row; effect_key guarantees one external action per unit.';
comment on column app_private.legacy_migration_items.source_verified is
  'True only when the source row was confirmed to be the real, current legacy record. An unverified unit cannot be cut over.';
comment on column app_private.legacy_migration_items.legacy_snapshot is
  'The legacy row as read, bounded to 32KiB. Personal or credential data must not be imported (AGENTS.md §1).';
comment on column app_private.legacy_migration_items.effect_key is
  'Dedupe key of this unit''s external action (§5.5). Unique across items; another task holding it blocks the cutover.';

create unique index legacy_items_effect_key_uq
  on app_private.legacy_migration_items (effect_key)
  where effect_key is not null;
create index legacy_items_batch_idx on app_private.legacy_migration_items (batch_id, created_at);
create index legacy_items_stage_idx on app_private.legacy_migration_items (stage, updated_at desc);
create index legacy_items_task_idx on app_private.legacy_migration_items (task_id)
  where task_id is not null;

create table app_private.legacy_migration_comparisons (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references app_private.legacy_migration_items (id) on delete cascade,
  batch_id uuid not null references app_private.legacy_migration_batches (id) on delete cascade,
  result text not null check (result in ('match', 'mismatch')),
  fields_compared integer not null check (fields_compared between 1 and 40),
  fields_matched integer not null check (fields_matched between 0 and 40),
  differences jsonb not null default '[]'::jsonb
    check (jsonb_typeof(differences) = 'array' and pg_column_size(differences) <= 16384),
  note text check (note is null or character_length(note) <= 1000),
  compared_by uuid references app_private.entities (id) on delete set null,
  compared_at timestamptz not null default now(),
  constraint legacy_comparison_count_shape check (fields_matched <= fields_compared),
  constraint legacy_comparison_result_shape check (
    (result = 'match' and fields_matched = fields_compared)
    or (result = 'mismatch' and fields_matched < fields_compared)
  )
);

comment on table app_private.legacy_migration_comparisons is
  'Read-only shadow-run evidence: what the legacy row and the central task said, field by field. Counts are computed by the server, never taken from the caller.';

create index legacy_comparisons_item_idx
  on app_private.legacy_migration_comparisons (item_id, compared_at desc, id desc);

alter table app_private.legacy_migration_batches     enable row level security;
alter table app_private.legacy_migration_items       enable row level security;
alter table app_private.legacy_migration_comparisons enable row level security;

revoke all on table app_private.legacy_migration_batches from public;
revoke all on table app_private.legacy_migration_batches from anon;
revoke all on table app_private.legacy_migration_batches from authenticated;
revoke all on table app_private.legacy_migration_items from public;
revoke all on table app_private.legacy_migration_items from anon;
revoke all on table app_private.legacy_migration_items from authenticated;
revoke all on table app_private.legacy_migration_comparisons from public;
revoke all on table app_private.legacy_migration_comparisons from anon;
revoke all on table app_private.legacy_migration_comparisons from authenticated;

create trigger legacy_batches_touch_updated_at
  before update on app_private.legacy_migration_batches
  for each row execute function app_private.touch_updated_at();

create trigger legacy_items_touch_updated_at
  before update on app_private.legacy_migration_items
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------

-- Keys are built once, here, so the CLI, the RPC and the screen cannot disagree
-- about which legacy row a key belongs to.
create or replace function app_private.legacy_item_idempotency_key(
  p_source_system text,
  p_source_id text
)
returns text
language sql
immutable
set search_path = public
as $$
  select 'legacy:' || coalesce(p_source_system, 'event-entries') || ':' || coalesce(p_source_id, '');
$$;

comment on function app_private.legacy_item_idempotency_key(text, text) is
  'Stable idempotency key of one legacy row: legacy:<source_system>:<source_id>.';

-- An ISO-8601 instant or a plain KST date. Anything else is refused by the
-- caller instead of being guessed into a timestamp.
create or replace function app_private.legacy_timestamp(p_text text)
returns timestamptz
language plpgsql
immutable
set search_path = public
as $$
declare
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
  v_day date;
begin
  if v_text is null then
    return null;
  end if;

  if v_text ~ '^\d{4}-\d{2}-\d{2}$' then
    v_day := v_text::date;
    -- A legacy deadline is a Korean calendar date; keep the day, not midnight UTC.
    return v_day::timestamp at time zone 'Asia/Seoul';
  end if;

  if v_text !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$' then
    return null;
  end if;

  return v_text::timestamptz;
exception
  when others then
    return null;
end;
$$;

comment on function app_private.legacy_timestamp(text) is
  'Parses a plain date as a KST instant and an explicit ISO-8601 instant as given. Returns null for anything else so the caller can refuse it.';

-- A batch stage is the earliest outstanding step, not a majority vote.
create or replace function app_private.legacy_batch_stage(p_batch_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when count(*) = 0 then 'imported_readonly'
    when count(*) filter (where stage = 'imported_readonly') > 0 then 'imported_readonly'
    when count(*) filter (where stage = 'shadow_compared') > 0 then 'shadow_compared'
    when count(*) filter (where stage = 'cutover_approved') > 0 then 'cutover_approved'
    when count(*) filter (where stage = 'active_in_aurora') > 0 then 'active_in_aurora'
    else 'rolled_back'
  end
  from app_private.legacy_migration_items
  where batch_id = p_batch_id;
$$;

create or replace function app_private.legacy_batch_refresh(p_batch_id uuid)
returns void
language sql
volatile
security definer
set search_path = public
as $$
  update app_private.legacy_migration_batches b
     set stage = app_private.legacy_batch_stage(b.id),
         version = b.version + 1
   where b.id = p_batch_id;
$$;

create or replace function app_private.legacy_latest_comparison(p_item_id uuid)
returns app_private.legacy_migration_comparisons
language sql
stable
security definer
set search_path = public
as $$
  select c.*
    from app_private.legacy_migration_comparisons c
   where c.item_id = p_item_id
   order by c.compared_at desc, c.id desc
   limit 1;
$$;

create or replace function app_private.legacy_comparison_json(c app_private.legacy_migration_comparisons)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case when c.id is null then null else jsonb_build_object(
    'id', c.id,
    'result', c.result,
    'fieldsCompared', c.fields_compared,
    'fieldsMatched', c.fields_matched,
    'differences', c.differences,
    'note', c.note,
    'comparedAt', c.compared_at
  ) end;
$$;

-- Every reason a cutover would be refused, computed here so the list and the
-- approve path cannot disagree. `p_legacy_stopped` is not in this list: it is a
-- human confirmation supplied at the moment of approval, not a data condition.
create or replace function app_private.legacy_cutover_blockers(p_item app_private.legacy_migration_items)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_blockers text[] := '{}';
  v_cmp app_private.legacy_migration_comparisons;
  v_task app_private.tasks;
  v_effect app_private.effect_keys;
begin
  if p_item.id is null then
    return jsonb_build_array('ITEM_NOT_FOUND');
  end if;

  if p_item.stage = 'rolled_back' then
    v_blockers := array_append(v_blockers, 'ITEM_ROLLED_BACK');
    return to_jsonb(v_blockers);
  end if;

  if p_item.stage = 'active_in_aurora' then
    return to_jsonb(v_blockers);
  end if;

  if not p_item.source_verified then
    v_blockers := array_append(v_blockers, 'SOURCE_NOT_VERIFIED');
  end if;

  v_cmp := app_private.legacy_latest_comparison(p_item.id);

  if v_cmp.id is null then
    v_blockers := array_append(v_blockers, 'SHADOW_COMPARISON_REQUIRED');
  elsif v_cmp.result <> 'match' then
    v_blockers := array_append(v_blockers, 'SHADOW_MISMATCH_OPEN');
  end if;

  select t.* into v_task from app_private.tasks t where t.id = p_item.task_id;

  if v_task.id is null then
    v_blockers := array_append(v_blockers, 'TASK_MISSING');
  elsif v_task.status not in ('blocked', 'open') then
    v_blockers := array_append(v_blockers, 'TASK_NOT_PARKED');
  end if;

  if p_item.action_kind in ('respond', 'publish') then
    if p_item.effect_key is null then
      v_blockers := array_append(v_blockers, 'EFFECT_KEY_REQUIRED');
    else
      select k.* into v_effect from app_private.effect_keys k where k.effect_key = p_item.effect_key;

      if v_effect.effect_key is not null and v_effect.task_id is distinct from p_item.task_id then
        v_blockers := array_append(v_blockers, 'EFFECT_KEY_TAKEN');
      end if;
    end if;
  end if;

  return to_jsonb(v_blockers);
end;
$$;

create or replace function app_private.legacy_item_json(p_item app_private.legacy_migration_items)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_cmp app_private.legacy_migration_comparisons;
  v_blockers jsonb;
begin
  select t.* into v_task from app_private.tasks t where t.id = p_item.task_id;
  v_cmp := app_private.legacy_latest_comparison(p_item.id);
  v_blockers := app_private.legacy_cutover_blockers(p_item);

  return jsonb_build_object(
    'id', p_item.id,
    'batchId', p_item.batch_id,
    'sourceSystem', p_item.source_system,
    'sourceId', p_item.source_id,
    'sourceHash', p_item.source_hash,
    'sourceVerified', p_item.source_verified,
    'stage', p_item.stage,
    'actionKind', p_item.action_kind,
    'effectKey', p_item.effect_key,
    'idempotencyKey', p_item.idempotency_key,
    'taskId', p_item.task_id,
    'taskStatus', v_task.status,
    'taskTitle', v_task.title,
    'taskDueAt', v_task.due_at,
    'knowledgeId', p_item.knowledge_id,
    'title', p_item.mapped ->> 'title',
    'url', p_item.mapped ->> 'url',
    'deadline', p_item.mapped ->> 'deadline',
    'category', p_item.mapped ->> 'category',
    'legacyStatus', p_item.mapped ->> 'status',
    'latestComparison', app_private.legacy_comparison_json(v_cmp),
    'cutoverApprovedAt', p_item.cutover_approved_at,
    'activatedAt', p_item.activated_at,
    'rolledBackAt', p_item.rolled_back_at,
    'rollbackReason', p_item.rollback_reason,
    'version', p_item.version,
    'createdAt', p_item.created_at,
    'updatedAt', p_item.updated_at,
    'canApprove', jsonb_array_length(v_blockers) = 0 and p_item.stage <> 'active_in_aurora',
    'approveBlockers', v_blockers
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. v1_import_legacy_batch — read-only collection (§14.2 first half)
-- ---------------------------------------------------------------------------
create or replace function public.v1_import_legacy_batch(
  p_batch_key text,
  p_source_system text,
  p_items jsonb,
  p_label text default null,
  p_note text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_source text := lower(btrim(coalesce(p_source_system, 'event-entries')));
  v_batch_key text := btrim(coalesce(p_batch_key, ''));
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_batch app_private.legacy_migration_batches;
  v_item jsonb;
  v_source_id text;
  v_title text;
  v_hash text;
  v_effect text;
  v_action text;
  v_priority integer;
  v_due timestamptz;
  v_due_text text;
  v_source_verified boolean;
  v_existing app_private.legacy_migration_items;
  v_effect_row app_private.effect_keys;
  v_effect_item app_private.legacy_migration_items;
  v_task_id uuid;
  v_knowledge_id uuid;
  v_item_row app_private.legacy_migration_items;
  v_imported integer := 0;
  v_duplicate integer := 0;
  v_changed integer := 0;
  v_refused integer := 0;
  v_rows jsonb := '[]'::jsonb;
  v_importable integer := 0;
  v_body text;
  v_mapped jsonb;
  v_legacy jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '이관 수집은 관리자만 실행합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_import_legacy_batch',
      jsonb_build_object(
        'batchKey', v_batch_key,
        'sourceSystem', v_source,
        'items', coalesce(p_items, 'null'::jsonb)
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false, 'RETRY_LATER', '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  -- §13.1: protect mode stops non-core creation. Importing legacy work creates
  -- tasks, and a full database is the wrong moment to add a copy of everything.
  v_response := app_private.write_gate('task.create');

  if v_response is not null then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
    values (
      v_entity.id, 'protect_mode_blocked', 'rpc', null, 'warning',
      jsonb_build_object('rpc', 'v1_import_legacy_batch', 'category', 'task.create', 'stage', v_response ->> 'stage')
    );
    return app_private.json_response(false, 'PROTECT_MODE', '보호 모드에서는 이관 수집을 시작하지 않습니다.', v_response);
  end if;

  if v_batch_key = '' or v_batch_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '배치 키는 영문·숫자로 시작하는 1~120자여야 합니다.',
      jsonb_build_object('field', 'p_batch_key')
    );
  end if;

  if v_source !~ '^[a-z0-9][a-z0-9._-]{1,59}$' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '출처 시스템 이름이 올바르지 않습니다.',
      jsonb_build_object('field', 'p_source_system')
    );
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '항목은 배열이어야 합니다.', jsonb_build_object('field', 'p_items')
    );
  end if;

  if jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 200 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '한 번에 1~200개 항목을 수집할 수 있습니다.',
      jsonb_build_object('field', 'p_items', 'count', jsonb_array_length(p_items))
    );
  end if;

  if pg_column_size(p_items) > 1048576 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '한 번의 수집 내용은 1MiB 이하여야 합니다.', jsonb_build_object('field', 'p_items')
    );
  end if;

  if v_note is not null and (character_length(v_note) > 2000 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '메모는 2000자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note')
    );
  end if;

  select * into v_batch
    from app_private.legacy_migration_batches b
   where b.source_system = v_source
     and b.batch_key = v_batch_key;

  if v_batch.id is null then
    begin
      insert into app_private.legacy_migration_batches (
        source_system, batch_key, label, import_idempotency_key, note, created_by
      ) values (
        v_source,
        v_batch_key,
        v_label,
        app_private.legacy_item_idempotency_key(v_source, 'batch:' || v_batch_key),
        v_note,
        v_entity.id
      )
      returning * into v_batch;
    exception
      when unique_violation then
        select * into v_batch
          from app_private.legacy_migration_batches b
         where b.source_system = v_source
           and b.batch_key = v_batch_key;
    end;
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    -- Each item is judged on its own; one bad row does not hide the rest, and it
    -- is never imported half-way.
    v_source_id := nullif(btrim(coalesce(v_item ->> 'sourceId', '')), '');
    v_title := nullif(btrim(coalesce(v_item ->> 'title', '')), '');
    v_effect := nullif(btrim(coalesce(v_item ->> 'effectKey', '')), '');
    v_action := lower(btrim(coalesce(v_item ->> 'actionKind', 'respond')));
    v_due_text := nullif(btrim(coalesce(v_item ->> 'dueAt', '')), '');
    v_source_verified := lower(coalesce(v_item ->> 'sourceVerified', 'false')) in ('true', 't', '1');
    v_legacy := case when jsonb_typeof(v_item -> 'legacy') = 'object' then v_item -> 'legacy' else '{}'::jsonb end;

    if jsonb_typeof(v_item) <> 'object' then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('sourceId', null, 'outcome', 'refused', 'reason', 'ITEM_NOT_OBJECT'));
      continue;
    end if;

    if v_source_id is null or character_length(v_source_id) > 160 then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'SOURCE_ID_INVALID'));
      continue;
    end if;

    -- One memory packet per legacy row: the key must stay inside the 200 char
    -- column limit without being cut, so two long ids can never collide.
    if character_length('legacy.' || v_source || '.' || v_source_id) > 200 then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'SOURCE_ID_TOO_LONG'));
      continue;
    end if;

    if v_title is null or character_length(v_title) > 200 then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'TITLE_REQUIRED'));
      continue;
    end if;

    if v_action not in ('respond', 'publish', 'track', 'none') then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'ACTION_KIND_INVALID'));
      continue;
    end if;

    if v_action in ('respond', 'publish') and v_effect is null then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'EFFECT_KEY_REQUIRED'));
      continue;
    end if;

    if v_effect is not null and v_effect !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$' then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'EFFECT_KEY_INVALID'));
      continue;
    end if;

    -- A read-only check has no external action, so it may not reserve a key.
    if v_action in ('track', 'none') and v_effect is not null then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'EFFECT_KEY_NOT_ALLOWED'));
      continue;
    end if;

    if v_effect is not null and (v_effect ~* '(password|passwd|secret|token|apikey|api_key|bearer)' or app_private.looks_like_secret(v_effect)) then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'EFFECT_KEY_LOOKS_LIKE_SECRET'));
      continue;
    end if;

    if v_due_text is not null and app_private.legacy_timestamp(v_due_text) is null then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'DUE_AT_INVALID'));
      continue;
    end if;
    v_due := app_private.legacy_timestamp(v_due_text);

    if jsonb_typeof(v_item -> 'priority') = 'number' then
      v_priority := greatest(0, least(100, ((v_item ->> 'priority')::numeric)::integer));
    else
      v_priority := 50;
    end if;

    -- The hash of what was read. A caller may send a sha256; otherwise the
    -- canonical jsonb text (sorted keys) is hashed here.
    v_hash := nullif(lower(btrim(coalesce(v_item ->> 'sourceHash', ''))), '');
    if v_hash is null then
      v_hash := md5(v_legacy::text);
    end if;

    if v_hash !~ '^[0-9a-f]{32,64}$' then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'SOURCE_HASH_INVALID'));
      continue;
    end if;

    -- The legacy row must not carry a credential into AURORA.
    if app_private.looks_like_secret(v_legacy::text) then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'SOURCE_LOOKS_LIKE_SECRET'));
      continue;
    end if;

    if pg_column_size(v_legacy) > 32768 then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'SOURCE_TOO_LARGE'));
      continue;
    end if;

    select * into v_existing
      from app_private.legacy_migration_items i
     where i.source_system = v_source
       and i.source_id = v_source_id;

    if v_existing.id is not null then
      if v_existing.source_hash = v_hash then
        v_duplicate := v_duplicate + 1;
        v_rows := v_rows || jsonb_build_array(jsonb_build_object(
          'sourceId', v_source_id, 'outcome', 'duplicate', 'itemId', v_existing.id,
          'stage', v_existing.stage));
      else
        -- The legacy row changed after the first read. Keep what was imported
        -- and say so; overwriting would lose the earlier cutover evidence.
        v_changed := v_changed + 1;
        v_rows := v_rows || jsonb_build_array(jsonb_build_object(
          'sourceId', v_source_id, 'outcome', 'source_changed', 'itemId', v_existing.id,
          'stage', v_existing.stage, 'importedHash', v_existing.source_hash, 'observedHash', v_hash));
      end if;
      continue;
    end if;

    if v_effect is not null then
      select k.* into v_effect_row from app_private.effect_keys k where k.effect_key = v_effect;
      select i.* into v_effect_item from app_private.legacy_migration_items i where i.effect_key = v_effect;

      -- An outside action key belongs to exactly one unit, whoever already holds
      -- it: another prepared effect, or another imported unit.
      if v_effect_row.effect_key is not null or v_effect_item.id is not null then
        v_refused := v_refused + 1;
        v_rows := v_rows || jsonb_build_array(jsonb_build_object(
          'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'EFFECT_KEY_TAKEN',
          'existingTaskId', v_effect_row.task_id, 'existingItemId', v_effect_item.id));
        continue;
      end if;
    end if;

    v_body := nullif(v_item ->> 'body', '');
    if v_body is null then
      v_body := concat_ws(E'\n',
        '# ' || v_title,
        case when v_item ->> 'url' is not null then '- URL: ' || (v_item ->> 'url') else null end,
        case when v_item ->> 'deadline' is not null then '- 기한: ' || (v_item ->> 'deadline') else null end,
        case when v_item ->> 'category' is not null then '- 분류: ' || (v_item ->> 'category') else null end,
        case when v_item ->> 'owner' is not null then '- 담당: ' || (v_item ->> 'owner') else null end,
        case when v_item ->> 'status' is not null then '- 레거시 상태: ' || (v_item ->> 'status') else null end,
        case when v_item ->> 'result' is not null then '- 결과: ' || (v_item ->> 'result') else null end,
        case when v_item ->> 'note' is not null then '- 메모: ' || (v_item ->> 'note') else null end
      );
    end if;

    if character_length(v_body) > 32768 or app_private.looks_like_secret(v_body) then
      v_refused := v_refused + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'sourceId', v_source_id, 'outcome', 'refused', 'reason', 'BODY_INVALID'));
      continue;
    end if;

    v_mapped := jsonb_build_object(
      'title', v_title,
      'url', v_item ->> 'url',
      'deadline', v_item ->> 'deadline',
      'category', v_item ->> 'category',
      'status', v_item ->> 'status',
      'result', v_item ->> 'result',
      'owner', v_item ->> 'owner',
      'actionKind', v_action,
      'effectKey', v_effect,
      'dueAt', v_due,
      'priority', v_priority
    );

    -- Parked, never claimable: status `blocked` is outside the pull queue. The
    -- unit becomes claimable only through an approved cutover.
    insert into app_private.tasks (title, kind, status, priority, due_at, payload)
    values (
      v_title,
      'EXECUTE',
      'blocked',
      v_priority,
      v_due,
      jsonb_build_object(
        'migration', jsonb_build_object(
          'sourceSystem', v_source,
          'sourceId', v_source_id,
          'sourceHash', v_hash,
          'batchKey', v_batch_key,
          'readOnlyImport', true,
          'blockedReason', 'LEGACY_READONLY_IMPORT'
        ),
        'legacy', v_legacy,
        'mapped', v_mapped
      )
    )
    returning id into v_task_id;

    insert into app_private.knowledge (
      scope, key, title, body_md, truth_state, sensitivity, meta
    ) values (
      'workspace',
      'legacy.' || v_source || '.' || v_source_id,
      v_title,
      v_body,
      'observed',
      'internal',
      jsonb_build_object(
        'legacy', jsonb_build_object(
          'sourceSystem', v_source,
          'sourceId', v_source_id,
          'sourceHash', v_hash,
          'sourceVerified', v_source_verified
        ),
        'importedBy', 'v1_import_legacy_batch'
      )
    )
    returning id into v_knowledge_id;

    insert into app_private.legacy_migration_items (
      batch_id, source_system, source_id, source_hash, source_verified,
      idempotency_key, action_kind, effect_key, task_id, knowledge_id,
      legacy_snapshot, mapped
    ) values (
      v_batch.id, v_source, v_source_id, v_hash, v_source_verified,
      app_private.legacy_item_idempotency_key(v_source, v_source_id),
      v_action, v_effect, v_task_id, v_knowledge_id,
      v_legacy, v_mapped
    )
    returning * into v_item_row;

    v_imported := v_imported + 1;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'sourceId', v_source_id, 'outcome', 'imported', 'itemId', v_item_row.id,
      'taskId', v_task_id, 'effectKey', v_effect, 'stage', v_item_row.stage));
  end loop;

  perform app_private.legacy_batch_refresh(v_batch.id);

  select * into v_batch from app_private.legacy_migration_batches b where b.id = v_batch.id;

  v_importable := v_imported;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.batch_imported',
    'legacy_migration_batch',
    v_batch.id,
    case when v_refused > 0 or v_changed > 0 then 'warning' else 'info' end,
    jsonb_build_object(
      'sourceSystem', v_source,
      'batchKey', v_batch_key,
      'imported', v_imported,
      'duplicate', v_duplicate,
      'sourceChanged', v_changed,
      'refused', v_refused
    )
  );

  v_response := app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'batch', jsonb_build_object(
        'id', v_batch.id,
        'batchKey', v_batch.batch_key,
        'sourceSystem', v_batch.source_system,
        'label', v_batch.label,
        'stage', v_batch.stage,
        'version', v_batch.version,
        'createdAt', v_batch.created_at
      ),
      'imported', v_imported,
      'duplicate', v_duplicate,
      'sourceChanged', v_changed,
      'refused', v_refused,
      'items', v_rows,
      'readOnly', true,
      'note', case
        when v_importable = 0 and v_duplicate > 0 then '이미 수집된 항목입니다. 새 업무나 기억을 만들지 않았습니다.'
        when v_refused > 0 then '거절된 항목은 아무것도 만들지 않았습니다. 사유를 확인한 뒤 다시 수집하세요.'
        when v_changed > 0 then '레거시 원본이 처음 읽은 내용과 달라진 항목이 있습니다. 기존 수집본을 덮어쓰지 않았습니다.'
        else '읽기 전용으로 수집했습니다. 업무는 차단(blocked) 상태로 두어 실행 대기열이 가져갈 수 없습니다.'
      end,
      'legacyTouched', false
    )
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. v1_record_shadow_comparison — the read-only comparison run
-- ---------------------------------------------------------------------------
create or replace function public.v1_record_shadow_comparison(
  p_item_id uuid,
  p_fields jsonb,
  p_note text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_item app_private.legacy_migration_items;
  v_field jsonb;
  v_name text;
  v_legacy jsonb;
  v_aurora jsonb;
  v_total integer := 0;
  v_matched integer := 0;
  v_differences jsonb := '[]'::jsonb;
  v_result text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_cmp app_private.legacy_migration_comparisons;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '비교 운전 기록은 관리자만 남깁니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_record_shadow_comparison',
      jsonb_build_object('itemId', p_item_id, 'fields', coalesce(p_fields, 'null'::jsonb))::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false, 'RETRY_LATER', '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  select * into v_item from app_private.legacy_migration_items i where i.id = p_item_id for update;

  if v_item.id is null then
    return app_private.json_response(
      false, 'NOT_FOUND', '이관 단위를 찾지 못했습니다.', jsonb_build_object('field', 'p_item_id')
    );
  end if;

  if v_item.stage = 'rolled_back' then
    return app_private.json_response(
      false, 'CONFLICT', '원복된 단위는 비교 운전을 기록하지 않습니다.',
      jsonb_build_object('reason', 'ITEM_ROLLED_BACK', 'itemId', v_item.id)
    );
  end if;

  if p_fields is null or jsonb_typeof(p_fields) <> 'array' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '비교 항목은 배열이어야 합니다.', jsonb_build_object('field', 'p_fields')
    );
  end if;

  if jsonb_array_length(p_fields) < 1 or jsonb_array_length(p_fields) > 40 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '비교 항목은 1~40개여야 합니다.',
      jsonb_build_object('field', 'p_fields', 'count', jsonb_array_length(p_fields))
    );
  end if;

  if v_note is not null and (character_length(v_note) > 1000 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '메모는 1000자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note')
    );
  end if;

  for v_field in select value from jsonb_array_elements(p_fields) loop
    if jsonb_typeof(v_field) <> 'object' then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '각 비교 항목은 {field, legacy, aurora} 객체여야 합니다.',
        jsonb_build_object('field', 'p_fields')
      );
    end if;

    v_name := nullif(btrim(coalesce(v_field ->> 'field', '')), '');

    if v_name is null or v_name !~ '^[A-Za-z][A-Za-z0-9_.]{0,60}$' then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '필드 이름은 영문으로 시작하는 1~60자여야 합니다.',
        jsonb_build_object('field', 'p_fields', 'value', v_name)
      );
    end if;

    v_legacy := v_field -> 'legacy';
    v_aurora := v_field -> 'aurora';

    if jsonb_typeof(v_legacy) not in ('string', 'number', 'boolean', 'null')
       or jsonb_typeof(v_aurora) not in ('string', 'number', 'boolean', 'null') then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '비교 값은 문자열·숫자·불리언·null 중 하나여야 합니다.',
        jsonb_build_object('field', 'p_fields', 'name', v_name)
      );
    end if;

    if (jsonb_typeof(v_legacy) = 'string' and character_length(v_legacy #>> '{}') > 500)
       or (jsonb_typeof(v_aurora) = 'string' and character_length(v_aurora #>> '{}') > 500) then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '비교 값은 500자 이하여야 합니다.',
        jsonb_build_object('field', 'p_fields', 'name', v_name)
      );
    end if;

    if app_private.looks_like_secret(coalesce(v_legacy #>> '{}', ''))
       or app_private.looks_like_secret(coalesce(v_aurora #>> '{}', '')) then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '비교 값에 비밀값 모양의 문자열을 넣을 수 없습니다.',
        jsonb_build_object('field', 'p_fields', 'name', v_name)
      );
    end if;

    v_total := v_total + 1;

    if jsonb_typeof(v_legacy) = jsonb_typeof(v_aurora)
       and coalesce(v_legacy #>> '{}', '') = coalesce(v_aurora #>> '{}', '') then
      v_matched := v_matched + 1;
    else
      v_differences := v_differences || jsonb_build_array(jsonb_build_object(
        'field', v_name,
        'legacyType', jsonb_typeof(v_legacy),
        'auroraType', jsonb_typeof(v_aurora),
        'legacy', case when jsonb_typeof(v_legacy) = 'string'
                       then to_jsonb(left(v_legacy #>> '{}', 200)) else v_legacy end,
        'aurora', case when jsonb_typeof(v_aurora) = 'string'
                       then to_jsonb(left(v_aurora #>> '{}', 200)) else v_aurora end
      ));
    end if;
  end loop;

  v_result := case when v_matched = v_total then 'match' else 'mismatch' end;

  insert into app_private.legacy_migration_comparisons (
    item_id, batch_id, result, fields_compared, fields_matched, differences, note, compared_by
  ) values (
    v_item.id, v_item.batch_id, v_result, v_total, v_matched, v_differences, v_note, v_entity.id
  )
  returning * into v_cmp;

  if v_result = 'match' and v_item.stage = 'imported_readonly' then
    update app_private.legacy_migration_items
       set stage = 'shadow_compared',
           version = version + 1
     where id = v_item.id
    returning * into v_item;
  end if;

  perform app_private.legacy_batch_refresh(v_item.batch_id);
  select * into v_item from app_private.legacy_migration_items i where i.id = v_item.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.shadow_compared',
    'legacy_migration_item',
    v_item.id,
    case when v_result = 'mismatch' then 'warning' else 'info' end,
    jsonb_build_object(
      'result', v_result,
      'fieldsCompared', v_total,
      'fieldsMatched', v_matched,
      'sourceId', v_item.source_id
    )
  );

  v_response := app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'comparison', app_private.legacy_comparison_json(v_cmp),
      'item', app_private.legacy_item_json(v_item),
      'note', case
        when v_result = 'match' then '모든 비교 필드가 일치합니다. 단위 전환 승인의 선행 조건 하나를 채웠습니다. 전환 자체는 사람의 확인이 필요합니다.'
        else '불일치가 있습니다. 원인을 확인하고 레거시 수집본을 다시 읽거나 비교를 다시 기록하세요. 최신 비교가 불일치면 전환은 거절됩니다.'
      end
    )
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. v1_approve_cutover_unit — one unit at a time, human confirmation required
-- ---------------------------------------------------------------------------
create or replace function public.v1_approve_cutover_unit(
  p_item_id uuid,
  p_reason text,
  p_legacy_stopped boolean,
  p_activate boolean default true,
  p_expected_version bigint default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_item app_private.legacy_migration_items;
  v_task app_private.tasks;
  v_cmp app_private.legacy_migration_comparisons;
  v_effect app_private.effect_keys;
  v_blockers jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_activate boolean := coalesce(p_activate, true);
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '단위 전환 승인은 관리자만 합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_approve_cutover_unit',
      jsonb_build_object(
        'itemId', p_item_id,
        'reason', v_reason,
        'legacyStopped', p_legacy_stopped,
        'activate', v_activate
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false, 'RETRY_LATER', '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  select * into v_item from app_private.legacy_migration_items i where i.id = p_item_id;
  v_blockers := app_private.legacy_cutover_blockers(v_item);

  -- A second approval of an already active unit is not an error and not a second
  -- effect: nothing changes and the answer says so (§5.5 one action per key).
  if v_item.id is not null and v_item.stage = 'active_in_aurora' then
    select t.* into v_task from app_private.tasks t where t.id = v_item.task_id;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
    values (
      v_entity.id, 'migration.cutover_replayed', 'legacy_migration_item', v_item.id, 'info',
      jsonb_build_object('reason', 'ALREADY_ACTIVE', 'effectKey', v_item.effect_key, 'taskId', v_item.task_id)
    );

    return app_private.json_response(
      true, 'OK', '이미 전환된 단위입니다. 같은 외부 행동을 다시 실행하지 않습니다.',
      jsonb_build_object(
        'item', app_private.legacy_item_json(v_item),
        'applied', false,
        'alreadyActive', true,
        'taskStatus', v_task.status,
        'note', '중복 승인은 아무 것도 바꾸지 않았습니다. 새 업무나 새 효과 키를 만들지 않았습니다.'
      )
    );
  end if;

  if v_item.id is null then
    return app_private.json_response(
      false, 'NOT_FOUND', '이관 단위를 찾지 못했습니다.', jsonb_build_object('field', 'p_item_id')
    );
  end if;

  if v_reason is null or character_length(v_reason) > 500 or app_private.looks_like_secret(v_reason) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '전환 사유는 1~500자이며 비밀값을 담을 수 없습니다.',
      jsonb_build_object('field', 'p_reason')
    );
  end if;

  if p_legacy_stopped is not true then
    return app_private.json_response(
      false, 'LEGACY_STOP_UNCONFIRMED',
      '레거시 예약 중지 확인이 없어 전환하지 않았습니다. 양쪽이 동시에 실행되면 같은 응모·게시가 두 번 나갑니다.',
      jsonb_build_object(
        'reason', 'LEGACY_STOP_UNCONFIRMED',
        'itemId', v_item.id,
        'sourceId', v_item.source_id,
        'note', '레거시 쪽 예약을 실제로 멈춘 뒤 체크하고 다시 승인하세요. 이 화면은 레거시 예약을 멈추지 않습니다.'
      )
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_item.version then
    return app_private.json_response(
      false, 'CONFLICT', '다른 곳에서 먼저 바뀐 항목입니다. 새로고침 후 다시 시도하세요.',
      jsonb_build_object('reason', 'VERSION_MISMATCH', 'expected', p_expected_version, 'current', v_item.version)
    );
  end if;

  if v_blockers <> '[]'::jsonb then
    v_cmp := app_private.legacy_latest_comparison(v_item.id);
    return app_private.json_response(
      false,
      case
        when v_item.stage = 'rolled_back' then 'CONFLICT'
        when not v_item.source_verified then 'SOURCE_NOT_VERIFIED'
        when v_cmp.id is null then 'SHADOW_COMPARISON_REQUIRED'
        when v_cmp.result <> 'match' then 'SHADOW_MISMATCH_OPEN'
        else 'CONFLICT'
      end,
      case
        when v_item.stage = 'rolled_back' then '원복된 단위는 먼저 다시 수집해야 전환할 수 있습니다.'
        when not v_item.source_verified then '출처가 확인되지 않은 단위는 전환하지 않습니다.'
        when v_cmp.id is null then '비교 운전 기록이 없어 전환하지 않습니다.'
        when v_cmp.result <> 'match' then '최신 비교에 불일치가 있어 전환하지 않습니다.'
        else '이 업무는 지금 전환할 수 있는 상태가 아닙니다.'
      end,
      jsonb_build_object(
        'itemId', v_item.id,
        'blockers', v_blockers,
        'latestComparison', app_private.legacy_comparison_json(v_cmp),
        'taskStatus', (select t.status from app_private.tasks t where t.id = v_item.task_id)
      )
    );
  end if;

  -- Parked state is checked again under lock so two approvals cannot both open it.
  select t.* into v_task from app_private.tasks t where t.id = v_item.task_id for update;

  if v_task.id is null or v_task.status not in ('blocked', 'open') then
    return app_private.json_response(
      false, 'CONFLICT', '중앙 업무가 실행 대기 상태가 아니어서 전환하지 않았습니다.',
      jsonb_build_object('reason', 'TASK_NOT_PARKED', 'taskStatus', v_task.status)
    );
  end if;

  if v_item.action_kind in ('respond', 'publish') then
    select k.* into v_effect from app_private.effect_keys k where k.effect_key = v_item.effect_key;

    if v_effect.effect_key is not null and v_effect.task_id is distinct from v_task.id then
      return app_private.json_response(
        false, 'CONFLICT', '같은 외부 행동 키를 다른 업무가 이미 사용하고 있어 전환하지 않았습니다.',
        jsonb_build_object(
          'reason', 'EFFECT_KEY_TAKEN',
          'effectKey', v_item.effect_key,
          'existingTaskId', v_effect.task_id
        )
      );
    end if;
  end if;

  if v_activate and v_task.status = 'blocked' then
    update app_private.tasks
       set status = 'open',
           version = version + 1
     where id = v_task.id
    returning * into v_task;
  end if;

  update app_private.legacy_migration_items
     set stage = case when v_activate then 'active_in_aurora' else 'cutover_approved' end,
         cutover_approved_at = now(),
         cutover_approved_by = v_entity.id,
         activated_at = case when v_activate then now() else activated_at end,
         version = version + 1
   where id = v_item.id
  returning * into v_item;

  perform app_private.legacy_batch_refresh(v_item.batch_id);
  select * into v_item from app_private.legacy_migration_items i where i.id = v_item.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.cutover_approved',
    'legacy_migration_item',
    v_item.id,
    'warning',
    jsonb_build_object(
      'reason', v_reason,
      'legacyStopped', true,
      'activated', v_activate,
      'sourceSystem', v_item.source_system,
      'sourceId', v_item.source_id,
      'effectKey', v_item.effect_key,
      'taskId', v_item.task_id,
      'comparisonId', (app_private.legacy_latest_comparison(v_item.id)).id
    )
  );

  v_response := app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'item', app_private.legacy_item_json(v_item),
      'applied', true,
      'alreadyActive', false,
      'taskStatus', v_task.status,
      'note', case
        when v_activate then '이 단위만 중앙 업무 대기열로 옮겼습니다. 레거시 쪽은 이 화면이 멈추지 않았으므로, 멈춘 것은 확인한 사람의 책임입니다.'
        else '전환을 승인만 하고 대기열로 옮기지 않았습니다. 준비되면 다시 승인해 활성화하세요.'
      end
    )
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. v1_rollback_cutover_unit — always available, and honest about limits
-- ---------------------------------------------------------------------------
create or replace function public.v1_rollback_cutover_unit(
  p_item_id uuid,
  p_reason text,
  p_expected_version bigint default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_item app_private.legacy_migration_items;
  v_task app_private.tasks;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_task_status text;
  v_task_kept boolean := false;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '원복은 관리자만 합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_rollback_cutover_unit',
      jsonb_build_object('itemId', p_item_id, 'reason', v_reason)::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false, 'RETRY_LATER', '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  select * into v_item from app_private.legacy_migration_items i where i.id = p_item_id for update;

  if v_item.id is null then
    return app_private.json_response(
      false, 'NOT_FOUND', '이관 단위를 찾지 못했습니다.', jsonb_build_object('field', 'p_item_id')
    );
  end if;

  if v_item.stage = 'rolled_back' then
    return app_private.json_response(
      true, 'OK', '이미 원복된 단위입니다. 다시 바꾸지 않았습니다.',
      jsonb_build_object(
        'item', app_private.legacy_item_json(v_item),
        'applied', false,
        'alreadyRolledBack', true,
        'note', '중복 원복은 아무 것도 바꾸지 않았습니다.'
      )
    );
  end if;

  if v_reason is null or character_length(v_reason) > 500 or app_private.looks_like_secret(v_reason) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '원복 사유는 1~500자이며 비밀값을 담을 수 없습니다.',
      jsonb_build_object('field', 'p_reason')
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_item.version then
    return app_private.json_response(
      false, 'CONFLICT', '다른 곳에서 먼저 바뀐 항목입니다. 새로고침 후 다시 시도하세요.',
      jsonb_build_object('reason', 'VERSION_MISMATCH', 'expected', p_expected_version, 'current', v_item.version)
    );
  end if;

  select t.* into v_task from app_private.tasks t where t.id = v_item.task_id for update;

  if v_task.id is not null then
    case v_task.status
      when 'open' then
        update app_private.tasks
           set status = 'blocked', version = version + 1
         where id = v_task.id
        returning * into v_task;
      when 'claimed', 'submitted' then
        -- A late result must not be accepted after the unit was rolled back.
        update app_private.tasks
           set status = 'cancelled', lease_token = null, locked_until = null, version = version + 1
         where id = v_task.id
        returning * into v_task;
      else
        -- done/failed/cancelled: the work already ended; this cannot un-execute it.
        v_task_kept := true;
    end case;

    v_task_status := v_task.status;
  end if;

  update app_private.legacy_migration_items
     set stage = 'rolled_back',
         rolled_back_at = now(),
         rolled_back_by = v_entity.id,
         rollback_reason = v_reason,
         version = version + 1
   where id = v_item.id
  returning * into v_item;

  perform app_private.legacy_batch_refresh(v_item.batch_id);
  select * into v_item from app_private.legacy_migration_items i where i.id = v_item.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.cutover_rolled_back',
    'legacy_migration_item',
    v_item.id,
    'warning',
    jsonb_build_object(
      'reason', v_reason,
      'sourceSystem', v_item.source_system,
      'sourceId', v_item.source_id,
      'taskId', v_item.task_id,
      'taskStatusAfter', v_task_status,
      'taskStateKept', v_task_kept,
      'effectKey', v_item.effect_key
    )
  );

  v_response := app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'item', app_private.legacy_item_json(v_item),
      'applied', true,
      'alreadyRolledBack', false,
      'taskStatus', v_task_status,
      'taskStateKept', v_task_kept,
      'note', case
        when v_task_kept then '중앙 업무는 이미 끝나 상태를 되돌리지 않았습니다. 이미 실행된 외부 행동(게시·응모)은 자동으로 취소되지 않습니다. 레거시 쪽에서 확인하세요.'
        else '이 단위를 대기열에서 빼고 레거시로 되돌렸습니다. 이미 실행된 외부 행동은 취소되지 않습니다.'
      end
    )
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. v1_list_migration_batches — what is where, and why it cannot move
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_migration_batches(
  p_limit integer default 25,
  p_batch_id uuid default null,
  p_include_items boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_batches jsonb := '[]'::jsonb;
  v_batch app_private.legacy_migration_batches;
  v_items jsonb;
  v_counts jsonb;
  v_totals jsonb;
  v_total_batches integer := 0;
  v_total_items integer := 0;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '이관 현황은 관리자만 조회합니다.');
  end if;

  for v_batch in
    select * from app_private.legacy_migration_batches b
     where p_batch_id is null or b.id = p_batch_id
     order by b.created_at desc
     limit v_limit
  loop
    select jsonb_build_object(
             'total', count(*)::integer,
             'importedReadonly', count(*) filter (where stage = 'imported_readonly')::integer,
             'shadowCompared', count(*) filter (where stage = 'shadow_compared')::integer,
             'cutoverApproved', count(*) filter (where stage = 'cutover_approved')::integer,
             'activeInAurora', count(*) filter (where stage = 'active_in_aurora')::integer,
             'rolledBack', count(*) filter (where stage = 'rolled_back')::integer,
             'sourceVerified', count(*) filter (where source_verified)::integer,
             'mismatched', (
               select count(*)::integer
                 from app_private.legacy_migration_items i
                where i.batch_id = v_batch.id
                  and coalesce((app_private.legacy_latest_comparison(i.id)).result, '') = 'mismatch'
             ),
             'readyForCutover', (
               select count(*)::integer
                 from app_private.legacy_migration_items i
                where i.batch_id = v_batch.id
                  and i.stage in ('imported_readonly', 'shadow_compared', 'cutover_approved')
                  and app_private.legacy_cutover_blockers(i) = '[]'::jsonb
             )
           )
      into v_counts
      from app_private.legacy_migration_items
     where batch_id = v_batch.id;

    if p_include_items then
      select coalesce(
               jsonb_agg(app_private.legacy_item_json(i) order by i.created_at, i.source_id),
               '[]'::jsonb
             )
        into v_items
        from (
          select * from app_private.legacy_migration_items
           where batch_id = v_batch.id
           order by created_at, source_id
           limit 200
        ) i;
    else
      v_items := '[]'::jsonb;
    end if;

    v_batches := v_batches || jsonb_build_array(
      jsonb_build_object(
        'id', v_batch.id,
        'batchKey', v_batch.batch_key,
        'sourceSystem', v_batch.source_system,
        'label', v_batch.label,
        'stage', v_batch.stage,
        'note', v_batch.note,
        'createdAt', v_batch.created_at,
        'updatedAt', v_batch.updated_at,
        'version', v_batch.version,
        'counts', v_counts,
        'items', v_items
      )
    );

    v_total_items := v_total_items + coalesce((v_counts ->> 'total')::integer, 0);
  end loop;

  select count(*)::integer into v_total_batches from app_private.legacy_migration_batches
   where p_batch_id is null or id = p_batch_id;

  select coalesce(
           jsonb_build_object(
             'items', count(*)::integer,
             'importedReadonly', count(*) filter (where stage = 'imported_readonly')::integer,
             'shadowCompared', count(*) filter (where stage = 'shadow_compared')::integer,
             'cutoverApproved', count(*) filter (where stage = 'cutover_approved')::integer,
             'activeInAurora', count(*) filter (where stage = 'active_in_aurora')::integer,
             'rolledBack', count(*) filter (where stage = 'rolled_back')::integer
           ),
           '{}'::jsonb
         )
    into v_totals
    from app_private.legacy_migration_items i
   where p_batch_id is null
      or i.batch_id = p_batch_id;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'batches', v_batches,
      'count', jsonb_array_length(v_batches),
      'totalBatches', v_total_batches,
      'totalItems', v_total_items,
      'totals', v_totals,
      'limit', v_limit,
      'note', '이관은 읽기 전용 수집과 비교 운전까지입니다. 레거시 예약을 멈추는 것과 외부 실행은 이 시스템이 대신하지 않습니다.'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7b. v1_set_legacy_source_verified — record that the legacy row was confirmed
--     A unit imported before its source could be checked is not lost: the row is
--     still there with `source_verified=false`, and only this call can raise it.
--     The cutover gate reads the same flag, so the screen and the RPC agree.
-- ---------------------------------------------------------------------------
create or replace function public.v1_set_legacy_source_verified(
  p_item_id uuid,
  p_verified boolean,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_item app_private.legacy_migration_items;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '출처 확인 기록은 관리자만 남깁니다.');
  end if;

  if p_verified is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '확인 여부를 지정해야 합니다.', jsonb_build_object('field', 'p_verified')
    );
  end if;

  if v_note is not null and (character_length(v_note) > 500 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '메모는 500자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note')
    );
  end if;

  select * into v_item from app_private.legacy_migration_items i where i.id = p_item_id for update;

  if v_item.id is null then
    return app_private.json_response(
      false, 'NOT_FOUND', '이관 단위를 찾지 못했습니다.', jsonb_build_object('field', 'p_item_id')
    );
  end if;

  if v_item.stage = 'rolled_back' then
    return app_private.json_response(
      false, 'CONFLICT', '원복된 단위에서는 출처 확인을 바꾸지 않습니다.',
      jsonb_build_object('reason', 'ITEM_ROLLED_BACK', 'itemId', v_item.id)
    );
  end if;

  update app_private.legacy_migration_items
     set source_verified = p_verified,
         version = version + 1
   where id = v_item.id
  returning * into v_item;

  perform app_private.legacy_batch_refresh(v_item.batch_id);
  select * into v_item from app_private.legacy_migration_items i where i.id = v_item.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.source_verified',
    'legacy_migration_item',
    v_item.id,
    'info',
    jsonb_build_object(
      'verified', p_verified,
      'sourceSystem', v_item.source_system,
      'sourceId', v_item.source_id,
      'note', v_note
    )
  );

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'item', app_private.legacy_item_json(v_item),
      'note', case
        when p_verified then '출처를 확인한 것으로 기록했습니다. 비교 운전과 전환 승인의 선행 조건 하나를 채웠습니다.'
        else '출처 미확인으로 되돌렸습니다. 이 단위는 전환할 수 없습니다.'
      end
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Grants — the six P8 RPCs to authenticated only
-- ---------------------------------------------------------------------------
revoke all on function public.v1_import_legacy_batch(text, text, jsonb, text, text, uuid) from public;
revoke all on function public.v1_import_legacy_batch(text, text, jsonb, text, text, uuid) from anon;
grant execute on function public.v1_import_legacy_batch(text, text, jsonb, text, text, uuid) to authenticated;

revoke all on function public.v1_record_shadow_comparison(uuid, jsonb, text, uuid) from public;
revoke all on function public.v1_record_shadow_comparison(uuid, jsonb, text, uuid) from anon;
grant execute on function public.v1_record_shadow_comparison(uuid, jsonb, text, uuid) to authenticated;

revoke all on function public.v1_approve_cutover_unit(uuid, text, boolean, boolean, bigint, uuid) from public;
revoke all on function public.v1_approve_cutover_unit(uuid, text, boolean, boolean, bigint, uuid) from anon;
grant execute on function public.v1_approve_cutover_unit(uuid, text, boolean, boolean, bigint, uuid) to authenticated;

revoke all on function public.v1_rollback_cutover_unit(uuid, text, bigint, uuid) from public;
revoke all on function public.v1_rollback_cutover_unit(uuid, text, bigint, uuid) from anon;
grant execute on function public.v1_rollback_cutover_unit(uuid, text, bigint, uuid) to authenticated;

revoke all on function public.v1_list_migration_batches(integer, uuid, boolean) from public;
revoke all on function public.v1_list_migration_batches(integer, uuid, boolean) from anon;
grant execute on function public.v1_list_migration_batches(integer, uuid, boolean) to authenticated;

revoke all on function public.v1_set_legacy_source_verified(uuid, boolean, text) from public;
revoke all on function public.v1_set_legacy_source_verified(uuid, boolean, text) from anon;
grant execute on function public.v1_set_legacy_source_verified(uuid, boolean, text) to authenticated;

-- Internal helpers stay unreachable from anon/authenticated.
revoke all on function app_private.legacy_item_idempotency_key(text, text) from public;
revoke all on function app_private.legacy_item_idempotency_key(text, text) from anon;
revoke all on function app_private.legacy_item_idempotency_key(text, text) from authenticated;

revoke all on function app_private.legacy_timestamp(text) from public;
revoke all on function app_private.legacy_timestamp(text) from anon;
revoke all on function app_private.legacy_timestamp(text) from authenticated;

revoke all on function app_private.legacy_batch_stage(uuid) from public;
revoke all on function app_private.legacy_batch_stage(uuid) from anon;
revoke all on function app_private.legacy_batch_stage(uuid) from authenticated;

revoke all on function app_private.legacy_batch_refresh(uuid) from public;
revoke all on function app_private.legacy_batch_refresh(uuid) from anon;
revoke all on function app_private.legacy_batch_refresh(uuid) from authenticated;

revoke all on function app_private.legacy_latest_comparison(uuid) from public;
revoke all on function app_private.legacy_latest_comparison(uuid) from anon;
revoke all on function app_private.legacy_latest_comparison(uuid) from authenticated;

revoke all on function app_private.legacy_comparison_json(app_private.legacy_migration_comparisons) from public;
revoke all on function app_private.legacy_comparison_json(app_private.legacy_migration_comparisons) from anon;
revoke all on function app_private.legacy_comparison_json(app_private.legacy_migration_comparisons) from authenticated;

revoke all on function app_private.legacy_cutover_blockers(app_private.legacy_migration_items) from public;
revoke all on function app_private.legacy_cutover_blockers(app_private.legacy_migration_items) from anon;
revoke all on function app_private.legacy_cutover_blockers(app_private.legacy_migration_items) from authenticated;

revoke all on function app_private.legacy_item_json(app_private.legacy_migration_items) from public;
revoke all on function app_private.legacy_item_json(app_private.legacy_migration_items) from anon;
revoke all on function app_private.legacy_item_json(app_private.legacy_migration_items) from authenticated;

commit;
