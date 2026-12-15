단계 / 요구사항 ID: A39 — v1_agent_api 보고서 조회(`reports`·`report`) 추가 (D-099)

작업 범위 및 변경 파일:

- `supabase/migrations/20261215100000_a39_agent_api_reports.sql` (신규)
  - `app_private.list_reports_for(p_entity, …)` — A15 `public.v1_list_reports` 본문을 엔티티 인자 구현으로 그대로 이동(필터·정렬·페이지·`restrictedToAdmin` 경계 불변)
  - `app_private.get_report_for(p_entity, p_report_id)` — A15 `public.v1_get_report` 본문 그대로 이동(`body`·`evidence`·`metadata`·`taskDetail`·`revisions`·`answers`)
  - `public.v1_list_reports`·`public.v1_get_report` — 시그니처·기본값·응답·execute 권한(authenticated) 그대로 `app_private.current_entity()` 껍데기로 재정의(A30 방식)
  - `app_private.agent_report_action(p_entity, p_action, p_args)` — `reports`·`report` 인자 검증·위임. 값이 있는데 해석되지 않는 `taskId`·`threadId`·`from`·`to`·`limit`·`offset` 과 모르는 필드(`unknownFields`)는 `VALIDATION_ERROR`, `reportId` 누락/형식 오류 `VALIDATION_ERROR`(`field: reportId`), 없는 보고서 `NOT_FOUND`
  - `app_private.arg_timestamptz(jsonb, text, text)` — ISO 8601 시각 인자(형식 오류·캐스트 실패 시 예외 없이 null)
  - `public.v1_agent_api` — A37 본문에 `reports`·`report` 분기만 추가. 기존 whoami·feed·claim·context·submit·fail·heartbeat·notices·ack·notice_* 분기·A19/A22 마스킹 불변, 오버로드 없음
- `tests/integration/migrations.test.ts` — `A39 agent API reports` INTEGRATION 9건 신규
- `docs/DECISIONS.md` — D-099, `docs/TRACEABILITY.md` — A39 행·합계, `docs/RUNBOOK.md` 6-5(사용법), `README.md` 한 줄

실행 환경 및 테스트 명령:

- Node v20.18.1(`/workspace/.node/bin`), `npm ci` 후, 작업 체크아웃 `/workspace/aurora` (base `origin/main` `d372f52`)
- `npm run test -- --no-file-parallelism`
- `npx vitest run tests/integration/migrations.test.ts -t "A39" --no-file-parallelism`
- 뮤테이션: A39 마이그레이션을 뺀 상태로 같은 A39 테스트 실행
- `npm run lint` · `npm run typecheck` · `npm run build` · `npm run scan:dist`

테스트 결과 (실제 로그):

- `npx vitest run ... -t "A39"` → `tests/integration/migrations.test.ts (342 tests | 333 skipped)`, **9 passed**
- A39 마이그레이션 제거 후 같은 명령 → **9 failed** (뮤테이션 확인)
- 전체 `npm run test -- --no-file-parallelism` → **Test Files 42 passed (42) / Tests 662 passed (662)** (A38 기준 653 + 9)
- `npm run lint` → 0 errors (기존 경고 2: `PlanSubmitCard.tsx` react-refresh)
- `npm run typecheck` → 오류 없음
- `npm run build` → `✓ built in 1.60s`
- `npm run scan:dist` → `scan-dist-secrets: 7 files checked, no secret-shaped strings.`

새 테스트가 고정하는 것 (INTEGRATION, PGlite + 실제 마이그레이션 적용):

1. 키 `reports` 응답이 JWT `v1_list_reports` 와 `data` 까지 동일, 목록 항목에 `body` 없음
2. `kind`·`status`·`taskId`·`threadId`·`from`/`to`·`query`(요약·본문) 필터, 페이지(`limit`·`offset`·`nextOffset`, JWT 동일), 클램프(500→100·-3→0)
3. `report` 단건이 `body`·`evidence`·`metadata`·`taskDetail`·`revisions`·`answers` 까지 JWT `v1_get_report` 와 동일, `report_id`·`p_report_id` 별칭
4. `reportId` 누락/형식 오류 `VALIDATION_ERROR`(`field: reportId`), 모르는 필드 `unknownFields`, 없는 보고서 `NOT_FOUND`
5. 잘못된 `taskId`·`threadId`·`from`·`to`·`limit`·`offset`·모르는 필드가 전체 목록 대신 `VALIDATION_ERROR`, `kind`·기간 순서는 `v1_list_reports` 본문 판정 그대로
6. agent 키에 `restrictedToAdmin` 보고서 비노출(`total` 1·`NOT_FOUND`·본문 미노출), 관리자 키는 2건·본문 열람
7. A37 `x-api-key` 헤더만으로 `reports`·`report` 성공(본문 키와 같은 결과), 키 없음·틀린 키·취소 키 `UNAUTHENTICATED`, 응답에 키 원문 없음
8. JWT 보고서 RPC 정의가 내부 구현을 호출·`search_path=""`·anon execute 없음·authenticated 있음, anon 직접 호출 42501, 뷰어 `FORBIDDEN`, 내부 함수 4개 execute 없음·직접 호출 42501
9. `v1_agent_api` 함수 1개·인자 3·기본값 3·`security definer`·anon/authenticated execute, 기존 액션 문자열 유지

실제 앱 검증 여부 및 증거: 미실행(REAL-APP 아님) — 이 PR은 호스팅 DB 적용 전이며, 운영 적용 후 실제 PostgREST `reports`/`report` 200 응답은 `ops/2026-12-15-a39/DEPLOY.md` 에 남깁니다.

미구현·차단·가정:

- 각 피클 런타임의 폴링 지침 파일(저장소 밖)에 `reports`·`report` 문구를 넣는 일은 이 PR 밖입니다(장도연이 키링 보고서를 읽으려면 지침 반영 필요).
- `npm run test:e2e` 는 로컬 Chromium 부재로 미실행(CI가 실행).
- `v1_list_threads`·`v1_list_thread_messages` 등 다른 읽기 RPC 는 키 경로에 열지 않았습니다(이번 요구 범위는 보고서).

보안/비용/기존 기능 영향:

- 읽기 전용 액션만 추가. 테이블·컬럼·쓰기 경로·`app_private.events` 트리거 무변경.
- `restrictedToAdmin` 경계(A15 R1)는 `p_entity.role` 로 같은 판정 → 키 경로에서도 agent 에게 관리자 전용 보고서·연결 일감 상세가 새지 않음.
- 키 원문은 응답·예외 문구·comment 어디에도 싣지 않음. 새 내부 함수 4개는 execute 를 public/anon/authenticated 에서 회수.
- 비용: 새 호출은 기존 `v1_list_reports`와 같은 크기(목록은 본문 없음). 폴링 주기는 에이전트 지침에 따릅니다.

배포 여부 및 승인 필요 항목: 머지 후 운영 DB(`qhfkxytjtckkhchelwjl`)에 마이그레이션 적용 예정(승인된 A39 절차 — 읽기 전용 검증만, `app_private.events` append-only 장치 훼손 없음).

다음 작업 및 선행 조건: 머지 → 운영 DB 적용 + `notify pgrst, 'reload schema'` → 실제 키로 `reports`/`report` HTTP 200 확인(임시 키/보고서는 검증 후 삭제) → 각 피클 폴링 지침에 `reports`·`report` 추가 안내.
