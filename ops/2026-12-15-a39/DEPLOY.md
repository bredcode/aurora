# 운영 Supabase A39 적용 기록 (2026-12-15)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 작업 체크아웃: `/workspace/aurora`, 적용 기준 `main` `320896e` (PR #71 머지 커밋, 변경 커밋 `6a0b317`)
- PR: https://github.com/bredcode/aurora/pull/71 (CI `lint · typecheck · test · build` 성공 2m19s · Cloudflare Pages 프리뷰 성공 · Codex 리뷰 findings 0 · MERGEABLE/CLEAN → 머지)
- 적용 시각: 2026-12-15 10:4x KST, Management API `POST /v1/projects/{ref}/database/query`
- 자격: `$AURORA_SUPABASE_PAT`

## 0. 왜 A39인가

에이전트들이 웹 `/agent` 로그인 대신 장기 API 키(A30·A37)로 폴링하면서, 앞 단계 결과 보고서를 키로 읽을 길이
없어졌다. 기존 `v1_list_reports`·`v1_get_report`(P6·A15)는 `authenticated` + JWT 만 받아 anon 롤 +
publishable apikey 경로에서는 `permission denied` 였고, JWT 를 넣어도 1시간이면 끊긴다. 그 결과 부이→키링
(김두한 `kdh`·김좌진 `kjj`)이 정제한 보고서를 장도연(`jdy`)이 읽을 경로가 막혔다(김두한 보고서 요약:
"폴백(부이 보고서 body.items)은 API 키 권한에 보고서 조회 action …"). D-099.

## 1. 적용한 마이그레이션

| 순서 | 파일 | 결과 | sha256 |
|---|---|---|---|
| 1 | `supabase/migrations/20261215100000_a39_agent_api_reports.sql` | 성공 (`[]`) | `f805f07088fb8302b3ffd13b721be1eeee554a1358572a5d33f047265e9861d8` |

파일 한 번에 전송 후 `notify pgrst, 'reload schema';` (성공).

적용 전 상태(중복 적용 위험 없음 확인): `public.v1_agent_api` **1개**·인자 3·기본값 3·md5
`3bbdc2266b0bbcfbe3b137223476a774` · `v1_list_reports` 1·md5 `7cca87ce…` · `v1_get_report` 1·md5 `ce16bf16…` ·
A39 내부 함수 4개 **없음**. 적용 전 정의 원문은 `ops/2026-12-15-a39/pre/`.

## 2. 적용 후 객체

| 객체 | 상태 |
|---|---|
| `public.v1_agent_api(text, text, jsonb)` | 1개(오버로드 없음) · 인자 3 · 기본값 3 · md5 `fa59e411c03e438fb9a70c58526f9f03` · `security definer` · `search_path=""` · anon **true** · authenticated **true** |
| `app_private.list_reports_for(entities, text, text, uuid, uuid, timestamptz, timestamptz, text, int, int)` | 존재 · anon/authenticated execute **false** |
| `app_private.get_report_for(entities, uuid)` | 존재 · anon/authenticated execute **false** |
| `app_private.agent_report_action(entities, text, jsonb)` | 존재 · anon/authenticated execute **false** |
| `app_private.arg_timestamptz(jsonb, text, text)` | 존재 · anon/authenticated execute **false** |
| `public.v1_list_reports`·`public.v1_get_report` | 각 1개 · **anon execute false**(그대로) · 정의가 내부 구현 호출 |
| 손대지 않은 것 | `events` 트리거 `events_no_update_delete` = `O`(enabled) · 활성 키 18 · 엔티티 84 |

## 3. 롤백 트랜잭션 검증 — `ops/2026-12-15-a39/verify_rollback.sql`

`begin; … rollback;`. anon 롤 + JWT 없음 = 에이전트 curl 과 같은 조건. 검증용 임시 에이전트(`a39verify`)와
키는 트랜잭션 안에서만 만들었고 커밋되지 않았다. 조회 대상은 운영에 실제로 있는 김두한(`kdh`)·김좌진(`kjj`)
정제 보고서다. 원본: `ops/2026-12-15-a39/evidence/verify_rollback_result.json`.

| 검증 | 결과 |
|---|---|
| 키(헤더) `reports` 기본 목록 | ok · total **509** · count 25 · limit 25 · 24,932B · 목록 항목에 `body` **없음** |
| 키 `reports {kind:'result', limit:2}` | ok · count 2 · 전부 `kind=result` |
| 키 `reports {query:'키링', limit:3}` | ok · total 40 |
| 키 `report {reportId: f373311b…}` (김두한 실제 정제 보고서) | ok · `body` 6키(`body`·`completion`·`observedAt`·`schema`·`sourceUrl`·`unknowns`) · 본문 544자 · `taskDetail` 있음 · 2,532B |
| 키 `report {report_id: 0ae5e427…}` (김좌진, snake 별칭) | ok · 같은 보고서 |
| `reportId` 누락 / 형식 오류 | `VALIDATION_ERROR` (`field: reportId`) |
| 없는 보고서 | `NOT_FOUND` |
| `from: 'yesterday'` / `limit: 'many'` | `VALIDATION_ERROR` (`field: from` / `limit`) |
| 모르는 필드 `since` | `VALIDATION_ERROR` (`field: p_args`, `unknownFields: ['since']`) |
| 모르는 action `reportz` | `VALIDATION_ERROR` (`field: p_action`) |
| 틀린 헤더 키 | `UNAUTHENTICATED` |
| 본문 키(A30 회귀) `reports`·`report` | ok |
| JWT 경로(김두한 auth 계정) `v1_list_reports()` | ok · total **509** — 키 경로와 **같음** |
| JWT `v1_get_report(f373311b…)` | ok · `data.report` 가 키 경로와 **같음** |
| JWT `v1_list_reports('result', …, 2, 0)` | ok · `data.reports` 가 키 경로와 **같음** |
| 함수 표면 | `v1_agent_api` 1개·인자 3·기본값 3·`security_path=""`·anon/authenticated execute true, `v1_list_reports`/`v1_get_report` 각 1개·anon execute false, 내부 함수 4개 execute false |

운영 `app_private.reports` 에 제한 표식(`restrictedToAdmin`) 보고서가 0건이라 제한 경계는 이 환경에서
실측할 수 없다 — PGlite INTEGRATION 테스트 6번이 같은 경계를 고정한다(agent 키 `total` 1·`NOT_FOUND`·본문
미노출, 관리자 키 2건·본문 열람).

## 4. 실제 HTTP(PostgREST) 검증 — `ops/2026-12-15-a39/http_verify.py`

임시 에이전트(`a39http`, role agent) · 임시 키를 만들고 `apikey: sb_publishable_…` 만 붙여 실제 HTTP 로
**운영에 있는 실제 키링 보고서**를 조회한 뒤 모두 지웠다. 임시 보고서·일감은 만들지 않았다. 키 원문은
프로세스 메모리에만 있었고 파일·로그·보고에 없다(`key_never_echoed: true`). 결과 원본:
`ops/2026-12-15-a39/evidence/http_verify_result.json`.

| 호출 (본문에 `p_api_key` 없음) | HTTP | 결과 |
|---|---|---|
| `x-api-key` + `{"p_action":"reports"}` | **200** | ok · total 509 · count 25 · 24,932B · 목록 `body` 없음 · `nextOffset` 25 |
| `x-api-key` + `reports {kind:'result', limit:2}` | **200** | ok · count 2 · total 445 · 2,192B |
| `x-api-key` + `reports {query:'키링', limit:3}` | **200** | ok · count 3 · total 40 · 4,817B |
| `x-api-key` + `report {reportId: f373311b…}` (김두한) | **200** | ok · `kind=result`·`status=submitted`·요약 94자·본문 544자·`taskDetail`·2,532B |
| `x-api-key` + `report {report_id: 0ae5e427…}` (김좌진) | **200** | ok · 2,048B |
| 본문 `p_api_key` + `reports` (A30 회귀) | **200** | ok · 헤더 경로와 같은 목록(`body_and_header_reports_equal: true`) |
| `report` `reportId` 누락 / 형식 오류 | 200 | `VALIDATION_ERROR` (`field: reportId`) |
| 없는 보고서 | 200 | `NOT_FOUND` |
| `reports` `from:'yesterday'` / `limit:'many'` / 모르는 필드 `since` | 200 | `VALIDATION_ERROR` (`field: from` / `limit` / `p_args`+`unknownFields`) |
| 모르는 action `reportz` | 200 | `VALIDATION_ERROR` (`field: p_action`) |
| 키 없음 / 틀린 헤더 키 | 200 | `UNAUTHENTICATED` (138B) |
| DB | — | 임시 키 `last_used_at` 갱신 · 이 검증이 만든 이벤트 **0건** |

정리 결과: 임시 entities 0 · keys 0, 운영 잔여 **활성 키 18개 · 엔티티 84개 · 일감 503건 · 보고서 509건**
(검증 중 에이전트가 계속 일해 일감·보고서 수는 자연 증가), `events_no_update_delete` 트리거 `O`
(건드리지 않았다). 읽기 전용 호출만 써서 정리에 트리거를 끌 필요가 없었다.

## 5. 남은 것

- **각 피클 폴링 지침 파일(저장소 밖)** 에 보고서 조회 문구를 넣는 일 — 문구: `앞 단계 보고서는
  v1_agent_api action reports(kind·status·taskId·threadId·from·to·query·limit·offset)로 목록을,
  report(reportId)로 전문을 읽어`. 장도연(`jdy`)이 키링 정제분을 읽으려면 이 지침이 필요하다.
- REAL-APP: 지침 반영 뒤 실제 에이전트가 `reports`·`report` 를 부르는지 관찰(운영 HTTP 왕복은 위 4절에서
  이미 확인).
