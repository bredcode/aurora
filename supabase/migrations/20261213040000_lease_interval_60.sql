-- A13: 작업 기본 임대(lease) 간격을 20분에서 60분으로 늘린다 (EXECUTE 222bb013)
--
-- 현재 기본값의 출처:
--   * app_private.lease_interval_minutes(p_entity) — P2 20261211180000_p2_lease_idempotency.sql:214
--     `meta_limit(meta, 'lease_interval_minutes', policy_limit('limit.lease_interval_minutes', 20))`
--   * 사용처: app_private.claim_task_impl(20261211180000_p2_lease_idempotency.sql:405,
--     20261212010200_a02_server_claim.sql:106)과 app_private.heartbeat_lease_impl(P2:665-666)
--     → v1_claim_task·v1_claim_next_task·v1_heartbeat_lease.
--   * 2026-12-13 04:06 KST 운영 DB 확인: app_private.policies 에 limit.lease_* 활성 행이 없어
--     기본값 20분이 적용되고 있었다.
--
-- 이 마이그레이션은 **기본값만** 60분으로 바꾼다. 우선순위는 그대로다:
--   엔티티 meta.limits.lease_interval_minutes > 활성 정책 limit.lease_interval_minutes > 기본 60
--   (policy_limit·meta_limit 은 값을 1~100 으로 clamp 한다.)
-- 임대 최대 시간(limit.lease_max_minutes, 기본 120분)은 바꾸지 않는다. 다만 기존 구현의
-- meta_limit/policy_limit 이 값을 1~100 으로 clamp 하므로(20261211180000_p2_lease_idempotency.sql:177-199)
-- 정책 행이 없을 때 실제 상한은 **100분**이다(120분이 아니다 — 기존 동작, 이번에 바꾸지 않음).
-- 정리하면 기본 설정에서: 선점 +60분 → 연장은 임대 시작 +100분까지(즉 최대 1회, 40분분) 잘리고,
-- 임대 시작 +100분을 지난 뒤의 연장은 LEASE_MAX_REACHED 다. 회수(reclaim)는 locked_until 기준이므로
-- 회수 시점도 그만큼 늦어진다(기본 설정에서 최대 60분 늦게 회수).
--
-- 기존 마이그레이션 파일은 수정하지 않고 이 파일에서 함수만 교체한다. 호스팅 DB에는
-- 적용하지 않는다(적용은 머지 후 별도 운영 절차).

create or replace function app_private.lease_interval_minutes(p_entity app_private.entities)
returns integer
language sql
stable
set search_path = ''
as $$
  select app_private.meta_limit(
    p_entity.meta,
    'lease_interval_minutes',
    app_private.policy_limit('limit.lease_interval_minutes', 60)
  );
$$;

comment on function app_private.lease_interval_minutes(app_private.entities) is
  '임대 연장 간격(분). 엔티티 meta.limits > 활성 정책 limit.lease_interval_minutes > 기본 60분. 1~100으로 clamp. 임대 최대(limit.lease_max_minutes, 기본 120분)와는 별개다.';

revoke all on function app_private.lease_interval_minutes(app_private.entities) from public;
revoke all on function app_private.lease_interval_minutes(app_private.entities) from anon;
revoke all on function app_private.lease_interval_minutes(app_private.entities) from authenticated;
