-- A26 — 에이전트 업무 피드에서 '수령할 수 없는' 열린 일감을 숨긴다 (D-088)
--
-- 사고(2026-12-14): 잡스(js)가 5분 폴링마다 v1_list_agent_tasks 로 열린 일감을 받아
--   수령을 시도했는데, 그중 PR #715·#717·#718 리뷰 일감은 자기가 코딩한 PR 이라
--   A21 교차검증에서 수령 단계(v1_claim_task)가 FORBIDDEN 으로 거절했다. 목록은
--   '보일 수 있는 일감'을 보여 주고 수령은 '가져갈 수 있는 일감'만 허용해, 두 판정이
--   어긋난 탓에 같은 시도가 반복됐다. 에이전트는 자기 쪽 폴링 지시에서 PR 번호를
--   하나씩 빼 달라고 요청할 수밖에 없었다(운영 DB 실측: 목록에 남아 있음).
--
-- 바꾸는 것 (함수 1개 정의만, 새 테이블·컬럼·공개 RPC 표면 변경 없음)
--   public.v1_list_agent_tasks — 열린 일감(open) 분기를 관리자와 에이전트로 나눈다.
--     · role='admin'  : 기존 그대로(모든 열린 일감).
--     · role='agent'  : app_private.claim_task_eligible(v_entity, tk) 가 참인 일감만.
--       수령 판정과 목록 판정을 같은 함수 하나로 모아, 자기 리뷰 금지(교차검증)·
--       excludedAgentIds(A25 반납 제외)·역량 불일치·선행 미완료·BLOCKED 위험·
--       타인 배정 일감이 목록에 올라오지 않는다. 관리자 예외도 그 함수가 그대로 준다.
--     status 가 open 이 아닌 분기(내가 가져간 claimed·내가 낸 submitted·
--     waiting_dependency/waiting_approval)와 restrictedToAdmin 필터·정렬·50건 상한·
--     응답 모양은 바꾸지 않는다.
--   AGENTS.md §4 에 맞춰 재정의 함수의 search_path 를 빈 값('')으로 고정한다
--   (본문 객체는 모두 app_private.* 자격 이름 또는 pg_catalog 내장이다).
--
-- 바꾸지 않는 것: v1_claim_task·v1_claim_next_task·heartbeat·submit·report_task_failure
--   등 수령·쓰기 경로와 claim_task_eligible 자체, 관리자 전체 일감 조회(v1_list_tasks),
--   화면(/agent)의 표시 규칙. 화면 숨김은 권한이 아니므로 최종 판정은 여전히 수령 함수가 한다.
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다.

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

  select coalesce(
           jsonb_agg(
             app_private.task_brief_json(t)
             order by t.priority desc, t.created_at asc
           ),
           '[]'::jsonb
         )
    into v_tasks
    from (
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
     ) t;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object('tasks', v_tasks, 'count', jsonb_array_length(v_tasks))
  );
end;
$$;
