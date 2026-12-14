-- A30 — 에이전트 전용 장기 API 키(D-092)
--
-- 왜: 각 피클(외부 AI 에이전트)은 웹 `/agent` 로그인 대신 RPC 를 직접 호출하려 하지만,
--   Supabase access_token 은 1시간이면 만료되고 이를 안전하게 보관할 방법이 없다.
--   비밀번호를 폴링 지침 파일에 남기는 것도 금지다. 그래서 코난 등이 `v1_agent_feed` 를
--   부르면 401(로그인 없음)로 막혔다. 사용자 승인(2026-12-14): "API로 돌려라".
--
-- 무엇을 더하는가
--   1) 테이블 `app_private.agent_api_keys` — 에이전트별 장기 키 1개(해시만 저장, 만료 없음,
--      revoked_at 으로 취소). 원문은 발급 순간에만 반환하고 DB·로그·문서에 남기지 않는다.
--   2) `app_private.entity_by_agent_key(p_key)` — 키 원문의 sha256 hex 로 에이전트를 찾고
--      last_used_at 을 갱신한다(그래서 STABLE 이 아니다).
--   3) `app_private.issue_agent_key(p_agent_id, p_label)` — 키 발급 헬퍼(내부용).
--   4) `app_private.revoke_agent_key(p_key_id)` — 키 취소 헬퍼(내부용).
--   5) `public.v1_agent_api(p_api_key, p_action, p_args)` — 유일한 공개 진입점.
--      action: whoami·feed·claim·context·submit·fail. JWT 없이(anon 롤 + publishable apikey)
--      호출할 수 있도록 anon 에 execute 를 준다. 키가 틀리거나 취소되었으면 UNAUTHENTICATED.
--
-- 기존 동작을 깨지 않는 방법 (A26·A27·A28·A29 보존)
--   지금까지 공개 `v1_*` 함수 안에 있던 로직을 **엔티티를 인자로 받는 내부 구현**으로 옮기고,
--   기존 `v1_*` 는 `app_private.current_entity()` 를 넘겨 호출하는 얇은 껍데기로 바꾼다.
--   · app_private.agent_feed_for(p_entity, p_status, p_limit)      ← v1_agent_feed 본문(A29)
--   · app_private.claim_task_entry(p_entity, p_task_id, p_request_id)  ← v1_claim_task 본문
--         (A19 제한 일감 선행 거절 · 멱등 · 비상정지 · 바인딩 가드 · claim_task_impl)
--   · app_private.submit_task_result_entry(...)                     ← v1_submit_task_result 본문
--   · app_private.report_task_failure_entry(...)                    ← v1_report_task_failure 본문
--   · app_private.task_context_for(p_entity, p_task_id, p_lease_token) ← v1_get_task_context 본문
--   시그니처·응답 모양(json_response)·오버로드는 그대로다. `v1_list_agent_tasks`(A28)·
--   heartbeat·claim_next·검수·취소 등 나머지 표면은 손대지 않는다.
--
-- 쓰기 응답 마스킹(A19·A22)은 어떻게 유지하나
--   A19/A22 의 마스킹은 `viewer_is_agent()`(= auth.uid() 기반)에 기대므로 키 경로(anon·JWT 없음)
--   에서는 역할을 알 수 없다. 그래서 `app_private.mask_task_payloads(p_response, p_is_agent)` 를
--   새로 두고, `v1_agent_api` 가 키 주인의 역할로 응답을 한 번 거른다(admin 이 아니면 가림).
--   기존 `mask_replayed_task_payload` 는 같은 함수에 위임하므로 동작·응답이 그대로다.
--   restrictedToAdmin 일감은 애초에 claim 진입에서 NOT_FOUND 로 거절되고(A19 유지),
--   피드도 agent 분기에서 제외되므로 목록으로도 새지 않는다.
--
-- 보안 규칙
--   · 키 해시는 `sha256(convert_to(key,'UTF8'))` hex — 코어 함수만 쓴다(pgcrypto 의존 없음).
--   · 모든 함수 `security definer` + `set search_path = ''`, 인자·테이블 이름은 스키마 한정.
--   · 키 원문은 어떤 comment·docs·로그에도 남기지 않는다. DB 에는 key_hash 만 남는다.
--   · `app_private` 테이블은 RLS 를 켜고 정책을 두지 않는다(기존 관례와 같은 fail-closed).
--   · 유출 시 대응: `update app_private.agent_api_keys set revoked_at = now() where id = ...;`
--     (또는 `select app_private.revoke_agent_key(id)`) 후 새 키 발급.

-- ---------------------------------------------------------------------------
-- 1. 키 테이블 — 해시만 저장한다
-- ---------------------------------------------------------------------------
create table if not exists app_private.agent_api_keys (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references app_private.entities (id) on delete cascade,
  -- sha256 hex 64자. 원문은 저장하지 않는다.
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  label text check (label is null or character_length(label) <= 120),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);

comment on table app_private.agent_api_keys is
  'A30 long-lived agent API keys. Only the sha256 hex of the key is stored; the plaintext is returned once by app_private.issue_agent_key and never persisted.';
comment on column app_private.agent_api_keys.key_hash is
  'sha256 hex of the key plaintext. Never store or log the plaintext.';
comment on column app_private.agent_api_keys.revoked_at is
  'Set when the key is revoked. A revoked key resolves to no entity (UNAUTHENTICATED).';

create index if not exists agent_api_keys_agent_live_idx
  on app_private.agent_api_keys (agent_id)
  where revoked_at is null;

-- 기존 관례: app_private 는 Data API 에 노출하지 않는다(RLS 켜고 정책 없음 + 권한 회수).
alter table app_private.agent_api_keys enable row level security;
revoke all on table app_private.agent_api_keys from public;
revoke all on table app_private.agent_api_keys from anon;
revoke all on table app_private.agent_api_keys from authenticated;

-- ---------------------------------------------------------------------------
-- 2. 키 해시 / 조회 / 발급 / 취소
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_key_hash(p_key text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
$$;

revoke all on function app_private.agent_key_hash(text) from public;
revoke all on function app_private.agent_key_hash(text) from anon;
revoke all on function app_private.agent_key_hash(text) from authenticated;

comment on function app_private.agent_key_hash(text) is
  'A30 sha256 hex of an agent key. Core sha256 only (no pgcrypto dependency).';

-- 키로 에이전트를 찾는다. 없거나 취소되었거나 엔티티가 active 가 아니면 null.
-- last_used_at 을 갱신하므로 volatile 이다.
create or replace function app_private.entity_by_agent_key(p_key text)
returns app_private.entities
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key app_private.agent_api_keys;
  v_entity app_private.entities;
begin
  -- 형식이 명백히 틀린 입력은 조회조차 하지 않는다(해시 계산·오타 구분용).
  if p_key is null
     or character_length(p_key) < 32
     or character_length(p_key) > 200 then
    return null;
  end if;

  select k.*
    into v_key
    from app_private.agent_api_keys k
   where k.key_hash = app_private.agent_key_hash(p_key)
     and k.revoked_at is null;

  if v_key.id is null then
    return null;
  end if;

  select e.*
    into v_entity
    from app_private.entities e
   where e.id = v_key.agent_id
     and e.status = 'active';

  if v_entity.id is null then
    return null;
  end if;

  update app_private.agent_api_keys k
     set last_used_at = now()
   where k.id = v_key.id;

  return v_entity;
end;
$$;

revoke all on function app_private.entity_by_agent_key(text) from public;
revoke all on function app_private.entity_by_agent_key(text) from anon;
revoke all on function app_private.entity_by_agent_key(text) from authenticated;

comment on function app_private.entity_by_agent_key(text) is
  'A30 resolves an active agent from a key plaintext (sha256 lookup, revoked keys excluded) and stamps last_used_at.';

-- 발급: 키 원문을 만들어 돌려주고 DB 에는 해시만 넣는다. 관리자/운영 전용.
create or replace function app_private.issue_agent_key(p_agent_id uuid, p_label text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- uuid v4 두 개(각 122비트)를 붙여 244비트 난수. '-' 를 빼면 64자 hex.
  v_key text := 'aur_live_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if p_agent_id is null then
    raise exception 'issue_agent_key: p_agent_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
      from app_private.entities e
     where e.id = p_agent_id
       and e.role in ('admin', 'agent')
       and e.status = 'active'
  ) then
    raise exception 'issue_agent_key: entity % is not an active admin/agent', p_agent_id
      using errcode = '22023';
  end if;

  insert into app_private.agent_api_keys (agent_id, key_hash, label)
  values (
    p_agent_id,
    app_private.agent_key_hash(v_key),
    nullif(btrim(coalesce(p_label, '')), '')
  );

  return v_key;
end;
$$;

revoke all on function app_private.issue_agent_key(uuid, text) from public;
revoke all on function app_private.issue_agent_key(uuid, text) from anon;
revoke all on function app_private.issue_agent_key(uuid, text) from authenticated;

comment on function app_private.issue_agent_key(uuid, text) is
  'A30 issues one long-lived agent key and returns the plaintext once. Only its sha256 hash is stored.';

create or replace function app_private.revoke_agent_key(p_key_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update app_private.agent_api_keys k
     set revoked_at = coalesce(k.revoked_at, now())
   where k.id = p_key_id
     and k.revoked_at is null;

  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function app_private.revoke_agent_key(uuid) from public;
revoke all on function app_private.revoke_agent_key(uuid) from anon;
revoke all on function app_private.revoke_agent_key(uuid) from authenticated;

comment on function app_private.revoke_agent_key(uuid) is
  'A30 revokes one agent key. Returns true when this call revoked it, false when it was already revoked or absent.';

-- ---------------------------------------------------------------------------
-- 3. 응답 마스킹 — 역할을 인자로 받는 형태(A19·A22 와 같은 경계)
-- ---------------------------------------------------------------------------
create or replace function app_private.mask_task_payloads(p_response jsonb, p_is_agent boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_response jsonb := p_response;
  v_tasks jsonb;
begin
  if p_response is null or not coalesce(p_is_agent, false) then
    return p_response;
  end if;

  if jsonb_typeof(p_response -> 'data' -> 'task') = 'object' then
    v_response := jsonb_set(
      v_response,
      '{data,task}',
      app_private.mask_replay_task_json(p_response -> 'data' -> 'task'),
      false
    );
  end if;

  if jsonb_typeof(p_response -> 'data' -> 'tasks') = 'array' then
    select coalesce(jsonb_agg(app_private.mask_replay_task_json(e) order by ord), '[]'::jsonb)
      into v_tasks
      from jsonb_array_elements(p_response -> 'data' -> 'tasks') with ordinality as x(e, ord);
    v_response := jsonb_set(v_response, '{data,tasks}', v_tasks, false);
  end if;

  return v_response;
end;
$$;

revoke all on function app_private.mask_task_payloads(jsonb, boolean) from public;
revoke all on function app_private.mask_task_payloads(jsonb, boolean) from anon;
revoke all on function app_private.mask_task_payloads(jsonb, boolean) from authenticated;

comment on function app_private.mask_task_payloads(jsonb, boolean) is
  'A30 masks restrictedToAdmin task payloads in a response for a non-admin caller resolved without auth.uid() (agent key path).';

-- 기존 재생 마스킹 함수는 같은 구현에 위임한다(동작·응답 동일).
create or replace function app_private.mask_replayed_task_payload(p_response jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.mask_task_payloads(p_response, app_private.viewer_is_agent());
$$;

revoke all on function app_private.mask_replayed_task_payload(jsonb) from public;
revoke all on function app_private.mask_replayed_task_payload(jsonb) from anon;
revoke all on function app_private.mask_replayed_task_payload(jsonb) from authenticated;

comment on function app_private.mask_replayed_task_payload(jsonb) is
  'P2~ 멱등 재생 응답에서 지금 시점의 restrictedToAdmin 상태를 다시 판정해 agent 호출자에게 일감 payload를 가린다(A22). 응답 구조·다른 필드·상태 전이는 바꾸지 않는다.';

-- ---------------------------------------------------------------------------
-- 4. 피드 — v1_agent_feed(A29) 본문을 엔티티 인자 형태로 옮긴다
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_feed_for(
  p_entity app_private.entities,
  p_status text default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_tasks jsonb;
  v_limit integer;
  v_statuses text[] := array[
    'waiting_dependency', 'waiting_approval',
    'open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed'
  ];
begin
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

  if p_limit is not null and p_limit < 1 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'p_limit 은 1 이상이어야 합니다.',
      jsonb_build_object('field', 'p_limit')
    );
  end if;

  -- 폴링 상한: 기본 20, 최대 100. 더 크게 불러도 100건에서 멈춘다(이그레스 보호).
  v_limit := least(coalesce(p_limit, 20), 100);

  if v_entity.role = 'admin' then
    -- 관리자: restrictedToAdmin 제외 없이 전 상태를 한 목록으로. A28 관리자 목록과
    --   같은 정렬(priority desc, created_at asc)에 상한만 p_limit 이다. 자기 활성
    --   임대는 상한 밖에서도 항상 포함(A27 동작 유지).
    with visible as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
       order by tk.priority desc, tk.created_at asc
       limit v_limit
    ),
    active_lease as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or p_status = 'claimed')
         and tk.status = 'claimed'
         and tk.claimed_by = v_entity.id
         and tk.locked_until > now()
    ),
    merged as (
      select * from visible
      union all
      select * from active_lease
       where id not in (select id from visible)
    )
    select coalesce(
             jsonb_agg(
               app_private.agent_feed_item_json(t)
               order by t.priority desc, t.created_at asc
             ),
             '[]'::jsonb
           )
      into v_tasks
      from merged t;
  else
    -- 에이전트: A28(D-090) 선별 규칙 그대로.
    --   open_feed    — 지금 수령할 수 있는 열린 일감, 최대 p_limit 건(기본 20).
    --   history_feed — 내가 가져갔거나·냈거나·만든 대기 일감 중 최근 20건.
    --   active_lease — 내 활성 임대는 두 상한 밖에서도 항상 포함.
    with open_feed as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
         and tk.status = 'open'
         and not app_private.restricted_to_admin(tk.payload)
         and app_private.claim_task_eligible(v_entity, tk)
       order by tk.priority desc, tk.created_at asc
       limit v_limit
    ),
    history_feed as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
         and tk.status <> 'open'
         and not app_private.restricted_to_admin(tk.payload)
         and (
           tk.claimed_by = v_entity.id
           or (
             tk.status in ('waiting_dependency', 'waiting_approval')
             and tk.author_agent_id = v_entity.id
           )
         )
       order by tk.created_at desc
       limit 20
    ),
    active_lease as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or p_status = 'claimed')
         and tk.status = 'claimed'
         and tk.claimed_by = v_entity.id
         and tk.locked_until > now()
         and not app_private.restricted_to_admin(tk.payload)
    ),
    history_all as (
      select * from history_feed
      union all
      select * from active_lease
       where id not in (select id from history_feed)
    )
    select
      coalesce(
        (
          select jsonb_agg(
                   app_private.agent_feed_item_json(t)
                   order by t.priority desc, t.created_at asc
                 )
            from open_feed t
        ),
        '[]'::jsonb
      )
      ||
      coalesce(
        (
          select jsonb_agg(
                   app_private.agent_feed_item_json(t)
                   order by t.created_at desc
                 )
            from history_all t
        ),
        '[]'::jsonb
      )
      into v_tasks;
  end if;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('tasks', v_tasks, 'count', jsonb_array_length(v_tasks))
  );
end;
$$;

revoke all on function app_private.agent_feed_for(app_private.entities, text, integer) from public;
revoke all on function app_private.agent_feed_for(app_private.entities, text, integer) from anon;
revoke all on function app_private.agent_feed_for(app_private.entities, text, integer) from authenticated;

comment on function app_private.agent_feed_for(app_private.entities, text, integer) is
  'A30 A29 agent feed body, resolved from an explicit entity (JWT path and agent key path share it).';

-- ---------------------------------------------------------------------------
-- 5. 수령 — v1_claim_task(A19·P3) 본문을 엔티티 인자 형태로 옮긴다
-- ---------------------------------------------------------------------------
create or replace function app_private.claim_task_entry(
  p_entity app_private.entities,
  p_task_id uuid,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_idem jsonb;
  v_guard jsonb;
  v_response jsonb;
  v_stop jsonb;
  v_live boolean;
  v_restricted_payload jsonb;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A19: agent 는 restrictedToAdmin 일감을 id 로 수령할 수 없다(존재도 숨긴다).
  --       idempotency 기록보다 앞에서 판정해 거절 응답이 재생으로 새지 않게 한다.
  if v_entity.role <> 'admin' then
    select tk.payload into v_restricted_payload
      from app_private.tasks tk
     where tk.id = p_task_id;
    if found and app_private.restricted_to_admin(v_restricted_payload) then
      return app_private.json_response(
        false,
        'NOT_FOUND',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    end if;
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

revoke all on function app_private.claim_task_entry(app_private.entities, uuid, uuid) from public;
revoke all on function app_private.claim_task_entry(app_private.entities, uuid, uuid) from anon;
revoke all on function app_private.claim_task_entry(app_private.entities, uuid, uuid) from authenticated;

comment on function app_private.claim_task_entry(app_private.entities, uuid, uuid) is
  'A30 v1_claim_task body (A19 restricted guard, idempotency, emergency stop, binding guard, claim_task_impl) from an explicit entity.';

-- ---------------------------------------------------------------------------
-- 6. 제출 — v1_submit_task_result(P2) 본문
-- ---------------------------------------------------------------------------
create or replace function app_private.submit_task_result_entry(
  p_entity app_private.entities,
  p_task_id uuid,
  p_summary text,
  p_result jsonb,
  p_request_id uuid default null,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_idem jsonb;
  v_response jsonb;
begin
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

revoke all on function app_private.submit_task_result_entry(app_private.entities, uuid, text, jsonb, uuid, bigint) from public;
revoke all on function app_private.submit_task_result_entry(app_private.entities, uuid, text, jsonb, uuid, bigint) from anon;
revoke all on function app_private.submit_task_result_entry(app_private.entities, uuid, text, jsonb, uuid, bigint) from authenticated;

comment on function app_private.submit_task_result_entry(app_private.entities, uuid, text, jsonb, uuid, bigint) is
  'A30 v1_submit_task_result body (idempotency + submit_task_result_impl) from an explicit entity.';

-- ---------------------------------------------------------------------------
-- 7. 실패 보고 — v1_report_task_failure(P3) 본문
-- ---------------------------------------------------------------------------
create or replace function app_private.report_task_failure_entry(
  p_entity app_private.entities,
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
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_idem jsonb;
  v_response jsonb;
begin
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

revoke all on function app_private.report_task_failure_entry(app_private.entities, uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from public;
revoke all on function app_private.report_task_failure_entry(app_private.entities, uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from anon;
revoke all on function app_private.report_task_failure_entry(app_private.entities, uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from authenticated;

comment on function app_private.report_task_failure_entry(app_private.entities, uuid, uuid, text, text, jsonb, uuid, bigint, uuid) is
  'A30 v1_report_task_failure body (idempotency + report_task_failure_impl) from an explicit entity.';

-- ---------------------------------------------------------------------------
-- 8. 문맥 — v1_get_task_context(A15) 본문
-- ---------------------------------------------------------------------------
create or replace function app_private.task_context_for(
  p_entity app_private.entities,
  p_task_id uuid,
  p_lease_token uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
    select distinct on (r.task_id) r.id, t.title, r.summary, r.status,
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
     order by r.task_id, r.created_at desc, r.id
     limit 13
  loop
    if jsonb_array_length(v_predecessors) >= 12 then v_truncated := true; exit; end if;
    v_item := jsonb_build_object('id', v_record.id, 'title', left(v_record.title, 200),
      'text', left(v_record.summary || E'\n' || coalesce(v_record.body_text,''), 1200),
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
    v_item := jsonb_build_object('id',v_record.id,'title',left(coalesce(v_record.title,v_record.key),200),
      'text',left(v_record.body_md,1000),'state',v_record.truth_state,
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
$$;

revoke all on function app_private.task_context_for(app_private.entities, uuid, uuid) from public;
revoke all on function app_private.task_context_for(app_private.entities, uuid, uuid) from anon;
revoke all on function app_private.task_context_for(app_private.entities, uuid, uuid) from authenticated;

comment on function app_private.task_context_for(app_private.entities, uuid, uuid) is
  'A30 v1_get_task_context body resolved from an explicit entity (JWT path and agent key path share it).';

-- ---------------------------------------------------------------------------
-- 9. 공개 진입점 — 에이전트 키 하나로 whoami·feed·claim·context·submit·fail
-- ---------------------------------------------------------------------------
-- p_args 는 아래 키를 받는다(카멜·스네이크 둘 다 허용).
--   feed    : status·p_status, limit·p_limit
--   claim   : taskId·p_task_id, requestId·p_request_id
--   context : taskId·p_task_id, leaseToken·p_lease_token
--   submit  : taskId·p_task_id, summary·p_summary, result·p_result,
--             requestId·p_request_id, expectedVersion·p_expected_version
--   fail    : taskId·p_task_id, leaseToken·p_lease_token, failureCode·p_failure_code,
--             reason·p_reason, partialOutcome·p_partial_outcome,
--             requestId·p_request_id, expectedVersion·p_expected_version, bindingId·p_binding_id

create or replace function app_private.arg_text(p_args jsonb, p_camel text, p_snake text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(coalesce(
    case when p_args ? p_camel then p_args ->> p_camel end,
    case when p_args ? p_snake then p_args ->> p_snake end
  )), '');
$$;

create or replace function app_private.arg_int(p_args jsonb, p_camel text, p_snake text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
           when app_private.arg_text(p_args, p_camel, p_snake) ~ '^-?[0-9]{1,9}$'
             then app_private.arg_text(p_args, p_camel, p_snake)::integer
         end;
$$;

create or replace function app_private.arg_bigint(p_args jsonb, p_camel text, p_snake text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
           when app_private.arg_text(p_args, p_camel, p_snake) ~ '^-?[0-9]{1,18}$'
             then app_private.arg_text(p_args, p_camel, p_snake)::bigint
         end;
$$;

create or replace function app_private.arg_uuid(p_args jsonb, p_camel text, p_snake text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
           when app_private.arg_text(p_args, p_camel, p_snake)
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then app_private.arg_text(p_args, p_camel, p_snake)::uuid
         end;
$$;

create or replace function app_private.arg_json(p_args jsonb, p_camel text, p_snake text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
           when p_args ? p_camel and jsonb_typeof(p_args -> p_camel) = 'object'
             then p_args -> p_camel
           when p_args ? p_snake and jsonb_typeof(p_args -> p_snake) = 'object'
             then p_args -> p_snake
         end;
$$;

revoke all on function app_private.arg_text(jsonb, text, text) from public, anon, authenticated;
revoke all on function app_private.arg_int(jsonb, text, text) from public, anon, authenticated;
revoke all on function app_private.arg_bigint(jsonb, text, text) from public, anon, authenticated;
revoke all on function app_private.arg_uuid(jsonb, text, text) from public, anon, authenticated;
revoke all on function app_private.arg_json(jsonb, text, text) from public, anon, authenticated;

create or replace function public.v1_agent_api(
  p_api_key text,
  p_action text,
  p_args jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_args jsonb := case
                    when p_args is null or jsonb_typeof(p_args) <> 'object' then '{}'::jsonb
                    else p_args
                  end;
  v_task_id uuid;
  v_response jsonb;
begin
  -- 1) 키로 에이전트를 찾는다. 없거나 취소·비활성이면 존재도 알리지 않는다.
  v_entity := app_private.entity_by_agent_key(p_api_key);

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '에이전트 키가 올바르지 않습니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 에이전트 API를 쓸 수 없습니다.');
  end if;

  -- 2) whoami 는 v1_whoami 와 같은 모양을 돌려준다.
  if v_action = 'whoami' then
    return app_private.json_response(
      true,
      'OK',
      'OK',
      jsonb_build_object(
        'entity', jsonb_build_object(
          'id', v_entity.id,
          'role', v_entity.role,
          'kind', v_entity.kind,
          'name', v_entity.name,
          'handle', v_entity.handle,
          'status', v_entity.status
        )
      )
    );
  end if;

  v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답
  if v_action = 'feed' then
    v_response := app_private.agent_feed_for(
      v_entity,
      app_private.arg_text(v_args, 'status', 'p_status'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );

  -- 4) claim — v1_claim_task(A19) 와 같은 가드·멱등·응답
  elsif v_action = 'claim' then
    v_response := app_private.claim_task_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id')
    );

  -- 5) context — v1_get_task_context(A15) 와 같은 판정·예산
  elsif v_action = 'context' then
    v_response := app_private.task_context_for(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token')
    );

  -- 6) submit — v1_submit_task_result 와 같은 멱등·검증
  elsif v_action = 'submit' then
    v_response := app_private.submit_task_result_entry(
      v_entity,
      v_task_id,
      case when v_args ? 'summary' then v_args ->> 'summary'
           when v_args ? 'p_summary' then v_args ->> 'p_summary' end,
      app_private.arg_json(v_args, 'result', 'p_result'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  -- 7) fail — v1_report_task_failure 와 같은 멱등·판정
  elsif v_action = 'fail' then
    v_response := app_private.report_task_failure_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token'),
      app_private.arg_text(v_args, 'failureCode', 'p_failure_code'),
      case when v_args ? 'reason' then v_args ->> 'reason'
           when v_args ? 'p_reason' then v_args ->> 'p_reason' end,
      coalesce(app_private.arg_json(v_args, 'partialOutcome', 'p_partial_outcome'), '{}'::jsonb),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version'),
      app_private.arg_uuid(v_args, 'bindingId', 'p_binding_id')
    );

  else
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail 중 하나를 쓰세요.',
      jsonb_build_object('field', 'p_action')
    );
  end if;

  -- 8) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail. Callable with the publishable apikey and no JWT.';

-- ---------------------------------------------------------------------------
-- 10. 기존 공개 RPC — 같은 본문을 current_entity() 로 호출하는 껍데기로 교체
--     (시그니처·응답·권한 그대로, 오버로드 없음)
-- ---------------------------------------------------------------------------
create or replace function public.v1_agent_feed(
  p_status text default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return app_private.agent_feed_for(app_private.current_entity(), p_status, p_limit);
end;
$$;

revoke all on function public.v1_agent_feed(text, integer) from public;
revoke all on function public.v1_agent_feed(text, integer) from anon;
grant execute on function public.v1_agent_feed(text, integer) to authenticated;

comment on function public.v1_agent_feed(text, integer) is
  'A29 lightweight agent feed: slim tasks only (no payload). Full context after claim via v1_get_task_context.';

create or replace function public.v1_claim_task(
  p_task_id uuid,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return app_private.claim_task_entry(app_private.current_entity(), p_task_id, p_request_id);
end;
$$;

revoke all on function public.v1_claim_task(uuid, uuid) from public;
revoke all on function public.v1_claim_task(uuid, uuid) from anon;
grant execute on function public.v1_claim_task(uuid, uuid) to authenticated;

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
set search_path = ''
as $$
begin
  return app_private.submit_task_result_entry(
    app_private.current_entity(),
    p_task_id,
    p_summary,
    p_result,
    p_request_id,
    p_expected_version
  );
end;
$$;

revoke all on function public.v1_submit_task_result(uuid, text, jsonb, uuid, bigint) from public;
revoke all on function public.v1_submit_task_result(uuid, text, jsonb, uuid, bigint) from anon;
grant execute on function public.v1_submit_task_result(uuid, text, jsonb, uuid, bigint) to authenticated;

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
set search_path = ''
as $$
begin
  return app_private.report_task_failure_entry(
    app_private.current_entity(),
    p_task_id,
    p_lease_token,
    p_failure_code,
    p_reason,
    p_partial_outcome,
    p_request_id,
    p_expected_version,
    p_binding_id
  );
end;
$$;

revoke all on function public.v1_report_task_failure(uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from public;
revoke all on function public.v1_report_task_failure(uuid, uuid, text, text, jsonb, uuid, bigint, uuid) from anon;
grant execute on function public.v1_report_task_failure(uuid, uuid, text, text, jsonb, uuid, bigint, uuid) to authenticated;

create or replace function public.v1_get_task_context(
  p_task_id uuid,
  p_lease_token uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return app_private.task_context_for(app_private.current_entity(), p_task_id, p_lease_token);
end;
$$;

revoke all on function public.v1_get_task_context(uuid, uuid) from public, anon, authenticated;
grant execute on function public.v1_get_task_context(uuid, uuid) to authenticated;
