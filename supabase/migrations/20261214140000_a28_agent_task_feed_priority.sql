-- A28 — /agent 목록에서 새로 열린 일감이 자기 제출 이력에 밀려 잘리지 않는다 (D-090)
--
-- 사고(2026-12-14): 정형돈(jhd)의 /agent 목록에 오늘 10:00~20:00 열린 수집 일감이
--   보이지 않았다. 운영 DB 실측: v1_list_agent_tasks(null) 이 50건(제출 31 + 열린 19)
--   만 돌려주고, 정렬이 priority desc, created_at asc 라서 12/13~14 에 제출한 자기
--   일감 31건(우선순위 40)이 상한 50을 거의 다 채웠다. 14:45 이후 슬롯 21건은 목록
--   뒤에서 잘려 나갔다(수령 자격 자체는 claim_task_eligible = true 로 정상).
--   A27(D-089)은 '이미 잡은' 활성 임대만 상한 밖에서 포함했고, 아직 잡지 않은
--   열린 일감은 여전히 이력과 같은 50건 상한·같은 정렬을 나눠 썼다.
--
-- 바꾸는 것 (함수 1개 정의만, 새 테이블·컬럼·공개 RPC 표면 변경 없음)
--   public.v1_list_agent_tasks — role='agent' 의 목록을 두 집합으로 나눠 합친다.
--     · open_feed   : 지금 수령할 수 있는 열린 일감(status='open' +
--                     claim_task_eligible, A26 유지) 최대 50건,
--                     정렬 priority desc, created_at asc — 수령 우선순위 그대로.
--     · history_feed: 내가 가져갔거나(claimed) 내가 냈거나(submitted) 내가 만든
--                     대기(waiting_dependency·waiting_approval) 일감 중 최근 20건,
--                     정렬 created_at desc — 오래된 이력이 목록을 밀어내지 않는다.
--     · active_lease: A27 그대로, 내 활성 임대(claimed + locked_until > now())는
--                     상한과 무관하게 항상 포함(중복 제거).
--     최종 순서는 open_feed 먼저(priority desc, created_at asc), 그다음 이력
--     (created_at desc) — 화면 맨 위에 항상 지금 받을 수 있는 일감이 온다.
--     count 는 실제 반환 건수(최대 50 + 20 + 임대).
--   role='admin' 은 A27 정의 그대로 둔다(전 상태를 한 목록으로 priority desc,
--   created_at asc, limit 50 + 본인 활성 임대 강제 포함). 관리자 화면은 에이전트
--   대기열이 아니라 전체 현황이라 같은 상한 정책을 바꾸지 않는다.
--   status 필터(p_status)는 두 집합 모두에 그대로 적용한다. 'open' 조회는 열린
--   일감만, 'done' 같은 이력 조회는 내 이력에서만 나온다.
--   restrictedToAdmin(A15·A19) 필터는 세 집합 모두에 그대로 적용해 관리자 전용
--   일감이 에이전트에게 새지 않는다. 재정의 함수의 search_path 는 AGENTS.md §4 에
--   맞춰 빈 값('')으로 고정한다.
--
-- 바꾸지 않는 것: claim_task_eligible 자체, v1_claim_task·v1_claim_next_task·heartbeat·
--   submit·report_task_failure 등 수령·쓰기 경로, 관리자 전체 일감 조회(v1_list_tasks,
--   /agent 관리자 목록), 응답 모양(json_response + tasks·count).

create or replace function public.v1_list_agent_tasks(p_status text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_open jsonb;
  v_history jsonb;
  v_tasks jsonb;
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

  if v_entity.role = 'admin' then
    -- 관리자 목록: A27 정의 그대로(전 상태 한 목록, priority desc, created_at asc, 50건)
    --   + A27 의 활성 임대 강제 포함도 관리자에게 그대로 남긴다. 관리자가 낮은
    --   우선순위 일감을 잡아 두면 목록 새로고침(F5) 뒤 자동 복원이 그 일감을 찾는다.
    with visible as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
       order by tk.priority desc, tk.created_at asc
       limit 50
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
               app_private.task_brief_json(t)
               order by t.priority desc, t.created_at asc
             ),
             '[]'::jsonb
           )
      into v_open
      from merged t;

    v_tasks := v_open;
  else
    -- 에이전트 목록: '지금 받을 수 있는 열린 일감'과 '내 이력'을 서로 다른 상한으로
    --   나눠 담는다. 이력이 쌓여도 열린 일감이 잘리지 않는다.
    with open_feed as (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
         and tk.status = 'open'
         and not app_private.restricted_to_admin(tk.payload)
         and app_private.claim_task_eligible(v_entity, tk)
       order by tk.priority desc, tk.created_at asc
       limit 50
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
                   app_private.task_brief_json(t)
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
                   app_private.task_brief_json(t)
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

revoke all on function public.v1_list_agent_tasks(text) from public;
revoke all on function public.v1_list_agent_tasks(text) from anon;
grant execute on function public.v1_list_agent_tasks(text) to authenticated;
