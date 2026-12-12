-- A11: 관리자 화면(/agents)의 '최근 접속 시간' (§12.1 /agents, §10.3 통합 관제)
--
-- 요구사항(EXECUTE 34f943fc):
--   * 인력 목록(v1_list_agents)과 상세(v1_get_agent_detail)에 최근 접속 시각과
--     그 출처(하트비트/이벤트/로그인)를 함께 반환한다.
--   * 기록이 없으면 null을 반환하고 화면에서 '없음'으로 표시한다.
--     임의의 현재 시각으로 채우지 않는다(AGENTS.md §3).
--   * 관리자 전용 경로만 확장한다. 에이전트 계정 응답에는 다른 인력의 접속
--     기록을 싣지 않는다(MASTER_SPEC §11, 화면 숨김은 권한이 아니다).
--   * 기존 응답 필드는 그대로 두고 필드만 추가한다.
--
-- '최근 접속 시간'의 정의 — 이 시스템은 외부 AI 앱의 내부 실행을 관측할 수
-- 없다(MASTER_SPEC §2.2, §10.3). 그래서 "접속했다"는 증거로 운영센터에 남은
-- 다음 세 가지 기록만 사용하고, 그중 가장 최근 것을 고른다. 모두 **실행자
-- 본인이 인증된 요청으로 남긴 기록**만 쓴다(관리자가 대신 남긴 기록 제외).
--
--   1. heartbeat — 실행자 본인이 v1_heartbeat로 임대를 연장한 시각
--      (events.event_type = 'task.heartbeat', 그리고 heartbeat_count가 1 이상인
--      tasks.last_heartbeat_at). 실제 작업이 진행 중이라는 가장 직접적인 증거다.
--      tasks.last_heartbeat_at은 선점(claim) 직후 초기화되고(heartbeat_count = 0),
--      그 값은 하트비트가 아니므로 제외한다. 임대 보유자는 claimed_by이며,
--      assigned_to는 배정자일 뿐 접속 증거가 아니다(관리자가 배정된 업무를
--      대신 선점하면 assigned_to는 그대로 남는다 — A02 claim_task_impl).
--   2. login     — 실행자 본인이 자기 연결 바인딩의 가용 상태를 관측한 시각
--      (events.event_type = 'binding.availability_observed', actor = 실행자,
--      target = 그 실행자의 바인딩). 바인딩으로 운영센터에 닿았다는 증거다.
--      entities.last_contact_at은 쓰지 않는다: 관리자가 부르는
--      v1_observe_binding_availability도 이 값을 now()로 갱신하므로(P3),
--      접속한 적 없는 실행자가 '최근 접속'으로 보이게 된다(OpsPage.verificationStage가
--      같은 이유로 이 시각을 로그인 증거로 쓰지 않는다).
--   3. event     — 위 둘을 뺀 나머지 실행자 본인 감사 이벤트
--      (task.claimed, task.submitted, task.failure_reported 등).
--      운영센터에 요청을 보냈다는 뜻이며, 작업이 진행 중이라는 뜻은 아니다.
--      actor_entity_id = 실행자로 좁히므로 관리자·다른 사람이 남긴 이벤트
--      (예: 관리자가 대신 선점해 남기는 task.claimed)는 포함되지 않는다.
--
-- 같은 시각이면 더 구체적인 증거를 먼저 표시한다(heartbeat > login > event).
-- 기록이 전혀 없으면 lastSeenAt/lastSeenSource는 null이고, 화면은 '없음'을
-- 쓴다. 마지막 접속이 오래된 경우도 그대로 그 시각을 보여 준다(추정 금지).
--
-- 마이그레이션 규칙: 이 파일은 새 파일이며 기존 마이그레이션은 수정하지 않는다.

-- ---------------------------------------------------------------------------
-- 1. app_private.agent_last_seen — 에이전트 1명의 최근 접속 기록
--    반환: {"at": <timestamptz|null>, "source": "heartbeat"|"event"|"login"|null}
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_last_seen(p_agent_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_heartbeat_task timestamptz;
  v_heartbeat_event timestamptz;
  v_heartbeat timestamptz;
  v_event timestamptz;
  v_login timestamptz;
  v_at timestamptz;
  v_source text;
begin
  if p_agent_id is null then
    return jsonb_build_object('at', null, 'source', null);
  end if;

  -- heartbeat (1) — 실행자(임대 보유자)가 실제로 연장한 하트비트만.
  --   * claimed_by만 쓴다: 관리자가 배정된 업무를 대신 선점하면 claimed_by는
  --     관리자이고 assigned_to는 실행자로 남으므로(A02), assigned_to로 넓히면
  --     요청한 적 없는 실행자에게 최근 접속이 생긴다.
  --   * heartbeat_count > 0: 선점 직후 A02가 last_heartbeat_at = now(),
  --     heartbeat_count = 0으로 초기화한다. 그 값은 하트비트가 아니다.
  select max(t.last_heartbeat_at)
    into v_heartbeat_task
    from app_private.tasks t
   where t.last_heartbeat_at is not null
     and t.heartbeat_count > 0
     and t.claimed_by = p_agent_id;

  -- heartbeat (2) — 하트비트 감사 이벤트(임대가 이미 회수된 경우에도 남는다)
  select max(e.created_at)
    into v_heartbeat_event
    from app_private.events e
   where e.actor_entity_id = p_agent_id
     and e.event_type = 'task.heartbeat';

  -- login — 실행자 본인이 자기 바인딩의 가용 상태를 관측한 기록만.
  --   * entities.last_contact_at은 관리자의 v1_observe_binding_availability도
  --     now()로 갱신하므로 실행자 접속 증거로 쓰지 않는다(Codex 리뷰 PR #34와
  --     OpsPage.verificationStage가 같은 이유로 로그인 확인에 쓰지 않는다).
  --   * actor = 실행자, target = 그 실행자의 바인딩인 이벤트만 인정한다.
  select max(e.created_at)
    into v_login
    from app_private.events e
    join app_private.entities b on b.id = e.target_id
   where e.actor_entity_id = p_agent_id
     and e.event_type = 'binding.availability_observed'
     and e.target_type = 'entity'
     and b.kind = 'binding'
     and b.agent_id = p_agent_id;

  -- event — 위 둘을 뺀 실행자 본인의 감사 이벤트(actor 기준으로만 좁힌다)
  select max(e.created_at)
    into v_event
    from app_private.events e
   where e.actor_entity_id = p_agent_id
     and e.event_type not in ('task.heartbeat', 'binding.availability_observed');

  v_heartbeat := greatest(v_heartbeat_task, v_heartbeat_event);

  -- 같은 시각이면 더 구체적인 증거를 먼저 쓴다: heartbeat > login > event.
  if v_heartbeat is not null then
    v_at := v_heartbeat;
    v_source := 'heartbeat';
  end if;

  if v_login is not null and (v_at is null or v_login > v_at) then
    v_at := v_login;
    v_source := 'login';
  end if;

  if v_event is not null and (v_at is null or v_event > v_at) then
    v_at := v_event;
    v_source := 'event';
  end if;

  return jsonb_build_object('at', v_at, 'source', v_source);
end;
$$;

comment on function app_private.agent_last_seen(uuid) is
  '최근 접속 기록 = max(실제 하트비트, 실행자 본인의 바인딩 접촉 이벤트, 그 밖의 실행자 이벤트). 관리자가 대신 남긴 기록(last_contact_at·관리자 actor 이벤트)은 제외. 없으면 null.';

-- ---------------------------------------------------------------------------
-- 2. 출처 정의 — 응답에 함께 실어 화면이 '무엇을 근거로 한 시각인지' 밝힌다
-- ---------------------------------------------------------------------------
create or replace function app_private.last_seen_source_definitions()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'heartbeat', '실행자 본인이 v1_heartbeat로 임대를 연장한 시각 (진행 중인 작업의 증거)',
    'login', '실행자 본인이 자기 바인딩을 관측한 시각 (그 바인딩으로 운영센터에 닿은 증거, 관리자 관측 제외)',
    'event', '위 둘을 뺀 실행자 본인의 감사 이벤트 시각 (요청을 보낸 증거)'
  );
$$;

comment on function app_private.last_seen_source_definitions() is
  'lastSeenSource 값의 의미. 화면과 응답이 같은 정의를 쓰도록 한 곳에 둔다. 세 출처 모두 실행자 본인의 인증된 기록만 가리킨다.';

-- ---------------------------------------------------------------------------
-- 3. v1_list_agents — 기존 필드 유지 + lastSeenAt/lastSeenSource 추가
--    관리자가 아니면 시각·출처를 null로 두고 lastSeenRestricted=true를 준다
--    (기록 없음과 권한 제한을 화면에서 구분하기 위해서다).
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_agents(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_limit integer;
  v_rows jsonb;
  v_count integer;
  v_is_admin boolean;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  v_is_admin := v_entity.role = 'admin';
  -- SECURITY DEFINER 본문의 모든 객체 참조는 스키마 한정이므로 search_path는
  -- 빈 문자열로 고정한다(AGENTS.md §4). pg_catalog만 암묵적으로 검색된다.
  v_limit := greatest(1, least(100, coalesce(p_limit, 50)));

  select coalesce(jsonb_agg(item order by name), '[]'::jsonb), count(*)::integer
    into v_rows, v_count
    from (
      select jsonb_build_object(
               'id', e.id,
               'name', e.name,
               'handle', e.handle,
               'kind', e.kind,
               'status', e.status,
               'lastSeenAt', case when v_is_admin then seen.value ->> 'at' else null end,
               'lastSeenSource', case when v_is_admin then seen.value ->> 'source' else null end,
               'lastSeenRestricted', not v_is_admin
             ) as item,
             e.name
        from app_private.entities e
        cross join lateral (
          select app_private.agent_last_seen(e.id) as value
        ) seen
       where e.kind = 'agent'
         and e.status <> 'archived'
       order by e.name
       limit v_limit
    ) agents;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'agents', v_rows,
      'count', v_count,
      'lastSeenSources', app_private.last_seen_source_definitions()
    )
  );
end;
$$;

comment on function public.v1_list_agents(integer) is
  'AI 인력 목록. lastSeenAt(ISO-8601, 없으면 null)/lastSeenSource(heartbeat|event|login)는 관리자에게만 값이 있고, 그 외 역할은 lastSeenRestricted=true.';

-- ---------------------------------------------------------------------------
-- 4. v1_get_agent_detail — agent 객체에 최근 접속 시각·출처 추가
-- ---------------------------------------------------------------------------
create or replace function public.v1_get_agent_detail(p_agent_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_agent app_private.entities;
  v_seen jsonb;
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

  v_seen := app_private.agent_last_seen(v_agent.id);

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
        'createdAt', v_agent.created_at,
        'lastSeenAt', v_seen ->> 'at',
        'lastSeenSource', v_seen ->> 'source',
        'lastSeenRestricted', false
      ),
      'bindings', v_bindings,
      'recentTasks', v_tasks,
      'evaluations', v_evaluations,
      'memory', v_memory,
      'lastSeenSources', app_private.last_seen_source_definitions(),
      'permission', jsonb_build_object(
        'chat', '이 화면은 /chat의 스레드로 이어집니다. 인격 변경은 관리자만 합니다.',
        'disable', '바인딩 비활성은 /apps에서 사용자가 직접 바꿉니다.'
      )
    )
  );
end;
$$;

comment on function public.v1_get_agent_detail(uuid) is
  'AI 인력 상세(관리자 전용). agent.lastSeenAt/lastSeenSource는 v1_list_agents와 같은 정의를 쓴다.';

-- ---------------------------------------------------------------------------
-- 5. Privileges — 내부 헬퍼는 아무도 직접 실행할 수 없고, 공개 RPC는 그대로
--    authenticated만 실행한다(기존 권한 유지).
-- ---------------------------------------------------------------------------
revoke all on function app_private.agent_last_seen(uuid) from public;
revoke all on function app_private.agent_last_seen(uuid) from anon;
revoke all on function app_private.agent_last_seen(uuid) from authenticated;

revoke all on function app_private.last_seen_source_definitions() from public;
revoke all on function app_private.last_seen_source_definitions() from anon;
revoke all on function app_private.last_seen_source_definitions() from authenticated;

revoke all on function public.v1_list_agents(integer) from public;
revoke all on function public.v1_list_agents(integer) from anon;
grant execute on function public.v1_list_agents(integer) to authenticated;

revoke all on function public.v1_get_agent_detail(uuid) from public;
revoke all on function public.v1_get_agent_detail(uuid) from anon;
grant execute on function public.v1_get_agent_detail(uuid) to authenticated;
