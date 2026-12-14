-- A27: /agent 다음 업무(pick-next) 수령 시 현재 업무·임대 토큰 미표시 수정 (D-089)
--
-- 원인: public.v1_list_agent_tasks(A15 정의, A26 개정)는 에이전트에게 보이는
-- 일감을 priority desc, created_at asc 로 정렬해 limit 50 으로 잘랐다. 에이전트
-- 이력이 50건을 넘으면 방금 pick-next 로 잡은 낮은 우선순위 일감이 목록에서
-- 빠지고, AgentPage 의 selectedTask 가 tasks 배열에서만 찾으므로 claim 응답을
-- 받아도 곧바로 이어지는 목록 새로고침에서 현재 업무·임대 토큰이 '없음'으로
-- 되돌아가 제출·실패 보고·하트비트가 막혔다(서버 임대는 claimed 로 살아 있음).
--
-- 수정(A): 기존 가시성 판정·정렬·limit 50 은 그대로 두고, 호출자 본인의
-- 활성 임대 일감(status='claimed' and claimed_by=호출자 엔티티 and
-- locked_until > now())은 잘림과 무관하게 항상 결과에 포함한다. p_status
-- 필터가 걸리면 그 필터를 존중한다(활성 임대는 'claimed' 조회와 전체 조회에만
-- 강제 포함). restrictedToAdmin 필터(A15)는 강제 포함 경로에도 그대로 적용해
-- 관리자 전용 일감이 agent 에게 새지 않는다. 응답 형태(tasks·count)와 기존
-- 호출(인자 없음·p_status)은 그대로다. count 는 강제 포함으로 51건이 될 수 있다.
-- 프론트(B)는 AgentPage 가 claim 응답의 task 를 별도 슬롯으로 유지해, 이
-- 마이그레이션이 아직 적용되지 않은 배포에서도 화면 상태가 비지 않게 한다.
--
-- A26 유지: PR #59(A26·D-088, `20261214120000_a26_agent_task_feed_eligibility.sql`)가
-- 같은 함수의 열린 일감 분기를 `app_private.claim_task_eligible(v_entity, tk)` 로
-- 좁혀 두었다(자기 리뷰 금지·A25 반납 제외·역량 불일치·선행 미완료·타인 배정·
-- BLOCKED 위험 일감 숨김, 관리자 예외 포함). 이 파일은 그 판정을 **그대로** 품고
-- `active_lease` CTE·`merged` union 만 더한다 — 목록과 수령 판정이 다시 어긋나지
-- 않도록 A26 필터를 되돌리지 않는다.
--
-- PR #59 가 A26 번호를 먼저 가져가 이 마이그레이션은 A27·D-089 로 재번호했다
-- (파일 이름 정렬상 `20261214120000` 뒤).

create or replace function public.v1_list_agent_tasks(p_status text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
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

  with visible as (
    select tk.*
      from app_private.tasks tk
     where (p_status is null or tk.status = p_status)
       and (v_entity.role = 'admin' or not app_private.restricted_to_admin(tk.payload))
       and (
         v_entity.role = 'admin'
         or tk.claimed_by = v_entity.id
         or (
           -- A26: 열린 일감은 '수령할 수 있는 것'만 보여 준다. 판정은 수령과 같은
           --   함수(claim_task_eligible) 하나로 모아, 목록에 보이지만 수령은 거절되는
           --   일감(자기 리뷰 금지·A25 제외·역량 불일치·선행 미완료 등)이 없다.
           tk.status = 'open'
           and app_private.claim_task_eligible(v_entity, tk)
         )
         or (
           tk.status = 'submitted'
           and tk.claimed_by = v_entity.id
         )
         or (
           tk.status in ('waiting_dependency', 'waiting_approval')
           and (tk.claimed_by = v_entity.id or tk.author_agent_id = v_entity.id)
         )
       )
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
       and (v_entity.role = 'admin' or not app_private.restricted_to_admin(tk.payload))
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
    into v_tasks
    from merged t;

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
