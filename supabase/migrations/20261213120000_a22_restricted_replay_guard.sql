-- A22: restrictedToAdmin 마스킹 우회 잔여 경로 2건을 막는다 (A19 후속)
--
-- 배경(A19 = 20261213090000_a19_write_response_masking.sql): A19는 쓰기 응답을 만들 때
-- app_private.task_json / task_brief_json 에서 agent 호출자에게 restrictedToAdmin 일감의
-- payload 를 null 로 내려 보냈다. 하지만 두 경로가 남아 있었다.
--
--   1) 멱등 재생(idempotency replay) — v1_heartbeat_lease·v1_report_task_failure·
--      v1_submit_task_result·v1_review_task·v1_submit_verification 등은 재생 분기에서
--      idempotency_keys.response 에 저장된 응답을 그대로 돌려준다. agent 가 표식이 없는
--      일감을 임대해 heartbeat/실패 보고/제출 응답(request_id)을 받은 뒤 관리자가 그 일감에
--      restrictedToAdmin 을 붙이고, agent 가 같은 request_id 로 다시 호출하면 마스킹 전
--      payload 가 그대로 재생됐다. (v1_claim_next_task 만 A19 R1에서 재생 직전 재판정을 넣었다.)
--   2) claim 경쟁 — v1_claim_task 는 표식을 잠금 없이 먼저 읽고, app_private.claim_task_impl
--      의 `for update` 이후에는 기존 적격성만 다시 본다. 선행 검사와 잠금 사이에 관리자가
--      표식을 붙이면 restricted 일감이 agent 에게 수령될 수 있었다.
--
-- 고친 방법:
--   1) 저장된 재생 응답을 돌려주는 한 곳(app_private.idempotency_begin)에서 현재 일감의
--      제한 상태를 다시 판정해, agent 이고 지금 restrictedToAdmin 인 일감이면 응답 안의
--      payload(data.task.payload, data.tasks[].payload)를 null 로 바꾼다. 재생 응답의
--      다른 필드와 ok/code/data 구조는 그대로이고, 임대·실패·제출 상태 전이를 다시 실행하지
--      않으므로 멱등성도 유지된다. 판정은 A19 의 app_private.viewer_is_agent()·
--      app_private.restricted_to_admin() 을 그대로 쓴다.
--   2) app_private.claim_task_impl 이 `for update` 로 최신 행을 잠근 직후 제한 여부를 다시
--      본다. agent(비관리자)면 A19 의 v1_claim_task 선행 검사와 같은 기준·같은 존재 숨김
--      (NOT_FOUND)으로 거절한다. 선행 검사는 그대로 두고 잠금 뒤 재검사만 더한다.
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다. 호스팅 DB에는 적용하지
-- 않는다(적용은 머지 후 별도 운영 절차).

-- ---------------------------------------------------------------------------
-- 1. 재생 응답 안의 일감 payload 마스킹 헬퍼
--    - 저장된 응답의 task 는 그때의 payload 사본을 갖고 있으므로, 지금 행의 표식을 다시 본다.
--    - 일감 id 는 text 로 비교해 잘못된 값이 와도 캐스팅 오류가 나지 않게 한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.mask_replay_task_json(p_task jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_task) <> 'object' then p_task
    when not (p_task ? 'payload') then p_task
    when p_task -> 'payload' is null then p_task
    when not app_private.restricted_to_admin(coalesce((
           select tk.payload
             from app_private.tasks tk
            where tk.id::text = p_task ->> 'id'
         ), '{}'::jsonb)) then p_task
    else jsonb_set(p_task, '{payload}', 'null'::jsonb, false)
  end;
$$;

revoke all on function app_private.mask_replay_task_json(jsonb) from public;
revoke all on function app_private.mask_replay_task_json(jsonb) from anon;
revoke all on function app_private.mask_replay_task_json(jsonb) from authenticated;

create or replace function app_private.mask_replayed_task_payload(p_response jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_response jsonb := p_response;
  v_tasks jsonb;
begin
  if p_response is null or not coalesce(app_private.viewer_is_agent(), false) then
    return p_response;
  end if;

  if jsonb_typeof(p_response -> 'data' -> 'task') = 'object' then
    v_response := jsonb_set(
      v_response,
      '{data,task}',
      app_private.mask_replay_task_json(p_response -> 'data' -> 'task'),
      false
    );
  end if;

  if jsonb_typeof(p_response -> 'data' -> 'tasks') = 'array' then
    select coalesce(jsonb_agg(app_private.mask_replay_task_json(e) order by ord), '[]'::jsonb)
      into v_tasks
      from jsonb_array_elements(p_response -> 'data' -> 'tasks') with ordinality as x(e, ord);
    v_response := jsonb_set(v_response, '{data,tasks}', v_tasks, false);
  end if;

  return v_response;
end;
$$;

revoke all on function app_private.mask_replayed_task_payload(jsonb) from public;
revoke all on function app_private.mask_replayed_task_payload(jsonb) from anon;
revoke all on function app_private.mask_replayed_task_payload(jsonb) from authenticated;

comment on function app_private.mask_replayed_task_payload(jsonb) is
  'P2~ 멱등 재생 응답에서 지금 시점의 restrictedToAdmin 상태를 다시 판정해 agent 호출자에게 일감 payload를 가린다(A22). 응답 구조·다른 필드·상태 전이는 바꾸지 않는다.';

-- ---------------------------------------------------------------------------
-- 2. 멱등 재생(모든 쓰기 RPC 공통 지점)에서 마스킹
--    저장된 응답을 돌려주는 유일한 지점이므로, 쓰기 RPC 목록을 복제하지 않고 여기서 한 번에
--    적용한다. A19 가 task_json/task_brief_json 직렬화 두 곳에서 마스킹한 것과 같은 방식이다.
-- ---------------------------------------------------------------------------
create or replace function app_private.idempotency_begin(
  p_actor uuid,
  p_request_id uuid,
  p_rpc text,
  p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text := md5(p_payload);
  v_row app_private.idempotency_keys;
begin
  insert into app_private.idempotency_keys (actor_entity_id, request_id, rpc_name, payload_hash)
  values (p_actor, p_request_id, p_rpc, v_hash)
  on conflict (actor_entity_id, request_id) do nothing;

  if found then
    return jsonb_build_object('outcome', 'owner');
  end if;

  select k.*
    into v_row
    from app_private.idempotency_keys k
   where k.actor_entity_id = p_actor
     and k.request_id = p_request_id;

  if v_row.request_id is null then
    -- The conflicting transaction rolled back between our insert and read.
    return jsonb_build_object('outcome', 'pending');
  end if;

  if v_row.rpc_name <> p_rpc or v_row.payload_hash <> v_hash then
    return jsonb_build_object('outcome', 'conflict');
  end if;

  if v_row.outcome <> 'completed' then
    return jsonb_build_object('outcome', 'pending');
  end if;

  -- A22: 재생 직전에 지금 제한 상태를 다시 본다. 저장 시점엔 공개였어도 그 뒤 표식이 붙으면
  --      agent 에게 payload 를 내려 보내지 않는다(다른 필드·응답 구조는 그대로).
  return jsonb_build_object(
    'outcome', 'replay',
    'response', app_private.mask_replayed_task_payload(v_row.response)
  );
end;
$$;

revoke all on function app_private.idempotency_begin(uuid, uuid, text, text) from public;
revoke all on function app_private.idempotency_begin(uuid, uuid, text, text) from anon;
revoke all on function app_private.idempotency_begin(uuid, uuid, text, text) from authenticated;

-- ---------------------------------------------------------------------------
-- 3. claim 경쟁: 잠금 이후 최신 행에서 제한 여부 재검사
--    수정 위치는 app_private.claim_task_impl 한 곳이다. v1_claim_task 와 v1_claim_next_task 가
--    모두 이 함수로 수렴하고, 후보 조회~수령 사이의 경쟁도 여기서 닫힌다. A19 의 선행 검사
--    (v1_claim_task 입구)는 그대로 둔다.
-- ---------------------------------------------------------------------------
create or replace function app_private.claim_task_impl(
  p_entity app_private.entities,
  p_task_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task app_private.tasks;
  v_existing app_private.tasks;
  v_limit integer := app_private.live_lease_limit(p_entity);
  v_group text := app_private.quota_group_of(p_entity);
  v_group_limit integer;
  v_group_count integer;
  v_scope_key text;
  v_live_count integer;
  v_interval integer := app_private.lease_interval_minutes(p_entity);
begin
  if p_entity.role not in ('admin', 'agent') then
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

  -- Always lock all shared resources before checking limits or locking a task.
  perform app_private.lock_claim_scopes(p_entity);

  -- Re-entry: the same task with a live lease is the same lease.
  select tk.*
    into v_existing
    from app_private.tasks tk
   where tk.claimed_by = p_entity.id
     and tk.status = 'claimed'
     and tk.locked_until > now()
     and tk.id = p_task_id;

  if v_existing.id is not null then
    return app_private.json_response(
      true,
      'OK',
      '이미 가져간 작업입니다. 같은 임대를 이어서 씁니다.',
      jsonb_build_object(
        'task', app_private.task_json(v_existing),
        'leaseExpiresAt', v_existing.locked_until,
        'leaseMaxAt', v_existing.lease_started_at + make_interval(mins => app_private.lease_max_minutes(p_entity)),
        'limits', jsonb_build_object('concurrentClaims', v_limit, 'quotaGroup', v_group),
        'reconnected', true
      )
    );
  end if;

  -- Concurrency: one executor holds at most `concurrent_claims` live leases.
  select count(*)::integer
    into v_live_count
    from app_private.tasks tk
   where tk.claimed_by = p_entity.id
     and tk.status = 'claimed'
     and tk.locked_until > now();

  if v_live_count >= v_limit then
    select tk.*
      into v_existing
      from app_private.tasks tk
     where tk.claimed_by = p_entity.id
       and tk.status = 'claimed'
       and tk.locked_until > now()
     order by tk.locked_until desc
     limit 1;

    return app_private.json_response(
      false,
      'ACTIVE_LEASE_EXISTS',
      '이미 가져간 작업이 있습니다. 그 작업을 제출하거나 임대가 끝난 뒤 다시 시도하세요.',
      jsonb_build_object(
        'reason', 'CONCURRENCY_LIMIT',
        'task', app_private.task_json(v_existing),
        'leaseExpiresAt', v_existing.locked_until,
        'limit', v_limit
      )
    );
  end if;

  -- Check explicit binding/account groups as well as the legacy principal group.
  foreach v_scope_key in array app_private.claim_scope_keys(p_entity) loop
    if v_scope_key not like 'agent:%' then
      v_group_limit := app_private.policy_limit('limit.quota_group_concurrent_claims', 1);
      select count(*)::integer into v_group_count
        from app_private.tasks tk join app_private.entities e on e.id = tk.claimed_by
       where tk.status = 'claimed' and tk.locked_until > now()
         and v_scope_key = any(app_private.claim_scope_keys(e));
      if v_group_count >= v_group_limit then
        return app_private.json_response(false, 'QUOTA_EXCEEDED', '공유 계정의 동시 실행 한도에 도달했습니다.',
          jsonb_build_object('reason','QUOTA_GROUP_LIMIT','quotaGroup',case when v_scope_key like 'group:%' then substring(v_scope_key from 7) else v_scope_key end,'limit',v_group_limit,'inUse',v_group_count));
      end if;
    end if;
  end loop;

  -- Quota group: several agents may share one provider account limit.
  if v_group is not null then
    v_group_limit := app_private.policy_limit('limit.quota_group_concurrent_claims', 1);

    select count(*)::integer
      into v_group_count
      from app_private.tasks tk
      join app_private.entities e on e.id = tk.claimed_by
     where tk.status = 'claimed'
       and tk.locked_until > now()
       and e.meta ->> 'quota_group' = v_group;

    if v_group_count >= v_group_limit then
      return app_private.json_response(
        false,
        'QUOTA_EXCEEDED',
        '같은 quota group에서 동시에 실행할 수 있는 한도에 도달했습니다.',
        jsonb_build_object(
          'reason',
          'QUOTA_GROUP_LIMIT',
          'quotaGroup',
          v_group,
          'limit',
          v_group_limit,
          'inUse',
          v_group_count
        )
      );
    end if;
  end if;

  -- Lock the target and re-evaluate eligibility inside the same transaction.
  select tk.* into v_task from app_private.tasks tk where tk.id = p_task_id for update;

  -- A22: 잠금 뒤 최신 행에서 제한 표식을 다시 본다. 선행 검사(v1_claim_task 입구)와 잠금 사이에
  --      관리자가 표식을 붙인 경우를 닫는다. A19 와 같은 기준·존재 숨김(NOT_FOUND).
  if v_task.id is not null
     and p_entity.role <> 'admin'
     and app_private.restricted_to_admin(v_task.payload) then
    return app_private.json_response(
      false,
      'NOT_FOUND',
      '그 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_task.id is not null and v_task.status = 'open'
     and (v_task.assigned_to is null or v_task.assigned_to = p_entity.id or p_entity.role = 'admin')
     and not coalesce(app_private.claim_task_eligible(p_entity,v_task), false) then
    return app_private.json_response(false, 'FORBIDDEN', '업무 필수 조건을 충족하지 않습니다.', jsonb_build_object('reason','TASK_NOT_ELIGIBLE'));
  end if;

  update app_private.tasks tk
     set status = 'claimed',
         claimed_by = p_entity.id,
         assigned_to = coalesce(tk.assigned_to, p_entity.id),
         locked_until = now() + make_interval(mins => v_interval),
         lease_started_at = now(),
         last_heartbeat_at = now(),
         heartbeat_count = 0,
         attempt_count = tk.attempt_count + 1,
         version = tk.version + 1
   where tk.id = p_task_id
     and tk.status = 'open'
     and (tk.assigned_to is null or tk.assigned_to = p_entity.id or p_entity.role = 'admin')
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
          'reason',
          'TASK_NOT_OPEN'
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
    p_entity.id,
    'task.claimed',
    'task',
    v_task.id,
    jsonb_build_object(
      'leaseExpiresAt', v_task.locked_until,
      'leaseStartedAt', v_task.lease_started_at,
      'attemptCount', v_task.attempt_count,
      'checkpointCarried', v_task.checkpoint <> '{}'::jsonb,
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
      'leaseMaxAt', v_task.lease_started_at + make_interval(mins => app_private.lease_max_minutes(p_entity)),
      'limits', jsonb_build_object(
        'concurrentClaims', v_limit,
        'quotaGroup', v_group,
        'quotaGroupLimit', v_group_limit
      ),
      'reconnected', false
    )
  );
end;
$$;
