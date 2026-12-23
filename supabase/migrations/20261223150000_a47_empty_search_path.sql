-- A47: 남은 함수 145개의 search_path 를 비운다 (D-108).
--
-- 배경: AGENTS.md §4 는 SECURITY DEFINER 함수에 빈 search_path 를 요구한다. A11 이후 새로 만들거나 고친 함수는
--   지켰지만 그 전 함수 94개는 search_path = public 이었다. 이런 함수는 접두어 없는 이름을 public 에서도 찾으므로,
--   public 에 객체를 만들 수 있는 누군가가 같은 이름을 심으면 관리자 권한으로 실행될 여지가 있다.
--   지금 그런 이름을 쓰는 함수는 없다(아래). 앞으로 실수로 생기는 것까지 막는 정리다.
--
-- 바꾸는 것: 함수 설정(search_path) 하나뿐이다. 본문·권한·소유자·인자는 그대로다.
--   정의자 권한 함수가 부르는 보조 함수도 그 권한으로 돌기 때문에 일반 함수 51개도 함께 비운다.
--
-- 안전한 이유: public 을 빼면 달라지는 것은 public 에 있는 이름을 접두어 없이 쓴 곳뿐이다. 145개 본문을 모두 확인했고
--   그런 곳이 없다. 표와 내부 함수는 app_private. 을, 로그인 정보는 auth. 를 붙여 부르고 나머지는 PostgreSQL 기본
--   함수다(pg_catalog 는 search_path 가 비어도 항상 찾는다).
--
-- 여러 번 실행해도 결과가 같다. 기존 마이그레이션 파일은 수정하지 않는다.
-- 호스팅 DB 적용은 머지 후 별도 운영 절차로 한다(docs/RUNBOOK.md 2-10). 원복은 ops/2026-12-23-a47/rollback.sql.

begin;

-- 1. 정의자 권한 함수 — 화면이 부르는 RPC (54개)
alter function public.v1_ack_notification(uuid, text, integer, text) set search_path = '';
alter function public.v1_apply_retention_policy(integer, boolean) set search_path = '';
alter function public.v1_approve_cutover_unit(uuid, text, boolean, boolean, bigint, uuid) set search_path = '';
alter function public.v1_cancel_task(uuid, text, uuid) set search_path = '';
alter function public.v1_clear_emergency_stop(text) set search_path = '';
alter function public.v1_create_goal(uuid, text, text, text, numeric, numeric, text, text, date, date, uuid, jsonb) set search_path = '';
alter function public.v1_create_project(uuid, text, text) set search_path = '';
alter function public.v1_create_smoke_task(text, jsonb) set search_path = '';
alter function public.v1_create_workspace(text, text, text) set search_path = '';
alter function public.v1_emergency_stop(text, uuid, text) set search_path = '';
alter function public.v1_evaluate_learning_proposal(uuid, integer, jsonb, text, uuid) set search_path = '';
alter function public.v1_get_ops_summary() set search_path = '';
alter function public.v1_get_plan_graph(uuid) set search_path = '';
alter function public.v1_get_resource_budget() set search_path = '';
alter function public.v1_get_settings() set search_path = '';
alter function public.v1_import_legacy_batch(text, text, jsonb, text, text, uuid) set search_path = '';
alter function public.v1_list_approvals(integer) set search_path = '';
alter function public.v1_list_backup_manifests(integer) set search_path = '';
alter function public.v1_list_evaluations(uuid, integer) set search_path = '';
alter function public.v1_list_events(text, text, integer) set search_path = '';
alter function public.v1_list_knowledge_conflicts(integer) set search_path = '';
alter function public.v1_list_knowledge_versions(text, text, uuid, integer) set search_path = '';
alter function public.v1_list_learning_proposals(text, integer) set search_path = '';
alter function public.v1_list_migration_batches(integer, uuid, boolean) set search_path = '';
alter function public.v1_list_my_bindings(text, integer) set search_path = '';
alter function public.v1_list_plan_tasks(integer) set search_path = '';
alter function public.v1_list_release_gates(integer, text) set search_path = '';
alter function public.v1_list_threads(text, integer, integer) set search_path = '';
alter function public.v1_list_workspaces_goals(text, integer) set search_path = '';
alter function public.v1_observe_binding_availability(uuid, text, text, uuid) set search_path = '';
alter function public.v1_propose_knowledge(text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, uuid, uuid, uuid) set search_path = '';
alter function public.v1_reclaim_expired_leases(integer, uuid) set search_path = '';
alter function public.v1_record_backup_manifest(text, text, timestamp with time zone, text, bigint, text, text, text, jsonb, text, boolean) set search_path = '';
alter function public.v1_record_evaluation(uuid, timestamp with time zone, timestamp with time zone, jsonb, integer, jsonb, text, uuid) set search_path = '';
alter function public.v1_record_goal_measurement(uuid, numeric, timestamp with time zone, jsonb, text) set search_path = '';
alter function public.v1_record_release_gate(text, text, text, integer, text, text, text, jsonb, text) set search_path = '';
alter function public.v1_register_app_binding(jsonb, jsonb, jsonb, uuid) set search_path = '';
alter function public.v1_resolve_knowledge(uuid, text, text, text, uuid) set search_path = '';
alter function public.v1_review_task(uuid, text, text, uuid) set search_path = '';
alter function public.v1_rollback_cutover_unit(uuid, text, bigint, uuid) set search_path = '';
alter function public.v1_rollback_learning_proposal(uuid, text, uuid) set search_path = '';
alter function public.v1_search_knowledge(text[], text, text[], boolean, integer, integer, integer, uuid, uuid) set search_path = '';
alter function public.v1_send_message(uuid, text, uuid, text, uuid, uuid) set search_path = '';
alter function public.v1_set_legacy_source_verified(uuid, boolean, text) set search_path = '';
alter function public.v1_set_notification_preferences(time without time zone, time without time zone, text, boolean, jsonb) set search_path = '';
alter function public.v1_set_protect_mode(boolean, text) set search_path = '';
alter function public.v1_submit_learning_proposal(text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid, uuid) set search_path = '';
alter function public.v1_submit_plan(uuid, jsonb, uuid, bigint) set search_path = '';
alter function public.v1_submit_user_input(text, uuid, text, uuid) set search_path = '';
alter function public.v1_submit_verification(uuid, text, text, jsonb, jsonb, uuid, uuid, uuid, uuid, bigint) set search_path = '';
alter function public.v1_task_state_machine() set search_path = '';
alter function public.v1_update_binding_state(uuid, text, text, text, uuid, bigint, boolean) set search_path = '';
alter function public.v1_verify_backup_manifest(uuid, boolean, text, boolean, text) set search_path = '';
alter function public.v1_whoami() set search_path = '';

-- 2. 정의자 권한 함수 — 내부 (40개)
alter function app_private.approval_ttl_minutes() set search_path = '';
alter function app_private.backup_status() set search_path = '';
alter function app_private.binding_claim_guard(app_private.entities) set search_path = '';
alter function app_private.current_entity() set search_path = '';
alter function app_private.db_free_limit_bytes() set search_path = '';
alter function app_private.db_size_bytes() set search_path = '';
alter function app_private.emergency_stop_active(app_private.entities, uuid) set search_path = '';
alter function app_private.ensure_notification_settings(uuid) set search_path = '';
alter function app_private.entities_binding_lifecycle_guard() set search_path = '';
alter function app_private.evaluate_learning_proposal_impl(app_private.entities, uuid, integer, jsonb, text) set search_path = '';
alter function app_private.heartbeat_lease_impl(app_private.entities, uuid, text, text, jsonb, bigint) set search_path = '';
alter function app_private.idempotency_complete(uuid, uuid, jsonb) set search_path = '';
alter function app_private.knowledge_visible(app_private.entities, app_private.knowledge) set search_path = '';
alter function app_private.learning_freeze_state() set search_path = '';
alter function app_private.legacy_batch_refresh(uuid) set search_path = '';
alter function app_private.legacy_batch_stage(uuid) set search_path = '';
alter function app_private.legacy_cutover_blockers(app_private.legacy_migration_items) set search_path = '';
alter function app_private.legacy_item_json(app_private.legacy_migration_items) set search_path = '';
alter function app_private.legacy_latest_comparison(uuid) set search_path = '';
alter function app_private.notification_cooldown_minutes() set search_path = '';
alter function app_private.policy_limit(text, integer) set search_path = '';
alter function app_private.promote_knowledge_for_proposal(app_private.learning_proposals, app_private.entities) set search_path = '';
alter function app_private.propose_knowledge_impl(app_private.entities, text, text, text, text, text, text, numeric, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, uuid, uuid) set search_path = '';
alter function app_private.protect_mode_state() set search_path = '';
alter function app_private.record_evaluation_impl(app_private.entities, uuid, timestamp with time zone, timestamp with time zone, jsonb, integer, jsonb, text) set search_path = '';
alter function app_private.register_app_binding_impl(app_private.entities, jsonb, jsonb, jsonb) set search_path = '';
alter function app_private.report_retention_days() set search_path = '';
alter function app_private.resolve_knowledge_impl(app_private.entities, uuid, text, text, text) set search_path = '';
alter function app_private.restore_knowledge_version(app_private.knowledge, app_private.entities) set search_path = '';
alter function app_private.retry_attempt_limit() set search_path = '';
alter function app_private.rollback_applied_knowledge(uuid) set search_path = '';
alter function app_private.send_message_impl(app_private.entities, uuid, text, uuid, text, uuid) set search_path = '';
alter function app_private.submit_learning_proposal_impl(app_private.entities, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, uuid, uuid) set search_path = '';
alter function app_private.submit_plan_impl(app_private.entities, uuid, jsonb, bigint) set search_path = '';
alter function app_private.submit_task_result_impl(app_private.entities, uuid, text, jsonb, bigint) set search_path = '';
alter function app_private.update_binding_state_impl(app_private.entities, uuid, text, text, text, bigint, boolean) set search_path = '';
alter function app_private.v1_create_smoke_task(text, jsonb) set search_path = '';
alter function app_private.v1_get_settings() set search_path = '';
alter function app_private.v1_submit_plan(uuid, jsonb, uuid, bigint) set search_path = '';
alter function app_private.write_gate(text) set search_path = '';

-- 3. 위 함수들이 부르는 보조 함수 (51개)
alter function app_private.admin_task_json(app_private.tasks) set search_path = '';
alter function app_private.approval_payload_hash(app_private.tasks) set search_path = '';
alter function app_private.approval_required_for(app_private.tasks) set search_path = '';
alter function app_private.backup_manifest_json(app_private.backup_manifests) set search_path = '';
alter function app_private.binding_json(app_private.entities) set search_path = '';
alter function app_private.binding_rank(text) set search_path = '';
alter function app_private.binding_vocabulary() set search_path = '';
alter function app_private.db_usage_band(numeric) set search_path = '';
alter function app_private.db_usage_stage(numeric) set search_path = '';
alter function app_private.effective_verification_level(text, integer, text) set search_path = '';
alter function app_private.evaluation_json(app_private.evaluations) set search_path = '';
alter function app_private.evaluation_label(text) set search_path = '';
alter function app_private.evaluation_weights() set search_path = '';
alter function app_private.events_append_only() set search_path = '';
alter function app_private.evidence_is_safe(jsonb) set search_path = '';
alter function app_private.first_line(text, integer) set search_path = '';
alter function app_private.goal_json(app_private.entities) set search_path = '';
alter function app_private.goal_progress(jsonb, numeric) set search_path = '';
alter function app_private.json_response(boolean, text, text, jsonb) set search_path = '';
alter function app_private.key_reference_valid(text) set search_path = '';
alter function app_private.knowledge_json(app_private.knowledge, boolean) set search_path = '';
alter function app_private.knowledge_scope_rank(text) set search_path = '';
alter function app_private.knowledge_truth_rank(text) set search_path = '';
alter function app_private.learning_proposal_json(app_private.learning_proposals) set search_path = '';
alter function app_private.learning_risk_auto_promotable(text) set search_path = '';
alter function app_private.lease_max_minutes(app_private.entities) set search_path = '';
alter function app_private.legacy_comparison_json(app_private.legacy_migration_comparisons) set search_path = '';
alter function app_private.legacy_item_idempotency_key(text, text) set search_path = '';
alter function app_private.legacy_timestamp(text) set search_path = '';
alter function app_private.lifecycle_transition_allowed(text, text) set search_path = '';
alter function app_private.live_lease_limit(app_private.entities) set search_path = '';
alter function app_private.looks_like_secret(text) set search_path = '';
alter function app_private.message_json(app_private.reports) set search_path = '';
alter function app_private.meta_limit(jsonb, text, integer) set search_path = '';
alter function app_private.notification_settings_json(app_private.notification_settings) set search_path = '';
alter function app_private.plan_graph_error(text, jsonb) set search_path = '';
alter function app_private.quota_group_of(app_private.entities) set search_path = '';
alter function app_private.release_gate_json(app_private.release_gates) set search_path = '';
alter function app_private.report_json(app_private.reports) set search_path = '';
alter function app_private.restricted_to_admin(jsonb) set search_path = '';
alter function app_private.risk_verification_default(text) set search_path = '';
alter function app_private.task_brief_json(app_private.tasks) set search_path = '';
alter function app_private.task_json(app_private.tasks) set search_path = '';
alter function app_private.task_transition_allowed(text, text) set search_path = '';
alter function app_private.tasks_enforce_transition() set search_path = '';
alter function app_private.tasks_release_dependents() set search_path = '';
alter function app_private.thread_json(app_private.entities) set search_path = '';
alter function app_private.thread_visible(app_private.entities, uuid) set search_path = '';
alter function app_private.timezone_valid(text) set search_path = '';
alter function app_private.touch_updated_at() set search_path = '';
alter function app_private.verified_level_label(integer) set search_path = '';

commit;
