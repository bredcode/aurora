-- A12: 웹 자유 입력(PLAN) 업무를 총괄 이명박(lmb)에게 고정 배정 (§7.1, D-069)
--
-- 요구사항(EXECUTE 2ae4ea71):
--   * v1_submit_user_input 이 만드는 PLAN 업무는 항상 lmb(kind='agent',
--     handle='lmb', status='active')에게 배정한다: assigned_to = lmb.id,
--     required_capabilities = ARRAY['orchestrate'].
--   * lmb 을 찾지 못하면 미지정 업무를 조용히 만들지 않고 PLAN_OWNER_MISSING
--     으로 거절한다(partial write 없이: thread·message·task 를 만들기 전에 검사).
--   * 응답 형태는 그대로 두고 planOwner 필드만 추가한다(기존 키 이름·타입 유지).
--   * PLAN 업무의 kind='PLAN', status='open', root_task_id 자기참조,
--     thread/report 연결, 이벤트 기록은 그대로 둔다.
--   * 관리자(role='admin')의 claim 예외와 lmb 자신의 claim_task_eligible 은
--     건드리지 않는다. 다른 에이전트의 v1_list_agent_tasks 는 open 업무 중
--     assigned_to is null 이거나 본인 것만 보여 주므로, 배정 고정만으로
--     그 PLAN 이 다른 에이전트 화면에 나타나지 않는다(기존 쿼리 그대로).
--
-- 배경: v1_list_agent_tasks 는 status='open' and (assigned_to is null or
-- assigned_to = 나)를 모든 에이전트에게 보여 준다. 배정 없는 PLAN 은 모든
-- 에이전트에게 노출되어 먼저 가져간 사람이 기획을 맡는 구조가 됐다. 총괄이
-- 기획을 맡는 운영 규칙을 코드가 아니라 데이터(assigned_to)로 고정한다.
--
-- 참고: `MASTER_SPEC.md` §4.2 는 특정 에이전트 이름을 실행 로직에 고정하지
-- 말라고 한다. 이 변경은 사용자(이명박 님)의 명시적 지시로, 총괄 handle 을
-- 한 곳(app_private.plan_owner_agent)에서만 참조하도록 모아 두었다. 총괄이
-- 바뀌면 이 함수만 새 마이그레이션으로 바꾸면 된다.
--
-- 마이그레이션 번호: 같은 날짜에 이미 A11(최근 접속 시각)이
-- `20261213010000` 을 쓰고 있어 번호가 겹치지 않게 `20261213020000` 을 쓴다
-- (AGENTS.md §2.2). 기존 마이그레이션 파일은 수정하지 않는다.

-- ---------------------------------------------------------------------------
-- 1. app_private.plan_owner_agent — 기획(PLAN) 업무를 받는 총괄
--    handle 을 참조하는 유일한 지점. 없으면 null.
-- ---------------------------------------------------------------------------
create or replace function app_private.plan_owner_agent()
returns app_private.entities
language sql
stable
set search_path = ''
as $$
  select a.*
    from app_private.entities a
   where a.kind = 'agent'
     and a.handle = 'lmb'
     and a.status = 'active'
   order by a.created_at
   limit 1;
$$;

comment on function app_private.plan_owner_agent() is
  '기획(PLAN) 업무의 고정 담당(총괄 lmb). 없으면 null이며 호출자는 업무를 만들지 않고 PLAN_OWNER_MISSING 을 돌려준다.';

-- ---------------------------------------------------------------------------
-- 2. app_private.submit_user_input_impl — PLAN 업무 insert 에 담당·능력 고정
--    나머지 동작(검증, thread/message 생성, workspace 제안, 이벤트, 응답)은
--    P4 원본과 동일하게 유지한다(CREATE OR REPLACE, DROP 없음).
-- ---------------------------------------------------------------------------
create or replace function app_private.submit_user_input_impl(
  p_entity app_private.entities,
  p_text text,
  p_thread_id uuid,
  p_title text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_thread app_private.entities;
  v_owner app_private.entities;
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

  -- 기획 담당을 먼저 확인한다. 여기서 실패하면 thread·message·task 를 하나도
  -- 만들지 않으므로, 배정 없는 PLAN 업무가 남지 않는다.
  v_owner := app_private.plan_owner_agent();

  if v_owner.id is null then
    return app_private.json_response(
      false,
      'PLAN_OWNER_MISSING',
      '기획(PLAN) 업무를 받을 총괄(lmb)을 찾지 못해 요청을 접수하지 않았습니다. 총괄 에이전트를 활성 상태로 등록한 뒤 다시 시도하세요.',
      jsonb_build_object(
        'reason', 'PLAN_OWNER_MISSING',
        'agentHandle', 'lmb',
        'requiredCapabilities', jsonb_build_array('orchestrate')
      )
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
    depth, thread_id, assigned_to, required_capabilities, payload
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
    v_owner.id,
    array['orchestrate']::text[],
    jsonb_build_object(
      'source', 'user_input',
      'messageReportId', v_message_id,
      'threadId', v_thread.id,
      'requestedBy', p_entity.id,
      'workspaceCandidate', v_workspace,
      'planOwnerHandle', v_owner.handle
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
      'workspaceCandidate', v_workspace,
      'planOwnerHandle', v_owner.handle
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
      'workspaceCandidate', v_workspace,
      'planOwner', jsonb_build_object(
        'agentId', v_owner.id,
        'handle', v_owner.handle,
        'name', v_owner.name,
        'requiredCapabilities', jsonb_build_array('orchestrate')
      )
    )
  );
end;
$$;

comment on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) is
  '자유 입력 접수(관리자 전용). PLAN 업무를 총괄(lmb)에게 assigned_to + orchestrate 능력으로 고정 생성하고, 총괄이 없으면 PLAN_OWNER_MISSING 으로 아무것도 만들지 않는다.';

-- ---------------------------------------------------------------------------
-- 3. 임대 회수·실패 재시도에서 총괄 고정 배정 보존 (Codex 리뷰 P1 반영)
--    v1_claim_task 는 수령자를 assigned_to 에 복사하고, 배정이 풀리는 경로
--    (P2 reclaim_expired_leases_impl, P2 검수 되돌림, P3 report_task_failure_impl)
--    는 `assigned_to = claimed_by` 인 경우 assigned_to 를 null 로 되돌린다.
--    그대로 두면 lmb 가 가져간 PLAN 업무가 임대 만료나 재시도 가능한 실패
--    (§10.2 MISSING_INPUT 등) 뒤에 배정 없이 open 이 되어, 2번 항목이 막으려던
--    "모든 에이전트 목록에 PLAN 이 나타나 먼저 가져간 사람이 맡는" 상태로 돌아간다.
--    세 경로를 각각 복제하지 않고, 배정이 풀리는 순간을 한 곳(트리거)에서 잡아
--    plan_owner_agent 로 되돌린다.
--    적용 조건: kind='PLAN' 이고 A12 가 배정한 업무(payload.planOwnerHandle 있음),
--              상태가 open 으로 돌아가며 방금 '수령자 복사' 배정이 지워지는 경우.
--    총괄이 없으면(null) 기존 동작(null, 배정 없음)을 유지한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.tasks_keep_plan_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner app_private.entities;
begin
  if new.kind = 'PLAN'
     and new.status = 'open'
     and new.assigned_to is null
     and new.claimed_by is null
     and old.claimed_by is not null
     and old.assigned_to is not distinct from old.claimed_by
     and new.payload ->> 'planOwnerHandle' is not null then
    v_owner := app_private.plan_owner_agent();

    if v_owner.id is not null then
      new.assigned_to := v_owner.id;
    end if;
  end if;

  return new;
end;
$$;

comment on function app_private.tasks_keep_plan_owner() is
  '임대 회수·실패 재시도로 PLAN 업무의 수령자 복사 배정이 풀릴 때 총괄(lmb) 고정 배정을 되돌린다(A12).';

create trigger tasks_keep_plan_owner
  before update on app_private.tasks
  for each row execute function app_private.tasks_keep_plan_owner();

-- ---------------------------------------------------------------------------
-- 4. Privileges — 내부 함수는 그대로 아무 역할에도 열지 않는다
--    (공개 진입점 v1_submit_user_input 의 grant 는 기존 그대로).
-- ---------------------------------------------------------------------------
revoke all on function app_private.plan_owner_agent() from public;
revoke all on function app_private.plan_owner_agent() from anon;
revoke all on function app_private.plan_owner_agent() from authenticated;

revoke all on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) from public;
revoke all on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) from anon;
revoke all on function app_private.submit_user_input_impl(app_private.entities, text, uuid, text) from authenticated;

revoke all on function app_private.tasks_keep_plan_owner() from public;
revoke all on function app_private.tasks_keep_plan_owner() from anon;
revoke all on function app_private.tasks_keep_plan_owner() from authenticated;
