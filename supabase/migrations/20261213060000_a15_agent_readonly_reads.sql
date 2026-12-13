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
--
-- 바꾸지 않는 것 (계속 admin 전용):
--   설정(v1_get_settings, v1_set_notification_preferences), 승인·검수(v1_decide_approval,
--   v1_review_task), 취소(v1_cancel_task), 바인딩·앱(v1_register_app_binding,
--   v1_observe_binding_availability, v1_list_bindings), 스모크·레거시 생성(v1_create_smoke_task,
--   v1_import_legacy_batch), 운영·백업·보존·비상정지(v1_get_ops_summary, v1_list_backup_manifests,
--   v1_record_backup_manifest, v1_apply_retention_policy, v1_emergency_stop,
--   v1_clear_emergency_stop), 학습 제안 평가·승격·롤백, 이관 컷오버 승인·롤백.
--   채팅 메시지 본문(v1_list_thread_messages)은 기존 thread_visible 판정을 그대로 쓴다 —
--   대화 목록은 보이지만 본문은 그 대화에 관계된 실행자(작성자·수령·배정·원 개설)와 관리자만 읽는다.
--   v1_list_agent_tasks·claim·heartbeat·submit·report_task_failure·풀 라우팅 동작도 그대로다.
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다. 호스팅 DB에는
-- 적용하지 않는다(적용은 머지 후 별도 운영 절차).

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
      select app_private.report_json(r) as item, r.created_at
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
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'report', app_private.report_json(v_report) || jsonb_build_object(
        'body', v_report.body,
        'evidence', v_report.evidence,
        'metadata', v_report.metadata
      ),
      'taskDetail', case
        when v_task.id is null then null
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
      'revisions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'kind', x.kind, 'summary', x.summary,
                 'authorName', (select e.name from app_private.entities e where e.id = x.author_entity_id),
                 'createdAt', x.created_at
               ) order by x.created_at asc)
          from app_private.reports x
         where x.revision_of = v_report.id
      ), '[]'::jsonb),
      'answers', case
        when v_report.revision_of is null then null
        else (
          select jsonb_build_object('id', p.id, 'kind', p.kind, 'summary', p.summary, 'createdAt', p.created_at)
            from app_private.reports p
           where p.id = v_report.revision_of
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
      select app_private.admin_task_json(t) as item,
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
               ),
               'rootTask', (
                 select jsonb_build_object('id', t.id, 'title', t.title, 'status', t.status)
                   from app_private.tasks t
                  where t.thread_id = e.id
                  order by t.created_at asc
                  limit 1
               )
             ) as item,
             (select max(r.created_at) from app_private.reports r where r.thread_id = e.id) as last_message_at,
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
