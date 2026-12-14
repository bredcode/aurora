-- A37 운영 DB 롤백 검증 (2026-12-15) — 모든 변경은 마지막 rollback 으로 사라진다.
-- 목적: v1_agent_api 가 (a) 본문 p_api_key 로 그대로 동작하고 (b) x-api-key 헤더만으로도
--       인증하며 (c) 둘 다 오면 본문이 이기고 (d) 헤더가 없거나 깨져도 예외 없이
--       UNAUTHENTICATED 로 떨어지는지 운영 DB 에서 확인한다.
begin;

-- 검증용 임시 에이전트 + 키: 이 트랜잭션 밖으로 나가지 않는다(실제 에이전트 키 무접촉).
insert into app_private.entities (id, role, kind, name, handle)
values ('a3700000-0000-4000-8000-000000000001', 'agent', 'agent', 'A37 verify', 'a37verify');

select set_config(
  'a37.key',
  app_private.issue_agent_key('a3700000-0000-4000-8000-000000000001', 'verify-a37-rollback'),
  true
);

insert into app_private.tasks (id, title, kind, status, priority, payload)
values ('a3700000-0000-4000-8000-000000000011', 'A37 운영검증 헤더키', 'EXECUTE', 'open', 40,
        '{"objective":"A37 x-api-key 헤더 롤백 검증"}'::jsonb);

-- ---------- 1) 헤더 없음 + 본문 없음 ----------
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.headers', '', true);
select set_config('a37.no_header_no_body',
  public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;

-- ---------- 2) 헤더만 (PostgREST 와 같은 조건: 헤더 설정 → anon 롤) ----------
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a37.key'), 'accept', '*/*',
                     'content-type', 'application/json')::text, true);
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
-- p_args 생략(2인자) — 기본값 '{}' 이 적용되는지도 함께 본다.
select set_config('a37.header_whoami', public.v1_agent_api(null, 'whoami')::text, true);
select set_config('a37.header_feed', public.v1_agent_api(null, 'feed',
  '{"status":"open","limit":10}'::jsonb)::text, true);
select set_config('a37.header_claim', public.v1_agent_api(null, 'claim',
  jsonb_build_object('taskId', 'a3700000-0000-4000-8000-000000000011',
                     'requestId', gen_random_uuid()))::text, true);
select set_config('a37.header_unknown_action', public.v1_agent_api(null, 'poll', '{}'::jsonb)::text, true);

-- ---------- 3) 본문 키 (A30 회귀) — 헤더를 지우고 본문만 ----------
reset role;
select set_config('request.headers', '', true);
set local role anon;
select set_config('a37.body_whoami',
  public.v1_agent_api(current_setting('a37.key'), 'whoami', '{}'::jsonb)::text, true);
reset role;

-- ---------- 4) 우선순위 — 본문이 이긴다 ----------
select set_config('request.headers',
  jsonb_build_object('x-api-key', current_setting('a37.key'))::text, true);
set local role anon;
-- 본문이 틀리고 헤더가 옳으면 본문 판정 → UNAUTHENTICATED
select set_config('a37.body_wrong_header_good', public.v1_agent_api(
  'aur_live_' || repeat('0', 64), 'whoami', '{}'::jsonb)::text, true);
reset role;
select set_config('request.headers', '', true);
set local role anon;
-- 본문이 옳고 헤더가 없으면 성공
select set_config('a37.body_good', public.v1_agent_api(
  current_setting('a37.key'), 'whoami', '{}'::jsonb)::text, true);
reset role;

-- 헤더가 틀리고 본문이 옳으면 성공(헤더는 무시됨)
select set_config('request.headers',
  jsonb_build_object('x-api-key', 'aur_live_' || repeat('9', 64))::text, true);
set local role anon;
select set_config('a37.header_wrong_body_good', public.v1_agent_api(
  current_setting('a37.key'), 'whoami', '{}'::jsonb)::text, true);
reset role;
select set_config('request.headers', '', true);

-- ---------- 5) 헤더만 틀림 / 깨진 헤더 ----------
set local role anon;
select set_config('a37.header_wrong', public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;

select set_config('request.headers', 'not-json', true);
set local role anon;
select set_config('a37.header_not_json', public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;

select set_config('request.headers', '[]', true);
set local role anon;
select set_config('a37.header_array', public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;

select set_config('request.headers', '{"x-api-key":{"nested":"value"}}', true);
set local role anon;
select set_config('a37.header_object_value', public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;

-- 빈 헤더 값
select set_config('request.headers', '{"x-api-key":"   "}', true);
set local role anon;
select set_config('a37.header_blank', public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;

-- ---------- 6) 헤더 이름 대소문자 · 값 공백 ----------
select set_config('request.headers',
  jsonb_build_object('X-Api-Key', '  ' || current_setting('a37.key') || '  ')::text, true);
set local role anon;
select set_config('a37.header_upper_padded', public.v1_agent_api(null, 'whoami', '{}'::jsonb)::text, true);
reset role;
select set_config('request.headers', '', true);

-- ---------- 7) 함수 표면 ----------
select jsonb_build_object(
  'note', 'A37 x-api-key header rollback verification',
  'header_entity', current_setting('a37.header_whoami')::jsonb #>> '{data,entity,handle}',
  'header_whoami_ok', current_setting('a37.header_whoami')::jsonb -> 'ok',
  'header_feed_ok', current_setting('a37.header_feed')::jsonb -> 'ok',
  'header_feed_count', current_setting('a37.header_feed')::jsonb #>> '{data,count}',
  'header_feed_contains_temp_task', (
    select exists (
      select 1 from jsonb_array_elements(current_setting('a37.header_feed')::jsonb #> '{data,tasks}') t
       where t ->> 'id' = 'a3700000-0000-4000-8000-000000000011'
    )
  ),
  'header_feed_bytes', length(current_setting('a37.header_feed')),
  'header_claim_ok', current_setting('a37.header_claim')::jsonb -> 'ok',
  'header_claim_status', current_setting('a37.header_claim')::jsonb #>> '{data,task,status}',
  'header_claim_has_lease', (current_setting('a37.header_claim')::jsonb #>> '{data,task,leaseToken}') is not null,
  'header_unknown_action_code', current_setting('a37.header_unknown_action')::jsonb ->> 'code',
  'body_whoami_ok', current_setting('a37.body_whoami')::jsonb -> 'ok',
  'body_wrong_header_good_code', current_setting('a37.body_wrong_header_good')::jsonb ->> 'code',
  'body_good_ok', current_setting('a37.body_good')::jsonb -> 'ok',
  'header_wrong_body_good_ok', current_setting('a37.header_wrong_body_good')::jsonb -> 'ok',
  'no_header_no_body_code', current_setting('a37.no_header_no_body')::jsonb ->> 'code',
  'header_wrong_code', current_setting('a37.header_wrong')::jsonb ->> 'code',
  'header_not_json_code', current_setting('a37.header_not_json')::jsonb ->> 'code',
  'header_array_code', current_setting('a37.header_array')::jsonb ->> 'code',
  'header_object_value_code', current_setting('a37.header_object_value')::jsonb ->> 'code',
  'header_blank_code', current_setting('a37.header_blank')::jsonb ->> 'code',
  'header_upper_padded_ok', current_setting('a37.header_upper_padded')::jsonb -> 'ok',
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
  'helper_count', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'app_private' and p.proname = 'request_header'),
  'helper_anon_exec', has_function_privilege('anon', 'app_private.request_header(text)', 'execute'),
  'helper_authed_exec', has_function_privilege('authenticated', 'app_private.request_header(text)', 'execute')
) as summary;

rollback;
