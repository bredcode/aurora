CREATE OR REPLACE FUNCTION public.v1_list_reports(p_kind text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_task_id uuid DEFAULT NULL::uuid, p_thread_id uuid DEFAULT NULL::uuid, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_query text DEFAULT NULL::text, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
