# TRACEABILITY — D01~D30 요구사항 추적

상태 어휘: `NOT_STARTED` · `IMPLEMENTED_UNTESTED` · `UNIT_PASS` · `INTEGRATION_PASS` · `REAL_APP_VERIFIED` · `BLOCKED` · `RELEASED`.

“파일이 있다”와 “실제로 작동한다”는 다릅니다. P1 PR(#2)은 **마이그레이션 2개, RPC 5개,
`/login`·`/agent`의 실제 호출, INTEGRATION 19건**을 추가했고, P1 마이그레이션은 2026-12-11 운영
프로젝트에 적용되어 admin·agent 계정으로 생성→가져오기→제출 왕복을 확인했습니다(사용자 확인 — 이
문서는 그 실행 기록 자체를 보관하지 않습니다).

PR #3(P2)은 마이그레이션 1개, RPC 6개 추가·2개 확장, 상태 전이 트리거, 멱등·한도 계층을 올렸고
`main`에 머지되었습니다. 위 배경에 따라 **P1·P2 마이그레이션은 운영 프로젝트에 적용 완료**입니다
(사용자 확인).

PR #4(P3)는 마이그레이션 1개(실패/부분결과 RPC·임대 토큰·`failed` 상태·바인딩 4개 RPC·가용성
게이트), `/agent` 고도화, `/apps` 바인딩 관제, 시드 예시 1개, INTEGRATION 21건(총 70건)·UNIT/MOCK
49건(총 99건)을 올려 `main`에 머지되었습니다.

P4 PR(#5)은 마이그레이션 1개(자유 텍스트→PLAN, PLAN DAG 원자 등록, 협업 메시지, 독립 검증·승인,
긴급 정지·effect_key, `/planning`)와 INTEGRATION 25건(총 95건)·UNIT/MOCK 15건(총 114건)을 올려 `main`에
머지되었습니다.

이번 P5 PR(#6)은 **마이그레이션 1개(계층형 기억 스코프·유효기간·supersedes 버전, 충돌 시 disputed
제안+VERIFY, 8~20건/12KiB 검색 예산, learning_proposals·evaluations 테이블, 학습 제안 동결·위험등급
자동 승격 차단·회귀 원복, 6항목 성과 평가, 신규 앱 등록·생애주기 전이·EOS 인증 폐기), `/memory`·
`/learning` 화면, `/apps` 등록 폼, INTEGRATION 31건 추가(총 126건)·UNIT/MOCK 14건 추가(총 128건,
합계 254건)**를 올려 `main`에 머지되었습니다.

이번 P6 PR(#7)은 **마이그레이션 1개(`entities.parent_id`·`tasks.goal_id`, `notifications`·
`notification_settings`·`goal_measurements` 테이블, §10.3 관제 지표 RPC `v1_get_ops_summary`,
SQL 사실 브리핑 `v1_briefing`, 알림 목록·확인 RPC와 방해 금지 시간 설정, 보고서·업무·스레드·AI 인력·
감사·설정 조회 RPC, 워크스페이스·프로젝트·목표 생성과 측정 RPC), 15개 관리자 메뉴 화면
(`/home`·`/chat`·`/workspaces`·`/agents`·`/apps`·`/tasks`·`/goals`·`/collaboration`·`/reports`·
`/memory`·`/approvals`·`/notifications`·`/ops`·`/development`·`/settings`), 반응형 셸·라이트/다크/시스템
테마·메뉴 즐겨찾기·검색·페이지네이션·빈/오류/로딩 상태, INTEGRATION 21건 추가(총 147건)·
UNIT/MOCK 19건 추가(총 93건, `src` 단위 테스트 포함 147건, 합계 294건)**를 올립니다. **P3~P6
마이그레이션은 아직 운영 프로젝트에 적용하지 않았고, P4는 P3 위에서, P5는 P4 위에서, P6는 P4·P5
위에서만 동작합니다.** 따라서 P3~P6 동작은 PGlite INTEGRATION까지만 검증된 상태입니다. 실제 외부 AI
앱 왕복(REAL-APP)은 아직 없습니다. CI는 저장소에 포함되어 `main` push 실행 `48747884471`이
성공했습니다(D-024). 이 PR의 CI 실행 결과는 PR 화면의 Actions에서 확인합니다.

이번 P7 PR(#8)은 **마이그레이션 1개(자원 단계·보호 모드·게이트, `backup_manifests`·`release_gates`·
`resource_controls`, 백업 기록·검증·목록·보존 정리 RPC, 배포·원복 게이트 RPC, `v1_get_ops_summary`·
`v1_get_settings`의 보호 모드 노출 + 신규 업무·자율 PLAN 생성 게이트)**, **암호화 백업 CLI 2개**
(`scripts/backup-export.mjs`·`scripts/backup-restore-verify.mjs`, Node 표준 `crypto` AES-256-GCM + scrypt,
SHA-256 manifest, 격리 PGlite 복원 검증), `/ops` 보호 모드·백업·정리 카드와 `/development` 배포·원복
게이트 카드, **빌드 청크 분할**을 올립니다. **P3~P7 마이그레이션은 아직 운영 프로젝트에 적용하지
않았습니다.** 따라서 P7 동작은 PGlite INTEGRATION과 로컬 CLI 실행까지만 검증된 상태입니다(D-052~D-056).

## P0 산출물과 증거

| 산출물 | 위치 | 검증 | 상태 |
|---|---|---|---|
| 최상위 명세 원문 | `MASTER_SPEC.md` (sha256 `8900b0a8…7893d`) | CI 해시 검사 | 검증됨 |
| 개발 AI 계약 | `AGENTS.md` | 리뷰 | 검증됨 |
| 결정 기록 | `docs/DECISIONS.md` | 리뷰 | 검증됨 |
| 앱 실측표 초안 | `docs/APP_CAPABILITY_MATRIX.md` | 전 항목 `not_tested` 명시 | 검증됨(초안) |
| 운영 절차 | `docs/RUNBOOK.md` | 리뷰 + 적용 절차 추가 | 검증됨 |
| 출시 체크리스트 | `docs/RELEASE_CHECKLIST.md` | 리뷰 | 검증됨 |
| 정적 앱 | `src/` (`/`, `/login`, `/agent`) | `npm run build`, 라우트 렌더 테스트 | UNIT_PASS |
| 상태 머신 UI 미러 | `src/domain/taskStatus.ts` | `taskStatus.test.ts` 7건 | UNIT_PASS |
| 환경 게이트(공개 키 화이트리스트) | `src/lib/env.ts` · `src/lib/envPolicy.ts` | `env.test.ts`·`envPolicy.test.ts` (음성 테스트 포함) | UNIT_PASS |
| 빌드 전 비밀키 차단 | `vite.config.ts` (`aurora-public-env-secret-guard`) | 비밀키 `.env`에서 `npm run build` 중단 확인 + 정책 단위 테스트 | UNIT_PASS |
| 빌드 산출물 비밀 스캔 | `scripts/check-dist-secrets.mjs` (`npm run scan:dist`) | 정상 dist 통과(4 files) · CI에서도 실행 | UNIT_PASS (로컬) |
| 세션 처리 | `src/features/auth/LoginPage.tsx` | `login.test.tsx` (signOut 오류·onAuthStateChange·해제) | UNIT_PASS |
| 서버 API 계층 | `src/lib/auroraApi.ts` | `auroraApi.test.ts` 7건(봉투·오류 매핑·호출 인자) | UNIT_PASS (MOCK) |
| `/agent` 실연결 | `src/features/agent/AgentPage.tsx` | `agentFlow.test.tsx` 7건(목록·claim·submit·거절 표시) | UNIT_PASS (MOCK) |
| DB 스키마·RLS·RPC (P1) | `supabase/migrations/20261211120000…` · `20261211120100…` | `tests/integration/migrations.test.ts` (PGlite 실제 PostgreSQL) | INTEGRATION_PASS (로컬·CI) · **호스팅 프로젝트 적용(사용자 확인)** |
| P2 마이그레이션 | `supabase/migrations/20261211180000_p2_lease_idempotency.sql` (임대 컬럼·`idempotency_keys`·전이 트리거·RPC 6개) | 같은 파일 INTEGRATION 30건 추가 | INTEGRATION_PASS · **호스팅 프로젝트 미적용** |
| 상태 전이 강제 | `app_private.task_transition_allowed` + `tasks_enforce_transition` 트리거, `v1_task_state_machine()` | 잘못된 직접 UPDATE `23514`, 그래프 조회 | INTEGRATION_PASS |
| 임대 하트비트·체크포인트 | `v1_heartbeat_lease`, `tasks.checkpoint` | 연장·최대 임대·만료·권한·버전, event 2종 | INTEGRATION_PASS |
| 만료 임대 회수 | `v1_reclaim_expired_leases`(admin) · `v1_reclaim_expired_leases_scheduler`(service_role) | batch·감사 event·권한 경계 | INTEGRATION_PASS · Cron 미등록 |
| 멱등 request_id | `app_private.idempotency_keys` + 각 RPC의 `p_request_id` | 재전송 1회 효과, id 재사용 CONFLICT, actor별 분리 | INTEGRATION_PASS |
| 동시 실행·quota 한도 | `limit.agent_concurrent_claims` / `limit.quota_group_concurrent_claims` / `entities.meta.limits` | 정책·entity·그룹 한도 | INTEGRATION_PASS |
| 관리자 검수·취소 | `v1_review_task` · `v1_cancel_task` | 완료/재작업/차단/재개/취소·event·권한 | INTEGRATION_PASS |
| `/agent` P2 UI | `src/features/agent/AgentPage.tsx`, `src/lib/requestId.ts`, `src/lib/auroraApi.ts` | MOCK 13건 + UNIT 4건 | UNIT_PASS (MOCK) |
| P3 마이그레이션 | `supabase/migrations/20261211190000_p3_worker_failure_bindings.sql` (실패 RPC·임대 토큰·`failed`·바인딩 컬럼·RPC 4개·가용성 게이트) | 같은 파일 INTEGRATION 21건 | INTEGRATION_PASS · **호스팅 프로젝트 미적용** |
| 실패/부분 결과 보고 | `v1_report_task_failure`, `reports`(kind=result, `aurora.task-failure.v1`), `tasks.checkpoint` 보존 | §10.2 14개 코드·차단/재시도/종료·멱등·토큰·부분 결과 | INTEGRATION_PASS |
| 임대 토큰 소유권 | `tasks.lease_token` + `tasks_lease_bookkeeping` 트리거 | claim 발급·재접속 동일 토큰·회수/제출 시 소거·불일치 `LEASE_TOKEN_MISMATCH` | INTEGRATION_PASS |
| 바인딩 상태 | `entities.lifecycle/availability/agent_id/app_id/app_account_id/user_disabled`, `v1_list_my_bindings`·`v1_list_bindings`·`v1_update_binding_state`·`v1_observe_binding_availability` | 조회 범위·admin 전용·사용자 비활성 보호·EOS 종결·버전 검사 | INTEGRATION_PASS |
| 가용성 게이트 | `app_private.binding_claim_guard` + `v1_claim_task` | quota 소진·연결 오류·비활성/EOS에서 claim 거절, 바인딩 없는 계정은 기존 동작 유지 | INTEGRATION_PASS |
| `/agent` P3 UI | `src/features/agent/AgentPage.tsx`, `instructions.ts`, `failureDraft.ts`, `BindingStatusCard.tsx`, `FailureReportCard.tsx`, `RepeatInstructionCard.tsx` | MOCK 7건 + 헬퍼 UNIT 10건 | UNIT_PASS (MOCK) |
| `/apps` 바인딩 관제 | `src/features/apps/AppsPage.tsx`, `capabilityMatrix.ts` | MOCK 4건 | UNIT_PASS (MOCK) |
| P4 마이그레이션 | `supabase/migrations/20261211210000_p4_planning_collab_verification.sql` (PLAN DAG·대기 상태·협업 메시지·독립 검증·승인·긴급 정지·effect_key·조회 RPC) | 같은 파일 INTEGRATION 25건 | INTEGRATION_PASS · **호스팅 프로젝트 미적용** |
| 자유 텍스트·PLAN | `v1_submit_user_input`, `entities(kind=thread)`, `reports(kind=message)` | thread·message·PLAN 생성, 비관리자 거절, 멱등 | INTEGRATION_PASS |
| PLAN DAG | `v1_submit_plan`, `app_private.tasks_release_dependents` | 4노드 DAG·깊이·자동 개방, 순환/깊이/12개/root 40 원자 거절 | INTEGRATION_PASS |
| 협업 메시지 | `v1_send_message`·`v1_list_thread_messages`·`reports.revision_of` | 원본 불변·정정 연결·가시성 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| 독립 검증·승인 | `v1_submit_verification`·`v1_decide_approval`·`approval.*` 정책 | 자체 검증 거절·라운드 제한·payload 결속·만료·반려 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| 긴급 정지·effect_key | `v1_emergency_stop`·`v1_clear_emergency_stop`·`v1_prepare_effect`·`v1_commit_effect_receipt`·`app_private.effect_keys` | claim/승인/효과 준비 차단, 중복·충돌·영수증 | INTEGRATION_PASS |
| `/planning` 화면 | `src/features/planning/PlanningPage.tsx`, `src/app/App.tsx`, `AppShell.tsx` | MOCK 5건(목록·DAG·접수·승인·거절) | UNIT_PASS (MOCK) |
| `/agent` 협업 카드 | `src/features/agent/CollaborationCard.tsx` | MOCK 5건(전송·검증·자체검증 거절·승인 대기·미선택) | UNIT_PASS (MOCK) |
| 상태 그래프 미러 | `src/domain/taskStatus.ts` (`OPERATIONAL_*`) | INTEGRATION에서 서버 `v1_task_state_machine`과 상태·간선 비교 | INTEGRATION_PASS |
| P5 마이그레이션 | `supabase/migrations/20261211220000_p5_memory_learning_performance.sql` (기억 스코프·버전·충돌, 학습 제안, 평가, 앱 등록·생애주기) | 같은 파일 INTEGRATION 31건 | INTEGRATION_PASS · **호스팅 프로젝트 미적용** |
| 계층형 기억 검색 | `v1_search_knowledge`, `app_private.knowledge_visible`, `knowledge_json` | 스코프·sensitivity·truth_state·만료 필터, 20건/12KiB 예산·nextOffset, secret 미반환 | INTEGRATION_PASS |
| 기억 충돌·버전 | `v1_propose_knowledge`, `v1_resolve_knowledge`, `v1_list_knowledge_versions`, `v1_list_knowledge_conflicts` | 충돌 시 proposed/disputed+VERIFY, accept/reject/deprecate/restore, 이력 보존 | INTEGRATION_PASS |
| 조직 학습 | `learning_proposals`, `v1_submit/evaluate/rollback_learning_proposal` | 기준선·표본·기준·원복 버전 필수, 동결 정책, 위험등급 자동 승격 차단, 회귀 원복·사유 보존 | INTEGRATION_PASS |
| 성과 평가 | `evaluations`, `v1_record_evaluation`, `v1_list_evaluations` | 6항목 고정 배점, 미측정 점수 조작 금지, coverage 표시, 역할별 조회 | INTEGRATION_PASS |
| 앱 등록·생애주기 | `v1_register_app_binding`, `v1_list_agents`, `entities_binding_lifecycle_guard` | app/account/binding 원자 등록, candidate/probation만, 전이 강제, EOS 인증 폐기·이력 보존 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| `/memory`·`/learning` UI | `src/features/memory/MemoryPage.tsx`, `src/features/learning/LearningPage.tsx`, `memoryLabels.ts` | MOCK 13건(검색·충돌·제안·이력·평가·원복·권한) | UNIT_PASS (MOCK) |
| `/apps` 등록 폼 | `src/features/apps/AppsPage.tsx` | MOCK 1건 추가(등록 인자·후보 상태·비관리자 숨김) | UNIT_PASS (MOCK) |
| P6 마이그레이션 | `supabase/migrations/20261211230000_p6_admin_ops_notifications.sql` (계층·목표 컬럼, 알림·설정·측정 테이블, 관제·브리핑·보고서·업무·스레드·인력·감사·설정·워크스페이스·목표 RPC 17개) | 같은 파일 INTEGRATION 21건(총 147건) | INTEGRATION_PASS · **호스팅 프로젝트 미적용** |
| 통합 관제 지표 | `v1_get_ops_summary`, `app_private.db_size_bytes`·`db_usage_band` | §10.3 지표·분모 없으면 null·providerQuota unconfirmed·unobservable 목록 | INTEGRATION_PASS |
| 알림 센터·중복 억제 | `notifications`·`notification_settings`·`notification_candidates`·`sync_notifications`, `v1_list_notifications`·`v1_ack_notification` | fingerprint 묶음·쿨다운·확인/닫기/미루기·감사 이벤트·기본 22–07·채널 미연결 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| SQL 사실 브리핑 | `v1_briefing` | KST 전일 집계·`aiGenerated=false`·관측 지연·무료 자원 | INTEGRATION_PASS |
| 워크스페이스·목표·측정 | `entities.parent_id`, `goal_measurements`, `v1_create_workspace`·`v1_create_project`·`v1_create_goal`·`v1_record_goal_measurement`·`v1_list_workspaces_goals` | admin 전용·기준선/목표 필수·미측정 표시·증가/감소 진행률 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| 관리자 목록(보고서·업무·스레드·인력·감사·설정) | `v1_list_reports`·`v1_get_report`·`v1_list_tasks`·`v1_list_threads`·`v1_get_agent_detail`·`v1_list_events`·`v1_get_settings` | 기간·상태·검색·페이지네이션·선행 작업·payload 해시·정책 버전 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| P6 15개 화면·셸 | `src/app/App.tsx`·`AppShell.tsx`·`navigation.ts`, `src/features/{home,chat,workspaces,agents,tasks,goals,collaboration,reports,approvals,notifications,ops,development,settings}`, `src/lib/preferences.ts` | UNIT 19건(15개 메뉴·즐겨찾기·테마·검색·드로어·미동작 버튼 0·브리핑·미측정·승인 해시·알림 확인) | UNIT_PASS (MOCK) |
| P7 마이그레이션 | `supabase/migrations/20261211235000_p7_quota_retention_backup.sql` (자원 단계·보호 모드·게이트, 백업·배포 게이트·자원 제어 테이블, 백업·보존·배포 RPC 8개, P6 답 래퍼, 생성 게이트) | 같은 파일 INTEGRATION 18건(총 165건) | INTEGRATION_PASS · **호스팅 프로젝트 미적용** |
| 자원 예산·보호 모드 | `v1_get_resource_budget`, `v1_set_protect_mode`, `app_private.protect_mode_state`·`write_gate`·`db_usage_stage` | 25%·200% 비율 단계, 자동/수동 보호 모드, `PROTECT_MODE` 거절·감사, 검수·백업은 계속 허용, P6 답 호환 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| 암호화 백업·복원 | `scripts/lib/backup-bundle.mjs`, `scripts/backup-export.mjs`, `scripts/backup-restore-verify.mjs`, `npm run backup:export`·`backup:verify` | AES-256-GCM·scrypt·manifest SHA-256·자격증명 컬럼 제거·claimed 해제·스케줄 비활성·Auth 연결 해제·FK 순환 처리·격리 PGlite 복원 | UNIT 7건 + INTEGRATION 3건 · CLI 수동 export→verify 성공, 잘못된 암호/변조 exit 1 |
| 백업 기록·보존 게이트 | `backup_manifests`, `v1_record_backup_manifest`·`v1_verify_backup_manifest`·`v1_list_backup_manifests`·`v1_apply_retention_policy` | 체크섬·키 라벨 검증, 미검증/미복원/오래된 백업에서 정리 차단, 안전한 보고서만 삭제, 감사·검증·기억·활성 업무 보존 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| 배포·원복 게이트 | `release_gates`, `v1_record_release_gate`·`v1_list_release_gates`, `/development` 카드 | PR/CI/검수 PR 번호 필수, 배포/원복 커밋·환경 필수, 비밀 모양 거절, 원복 여부 계산 | INTEGRATION_PASS · UNIT_PASS(MOCK) |
| 번들 청크 분할 | `vite.config.ts` (`manualChunks`) | 500kB 초과 경고 0 (`index` 274kB·`vendor-supabase` 208kB·`vendor-react` 157kB) | `npm run build`·`scan:dist` 통과 |
| 바인딩 등록 시드 | `supabase/seed/0002_app_bindings.sql.example` | 템플릿(수동 1회). P5부터 화면 등록 가능 | IMPLEMENTED_UNTESTED |
| 관리자 부트스트랩 | `supabase/seed/0001_admin_entity.sql.example` | 수동 1회 SQL(템플릿) | IMPLEMENTED_UNTESTED |
| CI | `.github/workflows/ci.yml` (사용자 추가, `main`) | 실행 `48747884471` 성공 (2026-12-11 08:46Z) | 검증됨 |
| P0 smoke (생성→claim→submit) | `/agent` + `v1_create_smoke_task`/`v1_claim_task`/`v1_submit_task_result` | 모의 7건 + INTEGRATION 19건 | IMPLEMENTED_UNTESTED (실제 DB 적용 전) |
| 실제 앱 왕복 | — | `docs/APP_CAPABILITY_MATRIX.md` | **BLOCKED(미실측)** |

## 요구사항 매핑

| ID | 요구사항(요약) | 단계 | 구현 위치(예정) | 검증 | 상태 |
|---|---|---|---|---|---|
| D01 | 완전 자동 운영형(기획→배정→수행→검증→보고→후속) | P2·P4 | 상태 전이·검수·취소 RPC, `/agent` | T01·T09 | PARTIAL (P2 라이프사이클 폐쇄, 기획·하위 업무는 P4) |
| D02 | 인격 ID와 앱/계정/실행 바인딩 분리 | P1·P3 | `entities`(kind=app/app_account/binding, lifecycle·availability), `v1_list_*_bindings` | T02·T16 | PARTIAL (구조·조회·상태 변경 완료, 실제 앱 등록·실측은 미착수) |
| D03 | 규칙 엔진 + AI 의미 판단 혼합 지휘 | P2·P4 | 전이 트리거·한도·검수 RPC | T09·T11 | PARTIAL (규칙 강제만, PLAN은 P4) |
| D04 | 능력 기반 동적 조직·주업무 보호 | P2 | 동시 실행·quota 한도 | T01·T02 | PARTIAL (한도만, 능력 점수·주업무 보호 없음) |
| D05 | 다중 연결 + 대체 경로 | P3 | `entities.meta.mode`, 가용성 게이트 | T21·T22 | PARTIAL (mode·lifecycle·availability, 대체 경로 실측 없음) |
| D06 | 계층형 기억(user/global/workspace/project/agent/task) | P1·P5 | `knowledge` 확장, `v1_search_knowledge`·`v1_propose_knowledge`·`v1_resolve_knowledge`, `/memory` | T13 | INTEGRATION_PASS · UNIT_PASS(MOCK) (검색·충돌·버전·원복, 운영 DB 미적용) |
| D07 | 무료 최대 활용 + 지능형 대기열 | P2·P3 | `v1_claim_task`, quota 한도, `availability=quota_exhausted_confirmed` | T07 | PARTIAL (확인된 소진은 배정 차단·관측 기록, 리셋 시각은 미확인 유지) |
| D08 | 계층형 자율 기획(목표→계획→하위) | P4 | `v1_submit_user_input`·`v1_submit_plan`·DAG 트리거 | T09·T10 | PARTIAL (자유 텍스트→PLAN→DAG·예산·자동 개방 INTEGRATION_PASS, 실제 기획 AI 왕복·운영 DB 미적용) |
| D09 | 위험도 기반 승인·외부 행동 통제 | P2·P4 | `v1_decide_approval`·`waiting_approval`·payload 해시/만료, `v1_prepare_effect`·`effect_keys`, `v1_emergency_stop` | T06·T24 | PARTIAL (승인 결속·정지·effect 키 INTEGRATION_PASS, 실제 외부 실행 연결·운영 DB 미적용) |
| D10 | 적응형 교차검증(규칙/자체/독립/반론/승인) | P4 | `v1_submit_verification`, `reports(kind=verification/rebuttal/correction)` | T12 | PARTIAL (레벨·독립성·라운드·승인 INTEGRATION_PASS, 다른 모델/제공사 강제는 미구현) |
| D11 | 비동기 병렬 실행(의존성만 대기) | P2·P4 | `tasks.depends_on` + `tasks_release_dependents` | T01·T18 | PARTIAL (선행 충족 시 자동 open·실패 시 blocked INTEGRATION_PASS, 실제 병렬 실행자 부하 시험 없음) |
| D12 | 분산 실행(앱 자체 + 무료 클라우드) | P3 | `/agent`, 반복 지침, worker 후보 | T21·T22 | PARTIAL (화면·지침·RPC 경로만, 실제 예약 실행 없음) |
| D13 | 조직 집단학습(지침 버전·검증·원복) | P5 | `learning_proposals`, `v1_submit/evaluate/rollback_learning_proposal`, `/learning` | T28 | INTEGRATION_PASS · UNIT_PASS(MOCK) (동결·표본·위험등급·회귀 원복, 운영 DB 미적용) |
| D14 | 핵심 테이블 6개 + JSONB | P1 | `supabase/migrations` | DB 테스트 | INTEGRATION_PASS (PGlite) · 프로젝트 미적용 |
| D15 | 통합 채팅 + 개별 채팅 + 대시보드 | P6 | `src/features/chat`·`collaboration`·`home`, `v1_list_threads` | T23 | PARTIAL (통합 채팅·타임라인·브리핑 INTEGRATION·UNIT_PASS, 개별 ‘인력과의 1:1 채팅 스레드’ 자동 생성은 미구현) |
| D16 | 지능형 보고·알림(중복 억제) | P6 | `notifications`, `notification_candidates`·`v1_list_notifications`·`v1_ack_notification`, `v1_briefing` | T27 | PARTIAL (중복·중요도·확인·방해 금지·SQL 브리핑 INTEGRATION_PASS, 이메일/푸시 실제 전송은 미연결) |
| D17 | 제로트러스트(최소 권한·격리·감사) | P1 | RLS·RPC grant·`events` | T14·T15 | INTEGRATION_PASS (RLS·grant·append-only) · 프로젝트 미적용 |
| D18 | 완전 이식형 백업·복구 | P7 | `scripts/lib/backup-bundle.mjs`·`backup-export`·`backup-restore-verify`, `backup_manifests`·`v1_apply_retention_policy`, `/ops` 백업 카드 | T20 | PARTIAL (암호화 export·manifest·격리 복원·보존 게이트 INTEGRATION/CLI 검증, 운영 DB 백업·실데이터 복원은 미실행) |
| D19 | AI 인력 생애주기 | P3·P5 | `entities.lifecycle` 전이 트리거, `v1_register_app_binding`, EOS 인증 폐기·이력 보존 | T16 | PARTIAL→INTEGRATION_PASS (신규 등록·전이 강제·EOS 폐기, 수습 자동 평가는 미구현) |
| D20 | 기존 자산 보존 + 단계적 재편 | P8 | 이관 스크립트·비교 운전 | T26 | NOT_STARTED |
| D21 | 웹 자율 접속 + 다중 인증(API 없이) | P0·P3 | `/agent`, `/login`, 반복 지침·짧은 지침 | T21·T22 | PARTIAL (실제 호출 코드·모의 테스트, 실제 앱·실제 로그인 미검증) |
| D22 | 관리자 UI + AI UI + 표준 인터페이스 | P6 | `src/app`, `src/features` (15개 관리자 라우트 + `/agent`·`/planning`·`/learning`) | T23 | UNIT_PASS(MOCK)·INTEGRATION_PASS (라우트 15개·셸·테마·모바일, 운영 DB 적용 전) |
| D23 | 적응형 분산 접속·연속 처리 | P2·P3 | 하트비트·최대 임대·회수·다음 업무·임대 자동 복원 | T22 | PARTIAL (임대 수명·재배정·새로고침 복원, 실제 앱 연속 실행 미실측) |
| D24 | 다단계 업무 전달(의존성·인수인계) | P4 | `tasks.parent/root/thread`, `v1_send_message`, 정정·반론 | T09·T10 | PARTIAL (전달·대화·정정 INTEGRATION_PASS, 자동 인수인계 배정 없음) |
| D25 | 원인 기반 자율 복구 | P2·P3 | §10.2 실패 코드 분류·차단/재시도/종료·부분 결과 보존 | T04·T17 | PARTIAL (코드 분류·재시도 예산·체크포인트 보존 완료, 대체 실행자 자동 재배정은 P4) |
| D26 | 적응형 통합 관제 | P2·P3·P6 | `/ops` `v1_get_ops_summary`, `/notifications`, `/agent` 임대·`/apps` 바인딩 | T27 | PARTIAL ( §10.3 지표·장애·알림 INTEGRATION_PASS, 실제 provider 쿼터·AI 앱 내부 행동은 미관측으로 표시) |
| D27 | 다차원 성과 최적화 | P5 | `evaluations`, `v1_record_evaluation`·`v1_list_evaluations`, `/learning` | T28 | PARTIAL (6항목 기록·미측정 표시 INTEGRATION_PASS, 점수 자동 재배정·비교 규칙은 미구현) |
| D28 | 자율 개발 + 검증 + 안전 배포 | P0·P7 | 브랜치·PR·CI, `release_gates`·`v1_record_release_gate` | T25 | PARTIAL (PR·CI 동작·게이트 기록 INTEGRATION_PASS, 실제 배포·원복 실행은 미실시) |
| D29 | 적응형 통합 워크스페이스 UI | P6 | `AppShell`(PC 사이드바·모바일 드로어/하단 내비), 테마·즐겨찾기·위젯 설정 | T23 | UNIT_PASS(MOCK) (반응형 셸·테마·즐겨찾기·위젯 순서/숨김, 실제 기기 확인은 미실시) |
| D30 | 전수+실전+회귀 검증 | P0~P8 | `tests/*`, 실측표 | T01~T30 | PARTIAL (UNIT·MOCK 158 · INTEGRATION 168 · 합계 326 · REAL-APP 0) |

## 갱신 규칙

- 상태를 올릴 때는 **증거 링크**(CI 실행, 테스트 출력, event ID, 스크린샷 경로, 관측 시각)를 같은 행에 적는다.
- `REAL_APP_VERIFIED`는 실제 앱 실행 기록이 있을 때만. UI 배포만으로는 올리지 않는다.
- INTEGRATION은 실제 PostgreSQL 엔진에 마이그레이션을 적용한 경우만. Supabase 호스팅 프로젝트에
  적용한 뒤의 확인은 별도 증거(적용 시각·`select` 결과)로 남긴다. P1의 적용·라이브 왕복은 사용자
  확인이며, 이 저장소에는 실행 ID·행 캡처가 없다(P2 적용 시 함께 남긴다).
- 요구사항 해석이 바뀌면 `DECISIONS.md`에 새 항목을 추가하고 이 표의 “구현 위치”를 고친다.
- P5는 T13(상충·만료 기억, 버전 원복), T16(EOS·신규 앱 등록), T28(미측정 표시·동결 보호·회귀 원복)을
  INTEGRATION으로 덮습니다. 운영 DB 적용·실데이터 확인은 별도 증거가 생길 때 올립니다.
- P6는 T23(15개 메뉴·모바일·빈/오류·미동작 버튼), T27(알림 중복·중요도·브리핑·관측 지연 placeholder)과
  §10.3 관제 지표를 INTEGRATION·UNIT으로 덮습니다. 실제 외부 앱 행동·provider 쿼터·기기 반응형 확인은
  REAL-APP/PRODUCTION 증거가 생길 때만 올립니다.
- P7은 T19(자원 단계·보호 모드·게이트·유료 전환 0), T20(암호화 export→manifest→격리 복원→보존 차단)과
  T25(배포·원복 게이트 기록)를 INTEGRATION·UNIT·로컬 CLI로 덮습니다. **운영 프로젝트 백업 실행·복원·
  정리 적용은 하지 않았고**, 실데이터 복원·실제 배포 원복은 운영 절차(RUNBOOK 8)에서 증거를 남길 때만
  상태를 올립니다.
