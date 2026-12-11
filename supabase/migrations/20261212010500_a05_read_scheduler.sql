-- A05: bounded fixed-interval, read-only schedules stored in existing policies.
-- No cron extension is installed or scheduled by this migration.
create or replace function public.v1_save_read_schedule(
 p_schedule_id uuid, p_title text, p_objective text, p_interval_minutes integer, p_first_at timestamptz,
 p_enabled boolean, p_expected_version integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
 v_actor app_private.entities;
 v_row app_private.policies;
 v_key text;
 v_id uuid := coalesce(p_schedule_id, gen_random_uuid());
 v_next timestamptz;
begin
 v_actor := app_private.current_entity();
 if v_actor.id is null or v_actor.role <> 'admin' then
   return app_private.json_response(false,'FORBIDDEN','관리자만 반복 일정을 설정할 수 있습니다.');
 end if;
 if p_enabled is null or p_interval_minutes is null or p_interval_minutes not between 60 and 43200
    or p_first_at is null or not isfinite(p_first_at) or length(btrim(coalesce(p_title,''))) not between 1 and 160
    or length(btrim(coalesce(p_objective,''))) not between 1 and 2000
    or app_private.looks_like_secret(coalesce(p_title,'') || coalesce(p_objective,'')) then
   return app_private.json_response(false,'VALIDATION_ERROR','제목·목표·유효한 시작 시각·60~43200분 주기가 필요합니다.');
 end if;
 if app_private.write_gate('autonomy') is not null and p_enabled then
   return app_private.json_response(false,'PROTECT_MODE','보호 모드에서 반복 업무를 활성화할 수 없습니다.');
 end if;
 v_key := 'schedule.read.' || v_id::text;
 perform pg_advisory_xact_lock(hashtextextended('aurora:schedule:' || v_key,0));
 select p.* into v_row from app_private.policies p where p.policy_key=v_key order by p.version desc limit 1 for update;
 if p_schedule_id is not null and (v_row.id is null or p_expected_version is distinct from v_row.version) then
   return app_private.json_response(false,'CONFLICT','최신 일정 버전을 다시 읽으세요.');
 end if;
 if p_schedule_id is null and v_row.id is not null then
   return app_private.json_response(false,'CONFLICT','일정 ID가 이미 존재합니다.');
 end if;
 v_next := p_first_at;
 if v_row.id is not null then
   update app_private.policies set state='revoked' where id=v_row.id;
 end if;
 insert into app_private.policies(policy_key,kind,state,version,data,approved_by)
 values(v_key,'rule',case when p_enabled then 'active' else 'draft' end,coalesce(v_row.version,0)+1,
  jsonb_build_object('scheduleId',v_id,'title',btrim(p_title),'objective',btrim(p_objective),
    'intervalMinutes',p_interval_minutes,'nextRunAt',v_next,'mode','read_only','catchUp','latest_only'),v_actor.id)
 returning * into v_row;
 insert into app_private.events(actor_entity_id,event_type,target_type,target_id,payload)
 values(v_actor.id,'schedule.saved','policy',v_row.id,jsonb_build_object('scheduleId',v_id,'enabled',p_enabled,'version',v_row.version));
 return app_private.json_response(true,'OK','일정을 저장했습니다.',jsonb_build_object('id',v_id,'version',v_row.version));
end;
$$;
create or replace function public.v1_list_read_schedules()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_actor app_private.entities; v_rows jsonb;
begin
 v_actor:=app_private.current_entity();
 if v_actor.id is null or v_actor.role <> 'admin' then return app_private.json_response(false,'FORBIDDEN','관리자 전용입니다.'); end if;
 select coalesce(jsonb_agg(x.data || jsonb_build_object('version',x.version,'enabled',x.state='active') order by x.policy_key),'[]'::jsonb)
 into v_rows from (select distinct on (p.policy_key) p.* from app_private.policies p
 where p.policy_key like 'schedule.read.%' order by p.policy_key,p.version desc limit 100) x;
 return app_private.json_response(true,'OK','OK',jsonb_build_object('schedules',v_rows));
end;
$$;
create or replace function app_private.run_read_schedule_tick(p_actor uuid, p_limit integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row app_private.policies; v_task uuid; v_created integer:=0; v_due timestamptz;
 v_minutes integer; v_next timestamptz; v_occurrence timestamptz; v_now timestamptz:=now();
begin
 if p_limit is null or p_limit not between 1 and 50 then return app_private.json_response(false,'VALIDATION_ERROR','1~50건 범위만 처리합니다.'); end if;
 if app_private.write_gate('autonomy') is not null or exists(select 1 from app_private.policies p
 where p.policy_key='system.emergency_stop' and p.state='active' and p.data->>'scope'='global'
 and (p.expires_at is null or p.expires_at>now())) then
 return app_private.json_response(false,'BLOCKED','보호 또는 긴급 정지 상태입니다.');
 end if;
 for v_row in select p.* from app_private.policies p where p.policy_key like 'schedule.read.%'
 and p.state='active' and (p.expires_at is null or p.expires_at>now())
 and p.data->>'mode'='read_only' and (p.data->>'nextRunAt')::timestamptz<=v_now
 order by (p.data->>'nextRunAt')::timestamptz,p.policy_key limit p_limit for update skip locked
 loop
   -- Only the latest approved revision may generate a job.
   if not exists(select 1 from app_private.entities e where e.id=v_row.approved_by and e.role='admin' and e.status='active')
      or exists(select 1 from app_private.policies p where p.policy_key=v_row.policy_key and p.version>v_row.version) then continue; end if;
   if v_row.data->>'mode' is distinct from 'read_only' then continue; end if;
   v_due:=(v_row.data->>'nextRunAt')::timestamptz;
   v_minutes:=(v_row.data->>'intervalMinutes')::integer;
   if v_due is null or v_due>v_now or v_minutes not between 60 and 43200 then continue; end if;
   -- Collapse missed occurrences to the latest one, retaining its scheduled timestamp.
   v_occurrence:=v_due + make_interval(mins=>v_minutes) * floor(extract(epoch from (v_now-v_due))/(v_minutes*60));
   v_next:=v_occurrence+make_interval(mins=>v_minutes);
   if not exists(select 1 from app_private.tasks t where t.payload->>'scheduleId'=v_row.data->>'scheduleId'
      and t.payload->>'scheduledOccurrence'=extract(epoch from v_occurrence)::text) then
     insert into app_private.tasks(title,kind,status,priority,objective,risk,verification_level,payload)
     values(v_row.data->>'title','EXECUTE','open',50,v_row.data->>'objective','LOW',
       (app_private.effective_verification_level('LOW',1,'EXECUTE')->>'level')::smallint,
       jsonb_build_object('source','read_schedule','scheduleId',v_row.data->>'scheduleId','scheduledAt',to_char(v_occurrence at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'scheduledOccurrence',extract(epoch from v_occurrence)::text,
       'constraints',jsonb_build_array('읽기 전용','결제·게시·신청·거래 금지'),'allowed_actions',jsonb_build_array('read_public')))
     returning id into v_task;
     insert into app_private.events(actor_entity_id,event_type,target_type,target_id,payload)
     values(p_actor,'schedule.task_created','task',v_task,jsonb_build_object('scheduleId',v_row.data->>'scheduleId','scheduledAt',v_occurrence));
     v_created:=v_created+1;
   end if;
   update app_private.policies set data=jsonb_set(data,'{nextRunAt}',to_jsonb(v_next),true) where id=v_row.id;
 end loop;
 return app_private.json_response(true,'OK','일정 점검 완료',jsonb_build_object('created',v_created,'observedAt',v_now));
end;
$$;
create or replace function public.v1_read_schedule_tick(p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_actor app_private.entities;
begin
 v_actor:=app_private.current_entity();
 if v_actor.id is null or v_actor.role <> 'admin' then return app_private.json_response(false,'FORBIDDEN','관리자 전용입니다.'); end if;
 return app_private.run_read_schedule_tick(v_actor.id,p_limit);
end;
$$;
create or replace function public.v1_read_schedule_tick_scheduler(p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
 if auth.uid() is not null then return app_private.json_response(false,'FORBIDDEN','스케줄러 전용입니다.'); end if;
 return app_private.run_read_schedule_tick(null,p_limit);
end;
$$;
revoke all on function public.v1_save_read_schedule(uuid,text,text,integer,timestamptz,boolean,integer) from public,anon,authenticated;
grant execute on function public.v1_save_read_schedule(uuid,text,text,integer,timestamptz,boolean,integer) to authenticated;
revoke all on function public.v1_list_read_schedules() from public,anon,authenticated;
grant execute on function public.v1_list_read_schedules() to authenticated;
revoke all on function app_private.run_read_schedule_tick(uuid,integer) from public,anon,authenticated;
revoke all on function public.v1_read_schedule_tick(integer) from public,anon,authenticated;
grant execute on function public.v1_read_schedule_tick(integer) to authenticated;
revoke all on function public.v1_read_schedule_tick_scheduler(integer) from public,anon,authenticated;
grant execute on function public.v1_read_schedule_tick_scheduler(integer) to service_role;

-- Never put a lease with a prepared/committed external effect back in the queue.
create or replace function app_private.reclaim_expired_leases_impl(
  p_actor uuid,
  p_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row app_private.tasks;
  v_updated app_private.tasks;
  v_ids uuid[] := array[]::uuid[];
  v_count integer := 0;
  v_effect_pending boolean;
  v_next_status text;
begin
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '회수 건수는 1건 이상 200건 이하여야 합니다.',
      jsonb_build_object('field', 'p_limit')
    );
  end if;

  for v_row in
    select tk.*
      from app_private.tasks tk
     where tk.status = 'claimed'
       and tk.locked_until is not null
       and tk.locked_until <= now()
     order by tk.locked_until asc
     limit p_limit
     for update skip locked
  loop
    select exists(select 1 from app_private.effect_keys e where e.task_id=v_row.id and e.state in ('prepared','committed'))
      into v_effect_pending;
    v_next_status := case when v_effect_pending then 'blocked' else 'open' end;
    update app_private.tasks tk
       set status = v_next_status,
           failure_code = case when v_effect_pending then 'EXTERNAL_EFFECT_UNKNOWN' else tk.failure_code end,
           claimed_by = null,
           -- `v1_claim_task` copies the claimant into assigned_to; drop that
           -- implicit assignment so the reclaimed task is really available.
           assigned_to = case when tk.assigned_to = tk.claimed_by then null else tk.assigned_to end,
           locked_until = null,
           lease_started_at = null,
           last_heartbeat_at = null,
           heartbeat_count = 0,
           version = tk.version + 1
     where tk.id = v_row.id
    returning * into v_updated;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
    values (
      p_actor,
      'task.lease_reclaimed',
      'task',
      v_updated.id,
      jsonb_build_object(
        'reason', case when v_effect_pending then 'EXTERNAL_EFFECT_UNKNOWN' else 'LEASE_EXPIRED' end,
        'nextStatus', v_next_status,
        'previousClaimedBy', v_row.claimed_by,
        'leaseExpiredAt', v_row.locked_until,
        'lastHeartbeatAt', v_row.last_heartbeat_at,
        'heartbeatCount', v_row.heartbeat_count,
        'attemptCount', v_updated.attempt_count,
        'checkpointKept', v_updated.checkpoint <> '{}'::jsonb,
        'version', v_updated.version
      )
    );

    v_ids := v_ids || v_updated.id;
    v_count := v_count + 1;
  end loop;

  return app_private.json_response(
    true,
    'OK',
    case when v_count = 0 then '회수할 만료 임대가 없습니다.' else '만료된 임대를 회수했습니다.' end,
    jsonb_build_object(
      'reclaimed', v_count,
      'taskIds', to_jsonb(v_ids),
      'batchLimit', p_limit
    )
  );
end;
$$;
