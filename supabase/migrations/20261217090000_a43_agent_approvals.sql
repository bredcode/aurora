-- A43 — 에이전트가 연락처 없이 총괄에게 승인·질문을 올리고, 결과를 폴링으로 받는다 (D-103)
--
-- 왜: 2026-12-17 민희진(`mhj`)이 인비아 영상 건에서 "구글 드라이브 업로드·AURORA 제출"을
--   진행하려다 총괄(이명박) 승인을 받아야 한다고 판단했지만, AURORA 에는 에이전트가
--   승인·질문을 올릴 표면이 없어 사람 연락처(폰·메신저)로만 물을 수 있었다. 연락처가
--   없는 에이전트는 그 자리에서 멈추고, 총괄은 그 멈춘 일을 5분 폴링으로도 알 수 없다.
--   기존 P4 승인(`v1_decide_approval`·`tasks.approval_*`)은 **일감 제출 결과의 검증**을
--   승인하는 것이고, `waiting_approval` 상태를 가진 일감에만 붙는다. 작업 **중간에** 생기는
--   "이거 해도 되나요 / 이거 뭐로 할까요" 를 담을 자리가 아니다. 그래서 일감과 독립된
--   승인 장부를 하나 더 둔다.
--
-- 무엇을 더하는가
--   1) 테이블 `app_private.agent_approvals` — 에이전트 1건 = 승인·질문 요청 1행.
--      `pending` → `approved` | `rejected` | `expired`. 신청 본문(payload)에 비밀값이
--      들어오면 접수하지 않는다(A34 공지와 같은 가드).
--   2) `public.v1_agent_api`(A30·A37·A39)에 액션 4개를 더한다. 키 인증·마스킹은 그대로다.
--      · `request_approval` — 에이전트가 올린다. `{id, status, actionType, taskId,
--        createdAt, expiresAt}` 을 돌려준다. 같은 제목·같은 일감의 미결 요청이 이미 있으면
--        새 행을 만들지 않고 그 행을 `deduplicated:true` 로 돌려준다(5분 폴링에서 같은
--        요청이 쌓이는 것을 막는다).
--      · `approval_status` — `approvalId` 를 주면 그 건 전체(payload·결정·답변 포함),
--        안 주면 **내가 올린** 미결 건 + 최근 24시간 결정 건 요약.
--      · `approvals` — 총괄·관리자용 대기 목록(`status` 필터, 기본 pending).
--      · `approval_resolve` — 총괄·관리자가 승인/반려하고 답변(note)을 남긴다.
--   3) `app_private.agent_feed_for` — 폴링 한 번으로 결과를 받도록 응답 `data` 에
--      `approvals`(요약) · `approvalsPending` 을 더한다. 에이전트는 자기 것이, 총괄은
--      전체 대기 건이 실린다. payload·summary 전문은 넣지 않는다(A29 이그레스 교훈).
--   4) 내부 구현 5개 — `agent_approval_action`(액션 위임) · `request_approval_entry` ·
--      `approval_status_for` · `approval_queue_for` · `resolve_agent_approval_impl`.
--      execute 는 public/anon/authenticated 모두 철회한다(직접 호출 불가).
--
-- 인자 계약 (카멜·스네이크 둘 다 허용, 모르는 필드는 VALIDATION_ERROR)
--   request_approval : title·summary(필수) · taskId · actionType · payload
--   approval_status  : approvalId · limit
--   approvals        : status · limit
--   approval_resolve : approvalId·decision(필수) · note
--   actionType 은 general(기본)·question·drive_upload·external_post·spend·account·delete·publish.
--   decision 은 approve/approved/ok/승인 · reject/rejected/no/반려 (정규화).

begin;

-- ---------------------------------------------------------------------------
-- 1. agent_approvals — 작업 중간에 올리는 승인·질문 한 건
-- ---------------------------------------------------------------------------
create table if not exists app_private.agent_approvals (
  id uuid primary key default gen_random_uuid(),
  -- 요청한 에이전트. 계정이 지워지면 요청도 함께 사라진다.
  requester_agent_id uuid not null references app_private.entities (id) on delete cascade,
  -- 연결 일감(선택). 일감이 지워져도 승인 기록은 남긴다.
  task_id uuid references app_private.tasks (id) on delete set null,
  title text not null check (character_length(title) between 1 and 200),
  summary text not null check (character_length(summary) between 1 and 4000),
  -- 무엇을 승인받으려는가: 화면·통계·필터용 분류. 제한은 아래 check.
  action_type text not null default 'general' check (
    action_type in (
      'general', 'question', 'drive_upload', 'external_post',
      'spend', 'account', 'delete', 'publish'
    )
  ),
  -- 신청 본문(links·files·amount·plan …). 비밀값은 금지(A34 가드 재사용), 크기 상한.
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 16384),
  -- pending  : 아직 결정 없음
  -- approved : 승인(질문이면 답변이 달림)
  -- rejected : 반려
  -- expired  : 기한(기본 7일)이 지나 결정할 수 없게 된 건
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'expired')),
  decided_by uuid references app_private.entities (id) on delete set null,
  decision_note text check (decision_note is null or character_length(decision_note) <= 2000),
  decided_at timestamptz,
  expires_at timestamptz not null default (now() + interval '7 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table app_private.agent_approvals is
  'A43 mid-task approval/question raised by an agent through v1_agent_api (request_approval) and decided by the orchestrator (approval_resolve). Separate from P4 tasks.approval_* which approves a task submission, not a mid-task act.';
comment on column app_private.agent_approvals.action_type is
  'What the agent wants cleared: general|question|drive_upload|external_post|spend|account|delete|publish. Classification only — the decision is always the orchestrator''s.';
comment on column app_private.agent_approvals.payload is
  'Structured request detail (links/files/amount/plan). Plaintext secrets are refused at issue time (A34 guard) — a secret belongs in the vault and is referenced by name.';
comment on column app_private.agent_approvals.status is
  'pending|approved|rejected|expired. expired is written lazily (requester read, 5-minute orchestrator poll) so reads stay STABLE.';
comment on column app_private.agent_approvals.expires_at is
  'Default 7 days. After this a pending row can no longer be decided; the agent must file a fresh request.';

create index if not exists agent_approvals_requester_idx
  on app_private.agent_approvals (requester_agent_id, created_at desc);
create index if not exists agent_approvals_pending_idx
  on app_private.agent_approvals (created_at asc)
  where status = 'pending';
create index if not exists agent_approvals_task_idx
  on app_private.agent_approvals (task_id)
  where task_id is not null;
create index if not exists agent_approvals_decided_idx
  on app_private.agent_approvals (decided_at desc)
  where decided_at is not null;

-- 결정과 상태가 어긋나지 않게 한다. `decided_by` 는 참조일 뿐이라 결정자 계정이
-- 지워지면(→ null) 기록은 남고, 상태는 `decided_at` 으로만 판정한다(만료는 결정자 없이 시각만).
-- `create table if not exists` 는 이미 있는 테이블의 제약을 바꾸지 않으므로 이름으로 다시 건다
-- (운영 재적용·테스트가 같은 모양이 되도록).
alter table app_private.agent_approvals
  drop constraint if exists agent_approvals_decision_shape;
alter table app_private.agent_approvals
  add constraint agent_approvals_decision_shape check (
    (status = 'pending' and decided_at is null and decided_by is null)
    or (status <> 'pending' and decided_at is not null)
  );

alter table app_private.agent_approvals enable row level security;
revoke all on table app_private.agent_approvals from public;
revoke all on table app_private.agent_approvals from anon;
revoke all on table app_private.agent_approvals from authenticated;

drop trigger if exists agent_approvals_touch_updated_at on app_private.agent_approvals;
create trigger agent_approvals_touch_updated_at
  before update on app_private.agent_approvals
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. 공통 가드 — 결정 자격 · 모르는 필드 · 요약/전문 JSON
-- ---------------------------------------------------------------------------

-- 승인·반려는 사람 관리자 또는 총괄(orchestrate / handle lmb)만. A34 can_manage_notices 와
-- 같은 판정이지만 공지 권한과 승인 권한이 나중에 갈라질 수 있어 이름을 따로 둔다.
create or replace function app_private.can_decide_approval(p_entity app_private.entities)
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

revoke all on function app_private.can_decide_approval(app_private.entities)
  from public, anon, authenticated;

comment on function app_private.can_decide_approval(app_private.entities) is
  'A43 true for the human admin or the orchestrator agent (orchestrate capability / handle lmb) that decides agent approvals.';

-- p_args 에서 허용 목록 밖의 키. 오타 난 인자로 빈 요청이 접수되는 것을 막는다.
create or replace function app_private.args_unknown(p_args jsonb, p_allowed text[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
    from jsonb_object_keys(coalesce(p_args, '{}'::jsonb)) as k
   where not (k = any (p_allowed));
$$;

revoke all on function app_private.args_unknown(jsonb, text[])
  from public, anon, authenticated;

comment on function app_private.args_unknown(jsonb, text[]) is
  'A43 keys of p_args that the action does not accept, sorted. Used to reject typo arguments instead of silently ignoring them.';

-- 목록용 한 건(작다). payload·summary 전문은 넣지 않는다 — 폴링 이그레스 보호.
create or replace function app_private.agent_approval_summary_json(p_row app_private.agent_approvals)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'status', case when p_row.status = 'pending' and p_row.expires_at <= now()
                   then 'expired' else p_row.status end,
    'title', left(p_row.title, 120),
    'actionType', p_row.action_type,
    'taskId', p_row.task_id,
    'createdAt', p_row.created_at,
    'expiresAt', p_row.expires_at,
    'decidedAt', p_row.decided_at,
    'decisionNote', left(nullif(btrim(coalesce(p_row.decision_note, '')), ''), 240)
  );
$$;

revoke all on function app_private.agent_approval_summary_json(app_private.agent_approvals)
  from public, anon, authenticated;

comment on function app_private.agent_approval_summary_json(app_private.agent_approvals) is
  'A43 one compact approval row for feed/list responses (title 120, note 240, no payload/summary).';

-- 단건용 전문. 요청 본문과 결정자·답변을 함께 준다.
create or replace function app_private.agent_approval_detail_json(p_row app_private.agent_approvals)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_requester jsonb;
  v_decider jsonb;
begin
  select jsonb_build_object('id', e.id, 'handle', e.handle, 'name', e.name)
    into v_requester
    from app_private.entities e
   where e.id = p_row.requester_agent_id;

  if p_row.decided_by is not null then
    select jsonb_build_object('id', e.id, 'handle', e.handle, 'name', e.name)
      into v_decider
      from app_private.entities e
     where e.id = p_row.decided_by;
  end if;

  return jsonb_build_object(
    'id', p_row.id,
    'status', case when p_row.status = 'pending' and p_row.expires_at <= now()
                   then 'expired' else p_row.status end,
    'title', p_row.title,
    'summary', p_row.summary,
    'actionType', p_row.action_type,
    'taskId', p_row.task_id,
    'payload', p_row.payload,
    'requester', v_requester,
    'decision', jsonb_build_object(
      'by', v_decider,
      'note', p_row.decision_note,
      'at', p_row.decided_at
    ),
    'createdAt', p_row.created_at,
    'updatedAt', p_row.updated_at,
    'expiresAt', p_row.expires_at
  );
end;
$$;

revoke all on function app_private.agent_approval_detail_json(app_private.agent_approvals)
  from public, anon, authenticated;

comment on function app_private.agent_approval_detail_json(app_private.agent_approvals) is
  'A43 one full approval row for approval_status(approvalId): payload, requester, decision note.';

-- ---------------------------------------------------------------------------
-- 3. request_approval — 에이전트가 올린다
-- ---------------------------------------------------------------------------
create or replace function app_private.request_approval_entry(
  p_entity app_private.entities,
  p_title text,
  p_summary text,
  p_task_id uuid default null,
  p_action_type text default null,
  p_payload jsonb default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_summary text := nullif(btrim(coalesce(p_summary, '')), '');
  v_type text := lower(nullif(btrim(coalesce(p_action_type, '')), ''));
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_types constant text[] := array[
    'general', 'question', 'drive_upload', 'external_post',
    'spend', 'account', 'delete', 'publish'
  ];
  v_existing app_private.agent_approvals;
  v_row app_private.agent_approvals;
  v_pending integer;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED',
      '에이전트 키가 올바르지 않습니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN',
      '이 역할은 승인 요청을 올릴 수 없습니다.');
  end if;

  if v_entity.status <> 'active' then
    return app_private.json_response(false, 'FORBIDDEN',
      '비활성 계정은 승인 요청을 올릴 수 없습니다.',
      jsonb_build_object('status', v_entity.status));
  end if;

  if v_title is null then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '승인 요청 제목(title)이 필요합니다.',
      jsonb_build_object('field', 'title'));
  end if;

  if character_length(v_title) > 200 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '제목은 200자까지입니다.',
      jsonb_build_object('field', 'title', 'reason', 'TITLE_TOO_LONG', 'limit', 200));
  end if;

  if v_summary is null then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '무엇을 승인받으려는지 요약(summary)이 필요합니다.',
      jsonb_build_object('field', 'summary'));
  end if;

  if character_length(v_summary) > 4000 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '요약은 4000자까지입니다.',
      jsonb_build_object('field', 'summary', 'reason', 'SUMMARY_TOO_LONG', 'limit', 4000));
  end if;

  if v_type is null then
    v_type := 'general';
  end if;

  if not (v_type = any (v_types)) then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'actionType 은 general·question·drive_upload·external_post·spend·account·delete·publish 중 하나입니다.',
      jsonb_build_object('field', 'actionType', 'allowed', to_jsonb(v_types)));
  end if;

  if jsonb_typeof(v_payload) <> 'object' then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'payload 는 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'payload'));
  end if;

  if pg_column_size(v_payload) > 16384 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'payload 는 16KB까지입니다.',
      jsonb_build_object('field', 'payload', 'reason', 'PAYLOAD_TOO_LARGE', 'limit', 16384));
  end if;

  -- A34 와 같은 비밀 가드: 키 이름이 비밀을 담는 자리면 접수하지 않는다.
  if app_private.notice_json_has_secret_key(v_payload) then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '비밀번호·토큰·키 같은 비밀값은 승인 요청에 싣지 않습니다. 볼트에 두고 이름만 적어 주세요.',
      jsonb_build_object('field', 'payload', 'reason', 'SECRET_IN_PAYLOAD'));
  end if;

  if p_task_id is not null then
    if not exists (
      select 1
        from app_private.tasks t
       where t.id = p_task_id
         and (v_entity.role = 'admin' or not app_private.restricted_to_admin(t.payload))
    ) then
      return app_private.json_response(false, 'VALIDATION_ERROR',
        '연결할 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'taskId'));
    end if;
  end if;

  -- 같은 요청자의 동시 요청을 직렬화한다 — 중복 판정과 미결 상한은 check-then-insert 라
  -- 잠금 없이 돌면 동시 재시도가 둘 다 통과해 중복 행이 생긴다(그러면 같은 일에 서로 다른
  -- 결정이 붙을 수 있다). 엔티티 행 하나를 잠그는 것으로 요청자 단위 직렬화를 만든다.
  perform e.id from app_private.entities e where e.id = v_entity.id for update;

  -- 기한이 지난 내 미결 건은 여기서 만료로 내린다(별도 크론 없이 장부를 정직하게 유지).
  update app_private.agent_approvals a
     set status = 'expired',
         decided_at = now()
   where a.requester_agent_id = v_entity.id
     and a.status = 'pending'
     and a.expires_at <= now();

  -- 같은 제목·같은 일감의 미결 요청이 이미 있으면 새 행을 만들지 않는다(폴링 중복 방지).
  select *
    into v_existing
    from app_private.agent_approvals a
   where a.requester_agent_id = v_entity.id
     and a.status = 'pending'
     and a.title = v_title
     and a.task_id is not distinct from p_task_id
   order by a.created_at desc
   limit 1;

  if v_existing.id is not null then
    return app_private.json_response(
      true,
      'OK',
      '같은 승인 요청이 이미 접수되어 있습니다.',
      app_private.agent_approval_summary_json(v_existing)
        || jsonb_build_object('deduplicated', true)
    );
  end if;

  select count(*)
    into v_pending
    from app_private.agent_approvals a
   where a.requester_agent_id = v_entity.id
     and a.status = 'pending';

  if v_pending >= 20 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '미결 승인 요청이 20건입니다. 총괄 결정을 먼저 기다려 주세요.',
      jsonb_build_object('field', 'pending', 'reason', 'TOO_MANY_PENDING', 'limit', 20));
  end if;

  insert into app_private.agent_approvals (
    requester_agent_id, task_id, title, summary, action_type, payload
  )
  values (
    v_entity.id, p_task_id, v_title, v_summary, v_type, v_payload
  )
  returning * into v_row;

  -- 총괄이 폴링·장부에서 볼 수 있게 이벤트를 남긴다.
  insert into app_private.events (
    actor_entity_id, event_type, target_type, target_id, severity, payload
  )
  values (
    v_entity.id, 'approval.requested', 'agent_approval', v_row.id, 'info',
    jsonb_build_object(
      'actionType', v_row.action_type,
      'taskId', v_row.task_id,
      'title', left(v_row.title, 120)
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '승인 요청을 접수했습니다. approval_status 또는 feed 의 approvals 로 결과를 확인하세요.',
    app_private.agent_approval_summary_json(v_row)
      || jsonb_build_object(
           'requestedAtKst',
           to_char(v_row.created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD"T"HH24:MI')
         )
  );
end;
$$;

revoke all on function app_private.request_approval_entry(
  app_private.entities, text, text, uuid, text, jsonb
) from public, anon, authenticated;

comment on function app_private.request_approval_entry(
  app_private.entities, text, text, uuid, text, jsonb
) is
  'A43 records one mid-task approval/question request. Same requester+title+task while pending is deduplicated; more than 20 pending is refused; secrets in payload are refused.';

-- ---------------------------------------------------------------------------
-- 4. approval_status — 내가 올린 건의 결과
-- ---------------------------------------------------------------------------
create or replace function app_private.approval_status_for(
  p_entity app_private.entities,
  p_approval_id uuid default null,
  p_limit integer default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_row app_private.agent_approvals;
  v_limit integer;
  v_items jsonb;
  v_pending integer := 0;
  v_queue integer;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED',
      '에이전트 키가 올바르지 않습니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN',
      '이 역할은 승인 요청을 조회할 수 없습니다.');
  end if;

  if p_approval_id is not null then
    select *
      into v_row
      from app_private.agent_approvals a
     where a.id = p_approval_id;

    if v_row.id is null then
      return app_private.json_response(false, 'NOT_FOUND',
        '그 승인 요청을 찾을 수 없습니다.',
        jsonb_build_object('field', 'approvalId'));
    end if;

    if v_row.requester_agent_id <> v_entity.id
       and v_entity.role <> 'admin'
       and not app_private.can_decide_approval(v_entity) then
      return app_private.json_response(false, 'FORBIDDEN',
        '내가 올린 승인 요청만 볼 수 있습니다.',
        jsonb_build_object('field', 'approvalId'));
    end if;

    return app_private.json_response(
      true,
      'OK',
      'OK',
      jsonb_build_object('approval', app_private.agent_approval_detail_json(v_row))
    );
  end if;

  -- 폴링 상한: 기본 20, 최대 50.
  v_limit := least(coalesce(p_limit, 20), 50);

  -- 상한은 서브쿼리에서 적용한다(limit 없이 전체 장부를 jsonb_agg 하면 이그레스가 터진다).
  -- `pendingCount` 는 상한 밖의 내 전체 미결 수다(기한 지난 pending 은 미결로 세지 않는다).
  select coalesce(jsonb_agg(item order by sort_key desc), '[]'::jsonb)
    into v_items
    from (
      select app_private.agent_approval_summary_json(a) as item,
             extract(epoch from a.created_at)::double precision as sort_key
        from app_private.agent_approvals a
       where a.requester_agent_id = v_entity.id
         and (
           a.status = 'pending'
           or a.created_at > now() - interval '24 hours'
           or a.decided_at > now() - interval '24 hours'
         )
       order by sort_key desc
       limit v_limit
    ) q;

  select count(*)
    into v_pending
    from app_private.agent_approvals a
   where a.requester_agent_id = v_entity.id
     and a.status = 'pending'
     and a.expires_at > now();

  if app_private.can_decide_approval(v_entity) then
    select count(*)
      into v_queue
      from app_private.agent_approvals a
     where a.status = 'pending'
       and a.expires_at > now();
  end if;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'approvals', v_items,
      'count', jsonb_array_length(v_items),
      'pendingCount', v_pending
    )
    || case
         when v_queue is not null then jsonb_build_object('queuePending', v_queue)
         else '{}'::jsonb
       end
  );
end;
$$;

revoke all on function app_private.approval_status_for(app_private.entities, uuid, integer)
  from public, anon, authenticated;

comment on function app_private.approval_status_for(app_private.entities, uuid, integer) is
  'A43 own approvals: one full row when approvalId is given, otherwise pending plus the last 24h (summary only). The orchestrator also gets queuePending.';

-- ---------------------------------------------------------------------------
-- 5. approvals — 총괄·관리자의 대기 목록
-- ---------------------------------------------------------------------------
create or replace function app_private.approval_queue_for(
  p_entity app_private.entities,
  p_status text default null,
  p_limit integer default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_status text := lower(nullif(btrim(coalesce(p_status, '')), ''));
  v_limit integer;
  v_items jsonb;
  v_pending integer := 0;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED',
      '에이전트 키가 올바르지 않습니다.');
  end if;

  if not app_private.can_decide_approval(v_entity) then
    return app_private.json_response(false, 'FORBIDDEN',
      '승인 대기 목록은 총괄·관리자만 볼 수 있습니다.');
  end if;

  if v_status is null then
    v_status := 'pending';
  end if;

  if v_status not in ('pending', 'approved', 'rejected', 'expired', 'all') then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'status 는 pending·approved·rejected·expired·all 중 하나입니다.',
      jsonb_build_object('field', 'status'));
  end if;

  v_limit := least(coalesce(p_limit, 20), 50);

  -- 필터·정렬·상한을 서브쿼리에서 먼저 적용하고 그 결과만 jsonb_agg 한다.
  -- 상태는 저장값이 아니라 **유효 상태**(pending + expires_at 지나면 expired)로 걸러
  -- 정리 SQL 이 돌기 전에도 `pending`·`expired` 목록이 응답과 어깁지지 않게 한다.
  select coalesce(jsonb_agg(item order by pending_rank asc, sort_key desc), '[]'::jsonb)
    into v_items
    from (
      select app_private.agent_approval_summary_json(a)
             || jsonb_build_object(
                  'requester', jsonb_build_object(
                    'id', e.id, 'handle', e.handle, 'name', e.name
                  ),
                  'requesterHandle', e.handle,
                  'summaryPreview', left(a.summary, 400),
                  'waitingMinutes',
                  greatest(0, floor(extract(epoch from (now() - a.created_at)) / 60)::integer)
                ) as item,
             case when a.status = 'pending' and a.expires_at <= now() then 1 else 0 end
               + case when a.status = 'pending' then 0 else 1 end as pending_rank,
             case when a.status = 'pending' and a.expires_at > now()
                  then -extract(epoch from a.created_at)::double precision
                  else extract(epoch from coalesce(a.decided_at, a.created_at))::double precision
             end as sort_key
        from app_private.agent_approvals a
        join app_private.entities e on e.id = a.requester_agent_id
       where v_status = 'all'
          or (case when a.status = 'pending' and a.expires_at <= now() then 'expired'
                   else a.status end) = v_status
       order by pending_rank asc, sort_key desc
       limit v_limit
    ) q;

  if v_status = 'pending' then
    select count(*)
      into v_pending
      from app_private.agent_approvals a
     where a.status = 'pending'
       and a.expires_at > now();
  end if;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'status', v_status,
      'approvals', v_items,
      'count', jsonb_array_length(v_items),
      'pendingCount', v_pending
    )
  );
end;
$$;

revoke all on function app_private.approval_queue_for(app_private.entities, text, integer)
  from public, anon, authenticated;

comment on function app_private.approval_queue_for(app_private.entities, text, integer) is
  'A43 orchestrator queue: pending approvals oldest first with requester and waiting minutes, or decided ones newest first. Payload stays out — approval_status(approvalId) reads one in full.';

-- ---------------------------------------------------------------------------
-- 6. resolve — 총괄·관리자가 결정한다
-- ---------------------------------------------------------------------------
create or replace function app_private.resolve_agent_approval_impl(
  p_actor_id uuid,
  p_approval_id uuid,
  p_decision text,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities;
  v_row app_private.agent_approvals;
  v_raw text := lower(nullif(btrim(coalesce(p_decision, '')), ''));
  v_decision text;
  v_decided_status text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_status text;
begin
  select * into v_actor from app_private.entities e where e.id = p_actor_id;

  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED',
      '결정자를 찾을 수 없습니다.');
  end if;

  if not app_private.can_decide_approval(v_actor) then
    return app_private.json_response(false, 'FORBIDDEN',
      '승인·반려는 총괄·관리자만 할 수 있습니다.');
  end if;

  v_decision := case
                  when v_raw in ('approve', 'approved', 'ok', 'yes', '승인', '승인함') then 'approve'
                  when v_raw in ('reject', 'rejected', 'no', '반려', '거절') then 'reject'
                end;

  if v_decision is null then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '결정은 approve 또는 reject 입니다.',
      jsonb_build_object('field', 'decision'));
  end if;

  if p_approval_id is null then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '승인 요청 ID(approvalId)가 필요합니다.',
      jsonb_build_object('field', 'approvalId'));
  end if;

  select *
    into v_row
    from app_private.agent_approvals a
   where a.id = p_approval_id
   for update;

  if v_row.id is null then
    return app_private.json_response(false, 'NOT_FOUND',
      '그 승인 요청을 찾을 수 없습니다.',
      jsonb_build_object('field', 'approvalId'));
  end if;

  v_status := case
                when v_row.status = 'pending' and v_row.expires_at <= now() then 'expired'
                else v_row.status
              end;

  v_decided_status := case when v_decision = 'approve' then 'approved' else 'rejected' end;

  -- 답변·반려 사유 길이는 테이블 CHECK(2000자)와 같게 먼저 검사한다. 그냥 update 하면
  -- 23514 제약 오류가 올라와 에이전트가 원인(field: note)을 알 수 없다.
  if character_length(v_note) > 2000 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '답변·사유는 2000자까지입니다.',
      jsonb_build_object('field', 'note', 'reason', 'NOTE_TOO_LONG', 'limit', 2000));
  end if;

  -- 같은 결정을 다시 보낸 것은 재생(replay)이다 — 오류로 만들지 않는다.
  if v_status <> 'pending' then
    if v_status = v_decided_status
       and coalesce(v_row.decision_note, '') = coalesce(v_note, '') then
      return app_private.json_response(
        true,
        'OK',
        '이미 같은 결정이 기록되어 있습니다.',
        app_private.agent_approval_detail_json(v_row)
          || jsonb_build_object('replayed', true)
      );
    end if;

    return app_private.json_response(
      false,
      'CONFLICT',
      case when v_status = 'expired'
           then '기한이 지나 결정할 수 없는 승인 요청입니다.'
           else '이미 결정된 승인 요청입니다.' end,
      jsonb_build_object(
        'reason', case when v_status = 'expired' then 'APPROVAL_EXPIRED' else 'ALREADY_DECIDED' end,
        'approvalId', v_row.id,
        'status', v_status,
        'decidedAt', v_row.decided_at,
        'decisionNote', v_row.decision_note
      )
    );
  end if;

  -- 반려에는 사유가, 질문에는 답변이 있어야 한다(에이전트가 다음 수를 정할 수 있게).
  if v_note is null and (v_decision = 'reject' or v_row.action_type = 'question') then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      case when v_decision = 'reject'
           then '반려에는 사유(note)가 필요합니다.'
           else '질문 승인에는 답변(note)이 필요합니다.' end,
      jsonb_build_object('field', 'note', 'reason', 'NOTE_REQUIRED'));
  end if;

  update app_private.agent_approvals a
     set status = v_decided_status,
         decided_by = v_actor.id,
         decision_note = v_note,
         decided_at = now()
   where a.id = v_row.id
  returning * into v_row;

  insert into app_private.events (
    actor_entity_id, event_type, target_type, target_id, severity, payload
  )
  values (
    v_actor.id,
    case when v_decision = 'approve' then 'approval.approved' else 'approval.rejected' end,
    'agent_approval',
    v_row.id,
    'info',
    jsonb_build_object(
      'requesterAgentId', v_row.requester_agent_id,
      'actionType', v_row.action_type,
      'taskId', v_row.task_id,
      'hasNote', v_row.decision_note is not null
    )
  );

  return app_private.json_response(
    true,
    'OK',
    case when v_decision = 'approve' then '승인했습니다.' else '반려했습니다.' end,
    app_private.agent_approval_detail_json(v_row)
  );
end;
$$;

revoke all on function app_private.resolve_agent_approval_impl(uuid, uuid, text, text)
  from public, anon, authenticated;

comment on function app_private.resolve_agent_approval_impl(uuid, uuid, text, text) is
  'A43 orchestrator decision on one approval: approve|reject (+note; note is required to reject or to answer a question). Repeating the same decision replays; a different one conflicts. Takes the actor id so the SQL/ops path and the key path share one implementation.';

-- ---------------------------------------------------------------------------
-- 7. agent_feed_for — 폴링 한 번으로 승인 결과까지(A43)
--    A29 선별 규칙·응답 모양은 그대로 두고 data 에 approvals·approvalsPending 만 더한다.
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
  v_approvals jsonb := '[]'::jsonb;
  v_own jsonb := '[]'::jsonb;
  v_approvals_pending integer := 0;
  v_approval_limit integer := 10;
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

  -- A43: 승인·질문 결과를 같은 폴링에 싣는다.
  --   에이전트  — 내 미결 건 + 최근 24시간 결정 건(합계 10건 상한).
  --   총괄·관리자 — 전체 미결 건(10건 상한) + 내가 올린 최근 결정 건(5건).
  --   목록은 상한을 서브쿼리에서 적용하고, `approvalsPending` 은 상한 밖의 전체 미결 수다.
  if app_private.can_decide_approval(v_entity) then
    select coalesce(jsonb_agg(item order by created_at asc), '[]'::jsonb)
      into v_approvals
      from (
        select app_private.agent_approval_summary_json(a)
               || jsonb_build_object('requesterHandle', e.handle) as item,
               a.created_at
          from app_private.agent_approvals a
          join app_private.entities e on e.id = a.requester_agent_id
         where a.status = 'pending'
           and a.expires_at > now()
         order by a.created_at asc
         limit v_approval_limit
      ) p;

    -- 총괄이 직접 올린 최근 결정 건도 함께 실어 자기 질문의 답을 폴링으로 받게 한다.
    select coalesce(jsonb_agg(item order by sort_key desc), '[]'::jsonb)
      into v_own
      from (
        select app_private.agent_approval_summary_json(a) as item,
               extract(epoch from coalesce(a.decided_at, a.created_at))::double precision as sort_key
          from app_private.agent_approvals a
         where a.requester_agent_id = v_entity.id
           and a.status <> 'pending'
           and a.decided_at > now() - interval '24 hours'
         order by sort_key desc
         limit 5
      ) o;

    v_approvals := v_approvals || v_own;

    select count(*)
      into v_approvals_pending
      from app_private.agent_approvals a
     where a.status = 'pending'
       and a.expires_at > now();
  else
    select coalesce(jsonb_agg(item order by sort_key desc), '[]'::jsonb)
      into v_approvals
      from (
        select app_private.agent_approval_summary_json(a) as item,
               extract(epoch from a.created_at)::double precision as sort_key
          from app_private.agent_approvals a
         where a.requester_agent_id = v_entity.id
           and (
             a.status = 'pending'
             or a.decided_at > now() - interval '24 hours'
           )
         order by sort_key desc
         limit v_approval_limit
      ) q;

    select count(*)
      into v_approvals_pending
      from app_private.agent_approvals a
     where a.requester_agent_id = v_entity.id
       and a.status = 'pending'
       and a.expires_at > now();
  end if;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'tasks', v_tasks,
      'count', jsonb_array_length(v_tasks),
      'approvals', v_approvals,
      'approvalsPending', v_approvals_pending
    )
  );
end;
$$;

revoke all on function app_private.agent_feed_for(app_private.entities, text, integer)
  from public, anon, authenticated;

comment on function app_private.agent_feed_for(app_private.entities, text, integer) is
  'A29 slim agent feed (A28 selection unchanged) plus A43 approvals: an agent sees its own pending + last-24h decisions (max 10), the orchestrator sees every pending approval with requester handle.';

-- ---------------------------------------------------------------------------
-- 8. 액션 위임 — v1_agent_api 가 부른다
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_approval_action(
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
  v_args jsonb := case
                    when p_args is null or jsonb_typeof(p_args) <> 'object' then '{}'::jsonb
                    else p_args
                  end;
  v_unknown jsonb;
begin
  if p_action = 'request_approval' then
    v_unknown := app_private.args_unknown(
      v_args,
      array[
        'title', 'p_title', 'summary', 'p_summary',
        'taskId', 'p_task_id', 'actionType', 'p_action_type',
        'payload', 'p_payload'
      ]
    );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'request_approval 이 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    -- payload 를 보냈는데 객체로 읽히지 않으면 조용히 빈 객체로 접수하지 않는다.
    if (v_args ? 'payload' or v_args ? 'p_payload')
       and app_private.arg_object(v_args, 'payload', 'p_payload') is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'payload 는 JSON 객체여야 합니다.',
        jsonb_build_object('field', 'payload')
      );
    end if;

    return app_private.request_approval_entry(
      v_entity,
      case when v_args ? 'title' then v_args ->> 'title'
           when v_args ? 'p_title' then v_args ->> 'p_title' end,
      case when v_args ? 'summary' then v_args ->> 'summary'
           when v_args ? 'p_summary' then v_args ->> 'p_summary' end,
      app_private.arg_uuid(v_args, 'taskId', 'p_task_id'),
      app_private.arg_text(v_args, 'actionType', 'p_action_type'),
      app_private.arg_object(v_args, 'payload', 'p_payload')
    );
  end if;

  if p_action = 'approval_status' then
    v_unknown := app_private.args_unknown(
      v_args,
      array['approvalId', 'p_approval_id', 'limit', 'p_limit']
    );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'approval_status 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    return app_private.approval_status_for(
      v_entity,
      app_private.arg_uuid(v_args, 'approvalId', 'p_approval_id'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );
  end if;

  if p_action = 'approvals' then
    v_unknown := app_private.args_unknown(
      v_args,
      array['status', 'p_status', 'limit', 'p_limit']
    );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'approvals 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    return app_private.approval_queue_for(
      v_entity,
      app_private.arg_text(v_args, 'status', 'p_status'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );
  end if;

  if p_action = 'approval_resolve' then
    v_unknown := app_private.args_unknown(
      v_args,
      array['approvalId', 'p_approval_id', 'decision', 'p_decision', 'note', 'p_note']
    );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'approval_resolve 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    return app_private.resolve_agent_approval_impl(
      v_entity.id,
      app_private.arg_uuid(v_args, 'approvalId', 'p_approval_id'),
      case when v_args ? 'decision' then v_args ->> 'decision'
           when v_args ? 'p_decision' then v_args ->> 'p_decision' end,
      case when v_args ? 'note' then v_args ->> 'note'
           when v_args ? 'p_note' then v_args ->> 'p_note' end
    );
  end if;

  return null;
end;
$$;

revoke all on function app_private.agent_approval_action(app_private.entities, text, jsonb)
  from public, anon, authenticated;

comment on function app_private.agent_approval_action(app_private.entities, text, jsonb) is
  'A43 dispatcher for request_approval|approval_status|approvals|approval_resolve. Returns null for any other action so v1_agent_api can fall through to notices.';

-- ---------------------------------------------------------------------------
-- 9. public.v1_agent_api — A39 본문에 승인 액션 4개 분기만 더한다
--    whoami·feed·claim·context·submit·fail·heartbeat·reports·report·notices·ack·notice_* 는
--    한 줄도 바꾸지 않는다(A43 은 feed 내부 구현 agent_feed_for 만 확장).
-- ---------------------------------------------------------------------------
create or replace function public.v1_agent_api(
  p_api_key text default null,
  p_action text default null,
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
  -- A37: 본문 인자가 비어 있을 때만 헤더에서 키를 가져온다.
  v_api_key text := nullif(btrim(coalesce(p_api_key, '')), '');
  v_task_id uuid;
  v_unknown jsonb;
  v_notice_response jsonb;
  v_report_response jsonb;
  v_approval_response jsonb;
  v_response jsonb;
begin
  if v_api_key is null then
    v_api_key := app_private.request_header('x-api-key');
  end if;

  -- 1) 키로 에이전트를 찾는다. 없거나 취소·비활성이면 존재도 알리지 않는다.
  v_entity := app_private.entity_by_agent_key(v_api_key);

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

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답 (+ A43 approvals)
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

  -- 9) 보고서 조회 (A39) — 앞 단계 결과 보고서를 키 하나로 읽는다.
  elsif v_action in ('reports', 'report') then
    v_response := app_private.agent_report_action(v_entity, v_action, v_args);

  else
    -- 10) 승인·질문 (A43) — request_approval·approval_status·approvals·approval_resolve.
    v_approval_response := app_private.agent_approval_action(v_entity, v_action, v_args);

    if v_approval_response is not null then
      v_response := v_approval_response;
    else
      -- 11) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
      v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

      if v_notice_response is null then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·reports·report·request_approval·approval_status·approvals·approval_resolve·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close 중 하나를 쓰세요.',
          jsonb_build_object('field', 'p_action')
        );
      end if;

      v_response := v_notice_response;
    end if;
  end if;

  -- 12) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail|heartbeat(A32)|reports|report(A39)|request_approval|approval_status|approvals|approval_resolve(A43), plus A34 notices|ack|notice_body and (orchestrator) notice_create|notice_status|notice_followup|notice_list|notice_close. A37 also accepts the key from the HTTP x-api-key request header when p_api_key is empty (the explicit argument always wins). Callable with the publishable apikey and no JWT.';

commit;
