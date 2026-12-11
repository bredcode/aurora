-- A10: previous matching comparisons lack evidence of complete field coverage; require a new comparison before cutover.
alter table app_private.legacy_migration_comparisons add column complete_contract boolean not null default false;
create or replace function public.v1_record_shadow_comparison(
  p_item_id uuid,
  p_fields jsonb,
  p_note text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_item app_private.legacy_migration_items;
  v_field jsonb;
  v_name text;
  v_legacy jsonb;
  v_aurora jsonb;
  v_total integer := 0;
  v_seen text[] := '{}';
  v_required constant text[] := array['title','url','deadline','category','status','owner','result'];
  v_complete boolean;
  v_matched integer := 0;
  v_differences jsonb := '[]'::jsonb;
  v_result text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_cmp app_private.legacy_migration_comparisons;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '비교 운전 기록은 관리자만 남깁니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_record_shadow_comparison',
      jsonb_build_object('itemId', p_item_id, 'fields', coalesce(p_fields, 'null'::jsonb))::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false, 'RETRY_LATER', '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  select * into v_item from app_private.legacy_migration_items i where i.id = p_item_id for update;

  if v_item.id is null then
    return app_private.json_response(
      false, 'NOT_FOUND', '이관 단위를 찾지 못했습니다.', jsonb_build_object('field', 'p_item_id')
    );
  end if;

  if v_item.stage = 'rolled_back' then
    return app_private.json_response(
      false, 'CONFLICT', '원복된 단위는 비교 운전을 기록하지 않습니다.',
      jsonb_build_object('reason', 'ITEM_ROLLED_BACK', 'itemId', v_item.id)
    );
  end if;

  if p_fields is null or jsonb_typeof(p_fields) <> 'array' then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '비교 항목은 배열이어야 합니다.', jsonb_build_object('field', 'p_fields')
    );
  end if;

  if jsonb_array_length(p_fields) < 1 or jsonb_array_length(p_fields) > 40 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '비교 항목은 1~40개여야 합니다.',
      jsonb_build_object('field', 'p_fields', 'count', jsonb_array_length(p_fields))
    );
  end if;

  if v_note is not null and (character_length(v_note) > 1000 or app_private.looks_like_secret(v_note)) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '메모는 1000자 이하이며 비밀값을 담을 수 없습니다.', jsonb_build_object('field', 'p_note')
    );
  end if;

  for v_field in select value from jsonb_array_elements(p_fields) loop
    if jsonb_typeof(v_field) <> 'object' then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '각 비교 항목은 {field, legacy, aurora} 객체여야 합니다.',
        jsonb_build_object('field', 'p_fields')
      );
    end if;

    v_name := nullif(btrim(coalesce(v_field ->> 'field', '')), '');

    if v_name is null or v_name !~ '^[A-Za-z][A-Za-z0-9_.]{0,60}$' then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '필드 이름은 영문으로 시작하는 1~60자여야 합니다.',
        jsonb_build_object('field', 'p_fields', 'value', v_name)
      );
    end if;

    if not (v_name=any(v_required)) or v_name=any(v_seen) or not (v_field ? 'legacy' and v_field ? 'aurora') then
      return app_private.json_response(false,'VALIDATION_ERROR','비교 필드가 중복되었거나 필수 값이 누락되었습니다.',jsonb_build_object('reason','INVALID_COMPARISON_FIELD','name',v_name));
    end if;
    v_seen := array_append(v_seen,v_name);
    v_legacy := v_field -> 'legacy';
    v_aurora := v_field -> 'aurora';

    if jsonb_typeof(v_legacy) not in ('string', 'number', 'boolean', 'null')
       or jsonb_typeof(v_aurora) not in ('string', 'number', 'boolean', 'null') then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '비교 값은 문자열·숫자·불리언·null 중 하나여야 합니다.',
        jsonb_build_object('field', 'p_fields', 'name', v_name)
      );
    end if;

    if (jsonb_typeof(v_legacy) = 'string' and character_length(v_legacy #>> '{}') > 500)
       or (jsonb_typeof(v_aurora) = 'string' and character_length(v_aurora #>> '{}') > 500) then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '비교 값은 500자 이하여야 합니다.',
        jsonb_build_object('field', 'p_fields', 'name', v_name)
      );
    end if;

    if app_private.looks_like_secret(coalesce(v_legacy #>> '{}', ''))
       or app_private.looks_like_secret(coalesce(v_aurora #>> '{}', '')) then
      return app_private.json_response(
        false, 'VALIDATION_ERROR', '비교 값에 비밀값 모양의 문자열을 넣을 수 없습니다.',
        jsonb_build_object('field', 'p_fields', 'name', v_name)
      );
    end if;

    v_total := v_total + 1;

    if jsonb_typeof(v_legacy) = jsonb_typeof(v_aurora)
       and coalesce(v_legacy #>> '{}', '') = coalesce(v_aurora #>> '{}', '') then
      v_matched := v_matched + 1;
    else
      v_differences := v_differences || jsonb_build_array(jsonb_build_object(
        'field', v_name,
        'legacyType', jsonb_typeof(v_legacy),
        'auroraType', jsonb_typeof(v_aurora),
        'legacy', case when jsonb_typeof(v_legacy) = 'string'
                       then to_jsonb(left(v_legacy #>> '{}', 200)) else v_legacy end,
        'aurora', case when jsonb_typeof(v_aurora) = 'string'
                       then to_jsonb(left(v_aurora #>> '{}', 200)) else v_aurora end
      ));
    end if;
  end loop;

  v_complete := v_seen @> v_required;
  if not v_complete and v_matched=v_total then
    return app_private.json_response(false,'VALIDATION_ERROR','전환에 필요한 7개 필드를 모두 비교해야 합니다.',jsonb_build_object('reason','SHADOW_FIELDS_INCOMPLETE'));
  end if;
  v_result := case when v_matched = v_total then 'match' else 'mismatch' end;

  insert into app_private.legacy_migration_comparisons (
    item_id, batch_id, result, fields_compared, fields_matched, differences, note, compared_by, complete_contract
  ) values (
    v_item.id, v_item.batch_id, v_result, v_total, v_matched, v_differences, v_note, v_entity.id, v_complete
  )
  returning * into v_cmp;

  if v_result = 'match' and v_item.stage = 'imported_readonly' then
    update app_private.legacy_migration_items
       set stage = 'shadow_compared',
           version = version + 1
     where id = v_item.id
    returning * into v_item;
  end if;

  perform app_private.legacy_batch_refresh(v_item.batch_id);
  select * into v_item from app_private.legacy_migration_items i where i.id = v_item.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.shadow_compared',
    'legacy_migration_item',
    v_item.id,
    case when v_result = 'mismatch' then 'warning' else 'info' end,
    jsonb_build_object(
      'result', v_result,
      'fieldsCompared', v_total,
      'fieldsMatched', v_matched,
      'sourceId', v_item.source_id
    )
  );

  v_response := app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'comparison', app_private.legacy_comparison_json(v_cmp),
      'item', app_private.legacy_item_json(v_item),
      'note', case
        when v_result = 'match' then '모든 비교 필드가 일치합니다. 단위 전환 승인의 선행 조건 하나를 채웠습니다. 전환 자체는 사람의 확인이 필요합니다.'
        else '불일치가 있습니다. 원인을 확인하고 레거시 수집본을 다시 읽거나 비교를 다시 기록하세요. 최신 비교가 불일치면 전환은 거절됩니다.'
      end
    )
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function app_private.legacy_cutover_blockers(p_item app_private.legacy_migration_items)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_blockers text[] := '{}';
  v_cmp app_private.legacy_migration_comparisons;
  v_task app_private.tasks;
  v_effect app_private.effect_keys;
begin
  if p_item.id is null then
    return jsonb_build_array('ITEM_NOT_FOUND');
  end if;

  if p_item.stage = 'rolled_back' then
    v_blockers := array_append(v_blockers, 'ITEM_ROLLED_BACK');
    return to_jsonb(v_blockers);
  end if;

  if p_item.stage = 'active_in_aurora' then
    return to_jsonb(v_blockers);
  end if;

  if not p_item.source_verified then
    v_blockers := array_append(v_blockers, 'SOURCE_NOT_VERIFIED');
  end if;

  v_cmp := app_private.legacy_latest_comparison(p_item.id);

  if v_cmp.id is null then
    v_blockers := array_append(v_blockers, 'SHADOW_COMPARISON_REQUIRED');
  elsif v_cmp.result <> 'match' then
    v_blockers := array_append(v_blockers, 'SHADOW_MISMATCH_OPEN');
  elsif not v_cmp.complete_contract then
    v_blockers := array_append(v_blockers, 'SHADOW_FIELDS_INCOMPLETE');
  end if;

  select t.* into v_task from app_private.tasks t where t.id = p_item.task_id;

  if v_task.id is null then
    v_blockers := array_append(v_blockers, 'TASK_MISSING');
  elsif v_task.status not in ('blocked', 'open') then
    v_blockers := array_append(v_blockers, 'TASK_NOT_PARKED');
  end if;

  if p_item.action_kind in ('respond', 'publish') then
    if p_item.effect_key is null then
      v_blockers := array_append(v_blockers, 'EFFECT_KEY_REQUIRED');
    else
      select k.* into v_effect from app_private.effect_keys k where k.effect_key = p_item.effect_key;

      if v_effect.effect_key is not null and v_effect.task_id is distinct from p_item.task_id then
        v_blockers := array_append(v_blockers, 'EFFECT_KEY_TAKEN');
      end if;
    end if;
  end if;

  return to_jsonb(v_blockers);
end;
$$;

create or replace function public.v1_approve_cutover_unit(
  p_item_id uuid,
  p_reason text,
  p_legacy_stopped boolean,
  p_activate boolean default true,
  p_expected_version bigint default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_item app_private.legacy_migration_items;
  v_task app_private.tasks;
  v_cmp app_private.legacy_migration_comparisons;
  v_effect app_private.effect_keys;
  v_blockers jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_activate boolean := coalesce(p_activate, true);
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '단위 전환 승인은 관리자만 합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_approve_cutover_unit',
      jsonb_build_object(
        'itemId', p_item_id,
        'reason', v_reason,
        'legacyStopped', p_legacy_stopped,
        'activate', v_activate
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false, 'CONFLICT', '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false, 'RETRY_LATER', '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  select * into v_item from app_private.legacy_migration_items i where i.id = p_item_id for update;
  v_blockers := app_private.legacy_cutover_blockers(v_item);

  -- A second approval of an already active unit is not an error and not a second
  -- effect: nothing changes and the answer says so (§5.5 one action per key).
  if v_item.id is not null and v_item.stage = 'active_in_aurora' then
    select t.* into v_task from app_private.tasks t where t.id = v_item.task_id;

    insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
    values (
      v_entity.id, 'migration.cutover_replayed', 'legacy_migration_item', v_item.id, 'info',
      jsonb_build_object('reason', 'ALREADY_ACTIVE', 'effectKey', v_item.effect_key, 'taskId', v_item.task_id)
    );

    return app_private.json_response(
      true, 'OK', '이미 전환된 단위입니다. 같은 외부 행동을 다시 실행하지 않습니다.',
      jsonb_build_object(
        'item', app_private.legacy_item_json(v_item),
        'applied', false,
        'alreadyActive', true,
        'taskStatus', v_task.status,
        'note', '중복 승인은 아무 것도 바꾸지 않았습니다. 새 업무나 새 효과 키를 만들지 않았습니다.'
      )
    );
  end if;

  if v_item.id is null then
    return app_private.json_response(
      false, 'NOT_FOUND', '이관 단위를 찾지 못했습니다.', jsonb_build_object('field', 'p_item_id')
    );
  end if;

  if v_reason is null or character_length(v_reason) > 500 or app_private.looks_like_secret(v_reason) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '전환 사유는 1~500자이며 비밀값을 담을 수 없습니다.',
      jsonb_build_object('field', 'p_reason')
    );
  end if;

  if p_legacy_stopped is not true then
    return app_private.json_response(
      false, 'LEGACY_STOP_UNCONFIRMED',
      '레거시 예약 중지 확인이 없어 전환하지 않았습니다. 양쪽이 동시에 실행되면 같은 응모·게시가 두 번 나갑니다.',
      jsonb_build_object(
        'reason', 'LEGACY_STOP_UNCONFIRMED',
        'itemId', v_item.id,
        'sourceId', v_item.source_id,
        'note', '레거시 쪽 예약을 실제로 멈춘 뒤 체크하고 다시 승인하세요. 이 화면은 레거시 예약을 멈추지 않습니다.'
      )
    );
  end if;

  if p_expected_version is not null and p_expected_version <> v_item.version then
    return app_private.json_response(
      false, 'CONFLICT', '다른 곳에서 먼저 바뀐 항목입니다. 새로고침 후 다시 시도하세요.',
      jsonb_build_object('reason', 'VERSION_MISMATCH', 'expected', p_expected_version, 'current', v_item.version)
    );
  end if;

  if v_blockers <> '[]'::jsonb then
    v_cmp := app_private.legacy_latest_comparison(v_item.id);
    return app_private.json_response(
      false,
      case
        when v_item.stage = 'rolled_back' then 'CONFLICT'
        when not v_item.source_verified then 'SOURCE_NOT_VERIFIED'
        when v_cmp.id is null then 'SHADOW_COMPARISON_REQUIRED'
        when v_cmp.result <> 'match' then 'SHADOW_MISMATCH_OPEN'
        when not v_cmp.complete_contract then 'SHADOW_FIELDS_INCOMPLETE'
        else 'CONFLICT'
      end,
      case
        when v_item.stage = 'rolled_back' then '원복된 단위는 먼저 다시 수집해야 전환할 수 있습니다.'
        when not v_item.source_verified then '출처가 확인되지 않은 단위는 전환하지 않습니다.'
        when v_cmp.id is null then '비교 운전 기록이 없어 전환하지 않습니다.'
        when v_cmp.result <> 'match' then '최신 비교에 불일치가 있어 전환하지 않습니다.'
        when not v_cmp.complete_contract then '7개 필드 전체를 다시 비교해야 합니다.'
        else '이 업무는 지금 전환할 수 있는 상태가 아닙니다.'
      end,
      jsonb_build_object(
        'itemId', v_item.id,
        'blockers', v_blockers,
        'latestComparison', app_private.legacy_comparison_json(v_cmp),
        'taskStatus', (select t.status from app_private.tasks t where t.id = v_item.task_id)
      )
    );
  end if;

  -- Parked state is checked again under lock so two approvals cannot both open it.
  select t.* into v_task from app_private.tasks t where t.id = v_item.task_id for update;

  if v_task.id is null or v_task.status not in ('blocked', 'open') then
    return app_private.json_response(
      false, 'CONFLICT', '중앙 업무가 실행 대기 상태가 아니어서 전환하지 않았습니다.',
      jsonb_build_object('reason', 'TASK_NOT_PARKED', 'taskStatus', v_task.status)
    );
  end if;

  if v_item.action_kind in ('respond', 'publish') then
    select k.* into v_effect from app_private.effect_keys k where k.effect_key = v_item.effect_key;

    if v_effect.effect_key is not null and v_effect.task_id is distinct from v_task.id then
      return app_private.json_response(
        false, 'CONFLICT', '같은 외부 행동 키를 다른 업무가 이미 사용하고 있어 전환하지 않았습니다.',
        jsonb_build_object(
          'reason', 'EFFECT_KEY_TAKEN',
          'effectKey', v_item.effect_key,
          'existingTaskId', v_effect.task_id
        )
      );
    end if;
  end if;

  if v_activate and v_task.status = 'blocked' then
    update app_private.tasks
       set status = 'open',
           version = version + 1
     where id = v_task.id
    returning * into v_task;
  end if;

  update app_private.legacy_migration_items
     set stage = case when v_activate then 'active_in_aurora' else 'cutover_approved' end,
         cutover_approved_at = now(),
         cutover_approved_by = v_entity.id,
         activated_at = case when v_activate then now() else activated_at end,
         version = version + 1
   where id = v_item.id
  returning * into v_item;

  perform app_private.legacy_batch_refresh(v_item.batch_id);
  select * into v_item from app_private.legacy_migration_items i where i.id = v_item.id;

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    v_entity.id,
    'migration.cutover_approved',
    'legacy_migration_item',
    v_item.id,
    'warning',
    jsonb_build_object(
      'reason', v_reason,
      'legacyStopped', true,
      'activated', v_activate,
      'sourceSystem', v_item.source_system,
      'sourceId', v_item.source_id,
      'effectKey', v_item.effect_key,
      'taskId', v_item.task_id,
      'comparisonId', (app_private.legacy_latest_comparison(v_item.id)).id
    )
  );

  v_response := app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'item', app_private.legacy_item_json(v_item),
      'applied', true,
      'alreadyActive', false,
      'taskStatus', v_task.status,
      'note', case
        when v_activate then '이 단위만 중앙 업무 대기열로 옮겼습니다. 레거시 쪽은 이 화면이 멈추지 않았으므로, 멈춘 것은 확인한 사람의 책임입니다.'
        else '전환을 승인만 하고 대기열로 옮기지 않았습니다. 준비되면 다시 승인해 활성화하세요.'
      end
    )
  );

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;
