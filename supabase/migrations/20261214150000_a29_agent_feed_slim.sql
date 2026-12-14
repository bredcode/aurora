-- A29 — 에이전트 폴링용 경량 일감 목록 RPC (D-091)
--
-- 왜: 에이전트의 5분 폴링이 웹 `/agent` 화면을 거치며 public.v1_list_agent_tasks(null)
--   응답 전체(운영 실측 156KB/64건 — payload 전문·constraints·acceptance·
--   allowed_actions·reviews 포함)를 매번 받았다. 8개 피클 × 5분 = 월 6만 회를 넘고,
--   이대로면 Supabase Free 이그레스(5GB/월)를 넘길 수 있었다. DB 용량(22MB/500MB)은
--   여유이므로 줄일 것은 응답 바이트다.
--   사용자 승인(2026-12-14): "목록은 가볍게(10KB 안쪽), 전문은 수령한 뒤 한 번만".
--
-- 바꾸는 것 (새 함수 2개만 추가, 기존 함수·테이블·컬럼·공개 RPC 표면 변경 없음)
--   1) app_private.agent_feed_item_json(t) — 경량 한 건 투영.
--      id·title·status·kind·priority·risk·dueAt·requiredCapabilities·createdAt·
--      claimedBy·objective(payload->>'objective' 200자 컷)·slotAt(payload에 있을 때만).
--      payload·constraints·acceptance·allowed_actions·meta·reviews·dependsOn 등
--      무거운 필드는 넣지 않는다. restrictedToAdmin(A15·A19) 일감은 에이전트에게
--      objective·slotAt 도 내보내지 않는다(payload 마스킹과 같은 경계, 방어적 이중 검사).
--   2) public.v1_agent_feed(p_status text default null, p_limit int default 20) — 목록.
--      선별 규칙은 A28(D-090)과 같다: 수령 가능한 열린 일감(claim_task_eligible,
--      A26) 최대 p_limit 건 + 내 이력(claimed·submitted·waiting_*, 최근 20건
--      created_at desc) + 내 활성 임대(항상 포함, 상한 무관·중복 제거).
--      열린 일감이 목록 위, 이력이 뒤. p_status 필터·restrictedToAdmin 필터·
--      view_response 형식(json_response + tasks·count)도 A28과 같다.
--      관리자(role='admin')는 restrictedToAdmin 제외 없이 전 상태를 한 목록으로 보고,
--      이 목록도 p_limit 상한을 따른다(전체 조회는 기존 v1_list_agent_tasks·v1_list_tasks
--      그대로 — 그쪽 응답은 손대지 않는다).
--      p_limit 은 1 미만이면 VALIDATION_ERROR, 100 초과는 100으로 클램프한다.
--
-- 바꾸지 않는 것: public.v1_list_agent_tasks(웹 UI 상세 패널이 payload를 쓴다) —
--   시그니처·본문·응답 그대로. 오버로드도 만들지 않는다(기본값 추가는 PostgREST
--   호출 모호성을 만든다). v1_claim_task·v1_get_task_context·heartbeat·submit 등
--   수령·쓰기 경로, claim_task_eligible 자체도 그대로다.
--
-- 전문은 수령한 뒤 한 번만: v1_claim_task → v1_get_task_context(p_task_id, p_lease_token)
--   로 payload·constraints·acceptance를 그때 받는다.

-- ---------------------------------------------------------------------------
-- 1. 경량 한 건 투영
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_feed_item_json(t app_private.tasks)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'title', t.title,
    'status', t.status,
    'kind', t.kind,
    'priority', t.priority,
    'risk', t.risk,
    'dueAt', t.due_at,
    'requiredCapabilities', to_jsonb(t.required_capabilities),
    'createdAt', t.created_at,
    'claimedBy', t.claimed_by,
    -- 목록에는 짧은 목적만. 전체 objective·payload 는 수령 뒤 context 로 받는다.
    'objective', case
                   when app_private.viewer_is_agent()
                        and app_private.restricted_to_admin(t.payload) then null
                   else left(coalesce(t.payload ->> 'objective', ''), 200)
                 end
  )
  || case
       when t.payload ? 'slotAt'
            and not (
              app_private.viewer_is_agent()
              and app_private.restricted_to_admin(t.payload)
            )
         then jsonb_build_object('slotAt', t.payload -> 'slotAt')
       else '{}'::jsonb
     end;
$$;

revoke all on function app_private.agent_feed_item_json(app_private.tasks) from public;
revoke all on function app_private.agent_feed_item_json(app_private.tasks) from anon;
revoke all on function app_private.agent_feed_item_json(app_private.tasks) from authenticated;

comment on function app_private.agent_feed_item_json(app_private.tasks) is
  'A29 sliver of a task for agent polling: no payload, constraints, acceptance, allowed_actions or meta.';

-- ---------------------------------------------------------------------------
-- 2. 공개 목록 RPC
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
declare
  v_entity app_private.entities;
  v_tasks jsonb;
  v_limit integer;
  v_statuses text[] := array[
    'waiting_dependency', 'waiting_approval',
    'open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed'
  ];
begin
  v_entity := app_private.current_entity();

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

revoke all on function public.v1_agent_feed(text, integer) from public;
revoke all on function public.v1_agent_feed(text, integer) from anon;
grant execute on function public.v1_agent_feed(text, integer) to authenticated;

comment on function public.v1_agent_feed(text, integer) is
  'A29 lightweight agent feed: slim tasks only (no payload). Full context after claim via v1_get_task_context.';
