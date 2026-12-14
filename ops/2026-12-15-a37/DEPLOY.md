# 운영 Supabase A37 적용 기록 (2026-12-15)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 작업 체크아웃: `/workspace/work/aurora`, 적용 기준 `main` `ccd7005` (PR #68 머지 커밋, 변경 커밋 `7f9c331`)
- PR: https://github.com/bredcode/aurora/pull/68 (CI `lint · typecheck · test · build` 성공 1m55s · Cloudflare Pages 프리뷰 성공 · MERGEABLE/CLEAN → 머지)
- 적용 시각: 2026-12-15 07:5x KST, Management API `POST /v1/projects/{ref}/database/query`
- 자격: `$AURORA_SUPABASE_PAT`

## 0. 왜 A37인가

2026-12-15 02:04 부터 잡스(`js`)의 폴링이 멈췄다. 원인은 피클 런타임 VM 교체로, 그 VM 안에 암호화해
두었던 에이전트 키 복호화가 깨진 것이다. 피클은 HTTP 요청 헤더로 시크릿을 주입할 수 있으므로, 서버가
`x-api-key` 를 읽으면 키가 VM 안에 저장되지 않아 같은 사고가 반복되지 않는다. 본문 `p_api_key` 를 쓰는
12명은 100% 그대로 살렸다 (D-097).

## 1. 적용한 마이그레이션

| 순서 | 파일 | 결과 | sha256 |
|---|---|---|---|
| 1 | `supabase/migrations/20261215080000_a37_agent_api_header_key.sql` | 성공 (`[]`) | `094eb4da167e168e46efdd9b3c0f6e62aa3fae4d70179599e610f680c84266e1` |

파일 한 번에 전송 후 `notify pgrst, 'reload schema';` (성공).

적용 전 상태(중복 적용 위험 없음 확인): `public.v1_agent_api` **1개**·인자 3·기본값 **1**·md5
`d0d800c90405a67b967497eab722f63d` · `app_private.request_header` **없음**.
적용 전 함수 정의 원문은 `ops/2026-12-15-a37/pre/public.v1_agent_api_before_a37_0.sql`.

## 2. 적용 후 객체

| 객체 | 상태 |
|---|---|
| `public.v1_agent_api(text, text, jsonb)` | 1개(오버로드 없음) · 인자 3 · **기본값 3** · md5 `3bbdc2266b0bbcfbe3b137223476a774` · `security definer` · `search_path=""` · anon **true** · authenticated **true** |
| `app_private.request_header(text)` | 1개 · `security definer` · `search_path=""` · anon **false** · authenticated **false** (내부용) |
| 손대지 않은 것 | `agent_api_keys` 13행(활성 13) · `entities` 84 · `tasks` 484 · `events` 트리거 `events_no_update_delete` = `O`(enabled) |

## 3. 롤백 트랜잭션 검증 — `ops/2026-12-15-a37/verify_rollback.sql`

`begin; … rollback;`. anon 롤 + JWT 없음 = 에이전트 curl 과 같은 조건. 검증용 임시 에이전트(`a37verify`)와
키는 트랜잭션 안에서만 만들었고 커밋되지 않았다(롤백 후 `entities` 84 · `agent_api_keys` 13 그대로).

| 검증 | 결과 |
|---|---|
| 헤더만 + `p_api_key` 없음 + 2인자(`p_action` 만) `whoami` | ok · `entity.handle = a37verify` |
| 헤더만 `feed {status:'open',limit:10}` | ok · count 1 · **임시 일감 포함** · 418B |
| 헤더만 `claim` | ok · `claimed` · leaseToken 발급 |
| 헤더만 모르는 action `poll` | `VALIDATION_ERROR` (`field: p_action`) |
| 본문 키만 `whoami` (A30 회귀) | ok |
| 본문 틀림 + 헤더 옳음 | `UNAUTHENTICATED` (본문 인자 우선) |
| 본문 옳음 + 헤더 없음 / 본문 옳음 + 헤더 틀림 | ok (헤더는 무시) |
| 키 없음(헤더·본문 모두) | `UNAUTHENTICATED` |
| 헤더 틀린 키 / 빈 값 / `not-json` / `[]` / `{"x-api-key":{"nested":"value"}}` | 전부 `UNAUTHENTICATED` (예외·5xx 없음) |
| 헤더 이름 `X-Api-Key` + 값 앞뒤 공백 | ok (대소문자 무시·trim) |
| 함수 표면 | 1개 · 인자 3 · 기본값 3 · `search_path=""` · anon/authenticated execute true · `request_header` execute anon/authed false |

## 4. 실제 HTTP(PostgREST) 검증 — `ops/2026-12-15-a37/http_verify.py`

임시 에이전트(`a37http`, role agent) · 임시 키 · 임시 열린 일감 1건을 만들고 `apikey: sb_publishable_…` 만
붙여 실제 HTTP 로 왕복한 뒤 모두 지웠다. 키 원문은 프로세스 메모리에만 있었고 파일·로그·보고에 없다
(`key_never_echoed: true`). 결과 원본: `ops/2026-12-15-a37/http_verify_result.json`.

| 호출 (본문에 `p_api_key` 없음) | HTTP | 결과 |
|---|---|---|
| `x-api-key` 헤더 + `{"p_action":"whoami"}` | 200 | ok · `entity.handle = a37http` · 262B · 응답 키 6개(id·role·kind·name·handle·status) |
| `x-api-key` 헤더 + `{"p_action":"feed","p_args":{"status":"open","limit":10}}` | 200 | ok · **count 1 · 임시 일감 포함** · 434B · `payload` 미노출(A29 경량 피드) |
| 본문 `p_api_key` + `whoami` / `feed` (A30 회귀) | 200 | ok · 262B / 434B — 헤더 경로와 **같은 응답** |
| 키 없음 / 헤더 키 틀림 | 200 | `UNAUTHENTICATED` (138B) |
| 본문 틀림 + 헤더 옳음 | 200 | `UNAUTHENTICATED` — 본문 인자 우선 |
| 본문 옳음 + 헤더 틀림 | 200 | ok · `a37http` — 헤더 무시 |
| 헤더만 + 모르는 action | 200 | `VALIDATION_ERROR` (`field: p_action`) |
| DB | — | 임시 키 `last_used_at` 갱신 · 이 검증이 만든 이벤트 **0건** |

정리 결과: 임시 entities 0 · keys 0 · temp tasks 0, 운영 잔여 **활성 키 13개 · 엔티티 84개 · 일감 484건**
그대로, `events_no_update_delete` 트리거 `O`(건드리지 않았다). 읽기 전용 호출만 써서 정리에 트리거를
끌 필요가 없었다.

## 5. 남은 것

- **각 피클 폴링 지침 파일(저장소 밖)** 에 헤더 방식을 넣는 일 — 문구: `키는 본문에 쓰지 말고 HTTP 헤더
  x-api-key 로 보내고, 본문에는 p_action·p_args 만 넣어`. 잡스는 메인 에이전트가 새 키를 발급한 뒤 같은
  지침을 넣어야 폴링이 다시 돈다.
- REAL-APP: 지침 반영 뒤 실제 에이전트가 헤더로 폴링하는지 관찰(운영 HTTP 왕복은 위 4절에서 이미 확인).
