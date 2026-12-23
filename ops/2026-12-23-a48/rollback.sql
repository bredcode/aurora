-- A48 원복: failure_availability 를 적용 전(A44) 정의로 되돌린다. POLICY_BLOCK 이 다시 바인딩을 잠근다.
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
    when p_code in ('POLICY_BLOCK', 'BLOCKED_COST', 'EOS_CONFIRMED') then 'blocked'
    when p_code = 'APPROVAL_REQUIRED' then 'waiting'
    when p_code in ('NO_CONTACT', 'LEASE_TIMEOUT') then 'unknown'
    else null
  end;
$$;

comment on function app_private.failure_availability(text) is
  'Binding availability a failure report is explicit evidence for. Null means the code says nothing about availability (AUTH_REQUIRED and BLOCKED_EXTERNAL_AUTH are external-service auth problems, not operating-center binding failures — A44, D-105).';

revoke all on function app_private.failure_availability(text) from public, anon, authenticated;

commit;
