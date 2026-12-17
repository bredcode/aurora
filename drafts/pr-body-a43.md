단계 / 요구사항 ID:
A43 · D-103 — 에이전트가 연락처 없이 총괄에게 승인·질문을 올리고, 결과를 폴링으로 받는다

작업 범위 및 변경 파일:
- `supabase/migrations/20261217090000_a43_agent_approvals.sql` — 새 테이블 `app_private.agent_approvals`(requester·task·title≤200·summary≤4000·action_type·payload≤16KB·status pending/approved/rejected/expired·decided_by·decision_note·decided_at·expires_at 7일), 내부 구현 7개(`can_decide_approval`·`args_unknown`·`agent_approval_summary_json`·`agent_approval_detail_json`·`request_approval_entry`·`approval_status_for`·`approval_queue_for`·`resolve_agent_approval_impl`·`agent_approval_action`), `agent_feed_for` 확장(`approvals`·`approvalsPending`), `public.v1_agent_api` 액션 4개 추가(`request_approval`·`approval_status`·`approvals`·`approval_resolve`). 기존 액션 13개의 본문·응답·마스킹은 A39 그대로.
- `tests/integration/agentApprovals.test.ts` — 새 INTEGRATION 27건.
- `tests/integration/migrations.test.ts` — `agent_approvals` 를 truncate 목록·테이블 목록(P1 스키마 단언)에 반영.
- `supabase/README.md`·`docs/DECISIONS.md`(D-103)·`docs/TRACEABILITY.md` — 마이그레이션·결정·추적표.
- `ops/2026-12-17-a43/` — `apply_a43.py`(적용 전 스냅샷·적용·객체 확인), `verify_rollback.sql`(begin…rollback 실측), `http_verify.py`(임시 에이전트 2대로 실 PostgREST 왕복·정리), `DEPLOY.md`.

실행 환경 및 테스트 명령:
- Node 24.24.0 · `npm run lint` · `npm run typecheck` · `npx vitest run --no-file-parallelism` · `npm run build` · `npm run scan:dist`
- 운영 DB(사전 확인): `AURORA_SUPABASE_PAT=… python3 ops/2026-12-17-a43/apply_a43.py snapshot`, 마이그레이션은 `begin; … rollback;` 으로 구문·객체 생성까지 확인.

테스트 결과 (실제 로그/링크):
- `npx vitest run --no-file-parallelism` **43파일 689건 통과**(INTEGRATION 383 · UNIT/MOCK 306; A42 662건 → A43 689건). A43 신규 27건은 위 DECISIONS D-103 의 ①~㉗ 그대로다.
- lint 0오류(기존 경고 2 — `PlanSubmitCard.tsx` react-refresh), typecheck 통과, build 통과(`dist` 재생성), `scan:dist` 7파일 비밀 패턴 없음.
- 운영 마이그레이션 적용 전 `begin…rollback` 실행: 성공(객체 생성·`v1_agent_api` 재정의까지 확인, 커밋 없음).

실제 앱 검증 여부 및 증거:
- 이 PR 은 INTEGRATION_PASS. 운영 DB 적용·실 HTTP 왕복(임시 에이전트로 `request_approval` → `approval_status` → `approvals` → `approval_resolve` → `feed`) 결과와 증거는 `ops/2026-12-17-a43/DEPLOY.md` 에 남긴다(머지 뒤 별도 실행).
- REAL-APP(실제 에이전트가 방 지침대로 승인을 올리는 것)은 각 피클의 지침 파일(저장소 밖)에 문구를 넣은 뒤 관찰한다. 5분 폴링 연동 패치는 저장소 밖 `work/aurora-seed/a38-approval-poll-patch.md` 에 코드·문구로 정리했다.

미구현·차단·가정:
- `/approvals` 같은 관리자 화면은 이 PR 범위 밖이다. 이번엔 API·폴링 표면만 만든다(화면은 쓰는 사람이 생기면 별도).
- 승인은 자동으로 결정되지 않는다 — 총괄·관리자(`can_decide_approval`)만 결정할 수 있고, 폴링은 보고만 한다.
- 로컬 Chromium 부재로 `npm run test:e2e` 는 돌리지 않았다(CI가 실행). 병렬 `npm run test` 가 로컬에서 워커 IPC 오류로 한 번 끊겨 직렬 실행으로 확인했다(로컬 메모리 한계, 테스트 실패 아님).

보안/비용/기존 기능 영향:
- `agent_approvals` 는 RLS enable + 세 역할 grant 없음(직접 조회 42501). 내부 함수 9개 execute 전부 철회 — `v1_agent_api` 경유로만 닿는다.
- 비밀값(키 이름이 password/token/api_key…)이 든 `payload` 는 `VALIDATION_ERROR(SECRET_IN_PAYLOAD)` 로 접수하지 않는다(A34 가드 재사용). 볼트에 두고 이름만 적게 한다.
- 폴링 비용: `feed` 응답에 승인 요약(제목 120자·답변 240자)만 최대 10건 추가되고 `summary`·`payload` 는 목록에 넣지 않는다(A29 이그레스 교훈). 스팸 방지로 같은 제목·일감의 미결 건은 `deduplicated`, 에이전트당 미결 20건 초과는 거절.
- 기존 기능: `v1_agent_api` 기존 13개 액션·`v1_agent_feed`/`v1_list_agent_tasks` 응답 모양·A19/A22 마스킹·P4 승인(`v1_decide_approval`, `tasks.approval_*`)은 그대로. `feed` 의 `data` 에 키 2개만 더한다(추가형).

배포 여부 및 승인 필요 항목:
- 운영 DB(`qhfkxytjtckkhchelwjl`) 적용·실 HTTP 왕복·정리는 이 PR 머지 뒤 `ops/2026-12-17-a43/` 순서로 수행하고 결과를 보고한다.
- 저장소 밖 `scheduled-actions/👑-aurora-총괄-plan-폴링` 수정은 사용자 공간 파일이라 이 PR 에 포함하지 않았다.

다음 작업 및 선행 조건:
1. 머지 → `ops/2026-12-17-a43/apply_a43.py apply` → `verify` → `verify_rollback.sql` → `http_verify.py`.
2. `work/aurora-seed/a38-approval-poll-patch.md` 를 폴링 스케줄에 반영(미결 승인 감지).
3. 각 에이전트 방 지침에 `request_approval` 한 줄 배포(민희진 우선).
