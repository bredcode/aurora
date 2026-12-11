-- AURORA — P7 free-quota protection, retention, encrypted backup records and
-- release/rollback gates (MASTER_SPEC.md §13.1~§13.3, §14 P7, §15 T19·T20·T25)
--
-- Builds on P1–P6 without changing their answers:
--   1. Resource budget (T19): `v1_get_resource_budget` computes the §13.1 band
--      from the observed database size against the free ceiling and returns the
--      protect-mode state, the gate list, and every provider quota it cannot
--      read (explicitly `unconfirmed`).
--   2. Protect mode (T19): active when the ratio reaches 90% or when an admin
--      turned it on by hand. In protect mode the non-core creation paths
--      (`task.create`, `autonomy`) are refused with `PROTECT_MODE` and the
--      refusal is audited. Reads, review, approval, cancel, audit, backup and
--      retention stay open — a full disk must not stop the way out.
--   3. Backup manifests (T20): `app_private.backup_manifests` records what was
--      exported and whether it was verified and restore-tested. The table never
--      holds a key: only a label that says where the key is kept.
--   4. Retention (T20): `v1_apply_retention_policy` is a dry run by default.
--      Applying is refused unless an independent backup was verified, actually
--      restore-tested, and exported after the oldest row it would delete
--      (`BACKUP_REQUIRED`, `UNVERIFIED_BACKUP`, `RESTORE_NOT_TESTED`,
--      `BACKUP_STALE`). Audit events are append-only by trigger (P1) and are
--      never candidates; verification, rebuttal, correction and briefing
--      reports, memories, approvals and live work are excluded by the query.
--   5. Release gates (T25): `v1_record_release_gate` / `v1_list_release_gates`
--      keep PR·CI·review·deploy·rollback evidence with the commit sha. Secret
--      shapes are refused in the summary, evidence and key label.
--   6. `v1_get_ops_summary` and `v1_get_settings` keep their P6 answers exactly.
--      Their P6 bodies are moved to `app_private` and wrapped, so the summary is
--      computed once and only gains a `freeResources.protectMode` /
--      `protectMode` block. The wrapper is the only exported entry point.
--
-- Security boundary is unchanged: tables live in `app_private` with RLS on and
-- no grant to anon/authenticated; every public RPC is SECURITY DEFINER with a
-- fixed search_path, resolves the caller from auth.uid() and is admin-only
-- unless stated otherwise.

begin;

-- ---------------------------------------------------------------------------
-- 1. Helpers — stage, secret shapes, protect mode, write gate
-- ---------------------------------------------------------------------------

-- §13.1 initial policy: 50% normal, 60% cleanup review, 70% long-term archive,
-- 80% backup-then-cleanup, 90% protect mode. The P6 band (`db_usage_band`) is
-- left untouched so existing screens and answers stay valid; this is the
-- machine name the P7 gates and screens use.
create or replace function app_private.db_usage_stage(p_ratio numeric)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_ratio is null then 'unobserved'
    when p_ratio < 0.5 then 'normal'
    when p_ratio < 0.6 then 'review_cleanup'
    when p_ratio < 0.7 then 'archive_start'
    when p_ratio < 0.9 then 'backup_cleanup'
    when p_ratio < 1.0 then 'protect_mode'
    else 'over_limit'
  end;
$$;

comment on function app_private.db_usage_stage(numeric) is
  '§13.1 stage names used by the P7 gates: normal <50, review_cleanup <60, archive_start <70, backup_cleanup <90, protect_mode <100, over_limit >=100 (or unobserved).';

-- A text that looks like a credential is refused before it can reach a row,
-- an event payload or a screen (AGENTS.md §1).
create or replace function app_private.looks_like_secret(p_text text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_text is not null and (
       p_text ~* '(sb_secret_|sbp_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9]{12,}|Bearer[[:space:]]+[A-Za-z0-9._-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)'
    or p_text ~ '^[A-Fa-f0-9]{32,}$'
    or p_text ~ '^[A-Za-z0-9+/]{40,}={0,2}$'
  );
$$;

comment on function app_private.looks_like_secret(text) is
  'True for strings shaped like an API key, JWT, private key block or raw hex/base64 key. Used to refuse secrets in summaries and key labels.';

-- A backup key reference is a label ("AURORA_BACKUP_PASSPHRASE",
-- "user_drive/2026-12"), never the key itself.
create or replace function app_private.key_reference_valid(p_text text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_text is null or (
    character_length(p_text) between 1 and 120
    and p_text ~ '^[A-Za-z][A-Za-z0-9_.:/-]*$'
    and not app_private.looks_like_secret(p_text)
  );
$$;

-- Manual protect mode is one row, changed only by an admin RPC. Auto protect
-- mode is derived from the ratio every time it is read, never stored, so a
-- limit change cannot leave a stale flag behind.
create table app_private.resource_controls (
  id boolean primary key default true check (id),
  manual_protect boolean not null default false,
  reason text check (reason is null or character_length(reason) between 1 and 500),
  actor_entity_id uuid references app_private.entities (id) on delete set null,
  version bigint not null default 1 check (version > 0),
  updated_at timestamptz not null default now(),
  constraint resource_controls_reason_required check (
    manual_protect is false or reason is not null
  )
);

comment on table app_private.resource_controls is
  'Single-row manual controls (protect mode). Auto protect mode is computed from db size / free limit; this row only records the human decision and its reason.';

insert into app_private.resource_controls (id) values (true) on conflict (id) do nothing;

alter table app_private.resource_controls enable row level security;
revoke all on table app_private.resource_controls from public;
revoke all on table app_private.resource_controls from anon;
revoke all on table app_private.resource_controls from authenticated;

create trigger resource_controls_touch_updated_at
  before update on app_private.resource_controls
  for each row execute function app_private.touch_updated_at();

create or replace function app_private.protect_mode_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_controls app_private.resource_controls;
  v_size bigint := app_private.db_size_bytes();
  v_limit bigint := app_private.db_free_limit_bytes();
  v_ratio numeric;
  v_stage text;
  v_auto boolean := false;
  v_manual boolean := false;
  v_actor text;
begin
  select * into v_controls from app_private.resource_controls where id;

  if v_size is not null and v_limit > 0 then
    v_ratio := round(v_size::numeric / v_limit::numeric, 4);
  end if;

  v_stage := app_private.db_usage_stage(v_ratio);
  v_auto := v_stage in ('protect_mode', 'over_limit');
  v_manual := coalesce(v_controls.manual_protect, false);

  if v_controls.actor_entity_id is not null then
    select e.name into v_actor from app_private.entities e where e.id = v_controls.actor_entity_id;
  end if;

  return jsonb_build_object(
    'active', v_auto or v_manual,
    'source', case
      when v_auto and v_manual then 'auto_and_manual'
      when v_auto then 'auto_db_ratio'
      when v_manual then 'manual'
      else 'none'
    end,
    'stage', v_stage,
    'observed', v_size is not null,
    'ratio', v_ratio,
    'percent', case when v_ratio is null then null else round(v_ratio * 100, 2) end,
    'manual', jsonb_build_object(
      'active', v_manual,
      'reason', v_controls.reason,
      'actorName', v_actor,
      'updatedAt', v_controls.updated_at,
      'version', coalesce(v_controls.version, 0)
    ),
    'gated', jsonb_build_array('task.create', 'autonomy'),
    'note', case
      when v_size is null then 'DB 크기를 서버가 노출하지 않아 자동 보호 모드는 판단할 수 없습니다. 수동 보호 모드만 적용됩니다.'
      when v_auto or v_manual then '보호 모드입니다. 비핵심 신규 업무·자율 작업 생성이 거절되고, 백업·검증·정리·검수는 계속 허용됩니다.'
      else '정상 범위입니다. 비율이 90%에 닿으면 자동으로 보호 모드가 켜집니다.'
    end
  );
end;
$$;

-- NULL means "allowed". The refusal carries the reason a screen can show.
create or replace function app_private.write_gate(p_category text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_state jsonb;
begin
  if p_category is null or p_category not in ('task.create', 'autonomy') then
    return null;
  end if;

  v_state := app_private.protect_mode_state();

  if coalesce((v_state ->> 'active')::boolean, false) is false then
    return null;
  end if;

  return jsonb_build_object(
    'code', 'PROTECT_MODE',
    'category', p_category,
    'stage', v_state ->> 'stage',
    'source', v_state ->> 'source',
    'message', '보호 모드에서는 비핵심 신규 업무와 자율 작업을 만들지 않습니다. 백업·검증 후 정리를 마치면 해제됩니다.'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Backup manifests (T20)
-- ---------------------------------------------------------------------------
create table app_private.backup_manifests (
  id uuid primary key default gen_random_uuid(),
  backup_kind text not null default 'incremental'
    check (backup_kind in ('full', 'incremental')),
  storage text not null
    check (storage in ('user_pc', 'user_drive', 'local_dev', 'other')),
  file_name text not null
    check (character_length(file_name) between 1 and 200 and file_name !~ '[/\\]'),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 107374182400),
  schema_version text not null
    check (schema_version ~ '^[0-9]{8,14}[A-Za-z0-9._-]{0,100}$'),
  export_at timestamptz not null,
  checksum_sha256 text not null check (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  encryption text not null default 'aes-256-gcm'
    check (encryption in ('aes-256-gcm', 'none')),
  -- A label that points at the key holder. The key itself is never stored.
  key_reference text,
  table_counts jsonb not null default '{}'::jsonb
    check (jsonb_typeof(table_counts) = 'object' and pg_column_size(table_counts) <= 16384),
  verification_state text not null default 'unverified'
    check (verification_state in ('unverified', 'verified', 'failed')),
  verified_at timestamptz,
  verified_by uuid references app_private.entities (id) on delete set null,
  restore_tested boolean not null default false,
  restore_tested_at timestamptz,
  note text check (note is null or character_length(note) <= 2000),
  meta jsonb not null default '{}'::jsonb
    check (jsonb_typeof(meta) = 'object' and pg_column_size(meta) <= 16384),
  created_by uuid references app_private.entities (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint backup_verified_shape check (
    verification_state <> 'verified' or verified_at is not null
  ),
  constraint backup_restore_shape check (
    restore_tested is false or restore_tested_at is not null
  ),
  constraint backup_export_not_future check (
    export_at <= created_at + interval '1 day'
  )
);

comment on table app_private.backup_manifests is
  'One row per export: what was written, its SHA-256, whether it was verified and restore-tested. Never holds a passphrase, key or file content.';
comment on column app_private.backup_manifests.checksum_sha256 is
  'SHA-256 of the encrypted bundle file, lowercase hex. A mismatch on verify is a failure, not a note.';
comment on column app_private.backup_manifests.key_reference is
  'Label of where the passphrase is kept (for example AURORA_BACKUP_PASSPHRASE). The passphrase itself is never stored here.';

create index backup_manifests_export_idx
  on app_private.backup_manifests (export_at desc);
create index backup_manifests_state_idx
  on app_private.backup_manifests (verification_state, export_at desc);

alter table app_private.backup_manifests enable row level security;
revoke all on table app_private.backup_manifests from public;
revoke all on table app_private.backup_manifests from anon;
revoke all on table app_private.backup_manifests from authenticated;

create trigger backup_manifests_touch_updated_at
  before update on app_private.backup_manifests
  for each row execute function app_private.touch_updated_at();

create or replace function app_private.backup_manifest_json(m app_private.backup_manifests)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', m.id,
    'backupKind', m.backup_kind,
    'storage', m.storage,
    'fileName', m.file_name,
    'sizeBytes', m.size_bytes,
    'schemaVersion', m.schema_version,
    'exportAt', m.export_at,
    'checksumSha256', m.checksum_sha256,
    'encryption', m.encryption,
    'keyReference', m.key_reference,
    'tableCounts', m.table_counts,
    'verificationState', m.verification_state,
    'verifiedAt', m.verified_at,
    'verifiedBy', m.verified_by,
    'restoreTested', m.restore_tested,
    'restoreTestedAt', m.restore_tested_at,
    'note', m.note,
    'createdAt', m.created_at
  );
$$;

-- Backup status shared by the budget, the list and the retention gate, so the
-- three cannot disagree about which backup counts.
create or replace function app_private.backup_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_latest app_private.backup_manifests;
  v_verified app_private.backup_manifests;
  v_total integer := 0;
  v_unverified integer := 0;
  v_failed integer := 0;
  v_restore_tested integer := 0;
begin
  select count(*)::integer,
         count(*) filter (where verification_state = 'unverified')::integer,
         count(*) filter (where verification_state = 'failed')::integer,
         count(*) filter (where restore_tested)::integer
    into v_total, v_unverified, v_failed, v_restore_tested
    from app_private.backup_manifests;

  select * into v_latest
    from app_private.backup_manifests
   order by export_at desc
   limit 1;

  select * into v_verified
    from app_private.backup_manifests
   where verification_state = 'verified'
   order by export_at desc
   limit 1;

  return jsonb_build_object(
    'total', v_total,
    'unverified', v_unverified,
    'failed', v_failed,
    'restoreTested', v_restore_tested,
    'latestManifestId', v_latest.id,
    'latestExportAt', v_latest.export_at,
    'latestState', coalesce(v_latest.verification_state, 'none'),
    'verifiedManifestId', v_verified.id,
    'verifiedExportAt', v_verified.export_at,
    'verifiedAt', v_verified.verified_at,
    'verifiedRestoreTested', coalesce(v_verified.restore_tested, false),
    'nextDailyDueAt', case
      when v_verified.export_at is null then null
      else v_verified.export_at + interval '1 day'
    end,
    'state', case
      when v_total = 0 then 'missing'
      when v_failed > 0 then 'failed_present'
      when v_unverified > 0 then 'unverified_present'
      else 'verified_present'
    end,
    'note', case
      when v_total = 0 then '기록된 백업이 없습니다. 자동 백업은 아직 실행 주체가 없으므로 수동 백업이 필요합니다.'
      when v_verified.id is null then '검증된 백업이 없습니다. 보존 삭제는 차단됩니다.'
      when not v_verified.restore_tested then '검증된 백업은 있으나 실제 복원 시험이 없어 보존 삭제는 차단됩니다.'
      else '검증·복원 시험된 백업이 있습니다. 삭제 대상보다 나중에 만들어진 백업이어야 정리가 허용됩니다.'
    end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Release gates (T25)
-- ---------------------------------------------------------------------------
create table app_private.release_gates (
  id uuid primary key default gen_random_uuid(),
  gate_type text not null
    check (gate_type in ('pr', 'ci', 'review', 'deploy', 'rollback', 'smoke')),
  status text not null check (status in ('pending', 'passed', 'failed', 'skipped')),
  pr_number integer check (pr_number is null or (pr_number > 0 and pr_number < 1000000)),
  commit_sha text check (commit_sha is null or commit_sha ~ '^[0-9a-f]{7,40}$'),
  branch text check (branch is null or branch ~ '^[A-Za-z0-9._/-]{1,120}$'),
  environment text check (
    environment is null or environment in ('local', 'ci', 'staging', 'production', 'preview')
  ),
  summary text not null check (character_length(summary) between 1 and 1000),
  evidence jsonb not null default '[]'::jsonb
    check (jsonb_typeof(evidence) = 'array' and pg_column_size(evidence) <= 16384),
  recorded_by uuid references app_private.entities (id) on delete set null,
  recorded_at timestamptz not null default now(),
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  constraint release_gate_pr_shape check (
    gate_type not in ('pr', 'ci', 'review') or pr_number is not null
  ),
  constraint release_gate_deploy_shape check (
    gate_type not in ('deploy', 'rollback') or (commit_sha is not null and environment is not null)
  )
);

comment on table app_private.release_gates is
  'Auditable record of PR, CI, review, deploy, rollback and smoke evidence. The GitHub repository stays the source of truth for run logs; this table keeps what was checked and when.';

create index release_gates_recorded_idx
  on app_private.release_gates (recorded_at desc);
create index release_gates_pr_idx
  on app_private.release_gates (pr_number, recorded_at desc) where pr_number is not null;

alter table app_private.release_gates enable row level security;
revoke all on table app_private.release_gates from public;
revoke all on table app_private.release_gates from anon;
revoke all on table app_private.release_gates from authenticated;

create or replace function app_private.release_gate_json(g app_private.release_gates)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', g.id,
    'gateType', g.gate_type,
    'status', g.status,
    'prNumber', g.pr_number,
    'commitSha', g.commit_sha,
    'branch', g.branch,
    'environment', g.environment,
    'summary', g.summary,
    'evidence', g.evidence,
    'recordedBy', g.recorded_by,
    'recordedAt', g.recorded_at
  );
$$;

-- Evidence may be objects or URLs; every string is checked for a secret shape,
-- and a credential-looking key name is refused.
create or replace function app_private.evidence_is_safe(p_evidence jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_item jsonb;
  v_key text;
  v_value text;
begin
  if p_evidence is null or jsonb_typeof(p_evidence) <> 'array' then
    return false;
  end if;

  if jsonb_array_length(p_evidence) > 20 then
    return false;
  end if;

  for v_item in select * from jsonb_array_elements(p_evidence) loop
    if jsonb_typeof(v_item) = 'string' then
      v_value := v_item #>> '{}';
      if character_length(v_value) > 500 or app_private.looks_like_secret(v_value) then
        return false;
      end if;
    elsif jsonb_typeof(v_item) = 'object' then
      if pg_column_size(v_item) > 2048 then
        return false;
      end if;
      for v_key, v_value in select key, value #>> '{}' from jsonb_each(v_item) loop
        if v_key ~* '(password|passwd|secret|token|authorization|api[_-]?key|cookie|credential)' then
          return false;
        end if;
        if v_value is not null and app_private.looks_like_secret(v_value) then
          return false;
        end if;
      end loop;
    else
      return false;
    end if;
  end loop;

  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. v1_get_resource_budget — §13.1 budget, protect mode and gates (T19)
-- ---------------------------------------------------------------------------
create or replace function public.v1_get_resource_budget()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_size bigint := app_private.db_size_bytes();
  v_limit bigint := app_private.db_free_limit_bytes();
  v_ratio numeric;
  v_stage text;
  v_protect jsonb;
  v_backup jsonb;
  v_gate text;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '자원 예산은 관리자만 조회합니다.');
  end if;

  if v_size is not null and v_limit > 0 then
    v_ratio := round(v_size::numeric / v_limit::numeric, 4);
  end if;

  v_stage := app_private.db_usage_stage(v_ratio);
  v_protect := app_private.protect_mode_state();
  v_backup := app_private.backup_status();

  v_gate := case
    when coalesce((v_protect ->> 'active')::boolean, false) then 'closed'
    else 'open'
  end;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'observedAt', now(),
      'db', jsonb_build_object(
        'observed', v_size is not null,
        'observedBytes', v_size,
        'limitBytes', v_limit,
        'limitSource', 'policy limit.db_free_bytes (기본 500MB, Supabase Free 2026-12-11 확인)',
        'ratio', v_ratio,
        'percent', case when v_ratio is null then null else round(v_ratio * 100, 2) end,
        'stage', v_stage,
        'stages', jsonb_build_array('normal', 'review_cleanup', 'archive_start', 'backup_cleanup', 'protect_mode', 'over_limit'),
        'thresholds', jsonb_build_object(
          'normal', 0.5, 'reviewCleanup', 0.6, 'archiveStart', 0.7,
          'backupCleanup', 0.8, 'protectMode', 0.9, 'overLimit', 1.0
        )
      ),
      'protectMode', v_protect,
      'gates', jsonb_build_array(
        jsonb_build_object(
          'category', 'task.create',
          'label', '신규 업무 생성',
          'state', v_gate,
          'allowed', v_gate = 'open',
          'enforcedBy', 'v1_create_smoke_task',
          'note', '보호 모드에서는 거절되고 감사 이벤트가 남습니다.'
        ),
        jsonb_build_object(
          'category', 'autonomy',
          'label', '자율 PLAN 전개',
          'state', v_gate,
          'allowed', v_gate = 'open',
          'enforcedBy', 'v1_submit_plan',
          'note', '보호 모드에서는 새 하위 업무를 만들지 않습니다. 이미 열린 PLAN의 검수·완료는 계속됩니다.'
        ),
        jsonb_build_object(
          'category', 'review-and-backup',
          'label', '검수·긴급 정지·백업·정리',
          'state', 'open',
          'allowed', true,
          'enforcedBy', 'none',
          'note', '보호 모드에서도 막지 않습니다. 막히면 복구할 방법이 사라집니다.'
        )
      ),
      'providerQuotas', jsonb_build_array(
        jsonb_build_object('name', 'database', 'state', case when v_size is null then 'unobserved' else 'observed' end, 'observedBytes', v_size, 'limitBytes', v_limit),
        jsonb_build_object('name', 'egress', 'state', 'unconfirmed', 'note', 'Supabase 대시보드 확인 전에는 값을 만들지 않습니다.'),
        jsonb_build_object('name', 'storage', 'state', 'unconfirmed', 'note', 'Storage 사용량은 이 서버에서 조회할 수 없습니다.'),
        jsonb_build_object('name', 'edgeFunctionCalls', 'state', 'unconfirmed', 'note', 'Edge Functions 월 50만 호출(2026-12-11 확인)은 대시보드 확인값입니다.'),
        jsonb_build_object('name', 'ciMinutes', 'state', 'unconfirmed', 'note', 'GitHub Actions 무료 분은 저장소 설정에서 확인합니다.'),
        jsonb_build_object('name', 'hostingBuilds', 'state', 'unconfirmed', 'note', '호스팅 빌드 횟수는 아직 배포 전이라 미확인입니다.')
      ),
      'backup', v_backup,
      'retention', jsonb_build_object(
        'reportRetentionDays', app_private.report_retention_days(),
        'allowed', v_stage in ('review_cleanup', 'archive_start', 'backup_cleanup', 'protect_mode', 'over_limit'),
        'requiresVerifiedBackup', true,
        'note', '정리는 기본이 미리보기입니다. 검증·복원 시험된 백업이 삭제 대상보다 나중이어야 적용됩니다.'
      ),
      'nextSteps', case v_stage
        when 'normal' then jsonb_build_array('정상 범위입니다. 주간 전체 백업만 유지하세요.')
        when 'review_cleanup' then jsonb_build_array('정리 후보를 미리보기로 확인하세요.', '백업 주기를 확인하세요.')
        when 'archive_start' then jsonb_build_array('장기 보관 대상 export를 시작하세요.', '정리 후보 미리보기를 확인하세요.')
        when 'backup_cleanup' then jsonb_build_array('백업을 만들고 복원 시험까지 통과시키세요.', '그 뒤에만 정리를 적용하세요.')
        when 'protect_mode' then jsonb_build_array('보호 모드가 켜졌습니다. 신규 업무·자율 작업이 거절됩니다.', '백업·복원 시험 후 정리를 적용하세요.')
        when 'over_limit' then jsonb_build_array('무료 한도를 넘었습니다. 정리를 먼저 적용하세요.', '유료 전환은 사용자 결정입니다. 자동 결제하지 않습니다.')
        else jsonb_build_array('DB 크기를 관측하지 못했습니다. 관리자 확인값으로만 판단하세요.')
      end,
      'unobservable', jsonb_build_array(
        'Supabase egress·Storage·Edge 호출·CI·호스팅 사용량은 이 서버에서 조회할 수 없습니다.',
        '자동 백업 실행 주체가 없으면 백업은 수동이며, 이 화면은 완료를 대신 주장하지 않습니다.'
      )
    )
  );
end;
$$;

create or replace function public.v1_set_protect_mode(
  p_active boolean,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_state jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '보호 모드는 관리자만 바꿉니다.');
  end if;

  if p_active is null then
    return app_private.json_response(false, 'VALIDATION_ERROR', '보호 모드 값을 지정해야 합니다.', jsonb_build_object('field', 'p_active'));
  end if;

  if p_active and v_reason is null then
    return app_private.json_response(false, 'VALIDATION_ERROR', '보호 모드를 켤 때는 이유가 필요합니다.', jsonb_build_object('field', 'p_reason'));
  end if;

  if v_reason is not null and (character_length(v_reason) > 500 or app_private.looks_like_secret(v_reason)) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '이유는 500자 이하여야 하고 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_reason'));
  end if;

  update app_private.resource_controls
     set manual_protect = p_active,
         reason = case when p_active then v_reason else null end,
         actor_entity_id = v_entity.id,
         version = version + 1
   where id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'protect_mode_changed',
    'resource_controls',
    null,
    case when p_active then 'warning' else 'info' end,
    jsonb_build_object('active', p_active, 'reason', v_reason)
  );

  v_state := app_private.protect_mode_state();

  return app_private.json_response(true, 'OK', 'OK', jsonb_build_object('protectMode', v_state));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Backup manifest RPCs (T20)
-- ---------------------------------------------------------------------------
create or replace function public.v1_record_backup_manifest(
  p_file_name text,
  p_schema_version text,
  p_export_at timestamptz,
  p_checksum_sha256 text,
  p_size_bytes bigint,
  p_backup_kind text default 'incremental',
  p_storage text default 'user_pc',
  p_key_reference text default null,
  p_table_counts jsonb default '{}'::jsonb,
  p_note text default null,
  p_restore_tested boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_checksum text := lower(btrim(coalesce(p_checksum_sha256, '')));
  v_file text := nullif(btrim(coalesce(p_file_name, '')), '');
  v_schema text := nullif(btrim(coalesce(p_schema_version, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_counts jsonb := coalesce(p_table_counts, '{}'::jsonb);
  v_item app_private.backup_manifests;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '백업 기록은 관리자만 남깁니다.');
  end if;

  if v_file is null or character_length(v_file) > 200 or v_file ~ '[/\\]' or app_private.looks_like_secret(v_file) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '파일 이름은 경로 없이 200자 이하여야 합니다.', jsonb_build_object('field', 'p_file_name'));
  end if;

  if v_schema is null or v_schema !~ '^[0-9]{8,14}[A-Za-z0-9._-]{0,100}$' then
    return app_private.json_response(false, 'VALIDATION_ERROR', '스키마 버전은 마이그레이션 이름 형식이어야 합니다.', jsonb_build_object('field', 'p_schema_version'));
  end if;

  if v_checksum !~ '^[0-9a-f]{64}$' then
    return app_private.json_response(false, 'VALIDATION_ERROR', '체크섬은 SHA-256 64자리 hex여야 합니다.', jsonb_build_object('field', 'p_checksum_sha256'));
  end if;

  if p_export_at is null or p_export_at < timestamptz '2020-01-01' or p_export_at > now() + interval '1 day' then
    return app_private.json_response(false, 'VALIDATION_ERROR', 'export 시각이 비어 있거나 미래입니다.', jsonb_build_object('field', 'p_export_at'));
  end if;

  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 107374182400 then
    return app_private.json_response(false, 'VALIDATION_ERROR', '크기는 0보다 크고 100GiB 이하여야 합니다.', jsonb_build_object('field', 'p_size_bytes'));
  end if;

  if p_backup_kind is null or p_backup_kind not in ('full', 'incremental') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '백업 종류가 올바르지 않습니다.', jsonb_build_object('field', 'p_backup_kind'));
  end if;

  if p_storage is null or p_storage not in ('user_pc', 'user_drive', 'local_dev', 'other') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '보관 위치가 올바르지 않습니다.', jsonb_build_object('field', 'p_storage'));
  end if;

  if not app_private.key_reference_valid(p_key_reference) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '키 참조는 키 자체가 아니라 보관 위치 라벨이어야 합니다.', jsonb_build_object('field', 'p_key_reference'));
  end if;

  if jsonb_typeof(v_counts) <> 'object' or pg_column_size(v_counts) > 16384 then
    return app_private.json_response(false, 'VALIDATION_ERROR', '표별 행 수는 작은 JSON 객체여야 합니다.', jsonb_build_object('field', 'p_table_counts'));
  end if;

  if exists (
    select 1 from jsonb_each(v_counts) as c(key, value)
     where c.key !~ '^[A-Za-z][A-Za-z0-9_.]{0,120}$'
        or jsonb_typeof(c.value) <> 'number'
        or (c.value #>> '{}')::numeric < 0
        or (c.value #>> '{}')::numeric > 1000000000
  ) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '표별 행 수는 0 이상 정수여야 합니다.', jsonb_build_object('field', 'p_table_counts'));
  end if;

  if v_note is not null and (character_length(v_note) > 2000 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '메모는 2000자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note'));
  end if;

  insert into app_private.backup_manifests (
    backup_kind, storage, file_name, size_bytes, schema_version, export_at,
    checksum_sha256, key_reference, table_counts, note, restore_tested,
    restore_tested_at, created_by
  ) values (
    p_backup_kind, p_storage, v_file, p_size_bytes, v_schema, p_export_at,
    v_checksum, nullif(btrim(coalesce(p_key_reference, '')), ''), v_counts, v_note,
    coalesce(p_restore_tested, false),
    case when coalesce(p_restore_tested, false) then now() else null end,
    v_entity.id
  )
  returning * into v_item;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'backup_manifest_recorded',
    'backup_manifest',
    v_item.id,
    'info',
    jsonb_build_object(
      'backupKind', v_item.backup_kind,
      'exportAt', v_item.export_at,
      'schemaVersion', v_item.schema_version,
      'sizeBytes', v_item.size_bytes,
      'restoreTested', v_item.restore_tested,
      'verificationState', v_item.verification_state
    )
  );

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'manifest', app_private.backup_manifest_json(v_item),
      'backup', app_private.backup_status(),
      'note', '기록만으로는 검증이 아닙니다. 복원 시험 결과를 확인한 뒤 검증 상태를 바꿉니다.'
    )
  );
end;
$$;

create or replace function public.v1_verify_backup_manifest(
  p_manifest_id uuid,
  p_verified boolean,
  p_checksum_sha256 text default null,
  p_restore_tested boolean default false,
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
  v_item app_private.backup_manifests;
  v_checksum text := nullif(lower(btrim(coalesce(p_checksum_sha256, ''))), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '백업 검증은 관리자만 기록합니다.');
  end if;

  select * into v_item from app_private.backup_manifests where id = p_manifest_id;

  if v_item.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '백업 기록을 찾지 못했습니다.', jsonb_build_object('field', 'p_manifest_id'));
  end if;

  if p_verified is null then
    return app_private.json_response(false, 'VALIDATION_ERROR', '검증 결과를 지정해야 합니다.', jsonb_build_object('field', 'p_verified'));
  end if;

  if v_checksum is not null and v_checksum <> v_item.checksum_sha256 then
    return app_private.json_response(
      false,
      'CHECKSUM_MISMATCH',
      '다시 계산한 체크섬이 기록과 다릅니다. 이 백업은 검증된 것으로 표시하지 않습니다.',
      jsonb_build_object('manifestId', v_item.id, 'recorded', v_item.checksum_sha256, 'observed', v_checksum)
    );
  end if;

  if v_note is not null and (character_length(v_note) > 2000 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '메모는 2000자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note'));
  end if;

  update app_private.backup_manifests
     set verification_state = case when p_verified then 'verified' else 'failed' end,
         verified_at = now(),
         verified_by = v_entity.id,
         restore_tested = coalesce(v_item.restore_tested, false) or coalesce(p_restore_tested, false),
         restore_tested_at = case
           when coalesce(v_item.restore_tested, false) then v_item.restore_tested_at
           when coalesce(p_restore_tested, false) then now()
           else null
         end,
         note = coalesce(v_note, note)
   where id = v_item.id
  returning * into v_item;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'backup_manifest_verified',
    'backup_manifest',
    v_item.id,
    case when p_verified then 'info' else 'warning' end,
    jsonb_build_object('verified', p_verified, 'restoreTested', v_item.restore_tested)
  );

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object('manifest', app_private.backup_manifest_json(v_item), 'backup', app_private.backup_status())
  );
end;
$$;

create or replace function public.v1_list_backup_manifests(p_limit integer default 25)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_items jsonb;
  v_total integer := 0;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '백업 이력은 관리자만 조회합니다.');
  end if;

  select coalesce(jsonb_agg(app_private.backup_manifest_json(m) order by m.export_at desc), '[]'::jsonb)
    into v_items
    from (
      select * from app_private.backup_manifests order by export_at desc limit v_limit
    ) m;

  select count(*)::integer into v_total from app_private.backup_manifests;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'manifests', v_items,
      'count', jsonb_array_length(v_items),
      'total', v_total,
      'limit', v_limit,
      'status', app_private.backup_status(),
      'note', '자동 백업 실행 주체가 없으면 이 목록은 수동 기록입니다. 기록이 없다고 백업이 성공한 것으로 표시하지 않습니다.'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Retention policy (T20)
-- ---------------------------------------------------------------------------
create or replace function app_private.report_retention_days()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select least(3650, greatest(7, (p.data ->> 'max')::integer))
        from app_private.policies p
       where p.policy_key = 'limit.report_retention_days'
         and p.kind = 'limit'
         and p.state = 'active'
         and jsonb_typeof(p.data -> 'max') = 'number'
         and (p.expires_at is null or p.expires_at > now())
       order by p.version desc
       limit 1
    ),
    90
  );
$$;

comment on function app_private.report_retention_days() is
  '§13.2 report retention window (default 90 days). Only superseded/archived reports can ever be candidates.';

create or replace function public.v1_apply_retention_policy(
  p_limit integer default 100,
  p_apply boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_days integer := app_private.report_retention_days();
  v_cutoff timestamptz;
  v_ids uuid[];
  v_rows jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_oldest timestamptz;
  v_by_kind jsonb := '{}'::jsonb;
  v_backup app_private.backup_manifests;
  v_status jsonb;
  v_deleted integer := 0;
  v_protected jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '보존 정리는 관리자만 실행합니다.');
  end if;

  if p_apply is null then
    return app_private.json_response(false, 'VALIDATION_ERROR', '미리보기인지 적용인지 지정해야 합니다.', jsonb_build_object('field', 'p_apply'));
  end if;

  v_cutoff := now() - make_interval(days => v_days);

  -- A row is a candidate only when all of these hold:
  --   * it is an ordinary output (result / checkpoint summary / message /
  --     finding / notification), not a verification, rebuttal, correction or
  --     briefing — those are the record of what was checked and disputed,
  --   * it is already superseded or archived,
  --   * no memory cites it, no child report revises it, no notification points
  --     at it, no effect key belongs to its task,
  --   * its task is not live (open, claimed, submitted, waiting, blocked).
  with candidates as (
    select r.id, r.kind, r.created_at
      from app_private.reports r
     where r.kind in ('result', 'checkpoint_summary', 'message', 'finding', 'notification')
       and r.status in ('superseded', 'archived')
       and r.created_at < v_cutoff
       and not exists (
         select 1 from app_private.knowledge k where k.source_report_id = r.id
       )
       and not exists (
         select 1 from app_private.reports child where child.revision_of = r.id
       )
       and not exists (
         select 1 from app_private.notifications n where n.report_id = r.id
       )
       and not exists (
         select 1
           from app_private.effect_keys e
          where e.task_id = r.task_id
       )
       and (
         r.task_id is null
         or exists (
           select 1
             from app_private.tasks t
            where t.id = r.task_id
              and t.status in ('done', 'cancelled', 'failed')
         )
       )
     order by r.created_at
     limit v_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind) order by c.created_at), '[]'::jsonb),
         count(*)::integer,
         min(c.created_at)
    into v_rows, v_total, v_oldest
    from candidates c;

  v_ids := array(select (item ->> 'id')::uuid from jsonb_array_elements(v_rows) item);
  v_by_kind := coalesce(
    (
      select jsonb_object_agg(per.kind, per.n)
        from (
          select item ->> 'kind' as kind, count(*)::integer as n
            from jsonb_array_elements(v_rows) item
           group by 1
        ) per
    ),
    '{}'::jsonb
  );

  -- What the policy deliberately keeps, counted so the answer shows the choice
  -- instead of an empty number.
  select jsonb_build_object(
           'auditEvents', (select count(*)::integer from app_private.events),
           'verificationReports', (
             select count(*)::integer from app_private.reports
              where kind in ('verification', 'rebuttal', 'correction', 'briefing')
           ),
           'citedByMemory', (
             select count(*)::integer from app_private.reports r
              where r.created_at < v_cutoff
                and exists (select 1 from app_private.knowledge k where k.source_report_id = r.id)
           ),
           'liveWork', (
             select count(*)::integer from app_private.reports r
              where r.created_at < v_cutoff
                and r.task_id is not null
                and exists (
                  select 1 from app_private.tasks t
                   where t.id = r.task_id
                     and t.status not in ('done', 'cancelled', 'failed')
                )
           ),
           'waitingApproval', (
             select count(*)::integer from app_private.tasks where status = 'waiting_approval'
           )
         )
    into v_protected;

  v_status := app_private.backup_status();

  if v_total = 0 then
    return app_private.json_response(
      true, 'OK', 'OK',
      jsonb_build_object(
        'mode', case when p_apply then 'applied' else 'dry_run' end,
        'retentionDays', v_days,
        'cutoff', v_cutoff,
        'candidates', jsonb_build_object('total', 0, 'byKind', '{}'::jsonb, 'oldestAt', null),
        'deleted', 0,
        'protected', v_protected,
        'backup', v_status,
        'note', '정리 후보가 없습니다. 삭제한 행도 없습니다. 감사 이벤트는 append-only라 후보가 될 수 없습니다.'
      )
    );
  end if;

  if not p_apply then
    return app_private.json_response(
      true, 'OK', 'OK',
      jsonb_build_object(
        'mode', 'dry_run',
        'retentionDays', v_days,
        'cutoff', v_cutoff,
        'candidates', jsonb_build_object(
          'total', v_total,
          'byKind', v_by_kind,
          'oldestAt', v_oldest,
          'ids', to_jsonb(v_ids)
        ),
        'deleted', 0,
        'protected', v_protected,
        'backup', v_status,
        'note', '미리보기입니다. 아무 행도 지우지 않았습니다. 적용은 검증·복원 시험된 백업이 필요합니다.'
      )
    );
  end if;

  -- Independent, verified, restore-tested backup newer than the oldest row to
  -- delete. Anything less is not permission to delete.
  if coalesce((v_status ->> 'total')::integer, 0) = 0 then
    return app_private.json_response(
      false, 'BACKUP_REQUIRED',
      '기록된 백업이 없어 정리를 적용하지 않았습니다.',
      jsonb_build_object('backup', v_status, 'candidates', jsonb_build_object('total', v_total, 'oldestAt', v_oldest))
    );
  end if;

  select * into v_backup
    from app_private.backup_manifests
   where verification_state = 'verified'
   order by export_at desc
   limit 1;

  if v_backup.id is null then
    return app_private.json_response(
      false, 'UNVERIFIED_BACKUP',
      '검증된 백업이 없어 정리를 적용하지 않았습니다.',
      jsonb_build_object('backup', v_status, 'candidates', jsonb_build_object('total', v_total, 'oldestAt', v_oldest))
    );
  end if;

  if not v_backup.restore_tested then
    return app_private.json_response(
      false, 'RESTORE_NOT_TESTED',
      '검증된 백업의 실제 복원 시험이 없어 정리를 적용하지 않았습니다.',
      jsonb_build_object('backupManifestId', v_backup.id, 'backup', v_status)
    );
  end if;

  if v_backup.export_at < v_oldest then
    return app_private.json_response(
      false, 'BACKUP_STALE',
      '삭제 대상보다 나중에 만들어진 검증 백업이 없어 정리를 적용하지 않았습니다.',
      jsonb_build_object(
        'backupManifestId', v_backup.id,
        'backupExportAt', v_backup.export_at,
        'oldestCandidateAt', v_oldest
      )
    );
  end if;

  delete from app_private.reports r
   where r.id = any(v_ids);
  get diagnostics v_deleted = row_count;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'retention_applied',
    'reports',
    null,
    'info',
    jsonb_build_object(
      'deleted', v_deleted,
      'retentionDays', v_days,
      'cutoff', v_cutoff,
      'byKind', v_by_kind,
      'backupManifestId', v_backup.id,
      'backupExportAt', v_backup.export_at
    )
  );

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'mode', 'applied',
      'retentionDays', v_days,
      'cutoff', v_cutoff,
      'candidates', jsonb_build_object('total', v_total, 'byKind', v_by_kind, 'oldestAt', v_oldest),
      'deleted', v_deleted,
      'protected', v_protected,
      'backup', app_private.backup_status(),
      'note', '삭제는 위 후보에 한정됩니다. 감사 이벤트·검증·승인·활성 업무·기억 근거는 후보가 아니며 지우지 않았습니다.'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Release gate RPCs (T25)
-- ---------------------------------------------------------------------------
create or replace function public.v1_record_release_gate(
  p_gate_type text,
  p_status text,
  p_summary text,
  p_pr_number integer default null,
  p_commit_sha text default null,
  p_branch text default null,
  p_environment text default null,
  p_evidence jsonb default '[]'::jsonb,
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
  v_summary text := nullif(btrim(coalesce(p_summary, '')), '');
  v_sha text := nullif(lower(btrim(coalesce(p_commit_sha, ''))), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_item app_private.release_gates;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '배포·원복 기록은 관리자만 남깁니다.');
  end if;

  if p_gate_type is null or p_gate_type not in ('pr', 'ci', 'review', 'deploy', 'rollback', 'smoke') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '게이트 종류가 올바르지 않습니다.', jsonb_build_object('field', 'p_gate_type'));
  end if;

  if p_status is null or p_status not in ('pending', 'passed', 'failed', 'skipped') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '게이트 상태가 올바르지 않습니다.', jsonb_build_object('field', 'p_status'));
  end if;

  if v_summary is null or character_length(v_summary) > 1000 or app_private.looks_like_secret(v_summary) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '요약은 1~1000자이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_summary'));
  end if;

  if p_gate_type in ('pr', 'ci', 'review') and (p_pr_number is null or p_pr_number <= 0) then
    return app_private.json_response(false, 'VALIDATION_ERROR', 'PR·CI·검수 기록에는 PR 번호가 필요합니다.', jsonb_build_object('field', 'p_pr_number'));
  end if;

  if p_pr_number is not null and (p_pr_number <= 0 or p_pr_number >= 1000000) then
    return app_private.json_response(false, 'VALIDATION_ERROR', 'PR 번호가 올바르지 않습니다.', jsonb_build_object('field', 'p_pr_number'));
  end if;

  if v_sha is not null and v_sha !~ '^[0-9a-f]{7,40}$' then
    return app_private.json_response(false, 'VALIDATION_ERROR', '커밋은 7~40자리 hex여야 합니다.', jsonb_build_object('field', 'p_commit_sha'));
  end if;

  if p_gate_type in ('deploy', 'rollback') and v_sha is null then
    return app_private.json_response(false, 'VALIDATION_ERROR', '배포·원복 기록에는 커밋이 필요합니다.', jsonb_build_object('field', 'p_commit_sha'));
  end if;

  if p_gate_type in ('deploy', 'rollback') and (p_environment is null or p_environment not in ('local', 'ci', 'staging', 'production', 'preview')) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '배포·원복 기록에는 환경이 필요합니다.', jsonb_build_object('field', 'p_environment'));
  end if;

  if p_environment is not null and p_environment not in ('local', 'ci', 'staging', 'production', 'preview') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '환경 이름이 올바르지 않습니다.', jsonb_build_object('field', 'p_environment'));
  end if;

  if p_branch is not null and p_branch !~ '^[A-Za-z0-9._/-]{1,120}$' then
    return app_private.json_response(false, 'VALIDATION_ERROR', '브랜치 이름이 올바르지 않습니다.', jsonb_build_object('field', 'p_branch'));
  end if;

  if not app_private.evidence_is_safe(coalesce(p_evidence, '[]'::jsonb)) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '증거는 20개 이하의 URL·객체이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_evidence'));
  end if;

  if v_note is not null and (character_length(v_note) > 2000 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(false, 'VALIDATION_ERROR', '메모는 2000자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note'));
  end if;

  insert into app_private.release_gates (
    gate_type, status, pr_number, commit_sha, branch, environment, summary, evidence,
    recorded_by, meta
  ) values (
    p_gate_type, p_status, p_pr_number, v_sha, nullif(btrim(coalesce(p_branch, '')), ''),
    p_environment, v_summary, coalesce(p_evidence, '[]'::jsonb), v_entity.id,
    case when v_note is null then '{}'::jsonb else jsonb_build_object('note', v_note) end
  )
  returning * into v_item;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'release_gate_recorded',
    'release_gate',
    v_item.id,
    case when v_item.status = 'failed' then 'warning' else 'info' end,
    jsonb_build_object(
      'gateType', v_item.gate_type,
      'status', v_item.status,
      'prNumber', v_item.pr_number,
      'commitSha', v_item.commit_sha,
      'environment', v_item.environment
    )
  );

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object('gate', app_private.release_gate_json(v_item))
  );
end;
$$;

create or replace function public.v1_list_release_gates(
  p_limit integer default 25,
  p_gate_type text default null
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
  v_items jsonb;
  v_total integer := 0;
  v_last_deploy app_private.release_gates;
  v_last_rollback app_private.release_gates;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '배포·원복 이력은 관리자만 조회합니다.');
  end if;

  if p_gate_type is not null and p_gate_type not in ('pr', 'ci', 'review', 'deploy', 'rollback', 'smoke') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '게이트 종류가 올바르지 않습니다.', jsonb_build_object('field', 'p_gate_type'));
  end if;

  select coalesce(jsonb_agg(app_private.release_gate_json(g) order by g.recorded_at desc), '[]'::jsonb)
    into v_items
    from (
      select * from app_private.release_gates
       where p_gate_type is null or gate_type = p_gate_type
       order by recorded_at desc
       limit v_limit
    ) g;

  select count(*)::integer into v_total
    from app_private.release_gates
   where p_gate_type is null or gate_type = p_gate_type;

  select * into v_last_deploy
    from app_private.release_gates
   where gate_type = 'deploy' and status = 'passed'
   order by recorded_at desc
   limit 1;

  select * into v_last_rollback
    from app_private.release_gates
   where gate_type = 'rollback' and status = 'passed'
   order by recorded_at desc
   limit 1;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'gates', v_items,
      'count', jsonb_array_length(v_items),
      'total', v_total,
      'limit', v_limit,
      'lastPassedDeployAt', v_last_deploy.recorded_at,
      'lastPassedDeployCommit', v_last_deploy.commit_sha,
      'lastPassedRollbackAt', v_last_rollback.recorded_at,
      'rollbackAfterLastDeploy', case
        when v_last_deploy.id is null then null
        when v_last_rollback.id is null then false
        else v_last_rollback.recorded_at > v_last_deploy.recorded_at
      end,
      'note', 'GitHub Actions 실행 로그가 원본입니다. 이 표는 무엇을 확인했는지와 언제인지를 남깁니다. 이 화면은 배포를 실행하지 않습니다.'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Protect-mode gates on the creation paths (T19)
--    The P1/P4 body stays the single implementation of the work; it is moved to
--    `app_private` and called through a wrapper that checks the gate first, so
--    the business rules cannot drift between the two copies.
-- ---------------------------------------------------------------------------
alter function public.v1_create_smoke_task(text, jsonb) set schema app_private;
revoke all on function app_private.v1_create_smoke_task(text, jsonb) from public;
revoke all on function app_private.v1_create_smoke_task(text, jsonb) from anon;
revoke all on function app_private.v1_create_smoke_task(text, jsonb) from authenticated;

create or replace function public.v1_create_smoke_task(
  p_title text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_gate jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 테스트 업무를 만들 수 있습니다.');
  end if;

  v_gate := app_private.write_gate('task.create');

  if v_gate is not null then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
    values (
      v_entity.id, 'protect_mode_blocked', 'rpc', null, 'warning',
      jsonb_build_object('rpc', 'v1_create_smoke_task', 'category', 'task.create', 'stage', v_gate ->> 'stage')
    );
    return app_private.json_response(false, 'PROTECT_MODE', '보호 모드에서는 새 업무를 만들지 않습니다.', v_gate);
  end if;

  return app_private.v1_create_smoke_task(p_title, p_payload);
end;
$$;

alter function public.v1_submit_plan(uuid, jsonb, uuid, bigint) set schema app_private;
revoke all on function app_private.v1_submit_plan(uuid, jsonb, uuid, bigint) from public;
revoke all on function app_private.v1_submit_plan(uuid, jsonb, uuid, bigint) from anon;
revoke all on function app_private.v1_submit_plan(uuid, jsonb, uuid, bigint) from authenticated;

create or replace function public.v1_submit_plan(
  p_task_id uuid,
  p_task_graph jsonb,
  p_request_id uuid default null,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_gate jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  v_gate := app_private.write_gate('autonomy');

  if v_gate is not null then
    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
    values (
      v_entity.id, 'protect_mode_blocked', 'rpc', p_task_id, 'warning',
      jsonb_build_object('rpc', 'v1_submit_plan', 'category', 'autonomy', 'stage', v_gate ->> 'stage')
    );
    return app_private.json_response(false, 'PROTECT_MODE', '보호 모드에서는 자율 PLAN을 전개하지 않습니다.', v_gate);
  end if;

  return app_private.v1_submit_plan(p_task_id, p_task_graph, p_request_id, p_expected_version);
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. P6 answers stay compatible, and now name the protect mode
--    The P6 bodies are moved to app_private and wrapped. Nothing else about
--    their answer changes; the wrapper only injects the protect-mode block.
-- ---------------------------------------------------------------------------
alter function public.v1_get_ops_summary() set schema app_private;
revoke all on function app_private.v1_get_ops_summary() from public;
revoke all on function app_private.v1_get_ops_summary() from anon;
revoke all on function app_private.v1_get_ops_summary() from authenticated;

create or replace function public.v1_get_ops_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_base jsonb;
begin
  v_base := app_private.v1_get_ops_summary();

  if coalesce((v_base ->> 'ok')::boolean, false) is not true then
    return v_base;
  end if;

  return jsonb_set(
    v_base,
    '{data,freeResources,protectMode}',
    app_private.protect_mode_state(),
    true
  );
end;
$$;

alter function public.v1_get_settings() set schema app_private;
revoke all on function app_private.v1_get_settings() from public;
revoke all on function app_private.v1_get_settings() from anon;
revoke all on function app_private.v1_get_settings() from authenticated;

create or replace function public.v1_get_settings()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_base jsonb;
begin
  v_base := app_private.v1_get_settings();

  if coalesce((v_base ->> 'ok')::boolean, false) is not true then
    return v_base;
  end if;

  return jsonb_set(
    v_base,
    '{data,protectMode}',
    app_private.protect_mode_state(),
    true
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Grants — new public RPCs to authenticated only
-- ---------------------------------------------------------------------------
revoke all on function public.v1_get_resource_budget() from public;
revoke all on function public.v1_get_resource_budget() from anon;
grant execute on function public.v1_get_resource_budget() to authenticated;

revoke all on function public.v1_set_protect_mode(boolean, text) from public;
revoke all on function public.v1_set_protect_mode(boolean, text) from anon;
grant execute on function public.v1_set_protect_mode(boolean, text) to authenticated;

revoke all on function public.v1_record_backup_manifest(text, text, timestamptz, text, bigint, text, text, text, jsonb, text, boolean) from public;
revoke all on function public.v1_record_backup_manifest(text, text, timestamptz, text, bigint, text, text, text, jsonb, text, boolean) from anon;
grant execute on function public.v1_record_backup_manifest(text, text, timestamptz, text, bigint, text, text, text, jsonb, text, boolean) to authenticated;

revoke all on function public.v1_verify_backup_manifest(uuid, boolean, text, boolean, text) from public;
revoke all on function public.v1_verify_backup_manifest(uuid, boolean, text, boolean, text) from anon;
grant execute on function public.v1_verify_backup_manifest(uuid, boolean, text, boolean, text) to authenticated;

revoke all on function public.v1_list_backup_manifests(integer) from public;
revoke all on function public.v1_list_backup_manifests(integer) from anon;
grant execute on function public.v1_list_backup_manifests(integer) to authenticated;

revoke all on function public.v1_apply_retention_policy(integer, boolean) from public;
revoke all on function public.v1_apply_retention_policy(integer, boolean) from anon;
grant execute on function public.v1_apply_retention_policy(integer, boolean) to authenticated;

revoke all on function public.v1_record_release_gate(text, text, text, integer, text, text, text, jsonb, text) from public;
revoke all on function public.v1_record_release_gate(text, text, text, integer, text, text, text, jsonb, text) from anon;
grant execute on function public.v1_record_release_gate(text, text, text, integer, text, text, text, jsonb, text) to authenticated;

revoke all on function public.v1_list_release_gates(integer, text) from public;
revoke all on function public.v1_list_release_gates(integer, text) from anon;
grant execute on function public.v1_list_release_gates(integer, text) to authenticated;

revoke all on function public.v1_create_smoke_task(text, jsonb) from public;
revoke all on function public.v1_create_smoke_task(text, jsonb) from anon;
grant execute on function public.v1_create_smoke_task(text, jsonb) to authenticated;

revoke all on function public.v1_submit_plan(uuid, jsonb, uuid, bigint) from public;
revoke all on function public.v1_submit_plan(uuid, jsonb, uuid, bigint) from anon;
grant execute on function public.v1_submit_plan(uuid, jsonb, uuid, bigint) to authenticated;

revoke all on function public.v1_get_ops_summary() from public;
revoke all on function public.v1_get_ops_summary() from anon;
grant execute on function public.v1_get_ops_summary() to authenticated;

revoke all on function public.v1_get_settings() from public;
revoke all on function public.v1_get_settings() from anon;
grant execute on function public.v1_get_settings() to authenticated;

-- Internal helpers stay unreachable from anon/authenticated.
revoke all on function app_private.db_usage_stage(numeric) from public;
revoke all on function app_private.db_usage_stage(numeric) from anon;
revoke all on function app_private.db_usage_stage(numeric) from authenticated;

revoke all on function app_private.looks_like_secret(text) from public;
revoke all on function app_private.looks_like_secret(text) from anon;
revoke all on function app_private.looks_like_secret(text) from authenticated;

revoke all on function app_private.key_reference_valid(text) from public;
revoke all on function app_private.key_reference_valid(text) from anon;
revoke all on function app_private.key_reference_valid(text) from authenticated;

revoke all on function app_private.protect_mode_state() from public;
revoke all on function app_private.protect_mode_state() from anon;
revoke all on function app_private.protect_mode_state() from authenticated;

revoke all on function app_private.write_gate(text) from public;
revoke all on function app_private.write_gate(text) from anon;
revoke all on function app_private.write_gate(text) from authenticated;

revoke all on function app_private.backup_manifest_json(app_private.backup_manifests) from public;
revoke all on function app_private.backup_manifest_json(app_private.backup_manifests) from anon;
revoke all on function app_private.backup_manifest_json(app_private.backup_manifests) from authenticated;

revoke all on function app_private.backup_status() from public;
revoke all on function app_private.backup_status() from anon;
revoke all on function app_private.backup_status() from authenticated;

revoke all on function app_private.release_gate_json(app_private.release_gates) from public;
revoke all on function app_private.release_gate_json(app_private.release_gates) from anon;
revoke all on function app_private.release_gate_json(app_private.release_gates) from authenticated;

revoke all on function app_private.evidence_is_safe(jsonb) from public;
revoke all on function app_private.evidence_is_safe(jsonb) from anon;
revoke all on function app_private.evidence_is_safe(jsonb) from authenticated;

revoke all on function app_private.report_retention_days() from public;
revoke all on function app_private.report_retention_days() from anon;
revoke all on function app_private.report_retention_days() from authenticated;

commit;
