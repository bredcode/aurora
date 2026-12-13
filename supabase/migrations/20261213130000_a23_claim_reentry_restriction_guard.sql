-- A23: 기존 임대 재접속 분기도 잠금 뒤 제한 여부를 재검사한다 (A22 후속)
--
-- 배경: A19는 v1_claim_task 입구에서 제한 일감을 잠금 없이 먼저 걸러 내고, A22는
-- app_private.claim_task_impl 의 새 선점 경로에서 `for update` 직후 제한 여부를 다시 본다.
-- 그러나 같은 함수의 **기존 임대 재접속 분기**(같은 agent 가 status='claimed' +
-- locked_until > now() 로 이미 들고 있을 때 OK/reconnected=true 를 돌려주는 곳)는 그 재검사보다
-- 앞에서 반환했다. 그래서 A19 선행 검사~잠금 사이에 관리자가 restrictedToAdmin 을 붙이면
-- agent 에게 재접속 OK 가 돌아가, '제한 일감은 agent 에게 NOT_FOUND' 라는 정책이 경쟁에서
-- 일관되게 적용되지 않았다(payload 는 task_json 마스킹으로 null 이라 정보 유출은 아니다).
--
-- 고친 방법: 재접속 조회를 `for update` 로 최신 행을 잠그고, 잠금 뒤 표식을 다시 판정해
-- 비관리자면 A19·A22 와 같은 NOT_FOUND(존재 숨김)로 거절한다. 비-restricted 재접속 응답
-- (reconnected=true·task·leaseExpiresAt·limits)과 관리자의 제한 일감 재접속은 그대로다.
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다. 호스팅 DB에는
-- 적용하지 않는다(적용은 머지 후 별도 운영 절차).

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
  -- A23: 잠금 뒤 최신 행을 판정해야 선행 검사~잠금 사이에 관리자가 붙인 표식을 놓치지 않는다.
  select tk.*
    into v_existing
    from app_private.tasks tk
   where tk.claimed_by = p_entity.id
     and tk.status = 'claimed'
     and tk.locked_until > now()
     and tk.id = p_task_id
     for update;

  if v_existing.id is not null then
    -- A23: 재접속 분기에도 A19·A22와 같은 기준·같은 존재 숨김을 적용한다.
    --      비-restricted 재접속과 관리자(role='admin') 재접속은 이전과 그대로다.
    if p_entity.role <> 'admin'
       and app_private.restricted_to_admin(v_existing.payload) then
      return app_private.json_response(
        false,
        'NOT_FOUND',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    end if;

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
