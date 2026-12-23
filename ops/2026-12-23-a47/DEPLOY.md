# 운영 Supabase A47 적용 기록 (2026-12-23)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 작업 체크아웃: `work/a47-deploy` (기준 `main` `9930a52`, PR #86 머지 커밋)
- PR: https://github.com/bredcode/aurora/pull/87 (브랜치 `ops/2026-12-23-a47-deploy`)
- 적용 방식: Management API `POST /v1/projects/qhfkxytjtckkhchelwjl/database/query`, 자격 `SUPABASE_ACCESS_TOKEN`
- 적용 시각: 2026-12-23 15:44 KST (06:44 UTC)
- 이 프로젝트에는 `supabase_migrations.schema_migrations` 스키마가 없다 — 파일·증거 보관 방식.

## 1. 사전 파일 해시 검증

기준 커밋 `9930a52d722459c2f6560fdc10d713cde1a3a006` 에서 내려받아 SHA-256 을 대조했다.

| 파일 | 줄 | sha256 | 대조 |
|---|---|---|---|
| `ops/2026-12-23-a47/precheck.sql` | 168 | `ae4daa7bd0a714bf33e997df60ece44097924abb8b3de2d8367c8fde2c0beb75` | 일치 |
| `supabase/migrations/20261223150000_a47_empty_search_path.sql` | 171 | `d7d4299286c1a499630db8c9e1cdace11ff2e35b28d37bc388deaabd60a6f3eb` | 일치 |
| `ops/2026-12-23-a47/rollback.sql` | 148 | `b7e1d04ffde8162fed16143afc338a7d254ee35c21e6ac7be09f7535ca990509` | 일치 |

## 2. 적용 전 상태 (1번 쿼리)

`evidence/status_before.json`

| 설정 | 함수 수 |
|---|---|
| `search_path=""` | 133 |
| `search_path=public` | 145 |

기대한 두 줄(`search_path=""` 133 · `search_path=public` 145)과 일치해 진행했다.

## 3. 적용 전 확인 (`precheck.sql`)

전체 실행 결과 **0행** (`[]`) — `evidence/precheck_result.json`.

## 4. 적용

- `20261223150000_a47_empty_search_path.sql` 전체를 나누거나 고치지 않고 한 번에 실행(`begin … commit`) → 성공 (`[]`) — `evidence/apply_result.json`.
- 이어서 `notify pgrst, 'reload schema';` → 성공 (`[]`) — `evidence/notify_result.json`.
- 바꾼 것: 145개 함수의 `search_path` 설정을 `''` 로 (정의자 권한 RPC 54 · 내부 40 · 보조 51). 본문·권한·소유자·인자는 그대로.
- `rollback.sql` 은 실행하지 않았다.

## 5. 적용 뒤 확인

### 1번 쿼리 재실행

`evidence/status_after.json` — `search_path=""` **278개** 한 줄만 나옴.

RUNBOOK 2-10 확인 SQL: `still_public` **0** · `empty_search_path` 278 (`evidence/final_check.json`).

### 5분 넘게 대기 후 `aurora-reclaim-expired-leases` 확인

5분 간격(active). 적용(06:44 UTC) 뒤 실행:

| 시작(UTC) | 상태 | return_message |
|---|---|---|
| 2026-12-23 06:45:00 | succeeded | `1 row` |
| 2026-12-23 06:50:00 | succeeded | `1 row` |

원문: `evidence/cron_recent_after.json` (06:40:00 UTC 실행도 succeeded).

### 에이전트 폴링

- 적용(06:44 UTC) 뒤 `app_private.agent_api_keys.last_used_at` 이 갱신된 에이전트 키 **7개** — 06:45:52–06:50:23 UTC (`evidence/polling_summary.txt`).
- `app_private.events` 신규 이벤트 2건: `task.claimed`(06:50:10 UTC) · `task.submitted`(06:50:41 UTC) (`evidence/events_after.json`).

### 화면 확인 (`https://aurora-2mc.pages.dev`)

- 홈(`운영센터 · AURORA`): 정상 로드 — 「할 일 12건」·「내가 할 일」·「새 결과」·「지금 하는 일」 표시, 오류 없음.
- `/approvals`(`승인 · AURORA`): 정상 로드 — 「기다리는 것 11건」 표시, 오류 없음.
- `/tasks`(`업무 · AURORA`): 정상 로드 — 「업무 2084건」 표시, 오류 없음.
- 확인 뒤 `browser_close`.

### 원복 판단

`relation … does not exist` · `function … does not exist` 오류가 새로 나타나지 않아 `rollback.sql` 은 실행하지 않았다.
