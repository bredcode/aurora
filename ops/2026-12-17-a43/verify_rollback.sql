-- A43 운영 DB 롤백 검증 (2026-12-17) — 모든 변경은 마지막 rollback 으로 사라진다.
-- 목적: v1_agent_api 의 승인 액션 4개가 운영 DB 에서
--       (a) 에이전트 키(anon 롤, JWT 없음)로 접수·조회·결정되고,
--       (b) 총괄 자격(관리자·orchestrate)만 대기 목록·결정을 할 수 있고,
--       (c) 중복·비밀값·모르는 필드·기한 만료를 정해진 코드로 거절하며,
--       (d) feed 응답에 승인 결과가 실려 오는지 확인한다.
-- 임시 에이전트·키·승인 행은 이 트랜잭션 안에서만 존재한다(커밋되지 않는다).
begin;

insert into app_private.entities (id, role, kind, name, handle, meta)
values
  ('a4300000-0000-4000-8000-000000000001', 'agent', 'agent', 'A43 requester', 'a43req',
   '{"capabilities":["sns_publish"]}'::jsonb),
  ('a4300000-0000-4000-8000-000000000002', 'agent', 'agent', 'A43 orchestrator', 'a43orch',
   '{"capabilities":["orchestrate"]}'::jsonb);

select set_config('a43.req_key',
  app_private.issue_agent_key('a4300000-0000-4000-8000-000000000001', 'verify-a43-requester'), true);
select set_config('a43.orch_key',
  app_private.issue_agent_key('a4300000-0000-4000-8000-000000000002', 'verify-a43-orchestrator'), true);

-- ---------- 1) 요청자 키 경로 — 접수 ----------
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a43.req_key'),
                     'accept', '*/*', 'content-type', 'application/json')::text, true);
set local role anon;
select set_config('request.jwt.claim.sub', '', true);

select set_config('a43.created', public.v1_agent_api(null, 'request_approval',
  '{"title":"[검증] 드라이브 업로드 승인","summary":"A43 롤백 검증용 요청","actionType":"drive_upload",
    "payload":{"files":2,"folder":"verify"}}'::jsonb)::text, true);
select set_config('a43.created_id', current_setting('a43.created')::jsonb #>> '{data,id}', true);

select set_config('a43.duplicate', public.v1_agent_api(null, 'request_approval',
  '{"title":"[검증] 드라이브 업로드 승인","summary":"같은 요청"}'::jsonb)::text, true);

select set_config('a43.no_title', public.v1_agent_api(null, 'request_approval',
  '{"summary":"제목 없음"}'::jsonb)::text, true);
select set_config('a43.secret', public.v1_agent_api(null, 'request_approval',
  '{"title":"비밀","summary":"요약","payload":{"apiKey":"redacted"}}'::jsonb)::text, true);
select set_config('a43.unknown_field', public.v1_agent_api(null, 'request_approval',
  '{"title":"제목","summary":"요약","text":"오타"}'::jsonb)::text, true);
select set_config('a43.bad_task', public.v1_agent_api(null, 'request_approval',
  '{"title":"제목","summary":"요약","taskId":"a4300000-0000-4000-8000-0000000000ff"}'::jsonb)::text, true);

-- 질문 + 답변 필수 확인용
select set_config('a43.question', public.v1_agent_api(null, 'request_approval',
  '{"title":"[검증] 폴더 위치","summary":"어디에 만들까요","actionType":"question"}'::jsonb)::text, true);
select set_config('a43.question_id', current_setting('a43.question')::jsonb #>> '{data,id}', true);

-- 만료 건 결정 거절 확인용 (결정 전에 기한을 지나게 만든다)
select set_config('a43.stale', public.v1_agent_api(null, 'request_approval',
  '{"title":"[검증] 만료될 요청","summary":"기한 지난 미결"}'::jsonb)::text, true);
select set_config('a43.stale_id', current_setting('a43.stale')::jsonb #>> '{data,id}', true);

-- ---------- 2) 요청자 키 경로 — 조회 ----------
select set_config('a43.status_list', public.v1_agent_api(null, 'approval_status', '{}'::jsonb)::text, true);
select set_config('a43.status_one', public.v1_agent_api(null, 'approval_status',
  jsonb_build_object('approvalId', current_setting('a43.created_id'))::text::jsonb)::text, true);
select set_config('a43.queue_forbidden', public.v1_agent_api(null, 'approvals', '{}'::jsonb)::text, true);
select set_config('a43.resolve_forbidden', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.created_id'), 'decision', 'approve')::text::jsonb)::text, true);
select set_config('a43.feed_before', public.v1_agent_api(null, 'feed', '{}'::jsonb)::text, true);

-- ---------- 3) 총괄 키 경로 — 대기 목록·결정·재생·질문 답변 ----------
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a43.orch_key'),
                     'accept', '*/*', 'content-type', 'application/json')::text, true);

select set_config('a43.queue', public.v1_agent_api(null, 'approvals', '{}'::jsonb)::text, true);
select set_config('a43.no_note_question', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.question_id'), 'decision', 'approve')::text::jsonb)::text, true);
select set_config('a43.answer_question', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.question_id'),
                     'decision', 'approve',
                     'note', '연도 폴더 아래 날짜 폴더로 만들어 주세요.')::text::jsonb)::text, true);
select set_config('a43.resolve', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.created_id'),
                     'decision', 'approve', 'note', '올려도 됩니다.')::text::jsonb)::text, true);
select set_config('a43.replay', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.created_id'),
                     'decision', 'approve', 'note', '올려도 됩니다.')::text::jsonb)::text, true);
select set_config('a43.conflict', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.created_id'),
                     'decision', 'reject', 'note', '마음이 바뀜')::text::jsonb)::text, true);
select set_config('a43.orch_feed', public.v1_agent_api(null, 'feed', '{}'::jsonb)::text, true);

-- ---------- 4) 요청자 키로 결과 확인 ----------
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a43.req_key'),
                     'accept', '*/*', 'content-type', 'application/json')::text, true);
select set_config('a43.feed_after', public.v1_agent_api(null, 'feed', '{}'::jsonb)::text, true);

-- ---------- 5) 만료 건은 결정할 수 없다 ----------
reset role;
update app_private.agent_approvals
   set expires_at = now() - interval '1 minute'
 where id = current_setting('a43.stale_id')::uuid;
set local role anon;
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a43.orch_key'),
                     'accept', '*/*', 'content-type', 'application/json')::text, true);
select set_config('a43.expired_resolve', public.v1_agent_api(null, 'approval_resolve',
  jsonb_build_object('approvalId', current_setting('a43.stale_id'),
                     'decision', 'approve', 'note', '늦음')::text::jsonb)::text, true);

reset role;

-- ---------- 6) 요약 ----------
select jsonb_build_object(
  'created', current_setting('a43.created')::jsonb -> 'data',
  'created_ok', (current_setting('a43.created')::jsonb ->> 'ok')::boolean,
  'duplicate', jsonb_build_object(
    'ok', (current_setting('a43.duplicate')::jsonb ->> 'ok')::boolean,
    'deduplicated', (current_setting('a43.duplicate')::jsonb #>> '{data,deduplicated}')::boolean,
    'same_id', (current_setting('a43.duplicate')::jsonb #>> '{data,id}') = current_setting('a43.created_id')),
  'no_title', jsonb_build_object(
    'code', current_setting('a43.no_title')::jsonb ->> 'code',
    'field', current_setting('a43.no_title')::jsonb #>> '{data,field}'),
  'secret', jsonb_build_object(
    'code', current_setting('a43.secret')::jsonb ->> 'code',
    'reason', current_setting('a43.secret')::jsonb #>> '{data,reason}'),
  'unknown_field', jsonb_build_object(
    'code', current_setting('a43.unknown_field')::jsonb ->> 'code',
    'unknownFields', current_setting('a43.unknown_field')::jsonb #> '{data,unknownFields}'),
  'bad_task', jsonb_build_object(
    'code', current_setting('a43.bad_task')::jsonb ->> 'code',
    'field', current_setting('a43.bad_task')::jsonb #>> '{data,field}'),
  'status_list', jsonb_build_object(
    'ok', (current_setting('a43.status_list')::jsonb ->> 'ok')::boolean,
    'count', (current_setting('a43.status_list')::jsonb #>> '{data,count}')::int,
    'pendingCount', (current_setting('a43.status_list')::jsonb #>> '{data,pendingCount}')::int,
    'requesterHandlePresent', (current_setting('a43.status_list')::jsonb -> 'data' -> 'approvals' -> 0) ? 'requesterHandle'),
  'status_one', jsonb_build_object(
    'ok', (current_setting('a43.status_one')::jsonb ->> 'ok')::boolean,
    'status', current_setting('a43.status_one')::jsonb #>> '{data,approval,status}',
    'payload', current_setting('a43.status_one')::jsonb #> '{data,approval,payload}',
    'requester', current_setting('a43.status_one')::jsonb #>> '{data,approval,requester,handle}'),
  'queue_forbidden', jsonb_build_object(
    'code', current_setting('a43.queue_forbidden')::jsonb ->> 'code'),
  'resolve_forbidden', jsonb_build_object(
    'code', current_setting('a43.resolve_forbidden')::jsonb ->> 'code'),
  'feed_before', jsonb_build_object(
    'approvalsPending', (current_setting('a43.feed_before')::jsonb #>> '{data,approvalsPending}')::int,
    'tasks', (current_setting('a43.feed_before')::jsonb #>> '{data,count}')::int,
    'approvalStatus', current_setting('a43.feed_before')::jsonb #>> '{data,approvals,0,status}'),
  'queue', jsonb_build_object(
    'ok', (current_setting('a43.queue')::jsonb ->> 'ok')::boolean,
    'count', (current_setting('a43.queue')::jsonb #>> '{data,count}')::int,
    'pendingCount', (current_setting('a43.queue')::jsonb #>> '{data,pendingCount}')::int,
    'requesterHandles', (select jsonb_agg(item ->> 'requesterHandle')
                           from jsonb_array_elements(current_setting('a43.queue')::jsonb -> 'data' -> 'approvals') item),
    'hasPayload', (current_setting('a43.queue')::jsonb -> 'data' -> 'approvals' -> 0) ? 'payload'),
  'no_note_question', jsonb_build_object(
    'code', current_setting('a43.no_note_question')::jsonb ->> 'code',
    'reason', current_setting('a43.no_note_question')::jsonb #>> '{data,reason}'),
  'answer_question', jsonb_build_object(
    'ok', (current_setting('a43.answer_question')::jsonb ->> 'ok')::boolean,
    'status', current_setting('a43.answer_question')::jsonb #>> '{data,status}',
    'note', current_setting('a43.answer_question')::jsonb #>> '{data,decision,note}'),
  'resolve', jsonb_build_object(
    'ok', (current_setting('a43.resolve')::jsonb ->> 'ok')::boolean,
    'status', current_setting('a43.resolve')::jsonb #>> '{data,status}',
    'by', current_setting('a43.resolve')::jsonb #>> '{data,decision,by,handle}'),
  'replay', jsonb_build_object(
    'ok', (current_setting('a43.replay')::jsonb ->> 'ok')::boolean,
    'replayed', (current_setting('a43.replay')::jsonb #>> '{data,replayed}')::boolean),
  'conflict', jsonb_build_object(
    'code', current_setting('a43.conflict')::jsonb ->> 'code',
    'reason', current_setting('a43.conflict')::jsonb #>> '{data,reason}'),
  'orch_feed', jsonb_build_object(
    'approvalsPending', (current_setting('a43.orch_feed')::jsonb #>> '{data,approvalsPending}')::int,
    'approvals', (current_setting('a43.orch_feed')::jsonb #>> '{data,approvals}')::jsonb),
  'feed_after', jsonb_build_object(
    'approvalsPending', (current_setting('a43.feed_after')::jsonb #>> '{data,approvalsPending}')::int,
    'itemCount', jsonb_array_length(current_setting('a43.feed_after')::jsonb #> '{data,approvals}'),
    'approvedStatus', (select item ->> 'status' from jsonb_array_elements(
                         current_setting('a43.feed_after')::jsonb #> '{data,approvals}') item
                        where item ->> 'id' = current_setting('a43.created_id')),
    'decisionNote', (select item ->> 'decisionNote' from jsonb_array_elements(
                         current_setting('a43.feed_after')::jsonb #> '{data,approvals}') item
                        where item ->> 'id' = current_setting('a43.created_id'))),
  'expired_resolve', jsonb_build_object(
    'code', current_setting('a43.expired_resolve')::jsonb ->> 'code',
    'reason', current_setting('a43.expired_resolve')::jsonb #>> '{data,reason}'),
  'table', jsonb_build_object(
    'rls', (select relrowsecurity from pg_class where oid = 'app_private.agent_approvals'::regclass),
    'rows_in_tx', (select count(*) from app_private.agent_approvals),
    'anon_select_blocked', not has_table_privilege('anon', 'app_private.agent_approvals', 'select'),
    'helpers', (select jsonb_agg(p.proname order by p.proname)
                  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'app_private'
                   and p.proname in ('can_decide_approval','args_unknown','agent_approval_summary_json',
                                     'agent_approval_detail_json','request_approval_entry','approval_status_for',
                                     'approval_queue_for','resolve_agent_approval_impl','agent_approval_action')),
    'helper_anon_exec', (select bool_or(has_function_privilege('anon', p.oid, 'execute'))
                           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'app_private'
                            and p.proname in ('can_decide_approval','args_unknown','agent_approval_summary_json',
                                              'agent_approval_detail_json','request_approval_entry','approval_status_for',
                                              'approval_queue_for','resolve_agent_approval_impl','agent_approval_action'))),
  'events_trigger', (select tgenabled from pg_trigger where tgname = 'events_no_update_delete')
) as summary;

rollback;
