-- A04: show only completed synthesis results in the administrator timeline.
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
       where (r.thread_id = v_thread.id and r.kind in ('message', 'rebuttal', 'correction', 'verification'))
          or (v_entity.role = 'admin' and t.thread_id = v_thread.id and t.kind = 'SYNTHESIZE'
              and t.status = 'done' and r.kind = 'result' and r.status in ('submitted','verified')
              and r.id = (select latest.id from app_private.reports latest where latest.task_id=t.id
                  and latest.kind='result' order by latest.created_at desc, latest.id desc limit 1))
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
