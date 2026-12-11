-- A07: external effect receipts are immutable and bound to preparation lease.
-- Old prepared rows have null token and require administrator reconciliation.
alter table app_private.effect_keys add column prepared_lease_token uuid;
create or replace function public.v1_prepare_effect(
  p_task_id uuid,
  p_effect_key text,
  p_action jsonb,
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
  v_response jsonb;
  v_task app_private.tasks;
  v_stop jsonb;
  v_key text := btrim(coalesce(p_effect_key, ''));
  v_hash text;
  v_existing app_private.effect_keys;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_prepare_effect',
      jsonb_build_object(
        'taskId', p_task_id,
        'effectKey', v_key,
        'actionHash', md5(coalesce(p_action::text, 'null'))
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false,
        'RETRY_LATER',
        '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  if v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$' then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      'effect_key는 영문·숫자로 시작하는 1~200자( . _ : - 허용)여야 합니다.',
      jsonb_build_object('field', 'p_effect_key')
    );
  elsif p_action is null or coalesce(jsonb_typeof(p_action), 'null') <> 'object'
        or pg_column_size(p_action) > 32768 then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '외부 효과 내용은 32KiB 이하의 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_action')
    );
  else
    select t.* into v_task from app_private.tasks t where t.id = p_task_id for update;

    if v_task.id is null then
      v_response := app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 업무를 찾을 수 없습니다.',
        jsonb_build_object('field', 'p_task_id')
      );
    elsif v_entity.role <> 'admin' and v_task.claimed_by is distinct from v_entity.id then
      v_response := app_private.json_response(
        false,
        'FORBIDDEN',
        '본인이 가져간 업무만 외부 효과를 준비할 수 있습니다.',
        jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
      );
    elsif v_entity.role <> 'admin' and (v_task.locked_until is null or v_task.locked_until <= now()) then
      v_response := app_private.json_response(false,'CONFLICT','현재 유효한 임대가 필요합니다.',jsonb_build_object('reason','LEASE_EXPIRED'));
    elsif v_task.status <> 'claimed' then
      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '가져온(claimed) 상태의 업무만 외부 효과를 준비할 수 있습니다.',
        jsonb_build_object('reason', 'TASK_NOT_CLAIMED', 'status', v_task.status)
      );
    elsif v_task.effect_key is not null and v_task.effect_key <> v_key then
      v_response := app_private.json_response(false,'CONFLICT','이 업무에는 이미 다른 외부 효과가 연결되어 있습니다.',jsonb_build_object('reason','TASK_EFFECT_ALREADY_PREPARED'));
    elsif app_private.looks_like_secret(p_action::text) then
      v_response := app_private.json_response(false,'VALIDATION_ERROR','외부 효과에 비밀값을 넣을 수 없습니다.');
    else
      v_stop := app_private.emergency_stop_active(v_entity, null);

      if v_stop is not null then
        v_response := app_private.json_response(
          false,
          'BLOCKED',
          '긴급 정지가 켜져 있어 외부 효과를 준비할 수 없습니다.',
          jsonb_build_object('reason', 'EMERGENCY_STOP_ACTIVE', 'stop', v_stop)
        );
      else
        v_hash := md5(p_action::text);

        insert into app_private.effect_keys (effect_key, task_id, action_hash, prepared_by, prepared_lease_token)
        values (v_key, v_task.id, v_hash, v_entity.id, v_task.lease_token)
        on conflict (effect_key) do nothing;

        if not found then
          select k.* into v_existing from app_private.effect_keys k where k.effect_key = v_key;

          if v_existing.task_id = v_task.id and v_existing.action_hash = v_hash then
            v_response := app_private.json_response(
              true,
              'OK',
              '이미 준비된 외부 효과입니다. 같은 키로 다시 실행하지 않습니다.',
              jsonb_build_object(
                'effectKey', v_key,
                'taskId', v_task.id,
                'state', v_existing.state,
                'actionHash', v_hash,
                'replayed', true
              )
            );
          else
            insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
            values (v_entity.id, 'effect.denied', 'task', v_task.id, 'warning',
                    jsonb_build_object(
                      'reason', case when v_existing.action_hash <> v_hash
                                     then 'EFFECT_KEY_CONFLICT' else 'EFFECT_KEY_TAKEN' end,
                      'effectKey', v_key,
                      'existingTaskId', v_existing.task_id
                    ));

            v_response := app_private.json_response(
              false,
              'CONFLICT',
              case when v_existing.action_hash <> v_hash
                   then '같은 effect_key로 다른 내용을 실행할 수 없습니다.'
                   else '이미 다른 업무가 그 effect_key를 사용했습니다.' end,
              jsonb_build_object(
                'reason', case when v_existing.action_hash <> v_hash
                               then 'EFFECT_KEY_CONFLICT' else 'EFFECT_KEY_TAKEN' end,
                'effectKey', v_key,
                'existingTaskId', v_existing.task_id
              )
            );
          end if;
        else
          update app_private.tasks t
             set effect_key = v_key,
                 version = t.version + 1
           where t.id = v_task.id;

          insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
          values (v_entity.id, 'task.effect_prepared', 'task', v_task.id,
                  jsonb_build_object('effectKey', v_key, 'actionHash', v_hash));

          v_response := app_private.json_response(
            true,
            'OK',
            '외부 효과를 준비했습니다. 승인·실행 뒤 영수증을 남기세요.',
            jsonb_build_object(
              'effectKey', v_key,
              'taskId', v_task.id,
              'state', 'prepared',
              'actionHash', v_hash,
              'preparedAt', now()
            )
          );
        end if;
      end if;
    end if;
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;

create or replace function public.v1_commit_effect_receipt(
  p_task_id uuid,
  p_effect_key text,
  p_receipt jsonb,
  p_request_id uuid default null,
  p_lease_token uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_idem jsonb;
  v_response jsonb;
  v_task app_private.tasks;
  v_effect app_private.effect_keys;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if p_request_id is not null then
    v_idem := app_private.idempotency_begin(
      v_entity.id,
      p_request_id,
      'v1_commit_effect_receipt',
      jsonb_build_object(
        'taskId', p_task_id,
        'effectKey', btrim(coalesce(p_effect_key, '')),
        'receiptHash', md5(coalesce(p_receipt::text, 'null'))
      )::text
    );

    if v_idem ->> 'outcome' = 'conflict' then
      return app_private.json_response(
        false,
        'CONFLICT',
        '같은 request_id가 다른 요청에 이미 쓰였습니다.',
        jsonb_build_object('reason', 'IDEMPOTENCY_KEY_REUSED', 'field', 'p_request_id')
      );
    end if;

    if v_idem ->> 'outcome' = 'pending' then
      return app_private.json_response(
        false,
        'RETRY_LATER',
        '같은 request_id의 요청이 처리 중입니다.',
        jsonb_build_object('reason', 'REQUEST_IN_PROGRESS')
      );
    end if;

    if v_idem ->> 'outcome' = 'replay' then
      return (v_idem -> 'response') || jsonb_build_object('replayed', true);
    end if;
  end if;

  if p_receipt is null or coalesce(jsonb_typeof(p_receipt), 'null') <> 'object'
     or pg_column_size(p_receipt) > 32768
     or app_private.looks_like_secret(p_receipt::text) then
    v_response := app_private.json_response(
      false,
      'VALIDATION_ERROR',
      '영수증은 32KiB 이하의 JSON 객체여야 합니다.',
      jsonb_build_object('field', 'p_receipt')
    );
  else
    select t.* into v_task from app_private.tasks t where t.id = p_task_id for update;

    select k.* into v_effect from app_private.effect_keys k
     where k.effect_key = btrim(coalesce(p_effect_key, ''))
       for update;

    if v_task.id is null or v_effect.effect_key is null or v_effect.task_id <> v_task.id then
      v_response := app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '그 업무에 준비된 effect_key가 아닙니다.',
        jsonb_build_object('reason', 'EFFECT_NOT_PREPARED')
      );
    elsif v_entity.role <> 'admin' and v_task.claimed_by is distinct from v_entity.id then
      v_response := app_private.json_response(
        false,
        'FORBIDDEN',
        '본인이 가져간 업무만 영수증을 남길 수 있습니다.',
        jsonb_build_object('reason', 'NOT_THE_CLAIMANT')
      );
    elsif v_entity.role <> 'admin' and (v_task.status <> 'claimed' or v_task.locked_until is null or v_task.locked_until <= now()) then
      v_response := app_private.json_response(false,'CONFLICT','현재 유효한 임대가 필요합니다.',jsonb_build_object('reason','LEASE_EXPIRED'));
    elsif v_entity.role <> 'admin' and (p_lease_token is null
       or v_effect.prepared_lease_token is distinct from p_lease_token
       or v_effect.prepared_by is distinct from v_entity.id
       or v_task.lease_token is distinct from p_lease_token) then
      v_response := app_private.json_response(false,'CONFLICT','준비한 실행의 임대 토큰과 일치해야 합니다.',jsonb_build_object('reason','LEASE_TOKEN_MISMATCH'));
    elsif p_lease_token is not null and v_task.lease_token is distinct from p_lease_token then
      v_response := app_private.json_response(
        false,
        'CONFLICT',
        '임대 토큰이 맞지 않습니다.',
        jsonb_build_object('reason', 'LEASE_TOKEN_MISMATCH')
      );
    elsif v_effect.state = 'committed' then
      if v_effect.receipt = p_receipt then
        v_response := app_private.json_response(true,'OK','이미 기록된 영수증입니다.',jsonb_build_object('effectKey',v_effect.effect_key,'taskId',v_task.id,'state','committed','committedAt',v_effect.committed_at,'replayed',true));
      else
        v_response := app_private.json_response(false,'CONFLICT','기록된 영수증은 덮어쓸 수 없습니다.',jsonb_build_object('reason','RECEIPT_IMMUTABLE'));
      end if;
    elsif v_effect.state <> 'prepared' then
      v_response := app_private.json_response(false,'CONFLICT','준비 상태가 아닌 효과는 확정할 수 없습니다.',jsonb_build_object('reason','EFFECT_NOT_PREPARED'));
    else
      update app_private.effect_keys
         set state = 'committed',
             receipt = p_receipt,
             committed_at = now()
       where effect_key = v_effect.effect_key;

      insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
      values (v_entity.id, 'effect_receipt', 'task', v_task.id,
              jsonb_build_object('effectKey', v_effect.effect_key, 'state', 'committed'));

      v_response := app_private.json_response(
        true,
        'OK',
        '외부 효과 영수증을 기록했습니다.',
        jsonb_build_object(
          'effectKey', v_effect.effect_key,
          'taskId', v_task.id,
          'state', 'committed',
          'committedAt', now()
        )
      );
    end if;
  end if;

  if p_request_id is not null then
    perform app_private.idempotency_complete(v_entity.id, p_request_id, v_response);
  end if;

  return v_response;
end;
$$;
