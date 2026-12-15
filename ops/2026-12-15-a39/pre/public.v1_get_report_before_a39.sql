CREATE OR REPLACE FUNCTION public.v1_get_report(p_report_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_entity app_private.entities;
  v_report app_private.reports;
  v_task app_private.tasks;
  v_task_restricted boolean := false;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 원본을 읽을 수 있다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 원본은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if p_report_id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '보고서 ID가 필요합니다.',
      jsonb_build_object('field', 'p_report_id')
    );
  end if;

  select * into v_report from app_private.reports where id = p_report_id;

  if v_report.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  -- A15: restrictedToAdmin 표식이 있는 보고서는 agent 에게 존재 자체를 알리지 않는다.
  if v_entity.role <> 'admin'
     and coalesce(v_report.body -> 'restrictedToAdmin', 'false'::jsonb) = 'true'::jsonb then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  if v_report.task_id is not null then
    select * into v_task from app_private.tasks where id = v_report.task_id;
    v_task_restricted := v_task.id is not null and app_private.restricted_to_admin(v_task.payload);
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      -- R1: report_json 이 붙이는 연결 일감(task.title)도 restricted 면 가린다.
      'report', (app_private.report_json(v_report) || case
                   when v_entity.role <> 'admin' and v_task_restricted
                     then jsonb_build_object('task', null)
                   else '{}'::jsonb
                 end) || jsonb_build_object(
        'body', v_report.body,
        'evidence', v_report.evidence,
        'metadata', v_report.metadata
      ),
      -- R1: 연결 일감이 restricted 면 agent 에게는 상세 자체를 주지 않는다(제목·목표·상태 포함).
      'taskDetail', case
        when v_task.id is null or (v_entity.role <> 'admin' and v_task_restricted) then null
        else jsonb_build_object(
          'id', v_task.id,
          'title', v_task.title,
          'objective', v_task.objective,
          'status', v_task.status,
          'kind', v_task.kind,
          'risk', v_task.risk,
          'verificationLevel', v_task.verification_level,
          'verificationLevelLabel', app_private.verified_level_label(v_task.verification_level),
          'verificationRound', v_task.verification_round
        )
      end,
      -- R1: restricted 수정본은 agent 에게서 뺀다(목록 자체에서도 존재를 숨긴다).
      'revisions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'kind', x.kind, 'summary', x.summary,
                 'authorName', (select e.name from app_private.entities e where e.id = x.author_entity_id),
                 'createdAt', x.created_at
               ) order by x.created_at asc)
          from app_private.reports x
         where x.revision_of = v_report.id
           and (v_entity.role = 'admin' or not app_private.restricted_to_admin(x.body))
      ), '[]'::jsonb),
      -- R1: 원본이 restricted 면 agent 에게는 답변 요약도 주지 않는다.
      'answers', case
        when v_report.revision_of is null then null
        else (
          select jsonb_build_object('id', p.id, 'kind', p.kind, 'summary', p.summary, 'createdAt', p.created_at)
            from app_private.reports p
           where p.id = v_report.revision_of
             and (v_entity.role = 'admin' or not app_private.restricted_to_admin(p.body))
        )
      end
    )
  );
end;
$function$
