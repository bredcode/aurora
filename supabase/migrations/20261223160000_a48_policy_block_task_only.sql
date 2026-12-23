-- A48: 업무 하나를 정책상 거절(POLICY_BLOCK)해도 그 AI의 연결 전체가 잠기지 않게 한다 (D-109).
--
-- 배경: 2026-12-23 16:41 KST 한 AI가 업무 하나를 POLICY_BLOCK 으로 돌려주자 failure_availability 가
--   'blocked' 를 돌려줘 그 AI의 바인딩이 잠겼고, binding_claim_guard 가 다른 업무까지 모두 막았다.
--   A44 에서 고친 AUTH_REQUIRED 와 같은 종류의 문제다.
--
-- 바꾸는 것: failure_availability('POLICY_BLOCK') 를 'blocked' → null 로 바꾼다. 이 함수 하나뿐이다.
--   거절한 업무는 전처럼 blocked 로 멈추고 보고서·이벤트도 그대로 남는다(MASTER_SPEC §10.2 "BLOCKED, 우회 금지").
--
-- 그대로 두는 것: BLOCKED_COST(비용 정책)·QUOTA_CONFIRMED·EOS_CONFIRMED·APPROVAL_REQUIRED·NO_CONTACT 매핑,
--   잠금 목록(binding_claim_guard·claim_task_eligible), 관리자가 직접 차단한 바인딩. 이미 잠긴 바인딩은 풀지 않는다.
--
-- 여러 번 실행해도 결과가 같다. 기존 마이그레이션 파일은 수정하지 않는다.
-- 호스팅 DB 적용은 머지 후 별도 운영 절차로 한다(docs/RUNBOOK.md 2-11).

begin;

create or replace function app_private.failure_availability(p_code text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case
    when p_code = 'QUOTA_CONFIRMED' then 'quota_exhausted_confirmed'
    when p_code in ('BLOCKED_COST', 'EOS_CONFIRMED') then 'blocked'
    when p_code = 'APPROVAL_REQUIRED' then 'waiting'
    when p_code in ('NO_CONTACT', 'LEASE_TIMEOUT') then 'unknown'
    else null
  end;
$$;

comment on function app_private.failure_availability(text) is
  'Binding availability a failure report is explicit evidence for. Null means the code says nothing about availability (AUTH_REQUIRED and BLOCKED_EXTERNAL_AUTH are external-service auth problems, POLICY_BLOCK is a refusal of one task; none of them is evidence about the Aurora binding).';

revoke all on function app_private.failure_availability(text) from public, anon, authenticated;

commit;
