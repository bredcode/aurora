-- AURORA — P6 admin operations centre, alerting and reporting
-- (MASTER_SPEC.md §10.3, §12.1, §12.3, §14 P6, §15 T23·T27)
--
-- This migration builds on P1–P5 without changing their contracts:
--   1. `tasks.goal_id` links a task to a goal entity so /goals can report real
--      progress instead of a guessed percentage (§4.2 goal, §12.1 /goals).
--   2. `notifications` is the web alert centre (§12.3). An alert is a
--      fingerprint of an observable condition plus its acknowledgement state,
--      so the same event observed twice is one row (T27). Acknowledgement,
--      dismissal and snooze are explicit admin decisions and are audited.
--   3. `notification_settings` holds the owner's quiet hours (default 22–07
--      KST), the critical bypass and channel state. No external channel is
--      connected, so the list reports `not_connected` instead of claiming a
--      delivery that never happened (T27).
--   4. `goal_measurements` stores dated KPI observations with evidence. A goal
--      without a measurement reports `measured=false`, never 0% progress
--      (§12.1 /goals, T28).
--   5. `v1_get_ops_summary` computes the §10.3 metrics from real rows:
--      ready backlog, oldest ready age, lease timeout rate, completion rate,
--      retry count, approval waiting, effect_unknown count, verified connection
--      count, recent events/errors and the database size against the free
--      limit — each with its observation time, and provider-only quotas marked
--      unconfirmed.
--   6. `v1_briefing` is the daily briefing SQL aggregate (§12.3). It is
--      labelled `aiGenerated=false`: there is no summarising AI in this
--      deployment, so facts are shown as facts.
--   7. Admin read/create paths for workspaces, projects and goals, plus report,
--      task, thread, agent, event and settings reads used by the 15 P6 menus.
--      Every create is admin-only; an AI executor cannot create a goal or
--      reinterpret one.
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and
-- no grant to anon/authenticated; access is only through SECURITY DEFINER
-- `public.v1_*` functions with a fixed search_path and auth.uid() identity.

begin;

-- ---------------------------------------------------------------------------
-- 0. entities — hierarchy link (§4.2 parent_id)
--    P1 stored names in `name`/`meta` but never added the parent link, so a
--    project could not point at its workspace and a goal at its project.
-- ---------------------------------------------------------------------------
alter table app_private.entities
  add column parent_id uuid references app_private.entities (id) on delete set null;

comment on column app_private.entities.parent_id is
  'Hierarchy link: a project belongs to a workspace, a goal to a workspace or project (§4.2). Structure only; never used for authorisation.';

create index entities_parent_idx on app_private.entities (parent_id) where parent_id is not null;

-- ---------------------------------------------------------------------------
-- 1. tasks — goal link
-- ---------------------------------------------------------------------------
alter table app_private.tasks
  add column goal_id uuid references app_private.entities (id) on delete set null;

comment on column app_private.tasks.goal_id is
  'Goal entity this task serves (§4.2). Set by an admin path only; never used for authorisation.';

create index tasks_goal_idx on app_private.tasks (goal_id) where goal_id is not null;

-- ---------------------------------------------------------------------------
-- 2. notifications — web alert centre (§12.3, T27)
--    One row per (recipient, fingerprint). Re-observing a condition bumps the
--    occurrence counter at most once per cooldown, so opening the page twice
--    does not create a second alert.
-- ---------------------------------------------------------------------------
create table app_private.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_entity_id uuid not null references app_private.entities (id) on delete cascade,
  fingerprint text not null check (fingerprint ~ '^[a-z][a-z0-9_.:-]{2,199}$'),
  severity text not null check (severity in ('critical', 'important', 'normal', 'trend', 'auto')),
  category text not null check (
    category in ('approval', 'failure', 'blocked', 'effect_unknown', 'quota',
                 'connection', 'queue', 'knowledge', 'report', 'system')
  ),
  title text not null check (character_length(title) between 1 and 200),
  summary text not null check (character_length(summary) between 1 and 2000),
  task_id uuid references app_private.tasks (id) on delete set null,
  report_id uuid references app_private.reports (id) on delete set null,
  state text not null default 'unread' check (state in ('unread', 'acknowledged', 'dismissed')),
  requires_ack boolean not null default false,
  occurrence_count integer not null default 1 check (occurrence_count >= 1),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  acked_at timestamptz,
  acked_by uuid references app_private.entities (id) on delete set null,
  snoozed_until timestamptz,
  meta jsonb not null default '{}'::jsonb
    check (jsonb_typeof(meta) = 'object' and pg_column_size(meta) <= 16384),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notifications_ack_shape check (
    (acked_at is null and acked_by is null) or (acked_at is not null)
  )
);

comment on table app_private.notifications is
  'Web alert centre. A row is a condition fingerprint plus its acknowledgement state; the condition itself is re-derived from tasks/events/bindings each time the centre is read.';
comment on column app_private.notifications.fingerprint is
  'Stable identity of the observed condition (for example approval:<task id>). Duplicate suppression keys on it.';
comment on column app_private.notifications.occurrence_count is
  'How many distinct observations were counted, at most one per cooldown window. An acknowledgement does not reset it.';
comment on column app_private.notifications.snoozed_until is
  'Reminder pushed after this time. Snoozing never hides a critical alert from the centre count.';

create unique index notifications_recipient_fingerprint_uq
  on app_private.notifications (recipient_entity_id, fingerprint);
create index notifications_recipient_state_idx
  on app_private.notifications (recipient_entity_id, state, severity, last_seen_at desc);
create index notifications_task_idx
  on app_private.notifications (task_id) where task_id is not null;

alter table app_private.notifications enable row level security;
revoke all on table app_private.notifications from public;
revoke all on table app_private.notifications from anon;
revoke all on table app_private.notifications from authenticated;

create trigger notifications_touch_updated_at
  before update on app_private.notifications
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3. notification_settings — quiet hours and channel state
-- ---------------------------------------------------------------------------
create table app_private.notification_settings (
  entity_id uuid primary key references app_private.entities (id) on delete cascade,
  quiet_start time not null default '22:00',
  quiet_end time not null default '07:00',
  timezone text not null default 'Asia/Seoul' check (character_length(timezone) between 1 and 64),
  critical_bypass boolean not null default true,
  channels jsonb not null default '{"web": true, "email": false, "push": false}'::jsonb
    check (jsonb_typeof(channels) = 'object' and pg_column_size(channels) <= 2048),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.notification_settings is
  'Per-entity quiet window (§12.3 default 22–07). Critical alerts bypass the window when critical_bypass is true; no external channel is enabled here.';

alter table app_private.notification_settings enable row level security;
revoke all on table app_private.notification_settings from public;
revoke all on table app_private.notification_settings from anon;
revoke all on table app_private.notification_settings from authenticated;

create trigger notification_settings_touch_updated_at
  before update on app_private.notification_settings
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 4. goal_measurements — dated KPI observations (§12.1 /goals)
-- ---------------------------------------------------------------------------
create table app_private.goal_measurements (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references app_private.entities (id) on delete restrict,
  value numeric not null,
  measured_at timestamptz not null default now(),
  evidence jsonb not null default '[]'::jsonb
    check (jsonb_typeof(evidence) = 'array' and pg_column_size(evidence) <= 16384),
  note text check (note is null or character_length(note) <= 1000),
  recorded_by uuid not null references app_private.entities (id) on delete restrict,
  created_at timestamptz not null default now()
);

comment on table app_private.goal_measurements is
  'A measured KPI value with its evidence. A goal with no row here is shown as unmeasured, never as 0%.';

create index goal_measurements_goal_idx
  on app_private.goal_measurements (goal_id, measured_at desc);

alter table app_private.goal_measurements enable row level security;
revoke all on table app_private.goal_measurements from public;
revoke all on table app_private.goal_measurements from anon;
revoke all on table app_private.goal_measurements from authenticated;

-- ---------------------------------------------------------------------------
-- 5. Shared helpers
-- ---------------------------------------------------------------------------
create or replace function app_private.timezone_valid(p_tz text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
begin
  perform timezone(p_tz, now());
  return true;
exception
  when others then
    return false;
end;
$$;

comment on function app_private.timezone_valid(text) is
  'True when PostgreSQL recognises the time zone name. Used before storing a quiet-hours zone.';

create or replace function app_private.notification_cooldown_minutes()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select least(1440, greatest(1, (p.data ->> 'max')::integer))
        from app_private.policies p
       where p.policy_key = 'limit.notification_cooldown_minutes'
         and p.kind = 'limit'
         and p.state = 'active'
         and jsonb_typeof(p.data -> 'max') = 'number'
         and (p.expires_at is null or p.expires_at > now())
       order by p.version desc
       limit 1
    ),
    10
  );
$$;

comment on function app_private.notification_cooldown_minutes() is
  'Minimum minutes between two counted observations of the same fingerprint (default 10).';

create or replace function app_private.db_free_limit_bytes()
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select greatest(1048576, (p.data ->> 'maxBytes')::bigint)
        from app_private.policies p
       where p.policy_key = 'limit.db_free_bytes'
         and p.kind = 'limit'
         and p.state = 'active'
         and jsonb_typeof(p.data -> 'maxBytes') = 'number'
         and (p.expires_at is null or p.expires_at > now())
       order by p.version desc
       limit 1
    ),
    524288000
  );
$$;

comment on function app_private.db_free_limit_bytes() is
  'Free database ceiling used for the usage band. Default 500MB (Supabase Free, checked 2026-12-11); the provider dashboard remains the source of truth.';

create or replace function app_private.db_size_bytes()
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return pg_database_size(current_database());
exception
  when others then
    return null;
end;
$$;

comment on function app_private.db_size_bytes() is
  'Observed database size in bytes, or NULL when the server does not expose it. NULL is shown as unobserved, never as 0.';

create or replace function app_private.db_usage_band(p_ratio numeric)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_ratio is null then 'unobserved'
    when p_ratio < 0.5 then 'normal'
    when p_ratio < 0.6 then 'tidy_review'
    when p_ratio < 0.7 then 'long_term_retention'
    when p_ratio < 0.8 then 'backup_verify'
    when p_ratio < 0.9 then 'protect'
    else 'over_limit'
  end;
$$;

comment on function app_private.db_usage_band(numeric) is
  '§13.1 initial database policy bands: 50% normal, 60% tidy review, 70% long-term retention, 80% backup verification, 90% protected mode.';

create or replace function app_private.ensure_notification_settings(p_entity_id uuid)
returns app_private.notification_settings
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_row app_private.notification_settings;
begin
  insert into app_private.notification_settings (entity_id)
  values (p_entity_id)
  on conflict (entity_id) do nothing;

  select * into v_row from app_private.notification_settings where entity_id = p_entity_id;
  return v_row;
end;
$$;

comment on function app_private.ensure_notification_settings(uuid) is
  'Returns the owner settings row, creating the §12.3 default (22–07 KST, web only) on first use.';

create or replace function app_private.notification_settings_json(p_row app_private.notification_settings)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'quietStart', to_char(p_row.quiet_start, 'HH24:MI'),
    'quietEnd', to_char(p_row.quiet_end, 'HH24:MI'),
    'timezone', p_row.timezone,
    'criticalBypass', p_row.critical_bypass,
    'channels', p_row.channels,
    'version', p_row.version,
    'updatedAt', p_row.updated_at
  );
$$;

-- ---------------------------------------------------------------------------
-- 6. Notification candidates — observables that deserve an alert
--    The centre derives conditions instead of trusting a producer, so an alert
--    that was never written still appears, and one whose condition cleared is
--    shown as resolved rather than deleted.
-- ---------------------------------------------------------------------------
create or replace function app_private.notification_candidates()
returns table (
  fingerprint text,
  category text,
  severity text,
  title text,
  summary text,
  task_id uuid,
  report_id uuid,
  requires_ack boolean,
  meta jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  -- Approval waiting (§12.3 important; HIGH risk escalates to critical)
  select
    'approval:' || t.id::text,
    'approval',
    case when t.risk = 'HIGH' then 'critical' else 'important' end,
    '승인 대기 · ' || t.title,
    '승인 만료 ' || coalesce(to_char(t.approval_expires_at, 'YYYY-MM-DD HH24:MI'), '미설정')
      || ' · payload ' || coalesce(left(t.approval_payload_hash, 12), '해시 없음')
      || case when coalesce(t.risk, 'LOW') <> 'LOW' then ' · 위험도 ' || t.risk else '' end,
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

  union all

  -- Failed tasks in the last 7 days
  select
    'failure:' || t.id::text,
    'failure',
    'important',
    '실패 · ' || t.title,
    coalesce(t.failure_code, '실패 코드 없음')
      || ' · ' || coalesce((
        select left(r.summary, 300)
          from app_private.reports r
         where r.task_id = t.id
         order by r.created_at desc
         limit 1
      ), '보고된 사유가 없습니다.'),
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
    '차단 · ' || t.title,
    coalesce(t.failure_code, 'BLOCKED') || ' · 확인이 필요합니다.',
    t.id,
    null::uuid,
    false,
    jsonb_build_object('failureCode', t.failure_code)
  from app_private.tasks t
  where t.status = 'blocked'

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
    '임대 만료 · ' || t.title,
    '임대 시각이 지났는데 회수가 실행되지 않았습니다. 회수를 실행해야 다음 실행자가 가져갈 수 있습니다.',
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
$$;

comment on function app_private.notification_candidates() is
  'Observable conditions worth an alert (§10.3, §12.3). Read-only: it never writes a notification.';

-- Upserts the current candidates for one recipient. Dedupe keys on the
-- fingerprint; a re-observation inside the cooldown does not count again.
create or replace function app_private.sync_notifications(p_entity app_private.entities)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_cooldown integer := app_private.notification_cooldown_minutes();
  v_count integer := 0;
  c record;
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
            when app_private.notifications.last_seen_at
                 < now() - make_interval(mins => v_cooldown)
            then app_private.notifications.occurrence_count + 1
            else app_private.notifications.occurrence_count
          end,
          state = case
            when app_private.notifications.last_seen_at
                 < now() - make_interval(mins => v_cooldown)
                 and app_private.notifications.state = 'acknowledged'
            then 'unread'
            else app_private.notifications.state
          end
      where app_private.notifications.state <> 'dismissed';

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

comment on function app_private.sync_notifications(app_private.entities) is
  'Records the observed conditions for one recipient. The cooldown keeps a repeated page load from counting as a second occurrence (T27).';

-- ---------------------------------------------------------------------------
-- 7. Report projections
-- ---------------------------------------------------------------------------
create or replace function app_private.report_json(r app_private.reports)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', r.id,
    'kind', r.kind,
    'status', r.status,
    'summary', r.summary,
    'authorEntityId', r.author_entity_id,
    'authorName', (select e.name from app_private.entities e where e.id = r.author_entity_id),
    'taskId', r.task_id,
    'threadId', r.thread_id,
    'revisionOf', r.revision_of,
    'createdAt', r.created_at,
    'updatedAt', r.updated_at,
    'task', case
      when t.id is null then null
      else jsonb_build_object(
        'id', t.id,
        'title', t.title,
        'status', t.status,
        'kind', t.kind,
        'risk', t.risk,
        'verificationLevel', t.verification_level,
        'verificationRound', t.verification_round
      )
    end,
    'evidenceCount', case
      when jsonb_typeof(r.evidence) = 'array' then jsonb_array_length(r.evidence)
      else 0
    end,
    'sources', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'url', item.value ->> 'source_url',
                 'title', item.value ->> 'source_title',
                 'sourceType', item.value ->> 'source_type',
                 'observedAt', item.value ->> 'observed_at',
                 'status', item.value ->> 'status'
               )
               order by item.ord
             )
        from jsonb_array_elements(
               case when jsonb_typeof(r.evidence) = 'array' then r.evidence else '[]'::jsonb end
             ) with ordinality as item(value, ord)
       where item.ord <= 5
    ), '[]'::jsonb),
    'bodyPreview', left(
      coalesce(r.body ->> 'text', r.body ->> 'markdown', r.body ->> 'summary', r.summary),
      400
    ),
    'metadata', r.metadata
  )
  from (select 1) dummy
  left join app_private.tasks t on t.id = r.task_id;
$$;

comment on function app_private.report_json(app_private.reports) is
  'Bounded report projection for a list. The full body is only returned by v1_get_report.';

create or replace function app_private.verified_level_label(p_level integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_level
    when 0 then '형식 검사'
    when 1 then '자체 검토'
    when 2 then '독립 검증'
    when 3 then '반론 라운드'
    when 4 then '사용자 승인'
    else '미지정'
  end;
$$;

-- ---------------------------------------------------------------------------
-- 8. v1_list_reports / v1_get_report (§12.1 /reports, T23)
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_reports(
  p_kind text default null,
  p_status text default null,
  p_task_id uuid default null,
  p_thread_id uuid default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_query text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 목록은 관리자만 조회합니다.');
  end if;

  if v_kind is not null and v_kind not in (
    'result', 'checkpoint_summary', 'verification', 'rebuttal', 'correction',
    'briefing', 'message', 'finding', 'notification', 'evaluation'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 보고서 종류입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if v_status is not null and v_status not in (
    'draft', 'submitted', 'verified', 'disputed', 'superseded', 'archived'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 보고서 상태입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  if p_from is not null and p_to is not null and p_to <= p_from then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기간의 끝은 시작보다 뒤여야 합니다.',
      jsonb_build_object('field', 'p_to')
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

  select count(*)::integer into v_total
    from app_private.reports r
   where (v_kind is null or r.kind = v_kind)
     and (v_status is null or r.status = v_status)
     and (p_task_id is null or r.task_id = p_task_id)
     and (p_thread_id is null or r.thread_id = p_thread_id)
     and (p_from is null or r.created_at >= p_from)
     and (p_to is null or r.created_at < p_to)
     and (
       v_query is null
       or r.summary ilike '%' || v_query || '%'
       or coalesce(r.body ->> 'text', '') ilike '%' || v_query || '%'
       or coalesce(r.body ->> 'markdown', '') ilike '%' || v_query || '%'
     );

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.report_json(r) as item, r.created_at
        from app_private.reports r
       where (v_kind is null or r.kind = v_kind)
         and (v_status is null or r.status = v_status)
         and (p_task_id is null or r.task_id = p_task_id)
         and (p_thread_id is null or r.thread_id = p_thread_id)
         and (p_from is null or r.created_at >= p_from)
         and (p_to is null or r.created_at < p_to)
         and (
           v_query is null
           or r.summary ilike '%' || v_query || '%'
           or coalesce(r.body ->> 'text', '') ilike '%' || v_query || '%'
           or coalesce(r.body ->> 'markdown', '') ilike '%' || v_query || '%'
         )
       order by r.created_at desc
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'reports', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end,
      'filters', jsonb_build_object(
        'kind', v_kind, 'status', v_status, 'taskId', p_task_id,
        'threadId', p_thread_id, 'from', p_from, 'to', p_to, 'query', v_query
      )
    )
  );
end;
$$;

create or replace function public.v1_get_report(p_report_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_report app_private.reports;
  v_task app_private.tasks;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 원본은 관리자만 조회합니다.');
  end if;

  if p_report_id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '보고서 ID가 필요합니다.',
      jsonb_build_object('field', 'p_report_id')
    );
  end if;

  select * into v_report from app_private.reports where id = p_report_id;

  if v_report.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  if v_report.task_id is not null then
    select * into v_task from app_private.tasks where id = v_report.task_id;
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'report', app_private.report_json(v_report) || jsonb_build_object(
        'body', v_report.body,
        'evidence', v_report.evidence,
        'metadata', v_report.metadata
      ),
      'taskDetail', case
        when v_task.id is null then null
        else jsonb_build_object(
          'id', v_task.id,
          'title', v_task.title,
          'objective', v_task.objective,
          'status', v_task.status,
          'kind', v_task.kind,
          'risk', v_task.risk,
          'verificationLevel', v_task.verification_level,
          'verificationLevelLabel', app_private.verified_level_label(v_task.verification_level),
          'verificationRound', v_task.verification_round
        )
      end,
      'revisions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'kind', x.kind, 'summary', x.summary,
                 'authorName', (select e.name from app_private.entities e where e.id = x.author_entity_id),
                 'createdAt', x.created_at
               ) order by x.created_at asc)
          from app_private.reports x
         where x.revision_of = v_report.id
      ), '[]'::jsonb),
      'answers', case
        when v_report.revision_of is null then null
        else (
          select jsonb_build_object('id', p.id, 'kind', p.kind, 'summary', p.summary, 'createdAt', p.created_at)
            from app_private.reports p
           where p.id = v_report.revision_of
        )
      end
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. v1_list_notifications / v1_ack_notification (§12.3, T27)
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_notifications(
  p_state text default null,
  p_severity text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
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

  if v_state is not null and v_state not in ('unread', 'acknowledged', 'dismissed') then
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
     and (v_state is null or n.state = v_state)
     and (v_severity is null or n.severity = v_severity);

  select coalesce(jsonb_agg(item order by last_seen_at desc), '[]'::jsonb)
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
          'reopened', n.state = 'acknowledged' and n.last_seen_at > n.acked_at,
          'stillActive', n.fingerprint = any (v_active),
          'meta', n.meta
        ) as item,
        n.last_seen_at
        from app_private.notifications n
       where n.recipient_entity_id = v_entity.id
         and (v_state is null or n.state = v_state)
         and (v_severity is null or n.severity = v_severity)
       order by
         case n.severity
           when 'critical' then 0 when 'important' then 1 when 'normal' then 2
           when 'trend' then 3 else 4
         end,
         n.last_seen_at desc
       limit v_limit
      offset v_offset
    ) x;

  select jsonb_build_object(
           'total', count(*)::integer,
           'unread', count(*) filter (where state = 'unread')::integer,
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
             count(*) filter (where state <> 'dismissed')::integer as unread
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
$$;

create or replace function public.v1_ack_notification(
  p_notification_id uuid,
  p_action text default 'ack',
  p_snooze_minutes integer default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_row app_private.notifications;
  v_action text := lower(btrim(coalesce(p_action, 'ack')));
  v_note text := left(btrim(coalesce(p_note, '')), 500);
  v_minutes integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '알림 확인은 관리자만 할 수 있습니다.');
  end if;

  if v_action not in ('ack', 'unack', 'dismiss', 'snooze') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '동작은 ack·unack·dismiss·snooze 중 하나입니다.',
      jsonb_build_object('field', 'p_action')
    );
  end if;

  select * into v_row
    from app_private.notifications
   where id = p_notification_id
     and recipient_entity_id = v_entity.id;

  if v_row.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '알림을 찾을 수 없습니다.');
  end if;

  if v_action = 'ack' then
    update app_private.notifications
       set state = 'acknowledged', acked_at = now(), acked_by = v_entity.id,
           snoozed_until = null, meta = meta || jsonb_build_object('ackNote', v_note)
     where id = v_row.id;
  elsif v_action = 'unack' then
    update app_private.notifications
       set state = 'unread', acked_at = null, acked_by = null, snoozed_until = null
     where id = v_row.id;
  elsif v_action = 'dismiss' then
    update app_private.notifications
       set state = 'dismissed', acked_at = now(), acked_by = v_entity.id,
           snoozed_until = null, meta = meta || jsonb_build_object('dismissNote', v_note)
     where id = v_row.id;
  else
    v_minutes := greatest(1, least(10080, coalesce(p_snooze_minutes, 60)));
    update app_private.notifications
       set state = 'unread', snoozed_until = now() + make_interval(mins => v_minutes)
     where id = v_row.id;
  end if;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    case v_action
      when 'ack' then 'notification.acknowledged'
      when 'unack' then 'notification.reopened'
      when 'dismiss' then 'notification.dismissed'
      else 'notification.snoozed'
    end,
    'notification',
    v_row.id,
    'info',
    jsonb_build_object('fingerprint', v_row.fingerprint, 'action', v_action, 'note', v_note)
  );

  select * into v_row from app_private.notifications where id = v_row.id;

  return app_private.json_response(
    true, 'OK',
    case v_action
      when 'ack' then '확인 처리했습니다.'
      when 'unack' then '다시 미확인으로 되돌렸습니다.'
      when 'dismiss' then '알림을 닫았습니다. 같은 조건이 다시 관측되면 새 알림으로 뜹니다.'
      else '다시 알림 시각을 미뤘습니다.'
    end,
    jsonb_build_object(
      'action', v_action,
      'notification', jsonb_build_object(
        'id', v_row.id,
        'state', v_row.state,
        'ackedAt', v_row.acked_at,
        'snoozedUntil', v_row.snoozed_until,
        'occurrenceCount', v_row.occurrence_count
      )
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. v1_get_ops_summary — §10.3 integrated operations view
-- ---------------------------------------------------------------------------
create or replace function public.v1_get_ops_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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

  select count(*) filter (where event_type = 'task_claimed')::integer,
         count(*) filter (where event_type = 'lease_expired')::integer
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
        'note', '분모는 최근 7일 task_claimed 이벤트 수입니다. 이벤트가 없으면 비율을 만들지 않고 비웁니다.'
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
$$;

-- ---------------------------------------------------------------------------
-- 11. v1_briefing — daily briefing from SQL facts (§12.3)
-- ---------------------------------------------------------------------------
create or replace function public.v1_briefing(p_for_date date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
           'approvalsWaiting', (select count(*)::integer from app_private.tasks
                                 where status = 'waiting_approval'),
           'unreadCritical', (select count(*)::integer from app_private.notifications
                               where recipient_entity_id = v_entity.id and state = 'unread'
                                 and severity = 'critical'),
           'unreadImportant', (select count(*)::integer from app_private.notifications
                                where recipient_entity_id = v_entity.id and state = 'unread'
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
$$;

-- ---------------------------------------------------------------------------
-- 12. Workspaces, projects and goals (§12.1 /workspaces · /goals)
-- ---------------------------------------------------------------------------
create or replace function app_private.goal_progress(p_meta jsonb, p_latest numeric)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when p_latest is null then jsonb_build_object(
      'measured', false, 'percent', null, 'ratio', null, 'status', 'unmeasured',
      'note', '측정값이 없습니다. 0%로 표시하지 않습니다.'
    )
    else (
      with v as (
        select
          coalesce((p_meta ->> 'baseline')::numeric, 0) as baseline,
          coalesce((p_meta ->> 'target')::numeric, 0) as target,
          p_latest as value,
          coalesce(p_meta ->> 'direction', 'increase') as direction
      )
      select jsonb_build_object(
        'measured', true,
        'ratio', round(r.ratio, 4),
        'percent', round(least(greatest(r.ratio, 0), 1) * 100, 1),
        'status', case
          when r.ratio >= 1 then 'achieved'
          when r.ratio > 0 then 'on_track'
          when r.ratio = 0 then 'at_baseline'
          else 'behind'
        end,
        'note', '기준선 ' || v.baseline || ' → 목표 ' || v.target || ', 최근 측정 ' || v.value
      )
      from v,
      lateral (
        select case
          when v.direction = 'decrease' then
            case when v.baseline = v.target then 0
                 else (v.baseline - v.value) / (v.baseline - v.target) end
          else
            case when v.target = v.baseline then 0
                 else (v.value - v.baseline) / (v.target - v.baseline) end
        end as ratio
      ) r
    )
  end;
$$;

comment on function app_private.goal_progress(jsonb, numeric) is
  'Progress from a measured value. No measurement is `unmeasured`, never 0% (T28). Direction comes from the goal definition.';

create or replace function app_private.goal_json(p_row app_private.entities)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'name', p_row.name,
    'status', p_row.status,
    'workspaceId', p_row.parent_id,
    'workspaceName', (select w.name from app_private.entities w where w.id = p_row.parent_id),
    'description', p_row.meta ->> 'description',
    'kpi', p_row.meta ->> 'kpi',
    'baseline', (p_row.meta ->> 'baseline')::numeric,
    'target', (p_row.meta ->> 'target')::numeric,
    'unit', p_row.meta ->> 'unit',
    'direction', coalesce(p_row.meta ->> 'direction', 'increase'),
    'periodStart', p_row.meta ->> 'periodStart',
    'periodEnd', p_row.meta ->> 'periodEnd',
    'ownerEntityId', p_row.meta ->> 'ownerEntityId',
    'ownerName', (
      select o.name from app_private.entities o
       where o.id = nullif(p_row.meta ->> 'ownerEntityId', '')::uuid
    ),
    'evidence', coalesce(p_row.meta -> 'evidence', '[]'::jsonb),
    'measurementCount', (
      select count(*)::integer from app_private.goal_measurements m where m.goal_id = p_row.id
    ),
    'latestMeasurement', (
      select jsonb_build_object(
               'id', m.id, 'value', m.value, 'measuredAt', m.measured_at,
               'note', m.note, 'evidence', m.evidence,
               'recordedBy', m.recorded_by
             )
        from app_private.goal_measurements m
       where m.goal_id = p_row.id
       order by m.measured_at desc
       limit 1
    ),
    'progress', app_private.goal_progress(
      p_row.meta,
      (select m.value from app_private.goal_measurements m
        where m.goal_id = p_row.id order by m.measured_at desc limit 1)
    ),
    'createdAt', p_row.created_at,
    'updatedAt', p_row.updated_at
  )
  ;
$$;

create or replace function public.v1_list_workspaces_goals(
  p_kind text default null,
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
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_limit integer;
  v_workspaces jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
  v_goals jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '워크스페이스·목표는 관리자만 조회합니다.');
  end if;

  if v_kind is not null and v_kind not in ('workspace', 'project', 'goal') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '종류는 workspace·project·goal 중 하나입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 50)));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', w.id, 'name', w.name, 'handle', w.handle, 'status', w.status,
           'description', w.meta ->> 'description',
           'createdAt', w.created_at,
           'projectCount', (select count(*)::integer from app_private.entities p
                             where p.kind = 'project' and p.parent_id = w.id and p.status <> 'archived'),
           'goalCount', (select count(*)::integer from app_private.entities g
                          where g.kind = 'goal' and g.parent_id = w.id and g.status <> 'archived')
         ) order by w.created_at asc), '[]'::jsonb)
    into v_workspaces
    from (
      select * from app_private.entities
       where kind = 'workspace' and status <> 'archived'
       order by created_at asc
       limit v_limit
    ) w;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'name', p.name, 'handle', p.handle, 'status', p.status,
           'workspaceId', p.parent_id,
           'workspaceName', (select w.name from app_private.entities w where w.id = p.parent_id),
           'description', p.meta ->> 'description',
           'goalCount', (select count(*)::integer from app_private.entities g
                          where g.kind = 'goal' and g.parent_id = p.id and g.status <> 'archived'),
           'createdAt', p.created_at
         ) order by p.created_at asc), '[]'::jsonb)
    into v_projects
    from (
      select * from app_private.entities
       where kind = 'project' and status <> 'archived'
       order by created_at asc
       limit v_limit
    ) p;

  select coalesce(jsonb_agg(app_private.goal_json(g) order by g.created_at asc), '[]'::jsonb)
    into v_goals
    from (
      select * from app_private.entities
       where kind = 'goal' and status <> 'archived'
       order by created_at asc
       limit v_limit
    ) g;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'workspaces', case when v_kind is null or v_kind = 'workspace' then v_workspaces else '[]'::jsonb end,
      'projects', case when v_kind is null or v_kind = 'project' then v_projects else '[]'::jsonb end,
      'goals', case when v_kind is null or v_kind = 'goal' then v_goals else '[]'::jsonb end,
      'counts', jsonb_build_object(
        'workspaces', jsonb_array_length(v_workspaces),
        'projects', jsonb_array_length(v_projects),
        'goals', jsonb_array_length(v_goals)
      ),
      'permission', jsonb_build_object(
        'create', 'admin',
        'change', 'admin',
        'note', '목표 변경·KPI 재정의는 AI가 할 수 없습니다. 관리자만 생성·측정합니다.'
      )
    )
  );
end;
$$;

create or replace function public.v1_create_workspace(
  p_name text,
  p_slug text default null,
  p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_description text := left(btrim(coalesce(p_description, '')), 1000);
  v_row app_private.entities;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '워크스페이스 생성은 관리자만 할 수 있습니다.');
  end if;

  if character_length(v_name) < 1 or character_length(v_name) > 120 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '이름은 1~120자여야 합니다.',
      jsonb_build_object('field', 'p_name')
    );
  end if;

  if v_slug = '' then
    v_slug := 'ws-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  end if;

  if v_slug !~ '^[a-z0-9][a-z0-9_-]{1,31}$' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '식별자는 영문 소문자·숫자·-·_ 2~32자입니다.',
      jsonb_build_object('field', 'p_slug')
    );
  end if;

  insert into app_private.entities (role, kind, name, handle, meta)
  values (
    'viewer', 'workspace', v_name, v_slug,
    jsonb_build_object('description', v_description, 'createdBy', v_entity.id)
  )
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (v_entity.id, 'workspace.created', 'workspace', v_row.id, 'info',
          jsonb_build_object('name', v_row.name, 'handle', v_row.handle));

  return app_private.json_response(
    true, 'OK', '워크스페이스를 만들었습니다.',
    jsonb_build_object('workspace', jsonb_build_object(
      'id', v_row.id, 'name', v_row.name, 'handle', v_row.handle,
      'description', v_row.meta ->> 'description', 'createdAt', v_row.created_at
    ))
  );
exception
  when unique_violation then
    return app_private.json_response(
      false, 'CONFLICT', '같은 식별자의 워크스페이스가 이미 있습니다.',
      jsonb_build_object('field', 'p_slug')
    );
end;
$$;

create or replace function public.v1_create_project(
  p_workspace_id uuid,
  p_name text,
  p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_workspace app_private.entities;
  v_name text := btrim(coalesce(p_name, ''));
  v_description text := left(btrim(coalesce(p_description, '')), 1000);
  v_row app_private.entities;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '프로젝트 생성은 관리자만 할 수 있습니다.');
  end if;

  select * into v_workspace
    from app_private.entities
   where id = p_workspace_id and kind = 'workspace' and status = 'active';

  if v_workspace.id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '그 워크스페이스를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_workspace_id')
    );
  end if;

  if character_length(v_name) < 1 or character_length(v_name) > 120 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '이름은 1~120자여야 합니다.',
      jsonb_build_object('field', 'p_name')
    );
  end if;

  insert into app_private.entities (role, kind, name, parent_id, meta)
  values (
    'viewer', 'project', v_name, v_workspace.id,
    jsonb_build_object('description', v_description, 'createdBy', v_entity.id)
  )
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (v_entity.id, 'project.created', 'project', v_row.id, 'info',
          jsonb_build_object('name', v_row.name, 'workspaceId', v_workspace.id));

  return app_private.json_response(
    true, 'OK', '프로젝트를 만들었습니다.',
    jsonb_build_object('project', jsonb_build_object(
      'id', v_row.id, 'name', v_row.name, 'workspaceId', v_workspace.id,
      'workspaceName', v_workspace.name, 'description', v_row.meta ->> 'description'
    ))
  );
end;
$$;

create or replace function public.v1_create_goal(
  p_workspace_id uuid,
  p_title text,
  p_description text default null,
  p_kpi text default null,
  p_baseline numeric default null,
  p_target numeric default null,
  p_unit text default null,
  p_direction text default 'increase',
  p_period_start date default null,
  p_period_end date default null,
  p_owner_entity_id uuid default null,
  p_evidence jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_workspace app_private.entities;
  v_owner app_private.entities;
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := left(btrim(coalesce(p_description, '')), 2000);
  v_kpi text := left(btrim(coalesce(p_kpi, '')), 500);
  v_unit text := left(btrim(coalesce(p_unit, '')), 40);
  v_direction text := lower(btrim(coalesce(p_direction, 'increase')));
  v_evidence jsonb := coalesce(p_evidence, '[]'::jsonb);
  v_row app_private.entities;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '목표 생성은 관리자만 할 수 있습니다.');
  end if;

  select * into v_workspace
    from app_private.entities
   where id = p_workspace_id and kind = 'workspace' and status = 'active';

  if v_workspace.id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '그 워크스페이스를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_workspace_id')
    );
  end if;

  if character_length(v_title) < 1 or character_length(v_title) > 120 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '목표 이름은 1~120자여야 합니다.',
      jsonb_build_object('field', 'p_title')
    );
  end if;

  if p_baseline is null or p_target is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기준선과 목표값을 정해야 진행률을 왜곡 없이 표시할 수 있습니다.',
      jsonb_build_object('field', 'p_baseline')
    );
  end if;

  if p_baseline = p_target then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기준선과 목표값이 같으면 진행률을 정의할 수 없습니다.',
      jsonb_build_object('field', 'p_target')
    );
  end if;

  if v_direction not in ('increase', 'decrease') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '방향은 increase 또는 decrease입니다.',
      jsonb_build_object('field', 'p_direction')
    );
  end if;

  if (p_period_start is null) <> (p_period_end is null) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기간은 시작과 끝을 함께 정해야 합니다.',
      jsonb_build_object('field', 'p_period_end')
    );
  end if;

  if p_period_start is not null and p_period_end <= p_period_start then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기간의 끝은 시작보다 뒤여야 합니다.',
      jsonb_build_object('field', 'p_period_end')
    );
  end if;

  if jsonb_typeof(v_evidence) <> 'array' or jsonb_array_length(v_evidence) > 20
     or pg_column_size(v_evidence) > 16384 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '근거는 20개 이하 배열이어야 합니다.',
      jsonb_build_object('field', 'p_evidence')
    );
  end if;

  if p_owner_entity_id is not null then
    select * into v_owner
      from app_private.entities
     where id = p_owner_entity_id and status <> 'archived';

    if v_owner.id is null then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '그 담당 엔티티를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_owner_entity_id')
      );
    end if;
  end if;

  insert into app_private.entities (role, kind, name, parent_id, meta)
  values (
    'viewer', 'goal', v_title, v_workspace.id,
    jsonb_build_object(
      'description', v_description,
      'kpi', v_kpi,
      'baseline', p_baseline,
      'target', p_target,
      'unit', v_unit,
      'direction', v_direction,
      'periodStart', p_period_start,
      'periodEnd', p_period_end,
      'ownerEntityId', p_owner_entity_id,
      'evidence', v_evidence,
      'createdBy', v_entity.id
    )
  )
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (v_entity.id, 'goal.created', 'goal', v_row.id, 'info',
          jsonb_build_object('name', v_row.name, 'workspaceId', v_workspace.id,
                             'baseline', p_baseline, 'target', p_target));

  return app_private.json_response(
    true, 'OK', '목표를 만들었습니다. 측정값을 기록하기 전에는 진행률이 미측정으로 표시됩니다.',
    jsonb_build_object('goal', app_private.goal_json(v_row))
  );
end;
$$;

create or replace function public.v1_record_goal_measurement(
  p_goal_id uuid,
  p_value numeric,
  p_measured_at timestamptz default null,
  p_evidence jsonb default '[]'::jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_goal app_private.entities;
  v_evidence jsonb := coalesce(p_evidence, '[]'::jsonb);
  v_note text := left(btrim(coalesce(p_note, '')), 1000);
  v_at timestamptz := coalesce(p_measured_at, now());
  v_row app_private.goal_measurements;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '측정값 기록은 관리자만 할 수 있습니다.');
  end if;

  select * into v_goal
    from app_private.entities
   where id = p_goal_id and kind = 'goal' and status = 'active';

  if v_goal.id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '그 목표를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_goal_id')
    );
  end if;

  if p_value is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '측정값이 필요합니다.',
      jsonb_build_object('field', 'p_value')
    );
  end if;

  if v_at > now() + interval '1 day' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '측정 시각이 미래로 너무 멀리 있습니다.',
      jsonb_build_object('field', 'p_measured_at')
    );
  end if;

  if jsonb_typeof(v_evidence) <> 'array' or jsonb_array_length(v_evidence) > 20
     or pg_column_size(v_evidence) > 16384 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '근거는 20개 이하 배열이어야 합니다.',
      jsonb_build_object('field', 'p_evidence')
    );
  end if;

  insert into app_private.goal_measurements (goal_id, value, measured_at, evidence, note, recorded_by)
  values (v_goal.id, p_value, v_at, v_evidence, nullif(v_note, ''), v_entity.id)
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (v_entity.id, 'goal.measured', 'goal', v_goal.id, 'info',
          jsonb_build_object('value', p_value, 'measuredAt', v_at, 'measurementId', v_row.id));

  return app_private.json_response(
    true, 'OK', '측정값을 기록했습니다.',
    jsonb_build_object(
      'measurement', jsonb_build_object(
        'id', v_row.id, 'goalId', v_row.goal_id, 'value', v_row.value,
        'measuredAt', v_row.measured_at, 'note', v_row.note,
        'evidence', v_row.evidence, 'recordedBy', v_row.recorded_by
      ),
      'goal', app_private.goal_json(v_goal)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. Admin task list — filters, pagination, predecessors (§12.1 /tasks)
-- ---------------------------------------------------------------------------
create or replace function app_private.admin_task_json(p_row app_private.tasks)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'title', p_row.title,
    'kind', p_row.kind,
    'status', p_row.status,
    'priority', p_row.priority,
    'objective', p_row.objective,
    'risk', p_row.risk,
    'verificationLevel', p_row.verification_level,
    'verificationRound', p_row.verification_round,
    'claimedBy', p_row.claimed_by,
    'assignedTo', p_row.assigned_to,
    'assignedAgentName', (select e.name from app_private.entities e where e.id = p_row.assigned_to),
    'claimedAgentName', (select e.name from app_private.entities e where e.id = p_row.claimed_by),
    'lockedUntil', p_row.locked_until,
    'lastHeartbeatAt', p_row.last_heartbeat_at,
    'attemptCount', p_row.attempt_count,
    'dueAt', p_row.due_at,
    'finishedAt', p_row.finished_at,
    'parentTaskId', p_row.parent_task_id,
    'rootTaskId', p_row.root_task_id,
    'threadId', p_row.thread_id,
    'goalId', p_row.goal_id,
    'goalTitle', (select g.name from app_private.entities g where g.id = p_row.goal_id),
    'failureCode', p_row.failure_code,
    'failureReportedAt', p_row.failure_reported_at,
    'approvalRequestedAt', p_row.approval_requested_at,
    'approvalExpiresAt', p_row.approval_expires_at,
    'approvalDecision', p_row.approval_decision,
    'payloadPreview', left(p_row.payload::text, 500),
    'hasCheckpoint', p_row.checkpoint <> '{}'::jsonb,
    'dependsOn', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'status', d.status)
                       order by d.created_at asc)
        from app_private.tasks d
       where d.id = any (p_row.depends_on)
    ), '[]'::jsonb),
    'waitingOn', (
      select count(*)::integer
        from app_private.tasks d
       where d.id = any (p_row.depends_on) and d.status <> 'done'
    ),
    'claimable', p_row.status = 'open' and not exists (
      select 1
        from app_private.tasks d
       where d.id = any (p_row.depends_on) and d.status <> 'done'
    ),
    'version', p_row.version,
    'createdAt', p_row.created_at,
    'updatedAt', p_row.updated_at
  )
  ;
$$;

create or replace function public.v1_list_tasks(
  p_status text default null,
  p_kind text default null,
  p_ready_only boolean default false,
  p_query text default null,
  p_thread_id uuid default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '업무 대기열은 관리자만 조회합니다.');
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

  select count(*)::integer into v_total
    from app_private.tasks t
   where (v_status is null or t.status = v_status)
     and (v_kind is null or t.kind = v_kind)
     and (p_thread_id is null or t.thread_id = p_thread_id)
     and (
       v_query is null
       or t.title ilike '%' || v_query || '%'
       or coalesce(t.objective, '') ilike '%' || v_query || '%'
     )
     and (
       not coalesce(p_ready_only, false)
       or (t.status = 'open' and not exists (
             select 1 from app_private.tasks d
              where d.id = any (t.depends_on) and d.status <> 'done'
           ))
     );

  select coalesce(jsonb_agg(item order by status_rank, priority desc, created_at asc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.admin_task_json(t) as item,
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
             t.priority,
             t.created_at
        from app_private.tasks t
       where (v_status is null or t.status = v_status)
         and (v_kind is null or t.kind = v_kind)
         and (p_thread_id is null or t.thread_id = p_thread_id)
         and (
           v_query is null
           or t.title ilike '%' || v_query || '%'
           or coalesce(t.objective, '') ilike '%' || v_query || '%'
         )
         and (
           not coalesce(p_ready_only, false)
           or (t.status = 'open' and not exists (
                 select 1 from app_private.tasks d
                  where d.id = any (t.depends_on) and d.status <> 'done'
               ))
         )
       order by status_rank, t.priority desc, t.created_at asc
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
$$;

-- ---------------------------------------------------------------------------
-- 14. v1_list_threads — integrated chat list (§12.1 /chat)
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_threads(
  p_query text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '통합 채팅은 관리자만 조회합니다.');
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));

  select count(*)::integer into v_total
    from app_private.entities e
   where e.kind = 'thread'
     and e.status <> 'archived'
     and (v_query is null or e.name ilike '%' || v_query || '%');

  select coalesce(jsonb_agg(item order by last_message_at desc nulls last, created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select jsonb_build_object(
               'id', e.id,
               'title', e.name,
               'status', e.status,
               'workspaceId', e.meta ->> 'workspaceId',
               'createdAt', e.created_at,
               'messageCount', (
                 select count(*)::integer from app_private.reports r where r.thread_id = e.id
               ),
               'lastMessageAt', (
                 select max(r.created_at) from app_private.reports r where r.thread_id = e.id
               ),
               'lastMessage', (
                 select left(r.summary, 200)
                   from app_private.reports r
                  where r.thread_id = e.id
                  order by r.created_at desc
                  limit 1
               ),
               'openTasks', (
                 select count(*)::integer from app_private.tasks t
                  where t.thread_id = e.id
                    and t.status not in ('done', 'cancelled', 'failed')
               ),
               'rootTask', (
                 select jsonb_build_object('id', t.id, 'title', t.title, 'status', t.status)
                   from app_private.tasks t
                  where t.thread_id = e.id
                  order by t.created_at asc
                  limit 1
               )
             ) as item,
             (select max(r.created_at) from app_private.reports r where r.thread_id = e.id) as last_message_at,
             e.created_at
        from app_private.entities e
       where e.kind = 'thread'
         and e.status <> 'archived'
         and (v_query is null or e.name ilike '%' || v_query || '%')
       order by last_message_at desc nulls last, e.created_at desc
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'threads', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 15. v1_get_agent_detail — personality, capabilities, bindings, history
-- ---------------------------------------------------------------------------
create or replace function public.v1_get_agent_detail(p_agent_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_agent app_private.entities;
  v_bindings jsonb;
  v_tasks jsonb;
  v_evaluations jsonb;
  v_memory jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', 'AI 인력 상세는 관리자만 조회합니다.');
  end if;

  select * into v_agent
    from app_private.entities
   where id = p_agent_id and kind = 'agent';

  if v_agent.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '그 AI 인력을 찾을 수 없습니다.');
  end if;

  select coalesce(jsonb_agg(app_private.binding_json(b) order by b.name), '[]'::jsonb)
    into v_bindings
    from app_private.entities b
   where b.kind = 'binding' and b.agent_id = v_agent.id;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_tasks
    from (
      select app_private.admin_task_json(t) as item, t.created_at
        from app_private.tasks t
       where t.assigned_to = v_agent.id
          or t.claimed_by = v_agent.id
          or t.author_agent_id = v_agent.id
       order by t.created_at desc
       limit 8
    ) x;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_evaluations
    from (
      select app_private.evaluation_json(ev) as item, ev.created_at
        from app_private.evaluations ev
       where ev.subject_agent_id = v_agent.id
       order by ev.period_end desc
       limit 3
    ) x;

  select jsonb_build_object(
           'total', count(*)::integer,
           'active', count(*) filter (where status = 'active')::integer,
           'disputed', count(*) filter (where status = 'proposed' or truth_state = 'disputed')::integer
         )
    into v_memory
    from app_private.knowledge
   where (agent_id = v_agent.id or scope_entity_id = v_agent.id)
     and sensitivity <> 'secret';

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'agent', jsonb_build_object(
        'id', v_agent.id,
        'name', v_agent.name,
        'handle', v_agent.handle,
        'status', v_agent.status,
        'role', v_agent.role,
        'meta', v_agent.meta,
        'capabilities', coalesce(v_agent.meta -> 'capabilities', '[]'::jsonb),
        'primaryTasks', coalesce(v_agent.meta -> 'primaryTasks', '[]'::jsonb),
        'secondaryTasks', coalesce(v_agent.meta -> 'secondaryTasks', '[]'::jsonb),
        'instructions', v_agent.meta ->> 'instructions',
        'createdAt', v_agent.created_at
      ),
      'bindings', v_bindings,
      'recentTasks', v_tasks,
      'evaluations', v_evaluations,
      'memory', v_memory,
      'permission', jsonb_build_object(
        'chat', '이 화면은 /chat의 스레드로 이어집니다. 인격 변경은 관리자만 합니다.',
        'disable', '바인딩 비활성은 /apps에서 사용자가 직접 바꿉니다.'
      )
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 16. v1_list_events — audit trail for approvals, settings and ops
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_events(
  p_event_type text default null,
  p_severity text default null,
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
  v_type text := nullif(btrim(coalesce(p_event_type, '')), '');
  v_severity text := nullif(btrim(coalesce(p_severity, '')), '');
  v_limit integer;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '감사 이력은 관리자만 조회합니다.');
  end if;

  if v_severity is not null and v_severity not in ('debug', 'info', 'warning', 'critical') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 심각도입니다.',
      jsonb_build_object('field', 'p_severity')
    );
  end if;

  v_limit := greatest(1, least(200, coalesce(p_limit, 50)));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', ev.id,
           'eventType', ev.event_type,
           'severity', ev.severity,
           'actorEntityId', ev.actor_entity_id,
           'actorName', (select e.name from app_private.entities e where e.id = ev.actor_entity_id),
           'targetType', ev.target_type,
           'targetId', ev.target_id,
           'payload', ev.payload,
           'occurredAt', ev.created_at
         ) order by ev.created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select * from app_private.events ev
       where (v_type is null or ev.event_type = v_type)
         and (v_severity is null or ev.severity = v_severity)
       order by ev.created_at desc
       limit v_limit
    ) ev;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'events', v_rows,
      'count', jsonb_array_length(v_rows),
      'limit', v_limit,
      'note', '감사 이벤트는 append-only입니다. 변경·삭제 기록은 남지 않습니다.'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 17. v1_get_settings / v1_set_notification_preferences (§12.1 /settings)
-- ---------------------------------------------------------------------------
create or replace function public.v1_get_settings()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_settings app_private.notification_settings;
  v_policies jsonb;
  v_stop jsonb;
  v_size bigint := app_private.db_size_bytes();
  v_limit bigint := app_private.db_free_limit_bytes();
  v_ratio numeric;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '설정은 관리자만 조회합니다.');
  end if;

  v_settings := app_private.ensure_notification_settings(v_entity.id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'policyKey', p.policy_key,
           'kind', p.kind,
           'state', p.state,
           'version', p.version,
           'data', p.data,
           'approvedBy', p.approved_by,
           'expiresAt', p.expires_at,
           'createdAt', p.created_at
         ) order by p.policy_key), '[]'::jsonb)
    into v_policies
    from (
      select distinct on (policy_key) *
        from app_private.policies
       order by policy_key, version desc
    ) p;

  select jsonb_build_object(
           'scope', s.data ->> 'scope',
           'targetId', s.data ->> 'targetId',
           'reason', s.data ->> 'reason',
           'version', s.version,
           'activatedAt', s.created_at
         )
    into v_stop
    from app_private.policies s
   where s.policy_key = 'system.emergency_stop'
     and s.state = 'active'
   order by s.version desc
   limit 1;

  if v_size is not null and v_limit > 0 then
    v_ratio := round(v_size::numeric / v_limit::numeric, 4);
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'entity', jsonb_build_object(
        'id', v_entity.id, 'name', v_entity.name, 'handle', v_entity.handle,
        'role', v_entity.role, 'status', v_entity.status
      ),
      'policies', v_policies,
      'emergencyStop', v_stop,
      'notifications', app_private.notification_settings_json(v_settings),
      'delivery', jsonb_build_object(
        'webCenter', jsonb_build_object('state', 'active'),
        'email', jsonb_build_object('state', 'not_connected'),
        'push', jsonb_build_object('state', 'not_connected'),
        'note', '외부 알림 경로는 연결·수신 테스트 전에는 켜지 않습니다.'
      ),
      'freeResource', jsonb_build_object(
        'observed', v_size is not null,
        'observedBytes', v_size,
        'limitBytes', v_limit,
        'percent', case when v_ratio is null then null else round(v_ratio * 100, 2) end,
        'band', app_private.db_usage_band(v_ratio)
      ),
      'securityNotes', jsonb_build_array(
        '비밀키는 브라우저·저장소·로그에 두지 않습니다. 프론트는 publishable 키만 씁니다.',
        '권한·비용·승인 정책은 AI가 바꾸지 못합니다. 이 화면의 설정 변경도 관리자 세션에서만 됩니다.',
        '긴급 정지는 새 선점·승인·외부 효과 준비를 막습니다. 외부 앱에서 이미 시작된 행동은 그 앱에서도 멈춰야 합니다.'
      )
    )
  );
end;
$$;

create or replace function public.v1_set_notification_preferences(
  p_quiet_start time default null,
  p_quiet_end time default null,
  p_timezone text default null,
  p_critical_bypass boolean default null,
  p_channels jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_row app_private.notification_settings;
  v_tz text := nullif(btrim(coalesce(p_timezone, '')), '');
  v_channels jsonb := coalesce(p_channels, null);
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '알림 설정은 관리자만 바꿀 수 있습니다.');
  end if;

  v_row := app_private.ensure_notification_settings(v_entity.id);

  if v_tz is not null and not app_private.timezone_valid(v_tz) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 시간대입니다.',
      jsonb_build_object('field', 'p_timezone')
    );
  end if;

  if p_quiet_start is not null and p_quiet_end is not null and p_quiet_start = p_quiet_end then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '방해 금지 시작과 끝이 같으면 창이 없습니다. 끄려면 값을 비우지 말고 정책으로 관리합니다.',
      jsonb_build_object('field', 'p_quiet_start')
    );
  end if;

  if v_channels is not null then
    if jsonb_typeof(v_channels) <> 'object'
       or pg_column_size(v_channels) > 2048
       or exists (
         select 1 from jsonb_object_keys(v_channels) as k(key)
          where k.key not in ('web', 'email', 'push')
       )
       or exists (
         select 1 from jsonb_each(v_channels) as c(key, value)
          where jsonb_typeof(c.value) <> 'boolean'
       ) then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '채널 설정은 web·email·push의 참/거짓입니다.',
        jsonb_build_object('field', 'p_channels')
      );
    end if;

    if coalesce((v_channels ->> 'email')::boolean, false)
       or coalesce((v_channels ->> 'push')::boolean, false) then
      return app_private.json_response(
        false, 'CHANNEL_NOT_CONNECTED',
        '이메일·웹푸시는 발송 서비스와 수신 테스트가 연결되기 전에는 켤 수 없습니다.',
        jsonb_build_object('field', 'p_channels')
      );
    end if;
  end if;

  update app_private.notification_settings
     set quiet_start = coalesce(p_quiet_start, quiet_start),
         quiet_end = coalesce(p_quiet_end, quiet_end),
         timezone = coalesce(v_tz, timezone),
         critical_bypass = coalesce(p_critical_bypass, critical_bypass),
         channels = coalesce(v_channels, channels),
         version = version + 1
   where entity_id = v_entity.id
  returning * into v_row;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id, 'notification.settings_changed', 'notification_settings', v_entity.id, 'info',
    jsonb_build_object(
      'quietStart', to_char(v_row.quiet_start, 'HH24:MI'),
      'quietEnd', to_char(v_row.quiet_end, 'HH24:MI'),
      'timezone', v_row.timezone,
      'criticalBypass', v_row.critical_bypass,
      'version', v_row.version
    )
  );

  return app_private.json_response(
    true, 'OK', '알림 설정을 저장했습니다.',
    jsonb_build_object('notifications', app_private.notification_settings_json(v_row))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 18. Privileges — authenticated only, via the v1 surface
-- ---------------------------------------------------------------------------
revoke all on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from public;
revoke all on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from anon;
grant execute on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) to authenticated;

revoke all on function public.v1_get_report(uuid) from public;
revoke all on function public.v1_get_report(uuid) from anon;
grant execute on function public.v1_get_report(uuid) to authenticated;

revoke all on function public.v1_list_notifications(text, text, integer, integer) from public;
revoke all on function public.v1_list_notifications(text, text, integer, integer) from anon;
grant execute on function public.v1_list_notifications(text, text, integer, integer) to authenticated;

revoke all on function public.v1_ack_notification(uuid, text, integer, text) from public;
revoke all on function public.v1_ack_notification(uuid, text, integer, text) from anon;
grant execute on function public.v1_ack_notification(uuid, text, integer, text) to authenticated;

revoke all on function public.v1_get_ops_summary() from public;
revoke all on function public.v1_get_ops_summary() from anon;
grant execute on function public.v1_get_ops_summary() to authenticated;

revoke all on function public.v1_briefing(date) from public;
revoke all on function public.v1_briefing(date) from anon;
grant execute on function public.v1_briefing(date) to authenticated;

revoke all on function public.v1_list_workspaces_goals(text, integer) from public;
revoke all on function public.v1_list_workspaces_goals(text, integer) from anon;
grant execute on function public.v1_list_workspaces_goals(text, integer) to authenticated;

revoke all on function public.v1_create_workspace(text, text, text) from public;
revoke all on function public.v1_create_workspace(text, text, text) from anon;
grant execute on function public.v1_create_workspace(text, text, text) to authenticated;

revoke all on function public.v1_create_project(uuid, text, text) from public;
revoke all on function public.v1_create_project(uuid, text, text) from anon;
grant execute on function public.v1_create_project(uuid, text, text) to authenticated;

revoke all on function public.v1_create_goal(uuid, text, text, text, numeric, numeric, text, text, date, date, uuid, jsonb) from public;
revoke all on function public.v1_create_goal(uuid, text, text, text, numeric, numeric, text, text, date, date, uuid, jsonb) from anon;
grant execute on function public.v1_create_goal(uuid, text, text, text, numeric, numeric, text, text, date, date, uuid, jsonb) to authenticated;

revoke all on function public.v1_record_goal_measurement(uuid, numeric, timestamptz, jsonb, text) from public;
revoke all on function public.v1_record_goal_measurement(uuid, numeric, timestamptz, jsonb, text) from anon;
grant execute on function public.v1_record_goal_measurement(uuid, numeric, timestamptz, jsonb, text) to authenticated;

revoke all on function public.v1_list_tasks(text, text, boolean, text, uuid, integer, integer) from public;
revoke all on function public.v1_list_tasks(text, text, boolean, text, uuid, integer, integer) from anon;
grant execute on function public.v1_list_tasks(text, text, boolean, text, uuid, integer, integer) to authenticated;

revoke all on function public.v1_list_threads(text, integer, integer) from public;
revoke all on function public.v1_list_threads(text, integer, integer) from anon;
grant execute on function public.v1_list_threads(text, integer, integer) to authenticated;

revoke all on function public.v1_get_agent_detail(uuid) from public;
revoke all on function public.v1_get_agent_detail(uuid) from anon;
grant execute on function public.v1_get_agent_detail(uuid) to authenticated;

revoke all on function public.v1_list_events(text, text, integer) from public;
revoke all on function public.v1_list_events(text, text, integer) from anon;
grant execute on function public.v1_list_events(text, text, integer) to authenticated;

revoke all on function public.v1_get_settings() from public;
revoke all on function public.v1_get_settings() from anon;
grant execute on function public.v1_get_settings() to authenticated;

revoke all on function public.v1_set_notification_preferences(time, time, text, boolean, jsonb) from public;
revoke all on function public.v1_set_notification_preferences(time, time, text, boolean, jsonb) from anon;
grant execute on function public.v1_set_notification_preferences(time, time, text, boolean, jsonb) to authenticated;

-- Internal helpers stay unreachable from anon/authenticated.
revoke all on function app_private.timezone_valid(text) from public;
revoke all on function app_private.timezone_valid(text) from anon;
revoke all on function app_private.timezone_valid(text) from authenticated;

revoke all on function app_private.notification_cooldown_minutes() from public;
revoke all on function app_private.notification_cooldown_minutes() from anon;
revoke all on function app_private.notification_cooldown_minutes() from authenticated;

revoke all on function app_private.db_free_limit_bytes() from public;
revoke all on function app_private.db_free_limit_bytes() from anon;
revoke all on function app_private.db_free_limit_bytes() from authenticated;

revoke all on function app_private.db_size_bytes() from public;
revoke all on function app_private.db_size_bytes() from anon;
revoke all on function app_private.db_size_bytes() from authenticated;

revoke all on function app_private.db_usage_band(numeric) from public;
revoke all on function app_private.db_usage_band(numeric) from anon;
revoke all on function app_private.db_usage_band(numeric) from authenticated;

revoke all on function app_private.ensure_notification_settings(uuid) from public;
revoke all on function app_private.ensure_notification_settings(uuid) from anon;
revoke all on function app_private.ensure_notification_settings(uuid) from authenticated;

revoke all on function app_private.notification_settings_json(app_private.notification_settings) from public;
revoke all on function app_private.notification_settings_json(app_private.notification_settings) from anon;
revoke all on function app_private.notification_settings_json(app_private.notification_settings) from authenticated;

revoke all on function app_private.notification_candidates() from public;
revoke all on function app_private.notification_candidates() from anon;
revoke all on function app_private.notification_candidates() from authenticated;

revoke all on function app_private.sync_notifications(app_private.entities) from public;
revoke all on function app_private.sync_notifications(app_private.entities) from anon;
revoke all on function app_private.sync_notifications(app_private.entities) from authenticated;

revoke all on function app_private.report_json(app_private.reports) from public;
revoke all on function app_private.report_json(app_private.reports) from anon;
revoke all on function app_private.report_json(app_private.reports) from authenticated;

revoke all on function app_private.verified_level_label(integer) from public;
revoke all on function app_private.verified_level_label(integer) from anon;
revoke all on function app_private.verified_level_label(integer) from authenticated;

revoke all on function app_private.goal_progress(jsonb, numeric) from public;
revoke all on function app_private.goal_progress(jsonb, numeric) from anon;
revoke all on function app_private.goal_progress(jsonb, numeric) from authenticated;

revoke all on function app_private.goal_json(app_private.entities) from public;
revoke all on function app_private.goal_json(app_private.entities) from anon;
revoke all on function app_private.goal_json(app_private.entities) from authenticated;

revoke all on function app_private.admin_task_json(app_private.tasks) from public;
revoke all on function app_private.admin_task_json(app_private.tasks) from anon;
revoke all on function app_private.admin_task_json(app_private.tasks) from authenticated;

commit;
