# 운영 Supabase A44·A45 적용 기록 (2026-12-23)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 작업 체크아웃: `work/aurora-repo-deploy` (기준 `main` `3a720e1`, PR #82 머지 커밋)
- PR: A44 https://github.com/bredcode/aurora/pull/79 (squash `13f00728`) · A45 https://github.com/bredcode/aurora/pull/80 (squash `3a720e1`) · A45 후속 https://github.com/bredcode/aurora/pull/82
- 적용 방식: Management API `POST /v1/projects/qhfkxytjtckkhchelwjl/database/query`, 자격 `SUPABASE_ACCESS_TOKEN`(vault)
- 이 프로젝트에는 `supabase_migrations.schema_migrations` 스키마가 없다 — A43처럼 파일·증거 보관 방식.

## 0. 현재 상태 확인 (적용 전)

| 번호 | 상태 |
|---|---|
| A43 | 적용됨 |
| A44 | **적용됨** (같은 날 10:03 KST PR #79 후속 작업에서 이미 적용. 이번 요청의 1번 단계는 건너뜀) |
| A45 | 아직 |

원문: `evidence/q0_before.json`, 쿼리: `evidence/q0_state_check.sql`.

## 1. A44 — 건너뜀 (이미 적용됨)

- 파일: `supabase/migrations/20261222140000_a44_external_auth_binding_fix.sql` (439줄, sha256 `6ef63c95ea84d442bf19b12ed0a211d634fa6e8602dfbea675c5153c4f7ecb08` — 내려받아 재확인 일치)
- 0번 확인에서 `app_private.recover_connection_error_bindings(app_private.entities,text)` 존재(적용됨)로 확인되어 1번(원래 함수 백업·재적용)은 실행하지 않았다.
- 같은 날 10:03 KST 적용 기록은 로컬 `work/a44/DEPLOY.md`(비공개 워크스페이스)에 있다.

## 2. A45 적용

- 파일: `supabase/migrations/20261223100000_a45_flow_fixes_and_home_overview.sql` (3,360줄, 138,481B, sha256 `46af28c26bdb1dc04b0ff27ce119c3d43d9808516df2d8be4c0535b4a00abc3f` — 내려받아 일치 확인)
- `begin;`(19행) … `commit;`(3360행) 한 묶음. 파일을 나누거나 고치지 않고 **전체를 한 번에** 전송 → 성공(`[]`). 이어서 `notify pgrst, 'reload schema';` 성공(`[]`). 적용 시각 2026-12-23 13:44 KST.

### 2-가. 적용 전 정의 백업

- 변경 대상 원래 함수 16개를 `pg_get_functiondef` 로 뽑아 로컬 `work/aurora-ops-2026-12-23/before_a45.sql`(87,622B, `CREATE OR REPLACE FUNCTION` 16개)에 보관했다. **함수 본문에 운영 데이터·식별자가 들어가 공개 저장소에는 올리지 않는다.**
- 대상 16개: `app_private.cancel_task_impl` · `notification_candidates` · `reclaim_expired_leases_impl` · `review_coding_authors` · `review_task_impl` · `submit_verification_impl` · `sync_notifications` · `task_context_for` · `tasks_lease_bookkeeping` · `v1_get_ops_summary` · `public.v1_briefing` · `v1_decide_approval` · `v1_list_notifications` · `v1_list_tasks` · `v1_list_thread_messages` · `v1_reclaim_expired_leases_scheduler`.

### 2-나. 데이터 보정 사전 조회

- A45 21절이 한 번 맞추는 기존 어긋난 업무(검증 대상이 이미 끝난 `submitted` VERIFY, 취소된 PLAN 아래 남은 `waiting_dependency`/`open`/`blocked`)를 미리 조회 → **0건**. 진행을 막을 조건(20건 초과·진행 중 업무) 없음.

### 2-다. A45가 바꾸는 객체

- 새로 추가: `public.v1_home_overview(integer)` · `public.v1_request_verification` · `public.v1_list_agent_requests` · `public.v1_resolve_agent_request` · `app_private.safe_uuid(text)` · `app_private.tasks_sync_verification()` · `app_private.reports_supersede_previous()` · `app_private.tasks_close_notifications()` · `app_private.bindings_close_notifications()`.
- 바꿈(함수): `app_private.review_coding_authors` · `tasks_lease_bookkeeping` · `submit_verification_impl` · `cancel_task_impl` · `review_task_impl` · `reclaim_expired_leases_impl` · `task_context_for` · `v1_get_ops_summary` · `sync_notifications` · `notification_candidates` · `public.v1_decide_approval` · `v1_list_tasks` · `v1_list_thread_messages` · `v1_list_notifications` · `v1_briefing` · `v1_reclaim_expired_leases_scheduler`.
- 스키마: `app_private.notifications` 에 `resolved_at timestamptz` 컬럼 추가 · 인덱스 `app_private.notifications_open_idx`, `app_private.reports_verification_target_idx`, `app_private.tasks_verification_target_idx` 추가.
- 트리거 4개 재생성: `tasks_sync_verification`(tasks) · `reports_supersede_previous`(reports) · `tasks_close_notifications`(tasks) · `bindings_close_notifications`(entities).
- `v1_agent_api`·`failure_*`·`claim_task_eligible`·`agent_feed_for`(A25·A26·A43·A44)는 다시 정의하지 않았다.
- 기존 데이터 보정 대상: 2-나 조회 결과 0건(변경 없음).

## 3. 적용 뒤 확인

### 3번 확인 쿼리 (`evidence/q3_result.txt`)

| 항목 | 값 | 기대 |
|---|---|---|
| `functions_4` | 4 | 4 |
| `triggers_4` | 4 | 4 |
| `column_1` | 1 | 1 |
| `anon_must_be_false` | false | false |

### 0번 재실행 (`evidence/q0_after.txt`)

| 번호 | 상태 |
|---|---|
| A43 | 적용됨 |
| A44 | 적용됨 |
| A45 | **적용됨** |

### 추가 확인 (`evidence/extended_checks.txt`)

- 트리거 4개 모두 `tgenabled = O`(enabled).
- 새 인덱스 3개 존재. `app_private.safe_uuid` 1개.
- 새 `public` 함수 4개의 anon execute 전부 `false` · authenticated execute 전부 `true`.
- `app_private`/`public` SECURITY DEFINER 함수 중 빈 `search_path` 설정이 없는 것 0개.
  - 정정(2026-12-23, D-108): 이 확인은 `search_path` 설정이 **아예 없는** 함수가 0개라는 뜻이다. 값이 `public` 인 함수는 저장소 기준 94개 있었고 A47 에서 비운다.

### 에이전트 폴링

- 적용 직후 `app_private.agent_api_keys` 활성 키 17개 중 최근 5분 내 사용 4~6개, `last_used_at` 최신 2026-12-23 04:45:05Z(13:45:05 KST)로 적용(13:44 KST) 뒤에도 갱신됨. 04:44Z 이후 `app_private.events` 신규 이벤트 0건(오류 없음).

### Cron 조회 (등록·변경 없음)

`select jobname, schedule, active from cron.job order by 1;` → **오류** `42P01: relation "cron.job" does not exist` (`evidence/cron_job_check.txt`). 이 프로젝트에는 `cron` 스키마가 없다. 예약 작업은 새로 등록하지 않았다.

### 화면 확인 (`https://aurora-2mc.pages.dev`)

- 홈: 정상 로드(로그인 상태). 「할 일 12건」·「내가 할 일」·「새 결과」·「지금 하는 일(진행 중 0·대기 130·오늘 결과 90)」 표시, 오류 없음.
- `/approvals`: 정상 로드. 「기다리는 것 11건」 목록 표시, 오류 없음.

## 4. 남은 일 / 원복

- 원복이 필요하면 먼저 사용자에게 확인한다. A45 원복 순서는 `docs/RUNBOOK.md` 2-9의 5번.
- `before_a45.sql` 은 로컬 `work/aurora-ops-2026-12-23/before_a45.sql`(공개 저장소 미포함).
- Cron 은 사용자가 결과를 보고 정한다.
