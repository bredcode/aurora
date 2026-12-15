-- A39 운영 DB 롤백 검증 (2026-12-15) — 모든 변경은 마지막 rollback 으로 사라진다.
-- 목적: v1_agent_api 의 새 액션 reports·report 가 운영 DB 의 **실제 키링 보고서**를
--       (a) 에이전트 키(anon 롤, JWT 없음)로 읽고, (b) 기존 JWT 경로(v1_list_reports·v1_get_report)와
--       같은 결과를 내며, (c) 잘못된 인자를 VALIDATION_ERROR 로 거절하고, (d) 틀린 키를
--       UNAUTHENTICATED 로 막는지 확인한다.
-- 읽기 전용 호출만 쓴다. 임시 에이전트·키는 이 트랜잭션 안에서만 존재한다.
begin;

-- 검증용 임시 에이전트 + 키 (커밋되지 않는다 — 실제 에이전트 키 무접촉)
insert into app_private.entities (id, role, kind, name, handle)
values ('a3900000-0000-4000-8000-000000000001', 'agent', 'agent', 'A39 verify', 'a39verify');

select set_config(
  'a39.key',
  app_private.issue_agent_key('a3900000-0000-4000-8000-000000000001', 'verify-a39-rollback'),
  true
);

-- ---------- 1) 키 경로(헤더) — 실제 키링 보고서 목록 ----------
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a39.key'), 'accept', '*/*',
                     'content-type', 'application/json')::text, true);
set local role anon;
select set_config('request.jwt.claim.sub', '', true);

select set_config('a39.header_reports', public.v1_agent_api(null, 'reports')::text, true);
select set_config('a39.header_reports_kind', public.v1_agent_api(null, 'reports',
  '{"kind":"result","limit":2}'::jsonb)::text, true);
select set_config('a39.header_reports_query', public.v1_agent_api(null, 'reports',
  '{"query":"키링","limit":3}'::jsonb)::text, true);
select set_config('a39.header_report', public.v1_agent_api(null, 'report',
  '{"reportId":"f373311b-65d0-43f8-8034-686e5b974581"}'::jsonb)::text, true);
select set_config('a39.header_report_snake', public.v1_agent_api(null, 'report',
  '{"report_id":"0ae5e427-92b8-4482-a5c2-2109c0a7c896"}'::jsonb)::text, true);

-- ---------- 2) 키 경로 — 인자 검증 ----------
select set_config('a39.missing_report_id', public.v1_agent_api(null, 'report', '{}'::jsonb)::text, true);
select set_config('a39.bad_report_id', public.v1_agent_api(null, 'report',
  '{"reportId":"not-a-uuid"}'::jsonb)::text, true);
select set_config('a39.absent_report', public.v1_agent_api(null, 'report',
  '{"reportId":"a3900000-0000-4000-8000-0000000000ff"}'::jsonb)::text, true);
select set_config('a39.bad_from', public.v1_agent_api(null, 'reports',
  '{"from":"yesterday"}'::jsonb)::text, true);
select set_config('a39.bad_limit', public.v1_agent_api(null, 'reports',
  '{"limit":"many"}'::jsonb)::text, true);
select set_config('a39.unknown_field', public.v1_agent_api(null, 'reports',
  '{"since":"2026-12-01"}'::jsonb)::text, true);
select set_config('a39.unknown_action', public.v1_agent_api(null, 'reportz', '{}'::jsonb)::text, true);

-- ---------- 3) 키 경로 — 틀린 키 / 본문 키 회귀 ----------
select set_config('a39.wrong_key_headers', public.v1_agent_api(null, 'reports', '{}'::jsonb)::text, true);
reset role;

select set_config('request.headers',
  jsonb_build_object('x-api-key', 'aur_live_' || repeat('a', 64))::text, true);
set local role anon;
select set_config('a39.wrong_header', public.v1_agent_api(null, 'reports', '{}'::jsonb)::text, true);
reset role;

select set_config('request.headers', '', true);
set local role anon;
select set_config('a39.body_key_reports', public.v1_agent_api(
  current_setting('a39.key'), 'reports', '{}'::jsonb)::text, true);
select set_config('a39.body_key_report', public.v1_agent_api(
  current_setting('a39.key'), 'report',
  '{"reportId":"f373311b-65d0-43f8-8034-686e5b974581"}'::jsonb)::text, true);
reset role;

-- ---------- 4) JWT 경로 회귀 — 같은 본문을 부르는 껍데기 ----------
-- 김두한(kdh)의 auth 계정으로 로그인한 것과 같은 조건. 읽기만 한다.
select set_config('request.jwt.claim.sub', '749303d4-67db-4819-8599-972ea193098d', true);
set local role authenticated;
select set_config('a39.jwt_reports', public.v1_list_reports()::text, true);
select set_config('a39.jwt_report', public.v1_get_report('f373311b-65d0-43f8-8034-686e5b974581'::uuid)::text, true);
select set_config('a39.jwt_reports_kind', public.v1_list_reports('result', null, null, null, null, null, null, 2, 0)::text, true);
reset role;
select set_config('request.jwt.claim.sub', '', true);

-- ---------- 5) 요약 ----------
select jsonb_build_object(
  'note', 'A39 reports/report rollback verification',
  'key_reports_ok', current_setting('a39.header_reports')::jsonb -> 'ok',
  'key_reports_total', current_setting('a39.header_reports')::jsonb #>> '{data,total}',
  'key_reports_count', current_setting('a39.header_reports')::jsonb #>> '{data,count}',
  'key_reports_limit', current_setting('a39.header_reports')::jsonb #>> '{data,limit}',
  'key_reports_first_id', current_setting('a39.header_reports')::jsonb #>> '{data,reports,0,id}',
  'key_reports_has_body_in_list', (current_setting('a39.header_reports')::jsonb #> '{data,reports,0}') ? 'body',
  'key_reports_bytes', length(current_setting('a39.header_reports')),
  'key_reports_kind_count', current_setting('a39.header_reports_kind')::jsonb #>> '{data,count}',
  'key_reports_kind_all_result', (
    select bool_and(r ->> 'kind' = 'result')
      from jsonb_array_elements(current_setting('a39.header_reports_kind')::jsonb #> '{data,reports}') r
  ),
  'key_reports_query_total', current_setting('a39.header_reports_query')::jsonb #>> '{data,total}',
  'key_report_ok', current_setting('a39.header_report')::jsonb -> 'ok'
) || jsonb_build_object(
  'key_report_id', current_setting('a39.header_report')::jsonb #>> '{data,report,id}',
  'key_report_summary_len', length(current_setting('a39.header_report')::jsonb #>> '{data,report,summary}'),
  'key_report_body_len', length(coalesce(current_setting('a39.header_report')::jsonb #>> '{data,report,body,body}',
                                          current_setting('a39.header_report')::jsonb #>> '{data,report,body,text}')),
  'key_report_task_detail', (current_setting('a39.header_report')::jsonb #>> '{data,taskDetail,title}') is not null,
  'key_report_bytes', length(current_setting('a39.header_report')),
  'key_report_snake_id', current_setting('a39.header_report_snake')::jsonb #>> '{data,report,id}',
  'missing_report_id_code', current_setting('a39.missing_report_id')::jsonb ->> 'code',
  'missing_report_id_field', current_setting('a39.missing_report_id')::jsonb #>> '{data,field}',
  'bad_report_id_code', current_setting('a39.bad_report_id')::jsonb ->> 'code',
  'bad_report_id_field', current_setting('a39.bad_report_id')::jsonb #>> '{data,field}',
  'absent_report_code', current_setting('a39.absent_report')::jsonb ->> 'code',
  'bad_from_code', current_setting('a39.bad_from')::jsonb ->> 'code',
  'bad_from_field', current_setting('a39.bad_from')::jsonb #>> '{data,field}',
  'bad_limit_code', current_setting('a39.bad_limit')::jsonb ->> 'code',
  'bad_limit_field', current_setting('a39.bad_limit')::jsonb #>> '{data,field}',
  'unknown_field_code', current_setting('a39.unknown_field')::jsonb ->> 'code',
  'unknown_field_list', current_setting('a39.unknown_field')::jsonb #> '{data,unknownFields}',
  'unknown_action_code', current_setting('a39.unknown_action')::jsonb ->> 'code',
  'wrong_header_code', current_setting('a39.wrong_header')::jsonb ->> 'code',
  'body_key_reports_ok', current_setting('a39.body_key_reports')::jsonb -> 'ok',
  'body_key_report_ok', current_setting('a39.body_key_report')::jsonb -> 'ok',
  'jwt_reports_ok', current_setting('a39.jwt_reports')::jsonb -> 'ok',
  'jwt_reports_total', current_setting('a39.jwt_reports')::jsonb #>> '{data,total}',
  'jwt_report_ok', current_setting('a39.jwt_report')::jsonb -> 'ok',
  'jwt_report_id', current_setting('a39.jwt_report')::jsonb #>> '{data,report,id}',
  'key_and_jwt_list_total_equal',
    (current_setting('a39.header_reports')::jsonb #>> '{data,total}')
    = (current_setting('a39.jwt_reports')::jsonb #>> '{data,total}'),
  'key_and_jwt_detail_report_equal',
    (current_setting('a39.header_report')::jsonb #> '{data,report}')
    = (current_setting('a39.jwt_report')::jsonb #> '{data,report}'),
  'key_and_jwt_kind_page_equal',
    (current_setting('a39.header_reports_kind')::jsonb #> '{data,reports}')
    = (current_setting('a39.jwt_reports_kind')::jsonb #> '{data,reports}'),
  'api_signatures', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = 'v1_agent_api'),
  'api_args', (select p.pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'v1_agent_api'),
  'api_arg_defaults', (select p.pronargdefaults from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                        where n.nspname = 'public' and p.proname = 'v1_agent_api'),
  'api_search_path', (select p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                       where n.nspname = 'public' and p.proname = 'v1_agent_api'),
  'api_anon_exec', has_function_privilege('anon', 'public.v1_agent_api(text, text, jsonb)', 'execute'),
  'api_authed_exec', has_function_privilege('authenticated', 'public.v1_agent_api(text, text, jsonb)', 'execute'),
  'list_reports_signatures', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname = 'public' and p.proname = 'v1_list_reports'),
  'get_report_signatures', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                             where n.nspname = 'public' and p.proname = 'v1_get_report'),
  'list_reports_anon_exec', has_function_privilege('anon',
    'public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer)', 'execute'),
  'get_report_anon_exec', has_function_privilege('anon', 'public.v1_get_report(uuid)', 'execute'),
  'helpers', (select jsonb_agg(p.proname order by p.proname)
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'app_private'
                 and p.proname in ('list_reports_for','get_report_for','agent_report_action','arg_timestamptz')),
  'helper_anon_exec', (select bool_or(has_function_privilege('anon', p.oid, 'execute'))
                         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                        where n.nspname = 'app_private'
                          and p.proname in ('list_reports_for','get_report_for','agent_report_action','arg_timestamptz')),
  'restricted_reports_in_prod', (select count(*) from app_private.reports
                                  where coalesce(body -> 'restrictedToAdmin', 'false'::jsonb) = 'true'::jsonb),
  'events_trigger', (select tgenabled from pg_trigger where tgname = 'events_no_update_delete')
) as summary;

rollback;
