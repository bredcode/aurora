-- A02: lock per executor/shared resource, never one global lock.
-- Conservative account/group scope: an agent with several registered bindings
-- reserves all of their possible shared groups until an exact binding is selected.
create or replace function app_private.claim_scope_keys(p_entity app_private.entities)
returns text[]
language sql stable
set search_path = ''
as $$
  select coalesce(array_agg(distinct key order by key), '{}'::text[])
  from (
    select 'agent:' || p_entity.id::text as key
    union all select 'group:' || app_private.quota_group_of(p_entity)
    union all
    select 'account:' || b.app_account_id::text
      from app_private.entities b
     where b.kind = 'binding' and b.agent_id = p_entity.id and b.lifecycle <> 'eos'
    union all
    select 'group:' || nullif(btrim(b.meta ->> 'quota_group'), '')
      from app_private.entities b
     where b.kind = 'binding' and b.agent_id = p_entity.id and b.lifecycle <> 'eos'
    union all
    select 'group:' || nullif(btrim(a.meta ->> 'quota_group'), '')
      from app_private.entities b join app_private.entities a on a.id = b.app_account_id
     where b.kind = 'binding' and b.agent_id = p_entity.id and b.lifecycle <> 'eos'
  ) keys where key is not null;
$$;
create or replace function app_private.lock_claim_scopes(p_entity app_private.entities)
returns void
language plpgsql volatile
set search_path = ''
as $$
declare v_key text;
begin
  foreach v_key in array app_private.claim_scope_keys(p_entity) loop
    perform pg_advisory_xact_lock(hashtextextended('aurora:claim:' || v_key, 0));
  end loop;
end;
$$;

-- Exact required-capability containment, not an unmeasured quality score.
-- A single usable binding must cover its requirements; do not union capabilities
-- across incompatible accounts. Existing principal capabilities remain valid.
create or replace function app_private.claim_task_eligible(p_entity app_private.entities, p_task app_private.tasks)
returns boolean
language sql stable
set search_path = ''
as $$
  select p_task.status = 'open'
    and p_entity.role in ('admin','agent')
    and p_entity.status = 'active'
    and (p_task.assigned_to is null or p_task.assigned_to = p_entity.id or p_entity.role = 'admin')
    and p_task.risk <> 'BLOCKED'
    and not exists (
      select 1 from unnest(p_task.depends_on) dep(id)
      left join app_private.tasks d on d.id = dep.id
      where d.id is null or not (d.status = 'done' or
        (p_task.kind = 'VERIFY' and d.id = p_task.verification_target_task_id and d.status = 'submitted'))
    )
    and (
      p_entity.role = 'admin' or cardinality(p_task.required_capabilities) = 0
      or (jsonb_typeof(p_entity.meta -> 'capabilities') = 'array'
          and (p_entity.meta -> 'capabilities') ?& p_task.required_capabilities)
      or exists (
        select 1 from app_private.entities b
        where b.kind = 'binding' and b.agent_id = p_entity.id and b.status = 'active'
          and b.lifecycle in ('candidate','probation','active','reserve')
          and not b.user_disabled
          and b.availability not in ('quota_exhausted_confirmed','connection_error_confirmed','blocked')
          and jsonb_typeof(b.meta -> 'capabilities') = 'array'
          and (b.meta -> 'capabilities') ?& p_task.required_capabilities
      )
    );
$$;

-- Initial ranking per MASTER_SPEC §5.3. Unmeasured capability/reliability use
-- neutral 50, not a fabricated score. A06 supplies verified performance data.
create or replace function app_private.claim_rank(p_entity app_private.entities,p_task app_private.tasks)
returns numeric
language sql stable
set search_path = ''
as $$
  select 0.35*p_task.priority + 0.25*50 +
    0.15*case when p_task.due_at is null then 50 else greatest(0,least(100,100-extract(epoch from (p_task.due_at-now()))/864)) end +
    0.10*case when p_task.kind <> 'VERIFY' and (p_task.author_agent_id=p_entity.id or p_task.assigned_to=p_entity.id) then 100 else 50 end +
    0.10*greatest(0,least(100,extract(epoch from (now()-p_task.created_at))/864)) + 0.05*50;
$$;

create or replace function app_private.claim_task_impl(
  p_entity app_private.entities,
  p_task_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
          'reason', 'QUOTA_GROUP_LIMIT',
          'quotaGroup', v_group,
          'limit', v_group_limit,
          'inUse', v_group_count
        )
      );
    end if;
  end if;

  -- Lock the target and re-evaluate eligibility inside the same transaction.
  select tk.* into v_task from app_private.tasks tk where tk.id = p_task_id for update;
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
          'reason', 'TASK_NOT_OPEN'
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

create or replace function public.v1_claim_next_task(p_request_id uuid default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_existing app_private.tasks;
  v_task app_private.tasks;
  v_idem jsonb;
  v_response jsonb;
  v_score numeric;
begin
  v_entity := app_private.current_entity();
  if v_entity.id is null then
    return app_private.json_response(false,'UNAUTHENTICATED','로그인이 필요합니다.');
  end if;
  if v_entity.role not in ('admin','agent') then
    return app_private.json_response(false,'FORBIDDEN','업무를 가져올 권한이 없습니다.');
  end if;
  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(v_entity.id,p_request_id,'v1_claim_next_task','{}');
    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(false,'CONFLICT','다른 요청에서 사용된 request_id입니다.');
    elsif v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(false,'RETRY_LATER','같은 요청 처리 중입니다.');
    elsif v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed',true);
    end if;
  end if;
  perform app_private.lock_claim_scopes(v_entity);
  select t.* into v_existing from app_private.tasks t
    where t.claimed_by=v_entity.id and t.status='claimed' and t.locked_until>now()
    order by t.lease_started_at asc,t.id limit 1;
  if v_existing.id is not null then
    v_response := public.v1_claim_task(v_existing.id,null);
  else
    -- Explicit claim has exactly the same eligibility check and lock scope.
    select t.* into v_task from app_private.tasks t
      where app_private.claim_task_eligible(v_entity,t)
      order by app_private.claim_rank(v_entity,t) desc,t.due_at asc nulls last,t.created_at asc,t.id
      for update of t skip locked limit 1;
    if v_task.id is null then
      v_response := app_private.json_response(false,'NO_ELIGIBLE_TASK','현재 조건에 적합한 업무가 없습니다.');
    else
      v_score := app_private.claim_rank(v_entity,v_task);
      v_response := public.v1_claim_task(v_task.id,null);
      if coalesce((v_response ->> 'ok')::boolean,false) then
        insert into app_private.events(actor_entity_id,event_type,target_type,target_id,payload)
        values (v_entity.id,'task.claim_selected','task',v_task.id,jsonb_build_object('score',v_score,'policy','initial_spec_5_3','capabilityQuality','unmeasured_neutral','reliability','unmeasured_neutral'));
      end if;
    end if;
  end if;
  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id,p_request_id,v_response);
  end if;
  return v_response;
end;
$$;
revoke all on function app_private.claim_scope_keys(app_private.entities) from public,anon,authenticated;
revoke all on function app_private.lock_claim_scopes(app_private.entities) from public,anon,authenticated;
revoke all on function app_private.claim_task_eligible(app_private.entities,app_private.tasks) from public,anon,authenticated;
revoke all on function app_private.claim_rank(app_private.entities,app_private.tasks) from public,anon,authenticated;
revoke all on function public.v1_claim_next_task(uuid) from public,anon,authenticated;
grant execute on function public.v1_claim_next_task(uuid) to authenticated;
