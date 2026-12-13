-- A19: 쓰기 응답에서도 restrictedToAdmin 일감의 payload 를 agent 에게서 가린다
--
-- 배경(A15 = 20261213060000_a15_agent_readonly_reads.sql): 읽기 경로(v1_list_reports·
-- v1_get_report·v1_list_threads·v1_list_tasks·v1_list_agent_tasks)에는 마스킹을 넣었지만
-- 쓰기 응답(claim·claim_next·heartbeat·submit·report_task_failure·review)은
-- app_private.task_json / task_brief_json 이 payload 를 그대로 돌려줬다. 그래서
-- restrictedToAdmin 표식이 붙은 일감을 agent 가 id 로 가져가면 제약·제출 조건 같은
-- 민감 내용이 응답에 실렸다.
--
-- 바꾸는 것:
--   1. app_private.viewer_is_agent(): 현재 요청 실행자가 agent 역할인지 한 곳에서 판정한다.
--   2. app_private.task_json / task_brief_json: 호출자가 agent 이고 일감 payload 에
--      restrictedToAdmin=true 가 있으면 payload 를 null 로 바꾼다(A15 의
--      restricted_to_admin 헬퍼를 그대로 재사용, 다른 필드는 그대로).
--   3. public.v1_claim_task: agent 가 restricted 일감을 id 로 수령하려 하면 idempotency
--      기록 전에 NOT_FOUND 로 거절한다(v1_get_report 와 같은 존재 숨김 방식).
--   4. public.v1_claim_next_task: 후보·기존 임대 조회에서 agent 에게는 restricted 일감을 뺀다.
-- 이미 임대된 restricted 일감의 heartbeat·제출·실패 보고 응답은 임대 동작을 바꾸지 않고
-- payload 만 가린다(2번 경로). 관리자(admin) 응답과 비-restricted 일감 응답은 그대로다.
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다. 호스팅 DB에는
-- 적용하지 않는다(적용은 머지 후 별도 운영 절차).

create or replace function app_private.viewer_is_agent()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((app_private.current_entity()).role, '') = 'agent';
$$;

revoke all on function app_private.viewer_is_agent() from public;
revoke all on function app_private.viewer_is_agent() from anon;
revoke all on function app_private.viewer_is_agent() from authenticated;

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
    'leaseStartedAt', t.lease_started_at,
    'lastHeartbeatAt', t.last_heartbeat_at,
    'heartbeatCount', t.heartbeat_count,
    'attemptCount', t.attempt_count,
    'checkpoint', case when t.checkpoint = '{}'::jsonb then null else t.checkpoint end,
    'checkpointSavedAt', t.checkpoint #>> '{meta,savedAt}',
    'hasCheckpoint', t.checkpoint <> '{}'::jsonb,
    'failureCode', t.failure_code,
    'failureReportedAt', t.failure_reported_at,
    'dueAt', t.due_at,
    'finishedAt', t.finished_at,
    'payload', case
      when app_private.viewer_is_agent() and app_private.restricted_to_admin(t.payload) then null
      else t.payload
    end,
    'objective', t.objective,
    'parentTaskId', t.parent_task_id,
    'rootTaskId', t.root_task_id,
    'threadId', t.thread_id,
    'risk', t.risk,
    'verificationLevel', t.verification_level,
    'verificationRound', t.verification_round,
    'requiredCapabilities', to_jsonb(t.required_capabilities),
    'dependsOn', to_jsonb(t.depends_on),
    'depth', t.depth,
    'authorAgentId', t.author_agent_id,
    'authorBindingId', t.author_binding_id,
    'verificationTargetTaskId', t.verification_target_task_id,
    'effectKey', t.effect_key,
    'approvalRequestedAt', t.approval_requested_at,
    'approvalExpiresAt', t.approval_expires_at,
    'approvalDecision', t.approval_decision,
    'leaseToken', t.lease_token,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

create or replace function app_private.task_brief_json(t app_private.tasks)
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
    'lastHeartbeatAt', t.last_heartbeat_at,
    'heartbeatCount', t.heartbeat_count,
    'attemptCount', t.attempt_count,
    'hasCheckpoint', t.checkpoint <> '{}'::jsonb,
    'failureCode', t.failure_code,
    'failureReportedAt', t.failure_reported_at,
    'dueAt', t.due_at,
    'finishedAt', t.finished_at,
    'payload', case
      when app_private.viewer_is_agent() and app_private.restricted_to_admin(t.payload) then null
      else t.payload
    end,
    'objective', t.objective,
    'parentTaskId', t.parent_task_id,
    'rootTaskId', t.root_task_id,
    'threadId', t.thread_id,
    'risk', t.risk,
    'verificationLevel', t.verification_level,
    'verificationRound', t.verification_round,
    'requiredCapabilities', to_jsonb(t.required_capabilities),
    'dependsOn', to_jsonb(t.depends_on),
    'depth', t.depth,
    'authorAgentId', t.author_agent_id,
    'verificationTargetTaskId', t.verification_target_task_id,
    'effectKey', t.effect_key,
    'approvalRequestedAt', t.approval_requested_at,
    'approvalExpiresAt', t.approval_expires_at,
    'approvalDecision', t.approval_decision,
    'version', t.version,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  );
$$;

create or replace function public.v1_claim_task(
  p_task_id uuid,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_guard jsonb;
  v_response jsonb;
  v_stop jsonb;
  v_live boolean;
  v_restricted_payload jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A19: agent 는 restrictedToAdmin 일감을 id 로 수령할 수 없다(존재도 숨긴다).
  --       idempotency 기록보다 앞에서 판정해 거절 응답이 재생으로 새지 않게 한다.
  if v_entity.role <> 'admin' then
    select tk.payload into v_restricted_payload
      from app_private.tasks tk
     where tk.id = p_task_id;
    if found and app_private.restricted_to_admin(v_restricted_payload) then
      return app_private.json_response(
        false,
        'NOT_FOUND',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    end if;
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_claim_task',
      jsonb_build_object('taskId', p_task_id)::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '같은 request_id가 다른 요청에 이미 쓰였습니다. 새 request_id로 다시 시도하세요.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false,
        'RETRY_LATER',
        '같은 request_id의 요청이 처리 중입니다. 잠시 후 같은 request_id로 다시 확인하세요.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  v_stop := app_private.emergency_stop_active(v_entity, null);

  if v_stop is not null then
    select exists (
             select 1
               from app_private.tasks t
              where t.id = p_task_id
                and t.claimed_by = v_entity.id
                and t.status = 'claimed'
                and t.locked_until > now()
           )
      into v_live;

    if not v_live then
      v_response := app_private.json_response(
        false,
        'BLOCKED',
        '긴급 정지가 켜져 있어 새 작업을 가져올 수 없습니다.',
        jsonb_build_object('reason', 'EMERGENCY_STOP_ACTIVE', 'stop', v_stop)
      );

      if p_request_id is not null then
        perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
      end if;

      return v_response;
    end if;
  end if;

  v_guard := app_private.binding_claim_guard(v_entity);

  if v_guard is not null then
    v_response := v_guard;
  else
    v_response := app_private.claim_task_impl(v_entity, p_task_id);
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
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
      -- A19: 저장된 응답을 그대로 돌려주기 전에 그 일감이 지금 restrictedToAdmin 인지 다시 본다.
      --       (일감을 받은 뒤 관리자가 표식을 붙이면 예전 응답의 payload 가 재생될 수 있다.)
      if app_private.viewer_is_agent()
         and app_private.restricted_to_admin(coalesce(
               (select tk.payload
                  from app_private.tasks tk
                 where tk.id = nullif((v_idem -> 'response' -> 'data' -> 'task' ->> 'id'), '')::uuid),
               '{}'::jsonb)) then
        return app_private.json_response(false, 'NOT_FOUND', '그 업무를 찾을 수 없습니다.',
          jsonb_build_object('field', 'p_request_id'));
      end if;
      return (v_idem -> 'response') || jsonb_build_object('replayed',true);
    end if;
  end if;
  perform app_private.lock_claim_scopes(v_entity);
  select t.* into v_existing from app_private.tasks t
    where t.claimed_by=v_entity.id and t.status='claimed' and t.locked_until>now()
      and (v_entity.role = 'admin' or not app_private.restricted_to_admin(t.payload))
    order by t.lease_started_at asc,t.id limit 1;
  if v_existing.id is not null then
    v_response := public.v1_claim_task(v_existing.id,null);
  else
    -- Explicit claim has exactly the same eligibility check and lock scope.
    select t.* into v_task from app_private.tasks t
      where app_private.claim_task_eligible(v_entity,t)
        and (v_entity.role = 'admin' or not app_private.restricted_to_admin(t.payload))
      order by app_private.claim_rank(v_entity,t) desc,t.due_at asc nulls last,t.created_at asc,t.id
      for update of t skip locked limit 1;
    if v_task.id is null then
      v_response := app_private.json_response(false,'NO_ELIGIBLE_TASK','현재 조건에 적합한 업무가 없습니다.');
    else
      v_score := app_private.claim_rank(v_entity,v_task);
      v_response := public.v1_claim_task(v_task.id,null);
      if coalesce((v_response ->> 'ok')::boolean,false) then
        insert into app_private.events(actor_entity_id,event_type,target_type,target_id,payload)
        values (v_entity.id,'task.claim_selected','task',v_task.id,jsonb_build_object('score',v_score,'policy','initial_spec_5_3','capabilityQuality','unmeasured_neutral','reliability',app_private.claim_reliability(v_entity,v_task.kind)));
      end if;
    end if;
  end if;
  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id,p_request_id,v_response);
  end if;
  return v_response;
end;
$$;
