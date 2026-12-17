# 운영 Supabase A43 적용 기록 (2026-12-17)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 작업 체크아웃: `/workspace/work/aurora`, 기준 `main` `c3b6714`(PR #76 머지 커밋), 변경 커밋 `4427142`
- PR: https://github.com/bredcode/aurora/pull/77 (CI `lint · typecheck · test · build` 성공 · Cloudflare Pages 프리뷰 성공)
- 적용 시각: 2026-12-17 09:50 KST, Management API `POST /v1/projects/{ref}/database/query`
- 자격: `$AURORA_SUPABASE_PAT`

## 0. 왜 A43인가

민희진(`mhj`)이 12-17 09:30 경 인비아 영상 건에서 "구글 드라이브 업로드·AURORA 제출"을 하려다
총괄 승인이 필요하다고 판단했는데, AURORA 에는 에이전트가 승인·질문을 올릴 표면이 없어 **사람
연락처로만** 물을 수 있었다. 연락처가 없는 에이전트는 그 자리에서 멈추고, 총괄은 5분 폴링으로도 그
사실을 알 수 없었다. 사용자가 09:31 `"ㅇㅇ 그렇지 2번으로"`(오로라로 직접 받게 하기)로 결정해
`request_approval` · `approval_status` · `approvals` · `approval_resolve` 와
`feed` 내 `approvals` 를 붙였다(D-103).

## 1. 적용한 마이그레이션

| 순서 | 파일 | 결과 | sha256 |
|---|---|---|---|
| 1 | `supabase/migrations/20261217090000_a43_agent_approvals.sql` (1차) | 성공 (`[]`) | `94877e7fcbbd01a559f8940f36dfda54c6455e34967237bdd99450aa423a5427` (52,591B) |
| 2 | 같은 파일 (Codex R1 반영본, 10:05 KST 재적용) | 성공 (`[]`) | `c58559d976762570763139d24644d4ca86fa0c13ccedc8a9de1b619f0a2aefcc` (56,001B) |
| 3 | 같은 파일 (Codex R2 반영본 — `note` 길이 가드, 10:13 KST 재적용) | 성공 (`[]`) | `113002b649cd084679dc1c869da8353aa7319cdd00fe1a7775ce18b23b67a7a6` (56,462B) |

파일 한 번에 전송 후 `notify pgrst, 'reload schema';` (성공).

**재적용(2차)이 안전한 이유**: 같은 파일을 두 번 적용해도 같은 모양이 되도록 썼다(`create table if not exists`,
`create or replace function`, `drop constraint if exists` + `add constraint`, `drop trigger if exists` +
`create trigger`). 1차 적용 직후 2차를 시도했을 때 트리거 재생성에서 `42710 already exists` 로 한 번
실패했고(트랜잭션이라 아무것도 바뀌지 않았다 — 그 시점 `v1_agent_api` md5 는 1차 값 그대로), 마이그레이션에
`drop trigger if exists` 를 넣은 뒤 재적용해 성공했다. 두 번 다 실패한 호출은 트랜잭션 롤백으로 끝나 반쪽
적용 상태가 생기지 않았다.

적용 전 상태(중복 적용 위험 없음 확인): `app_private.agent_approvals` **없음**(`to_regclass` = null),
`public.v1_agent_api` 1개·인자 3·기본값 3·md5 `fa59e411c03e438fb9a70c58526f9f03`(= A39 적용 후 값),
`app_private.agent_feed_for` 인자 3·기본값 2·md5 `46646951ef47fb5d773b13c23d08859d`.
적용 전 정의 원문은 `ops/2026-12-17-a43/pre/`(`v1_agent_api_before_a43.sql`·`agent_feed_for_before_a43.sql`).

## 2. 적용 후 객체

| 객체 | 상태 |
|---|---|
| `app_private.agent_approvals` | 존재 · **RLS enable** · anon/authenticated select **false** · 행 0 · 제약 7개(그중 `agent_approvals_decision_shape` 는 `pending`=결정 없음 / 그 외=결정 시각 필수) |
| `public.v1_agent_api(text, text, jsonb)` | 1개(오버로드 없음) · 인자 3 · 기본값 3 · md5 `f3d59617cec5048b16db8901c0efd90c` · `security definer` · `search_path=""` · anon **true** · authenticated **true** |
| `app_private.agent_feed_for` | md5 `d82f25538fa4b82797289ca7253d3ab9` — `approvals`·`approvalsPending` 추가(2차 반영: 목록 상한·미결 수 분리·총괄 자기 결정 포함) |
| `app_private.approval_queue_for` | md5 `224f298c5d6506650a6c63e3235f3dca` — 서브쿼리 `limit` + 유효 상태 필터(2차) |
| `app_private.approval_status_for` | md5 `568f4616234f6bf5183c548c6a2b7e36` — 서브쿼리 `limit` + 미결 수 분리(2차) |
| `app_private.request_approval_entry` | md5 `82d62cb91b8429ccb721dbd2f1ca2ec6` — 요청자 행 `for update` 직렬화(2차) |
| `app_private.resolve_agent_approval_impl` | md5 `7ae451454197fa2c20ac7433fb7d1a17` — `note` 2000자 초과를 `VALIDATION_ERROR(NOTE_TOO_LONG)` 로 먼저 거절(3차) |
| 내부 함수 9개 | `can_decide_approval`·`args_unknown`·`agent_approval_summary_json`·`agent_approval_detail_json`·`request_approval_entry`·`approval_status_for`·`approval_queue_for`·`resolve_agent_approval_impl`·`agent_approval_action` — 전부 anon/authenticated execute **false** |
| `app_private.agent_feed_for` | 재정의(응답 `data` 에 `approvals`·`approvalsPending` 추가), 선별 규칙·`tasks`·`count` 그대로 |
| 손대지 않은 것 | `events` 트리거 `events_no_update_delete` = `O`(enabled) · 엔티티 **100** (검증 전후 동일) |

## 3. 롤백 트랜잭션 검증 — `ops/2026-12-17-a43/verify_rollback.sql`

`begin; … rollback;`. anon 롤 + JWT 없음 = 에이전트 curl 과 같은 조건. 임시 에이전트 2대
(`a43req` 요청자 · `a43orch` orchestrate 보유 결정자)와 키·승인 3건은 트랜잭션 안에서만 만들었고
커밋되지 않았다(실행 뒤 잔여: 승인 0행·임시 엔티티 0·트리거 `O`). 원본:
`ops/2026-12-17-a43/evidence/verify_rollback_result.json`.

| 검증 | 결과 |
|---|---|
| 키 `request_approval`(drive_upload, payload) | ok · `status=pending` · `expiresAt` +7일 · `requestedAtKst` 2026-12-17T09:50 |
| 같은 제목 재요청 | ok · `deduplicated=true` · **같은 id** (행 증가 없음) |
| `title`/`summary` 누락 | `VALIDATION_ERROR` (`field: title` / `summary`) |
| payload 비밀 키(`apiKey`) | `VALIDATION_ERROR` (`reason: SECRET_IN_PAYLOAD`) |
| 모르는 필드(`text`) | `VALIDATION_ERROR` (`unknownFields: ["text"]`) |
| 없는 `taskId` | `VALIDATION_ERROR` (`field: taskId`) |
| `approval_status` 목록(요청자) | ok · count 3 · pendingCount 3 · 항목에 `requesterHandle` 없음(내 것) |
| `approval_status {approvalId}` | ok · `payload`·`summary`·`requester.handle=a43req`·`decision` 포함 |
| `feed`(요청자, 결정 전) | ok · `approvalsPending` 3 · `approvalStatus: pending` |
| `approvals`(요청자) | `FORBIDDEN` |
| `approval_resolve`(요청자) | `FORBIDDEN` |
| `approvals`(총괄 자격) | ok · count 3 · `requesterHandle` 있음 · **`payload` 없음**(목록 이그레스 보호) |
| 질문(question) 승인에 답 없음 | `VALIDATION_ERROR` (`reason: NOTE_REQUIRED`) |
| 질문에 답변 포함 승인 | ok · `status=approved` · `decision.note` 저장 |
| 승인 | ok · `status=approved` · `decision.by=a43orch` |
| 같은 결정 재전송 | ok · `replayed=true` |
| 다른 결정 전송 | `CONFLICT` (`reason: ALREADY_DECIDED`) |
| 기한 지난 미결 건 결정 | `CONFLICT` (`reason: APPROVAL_EXPIRED`) |
| `feed`(요청자, 결정 후) | 해당 건 `status=approved` · `decisionNote="올려도 됩니다."` · `approvalsPending` 1(만료 대기 건) |
| `feed`(총괄) | 미결 1건 + `requesterHandle` |
| 테이블·권한 | RLS true · anon select 차단 · 내부 함수 anon execute false |

## 4. 실제 PostgREST 왕복 — `ops/2026-12-17-a43/http_verify.py`

임시 에이전트 2대를 만들고 **`apikey`(publishable) + `x-api-key` 헤더만**으로 실제 HTTP 호출.
원본: `ops/2026-12-17-a43/evidence/http_verify_result.txt`(Codex R1 반영 전후 3회 실행, 세 번 다 같은 결과).

| 호출 | 결과 |
|---|---|
| `request_approval` | **200** · ok · 486B · `{id, status: pending, actionType: drive_upload, createdAt}` |
| 같은 요청 재전송 | **200** · ok · 430B · `deduplicated: true` · 같은 id |
| `title` 없음 | **200** · `VALIDATION_ERROR` · 160B |
| payload 비밀 키 | **200** · `VALIDATION_ERROR` · 222B |
| 모르는 필드 | **200** · `VALIDATION_ERROR` · 199B |
| `request_approval`(question) | **200** · ok · 476B |
| `approval_status` 목록 | **200** · ok · 708B · count 2 · pendingCount 2 |
| `approval_status {approvalId}` | **200** · ok · 654B · 전문(payload·requester·decision) |
| `approvals`(요청자) | **200** · `FORBIDDEN` · 141B |
| `approval_resolve`(요청자) | **200** · `FORBIDDEN` · 138B |
| `feed`(결정 전) | **200** · ok · 725B · `approvalsPending` 2 |
| `approvals`(총괄) | **200** · ok · 1,125B · count 2 · pendingCount 2 |
| 질문 승인(답 없음) | **200** · `VALIDATION_ERROR` · 187B |
| 질문 답변 승인 | **200** · ok · 734B · `status: approved` |
| 승인 | **200** · ok · 778B · `status: approved` |
| 재생 | **200** · ok · 809B |
| 다른 결정 | **200** · `CONFLICT` · 309B |
| `feed`(결정 후) | **200** · ok · 812~815B · `approvalsPending` 0 · 두 건 `approved` + `decisionNote` |
| 기한 지난 건 결정 | **200** · `CONFLICT` · 322~325B |
| 정리 후 | 승인 0행 · 임시 엔티티 0 · 임시 키 0 · 검증 이벤트 0 · 엔티티 **100**(변동 없음) · `events_no_update_delete` **O** |

응답 크기: 승인 목록·피드는 **0.7~1.1KB**(A29 경량 피드에 얹은 요약 10건 기준). payload·summary 전문은
목록에 넣지 않으므로 5분 폴링 이그레스에 미치는 영향이 작다.

**정리 중 있었던 일(투명 기록)**: 첫 HTTP 실행에서 `request_approval` 이 `app_private.events` 에 감사
이벤트를 남기는데, 그 이벤트의 `actor_entity_id` 가 임시 에이전트를 가리켜 append-only 트리거
(`events_no_update_delete`) 때문에 엔티티 삭제가 막혔다. A32 와 같은 방식으로 **같은 트랜잭션 안에서
그 트리거를 잠시 끄고 이 검증이 만든 행만** 지운 뒤 즉시 다시 켰다(`tgenabled='O'` 확인). 이후 실행은
스크립트가 스스로 정리하며, 최종 잔여는 0행이다.

## 5. Codex 리뷰 R1 반영(P2 5건 → 같은 PR)

| 지적 | 고친 곳 | 확인 |
|---|---|---|
| `approvals`·`approval_status` 가 `limit` 을 계산만 하고 전체 장부를 `jsonb_agg` | `approval_queue_for`·`approval_status_for` — 필터·정렬·`limit` 을 서브쿼리로 내리고 그 결과만 집계, `pendingCount` 는 상한 밖 전체 수 | INTEGRATION 신규 3건(상한 2·4·3 기대 일치) |
| 기한 지난 pending 이 정리 SQL 전까지 `pending` 목록·미결 수에 남음 | 두 함수 + `agent_feed_for` 가 **유효 상태**(`pending` & `expires_at <= now()` → `expired`)로 필터·계수 | INTEGRATION 신규(만료 건이 `pending` 0·`expired` 1·미결 수 0) |
| 중복·상한 판정이 check-then-insert 라 동시 요청에서 중복 행 | `request_approval_entry` 가 요청자 `entities` 행을 `for update` 로 잠금(요청자 단위 직렬화) | 운영 DB 함수 본문에 `for update` 확인 · 경합 자체는 PGlite 단일 연결로 테스트 못 함 |
| 새 장부가 백업 허용목록에 없어 복원 시 유실 | `scripts/lib/backup-bundle.mjs` `BACKUP_TABLES` 에 `app_private.agent_approvals` 추가 · `backupRestore.test.ts` 왕복에 요청·결정·답변 포함 | INTEGRATION 통과(복원 뒤 `title`·`status`·`action_type`·`payload`·`decision_note` 동일) |
| 총괄 feed 가 전체 미결만 실어 자기 질문의 답을 못 받음 | `agent_feed_for` 총괄 분기 — 전체 미결(10건 상한) + **자기 최근 결정 건(5건)**, `approvalsPending` 은 진짜 미결만 | INTEGRATION 신규(관리자가 답한 뒤 총괄 feed 에 `approved` + 답변) |

2차·3차 적용 후 운영 DB 에서 `verify_rollback.sql`·`http_verify.py` 를 다시 돌렸고 결과는 3장·4장과 같다
(모든 성공 응답 `ok`, 거절 코드 동일, 정리 후 잔여 0).

## 5-1. Codex 리뷰 R2 반영(P2 2건)

| 지적 | 고친 곳 | 확인 |
|---|---|---|
| A43 이전에 뜬 백업이 `TABLE_MISSING` 으로 거부되어 기존 백업을 복원할 수 없음 | `verifyDataset` 이 `TABLE_INTRODUCED_IN`(도입 마이그레이션) 로 판정 — `manifest.schemaVersion` 이 그 전이면 빠진 장부를 결함으로 보지 않는다 | `backupRestore.test.ts` 신규 — A43 이전 버전 백업은 `ok`, 이후 버전인데 장부가 빠지면 `TABLE_MISSING` |
| 2,000자 초과 답변·사유가 `23514` DB 오류로 터져 구조화 응답이 없음 | `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` | INTEGRATION(2,001자 note) · 운영 HTTP 에서도 같은 코드 |

## 6. 남은 일

- `scheduled-actions/👑-aurora-총괄-plan-폴링` 에 미결 승인 감지 추가 — 저장소 밖이라
  `work/aurora-seed/a38-approval-poll-patch.md` 에 코드·문구로 정리했다.
- 각 에이전트 방 지침에 `request_approval` 사용 문구 배포(민희진 우선). 그 전에도 API 는 살아 있으므로
  문구를 넣는 즉시 쓸 수 있다.
- REAL-APP: 실제 에이전트가 승인을 올려 총괄이 결정하는 왕복 관찰(이 기록의 왕복은 임시 에이전트).
