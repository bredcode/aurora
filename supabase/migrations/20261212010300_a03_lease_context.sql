-- A03: narrow, bounded context for an authenticated live lease. No generic
-- workspace/project memory until authoritative membership is implemented.
create or replace function public.v1_get_task_context(p_task_id uuid, p_lease_token uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app_private.entities;
  v_task app_private.tasks;
  v_record record;
  v_item jsonb;
  v_used integer := 0;
  v_budget integer := 12288;
  v_memory jsonb := '[]'::jsonb;
  v_predecessors jsonb := '[]'::jsonb;
  v_truncated boolean := false;
begin
  v_actor := app_private.current_entity();
  if v_actor.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;
  select t.* into v_task from app_private.tasks t where t.id = p_task_id;
  if v_task.id is null or v_actor.role not in ('admin', 'agent')
     or v_task.status <> 'claimed' or v_task.locked_until <= now()
     or (v_actor.role <> 'admin' and (
       v_task.claimed_by is distinct from v_actor.id or p_lease_token is null
       or v_task.lease_token is distinct from p_lease_token
     )) then
    return app_private.json_response(false, 'FORBIDDEN', '유효한 업무 임대가 필요합니다.');
  end if;

  -- Explicit dependencies in the same root and thread only. Do not return raw
  -- result JSON or unrelated thread messages. A VERIFY target can be submitted
  -- rather than done, as the verifier exists to decide its result.
  for v_record in
    select distinct on (r.task_id) r.id, t.title, r.summary, r.status,
           r.body ->> 'body' as body_text, r.body ->> 'sourceUrl' as source_url,
           r.body ->> 'observedAt' as observed_at, r.created_at
      from app_private.tasks t join app_private.reports r on r.task_id = t.id
     where t.id = any(v_task.depends_on)
       and v_task.root_task_id is not null and t.root_task_id = v_task.root_task_id
       and t.thread_id is not distinct from v_task.thread_id
       and (t.status = 'done' or (v_task.kind = 'VERIFY' and t.id = v_task.verification_target_task_id and t.status = 'submitted'))
       and r.kind in ('result', 'correction') and r.status in ('submitted', 'verified')
       and not app_private.looks_like_secret(r.summary)
       and not app_private.looks_like_secret(coalesce(r.body ->> 'body',''))
       and not app_private.looks_like_secret(coalesce(r.body ->> 'sourceUrl',''))
     order by r.task_id, r.created_at desc, r.id
     limit 13
  loop
    if jsonb_array_length(v_predecessors) >= 12 then v_truncated := true; exit; end if;
    v_item := jsonb_build_object('id', v_record.id, 'title', left(v_record.title, 200),
      'text', left(v_record.summary || E'\n' || coalesce(v_record.body_text,''), 1200),
      'state', v_record.status, 'sourceReportId', v_record.id,
      'sourceUrl', left(v_record.source_url, 512),
      'observedAt', left(coalesce(v_record.observed_at, v_record.created_at::text), 64));
    if v_used + octet_length(v_item::text) > v_budget then v_truncated := true; exit; end if;
    v_used := v_used + octet_length(v_item::text);
    v_predecessors := v_predecessors || jsonb_build_array(v_item);
  end loop;

  for v_record in
    select k.id,k.title,k.key,k.body_md,k.truth_state,k.source_report_id,k.version
      from app_private.knowledge k
     where k.status = 'active' and k.valid_from <= now()
       and (k.valid_until is null or k.valid_until > now())
       and k.truth_state in ('user_directive','verified_fact','observed')
       and k.sensitivity in ('public','internal')
       and (
         (k.scope = 'task' and k.scope_entity_id = v_task.id)
         or (k.scope = 'agent' and k.workspace_id is null and k.project_id is null
             and (k.agent_id = v_actor.id or k.scope_entity_id = v_actor.id))
         or (k.scope = 'global' and k.sensitivity = 'public' and k.workspace_id is null
             and k.project_id is null and k.scope_entity_id is null and k.agent_id is null)
       )
       and not app_private.looks_like_secret(k.body_md)
       and not app_private.looks_like_secret(coalesce(k.title,k.key))
     order by case k.scope when 'task' then 0 when 'agent' then 1 else 2 end,
              case k.truth_state when 'user_directive' then 0 when 'verified_fact' then 1 else 2 end,
              k.valid_from desc,k.version desc,k.id
     limit 13
  loop
    if jsonb_array_length(v_memory) >= 12 then v_truncated := true; exit; end if;
    v_item := jsonb_build_object('id',v_record.id,'title',left(coalesce(v_record.title,v_record.key),200),
      'text',left(v_record.body_md,1000),'state',v_record.truth_state,
      'sourceReportId',v_record.source_report_id,'version',v_record.version);
    if v_used + octet_length(v_item::text) > v_budget then v_truncated := true; exit; end if;
    v_used := v_used + octet_length(v_item::text);
    v_memory := v_memory || jsonb_build_array(v_item);
  end loop;
  return app_private.json_response(true,'OK','OK',jsonb_build_object(
    'taskId',v_task.id,'memory',v_memory,'predecessors',v_predecessors,
    'usedBytes',v_used,'budgetBytes',v_budget,'truncated',v_truncated,
    'scopeNote','업무·본인 에이전트·공개 전역 기억만 자동 제공. workspace/project 및 민감 기억은 별도 권한 검증 전 제외.'
  ));
end;
$$;
revoke all on function public.v1_get_task_context(uuid,uuid) from public,anon,authenticated;
grant execute on function public.v1_get_task_context(uuid,uuid) to authenticated;
