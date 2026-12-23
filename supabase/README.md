# supabase/ — 마이그레이션과 1회 부트스트랩

이 디렉터리는 AURORA의 DB 계약입니다. P1·P2 마이그레이션은 2026-12-11 운영 프로젝트에 적용되어
admin·agent 라이브 왕복을 확인했습니다(사용자 확인). 그 뒤 파일의 적용 여부는 저장소에 기록이 없으니 적용 전에
확인합니다. **A45는 아직 적용 전입니다**(`docs/RUNBOOK.md` 2-9).
P4는 P3의 컬럼·함수에, P5는 P4의 task·verification 컬럼에, P6는 P4·P5에, P7은 P6의
`v1_get_ops_summary`·`v1_get_settings`와 P1·P4의 생성 RPC에, P8은 P7의 보호 모드 게이트(`write_gate`)에
의존하므로 순서를 지켜야 합니다. 적용은 PR 검토·승인 뒤 사용자(또는
승인받은 사람)가 수행합니다 (AGENTS.md §2).

## 구성

| 경로 | 내용 |
|---|---|
| `migrations/20261211120000_p1_core_schema.sql` | `app_private` 스키마, 6개 테이블(`entities`·`tasks`·`knowledge`·`reports`·`events`·`policies`), 인덱스·제약, RLS enable, 권한 철회, `events` append-only 트리거 |
| `migrations/20261211120100_p1_rpc_smoke.sql` | 응답 봉투, 신원 해석, `v1_whoami`·`v1_list_agent_tasks`·`v1_claim_task`·`v1_submit_task_result`·`v1_create_smoke_task`, execute grant |
| `migrations/20261211180000_p2_lease_idempotency.sql` | 임대·체크포인트·시도 컬럼, `idempotency_keys`, 상태 전이 트리거, `v1_heartbeat_lease`·`v1_reclaim_expired_leases`(admin)·`_scheduler`(service_role)·`v1_review_task`·`v1_cancel_task`·`v1_task_state_machine`, 한도 함수 |
| `migrations/20261211190000_p3_worker_failure_bindings.sql` | `tasks.lease_token`·`failure_code`·`failed` 상태, `entities` 바인딩 컬럼(lifecycle·availability·agent/app/app_account·user_disabled), `v1_report_task_failure`·`v1_list_my_bindings`·`v1_list_bindings`·`v1_update_binding_state`·`v1_observe_binding_availability`, 가용성 게이트가 붙은 `v1_claim_task` |
| `migrations/20261211210000_p4_planning_collab_verification.sql` | `tasks` 계획·의존성·검증·승인 컬럼과 `waiting_dependency`·`waiting_approval` 상태, `reports.thread_id`·`revision_of`·`evidence`, `events.severity`, `effect_keys` 장부, `v1_submit_user_input`·`v1_send_message`·`v1_list_thread_messages`·`v1_submit_plan`·`v1_submit_verification`·`v1_decide_approval`·`v1_list_plan_tasks`·`v1_get_plan_graph`·`v1_list_approvals`·`v1_emergency_stop`·`v1_clear_emergency_stop`·`v1_prepare_effect`·`v1_commit_effect_receipt`, 선행 자동 개방 트리거 |
| `migrations/20261211220000_p5_memory_learning_performance.sql` | `knowledge` 스코프·유효기간·supersedes·`proposed` 상태, `learning_proposals`·`evaluations` 테이블, `v1_search_knowledge`·`v1_propose_knowledge`·`v1_resolve_knowledge`·`v1_list_knowledge_versions`·`v1_list_knowledge_conflicts`·`v1_submit_learning_proposal`·`v1_evaluate_learning_proposal`·`v1_rollback_learning_proposal`·`v1_list_learning_proposals`·`v1_record_evaluation`·`v1_list_evaluations`·`v1_register_app_binding`·`v1_list_agents`, 바인딩 생애주기 가드 트리거 |
| `migrations/20261211230000_p6_admin_ops_notifications.sql` | `entities.parent_id`·`tasks.goal_id`, `notifications`·`notification_settings`·`goal_measurements` 테이블, `v1_list_reports`·`v1_get_report`·`v1_list_notifications`·`v1_ack_notification`·`v1_get_ops_summary`·`v1_briefing`·`v1_list_workspaces_goals`·`v1_create_workspace`·`v1_create_project`·`v1_create_goal`·`v1_record_goal_measurement`·`v1_list_tasks`·`v1_list_threads`·`v1_get_agent_detail`·`v1_list_events`·`v1_get_settings`·`v1_set_notification_preferences`, 알림 후보·동기화 함수와 설정 트리거 |
| `migrations/20261211235000_p7_quota_retention_backup.sql` | `resource_controls`·`backup_manifests`·`release_gates` 테이블, `v1_get_resource_budget`·`v1_set_protect_mode`·`v1_record_backup_manifest`·`v1_verify_backup_manifest`·`v1_list_backup_manifests`·`v1_apply_retention_policy`·`v1_record_release_gate`·`v1_list_release_gates`, P7 자원 단계·보호 모드·게이트 함수. P6의 `v1_get_ops_summary`·`v1_get_settings` 본문과 P1·P4의 `v1_create_smoke_task`·`v1_submit_plan`은 `app_private`로 옮기고 `public` 래퍼로 유지(보호 모드 노출·생성 게이트) |
| `migrations/20261212000000_p8_legacy_migration_cutover.sql` | `legacy_migration_batches`·`legacy_migration_items`·`legacy_migration_comparisons` 테이블, `v1_import_legacy_batch`(읽기 전용 수집, 업무는 `blocked`)·`v1_record_shadow_comparison`(필드별 비교)·`v1_set_legacy_source_verified`·`v1_approve_cutover_unit`(레거시 중지 확인 필수)·`v1_rollback_cutover_unit`·`v1_list_migration_batches`. 기존 테이블·함수의 동작은 바꾸지 않음 |
| `migrations/20261213070000_a16_admin_password_provisioning.sql` | 관리자(admin)가 에이전트 계정의 비밀번호를 지정할 수 있게 하는 판정·감사 함수 3개(`app_private.agent_password_target` + 공개 `v1_admin_authorize_password_target`·`v1_record_entity_password_change`). 공개 RPC 2개는 **service_role 전용**이며 Edge Function `admin-update-password`만 호출합니다. 테이블·RLS·기존 RPC는 바꾸지 않음 |
| `migrations/20261213090000_a19_write_response_masking.sql` | 쓰기 응답 마스킹(A19): `app_private.viewer_is_agent()` 추가, `task_json`·`task_brief_json`이 agent 호출자에게 restrictedToAdmin 일감의 `payload`를 `null`로 반환, `v1_claim_task`는 agent의 restricted 일감 수령을 `NOT_FOUND`로 거절, `v1_claim_next_task`는 후보에서 제외. 테이블·RLS·기존 마이그레이션 파일은 바꾸지 않음 |
| `migrations/20261213110000_a21_coding_pool_cross_review.sql` | 코딩 로드밸런싱·교차검증(A21): 뮤즈(`js`·`kn`)에 코딩 역량, `msk`에 `code_review_muse`를 더하고, `claim_task_eligible`이 리뷰 일감(`code_review_muse`·`code_review_cue`)에서 리뷰 대상 코드를 쓴 실행자 본인을 수령 단계에서 거절합니다(선행·payload.fixTaskId·부모·같은 PR 최근 코딩 일감 순 판정, 관리자 예외). 테이블·RLS·공개 RPC 표면은 바꾸지 않음 |
| `migrations/20261213120000_a22_restricted_replay_guard.sql` | A19 후속(A22): `app_private.idempotency_begin`이 멱등 재생 응답에서 현재 `restrictedToAdmin` 상태를 재판정해 agent에게 `data.task.payload`·`data.tasks[].payload`를 가리고, `app_private.claim_task_impl`이 `for update` 직후 제한 여부를 재검사해 비관리자면 `NOT_FOUND`. 응답 구조·상태 전이·멱등성·기존 마이그레이션 파일은 그대로 |
| `migrations/20261213130000_a23_claim_reentry_restriction_guard.sql` | A22 후속(A23): `app_private.claim_task_impl`의 기존 임대 재접속 분기가 `for update`로 최신 행을 잠근 뒤 제한 여부를 재검사해 비관리자면 `NOT_FOUND`. 비-restricted 재접속·관리자 재접속 응답과 기존 마이그레이션 파일은 그대로 |
| `migrations/20261213210000_a24_bindings_pagination.sql` | A24(PR #49 자동 수정 R2): `v1_list_bindings`에 `p_offset`·`total`·`nextOffset` 페이지 조회 추가. 기존 3개 인자 호출은 그대로 |
| `migrations/20261213140000_a25_capability_mismatch_exclusion.sql` | A25(D-087): `CAPABILITY_MISMATCH` 반납자를 `payload.excludedAgentIds`에 누적하고 시도 횟수를 되돌리며, `claim_task_eligible`이 제외자를 거절. `review_coding_authors`에 `codingAuthorIds`·`codingAuthorHandles`·`codingAuthorEmails` 경로 추가 |
| `migrations/20261214120000_a26_agent_task_feed_eligibility.sql` | A26(D-088): `v1_list_agent_tasks`의 열린 일감 분기를 `claim_task_eligible`로 판정 — 에이전트 피드에서 자기 리뷰 금지·제외·역량 불일치 일감을 숨긴다(관리자는 전체, 빈 `search_path`) |
| `migrations/20261217090000_a43_agent_approvals.sql` | A43(D-103): 에이전트가 연락처 없이 총괄에게 승인·질문을 올린다 — 테이블 `agent_approvals`(requester·task·title·summary·action_type·payload≤16KB·pending/approved/rejected/expired·expires_at 7일)와 `v1_agent_api` 액션 `request_approval`·`approval_status`·`approvals`·`approval_resolve`, `agent_feed_for` 응답에 `approvals`·`approvalsPending` 추가 |
| `migrations/20261222140000_a44_external_auth_binding_fix.sql` | A44(D-105): 외부 서비스 로그인 실패가 운영센터 바인딩을 잠그지 않게 하고(`BLOCKED_EXTERNAL_AUTH`), `connection_error_confirmed` 바인딩을 성공한 API 호출에서 복구 |
| `migrations/20261223100000_a45_flow_fixes_and_home_overview.sql` | A45(D-106): 검증·승인 기한·계획 중지·재시도·알림·관제 집계 수정(함수 16개 본문, 트리거 2개, `notifications.resolved_at`)과 `v1_home_overview`·`v1_request_verification`·`v1_list_agent_requests`·`v1_resolve_agent_request` 추가. A44 다음에 적용, 적용·원복은 RUNBOOK 2-9 |
| `migrations/20261223150000_a47_empty_search_path.sql` | A47(D-108): `search_path = public` 이던 함수 145개(정의자 권한 94 · 보조 51)의 설정을 빈 값으로. 본문·권한·데이터는 그대로. 적용 전 확인과 원복은 `ops/2026-12-23-a47/` |
| `migrations/20261223160000_a48_policy_block_task_only.sql` | A48(D-109): `failure_availability('POLICY_BLOCK')` 를 null 로 — 업무 하나를 거절해도 그 AI의 바인딩이 잠기지 않는다. 원복은 `ops/2026-12-23-a48/rollback.sql` |
| `functions/admin-update-password/` | Edge Function(Deno): 호출자 JWT 검증 → service_role RPC로 admin/대상 판정 → `auth.admin.updateUserById`로 비밀번호 변경 → 감사 이벤트. 감사 기록이 실패하면 성공을 실패로 뒤집지 않되 200 응답에 `audit: 'failed'`·경고 문구를 함께 싣고 서버 로그에 남깁니다(조용히 삼키지 않음). 배포는 사람이 승인 후 수행(`docs/RUNBOOK.md` 2-2h) |
| `seed/0001_admin_entity.sql.example` | 관리자 Auth 계정과 entities 행을 연결하는 **1회 수동** SQL 템플릿 |
| `seed/0002_app_bindings.sql.example` | 앱·계정·바인딩을 등록하는 **1회 수동** SQL 템플릿(placeholder 치환) |

## 적용 순서 (Supabase Dashboard → SQL Editor)

1. `20261211120000_p1_core_schema.sql` 전체 실행
2. `20261211120100_p1_rpc_smoke.sql` 전체 실행
3. 관리자 Auth 계정을 만든 뒤(대시보드 Authentication → Users), `seed/0001_admin_entity.sql.example`의
   `<ADMIN_EMAIL>`을 실제 관리자 이메일로 바꿔 실행
4. (P2) `20261211180000_p2_lease_idempotency.sql` 전체 실행 — P1 함수 2개를 drop 후 같은 이름·기본 인자로
   재생성하므로 적용 중에는 `/agent`를 쓰지 않습니다. 절차·확인 쿼리는 `docs/RUNBOOK.md` 2-2
5. (P3) `20261211190000_p3_worker_failure_bindings.sql` 전체 실행 — 컬럼 추가와 함수 재생성이 있습니다.
   절차·확인 쿼리는 `docs/RUNBOOK.md` 2-2b
6. (P4) `20261211210000_p4_planning_collab_verification.sql` 전체 실행 — **P3 적용 후에만**. 새 상태·컬럼·
   함수·트리거와 `effect_keys` 장부를 추가합니다. 절차·확인 쿼리는 `docs/RUNBOOK.md` 2-2c
7. (P5) `20261211220000_p5_memory_learning_performance.sql` 전체 실행 — **P4 적용 후에만**. 기억 스코프·
   버전, 학습 제안·평가 테이블과 RPC, 앱 등록 RPC·생애주기 가드를 추가합니다. 절차·확인 쿼리는
   `docs/RUNBOOK.md` 2-2d
8. (P6) `20261211230000_p6_admin_ops_notifications.sql` 전체 실행 — **P5 적용 후에만**. 워크스페이스·
   목표 계층, 알림·방해 금지·목표 측정 테이블, 관제·브리핑·보고서·업무·스레드·감사·설정 RPC를 추가합니다.
   절차·확인 쿼리는 `docs/RUNBOOK.md` 2-2e
9. (P7) `20261211235000_p7_quota_retention_backup.sql` 전체 실행 — **P6 적용 후에만**. 무료 한도 단계·보호
   모드·게이트, 백업 기록·검증·정리 RPC, 배포·원복 게이트를 추가하고 함수 4개를 `app_private` 본문 +
   `public` 래퍼로 바꿉니다(호출 이름·인자 동일). 절차·확인 쿼리는 `docs/RUNBOOK.md` 2-2f
10. (P8) `20261212000000_p8_legacy_migration_cutover.sql` 전체 실행 — **P7 적용 후에만**. 이관 원장 3개
   테이블과 RPC 6개를 **추가만** 합니다(기존 함수·답 변경 없음). 적용 뒤 `/migration`에서 수집 현황을
   볼 수 있고, 레거시 표 수집·비교·단위 전환은 RUNBOOK 2-2g 순서를 따릅니다
10. (선택) 앱을 등록할 때 `seed/0002_app_bindings.sql.example`의 `<PLACEHOLDER>`(agent handle·앱 이름·계정
   label·quota group)를 채워 실행하거나 P5 이후 `/apps` 등록 폼을 사용합니다. 등록 후 상태 변경은 `/apps`(admin) 또는 RPC로만 합니다
11. (A16, 비밀번호 관리) `20261213070000_a16_admin_password_provisioning.sql` 전체 실행 후,
   Edge Function `admin-update-password`를 별도로 배포합니다(`supabase functions deploy admin-update-password`).
   두 공개 RPC는 service_role 전용이며, 배포 전에는 `/agents`의 에이전트 비밀번호 폼이 404를 안내합니다.
   절차·확인 쿼리·되돌림은 `docs/RUNBOOK.md` 2-2h

마이그레이션은 한 번에 실행하도록 작성되었습니다. 중간에 실패하면 오류 지점을 먼저 확인하고,
부분 적용 상태로 다시 돌리지 마세요. 되돌릴 때는 `drop schema app_private cascade;`(모든 업무 데이터
삭제)이며, 실행 전 백업이 필요합니다.

## 보안 경계

- 업무 테이블과 RPC 장부(`idempotency_keys`·`effect_keys`)는 `app_private`에 있고 Data API에 노출되지
  않습니다. `anon`·`authenticated`는 테이블 권한이 전혀 없으며, 접근은 `public.v1_*` RPC로만
  이루어집니다(스케줄러 함수는 `service_role` 전용). A16의 `v1_admin_authorize_password_target`·
  `v1_record_entity_password_change`도 **service_role 전용**이며, Edge Function이 호출자 JWT로 얻은 uid를
  넘겨 admin 여부를 서버에서 다시 판정합니다.
- 모든 RPC는 `SECURITY DEFINER`, `search_path = public`, 스키마 한정 이름을 쓰고 호출자를
  `auth.uid()`로만 해석합니다. 클라이언트가 보낸 entity id를 신뢰하지 않습니다.
- 신규 계정에 권한을 주려면 SQL Editor에서 entities 행을 추가합니다(앱에 권한 부여 UI는 없음).
- `service_role`에도 테이블 grant를 주지 않았습니다. 서버 작업이 필요해지면 RPC를 추가하는 쪽을
  우선하고, 테이블 직접 grant는 별도 승인·결정으로 남깁니다.

## 검증

`npm run test`가 실제 PostgreSQL 엔진(PGlite)에 이 파일들을 적용하고 권한·상태 전이·이벤트를
검사합니다(`tests/integration/migrations.test.ts`, INTEGRATION). Supabase 호스팅 프로젝트에
적용한 뒤의 확인은 `docs/RUNBOOK.md` 절차를 따릅니다.
