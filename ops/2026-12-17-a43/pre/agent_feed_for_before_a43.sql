CREATE OR REPLACE FUNCTION app_private.agent_feed_for(p_entity app_private.entities, p_status text DEFAULT NULL::text, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities := p_entity;
  v_tasks jsonb;
  v_limit integer;
  v_statuses text[] := array[
    'waiting_dependency', 'waiting_approval',
    'open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled', 'failed'
  ];
begin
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
$function$
