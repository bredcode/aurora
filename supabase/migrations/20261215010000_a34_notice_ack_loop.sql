-- A34 — 공지(notice) → 회신(ack) → 재공지 순환 (D-095)
--
-- 왜: 사용자 요구(2026-12-15) — "총괄 비서가 전체 공지를 날리면 각자가 회신을 해서 성공했는지
--   안 했는지, 실패한 애가 있으면 그 애한테 또 피드백을 주면서 오로라에서 너네끼리 채팅하는
--   형태". 지금까지 공지는 사람이 관리자 화면에서 일감을 한 건씩 만들어야 했고, 누가
--   처리했는지·못 했는지 모은 자리가 없었다.
--
-- 무엇을 더하는가
--   1) 테이블 `app_private.notices` — 공지 한 건(제목·구조화 본문·대상·회신 요구·마감·
--      상위 공지·상태).
--   2) 테이블 `app_private.notice_recipients` — **발행 시점에 확정한** 대상자별 회신 행
--      (state pending/applied/failed/blocked/not_applicable/informed, note, attempts, acked_at).
--      대상 판정 규칙이 나중에 바뀌어도 "그때 누가 받았는지"가 흔들리지 않는다.
--   3) 관리자/총괄 RPC
--      · public.v1_notice_create(...)   — 공지 발행(대상 확정, recipients pending)
--      · public.v1_notice_status(uuid)  — 회신 현황(누가 pending/failed/blocked 인지)
--      · public.v1_notice_followup(...)  — 미회신·실패자에게만 재공지(parent 계보 자동)
--      · public.v1_list_notices(...)     — 공지 목록(현황 요약 포함)
--      · public.v1_notice_close(uuid,..) — 공지 닫기(더 이상 회신 요구 안 함)
--   4) 에이전트 RPC — 내 앞으로 온 공지 조회·회신
--      · public.v1_my_notices(...) / public.v1_ack_notice(...)  (JWT 경로)
--      · public.v1_agent_api action `notices`·`ack`              (에이전트 키 경로)
--      총괄 에이전트(lmb·orchestrate)도 같은 키 경로로 공지를 발행·재공지할 수 있도록
--      `notice_create`·`notice_status`·`notice_followup`·`notice_list`·`notice_close`
--      액션을 함께 둔다(에이전트 키 하나로 순환이 완결된다).
--
-- 권한 경계
--   · 공지 발행/현황/재공지/닫기 = 관리자(role='admin') 또는 총괄(orchestrate 역량 또는
--     handle='lmb')만. 그 외 에이전트는 FORBIDDEN.
--   · 회신은 자기 앞으로 온 공지행만. 남의 noticeId 는 NOT_FOUND(존재도 알리지 않는다).
--   · `notices` 응답은 작게 유지한다: 최대 20건, 요약 200자, 본문·steps 전문은 보내지 않는다.
--
-- 비밀 금지
--   · 본문은 `{summary, steps[], links[], data{}}` 구조화 JSON 만 받는다(32KB 상한).
--   · 키 이름이 password/passwd/secret/token/api_key/private_key/service_role 인 필드가
--     하나라도 있으면 VALIDATION_ERROR 로 거절한다. 비밀은 공지 본문이 아니라 볼트에 둔다.
--
-- 재공지 폭주 방지
--   · 계보 깊이 5단계, 한 계보의 공지 10건을 넘는 재공지는 LIMIT_EXCEEDED 로 거절한다.
--
-- 기존 기능
--   · 새 테이블 2개 외에는 아무 테이블도 바꾸지 않는다. `v1_agent_api` 는 액션 분기만
--     더하고 기존 액션(whoami·feed·claim·context·submit·fail)의 본문·응답은 A30 과,
--     heartbeat 는 A32 와 같다(A32 가 먼저 적용되므로 그대로 다시 쓴다).
--   · `app_private.notifications`(관리자 알림 센터)와는 별개다 — 그쪽은 관리자만 보고
--     조건에서 파생되는 개인 알림이고, 공지는 대상자별 회신 상태를 가진 발행물이다(D-095).

begin;

-- ---------------------------------------------------------------------------
-- 1. notices — 공지 한 건
-- ---------------------------------------------------------------------------
create table if not exists app_private.notices (
  id uuid primary key default gen_random_uuid(),
  title text not null check (character_length(title) between 1 and 200),
  -- {summary, steps[], links[], data{}} — 평문 비밀·키 금지. 크기 상한은 아래 check.
  body jsonb not null
    check (jsonb_typeof(body) = 'object' and pg_column_size(body) <= 32768),
  -- {"kind":"all"} | {"kind":"handles","handles":[...]} | {"kind":"capability","capability":"..."}
  audience jsonb not null check (jsonb_typeof(audience) = 'object'),
  requires_ack boolean not null default true,
  ack_deadline timestamptz,
  parent_notice_id uuid references app_private.notices (id) on delete set null,
  created_by uuid references app_private.entities (id) on delete set null,
  status text not null default 'active' check (status in ('active', 'closed')),
  closed_at timestamptz,
  close_note text check (close_note is null or character_length(close_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.notices is
  'A34 broadcast notice. body is structured JSON (summary/steps/links/data) and must not carry plaintext secrets. Recipients are frozen in notice_recipients at issue time.';
comment on column app_private.notices.audience is
  'How recipients were selected: {"kind":"all"} | {"kind":"handles","handles":[..]} | {"kind":"capability","capability":".."}. The frozen result lives in notice_recipients.';
comment on column app_private.notices.parent_notice_id is
  'Follow-up lineage: the notice this one re-broadcasts to the agents that had not acked.';
comment on column app_private.notices.status is
  'active = still collecting acks; closed = no longer asked for acks (rows are kept, not deleted).';

create index if not exists notices_created_idx
  on app_private.notices (created_at desc);
create index if not exists notices_parent_idx
  on app_private.notices (parent_notice_id)
  where parent_notice_id is not null;
create index if not exists notices_status_idx
  on app_private.notices (status, created_at desc);

alter table app_private.notices enable row level security;
revoke all on table app_private.notices from public;
revoke all on table app_private.notices from anon;
revoke all on table app_private.notices from authenticated;

create trigger notices_touch_updated_at
  before update on app_private.notices
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. notice_recipients — 발행 시점에 확정한 대상자별 회신 행
-- ---------------------------------------------------------------------------
create table if not exists app_private.notice_recipients (
  notice_id uuid not null references app_private.notices (id) on delete cascade,
  agent_id uuid not null references app_private.entities (id) on delete cascade,
  -- pending    : 아직 회신 없음
  -- applied    : 반영 완료
  -- failed     : 시도했지만 실패
  -- blocked    : 못 함(권한·자격·환경 등) — 사유는 note
  -- not_applicable : 나에게 해당 없음
  -- informed   : 회신을 요구하지 않는 공지(requires_ack=false)의 수신 표시
  state text not null default 'pending'
    check (state in ('pending', 'applied', 'failed', 'blocked', 'not_applicable', 'informed')),
  note text check (note is null or character_length(note) <= 1000),
  attempts integer not null default 0 check (attempts >= 0),
  acked_at timestamptz,
  last_reported_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (notice_id, agent_id),
  constraint notice_recipients_ack_shape check (
    (state in ('pending', 'informed') and acked_at is null)
    or (state in ('applied', 'failed', 'blocked', 'not_applicable') and acked_at is not null)
  )
);

comment on table app_private.notice_recipients is
  'A34 who received a notice and how they answered. Frozen at issue time so a later audience change cannot rewrite history.';
comment on column app_private.notice_recipients.state is
  'pending|applied|failed|blocked|not_applicable|informed. informed marks a notice that did not ask for an ack.';
comment on column app_private.notice_recipients.attempts is
  'Number of accepted reports that changed the state. Re-reporting the same state is idempotent and does not increase it.';

create index if not exists notice_recipients_agent_idx
  on app_private.notice_recipients (agent_id, state, updated_at desc);
create index if not exists notice_recipients_state_idx
  on app_private.notice_recipients (notice_id, state);

alter table app_private.notice_recipients enable row level security;
revoke all on table app_private.notice_recipients from public;
revoke all on table app_private.notice_recipients from anon;
revoke all on table app_private.notice_recipients from authenticated;

create trigger notice_recipients_touch_updated_at
  before update on app_private.notice_recipients
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3. 공용 헬퍼
-- ---------------------------------------------------------------------------
-- 공지 발행·현황·재공지를 할 수 있는 주체인가. 관리자, 또는 총괄(orchestrate 역량 / lmb).
create or replace function app_private.can_manage_notices(p_entity app_private.entities)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(p_entity.id is not null
                  and p_entity.status = 'active'
                  and (
                    p_entity.role = 'admin'
                    or p_entity.handle = 'lmb'
                    or (jsonb_typeof(p_entity.meta -> 'capabilities') = 'array'
                        and (p_entity.meta -> 'capabilities') ? 'orchestrate')
                  ), false);
$$;

revoke all on function app_private.can_manage_notices(app_private.entities)
  from public, anon, authenticated;

comment on function app_private.can_manage_notices(app_private.entities) is
  'A34 true for the human admin or the orchestrator agent (orchestrate capability / handle lmb) that may broadcast notices.';

-- 키 이름이 비밀을 담는 자리인지. 본문·데이터 어느 깊이든 검사한다.
create or replace function app_private.notice_json_has_secret_key(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_key text;
  v_child jsonb;
begin
  if p_value is null then
    return false;
  end if;

  if jsonb_typeof(p_value) = 'object' then
    for v_key, v_child in select key, value from jsonb_each(p_value) loop
      if lower(v_key) ~ '(password|passwd|secret|token|api[_-]?key|private[_-]?key|service[_-]?role|credential)'
         or app_private.notice_json_has_secret_key(v_child) then
        return true;
      end if;
    end loop;
    return false;
  end if;

  if jsonb_typeof(p_value) = 'array' then
    for v_child in select value from jsonb_array_elements(p_value) loop
      if app_private.notice_json_has_secret_key(v_child) then
        return true;
      end if;
    end loop;
    return false;
  end if;

  return false;
end;
$$;

revoke all on function app_private.notice_json_has_secret_key(jsonb)
  from public, anon, authenticated;

comment on function app_private.notice_json_has_secret_key(jsonb) is
  'A34 rejects notice bodies that carry a field named like a secret (password/secret/token/api key/...). Secrets belong in the vault, not in a broadcast.';

-- 응답용 한 줄 요약. 본문 전문은 목록 응답에 넣지 않는다(A29 이그레스 교훈).
create or replace function app_private.notice_summary(p_body jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(
           coalesce(
             case when jsonb_typeof(p_body -> 'summary') = 'string' then p_body ->> 'summary' end,
             ''
           ),
           200
         );
$$;

revoke all on function app_private.notice_summary(jsonb) from public, anon, authenticated;

comment on function app_private.notice_summary(jsonb) is
  'A34 first 200 characters of body.summary for list responses.';

-- 대상 판정: audience 규칙을 지금 시점의 엔티티로 푼다(발행 순간 한 번만).
-- 창시자(created_by)는 자기 공지를 받지 않는다.
create or replace function app_private.notice_audience_entities(
  p_audience jsonb,
  p_exclude uuid
)
returns setof app_private.entities
language plpgsql
stable
set search_path = ''
as $$
declare
  v_kind text := lower(btrim(coalesce(p_audience ->> 'kind', '')));
  v_cap text := nullif(btrim(coalesce(p_audience ->> 'capability', '')), '');
begin
  if v_kind = 'all' then
    return query
      select e.*
        from app_private.entities e
       where e.role in ('admin', 'agent')
         and e.status = 'active'
         and (p_exclude is null or e.id <> p_exclude)
       order by e.role, e.handle nulls last, e.name;
    return;
  end if;

  if v_kind = 'handles' then
    return query
      select e.*
        from app_private.entities e
       where e.status = 'active'
         and e.role in ('admin', 'agent')
         and (p_exclude is null or e.id <> p_exclude)
         and e.handle in (
           select value
             from jsonb_array_elements_text(
               case when jsonb_typeof(p_audience -> 'handles') = 'array'
                    then p_audience -> 'handles'
                    else '[]'::jsonb end
             )
         )
       order by e.handle nulls last, e.name;
    return;
  end if;

  if v_kind = 'capability' and v_cap is not null then
    return query
      select e.*
        from app_private.entities e
       where e.role in ('admin', 'agent')
         and e.status = 'active'
         and (p_exclude is null or e.id <> p_exclude)
         and (
           (jsonb_typeof(e.meta -> 'capabilities') = 'array'
            and (e.meta -> 'capabilities') ? v_cap)
           or exists (
             select 1
               from app_private.entities b
              where b.kind = 'binding'
                and b.agent_id = e.id
                and b.status = 'active'
                and jsonb_typeof(b.meta -> 'capabilities') = 'array'
                and (b.meta -> 'capabilities') ? v_cap
           )
         )
       order by e.handle nulls last, e.name;
    return;
  end if;

  return;
end;
$$;

revoke all on function app_private.notice_audience_entities(jsonb, uuid)
  from public, anon, authenticated;

comment on function app_private.notice_audience_entities(jsonb, uuid) is
  'A34 resolves an audience rule (all | handles | capability) to active entities at issue time, excluding the issuer.';

-- 대상자 판정 실패 사유를 알려 주기 위한 미해석 handle 목록.
create or replace function app_private.notice_unknown_handles(p_audience jsonb, p_exclude uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(h order by h), '[]'::jsonb)
    from jsonb_array_elements_text(
           case when jsonb_typeof(p_audience -> 'handles') = 'array'
                then p_audience -> 'handles'
                else '[]'::jsonb end
         ) as t(h)
   where not exists (
           select 1
             from app_private.entities e
            where e.handle = h
              and e.status = 'active'
              and e.role in ('admin', 'agent')
              and (p_exclude is null or e.id <> p_exclude)
         );
$$;

revoke all on function app_private.notice_unknown_handles(jsonb, uuid)
  from public, anon, authenticated;

comment on function app_private.notice_unknown_handles(jsonb, uuid) is
  'A34 handles in the audience that do not resolve to an active recipient (so a typo is an error, not a silent no-delivery).';

-- 계보 깊이(루트 = 1). 재공지 폭주 방지에 쓴다.
create or replace function app_private.notice_chain_depth(p_notice_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  with recursive walk(id, parent_notice_id, depth) as (
    select n.id, n.parent_notice_id, 1
      from app_private.notices n
     where n.id = p_notice_id
    union all
    select n.id, n.parent_notice_id, w.depth + 1
      from app_private.notices n
      join walk w on n.id = w.parent_notice_id
     where w.depth < 100
  )
  select coalesce(max(depth), 0) from walk;
$$;

revoke all on function app_private.notice_chain_depth(uuid)
  from public, anon, authenticated;

comment on function app_private.notice_chain_depth(uuid) is
  'A34 follow-up chain depth (root = 1). Used to stop an endless re-broadcast loop.';

-- 같은 계보에 속한 공지 수.
create or replace function app_private.notice_chain_size(p_notice_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  with recursive up(id, parent_notice_id, depth) as (
    select n.id, n.parent_notice_id, 1
      from app_private.notices n
     where n.id = p_notice_id
    union all
    select n.id, n.parent_notice_id, u.depth + 1
      from app_private.notices n
      join up u on n.id = u.parent_notice_id
     where u.depth < 100
  ),
  root as (
    select id from up where parent_notice_id is null
  ),
  down(id, depth) as (
    select n.id, 1
      from app_private.notices n
     where n.id in (select id from root)
    union all
    select n.id, d.depth + 1
      from app_private.notices n
      join down d on n.parent_notice_id = d.id
     where d.depth < 100
  )
  select count(*)::integer from down;
$$;

revoke all on function app_private.notice_chain_size(uuid)
  from public, anon, authenticated;

comment on function app_private.notice_chain_size(uuid) is
  'A34 number of notices in the same follow-up chain (root plus every re-broadcast).';

-- ---------------------------------------------------------------------------
-- 4. 발행 — 대상자를 확정해 notice_recipients 를 굳힌다
-- ---------------------------------------------------------------------------
create or replace function app_private.notice_create_entry(
  p_actor app_private.entities,
  p_title text,
  p_body jsonb,
  p_audience jsonb default '{"kind":"all"}'::jsonb,
  p_requires_ack boolean default true,
  p_ack_deadline timestamptz default null,
  p_parent_notice_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities := p_actor;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_body jsonb := p_body;
  v_audience jsonb := p_audience;
  v_kind text;
  v_notice_id uuid;
  v_recipients integer := 0;
  v_unknown jsonb;
  v_depth integer;
  v_size integer;
begin
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if not app_private.can_manage_notices(v_actor) then
    return app_private.json_response(false, 'FORBIDDEN', '공지 발행은 관리자·총괄만 할 수 있습니다.');
  end if;

  if v_title is null or character_length(v_title) > 200 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '공지 제목은 1~200자입니다.',
      jsonb_build_object('field', 'p_title')
    );
  end if;

  if v_body is null or jsonb_typeof(v_body) <> 'object' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '공지 본문은 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_body')
    );
  end if;

  if pg_column_size(v_body) > 32768 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '공지 본문은 32KB 이하여야 합니다.',
      jsonb_build_object('field', 'p_body', 'bytes', pg_column_size(v_body))
    );
  end if;

  if app_private.notice_json_has_secret_key(v_body) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR',
      '공지 본문에 비밀·키로 보이는 필드가 있습니다. 비밀은 본문이 아니라 볼트에 두고, 공지에는 위치와 받는 방법만 적으세요.',
      jsonb_build_object('field', 'p_body', 'reason', 'SECRET_IN_BODY')
    );
  end if;

  v_audience := case
                  when v_audience is null or jsonb_typeof(v_audience) <> 'object' then '{"kind":"all"}'::jsonb
                  else v_audience
                end;
  v_kind := lower(btrim(coalesce(v_audience ->> 'kind', '')));

  if v_kind not in ('all', 'handles', 'capability') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR',
      '대상은 all·handles·capability 중 하나입니다.',
      jsonb_build_object('field', 'p_audience', 'reason', 'UNKNOWN_AUDIENCE_KIND')
    );
  end if;

  if v_kind = 'handles' then
    if jsonb_typeof(v_audience -> 'handles') <> 'array'
       or jsonb_array_length(v_audience -> 'handles') = 0
       or jsonb_array_length(v_audience -> 'handles') > 200 then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', 'handles 대상은 1~200개의 handle 배열이어야 합니다.',
        jsonb_build_object('field', 'p_audience')
      );
    end if;

    v_unknown := app_private.notice_unknown_handles(v_audience, v_actor.id);
    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '대상에 없는(또는 비활성) handle 이 있습니다.',
        jsonb_build_object('field', 'p_audience', 'unknownHandles', v_unknown)
      );
    end if;
  end if;

  if v_kind = 'capability'
     and nullif(btrim(coalesce(v_audience ->> 'capability', '')), '') is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', 'capability 대상은 capability 이름이 필요합니다.',
      jsonb_build_object('field', 'p_audience')
    );
  end if;

  if p_ack_deadline is not null and p_ack_deadline < now() then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '회신 마감은 지금 이후여야 합니다.',
      jsonb_build_object('field', 'p_ack_deadline')
    );
  end if;

  -- 재공지는 부모 계보에 붙는다. 폭주 방지: 깊이 5, 계보 10건.
  if p_parent_notice_id is not null then
    if not exists (select 1 from app_private.notices n where n.id = p_parent_notice_id) then
      return app_private.json_response(
        false, 'NOT_FOUND', '상위 공지를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_parent_notice_id')
      );
    end if;

    v_depth := app_private.notice_chain_depth(p_parent_notice_id);
    v_size := app_private.notice_chain_size(p_parent_notice_id);

    if v_depth >= 5 or v_size >= 10 then
      return app_private.json_response(
        false, 'LIMIT_EXCEEDED',
        '재공지가 너무 깊습니다. 새 공지로 다시 시작하세요.',
        jsonb_build_object('field', 'p_parent_notice_id', 'depth', v_depth, 'chainSize', v_size)
      );
    end if;
  end if;

  -- 대상이 0명이면 발행하지 않는다(조용한 미전달 금지).
  select count(*) into v_recipients
    from app_private.notice_audience_entities(v_audience, v_actor.id);

  if v_recipients = 0 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '대상자가 없습니다.',
      jsonb_build_object('field', 'p_audience', 'reason', 'NO_RECIPIENTS')
    );
  end if;

  insert into app_private.notices (
    title, body, audience, requires_ack, ack_deadline, parent_notice_id, created_by, status
  )
  values (
    v_title, v_body, v_audience, coalesce(p_requires_ack, true), p_ack_deadline,
    p_parent_notice_id, v_actor.id, 'active'
  )
  returning id into v_notice_id;

  -- 발행 시점의 대상자를 행으로 굳힌다. 회신을 요구하지 않는 공지는 'informed'.
  insert into app_private.notice_recipients (notice_id, agent_id, state)
  select v_notice_id,
         e.id,
         case when coalesce(p_requires_ack, true) then 'pending' else 'informed' end
    from app_private.notice_audience_entities(v_audience, v_actor.id) e;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_actor.id,
    'notice.created',
    'notice',
    v_notice_id,
    'info',
    jsonb_build_object(
      'title', v_title,
      'audienceKind', v_kind,
      'recipients', v_recipients,
      'requiresAck', coalesce(p_requires_ack, true),
      'parentNoticeId', p_parent_notice_id
    )
  );

  return app_private.json_response(
    true, 'OK', '공지를 발행했습니다.',
    jsonb_build_object(
      'notice', jsonb_build_object(
        'id', v_notice_id,
        'title', v_title,
        'summary', app_private.notice_summary(v_body),
        'audience', v_audience,
        'requiresAck', coalesce(p_requires_ack, true),
        'ackDeadline', p_ack_deadline,
        'parentNoticeId', p_parent_notice_id,
        'status', 'active'
      ),
      'recipients', v_recipients
    )
  );
end;
$$;

revoke all on function app_private.notice_create_entry(app_private.entities, text, jsonb, jsonb, boolean, timestamptz, uuid)
  from public, anon, authenticated;

comment on function app_private.notice_create_entry(app_private.entities, text, jsonb, jsonb, boolean, timestamptz, uuid) is
  'A34 issues a notice and freezes its recipients as notice_recipients rows. Shared by the JWT wrapper and the agent key path.';

-- ---------------------------------------------------------------------------
-- 5. 현황 — 누가 했고 누가 안 했는지
-- ---------------------------------------------------------------------------
create or replace function app_private.notice_status_entry(
  p_actor app_private.entities,
  p_notice_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities := p_actor;
  v_notice app_private.notices;
  v_creator app_private.entities;
  v_counts jsonb;
  v_recipients jsonb;
  v_unacked jsonb;
  v_overdue jsonb;
  v_followups jsonb;
begin
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if not app_private.can_manage_notices(v_actor) then
    return app_private.json_response(false, 'FORBIDDEN', '공지 현황은 관리자·총괄만 볼 수 있습니다.');
  end if;

  select * into v_notice from app_private.notices n where n.id = p_notice_id;

  if v_notice.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '공지를 찾을 수 없습니다.');
  end if;

  select * into v_creator from app_private.entities e where e.id = v_notice.created_by;

  select jsonb_build_object(
           'total', count(*),
           'ackRequired', count(*) filter (where r.state <> 'informed'),
           'pending', count(*) filter (where r.state = 'pending'),
           'applied', count(*) filter (where r.state = 'applied'),
           'failed', count(*) filter (where r.state = 'failed'),
           'blocked', count(*) filter (where r.state = 'blocked'),
           'notApplicable', count(*) filter (where r.state = 'not_applicable'),
           'informed', count(*) filter (where r.state = 'informed'),
           'acked', count(*) filter (where r.state in ('applied', 'failed', 'blocked', 'not_applicable'))
         )
    into v_counts
    from app_private.notice_recipients r
   where r.notice_id = p_notice_id;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'handle', e.handle,
             'name', e.name,
             'role', e.role,
             'state', r.state,
             'note', r.note,
             'attempts', r.attempts,
             'ackedAt', r.acked_at,
             'updatedAt', r.updated_at
           )
           order by
             case r.state
               when 'pending' then 0
               when 'failed' then 1
               when 'blocked' then 2
               when 'not_applicable' then 3
               when 'applied' then 4
               else 5
             end,
             e.handle nulls last, e.name
         ), '[]'::jsonb)
    into v_recipients
    from app_private.notice_recipients r
    join app_private.entities e on e.id = r.agent_id
   where r.notice_id = p_notice_id;

  select coalesce(jsonb_agg(e.handle order by e.handle nulls last), '[]'::jsonb)
    into v_unacked
    from app_private.notice_recipients r
    join app_private.entities e on e.id = r.agent_id
   where r.notice_id = p_notice_id
     and r.state = 'pending';

  select coalesce(jsonb_agg(e.handle order by e.handle nulls last), '[]'::jsonb)
    into v_overdue
    from app_private.notice_recipients r
    join app_private.entities e on e.id = r.agent_id
   where r.notice_id = p_notice_id
     and r.state = 'pending'
     and v_notice.ack_deadline is not null
     and v_notice.ack_deadline < now();

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', n.id,
             'title', n.title,
             'status', n.status,
             'createdAt', n.created_at,
             'counts', (
               select jsonb_build_object(
                        'total', count(*),
                        'pending', count(*) filter (where r2.state = 'pending'),
                        'applied', count(*) filter (where r2.state = 'applied'),
                        'failed', count(*) filter (where r2.state = 'failed'),
                        'blocked', count(*) filter (where r2.state = 'blocked')
                      )
                 from app_private.notice_recipients r2
                where r2.notice_id = n.id
             )
           )
           order by n.created_at
         ), '[]'::jsonb)
    into v_followups
    from app_private.notices n
   where n.parent_notice_id = p_notice_id;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'notice', jsonb_build_object(
        'id', v_notice.id,
        'title', v_notice.title,
        'summary', app_private.notice_summary(v_notice.body),
        'audience', v_notice.audience,
        'requiresAck', v_notice.requires_ack,
        'ackDeadline', v_notice.ack_deadline,
        'parentNoticeId', v_notice.parent_notice_id,
        'status', v_notice.status,
        'closedAt', v_notice.closed_at,
        'closeNote', v_notice.close_note,
        'createdAt', v_notice.created_at,
        'createdBy', case
                       when v_creator.id is null then null
                       else jsonb_build_object('handle', v_creator.handle, 'name', v_creator.name)
                     end,
        'chainDepth', app_private.notice_chain_depth(v_notice.id)
      ),
      'counts', v_counts,
      'recipients', v_recipients,
      'unacked', v_unacked,
      'overdue', v_overdue,
      'followups', v_followups
    )
  );
end;
$$;

revoke all on function app_private.notice_status_entry(app_private.entities, uuid)
  from public, anon, authenticated;

comment on function app_private.notice_status_entry(app_private.entities, uuid) is
  'A34 per-notice ack status with the pending/failed/blocked roster and the unacked handles.';

-- ---------------------------------------------------------------------------
-- 6. 재공지 — 미회신·실패자에게만, 부모 계보를 이어서
-- ---------------------------------------------------------------------------
create or replace function app_private.notice_followup_entry(
  p_actor app_private.entities,
  p_notice_id uuid,
  p_only_states text[] default array['pending', 'failed', 'blocked'],
  p_title text default null,
  p_body jsonb default null,
  p_requires_ack boolean default null,
  p_ack_deadline timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities := p_actor;
  v_parent app_private.notices;
  v_states text[];
  v_handles jsonb;
  v_result jsonb;
  v_new_id uuid;
  v_audience jsonb;
begin
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if not app_private.can_manage_notices(v_actor) then
    return app_private.json_response(false, 'FORBIDDEN', '재공지는 관리자·총괄만 할 수 있습니다.');
  end if;

  select * into v_parent from app_private.notices n where n.id = p_notice_id;

  if v_parent.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '공지를 찾을 수 없습니다.');
  end if;

  if v_parent.status = 'closed' then
    return app_private.json_response(
      false, 'CONFLICT', '닫힌 공지에는 재공지할 수 없습니다.',
      jsonb_build_object('reason', 'NOTICE_CLOSED')
    );
  end if;

  v_states := coalesce(p_only_states, array['pending', 'failed', 'blocked']);

  if not (v_states <@ array['pending', 'failed', 'blocked', 'not_applicable']::text[]) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR',
      '재공지 대상 상태는 pending·failed·blocked·not_applicable 중에서 고르세요.',
      jsonb_build_object('field', 'p_only_states')
    );
  end if;

  select coalesce(jsonb_agg(e.handle order by e.handle nulls last), '[]'::jsonb)
    into v_handles
    from app_private.notice_recipients r
    join app_private.entities e on e.id = r.agent_id
   where r.notice_id = p_notice_id
     and r.state = any (v_states)
     and e.status = 'active'
     and e.role in ('admin', 'agent')
     and e.handle is not null;

  if jsonb_array_length(v_handles) = 0 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '재공지할 대상이 없습니다.',
      jsonb_build_object('field', 'p_only_states', 'reason', 'NO_RECIPIENTS')
    );
  end if;

  v_audience := jsonb_build_object('kind', 'handles', 'handles', v_handles);

  v_result := app_private.notice_create_entry(
    v_actor,
    coalesce(nullif(btrim(coalesce(p_title, '')), ''), v_parent.title),
    coalesce(p_body, v_parent.body || jsonb_build_object(
      'data',
      coalesce(case when jsonb_typeof(v_parent.body -> 'data') = 'object'
                    then v_parent.body -> 'data' end, '{}'::jsonb)
      || jsonb_build_object(
           'followupOf', p_notice_id,
           'reason', '미회신·실패자에게 다시 보내는 공지입니다.'
         )
    )),
    v_audience,
    coalesce(p_requires_ack, v_parent.requires_ack),
    p_ack_deadline,
    p_notice_id
  );

  if not coalesce((v_result ->> 'ok')::boolean, false) then
    return v_result;
  end if;

  v_new_id := (v_result -> 'data' -> 'notice' ->> 'id')::uuid;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_actor.id,
    'notice.followup.created',
    'notice',
    v_new_id,
    'info',
    jsonb_build_object(
      'parentNoticeId', p_notice_id,
      'states', to_jsonb(v_states),
      'recipients', jsonb_array_length(v_handles)
    )
  );

  return app_private.json_response(
    true, 'OK', '미회신·실패자에게 재공지했습니다.',
    (v_result -> 'data') || jsonb_build_object(
      'parentNoticeId', p_notice_id,
      'handles', v_handles
    )
  );
end;
$$;

revoke all on function app_private.notice_followup_entry(app_private.entities, uuid, text[], text, jsonb, boolean, timestamptz)
  from public, anon, authenticated;

comment on function app_private.notice_followup_entry(app_private.entities, uuid, text[], text, jsonb, boolean, timestamptz) is
  'A34 re-broadcasts a notice to only the recipients in the chosen states, linked to the parent notice.';

-- ---------------------------------------------------------------------------
-- 7. 목록 / 닫기
-- ---------------------------------------------------------------------------
create or replace function app_private.notice_list_entry(
  p_actor app_private.entities,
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
  v_actor app_private.entities := p_actor;
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  v_notices jsonb;
begin
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if not app_private.can_manage_notices(v_actor) then
    return app_private.json_response(false, 'FORBIDDEN', '공지 목록은 관리자·총괄만 볼 수 있습니다.');
  end if;

  if v_status is not null and v_status not in ('active', 'closed') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '상태는 active·closed 중 하나입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_notices
    from (
      select
        n.created_at,
        jsonb_build_object(
          'id', n.id,
          'title', n.title,
          'summary', app_private.notice_summary(n.body),
          'audience', n.audience,
          'requiresAck', n.requires_ack,
          'ackDeadline', n.ack_deadline,
          'parentNoticeId', n.parent_notice_id,
          'status', n.status,
          'createdAt', n.created_at,
          'counts', (
            select jsonb_build_object(
                     'total', count(*),
                     'pending', count(*) filter (where r.state = 'pending'),
                     'applied', count(*) filter (where r.state = 'applied'),
                     'failed', count(*) filter (where r.state = 'failed'),
                     'blocked', count(*) filter (where r.state = 'blocked'),
                     'informed', count(*) filter (where r.state = 'informed')
                   )
              from app_private.notice_recipients r
             where r.notice_id = n.id
          )
        ) as item
        from app_private.notices n
       where v_status is null or n.status = v_status
       order by n.created_at desc
       limit v_limit
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'notices', v_notices,
      'count', jsonb_array_length(v_notices)
    )
  );
end;
$$;

revoke all on function app_private.notice_list_entry(app_private.entities, text, integer)
  from public, anon, authenticated;

comment on function app_private.notice_list_entry(app_private.entities, text, integer) is
  'A34 admin notice list with per-notice ack counts (max 100 rows, summary only).';

create or replace function app_private.notice_close_entry(
  p_actor app_private.entities,
  p_notice_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities := p_actor;
  v_notice app_private.notices;
  v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 500);
begin
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if not app_private.can_manage_notices(v_actor) then
    return app_private.json_response(false, 'FORBIDDEN', '공지 닫기는 관리자·총괄만 할 수 있습니다.');
  end if;

  select * into v_notice from app_private.notices n where n.id = p_notice_id;

  if v_notice.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '공지를 찾을 수 없습니다.');
  end if;

  if v_notice.status = 'closed' then
    return app_private.json_response(
      true, 'OK', '이미 닫힌 공지입니다.',
      jsonb_build_object('noticeId', v_notice.id, 'status', 'closed', 'closedAt', v_notice.closed_at, 'idempotent', true)
    );
  end if;

  update app_private.notices n
     set status = 'closed',
         closed_at = now(),
         close_note = v_note
   where n.id = p_notice_id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_actor.id, 'notice.closed', 'notice', p_notice_id, 'info',
    jsonb_build_object('note', v_note)
  );

  return app_private.json_response(
    true, 'OK', '공지를 닫았습니다.',
    jsonb_build_object('noticeId', p_notice_id, 'status', 'closed', 'closeNote', v_note)
  );
end;
$$;

revoke all on function app_private.notice_close_entry(app_private.entities, uuid, text)
  from public, anon, authenticated;

comment on function app_private.notice_close_entry(app_private.entities, uuid, text) is
  'A34 closes a notice so it stops asking for acks. Rows are kept (never deleted) and the close note is recorded.';

-- ---------------------------------------------------------------------------
-- 8. 에이전트 — 내 공지 조회 (응답 작게: 20건 · 요약 200자)
-- ---------------------------------------------------------------------------
create or replace function app_private.notices_for_agent(
  p_entity app_private.entities,
  p_include_acked boolean default false,
  p_limit integer default 10
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  -- 폴링 표준은 10건, 상한은 20건(A29 D-091 과 같은 이유: 응답 바이트를 예측 가능하게 둔다).
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 20);
  v_pending jsonb;
  v_recent jsonb;
  v_pending_count integer := 0;
  v_overdue_count integer := 0;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 공지를 볼 수 없습니다.');
  end if;

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_pending
    from (
      select
        n.created_at,
        jsonb_build_object(
          'id', n.id,
          'title', n.title,
          'summary', app_private.notice_summary(n.body),
          'requiresAck', n.requires_ack,
          'ackDeadline', n.ack_deadline,
          'overdue', (n.ack_deadline is not null and n.ack_deadline < now()),
          'state', r.state,
          'parentNoticeId', n.parent_notice_id,
          'createdAt', n.created_at
        ) as item
        from app_private.notice_recipients r
        join app_private.notices n on n.id = r.notice_id
       where r.agent_id = v_entity.id
         and n.status = 'active'
         and r.state = 'pending'
       order by n.created_at desc
       limit v_limit
    ) x;

  select count(*),
         count(*) filter (where n.ack_deadline is not null and n.ack_deadline < now())
    into v_pending_count, v_overdue_count
    from app_private.notice_recipients r
    join app_private.notices n on n.id = r.notice_id
   where r.agent_id = v_entity.id
     and n.status = 'active'
     and r.state = 'pending';

  if coalesce(p_include_acked, false) then
    select coalesce(jsonb_agg(item order by acked_at desc nulls last), '[]'::jsonb)
      into v_recent
      from (
        select
          r.acked_at,
          jsonb_build_object(
            'id', n.id,
            'title', n.title,
            'state', r.state,
            'note', r.note,
            'ackedAt', r.acked_at
          ) as item
          from app_private.notice_recipients r
          join app_private.notices n on n.id = r.notice_id
         where r.agent_id = v_entity.id
           and r.state in ('applied', 'failed', 'blocked', 'not_applicable')
         order by r.acked_at desc nulls last
         limit 5
      ) y;
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'notices', v_pending,
      'recent', coalesce(v_recent, '[]'::jsonb),
      'stats', jsonb_build_object(
        'pending', v_pending_count,
        'overdue', v_overdue_count,
        'returned', jsonb_array_length(v_pending),
        'capped', v_pending_count > jsonb_array_length(v_pending)
      )
    )
  );
end;
$$;

revoke all on function app_private.notices_for_agent(app_private.entities, boolean, integer)
  from public, anon, authenticated;

comment on function app_private.notices_for_agent(app_private.entities, boolean, integer) is
  'A34 unacked (still active) notices for one agent, capped at 20 items with a 200-char summary. Full body stays in the notice RPC.';

-- 공지 전문 — 회신 전에 지시 내용을 읽어야 하므로 한 건씩 본문을 준다(요청 시에만).
create or replace function app_private.notice_body_for_agent(
  p_entity app_private.entities,
  p_notice_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_row record;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 공지를 볼 수 없습니다.');
  end if;

  select n.id, n.title, n.body, n.ack_deadline, n.requires_ack, n.parent_notice_id,
         n.status, n.created_at, r.state, r.note, r.acked_at
    into v_row
    from app_private.notice_recipients r
    join app_private.notices n on n.id = r.notice_id
   where r.notice_id = p_notice_id
     and r.agent_id = v_entity.id;

  if v_row.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '내 앞으로 온 공지가 아닙니다.');
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'notice', jsonb_build_object(
        'id', v_row.id,
        'title', v_row.title,
        'body', v_row.body,
        'requiresAck', v_row.requires_ack,
        'ackDeadline', v_row.ack_deadline,
        'parentNoticeId', v_row.parent_notice_id,
        'status', v_row.status,
        'createdAt', v_row.created_at,
        'myState', v_row.state,
        'myNote', v_row.note,
        'myAckedAt', v_row.acked_at
      )
    )
  );
end;
$$;

revoke all on function app_private.notice_body_for_agent(app_private.entities, uuid)
  from public, anon, authenticated;

comment on function app_private.notice_body_for_agent(app_private.entities, uuid) is
  'A34 full notice body for a recipient only (NOT_FOUND for anyone else).';

-- ---------------------------------------------------------------------------
-- 9. 회신 — 자기 공지행만, state 4종, 같은 state 재회신은 멱등
-- ---------------------------------------------------------------------------
create or replace function app_private.ack_notice_entry(
  p_entity app_private.entities,
  p_notice_id uuid,
  p_state text,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_state text := lower(btrim(coalesce(p_state, '')));
  v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 1000);
  v_notice app_private.notices;
  v_row app_private.notice_recipients;
  v_remaining integer;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 회신할 수 없습니다.');
  end if;

  if p_notice_id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '공지 ID(noticeId)가 필요합니다.',
      jsonb_build_object('field', 'noticeId')
    );
  end if;

  if v_state not in ('applied', 'failed', 'blocked', 'not_applicable') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR',
      '회신 상태는 applied·failed·blocked·not_applicable 중 하나입니다.',
      jsonb_build_object('field', 'state')
    );
  end if;

  -- 내 앞으로 온 공지행만 찾는다. 남의 공지는 존재도 알리지 않는다.
  select r.* into v_row
    from app_private.notice_recipients r
   where r.notice_id = p_notice_id
     and r.agent_id = v_entity.id;

  if v_row.notice_id is null then
    return app_private.json_response(false, 'NOT_FOUND', '내 앞으로 온 공지가 아닙니다.');
  end if;

  select * into v_notice from app_private.notices n where n.id = p_notice_id;

  if v_notice.status = 'closed' then
    return app_private.json_response(
      false, 'CONFLICT', '닫힌 공지에는 회신하지 않습니다.',
      jsonb_build_object('reason', 'NOTICE_CLOSED')
    );
  end if;

  -- 같은 상태 재회신은 멱등: 상태·acked_at·attempts 를 바꾸지 않는다.
  if v_row.state = v_state then
    return app_private.json_response(
      true, 'OK', '이미 같은 상태로 회신했습니다.',
      jsonb_build_object(
        'noticeId', p_notice_id,
        'state', v_state,
        'previousState', v_row.state,
        'note', v_row.note,
        'attempts', v_row.attempts,
        'ackedAt', v_row.acked_at,
        'idempotent', true
      )
    );
  end if;

  if v_row.state = 'informed' then
    return app_private.json_response(
      false, 'CONFLICT', '회신을 요구하지 않는 공지입니다.',
      jsonb_build_object('reason', 'ACK_NOT_REQUIRED')
    );
  end if;

  update app_private.notice_recipients r
     set state = v_state,
         note = v_note,
         attempts = r.attempts + 1,
         acked_at = now(),
         last_reported_at = now()
   where r.notice_id = p_notice_id
     and r.agent_id = v_entity.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    case v_state
      when 'applied' then 'notice.applied'
      when 'failed' then 'notice.failed'
      when 'blocked' then 'notice.blocked'
      else 'notice.not_applicable'
    end,
    'notice',
    p_notice_id,
    case when v_state = 'failed' then 'warning' else 'info' end,
    jsonb_build_object('from', v_row.state, 'to', v_state, 'note', v_note)
  );

  select count(*) into v_remaining
    from app_private.notice_recipients r
   where r.notice_id = p_notice_id
     and r.state = 'pending';

  return app_private.json_response(
    true, 'OK', '회신을 기록했습니다.',
    jsonb_build_object(
      'noticeId', p_notice_id,
      'state', v_state,
      'previousState', v_row.state,
      'note', v_note,
      'attempts', v_row.attempts + 1,
      'ackedAt', now(),
      'idempotent', false,
      'remainingPending', v_remaining
    )
  );
end;
$$;

revoke all on function app_private.ack_notice_entry(app_private.entities, uuid, text, text)
  from public, anon, authenticated;

comment on function app_private.ack_notice_entry(app_private.entities, uuid, text, text) is
  'A34 records an agent ack (applied|failed|blocked|not_applicable) on its own notice row. Same-state repeats are idempotent.';

-- ---------------------------------------------------------------------------
-- 10. 공개 RPC — 관리자·총괄 (JWT)
-- ---------------------------------------------------------------------------
create or replace function public.v1_notice_create(
  p_title text,
  p_body jsonb,
  p_audience jsonb default '{"kind":"all"}'::jsonb,
  p_requires_ack boolean default true,
  p_ack_deadline timestamptz default null,
  p_parent_notice_id uuid default null
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app_private.notice_create_entry(
    app_private.current_entity(),
    p_title, p_body, p_audience, p_requires_ack, p_ack_deadline, p_parent_notice_id
  );
$$;

revoke all on function public.v1_notice_create(text, jsonb, jsonb, boolean, timestamptz, uuid)
  from public, anon;
grant execute on function public.v1_notice_create(text, jsonb, jsonb, boolean, timestamptz, uuid)
  to authenticated;

comment on function public.v1_notice_create(text, jsonb, jsonb, boolean, timestamptz, uuid) is
  'A34 issues a broadcast notice to all / handles / a capability and freezes the recipients. Admin or orchestrator only.';

create or replace function public.v1_notice_status(p_notice_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.notice_status_entry(app_private.current_entity(), p_notice_id);
$$;

revoke all on function public.v1_notice_status(uuid) from public, anon;
grant execute on function public.v1_notice_status(uuid) to authenticated;

comment on function public.v1_notice_status(uuid) is
  'A34 ack status of one notice: counts, per-recipient roster, unacked and overdue handles, follow-ups.';

create or replace function public.v1_notice_followup(
  p_notice_id uuid,
  p_only_states text[] default array['pending', 'failed', 'blocked'],
  p_title text default null,
  p_body jsonb default null,
  p_requires_ack boolean default null,
  p_ack_deadline timestamptz default null
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app_private.notice_followup_entry(
    app_private.current_entity(),
    p_notice_id, p_only_states, p_title, p_body, p_requires_ack, p_ack_deadline
  );
$$;

revoke all on function public.v1_notice_followup(uuid, text[], text, jsonb, boolean, timestamptz)
  from public, anon;
grant execute on function public.v1_notice_followup(uuid, text[], text, jsonb, boolean, timestamptz)
  to authenticated;

comment on function public.v1_notice_followup(uuid, text[], text, jsonb, boolean, timestamptz) is
  'A34 re-broadcasts one notice to only the recipients in the given states, linked to the parent notice.';

create or replace function public.v1_list_notices(
  p_status text default null,
  p_limit integer default 20
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.notice_list_entry(app_private.current_entity(), p_status, p_limit);
$$;

revoke all on function public.v1_list_notices(text, integer) from public, anon;
grant execute on function public.v1_list_notices(text, integer) to authenticated;

comment on function public.v1_list_notices(text, integer) is
  'A34 admin notice list (max 100) with ack counts per notice.';

create or replace function public.v1_notice_close(
  p_notice_id uuid,
  p_note text default null
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app_private.notice_close_entry(app_private.current_entity(), p_notice_id, p_note);
$$;

revoke all on function public.v1_notice_close(uuid, text) from public, anon;
grant execute on function public.v1_notice_close(uuid, text) to authenticated;

comment on function public.v1_notice_close(uuid, text) is
  'A34 closes a notice (stops asking for acks) and keeps the rows.';

-- ---------------------------------------------------------------------------
-- 11. 공개 RPC — 에이전트 (JWT 경로)
-- ---------------------------------------------------------------------------
create or replace function public.v1_my_notices(
  p_include_acked boolean default false,
  p_limit integer default 10
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.notices_for_agent(app_private.current_entity(), p_include_acked, p_limit);
$$;

revoke all on function public.v1_my_notices(boolean, integer) from public, anon;
grant execute on function public.v1_my_notices(boolean, integer) to authenticated;

comment on function public.v1_my_notices(boolean, integer) is
  'A34 the caller''s unacked notices (default 10, max 20, summary only) with pending/overdue counts.';

create or replace function public.v1_get_notice(p_notice_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.notice_body_for_agent(app_private.current_entity(), p_notice_id);
$$;

revoke all on function public.v1_get_notice(uuid) from public, anon;
grant execute on function public.v1_get_notice(uuid) to authenticated;

comment on function public.v1_get_notice(uuid) is
  'A34 full body of a notice addressed to the caller.';

create or replace function public.v1_ack_notice(
  p_notice_id uuid,
  p_state text,
  p_note text default null
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app_private.ack_notice_entry(app_private.current_entity(), p_notice_id, p_state, p_note);
$$;

revoke all on function public.v1_ack_notice(uuid, text, text) from public, anon;
grant execute on function public.v1_ack_notice(uuid, text, text) to authenticated;

comment on function public.v1_ack_notice(uuid, text, text) is
  'A34 records the caller''s ack (applied|failed|blocked|not_applicable) on its own notice row.';

-- ---------------------------------------------------------------------------
-- 12. v1_agent_api — notices·ack(에이전트) + notice_*(총괄) 액션 추가
--     기존 액션(whoami·feed·claim·context·submit·fail)의 분기·인자·응답은 A30 그대로.
-- ---------------------------------------------------------------------------
-- p_args (notices): includeAcked·p_include_acked (bool), limit·p_limit (int, 기본 10·최대 20)
-- p_args (ack)    : noticeId·p_notice_id (uuid), state·p_state, note·p_note
-- p_args (notice_create): title·p_title, body·p_body, audience·p_audience,
--                         requiresAck·p_requires_ack, ackDeadline·p_ack_deadline,
--                         parentNoticeId·p_parent_notice_id
-- p_args (notice_status): noticeId·p_notice_id
-- p_args (notice_followup): noticeId·p_notice_id, onlyStates·p_only_states,
--                         title·p_title, body·p_body, requiresAck·p_requires_ack,
--                         ackDeadline·p_ack_deadline
-- p_args (notice_list): status·p_status, limit·p_limit
-- p_args (notice_close): noticeId·p_notice_id, note·p_note

create or replace function app_private.arg_bool(p_args jsonb, p_camel text, p_snake text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
           when lower(app_private.arg_text(p_args, p_camel, p_snake)) in ('true', 't', '1', 'yes', 'y') then true
           when lower(app_private.arg_text(p_args, p_camel, p_snake)) in ('false', 'f', '0', 'no', 'n') then false
         end;
$$;

revoke all on function app_private.arg_bool(jsonb, text, text) from public, anon, authenticated;

comment on function app_private.arg_bool(jsonb, text, text) is
  'A34 boolean p_args reader (camel or snake key).';

create or replace function app_private.arg_text_array(p_args jsonb, p_camel text, p_snake text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case
           when jsonb_typeof(case when p_args ? p_camel then p_args -> p_camel
                                  when p_args ? p_snake then p_args -> p_snake end) = 'array'
             then (
               select coalesce(array_agg(btrim(value)) filter (where btrim(value) <> ''), '{}'::text[])
                 from jsonb_array_elements_text(
                        case when p_args ? p_camel then p_args -> p_camel
                             else p_args -> p_snake end
                      ) as t(value)
             )
           when app_private.arg_text(p_args, p_camel, p_snake) is not null
             then string_to_array(app_private.arg_text(p_args, p_camel, p_snake), ',')
         end;
$$;

revoke all on function app_private.arg_text_array(jsonb, text, text) from public, anon, authenticated;

comment on function app_private.arg_text_array(jsonb, text, text) is
  'A34 text[] p_args reader from a JSON array or a comma-separated string.';

create or replace function app_private.arg_ts(p_args jsonb, p_camel text, p_snake text)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select case
           when app_private.arg_text(p_args, p_camel, p_snake)
                ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?([.0-9]+)?(Z|[+-]\d{2}:?\d{2})?)?$'
             then app_private.arg_text(p_args, p_camel, p_snake)::timestamptz
         end;
$$;

revoke all on function app_private.arg_ts(jsonb, text, text) from public, anon, authenticated;

comment on function app_private.arg_ts(jsonb, text, text) is
  'A34 timestamptz p_args reader with a shape check (KST or ISO-8601).';

create or replace function app_private.arg_object(p_args jsonb, p_camel text, p_snake text)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_raw jsonb;
begin
  v_raw := case
             when p_args ? p_camel then p_args -> p_camel
             when p_args ? p_snake then p_args -> p_snake
           end;

  if v_raw is null then
    return null;
  end if;

  if jsonb_typeof(v_raw) = 'object' then
    return v_raw;
  end if;

  -- 클라이언트가 JSON 을 문자열로 보낸 경우만 받는다. 깨진 문자열은 null(→ VALIDATION_ERROR).
  if jsonb_typeof(v_raw) = 'string' and left(btrim(v_raw #>> '{}'), 1) = '{' then
    begin
      return (v_raw #>> '{}')::jsonb;
    exception when others then
      return null;
    end;
  end if;

  return null;
end;
$$;

revoke all on function app_private.arg_object(jsonb, text, text) from public, anon, authenticated;

comment on function app_private.arg_object(jsonb, text, text) is
  'A34 jsonb object p_args reader (accepts a JSON string for clients that stringify).';

-- 공지 관련 액션만 따로 처리한다. 우리 액션이 아니면 null 을 돌려준다(null = 다른 분기가 처리).
create or replace function app_private.agent_notice_action(
  p_entity app_private.entities,
  p_action text,
  p_args jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
  v_body jsonb;
begin
  if p_action = 'notices' then
    return app_private.notices_for_agent(
      v_entity,
      coalesce(app_private.arg_bool(v_args, 'includeAcked', 'p_include_acked'), false),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );
  end if;

  if p_action = 'ack' then
    return app_private.ack_notice_entry(
      v_entity,
      app_private.arg_uuid(v_args, 'noticeId', 'p_notice_id'),
      app_private.arg_text(v_args, 'state', 'p_state'),
      case when v_args ? 'note' then v_args ->> 'note'
           when v_args ? 'p_note' then v_args ->> 'p_note' end
    );
  end if;

  if p_action = 'notice_body' then
    return app_private.notice_body_for_agent(
      v_entity,
      app_private.arg_uuid(v_args, 'noticeId', 'p_notice_id')
    );
  end if;

  if p_action = 'notice_create' then
    v_body := app_private.arg_object(v_args, 'body', 'p_body');
    return app_private.notice_create_entry(
      v_entity,
      app_private.arg_text(v_args, 'title', 'p_title'),
      v_body,
      coalesce(app_private.arg_object(v_args, 'audience', 'p_audience'), '{"kind":"all"}'::jsonb),
      coalesce(app_private.arg_bool(v_args, 'requiresAck', 'p_requires_ack'), true),
      app_private.arg_ts(v_args, 'ackDeadline', 'p_ack_deadline'),
      app_private.arg_uuid(v_args, 'parentNoticeId', 'p_parent_notice_id')
    );
  end if;

  if p_action = 'notice_status' then
    return app_private.notice_status_entry(
      v_entity,
      app_private.arg_uuid(v_args, 'noticeId', 'p_notice_id')
    );
  end if;

  if p_action = 'notice_followup' then
    v_body := app_private.arg_object(v_args, 'body', 'p_body');
    return app_private.notice_followup_entry(
      v_entity,
      app_private.arg_uuid(v_args, 'noticeId', 'p_notice_id'),
      app_private.arg_text_array(v_args, 'onlyStates', 'p_only_states'),
      case when v_args ? 'title' then v_args ->> 'title'
           when v_args ? 'p_title' then v_args ->> 'p_title' end,
      v_body,
      app_private.arg_bool(v_args, 'requiresAck', 'p_requires_ack'),
      app_private.arg_ts(v_args, 'ackDeadline', 'p_ack_deadline')
    );
  end if;

  if p_action = 'notice_list' then
    return app_private.notice_list_entry(
      v_entity,
      app_private.arg_text(v_args, 'status', 'p_status'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );
  end if;

  if p_action = 'notice_close' then
    return app_private.notice_close_entry(
      v_entity,
      app_private.arg_uuid(v_args, 'noticeId', 'p_notice_id'),
      case when v_args ? 'note' then v_args ->> 'note'
           when v_args ? 'p_note' then v_args ->> 'p_note' end
    );
  end if;

  return null;
end;
$$;

revoke all on function app_private.agent_notice_action(app_private.entities, text, jsonb)
  from public, anon, authenticated;

comment on function app_private.agent_notice_action(app_private.entities, text, jsonb) is
  'A34 notice actions of v1_agent_api: notices|ack|notice_body for every agent, notice_* for the orchestrator. Returns null for actions it does not own.';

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
  v_unknown jsonb;
  v_notice_response jsonb;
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

  -- 8) heartbeat — v1_heartbeat_lease(P2) 와 같은 연장·체크포인트·멱등 (A32)
  --    모르는 필드는 조용히 무시하지 않고 VALIDATION_ERROR 로 알려 준다(에이전트가
  --    오타 난 인자로 '연장한 줄' 알게 되는 일을 막는다).
  elsif v_action = 'heartbeat' then
    select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
      into v_unknown
      from jsonb_object_keys(v_args) as k
     where k not in (
       'taskId', 'p_task_id',
       'progressNote', 'p_progress_note',
       'nextStep', 'p_next_step',
       'checkpoint', 'p_checkpoint',
       'requestId', 'p_request_id',
       'expectedVersion', 'p_expected_version'
     );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'heartbeat 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    if v_task_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '업무 ID(taskId)가 필요합니다.',
        jsonb_build_object('field', 'taskId')
      );
    end if;

    if (v_args ? 'checkpoint' or v_args ? 'p_checkpoint')
       and jsonb_typeof(case when v_args ? 'checkpoint' then v_args -> 'checkpoint'
                             else v_args -> 'p_checkpoint' end) <> 'object' then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '체크포인트는 JSON 객체여야 합니다.',
        jsonb_build_object('field', 'checkpoint')
      );
    end if;

    v_response := app_private.heartbeat_lease_entry(
      v_entity,
      v_task_id,
      app_private.arg_text(v_args, 'progressNote', 'p_progress_note'),
      app_private.arg_text(v_args, 'nextStep', 'p_next_step'),
      app_private.arg_json(v_args, 'checkpoint', 'p_checkpoint'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  else
    -- 9) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
    v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

    if v_notice_response is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close 중 하나를 쓰세요.',
        jsonb_build_object('field', 'p_action')
      );
    end if;

    v_response := v_notice_response;
  end if;

  -- 10) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail|heartbeat(A32), plus A34 notices|ack|notice_body and (orchestrator) notice_create|notice_status|notice_followup|notice_list|notice_close. Callable with the publishable apikey and no JWT.';

commit;
