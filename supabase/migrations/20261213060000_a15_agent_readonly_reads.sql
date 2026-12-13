-- A15: agent 역할의 읽기 전용 조회 — 보고서·스레드·일감 현황 (§12.1 /reports·/chat·/tasks)
--
-- 요구사항(EXECUTE 1500ccb0): AI 인력(agent 역할, 14대)이 앞 단계 결과 보고서·통합 채팅
-- 스레드·전체 일감의 진행/완료 현황을 **읽기 전용**으로 조회할 수 있게 한다. 지금은
-- v1_list_reports·v1_get_report·v1_list_threads·v1_list_tasks 가 role <> 'admin' 이면
-- FORBIDDEN 을 돌려줘 부이→키링→장도연 인계 내역과 누가 어떤 일감을 점유 중인지
-- 에이전트가 확인할 수 없다.
--
-- 이 마이그레이션이 바꾸는 것 (읽기 4종만):
--   1. 위 4개 RPC 의 역할 판정을 `role <> 'admin'` 에서 `role not in ('admin','agent')` 로 넓힌다.
--      응답 필드·필터·정렬·페이지 계산은 그대로다(P6 정의를 그대로 옮기고 판정과 아래 필터만 바꿨다).
--   2. 보고서·일감 payload 에 `restrictedToAdmin: true` 표식이 있으면 agent 응답에서 제외한다
--      (v1_list_reports 의 count·목록, v1_get_report 는 NOT_FOUND 로 존재도 숨김,
--      v1_list_tasks 의 count·목록). 표식이 없는 기존 보고서·일감은 팀 공개로 본다.
--      v1_list_threads 의 messageCount·lastMessageAt·lastMessage 도 같은 기준으로 거른다.
--   3. R1: 그 표식이 **중첩된 경로**로도 새지 않게 한다(리뷰 지적 — restricted 항목의 간접 노출).
--      직접 항목만 거르면 연결된 restricted 보고서·일감의 제목·요약·시각이 다시 보인다.
--      · v1_get_report: revisions(수정본 summary·작성자·시각)·answers(원본 summary)·taskDetail,
--        report_json 의 연결 일감(task.title)을 restricted 면 agent 응답에서 뺀다(answers 는 null).
--      · v1_list_reports: report_json 의 연결 일감(task.title)도 같은 기준으로 가린다.
--      · v1_list_tasks: dependsOn(선행 일감 제목·상태)과 waitingOn 집계에서 restricted 일감을 뺀다.
--      · v1_list_threads: rootTask(제목·상태)·openTasks 집계·정렬용 lastMessageAt 에서 restricted 일감·보고서를 뺀다.
--      · v1_list_thread_messages: 메시지 본문에 restrictedToAdmin 표식이 있으면 agent 에게서 뺀다.
--      · v1_list_agent_tasks(기존 agent 업무 피드): restricted 일감은 agent 목록에 올리지 않는다.
--
-- 바꾸지 않는 것 (계속 admin 전용):
--   설정(v1_get_settings, v1_set_notification_preferences), 승인·검수(v1_decide_approval,
--   v1_review_task), 취소(v1_cancel_task), 바인딩·앱(v1_register_app_binding,
--   v1_observe_binding_availability, v1_list_bindings), 스모크·레거시 생성(v1_create_smoke_task,
--   v1_import_legacy_batch), 운영·백업·보존·비상정지(v1_get_ops_summary, v1_list_backup_manifests,
--   v1_record_backup_manifest, v1_apply_retention_policy, v1_emergency_stop,
--   v1_clear_emergency_stop), 학습 제안 평가·승격·롤백, 이관 컷오버 승인·롤백.
--   채팅 메시지 본문(v1_list_thread_messages)은 기존 thread_visible 판정을 그대로 쓰되, 본문에
--   restrictedToAdmin 표식이 있는 메시지는 agent 에게서 거른다 — 대화 목록은 보이지만 본문은
--   그 대화에 관계된 실행자(작성자·수령·배정·원 개설)와 관리자만 읽는다.
--   claim·heartbeat·submit·report_task_failure·풀 라우팅 동작도 그대로다(v1_list_agent_tasks 는
--   restricted 일감만 agent 피드에서 빼고 나머지 필터·정렬은 그대로다).
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다. 호스팅 DB에는
-- 적용하지 않는다(적용은 머지 후 별도 운영 절차).

-- R1: restrictedToAdmin 표식을 한 곳에서 판정한다. 보고서 body·일감 payload·메시지 body 어디에
-- 있든 같은 기준(`= true`)으로 본다. 값이 없거나 다른 값이면 팀 공개로 본다.
create or replace function app_private.restricted_to_admin(p_payload jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_payload -> 'restrictedToAdmin', 'false'::jsonb) = 'true'::jsonb;
$$;

revoke all on function app_private.restricted_to_admin(jsonb) from public;
revoke all on function app_private.restricted_to_admin(jsonb) from anon;
revoke all on function app_private.restricted_to_admin(jsonb) from authenticated;

create or replace function public.v1_list_reports(
  p_kind text default null,
  p_status text default null,
  p_task_id uuid default null,
  p_thread_id uuid default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_query text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 읽을 수 있다. 쓰기는 여전히 관리자 전용이다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 목록은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if v_kind is not null and v_kind not in (
    'result', 'checkpoint_summary', 'verification', 'rebuttal', 'correction',
    'briefing', 'message', 'finding', 'notification', 'evaluation'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 보고서 종류입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if v_status is not null and v_status not in (
    'draft', 'submitted', 'verified', 'disputed', 'superseded', 'archived'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 보고서 상태입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  if p_from is not null and p_to is not null and p_to <= p_from then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기간의 끝은 시작보다 뒤여야 합니다.',
      jsonb_build_object('field', 'p_to')
    );
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));

  select count(*)::integer into v_total
    from app_private.reports r
   where (v_kind is null or r.kind = v_kind)
     and (v_status is null or r.status = v_status)
     and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
     and (p_task_id is null or r.task_id = p_task_id)
     and (p_thread_id is null or r.thread_id = p_thread_id)
     and (p_from is null or r.created_at >= p_from)
     and (p_to is null or r.created_at < p_to)
     and (
       v_query is null
       or r.summary ilike '%' || v_query || '%'
       or coalesce(r.body ->> 'text', '') ilike '%' || v_query || '%'
       or coalesce(r.body ->> 'markdown', '') ilike '%' || v_query || '%'
     );

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.report_json(r) || case
               -- R1: 연결 일감이 restricted 면 보고서 목록에서 그 일감 제목도 보이지 않게 한다.
               when v_entity.role <> 'admin' and exists (
                 select 1 from app_private.tasks t
                  where t.id = r.task_id and app_private.restricted_to_admin(t.payload)
               ) then jsonb_build_object('task', null)
               else '{}'::jsonb
             end as item, r.created_at
        from app_private.reports r
       where (v_kind is null or r.kind = v_kind)
         and (v_status is null or r.status = v_status)
         and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
         and (p_task_id is null or r.task_id = p_task_id)
         and (p_thread_id is null or r.thread_id = p_thread_id)
         and (p_from is null or r.created_at >= p_from)
         and (p_to is null or r.created_at < p_to)
         and (
           v_query is null
           or r.summary ilike '%' || v_query || '%'
           or coalesce(r.body ->> 'text', '') ilike '%' || v_query || '%'
           or coalesce(r.body ->> 'markdown', '') ilike '%' || v_query || '%'
         )
       order by r.created_at desc
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'reports', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end,
      'filters', jsonb_build_object(
        'kind', v_kind, 'status', v_status, 'taskId', p_task_id,
        'threadId', p_thread_id, 'from', p_from, 'to', p_to, 'query', v_query
      )
    )
  );
end;
$$;

create or replace function public.v1_get_report(p_report_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_report app_private.reports;
  v_task app_private.tasks;
  v_task_restricted boolean := false;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 원본을 읽을 수 있다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 원본은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if p_report_id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '보고서 ID가 필요합니다.',
      jsonb_build_object('field', 'p_report_id')
    );
  end if;

  select * into v_report from app_private.reports where id = p_report_id;

  if v_report.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  -- A15: restrictedToAdmin 표식이 있는 보고서는 agent 에게 존재 자체를 알리지 않는다.
  if v_entity.role <> 'admin'
     and coalesce(v_report.body -> 'restrictedToAdmin', 'false'::jsonb) = 'true'::jsonb then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  if v_report.task_id is not null then
    select * into v_task from app_private.tasks where id = v_report.task_id;
    v_task_restricted := v_task.id is not null and app_private.restricted_to_admin(v_task.payload);
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      -- R1: report_json 이 붙이는 연결 일감(task.title)도 restricted 면 가린다.
      'report', (app_private.report_json(v_report) || case
                   when v_entity.role <> 'admin' and v_task_restricted
                     then jsonb_build_object('task', null)
                   else '{}'::jsonb
                 end) || jsonb_build_object(
        'body', v_report.body,
        'evidence', v_report.evidence,
        'metadata', v_report.metadata
      ),
      -- R1: 연결 일감이 restricted 면 agent 에게는 상세 자체를 주지 않는다(제목·목표·상태 포함).
      'taskDetail', case
        when v_task.id is null or (v_entity.role <> 'admin' and v_task_restricted) then null
        else jsonb_build_object(
          'id', v_task.id,
          'title', v_task.title,
          'objective', v_task.objective,
          'status', v_task.status,
          'kind', v_task.kind,
          'risk', v_task.risk,
          'verificationLevel', v_task.verification_level,
          'verificationLevelLabel', app_private.verified_level_label(v_task.verification_level),
          'verificationRound', v_task.verification_round
        )
      end,
      -- R1: restricted 수정본은 agent 에게서 뺀다(목록 자체에서도 존재를 숨긴다).
      'revisions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'kind', x.kind, 'summary', x.summary,
                 'authorName', (select e.name from app_private.entities e where e.id = x.author_entity_id),
                 'createdAt', x.created_at
               ) order by x.created_at asc)
          from app_private.reports x
         where x.revision_of = v_report.id
           and (v_entity.role = 'admin' or not app_private.restricted_to_admin(x.body))
      ), '[]'::jsonb),
      -- R1: 원본이 restricted 면 agent 에게는 답변 요약도 주지 않는다.
      'answers', case
        when v_report.revision_of is null then null
        else (
          select jsonb_build_object('id', p.id, 'kind', p.kind, 'summary', p.summary, 'createdAt', p.created_at)
            from app_private.reports p
           where p.id = v_report.revision_of
             and (v_entity.role = 'admin' or not app_private.restricted_to_admin(p.body))
        )
      end
    )
  );
end;
$$;

create or replace function public.v1_list_tasks(
  p_status text default null,
  p_kind text default null,
  p_ready_only boolean default false,
  p_query text default null,
  p_thread_id uuid default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 대기열 현황을 읽을 수 있다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '업무 대기열은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if v_status is not null and v_status not in (
    'waiting_dependency', 'waiting_approval', 'open', 'claimed', 'submitted',
    'done', 'blocked', 'cancelled', 'failed'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 업무 상태입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  if v_kind is not null and v_kind not in (
    'PLAN', 'EXECUTE', 'VERIFY', 'SYNTHESIZE', 'MAINTENANCE', 'SMOKE'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 업무 종류입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));

  select count(*)::integer into v_total
    from app_private.tasks t
   where (v_status is null or t.status = v_status)
     and (v_kind is null or t.kind = v_kind)
     and (v_entity.role = 'admin' or coalesce(t.payload -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
     and (p_thread_id is null or t.thread_id = p_thread_id)
     and (
       v_query is null
       or t.title ilike '%' || v_query || '%'
       or coalesce(t.objective, '') ilike '%' || v_query || '%'
     )
     and (
       not coalesce(p_ready_only, false)
       or (t.status = 'open' and not exists (
             select 1 from app_private.tasks d
              where d.id = any (t.depends_on) and d.status <> 'done'
           ))
     );

  select coalesce(jsonb_agg(item order by status_rank, priority desc, created_at asc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.admin_task_json(t) || case
               -- R1: 선행 일감(dependsOn)에 restricted 가 섞이면 agent 에게는 그 제목·상태와 집계를 숨긴다.
               when v_entity.role <> 'admin' then jsonb_build_object(
                 'dependsOn', coalesce((
                   select jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'status', d.status)
                                    order by d.created_at asc)
                     from app_private.tasks d
                    where d.id = any (t.depends_on)
                      and not app_private.restricted_to_admin(d.payload)
                 ), '[]'::jsonb),
                 'waitingOn', (
                   select count(*)::integer
                     from app_private.tasks d
                    where d.id = any (t.depends_on)
                      and d.status <> 'done'
                      and not app_private.restricted_to_admin(d.payload)
                 )
               )
               else '{}'::jsonb
             end as item,
             case t.status
               when 'waiting_approval' then 0
               when 'failed' then 1
               when 'blocked' then 2
               when 'open' then 3
               when 'claimed' then 4
               when 'submitted' then 5
               when 'waiting_dependency' then 6
               when 'done' then 7
               else 8
             end as status_rank,
             t.priority,
             t.created_at
        from app_private.tasks t
       where (v_status is null or t.status = v_status)
         and (v_kind is null or t.kind = v_kind)
         and (v_entity.role = 'admin' or coalesce(t.payload -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
         and (p_thread_id is null or t.thread_id = p_thread_id)
         and (
           v_query is null
           or t.title ilike '%' || v_query || '%'
           or coalesce(t.objective, '') ilike '%' || v_query || '%'
         )
         and (
           not coalesce(p_ready_only, false)
           or (t.status = 'open' and not exists (
                 select 1 from app_private.tasks d
                  where d.id = any (t.depends_on) and d.status <> 'done'
               ))
         )
       order by status_rank, t.priority desc, t.created_at asc
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'tasks', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end
    )
  );
end;
$$;

create or replace function public.v1_list_threads(
  p_query text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 대화 목록을 읽을 수 있다.
  -- 메시지 본문은 v1_list_thread_messages 가 thread_visible 로 따로 판정한다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '통합 채팅은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));

  select count(*)::integer into v_total
    from app_private.entities e
   where e.kind = 'thread'
     and e.status <> 'archived'
     and (v_query is null or e.name ilike '%' || v_query || '%');

  select coalesce(jsonb_agg(item order by last_message_at desc nulls last, created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select jsonb_build_object(
               'id', e.id,
               'title', e.name,
               'status', e.status,
               'workspaceId', e.meta ->> 'workspaceId',
               'createdAt', e.created_at,
               'messageCount', (
                 select count(*)::integer from app_private.reports r where r.thread_id = e.id and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
               ),
               'lastMessageAt', (
                 select max(r.created_at) from app_private.reports r where r.thread_id = e.id and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
               ),
               'lastMessage', (
                 select left(r.summary, 200)
                   from app_private.reports r
                  where r.thread_id = e.id
                    and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
                  order by r.created_at desc
                  limit 1
               ),
               'openTasks', (
                 select count(*)::integer from app_private.tasks t
                  where t.thread_id = e.id
                    and t.status not in ('done', 'cancelled', 'failed')
                    and (v_entity.role = 'admin' or not app_private.restricted_to_admin(t.payload))
               ),
               'rootTask', (
                 select jsonb_build_object('id', t.id, 'title', t.title, 'status', t.status)
                   from app_private.tasks t
                  where t.thread_id = e.id
                    and (v_entity.role = 'admin' or not app_private.restricted_to_admin(t.payload))
                  order by t.created_at asc
                  limit 1
               )
             ) as item,
             -- R1: 정렬 기준 시각도 restricted 보고서를 빼고 계산해 존재·시각이 새지 않게 한다.
             (
               select max(r.created_at) from app_private.reports r
                where r.thread_id = e.id
                  and (v_entity.role = 'admin' or not app_private.restricted_to_admin(r.body))
             ) as last_message_at,
             e.created_at
        from app_private.entities e
       where e.kind = 'thread'
         and e.status <> 'archived'
         and (v_query is null or e.name ilike '%' || v_query || '%')
       order by last_message_at desc nulls last, e.created_at desc
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'threads', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end
    )
  );
end;
$$;

-- R1: 메시지 본문도 restrictedToAdmin 표식을 지킨다. 기존 A04 정의는 thread_visible 만 보았기
-- 때문에, 대화를 볼 수 있는 agent 가 그 안의 관리자 전용 메시지 본문까지 읽을 수 있었다.
-- 판정·응답 필드·정렬·limit 은 그대로 두고, non-admin 에서 restricted 메시지만 뺀다.
create or replace function public.v1_list_thread_messages(
  p_thread_id uuid,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_thread app_private.entities;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_messages jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_thread_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '대화 ID가 필요합니다.',
      jsonb_build_object('field', 'p_thread_id')
    );
  end if;

  select e.* into v_thread from app_private.entities e
   where e.id = p_thread_id and e.kind = 'thread';

  if v_thread.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 대화를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_thread_id')
    );
  end if;

  if not app_private.thread_visible(v_entity, v_thread.id) then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '이 대화를 읽을 권한이 없습니다.',
      jsonb_build_object('reason', 'THREAD_NOT_VISIBLE')
    );
  end if;

  select coalesce(jsonb_agg(m.message order by m.created_at asc), '[]'::jsonb)
    into v_messages
    from (
      select case when r.kind = 'result' then app_private.message_json(r) ||
          jsonb_build_object('threadId', v_thread.id, 'text', coalesce(r.body ->> 'body', r.summary))
        else app_private.message_json(r) end as message, r.created_at
        from app_private.reports r
        left join app_private.tasks t on t.id = r.task_id
       where ((r.thread_id = v_thread.id and r.kind in ('message', 'rebuttal', 'correction', 'verification'))
          or (v_entity.role = 'admin' and t.thread_id = v_thread.id and t.kind = 'SYNTHESIZE'
              and t.status = 'done' and r.kind = 'result' and r.status in ('submitted','verified')
              and r.id = (select latest.id from app_private.reports latest where latest.task_id=t.id
                  and latest.kind='result' order by latest.created_at desc, latest.id desc limit 1)))
         and (v_entity.role = 'admin' or not app_private.restricted_to_admin(r.body))
       order by r.created_at desc
       limit v_limit
    ) m;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'thread', app_private.thread_json(v_thread),
      'messages', v_messages,
      'count', jsonb_array_length(v_messages)
    )
  );
end;
$$;

-- R1: 기존 agent 업무 피드(v1_list_agent_tasks)도 restrictedToAdmin 일감을 올리지 않는다.
-- 받을 수 있는 일감 판정·정렬·limit 은 그대로 두고, non-admin 에게 restricted 행만 뺀다.
create or replace function public.v1_list_agent_tasks(p_status text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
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
             tk.status = 'open'
             and (tk.assigned_to is null or tk.assigned_to = v_entity.id)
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

-- R2: 임대 문맥(v1_get_task_context, A03)도 같은 기준을 지킨다. 이 함수는 에이전트가
-- 임대한 업무의 depends_on 선행 결과 원문을 요약·본문·시각까지 붙여 주는데, 그 선행이
-- restrictedToAdmin 이면 agent 에게 관리자 전용 결과가 그대로 나갔다(간접 경로).
-- 판정·예산·필드·정렬은 그대로 두고 non-admin 에서 restricted 선행만 뺀다.
create or replace function public.v1_get_task_context(p_task_id uuid, p_lease_token uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities;
  v_task app_private.tasks;
  v_record record;
  v_item jsonb;
  v_used integer := 0;
  v_budget integer := 12288;
  v_memory jsonb := '[]'::jsonb;
  v_predecessors jsonb := '[]'::jsonb;
  v_truncated boolean := false;
begin
  v_actor := app_private.current_entity();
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
revoke all on function public.v1_get_task_context(uuid,uuid) from public,anon,authenticated;
grant execute on function public.v1_get_task_context(uuid,uuid) to authenticated;
