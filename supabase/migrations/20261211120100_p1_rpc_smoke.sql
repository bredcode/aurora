-- AURORA — P1 RPC layer (MASTER_SPEC.md §6.1, §11)
--
-- The browser never touches `app_private` tables. Every read and every state
-- change goes through one of these versioned functions, which:
--   * are SECURITY DEFINER with a fixed `search_path` and schema-qualified names,
--   * resolve the caller from `auth.uid()` only (never from a client argument),
--   * enforce the allowed transition for the current status and the claimant,
--   * write the matching `app_private.events` row in the same transaction,
--   * answer with `{ok, code, message, data, requestId}` and never leak SQL text.
--
-- execute is revoked from PUBLIC/anon and granted to authenticated only.

begin;

-- ---------------------------------------------------------------------------
-- Response envelope (MASTER_SPEC.md §6.1)
-- ---------------------------------------------------------------------------
create or replace function app_private.json_response(
  p_ok boolean,
  p_code text,
  p_message text,
  p_data jsonb default null
)
returns jsonb
language sql
set search_path = public
as $$
  select jsonb_build_object(
    'ok', p_ok,
    'code', p_code,
    'message', p_message,
    'data', coalesce(p_data, '{}'::jsonb),
    'requestId', gen_random_uuid()
  );
$$;

-- ---------------------------------------------------------------------------
-- Caller identity: the single place auth.uid() becomes an entity.
-- ---------------------------------------------------------------------------
create or replace function app_private.current_entity()
returns app_private.entities
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_entity app_private.entities;
begin
  if v_uid is null then
    return null;
  end if;

  select e.*
    into v_entity
    from app_private.entities e
   where e.auth_user_id = v_uid
     and e.status = 'active';

  return v_entity;
end;
$$;

-- ---------------------------------------------------------------------------
-- Task projection: only fields the worker page needs. Payload stays bounded
-- by the table constraint.
-- ---------------------------------------------------------------------------
create or replace function app_private.task_json(t app_private.tasks)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', t.id,
    'title', t.title,
    'kind', t.kind,
    'status', t.status,
    'priority', t.priority,
    'claimedBy', t.claimed_by,
    'assignedTo', t.assigned_to,
    'lockedUntil', t.locked_until,
    'dueAt', t.due_at,
    'payload', t.payload,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

-- ---------------------------------------------------------------------------
-- v1_whoami() — entity and role behind the current Auth session
-- ---------------------------------------------------------------------------
create or replace function public.v1_whoami()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
begin
  if auth.uid() is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '이 계정에 연결된 AURORA 엔티티가 없습니다. 관리자가 entities 행을 연결해야 합니다.'
    );
  end if;

  return app_private.json_response(
    true,
    'OK',
    'OK',
    jsonb_build_object(
      'entity', jsonb_build_object(
        'id', v_entity.id,
        'role', v_entity.role,
        'kind', v_entity.kind,
        'name', v_entity.name,
        'handle', v_entity.handle,
        'status', v_entity.status
      )
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- v1_list_agent_tasks(p_status) — tasks the caller may see
--   admin : every task
--   agent : open tasks (unassigned or assigned to me) + tasks I claimed
-- ---------------------------------------------------------------------------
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
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 작업 목록을 조회할 수 없습니다.');
  end if;

  if p_status is not null
     and p_status not in ('open', 'claimed', 'submitted', 'done', 'blocked', 'cancelled') then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '알 수 없는 상태 값입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  select coalesce(
           jsonb_agg(
             app_private.task_json(t)
             order by t.priority desc, t.created_at asc
           ),
           '[]'::jsonb
         )
    into v_tasks
    from (
      select tk.*
        from app_private.tasks tk
       where (p_status is null or tk.status = p_status)
         and (
           v_entity.role = 'admin'
           or tk.claimed_by = v_entity.id
           or (
             tk.status = 'open'
             and (tk.assigned_to is null or tk.assigned_to = v_entity.id)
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

-- ---------------------------------------------------------------------------
-- v1_claim_task(p_task_id) — atomic open -> claimed
--   * one valid lease per executor: a second claim returns ACTIVE_LEASE_EXISTS
--   * `status = 'open'` in the UPDATE predicate is the atomic gate, so two
--     concurrent claims cannot both win
-- ---------------------------------------------------------------------------
create or replace function public.v1_claim_task(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_task app_private.tasks;
  v_existing app_private.tasks;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 작업을 가져올 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  -- Re-entry: an executor with a live lease must not hold two tasks at once.
  select tk.*
    into v_existing
    from app_private.tasks tk
   where tk.claimed_by = v_entity.id
     and tk.status = 'claimed'
     and tk.locked_until > now()
   order by tk.locked_until desc
   limit 1;

  if v_existing.id is not null then
    if v_existing.id = p_task_id then
      return app_private.json_response(
        true,
        'OK',
        '이미 가져간 작업입니다. 같은 임대를 이어서 씁니다.',
        jsonb_build_object(
          'task', app_private.task_json(v_existing),
          'leaseExpiresAt', v_existing.locked_until,
          'reconnected', true
        )
      );
    end if;

    return app_private.json_response(
      false,
      'ACTIVE_LEASE_EXISTS',
      '이미 가져간 작업이 있습니다. 그 작업을 제출하거나 임대가 끝난 뒤 다시 시도하세요.',
      jsonb_build_object(
        'task', app_private.task_json(v_existing),
        'leaseExpiresAt', v_existing.locked_until
      )
    );
  end if;

  update app_private.tasks tk
     set status = 'claimed',
         claimed_by = v_entity.id,
         assigned_to = coalesce(tk.assigned_to, v_entity.id),
         locked_until = now() + interval '20 minutes',
         version = tk.version + 1
   where tk.id = p_task_id
     and tk.status = 'open'
     and (tk.assigned_to is null or tk.assigned_to = v_entity.id or v_entity.role = 'admin')
  returning * into v_task;

  if not found then
    select tk.* into v_existing from app_private.tasks tk where tk.id = p_task_id;

    if v_existing.id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    end if;

    if v_existing.status <> 'open' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '이미 다른 실행자가 가져갔거나 종료된 업무입니다.',
        jsonb_build_object(
          'reason', 'TASK_NOT_OPEN',
          'task', app_private.task_json(v_existing)
        )
      );
    end if;

    return app_private.json_response(
      false,
      'FORBIDDEN',
      '다른 실행자에게 배정된 업무입니다.',
      jsonb_build_object('reason', 'TASK_NOT_ASSIGNED')
    );
  end if;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    v_entity.id,
    'task.claimed',
    'task',
    v_task.id,
    jsonb_build_object(
      'leaseExpiresAt', v_task.locked_until,
      'version', v_task.version
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '업무를 가져왔습니다.',
    jsonb_build_object(
      'task', app_private.task_json(v_task),
      'leaseExpiresAt', v_task.locked_until,
      'reconnected', false
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- v1_submit_task_result(p_task_id, p_summary, p_result)
--   * only the claimant (or an admin) may submit
--   * claimed -> submitted, one report per task; a second submit conflicts
--   * the row is locked FOR UPDATE so the status check and insert/update are
--     one atomic step
-- ---------------------------------------------------------------------------
create or replace function public.v1_submit_task_result(
  p_task_id uuid,
  p_summary text,
  p_result jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_task app_private.tasks;
  v_report_id uuid;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 결과를 제출할 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if p_summary is null
     or character_length(btrim(p_summary)) = 0
     or character_length(p_summary) > 4000 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '요약은 1자 이상 4000자 이하여야 합니다.',
      jsonb_build_object('field', 'p_summary')
    );
  end if;

  if p_result is null or jsonb_typeof(p_result) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결과 본문은 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_result')
    );
  end if;

  if pg_column_size(p_result) > 131072 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '결과 본문이 128KiB를 넘습니다. 큰 자료는 요약과 링크로 대신하세요.',
      jsonb_build_object('field', 'p_result', 'reason', 'RESULT_TOO_LARGE')
    );
  end if;

  select tk.*
    into v_task
    from app_private.tasks tk
   where tk.id = p_task_id
     for update;

  if not found then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_entity.role <> 'admin' and v_task.claimed_by is distinct from v_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
  end if;

  if v_task.status in ('submitted', 'done') then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 제출된 업무입니다. 정정은 새 보고서로 남깁니다.',
      jsonb_build_object('reason', 'ALREADY_SUBMITTED', 'task', app_private.task_json(v_task))
    );
  end if;

  if v_task.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'task', app_private.task_json(v_task))
    );
  end if;

  if v_entity.role <> 'admin'
     and v_task.locked_until is not null
     and v_task.locked_until < now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
      jsonb_build_object('reason', 'LEASE_EXPIRED', 'leaseExpiresAt', v_task.locked_until)
    );
  end if;

  insert into app_private.reports (task_id, author_entity_id, kind, status, summary, body)
  values (v_task.id, v_entity.id, 'result', 'submitted', btrim(p_summary), p_result)
  returning id into v_report_id;

  update app_private.tasks tk
     set status = 'submitted',
         locked_until = null,
         version = tk.version + 1
   where tk.id = v_task.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    v_entity.id,
    'task.submitted',
    'task',
    v_task.id,
    jsonb_build_object('reportId', v_report_id, 'fromStatus', v_task.status)
  );

  return app_private.json_response(
    true,
    'OK',
    '결과를 제출했습니다.',
    jsonb_build_object('reportId', v_report_id, 'taskStatus', 'submitted')
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- v1_create_smoke_task(p_title, p_payload) — admin only, P0/P1 smoke work
--   * bounded: at most 50 open SMOKE tasks at a time
-- ---------------------------------------------------------------------------
create or replace function public.v1_create_smoke_task(
  p_title text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_task app_private.tasks;
  v_open_count integer;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 테스트 업무를 만들 수 있습니다.');
  end if;

  if p_title is null
     or character_length(btrim(p_title)) = 0
     or character_length(p_title) > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '제목은 1자 이상 200자 이하여야 합니다.',
      jsonb_build_object('field', 'p_title')
    );
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'payload는 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_payload')
    );
  end if;

  if p_payload is not null and pg_column_size(p_payload) > 131072 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'payload가 128KiB를 넘습니다.',
      jsonb_build_object('field', 'p_payload', 'reason', 'PAYLOAD_TOO_LARGE')
    );
  end if;

  select count(*)::integer
    into v_open_count
    from app_private.tasks tk
   where tk.kind = 'SMOKE'
     and tk.status = 'open';

  if v_open_count >= 50 then
    return app_private.json_response(
      false,
      'RATE_LIMITED',
      '열려 있는 테스트 업무가 50건입니다. 기존 업무를 정리한 뒤 다시 시도하세요.'
    );
  end if;

  insert into app_private.tasks (title, kind, status, priority, payload)
  values (btrim(p_title), 'SMOKE', 'open', 50, coalesce(p_payload, '{}'::jsonb))
  returning * into v_task;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    v_entity.id,
    'task.created',
    'task',
    v_task.id,
    jsonb_build_object('kind', v_task.kind, 'source', 'v1_create_smoke_task')
  );

  return app_private.json_response(
    true,
    'OK',
    '테스트 업무를 만들었습니다.',
    jsonb_build_object('task', app_private.task_json(v_task))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: authenticated may call exactly these five functions, nothing else.
-- ---------------------------------------------------------------------------
revoke all on function app_private.json_response(boolean, text, text, jsonb) from public;
revoke all on function app_private.json_response(boolean, text, text, jsonb) from anon;
revoke all on function app_private.json_response(boolean, text, text, jsonb) from authenticated;

revoke all on function app_private.current_entity() from public;
revoke all on function app_private.current_entity() from anon;
revoke all on function app_private.current_entity() from authenticated;

revoke all on function app_private.task_json(app_private.tasks) from public;
revoke all on function app_private.task_json(app_private.tasks) from anon;
revoke all on function app_private.task_json(app_private.tasks) from authenticated;

revoke all on function public.v1_whoami() from public;
revoke all on function public.v1_whoami() from anon;
grant execute on function public.v1_whoami() to authenticated;

revoke all on function public.v1_list_agent_tasks(text) from public;
revoke all on function public.v1_list_agent_tasks(text) from anon;
grant execute on function public.v1_list_agent_tasks(text) to authenticated;

revoke all on function public.v1_claim_task(uuid) from public;
revoke all on function public.v1_claim_task(uuid) from anon;
grant execute on function public.v1_claim_task(uuid) to authenticated;

revoke all on function public.v1_submit_task_result(uuid, text, jsonb) from public;
revoke all on function public.v1_submit_task_result(uuid, text, jsonb) from anon;
grant execute on function public.v1_submit_task_result(uuid, text, jsonb) to authenticated;

revoke all on function public.v1_create_smoke_task(text, jsonb) from public;
revoke all on function public.v1_create_smoke_task(text, jsonb) from anon;
grant execute on function public.v1_create_smoke_task(text, jsonb) to authenticated;

commit;
