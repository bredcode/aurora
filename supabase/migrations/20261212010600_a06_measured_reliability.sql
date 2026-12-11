-- A06: use only administrator-recorded, actually measured, evidence-backed
-- dimensions from a recent completed period; shrink small samples to neutral.
create or replace function app_private.claim_reliability(p_entity app_private.entities,p_kind text)
returns numeric language sql stable set search_path = '' as $$
  with candidates as (
    select ev.*, evidence.n as verified_samples
    from app_private.evaluations ev
    join app_private.entities evaluator on evaluator.id=ev.evaluator_entity_id
    cross join lateral (
      select count(distinct t.id)::integer as n, count(*)::integer as matched
      from jsonb_array_elements(ev.evidence) e(value)
      join app_private.tasks t on t.id::text=e.value->>'taskId'
      where t.kind=p_kind and t.status='done' and t.author_agent_id=ev.subject_agent_id
        and t.finished_at between ev.period_start and ev.period_end
    ) evidence
    where ev.subject_agent_id=p_entity.id and evaluator.role='admin'
      and ev.evaluator_entity_id<>ev.subject_agent_id
      and ev.period_end<=now() and ev.period_end>=now()-interval '90 days'
      and coalesce(ev.sample_size,0)>0 and evidence.n>0
      and evidence.matched=jsonb_array_length(ev.evidence)
    order by ev.period_end desc,ev.created_at desc,ev.id desc limit 1
  ), measured as (
    select least(l.sample_size,l.verified_samples) as sample_size,
      sum((i.value->>'score')::numeric) as points,
      sum((i.value->>'weight')::numeric) as weight
    from candidates l cross join lateral jsonb_array_elements(l.items) i(value)
    where i.value->>'measurement'='measured' and jsonb_typeof(i.value->'score')='number'
      and jsonb_typeof(i.value->'weight')='number'
    group by l.sample_size,l.verified_samples
  )
  select coalesce((select round(50 + (greatest(0,least(100,100*points/nullif(weight,0)))-50)
      * least(1,sample_size::numeric/30) * least(1,weight/100),2)
    from measured where weight>0),50::numeric);
$$;
revoke all on function app_private.claim_reliability(app_private.entities,text) from public,anon,authenticated;

create or replace function app_private.claim_rank(p_entity app_private.entities,p_task app_private.tasks)
returns numeric
language sql stable
set search_path = ''
as $$
  select 0.35*p_task.priority + 0.25*50 +
    0.15*case when p_task.due_at is null then 50 else greatest(0,least(100,100-extract(epoch from (p_task.due_at-now()))/864)) end +
    0.10*case when p_task.kind <> 'VERIFY' and (p_task.author_agent_id=p_entity.id or p_task.assigned_to=p_entity.id) then 100 else 50 end +
    0.10*greatest(0,least(100,extract(epoch from (now()-p_task.created_at))/864)) + 0.05*app_private.claim_reliability(p_entity,p_task.kind);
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
