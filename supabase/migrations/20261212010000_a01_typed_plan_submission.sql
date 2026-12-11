-- A01: preserve the existing DAG and lease contracts; add validated optional node metadata and typed result guard.
-- No change to the P7 protection wrapper or existing function signatures.
create or replace function app_private.submit_plan_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_task_graph jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan app_private.tasks;
  v_root uuid;
  v_root_count integer;
  v_nodes jsonb;
  v_node jsonb;
  v_row record;
  v_keys text[];
  v_key text;
  v_dep text;
  v_deps uuid[];
  v_levels jsonb := '{}'::jsonb;
  v_ids jsonb := '{}'::jsonb;
  v_changed boolean;
  v_pass integer;
  v_count integer;
  v_level integer;
  v_max_level integer := 0;
  v_max_depth integer := app_private.policy_limit('limit.plan_max_depth', 3);
  v_max_children integer := app_private.policy_limit('limit.plan_child_tasks', 12);
  v_max_root integer := app_private.policy_limit('limit.root_workflow_tasks', 40);
  v_round_limit integer := app_private.policy_limit('limit.verification_rounds', 3);
  v_eff jsonb;
  v_status text;
  v_priority smallint;
  v_due_at timestamptz;
  v_field text;
  v_child uuid;
  v_child_ids uuid[] := '{}'::uuid[];
  v_adjustments jsonb := '[]'::jsonb;
  v_verify_targets uuid[] := '{}'::uuid[];
  v_verify_target uuid;
  v_target jsonb;
  v_report_id uuid;
  v_created jsonb;
  v_summary text;
  v_node_kind text;
  v_node_risk text;
  v_proposed smallint;
begin
  if p_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 계획을 등록할 수 없습니다.');
  end if;

  if p_task_id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '계획 업무 ID가 필요합니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  -- Lock the PLAN row: one registration per plan task, and root budget is
  -- counted under the same lock (§4.3 "잠금 후 원자적으로 차감").
  select t.* into v_plan from app_private.tasks t where t.id = p_task_id for update;

  if v_plan.id is null then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '그 계획 업무를 찾을 수 없습니다.',
      jsonb_build_object('field', 'p_task_id')
    );
  end if;

  if v_plan.kind <> 'PLAN' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'PLAN 업무만 계획을 등록할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_A_PLAN_TASK')
    );
  end if;

  if p_entity.role <> 'admin' and v_plan.claimed_by is distinct from p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 계획 업무만 등록할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
  end if;

  if v_plan.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 계획 업무만 등록할 수 있습니다. 먼저 가져오세요.',
      jsonb_build_object('reason', 'PLAN_NOT_CLAIMED', 'status', v_plan.status)
    );
  end if;

  if p_entity.role <> 'admin'
     and v_plan.locked_until is not null
     and v_plan.locked_until <= now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
      jsonb_build_object('reason', 'LEASE_EXPIRED')
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_plan.version then
    return app_private.json_response(
      false,
      'CONFLICT',
      '업무가 그 사이 바뀌었습니다. 최신 상태를 다시 읽고 시도하세요.',
      jsonb_build_object('reason', 'VERSION_MISMATCH', 'currentVersion', v_plan.version)
    );
  end if;

  if exists (select 1 from app_private.tasks t where t.parent_task_id = v_plan.id) then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 하위 업무가 등록된 계획입니다.',
      jsonb_build_object('reason', 'PLAN_ALREADY_REGISTERED')
    );
  end if;

  if p_task_graph is null
     or coalesce(jsonb_typeof(p_task_graph), 'null') <> 'object'
     or pg_column_size(p_task_graph) > 65536 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '계획 본문은 64KiB 이하의 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_task_graph')
    );
  end if;

  v_nodes := p_task_graph -> 'nodes';

  if coalesce(jsonb_typeof(v_nodes), 'null') <> 'array' then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'task_graph.nodes 배열이 필요합니다.',
      jsonb_build_object('field', 'p_task_graph', 'reason', 'NODES_REQUIRED')
    );
  end if;

  v_count := jsonb_array_length(v_nodes);

  if v_count < 1 then
    return app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '하위 업무가 최소 1개 필요합니다.',
      jsonb_build_object('reason', 'NO_NODES')
    );
  end if;

  if v_count > v_max_children then
    return app_private.plan_graph_error(
      'CHILD_LIMIT',
      jsonb_build_object('count', v_count, 'limit', v_max_children)
    );
  end if;

  -- Node shape, keys and dependency names.
  v_keys := '{}'::text[];

  for v_node in select value from jsonb_array_elements(v_nodes) loop
    if coalesce(jsonb_typeof(v_node), 'null') <> 'object' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('index', v_keys));
    end if;

    v_key := v_node ->> 'key';

    if v_key is null or v_key !~ '^[a-z0-9][a-z0-9_-]{0,31}$' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('field', 'key', 'value', v_key));
    end if;

    if v_key = any (v_keys) then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('field', 'key', 'reason', 'DUPLICATE_KEY', 'value', v_key));
    end if;

    v_keys := v_keys || v_key;
  end loop;

  for v_node in select value from jsonb_array_elements(v_nodes) loop
    v_key := v_node ->> 'key';

    if character_length(coalesce(v_node ->> 'title', '')) = 0
       or character_length(v_node ->> 'title') > 200 then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'title'));
    end if;

    v_node_kind := coalesce(v_node ->> 'kind', 'EXECUTE');

    if v_node_kind not in ('EXECUTE', 'VERIFY', 'SYNTHESIZE') then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'kind', 'value', v_node_kind)
      );
    end if;

    v_node_risk := coalesce(v_node ->> 'risk', 'LOW');

    if coalesce(jsonb_typeof(v_node -> 'verification_level'), 'null') not in ('null', 'number') then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'verification_level')
      );
    end if;

    if v_node_risk not in ('LOW', 'MEDIUM', 'HIGH', 'BLOCKED') then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'risk', 'value', v_node_risk)
      );
    end if;

    if character_length(coalesce(v_node ->> 'objective', '')) > 2000 then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'objective'));
    end if;

    if v_node ? 'priority' and (jsonb_typeof(v_node -> 'priority') <> 'number' or coalesce(v_node ->> 'priority', '') !~ '^(0|[1-9][0-9]?|100)
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on'));
    end if;

    if jsonb_typeof(v_node -> 'depends_on') = 'array' then
      if jsonb_array_length(v_node -> 'depends_on') > 20 then
        return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on', 'reason', 'TOO_MANY'));
      end if;

      for v_dep in select jsonb_array_elements_text(v_node -> 'depends_on') loop
        if v_dep = v_key then
          return app_private.plan_graph_error('CYCLE', jsonb_build_object('key', v_key, 'selfDependency', true));
        end if;

        if not (v_dep = any (v_keys)) then
          return app_private.plan_graph_error(
            'UNKNOWN_DEPENDENCY',
            jsonb_build_object('key', v_key, 'dependency', v_dep)
          );
        end if;
      end loop;
    end if;

    if coalesce(jsonb_typeof(v_node -> 'required_capabilities'), 'null') not in ('null', 'array') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'required_capabilities'));
    end if;

    if jsonb_typeof(v_node -> 'required_capabilities') = 'array'
       and jsonb_array_length(v_node -> 'required_capabilities') > 12 then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'required_capabilities', 'reason', 'TOO_MANY')
      );
    end if;

    if v_node_kind = 'VERIFY' then
      if coalesce(v_node ->> 'verify_target', '') = '' then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'MISSING'));
      end if;

      if not (coalesce(v_node -> 'depends_on', '[]'::jsonb) ? (v_node ->> 'verify_target')) then
        return app_private.plan_graph_error(
          'VERIFY_TARGET',
          jsonb_build_object('key', v_key, 'target', v_node ->> 'verify_target', 'reason', 'NOT_A_DEPENDENCY')
        );
      end if;

      if not ((v_node ->> 'verify_target') = any (v_keys)) then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'UNKNOWN_TARGET'));
      end if;
    elsif coalesce(v_node ->> 'verify_target', '') <> '' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'verify_target'));
    end if;
  end loop;

  -- DAG levels; a level that keeps growing means a cycle.
  for v_pass in 1 .. (v_count + 1) loop
    v_changed := false;

    for v_node in select value from jsonb_array_elements(v_nodes) loop
      v_key := v_node ->> 'key';
      v_level := 1;

      for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
        v_level := greatest(v_level, coalesce((v_levels ->> v_dep)::integer, 0) + 1);
      end loop;

      if coalesce((v_levels ->> v_key)::integer, 0) <> v_level then
        v_levels := jsonb_set(v_levels, array[v_key], to_jsonb(v_level), true);
        v_changed := true;
      end if;
    end loop;

    if not v_changed then
      exit;
    end if;
  end loop;

  if v_changed then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  select coalesce(max(x.v::integer), 0)
    into v_max_level
    from jsonb_each_text(v_levels) as x(k, v);

  if v_max_level > v_count then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  if v_plan.depth + v_max_level > v_max_depth then
    return app_private.plan_graph_error(
      'DEPTH_EXCEEDED',
      jsonb_build_object('planDepth', v_plan.depth, 'graphDepth', v_max_level, 'limit', v_max_depth)
    );
  end if;

  v_root := coalesce(v_plan.root_task_id, v_plan.id);

  if v_root <> v_plan.id then
    perform 1 from app_private.tasks t where t.id = v_root for update;
  end if;

  select count(*)::integer
    into v_root_count
    from app_private.tasks t
   where t.id = v_root or t.root_task_id = v_root;

  if v_root_count + v_count > v_max_root then
    return app_private.plan_graph_error(
      'ROOT_BUDGET',
      jsonb_build_object('existing', v_root_count, 'new', v_count, 'limit', v_max_root)
    );
  end if;

  -- Insert in level order so a dependency id always exists first.
  for v_row in
    select n.value as node, coalesce((v_levels ->> (n.value ->> 'key'))::integer, 1) as lvl
      from jsonb_array_elements(v_nodes) as n(value)
     order by lvl asc, (n.value ->> 'key') asc
  loop
    v_node := v_row.node;
    v_key := v_node ->> 'key';
    v_priority := coalesce((v_node ->> 'priority')::smallint, v_plan.priority);
    v_due_at := (v_node ->> 'due_at')::timestamptz;
    v_node_kind := coalesce(v_node ->> 'kind', 'EXECUTE');
    v_node_risk := coalesce(v_node ->> 'risk', 'LOW');
    v_proposed := least(greatest(coalesce((v_node ->> 'verification_level')::smallint, 0), 0), 4);

    v_eff := app_private.effective_verification_level(v_node_risk, v_proposed, v_node_kind);

    if (v_eff ->> 'adjusted')::boolean then
      v_adjustments := v_adjustments || jsonb_build_array(
        jsonb_build_object(
          'key', v_key,
          'field', 'verification_level',
          'proposed', v_proposed,
          'effective', (v_eff ->> 'level')::integer,
          'reason', v_eff ->> 'reason'
        )
      );
    end if;

    v_deps := '{}'::uuid[];

    for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
      v_deps := v_deps || (v_ids ->> v_dep)::uuid;
    end loop;

    v_verify_target := null;

    if v_node_kind = 'VERIFY' then
      v_verify_target := (v_ids ->> (v_node ->> 'verify_target'))::uuid;
      v_verify_targets := v_verify_targets || v_verify_target;
    end if;

    v_status := case when cardinality(v_deps) = 0 then 'open' else 'waiting_dependency' end;

    insert into app_private.tasks (
      title, kind, status, priority, objective, risk, verification_level,
      required_capabilities, depends_on, depth, parent_task_id, root_task_id,
      thread_id, payload, verification_target_task_id, due_at
    )
    values (
      btrim(v_node ->> 'title'),
      v_node_kind,
      v_status,
      v_priority,
      nullif(left(coalesce(v_node ->> 'objective', ''), 2000), ''),
      v_node_risk,
      (v_eff ->> 'level')::smallint,
      coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(coalesce(v_node -> 'required_capabilities', '[]'::jsonb)) as value),
        '{}'::text[]
      ),
      v_deps,
      (v_plan.depth + v_row.lvl)::smallint,
      v_plan.id,
      v_root,
      v_plan.thread_id,
      jsonb_build_object(
        'source', 'plan',
        'planTaskId', v_plan.id,
        'planKey', v_key,
        'difficulty', coalesce(v_node ->> 'difficulty', 'MEDIUM'),
        'constraints', coalesce(v_node -> 'constraints', '[]'::jsonb),
        'acceptance', coalesce(v_node -> 'acceptance', '[]'::jsonb),
        'allowed_actions', coalesce(v_node -> 'allowed_actions', '[]'::jsonb)
      ),
      v_verify_target, v_due_at
    )
    returning id into v_child;

    v_ids := jsonb_set(v_ids, array[v_key], to_jsonb(v_child), true);
    v_child_ids := v_child_ids || v_child;
  end loop;

  -- An explicit VERIFY node means the target gets independent verification at
  -- least (level 2). A higher level the planner already requested is kept.
  if cardinality(v_verify_targets) > 0 then
    with bumped as (
      update app_private.tasks t
         set verification_level = 2,
             version = t.version + 1
       where t.id = any (v_verify_targets)
         and t.verification_level < 2
      returning t.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.verification_raised', 'task', b.id,
           jsonb_build_object('to', 2, 'reason', 'EXPLICIT_VERIFIER')
      from bumped b;

  end if;

  v_summary := left(
    '계획 등록: ' || v_count || '개 하위 업무'
      || coalesce(' · ' || nullif(p_task_graph ->> 'goal', ''), '')
      || coalesce(' · ' || nullif(p_task_graph ->> 'intent', ''), ''),
    4000
  );

  insert into app_private.reports (
    task_id, thread_id, author_entity_id, kind, status, summary, body, metadata
  )
  values (
    v_plan.id,
    v_plan.thread_id,
    p_entity.id,
    'result',
    'submitted',
    v_summary,
    p_task_graph,
    jsonb_build_object(
      'schema', 'aurora.plan-graph.v1',
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'policyAdjustments', v_adjustments
    )
  )
  returning id into v_report_id;

  update app_private.tasks
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = version + 1
   where id = v_plan.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.plan_registered',
    'task',
    v_plan.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'childTaskIds', to_jsonb(v_child_ids),
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'rootTaskId', v_root,
      'rootTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments
    )
  );

  select coalesce(jsonb_agg(app_private.task_brief_json(t) order by t.depth asc, t.created_at asc), '[]'::jsonb)
    into v_created
    from app_private.tasks t
   where t.id = any (v_child_ids);

  return app_private.json_response(
    true,
    'OK',
    '계획을 등록했습니다.',
    jsonb_build_object(
      'planTaskId', v_plan.id,
      'reportId', v_report_id,
      'nodes', v_created,
      'createdCount', v_count,
      'rootTaskId', v_root,
      'rootWorkflowTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments,
      'budget', jsonb_build_object(
        'maxChildTasks', v_max_children,
        'maxDepth', v_max_depth,
        'maxRootWorkflowTasks', v_max_root,
        'verificationRounds', v_round_limit
      )
    )
  );
end;
$$;) then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'priority'));
    end if;
    if v_node ? 'difficulty' and coalesce(v_node ->> 'difficulty', '') not in ('LOW', 'MEDIUM', 'HIGH') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'difficulty'));
    end if;
    if v_node ? 'due_at' then
      if coalesce(v_node ->> 'due_at', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on'));
    end if;

    if jsonb_typeof(v_node -> 'depends_on') = 'array' then
      if jsonb_array_length(v_node -> 'depends_on') > 20 then
        return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on', 'reason', 'TOO_MANY'));
      end if;

      for v_dep in select jsonb_array_elements_text(v_node -> 'depends_on') loop
        if v_dep = v_key then
          return app_private.plan_graph_error('CYCLE', jsonb_build_object('key', v_key, 'selfDependency', true));
        end if;

        if not (v_dep = any (v_keys)) then
          return app_private.plan_graph_error(
            'UNKNOWN_DEPENDENCY',
            jsonb_build_object('key', v_key, 'dependency', v_dep)
          );
        end if;
      end loop;
    end if;

    if coalesce(jsonb_typeof(v_node -> 'required_capabilities'), 'null') not in ('null', 'array') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'required_capabilities'));
    end if;

    if jsonb_typeof(v_node -> 'required_capabilities') = 'array'
       and jsonb_array_length(v_node -> 'required_capabilities') > 12 then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'required_capabilities', 'reason', 'TOO_MANY')
      );
    end if;

    if v_node_kind = 'VERIFY' then
      if coalesce(v_node ->> 'verify_target', '') = '' then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'MISSING'));
      end if;

      if not (coalesce(v_node -> 'depends_on', '[]'::jsonb) ? (v_node ->> 'verify_target')) then
        return app_private.plan_graph_error(
          'VERIFY_TARGET',
          jsonb_build_object('key', v_key, 'target', v_node ->> 'verify_target', 'reason', 'NOT_A_DEPENDENCY')
        );
      end if;

      if not ((v_node ->> 'verify_target') = any (v_keys)) then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'UNKNOWN_TARGET'));
      end if;
    elsif coalesce(v_node ->> 'verify_target', '') <> '' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'verify_target'));
    end if;
  end loop;

  -- DAG levels; a level that keeps growing means a cycle.
  for v_pass in 1 .. (v_count + 1) loop
    v_changed := false;

    for v_node in select value from jsonb_array_elements(v_nodes) loop
      v_key := v_node ->> 'key';
      v_level := 1;

      for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
        v_level := greatest(v_level, coalesce((v_levels ->> v_dep)::integer, 0) + 1);
      end loop;

      if coalesce((v_levels ->> v_key)::integer, 0) <> v_level then
        v_levels := jsonb_set(v_levels, array[v_key], to_jsonb(v_level), true);
        v_changed := true;
      end if;
    end loop;

    if not v_changed then
      exit;
    end if;
  end loop;

  if v_changed then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  select coalesce(max(x.v::integer), 0)
    into v_max_level
    from jsonb_each_text(v_levels) as x(k, v);

  if v_max_level > v_count then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  if v_plan.depth + v_max_level > v_max_depth then
    return app_private.plan_graph_error(
      'DEPTH_EXCEEDED',
      jsonb_build_object('planDepth', v_plan.depth, 'graphDepth', v_max_level, 'limit', v_max_depth)
    );
  end if;

  v_root := coalesce(v_plan.root_task_id, v_plan.id);

  if v_root <> v_plan.id then
    perform 1 from app_private.tasks t where t.id = v_root for update;
  end if;

  select count(*)::integer
    into v_root_count
    from app_private.tasks t
   where t.id = v_root or t.root_task_id = v_root;

  if v_root_count + v_count > v_max_root then
    return app_private.plan_graph_error(
      'ROOT_BUDGET',
      jsonb_build_object('existing', v_root_count, 'new', v_count, 'limit', v_max_root)
    );
  end if;

  v_priority := v_plan.priority;

  -- Insert in level order so a dependency id always exists first.
  for v_row in
    select n.value as node, coalesce((v_levels ->> (n.value ->> 'key'))::integer, 1) as lvl
      from jsonb_array_elements(v_nodes) as n(value)
     order by lvl asc, (n.value ->> 'key') asc
  loop
    v_node := v_row.node;
    v_key := v_node ->> 'key';
    v_node_kind := coalesce(v_node ->> 'kind', 'EXECUTE');
    v_node_risk := coalesce(v_node ->> 'risk', 'LOW');
    v_proposed := least(greatest(coalesce((v_node ->> 'verification_level')::smallint, 0), 0), 4);

    v_eff := app_private.effective_verification_level(v_node_risk, v_proposed, v_node_kind);

    if (v_eff ->> 'adjusted')::boolean then
      v_adjustments := v_adjustments || jsonb_build_array(
        jsonb_build_object(
          'key', v_key,
          'field', 'verification_level',
          'proposed', v_proposed,
          'effective', (v_eff ->> 'level')::integer,
          'reason', v_eff ->> 'reason'
        )
      );
    end if;

    v_deps := '{}'::uuid[];

    for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
      v_deps := v_deps || (v_ids ->> v_dep)::uuid;
    end loop;

    v_verify_target := null;

    if v_node_kind = 'VERIFY' then
      v_verify_target := (v_ids ->> (v_node ->> 'verify_target'))::uuid;
      v_verify_targets := v_verify_targets || v_verify_target;
    end if;

    v_status := case when cardinality(v_deps) = 0 then 'open' else 'waiting_dependency' end;

    insert into app_private.tasks (
      title, kind, status, priority, objective, risk, verification_level,
      required_capabilities, depends_on, depth, parent_task_id, root_task_id,
      thread_id, payload, verification_target_task_id
    )
    values (
      btrim(v_node ->> 'title'),
      v_node_kind,
      v_status,
      v_priority,
      nullif(left(coalesce(v_node ->> 'objective', ''), 2000), ''),
      v_node_risk,
      (v_eff ->> 'level')::smallint,
      coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(coalesce(v_node -> 'required_capabilities', '[]'::jsonb)) as value),
        '{}'::text[]
      ),
      v_deps,
      (v_plan.depth + v_row.lvl)::smallint,
      v_plan.id,
      v_root,
      v_plan.thread_id,
      jsonb_build_object(
        'source', 'plan',
        'planTaskId', v_plan.id,
        'planKey', v_key
      ),
      v_verify_target
    )
    returning id into v_child;

    v_ids := jsonb_set(v_ids, array[v_key], to_jsonb(v_child), true);
    v_child_ids := v_child_ids || v_child;
  end loop;

  -- An explicit VERIFY node means the target gets independent verification at
  -- least (level 2). A higher level the planner already requested is kept.
  if cardinality(v_verify_targets) > 0 then
    with bumped as (
      update app_private.tasks t
         set verification_level = 2,
             version = t.version + 1
       where t.id = any (v_verify_targets)
         and t.verification_level < 2
      returning t.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.verification_raised', 'task', b.id,
           jsonb_build_object('to', 2, 'reason', 'EXPLICIT_VERIFIER')
      from bumped b;

  end if;

  v_summary := left(
    '계획 등록: ' || v_count || '개 하위 업무'
      || coalesce(' · ' || nullif(p_task_graph ->> 'goal', ''), '')
      || coalesce(' · ' || nullif(p_task_graph ->> 'intent', ''), ''),
    4000
  );

  insert into app_private.reports (
    task_id, thread_id, author_entity_id, kind, status, summary, body, metadata
  )
  values (
    v_plan.id,
    v_plan.thread_id,
    p_entity.id,
    'result',
    'submitted',
    v_summary,
    p_task_graph,
    jsonb_build_object(
      'schema', 'aurora.plan-graph.v1',
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'policyAdjustments', v_adjustments
    )
  )
  returning id into v_report_id;

  update app_private.tasks
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = version + 1
   where id = v_plan.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.plan_registered',
    'task',
    v_plan.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'childTaskIds', to_jsonb(v_child_ids),
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'rootTaskId', v_root,
      'rootTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments
    )
  );

  select coalesce(jsonb_agg(app_private.task_brief_json(t) order by t.depth asc, t.created_at asc), '[]'::jsonb)
    into v_created
    from app_private.tasks t
   where t.id = any (v_child_ids);

  return app_private.json_response(
    true,
    'OK',
    '계획을 등록했습니다.',
    jsonb_build_object(
      'planTaskId', v_plan.id,
      'reportId', v_report_id,
      'nodes', v_created,
      'createdCount', v_count,
      'rootTaskId', v_root,
      'rootWorkflowTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments,
      'budget', jsonb_build_object(
        'maxChildTasks', v_max_children,
        'maxDepth', v_max_depth,
        'maxRootWorkflowTasks', v_max_root,
        'verificationRounds', v_round_limit
      )
    )
  );
end;
$$; then
        return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'due_at'));
      end if;
      begin
        v_due_at := (v_node ->> 'due_at')::timestamptz;
        if not isfinite(v_due_at) then
          return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'due_at'));
        end if;
      exception when datetime_field_overflow or invalid_datetime_format then
        return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'due_at'));
      end;
    end if;
    foreach v_field in array array['constraints', 'acceptance', 'allowed_actions'] loop
      if v_node ? v_field then
        if jsonb_typeof(v_node -> v_field) <> 'array' then
          return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', v_field));
        end if;
        if jsonb_array_length(v_node -> v_field) > 30 or exists (
          select 1 from jsonb_array_elements(v_node -> v_field) as item(value)
           where jsonb_typeof(item.value) <> 'string' or length(item.value #>> '{}') > 2000
        ) then
          return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', v_field));
        end if;
      end if;
    end loop;

    if coalesce(jsonb_typeof(v_node -> 'depends_on'), 'null') not in ('null', 'array') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on'));
    end if;

    if jsonb_typeof(v_node -> 'depends_on') = 'array' then
      if jsonb_array_length(v_node -> 'depends_on') > 20 then
        return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'depends_on', 'reason', 'TOO_MANY'));
      end if;

      for v_dep in select jsonb_array_elements_text(v_node -> 'depends_on') loop
        if v_dep = v_key then
          return app_private.plan_graph_error('CYCLE', jsonb_build_object('key', v_key, 'selfDependency', true));
        end if;

        if not (v_dep = any (v_keys)) then
          return app_private.plan_graph_error(
            'UNKNOWN_DEPENDENCY',
            jsonb_build_object('key', v_key, 'dependency', v_dep)
          );
        end if;
      end loop;
    end if;

    if coalesce(jsonb_typeof(v_node -> 'required_capabilities'), 'null') not in ('null', 'array') then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'required_capabilities'));
    end if;

    if jsonb_typeof(v_node -> 'required_capabilities') = 'array'
       and jsonb_array_length(v_node -> 'required_capabilities') > 12 then
      return app_private.plan_graph_error(
        'BAD_NODE',
        jsonb_build_object('key', v_key, 'field', 'required_capabilities', 'reason', 'TOO_MANY')
      );
    end if;

    if v_node_kind = 'VERIFY' then
      if coalesce(v_node ->> 'verify_target', '') = '' then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'MISSING'));
      end if;

      if not (coalesce(v_node -> 'depends_on', '[]'::jsonb) ? (v_node ->> 'verify_target')) then
        return app_private.plan_graph_error(
          'VERIFY_TARGET',
          jsonb_build_object('key', v_key, 'target', v_node ->> 'verify_target', 'reason', 'NOT_A_DEPENDENCY')
        );
      end if;

      if not ((v_node ->> 'verify_target') = any (v_keys)) then
        return app_private.plan_graph_error('VERIFY_TARGET', jsonb_build_object('key', v_key, 'reason', 'UNKNOWN_TARGET'));
      end if;
    elsif coalesce(v_node ->> 'verify_target', '') <> '' then
      return app_private.plan_graph_error('BAD_NODE', jsonb_build_object('key', v_key, 'field', 'verify_target'));
    end if;
  end loop;

  -- DAG levels; a level that keeps growing means a cycle.
  for v_pass in 1 .. (v_count + 1) loop
    v_changed := false;

    for v_node in select value from jsonb_array_elements(v_nodes) loop
      v_key := v_node ->> 'key';
      v_level := 1;

      for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
        v_level := greatest(v_level, coalesce((v_levels ->> v_dep)::integer, 0) + 1);
      end loop;

      if coalesce((v_levels ->> v_key)::integer, 0) <> v_level then
        v_levels := jsonb_set(v_levels, array[v_key], to_jsonb(v_level), true);
        v_changed := true;
      end if;
    end loop;

    if not v_changed then
      exit;
    end if;
  end loop;

  if v_changed then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  select coalesce(max(x.v::integer), 0)
    into v_max_level
    from jsonb_each_text(v_levels) as x(k, v);

  if v_max_level > v_count then
    return app_private.plan_graph_error('CYCLE', jsonb_build_object('nodes', v_keys));
  end if;

  if v_plan.depth + v_max_level > v_max_depth then
    return app_private.plan_graph_error(
      'DEPTH_EXCEEDED',
      jsonb_build_object('planDepth', v_plan.depth, 'graphDepth', v_max_level, 'limit', v_max_depth)
    );
  end if;

  v_root := coalesce(v_plan.root_task_id, v_plan.id);

  if v_root <> v_plan.id then
    perform 1 from app_private.tasks t where t.id = v_root for update;
  end if;

  select count(*)::integer
    into v_root_count
    from app_private.tasks t
   where t.id = v_root or t.root_task_id = v_root;

  if v_root_count + v_count > v_max_root then
    return app_private.plan_graph_error(
      'ROOT_BUDGET',
      jsonb_build_object('existing', v_root_count, 'new', v_count, 'limit', v_max_root)
    );
  end if;

  v_priority := v_plan.priority;

  -- Insert in level order so a dependency id always exists first.
  for v_row in
    select n.value as node, coalesce((v_levels ->> (n.value ->> 'key'))::integer, 1) as lvl
      from jsonb_array_elements(v_nodes) as n(value)
     order by lvl asc, (n.value ->> 'key') asc
  loop
    v_node := v_row.node;
    v_key := v_node ->> 'key';
    v_node_kind := coalesce(v_node ->> 'kind', 'EXECUTE');
    v_node_risk := coalesce(v_node ->> 'risk', 'LOW');
    v_proposed := least(greatest(coalesce((v_node ->> 'verification_level')::smallint, 0), 0), 4);

    v_eff := app_private.effective_verification_level(v_node_risk, v_proposed, v_node_kind);

    if (v_eff ->> 'adjusted')::boolean then
      v_adjustments := v_adjustments || jsonb_build_array(
        jsonb_build_object(
          'key', v_key,
          'field', 'verification_level',
          'proposed', v_proposed,
          'effective', (v_eff ->> 'level')::integer,
          'reason', v_eff ->> 'reason'
        )
      );
    end if;

    v_deps := '{}'::uuid[];

    for v_dep in select jsonb_array_elements_text(coalesce(v_node -> 'depends_on', '[]'::jsonb)) loop
      v_deps := v_deps || (v_ids ->> v_dep)::uuid;
    end loop;

    v_verify_target := null;

    if v_node_kind = 'VERIFY' then
      v_verify_target := (v_ids ->> (v_node ->> 'verify_target'))::uuid;
      v_verify_targets := v_verify_targets || v_verify_target;
    end if;

    v_status := case when cardinality(v_deps) = 0 then 'open' else 'waiting_dependency' end;

    insert into app_private.tasks (
      title, kind, status, priority, objective, risk, verification_level,
      required_capabilities, depends_on, depth, parent_task_id, root_task_id,
      thread_id, payload, verification_target_task_id
    )
    values (
      btrim(v_node ->> 'title'),
      v_node_kind,
      v_status,
      v_priority,
      nullif(left(coalesce(v_node ->> 'objective', ''), 2000), ''),
      v_node_risk,
      (v_eff ->> 'level')::smallint,
      coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(coalesce(v_node -> 'required_capabilities', '[]'::jsonb)) as value),
        '{}'::text[]
      ),
      v_deps,
      (v_plan.depth + v_row.lvl)::smallint,
      v_plan.id,
      v_root,
      v_plan.thread_id,
      jsonb_build_object(
        'source', 'plan',
        'planTaskId', v_plan.id,
        'planKey', v_key
      ),
      v_verify_target
    )
    returning id into v_child;

    v_ids := jsonb_set(v_ids, array[v_key], to_jsonb(v_child), true);
    v_child_ids := v_child_ids || v_child;
  end loop;

  -- An explicit VERIFY node means the target gets independent verification at
  -- least (level 2). A higher level the planner already requested is kept.
  if cardinality(v_verify_targets) > 0 then
    with bumped as (
      update app_private.tasks t
         set verification_level = 2,
             version = t.version + 1
       where t.id = any (v_verify_targets)
         and t.verification_level < 2
      returning t.id
    )
    insert into app_private.events (event_type, target_type, target_id, payload)
    select 'task.verification_raised', 'task', b.id,
           jsonb_build_object('to', 2, 'reason', 'EXPLICIT_VERIFIER')
      from bumped b;

  end if;

  v_summary := left(
    '계획 등록: ' || v_count || '개 하위 업무'
      || coalesce(' · ' || nullif(p_task_graph ->> 'goal', ''), '')
      || coalesce(' · ' || nullif(p_task_graph ->> 'intent', ''), ''),
    4000
  );

  insert into app_private.reports (
    task_id, thread_id, author_entity_id, kind, status, summary, body, metadata
  )
  values (
    v_plan.id,
    v_plan.thread_id,
    p_entity.id,
    'result',
    'submitted',
    v_summary,
    p_task_graph,
    jsonb_build_object(
      'schema', 'aurora.plan-graph.v1',
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'policyAdjustments', v_adjustments
    )
  )
  returning id into v_report_id;

  update app_private.tasks
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = version + 1
   where id = v_plan.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.plan_registered',
    'task',
    v_plan.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'childTaskIds', to_jsonb(v_child_ids),
      'nodeCount', v_count,
      'maxLevel', v_max_level,
      'rootTaskId', v_root,
      'rootTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments
    )
  );

  select coalesce(jsonb_agg(app_private.task_brief_json(t) order by t.depth asc, t.created_at asc), '[]'::jsonb)
    into v_created
    from app_private.tasks t
   where t.id = any (v_child_ids);

  return app_private.json_response(
    true,
    'OK',
    '계획을 등록했습니다.',
    jsonb_build_object(
      'planTaskId', v_plan.id,
      'reportId', v_report_id,
      'nodes', v_created,
      'createdCount', v_count,
      'rootTaskId', v_root,
      'rootWorkflowTaskCount', v_root_count + v_count,
      'policyAdjustments', v_adjustments,
      'budget', jsonb_build_object(
        'maxChildTasks', v_max_children,
        'maxDepth', v_max_depth,
        'maxRootWorkflowTasks', v_max_root,
        'verificationRounds', v_round_limit
      )
    )
  );
end;
$$;

create or replace function app_private.submit_task_result_impl(
  p_entity app_private.entities,
  p_task_id uuid,
  p_summary text,
  p_result jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task app_private.tasks;
  v_report_id uuid;
begin
  if p_entity.role not in ('admin', 'agent') then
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

  if p_entity.role <> 'admin' and v_task.claimed_by is distinct from p_entity.id then
    return app_private.json_response(
      false,
      'FORBIDDEN',
      '본인이 가져간 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_task.version then
    return app_private.json_response(
      false,
      'CONFLICT',
      '업무가 그 사이 바뀌었습니다. 최신 상태를 다시 읽고 시도하세요.',
      jsonb_build_object(
        'reason', 'VERSION_MISMATCH',
        'expectedVersion', p_expected_version,
        'currentVersion', v_task.version
      )
    );
  end if;

  if v_task.status in ('submitted', 'done') then
    return app_private.json_response(
      false,
      'CONFLICT',
      '이미 제출된 업무입니다. 정정은 새 보고서로 남깁니다.',
      jsonb_build_object('reason', 'ALREADY_SUBMITTED', 'task', app_private.task_brief_json(v_task))
    );
  end if;

  if v_task.status <> 'claimed' then
    return app_private.json_response(
      false,
      'CONFLICT',
      '가져온(claimed) 상태의 업무만 제출할 수 있습니다.',
      jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'task', app_private.task_brief_json(v_task))
    );
  end if;

  if p_entity.role <> 'admin'
     and v_task.locked_until is not null
     and v_task.locked_until <= now() then
    return app_private.json_response(
      false,
      'CONFLICT',
      '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
      jsonb_build_object('reason', 'LEASE_EXPIRED', 'leaseExpiresAt', v_task.locked_until)
    );
  end if;

  if v_task.kind in ('PLAN', 'VERIFY') then
    return app_private.json_response(false, 'VALIDATION_ERROR', '업무 유형 전용 제출 경로를 사용하세요.',
      jsonb_build_object('reason', 'TYPED_SUBMISSION_REQUIRED', 'kind', v_task.kind));
  end if;

  insert into app_private.reports (task_id, author_entity_id, kind, status, summary, body)
  values (v_task.id, p_entity.id, 'result', 'submitted', btrim(p_summary), p_result)
  returning id into v_report_id;

  update app_private.tasks tk
     set status = 'submitted',
         locked_until = null,
         lease_started_at = null,
         version = tk.version + 1
   where tk.id = v_task.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    p_entity.id,
    'task.submitted',
    'task',
    v_task.id,
    jsonb_build_object(
      'reportId', v_report_id,
      'fromStatus', v_task.status,
      'heartbeatCount', v_task.heartbeat_count,
      'attemptCount', v_task.attempt_count
    )
  );

  return app_private.json_response(
    true,
    'OK',
    '결과를 제출했습니다.',
    jsonb_build_object(
      'reportId', v_report_id,
      'taskStatus', 'submitted',
      'version', v_task.version + 1
    )
  );
end;
$$;
