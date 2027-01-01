-- A50 롤백 — v1_agent_api 를 A50 이전 정의로 되돌리고, entries action·FDW 객체를 제거한다.
-- Oracle VM postgres-aurora(5432) 에서 실행:
--   sudo docker exec -i aurora-supabase-postgres-aurora-1 psql -X -1 -U postgres -d postgres -v ON_ERROR_STOP=1 -f -
begin;

-- 1) v1_agent_api 를 A50 이전 정의(entries action 없음)로 복원
CREATE OR REPLACE FUNCTION public.v1_agent_api(p_api_key text DEFAULT NULL::text, p_action text DEFAULT NULL::text, p_args jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_entity app_private.entities;
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_args jsonb := case
                    when p_args is null or jsonb_typeof(p_args) <> 'object' then '{}'::jsonb
                    else p_args
                  end;
  -- A37: 본문 인자가 비어 있을 때만 헤더에서 키를 가져온다.
  v_api_key text := nullif(btrim(coalesce(p_api_key, '')), '');
  v_task_id uuid;
  v_unknown jsonb;
  v_notice_response jsonb;
  v_report_response jsonb;
  v_approval_response jsonb;
  v_response jsonb;
begin
  if v_api_key is null then
    v_api_key := app_private.request_header('x-api-key');
  end if;

  -- 1) 키로 에이전트를 찾는다. 없거나 취소·비활성이면 존재도 알리지 않는다.
  v_entity := app_private.entity_by_agent_key(v_api_key);

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '에이전트 키가 올바르지 않습니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 에이전트 API를 쓸 수 없습니다.');
  end if;

  v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');

  -- 2) whoami 는 v1_whoami 와 같은 모양을 돌려준다.
  --    A44: 성공 응답 뒤의 자동 복구 훅이 whoami 에도 돌도록 early return 대신 v_response 에 담는다.
  if v_action = 'whoami' then
    v_response := app_private.json_response(
      true,
      'OK',
      'OK',
      jsonb_build_object(
        'entity', jsonb_build_object(
          'id', v_entity.id,
          'role', v_entity.role,
          'kind', v_entity.kind,
          'name', v_entity.name,
          'handle', v_entity.handle,
          'status', v_entity.status
        )
      )
    );

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답 (+ A43 approvals)
  elsif v_action = 'feed' then
    v_response := app_private.agent_feed_for(
      v_entity,
      app_private.arg_text(v_args, 'status', 'p_status'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );

  -- 4) claim — v1_claim_task(A19) 와 같은 가드·멱등·응답
  elsif v_action = 'claim' then
    v_response := app_private.claim_task_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id')
    );

  -- 5) context — v1_get_task_context(A15) 와 같은 판정·예산
  elsif v_action = 'context' then
    v_response := app_private.task_context_for(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token')
    );

  -- 6) submit — v1_submit_task_result 와 같은 멱등·검증
  elsif v_action = 'submit' then
    v_response := app_private.submit_task_result_entry(
      v_entity,
      v_task_id,
      case when v_args ? 'summary' then v_args ->> 'summary'
           when v_args ? 'p_summary' then v_args ->> 'p_summary' end,
      app_private.arg_json(v_args, 'result', 'p_result'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  -- 7) fail — v1_report_task_failure 와 같은 멱등·판정
  elsif v_action = 'fail' then
    v_response := app_private.report_task_failure_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token'),
      app_private.arg_text(v_args, 'failureCode', 'p_failure_code'),
      case when v_args ? 'reason' then v_args ->> 'reason'
           when v_args ? 'p_reason' then v_args ->> 'p_reason' end,
      coalesce(app_private.arg_json(v_args, 'partialOutcome', 'p_partial_outcome'), '{}'::jsonb),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version'),
      app_private.arg_uuid(v_args, 'bindingId', 'p_binding_id')
    );

  -- 8) heartbeat — v1_heartbeat_lease(P2) 와 같은 연장·체크포인트·멱등 (A32)
  --    모르는 필드는 조용히 무시하지 않고 VALIDATION_ERROR 로 알려 준다(에이전트가
  --    오타 난 인자로 '연장한 줄' 알게 되는 일을 막는다).
  elsif v_action = 'heartbeat' then
    select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
      into v_unknown
      from jsonb_object_keys(v_args) as k
     where k not in (
       'taskId', 'p_task_id',
       'progressNote', 'p_progress_note',
       'nextStep', 'p_next_step',
       'checkpoint', 'p_checkpoint',
       'requestId', 'p_request_id',
       'expectedVersion', 'p_expected_version'
     );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'heartbeat 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    if v_task_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '업무 ID(taskId)가 필요합니다.',
        jsonb_build_object('field', 'taskId')
      );
    end if;

    if (v_args ? 'checkpoint' or v_args ? 'p_checkpoint')
       and jsonb_typeof(case when v_args ? 'checkpoint' then v_args -> 'checkpoint'
                             else v_args -> 'p_checkpoint' end) <> 'object' then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '체크포인트는 JSON 객체여야 합니다.',
        jsonb_build_object('field', 'checkpoint')
      );
    end if;

    v_response := app_private.heartbeat_lease_entry(
      v_entity,
      v_task_id,
      app_private.arg_text(v_args, 'progressNote', 'p_progress_note'),
      app_private.arg_text(v_args, 'nextStep', 'p_next_step'),
      app_private.arg_json(v_args, 'checkpoint', 'p_checkpoint'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  -- 9) 보고서 조회 (A39) — 앞 단계 결과 보고서를 키 하나로 읽는다.
  elsif v_action in ('reports', 'report') then
    v_response := app_private.agent_report_action(v_entity, v_action, v_args);

  else
    -- 10) 승인·질문 (A43) — request_approval·approval_status·approvals·approval_resolve.
    v_approval_response := app_private.agent_approval_action(v_entity, v_action, v_args);

    if v_approval_response is not null then
      v_response := v_approval_response;
    else
      -- 11) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
      v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

      if v_notice_response is null then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·reports·report·request_approval·approval_status·approvals·approval_resolve·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close 중 하나를 쓰세요.',
          jsonb_build_object('field', 'p_action')
        );
      end if;

      v_response := v_notice_response;
    end if;
  end if;

  -- 12) A44 자동 복구: 인증된 호출이 성공(ok=true)하면 그 실행자의 연결 오류 확인
  --     (connection_error_confirmed) 바인딩을 새 접촉 관측(available_observed)으로 되돌린다.
  --     실패·거절 응답에서는 복구하지 않으며, 무엇을 복구했는지는
  --     binding.availability_observed 이벤트(recoveredFrom·action·previousObservedAt)로 남는다(D-105).
  if coalesce((v_response ->> 'ok')::boolean, false) then
    perform app_private.recover_connection_error_bindings(v_entity, v_action);
  end if;

  -- 13) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$function$;

-- 2) A50 전용 함수·외부 테이블·서버 제거
drop function if exists app_private.agent_entries_action(app_private.entities, text, jsonb);
drop function if exists app_private.agent_entries_get(app_private.entities, jsonb);
drop function if exists app_private.agent_entries_list(app_private.entities, jsonb);
drop function if exists app_private.agent_entries_update(app_private.entities, jsonb);
drop function if exists app_private.entries_entry_json(app_private.entries_remote);
drop function if exists app_private.entries_entry_slim_json(app_private.entries_remote);
drop function if exists app_private.entries_arg_raw(jsonb, text[]);
drop function if exists app_private.entries_norm_host_account(text);
drop foreign table if exists app_private.entries_remote;
drop user mapping if exists for postgres server entries_fdw;
drop server if exists entries_fdw;
-- postgres_fdw 확장은 다른 용도로도 쓸 수 있어 남겨 둔다(제거하려면: drop extension postgres_fdw;).

commit;
