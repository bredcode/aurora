# TRACEABILITY — D01~D30 · T01~T30 추적표

상태 어휘: `NOT_STARTED` · `IMPLEMENTED_UNTESTED` · `UNIT_PASS` · `INTEGRATION_PASS` ·
`REAL_APP_VERIFIED` · `BLOCKED` · `RELEASED`.

“파일이 있다”와 “실제로 작동한다”는 다릅니다. 이 문서는 **무엇을 검증했고 무엇을 아직 검증하지
못했는지**를 같은 표에 적습니다. 검증되지 않은 항목을 통과로 올리지 않습니다.

## 단계별 이력과 현재 검증 수준

| 단계 | PR | 내용 | 검증 수준 |
|---|---|---|---|
| P0 | #1 | 저장소·명세·계약·호스팅 정책·앱 실측표 초안 | 문서 검증 · 실제 앱 왕복 **BLOCKED(미실측)** |
| P1 | #2 | 6개 업무 테이블·RLS·`app_private`·RPC 5개·`/login`·`/agent` | INTEGRATION 19건 · **운영 프로젝트 적용(사용자 확인)** |
| P2 | #3 | 임대·멱등·상태 전이 트리거·한도·검수·취소 RPC 6개 | INTEGRATION 30건 · **운영 프로젝트 적용(사용자 확인)** |
| P3 | #4 | 실패/부분 결과·임대 토큰·바인딩 상태·가용성 게이트 | INTEGRATION 21건 · 호스팅 미적용 |
| P4 | #5 | PLAN DAG·협업 메시지·독립 검증·승인·긴급 정지·effect_key | INTEGRATION 25건 · 호스팅 미적용 |
| P5 | #6 | 계층형 기억·학습 제안/원복·성과 평가·앱 생애주기 | INTEGRATION 31건 · 호스팅 미적용 |
| P6 | #7 | 15개 관리자 메뉴·관제 지표·알림·브리핑·목표 | INTEGRATION 21건 · UNIT 19건 · 호스팅 미적용 |
| P7 | #8 | 자원 단계·보호 모드·암호화 백업·보존 게이트·배포/원복 게이트 | INTEGRATION 18건 · UNIT 7건 · CLI 수동 실행 · 호스팅 미적용 |
| P8 | #9 | 기존 `event-entries` 이관 원장·읽기 전용 수집·비교 운전·단위 전환/원복·`/migration`·30개 추적표 | INTEGRATION 25건 · UNIT 19건 · CLI 수동 실행(export/compare) · 호스팅 미적용 |
| UI-Core | #33 | Aurora Mist/Night 테마·크롬 유리 표면·5탭·전체화면 메뉴(포커스 트랩)·접이식 사이드바·SVG 아이콘(D-063) | UNIT 21건(셸 17·레이아웃 4) · CI/호스팅은 PR 실행 기록 |
| UI-Pages | #34 | 홈 행동 순서·숨길 수 없는 긴급 배너·업무 상태 요약·AI 인력 관측, 휴대폰 채팅 단일 페인·고정 작성창·초안 격리, 업무 상태 칩·고급 필터 접이식, 승인 검토표·큰 결정 버튼·충돌 새로고침, /ops 연결 검증 상태, 이름 아바타, eyebrow·개발 용어 정리(D-064) | UNIT 10건 신규(전체 31파일 414건) · 실제 Chromium 가로 넘침 검사 320~1920px는 CI 실행 |
| UI-Compact | #36 | 모든 관리자 목록을 요약 행(PC 52~60px·휴대폰 64px 이상)으로 바꾸고, 누르면 상세 시트가 열린다 — 휴대폰 전체화면(`100dvh`)·데스크톱 오른쪽 드로어, `Escape`/닫기 동일 동작, 닫으면 누른 행으로 포커스 복귀, 필터·페이지 보존, 상세 안에 기존 문구·버튼 전부 유지(D-066) | UNIT 6건 신규 + /memory 1건(전체 32파일 421건) · 실제 Chromium 밀도 검사(행 52~60/64px·시트 100dvh·오른쪽 도크) 9해상도 · 로그인 후 실DB 화면은 미검증 |
| UI-Verify | #35 | `scripts/browser-smoke.mjs` 확장: 합의된 9개 해상도(320×568~1920×1080)·공개 4개 라우트(/, /login, /agent, 404) 가로 넘침 0, 라이트/다크 팔레트(시스템 설정·명시 선택 우선), 900/901 셸 전환, 휴대폰 전체화면 메뉴(19화면 — 당시, #49 회의실 추가로 20화면·검색 포커스·ESC·포커스 복귀), `/agent`·`/login` 비인증 계약, 콘솔/페이지 오류 0 (D-065) | 실제 Chromium 36개 조합(4라우트×9해상도) 브라우저 스모크 · 로컬 `npm run test:e2e` 통과 · 실기기·로그인 후 화면은 미검증 |
| A12 PLAN 총괄 배정 | 이 PR | 웹 자유 입력 PLAN 업무를 `assigned_to=lmb`·`required_capabilities={orchestrate}`로 고정, 총괄 부재 시 `PLAN_OWNER_MISSING`(부분 쓰기 없음), 다른 에이전트 목록 미노출 + lmb·관리자 수령, 임대 회수·재시도 실패 뒤에도 총괄 배정 유지 (D-069·D-072) | INTEGRATION 6건(임대 만료 회수·재시도 실패·A12 밖 PLAN 미적용 포함) · 기존 P4/A01/A03의 PLAN 수령 주체를 lmb로 갱신 · 호스팅 DB 미적용 |
| A11 최근 접속 | 이 PR | `/agents` 최근 접속 시간 — 서버가 **실행자 본인의** 실제 하트비트·바인딩 접촉·감사 이벤트 중 최신 기록을 골라 `lastSeenAt`/`lastSeenSource`로 내려 주고(관리자가 대신 남긴 기록·선점 초기값 제외), 화면은 기록이 없으면 '최근 접속 없음', 권한이 없으면 '기록 권한 없음' (D-067·D-068) | UNIT 1건·INTEGRATION 6건 · 호스팅 DB 미적용(운영 화면 미검증) |
| A13 기본 임대 60분 | #41 | `app_private.lease_interval_minutes` 기본값 20→60분(정책 `limit.lease_interval_minutes`·엔티티 `meta.limits` 우선순위는 그대로). 간격이 임대 최대보다 크면 `least`로 잘라 최초 선점의 `leaseExpiresAt`이 `leaseMaxAt`을 넘지 않게 함(큐 풀 지적 회귀 포함). 임대 최대(`limit.lease_max_minutes`)는 바꾸지 않음 — 선언 120분·기존 clamp로 실효 상한 100분 (D-070·D-073) | INTEGRATION 4건(상한 클램프 회귀 1건: 수정 전 실패·수정 후 통과) · 호스팅 DB 미적용 |
| A14 최근 접속 하트비트 귀속 | 이 PR | `app_private.agent_last_seen`의 하트비트 근거를 행(tasks)이 아니라 **actor=실행자인 `task.heartbeat` 이벤트**만으로 좁혀, 관리자가 대신 연장한 하트비트가 실행자 접속으로 보이지 않게 함 (D-071) | INTEGRATION 1건 추가(A11 7건) · 호스팅 DB 미적용 |
| A17 확인 시각 입력 | 이 PR | `/agent` 확인 시각을 `datetime-local` 대신 텍스트 입력 + ‘지금’ 버튼으로 받고 `YYYY-MM-DDTHH:MM`으로 정규화 — 서버 `observedAt` 계약·RPC는 그대로 (D-079) | UNIT 9건 신규(전체 39파일 522건) · 실기기 미검증 |
| A15 agent 읽기 전용 조회 | 이 PR | `agent` 역할이 보고서 목록·원본(`v1_list_reports`·`v1_get_report`), 통합 채팅 스레드 목록(`v1_list_threads`), 전체 일감 현황(`v1_list_tasks`)을 읽는다. `restrictedToAdmin: true` 표식이 있는 보고서·일감은 agent 응답에서 제외(원본은 NOT_FOUND)하고, **R1: 중첩 경로**(수정본·답변·연결 일감·선행 일감·스레드 요약·메시지 본문·agent 업무 피드)도 같은 기준으로 거름. **R2: 임대 문맥**(`v1_get_task_context`)의 restricted 선행 결과도 제외. 설정·승인·취소·바인딩·운영·백업·비상정지는 계속 관리자 전용. `/tasks`·`/reports`·`/chat` 화면만 agent 에게 열고 쓰기 조작은 감춤, 관계 없는 스레드는 FORBIDDEN 대신 읽기 전용 안내 (D-075) | INTEGRATION 11건 · UNIT 5건 · 호스팅 DB 미적용 |
| A16 비밀번호 관리 | 이 PR | `/settings`의 '내 비밀번호 변경'(admin·agent·viewer 본인) + `/agents` 상세의 관리자 전용 에이전트 비밀번호 지정. 관리자 변경은 Edge Function `admin-update-password`(JWT 검증→service_role RPC 판정→`auth.admin.updateUserById`)로만 하고, 두 공개 RPC는 service_role 전용이며 감사 이벤트 `entity.password_change`를 남긴다 (D-076). 감사 기록이 실패하면 200 응답에 `audit:'failed'`·경고를 남겨 조용히 삼키지 않는다(R1) | UNIT/MOCK 33건·INTEGRATION 9건 · 호스팅 DB·Edge Function 미배포 · 실제 계정 비밀번호 변경·재로그인(REAL-APP) 미검증 |
| A18 payload.reviews 전문 표시 | 이 PR | `/agent` 업무 `payload`의 200자 잘림을 없애고 `TaskPayloadCard`로 리뷰를 풀별 본문 전문으로 보여 주며 JSON 전체·리뷰 복사·Markdown 사본 `## 리뷰` 제공 — 저장 형식 그대로 (D-077) | UNIT 5건 신규(전체 39파일 522건) · 외부 앱 수집 한계 미해결(위치·근거만) |
| A19 쓰기 응답 마스킹 | 이 PR | 쓰기 응답(claim·claim_next·heartbeat·submit·실패 보고·검수)에서도 `restrictedToAdmin` 일감의 `payload`를 agent에게 내려 보내지 않는다 — `viewer_is_agent()` + `task_json`/`task_brief_json` 마스킹, agent의 id 수령은 `NOT_FOUND`, `claim_next` 후보 제외 (D-078) | INTEGRATION 8건 신규(전체 39파일 522건) · 호스팅 DB 미적용 |
| A20 로그아웃 버튼 | 이 PR | 상단 헤더(데스크톱·모바일 공통)와 `/settings` '계정·인증' 카드에 같은 로그아웃 버튼 — `signOut()` 1회 후 `/login` 이동, 진행 중 비활성(`aria-busy`)·중복 차단, 실패는 안내 문구로 보이고 세션은 남긴다. 기존 '로그인 화면' 링크 유지 (D-084) | UNIT 10건 신규(R1 3건 포함 · A21 병합 후 전체 40파일 544건) · 실기기 렌더 미검증 · 실제 Chromium 스모크 5라우트×9해상도 통과(R1) |
| A21 코딩 풀·교차검증 | 이 PR | 뮤즈(js·kn)에 코딩 역량(`develop`·`code_change`·`pr_create`·`bug_fix`)을, 머스크(msk)에 뮤즈 리뷰 역량(`code_review_muse`)을 주어 코딩·리뷰 일감을 풀로 열고, `claim_task_eligible`이 리뷰 일감(`code_review_muse`·`code_review_cue`)에서 **그 코드를 쓴 실행자 본인**을 수령 단계에서 거절한다(선행·payload.fixTaskId·부모·같은 PR 최근 코딩 일감 순으로 작성자 판정, 관리자 예외) (D-082) | INTEGRATION 12건 신규 · 호스팅 DB 적용·실DB 시뮬레이션 별도 확인 |
| A22 재생·claim 경쟁 마스킹 보완 | 이 PR | A19 후속 — 멱등 재생 응답(`idempotency_begin`)에서 현재 제한 상태를 재판정해 agent에게 `data.task.payload`·`data.tasks[].payload`를 가리고, `claim_task_impl`의 `for update` 직후 제한 여부를 재검사해 비관리자면 `NOT_FOUND`로 거절한다. 응답 구조·상태 전이·멱등성은 그대로 (D-083) | INTEGRATION 7건 신규(A22, 전체 39파일 529건) · 호스팅 DB 미적용 |
| A23 재접속 제한 재검사 | 이 PR | A22 후속 — `claim_task_impl`의 기존 임대 재접속 분기가 `for update` 뒤 최신 행의 제한 여부를 재검사해 비관리자면 `NOT_FOUND`. 비-restricted 재접속·관리자 재접속 응답은 그대로 (D-085) | INTEGRATION 7건 신규(A23, R1 `claim_task_impl` 직접 호출·R2 제한 해제 후 재접속 각 1건 포함, 전체 41파일 570건) · 호스팅 DB 미적용 · 두 연결 경합 미실측 |

| P6 회의실 | #49 | 관리자 `/meeting-room` — A11·A14 인력 관측과 A15 업무 목록(`claimed`·`open`, 다음 페이지 이어 읽기)을 인력 ID로 연결해 좌석별 선점·배정 대기·임대 만료/미확인을 표시하고, 좁은 화면의 대화 헤더·답장 폼·폼 간격·한글 줄바꿈을 정리(D-080·D-081) | UNIT 11건 신규(`meetingRoom.test.ts` 6·`uiPages` 4·`adminShell` 1)·INTEGRATION 1건(`migrations` 좌석 연결) · 실제 Chromium 스모크 휴대폰 메뉴 20화면 · 실기기·REAL-APP 미검증 |
| P6 회의실 앱 아이콘 | #53 | 좌석·선택 상세에 피클·키링·부이·뮤즈·큐 App Store 아이콘(`public/app-icons/`, 100×100 JPEG)을 `v1_list_bindings`의 `agentId`·`appName`으로 연결하고 사용자 비활성·종료 생애주기 바인딩은 제외(D-080 후속). R1: 바인딩 응답이 100건이면 잘렸을 수 있음을 `appsTruncated`로 알린다 | UNIT 2건 신규(`meetingRoom.test.ts`)·INTEGRATION(`migrations.test.ts` 좌석 아이콘 연결) · Chromium·WebKit 320/390/1280px 아이콘 로드 · 운영 계정 미검증 |
| A24 바인딩 페이지 조회 | 이 PR | PR #49 자동 수정 R2 — `v1_list_bindings`에 `p_offset`·`total`·`nextOffset`을 추가(A24 마이그레이션)하고 회의실이 바인딩을 끝까지 이어 읽어 100건 이후 좌석의 앱 아이콘도 표시한다. A24 미적용 배포에서는 1회 조회로 되돌아가 100건이면 잘림을 알린다(D-086) | UNIT 1건·INTEGRATION 2건 신규(전체 41파일 575건, 자동 수정 R1 `search_path=""` 단언 포함) · 호스팅 DB 미적용 |
| P6 회의실 문서 후속(R1) | 이 PR | #49·#53이 빠뜨린 추적표 갱신을 채운다 — 단계 이력 표에 P6 회의실(#49)·앱 아이콘(#53) 행, T23 휴대폰 메뉴 19→20화면, D15·D26·D29에 `/meeting-room` 반영, 합계를 실측으로 정정. 바인딩 조회가 100건이면 잘렸을 수 있음을 `appsTruncated`로 알리고(페이지 RPC는 그대로) 100/99건 테스트 추가(docs·`room.ts`·`MeetingRoomPage.tsx`) | UNIT 2건 신규(`meetingRoom.test.ts` 8건) · `npx vitest run --no-file-parallelism` 41파일 565건 · lint·typecheck·build·scan:dist 통과 · 호스팅 DB 미적용 |
| A25 CAPABILITY_MISMATCH 반납 제외·교차검증 보강 | 이 PR | `CAPABILITY_MISMATCH` 반납 시 반납자를 `payload.excludedAgentIds`에 중복 없이 누적하고 `attempt_count`를 되돌려 재선점 루프와 시도 소진을 막으며, `claim_task_eligible`이 제외된 실행자(관리자 예외)를 거절한다. `review_coding_authors`는 `payload.codingAuthorIds`·`codingAuthorHandles`·`codingAuthorEmails`(모호·공용 이메일 제외) 경로를 더한다. R1: 제외 대상은 임대 보유자, 고정배정 PLAN은 명시 blocked, payload 한도 근접 시 제외 기록 생략, 빈 search_path. R2: blocked 시 고정 배정 보존(reopen 뒤에도 유지) (D-087) | INTEGRATION 12건 신규(A25, R1 3건 포함, 전체 41파일 587건) · 호스팅 DB 미적용 |
| A26 에이전트 피드 수령 자격 필터 | 이 PR | 에이전트(`role='agent'`)의 `v1_list_agent_tasks` **열린 일감 분기**를 수령 판정과 같은 함수(`app_private.claim_task_eligible`)로 모아, 자기 리뷰 금지(교차검증)·`excludedAgentIds`(A25 제외)·역량 불일치·선행 미완료·타인 배정 일감이 목록에 올라오지 않게 한다. 관리자는 기존 전체 조회, `claimed`·`submitted`·`waiting_*` 분기와 restricted 필터·정렬·50건 상한·응답 모양은 그대로. 재정의 함수 `search_path=""` (D-088) | INTEGRATION 4건 신규(전체 41파일 591건) · 호스팅 DB 적용 절차는 이 PR 뒤 |
| A27 활성 임대 목록 보장 | 이 PR | `v1_list_agent_tasks`가 기존 가시성·정렬·`limit 50`을 유지하면서 호출자 본인의 활성 임대 일감을 잘림과 무관하게 항상 포함하고(restricted 필터·`p_status` 존중), `AgentPage`가 claim 응답 task를 별도 슬롯으로 유지해 새로고침 목록이 잘라 내도 '내 상태'·임대 토큰·제출이 비지 않는다 (D-089) | INTEGRATION 4건·UNIT/MOCK 3건 신규(전체 41파일 598건) · 호스팅 DB 미적용 |
| A28 에이전트 피드 우선순위 상한 | 이 PR | 정형돈(jhd)의 `/agent` 목록에 그날 10:00~20:00 열린 수집 일감이 안 보이던 결함. `v1_list_agent_tasks`의 에이전트 분기를 열린 일감(수령 가능, 최대 50건·`priority desc, created_at asc`)과 내 이력(claimed·submitted·waiting_*, 최근 20건·`created_at desc`)으로 나누고 열린 일감을 목록 위에 둔다. A27 활성 임대는 두 상한 밖에서도 항상 포함, 관리자 목록(활성 임대 포함)·`p_status`·restricted 필터·응답 모양은 그대로 (D-090) | INTEGRATION 7건 신규 + A27 3건 기대치 갱신(전체 41파일 605건 — INTEGRATION 302 · UNIT/MOCK 303) · 호스팅 DB 적용 후 재조회 확인 |
| A29 에이전트 폴링용 경량 피드 | 이 PR | `public.v1_agent_feed(p_status text default null, p_limit int default 20)` 추가 — payload·constraints·acceptance·allowed_actions·meta·reviews 없이 id·title·status·kind·priority·risk·dueAt·requiredCapabilities·createdAt·claimedBy·objective(payload `objective` 200자)·slotAt(payload에 있을 때만)만 준다. 선별 규칙은 A28 그대로(수령 가능 open ≤ p_limit·이력 최근 20·활성 임대 항상 포함, 열린 일감 먼저), `p_status`·restricted 필터·`json_response`(tasks·count) 동일, `p_limit` 은 1 미만 VALIDATION_ERROR·100 클램프, 관리자는 restricted 없이 전 목록. 기존 `v1_list_agent_tasks`(웹 UI 상세)·수령·문맥 RPC는 그대로 — 오버로드 없음 (D-091) | INTEGRATION 7건 신규(전체 41파일 612건 — INTEGRATION 309 · UNIT/MOCK 303, migrations 288→295) · 운영 DB 실측: 폴링 표준 호출(`'open', 10`) 0.1~5.3KB, 전체 모드 6.2~21.7KB, 기존 45~380KB · 운영 DB 적용 뒤 재측정 |
| A30 에이전트 장기 API 키 | 이 PR | 각 피클이 1시간 만료 access_token·비밀번호 대신 **장기 키** 하나로 RPC 를 부른다. 테이블 `app_private.agent_api_keys`(sha256 hex 해시만 저장·`revoked_at` 취소·`last_used_at`), `app_private.entity_by_agent_key`/`issue_agent_key`(`aur_live_`+64 hex, 244비트)/`revoke_agent_key`, 공개 `public.v1_agent_api(p_api_key, p_action, p_args)`(whoami·feed·claim·context·submit·fail, 틀린·취소 키 `UNAUTHENTICATED`, anon+authenticated execute = publishable apikey 만으로 JWT 없이 호출). 기존 `v1_agent_feed`(A29)·`v1_claim_task`(A19)·`v1_submit_task_result`·`v1_report_task_failure`·`v1_get_task_context`(A15) 본문은 엔티티 인자 내부 구현(`agent_feed_for`·`claim_task_entry`·`submit_task_result_entry`·`report_task_failure_entry`·`task_context_for`)으로 옮기고 공개 함수는 `current_entity()` 껍데기로 교체 — 시그니처·응답·오버로드 불변. 키 경로 마스킹은 `mask_task_payloads(p_response, p_is_agent)` 로 A19·A22 경계 유지 (D-092) | INTEGRATION 10건 신규(전체 41파일 622건 — INTEGRATION 319 · UNIT/MOCK 303, migrations 295→305) · 마이그레이션 제거 시 10건 전부 실패(뮤테이션) · 운영 DB 적용 후 anon 키 실호출·13개 키 발급 |
| A31 키링 일감 payload.items | 이 PR | 키링(정제) 일감을 만들 때 직전 6시간 부이 수집 보고서(app_private.reports.body.items, status submitted·verified, 최대 40건)를 정규화·중복 제거해 `payload.items`로 싣는다 — `{title,url,deadline,host,prize,conditions[],loginRequired,sourceSlot}`(없는 필드는 null·[]), 최대 60건·절단 시 truncated, 0건이면 `items: []`+objective 고지. 중복 지문은 링크·제목·주최·마감(집계 목록 URL 공유 건 보존). 경량 피드(v1_agent_feed)·v1_get_task_context·DB 스키마·다른 슬롯 payload 불변 (D-093) | python unittest 18건 · `npx vitest run --no-file-parallelism` 41파일 622건(변동 없음) · 운영 DB 드라이런 items 21건·payload 10,125B · 피드 A/B 790B 동일 · 다음 슬롯 생성 뒤 REAL-APP 미검증 · R1(Codex): items 96KB 바이트 예산·슬롯당 최신 보고서 1건·restricted 원자료 제외·`--at` KST 정규화(단위 테스트 24건) |
| A32 에이전트 API heartbeat | 이 PR | **키 경로에도 임대 연장** — `public.v1_agent_api` 에 `p_action='heartbeat'` 를 더한다(`taskId` 필수, `progressNote`·`nextStep`·`checkpoint`·`requestId`·`expectedVersion`). 본문은 기존 `public.v1_heartbeat_lease`(P2) 로직을 옮긴 내부 구현 `app_private.heartbeat_lease_entry(p_entity, …)` 이고, 공개 `v1_heartbeat_lease` 는 `current_entity()` 껍데기로 교체(시그니처·응답·멱등·버전 규칙 불변, 오버로드 없음). 모르는 필드·누락/잘못된 `taskId`·비객체 checkpoint 는 `VALIDATION_ERROR`, 틀린 키는 `UNAUTHENTICATED`, 키 경로에서도 A19·A22 마스킹 유지. 기존 6개 액션 동작 불변 (D-094) | INTEGRATION 8건 신규(전체 41파일 630건 — INTEGRATION 327 · UNIT/MOCK 303, migrations 305→313) · 마이그레이션 제거 시 8건 전부 실패(뮤테이션) · 운영 DB 적용 뒤 anon 키 실호출은 DEPLOY 기록 |
| A34 공지·회신 순환 | 이 PR | 총괄이 전체(또는 handle 명단·capability 보유자)에게 **공지**를 보내고, 각 에이전트가 `applied`·`failed`·`blocked`·`not_applicable` 로 **회신**하며, 총괄이 미회신·실패자에게만 같은 공지를 **재공지**하는 순환. 테이블 `app_private.notices`(제목·구조화 body ≤32KB·audience·requires_ack·ack_deadline·parent_notice_id·status) + `app_private.notice_recipients`(발행 시점에 굳는 대상자별 state·note·attempts·acked_at, `informed` = 회신 미요구). 공개 RPC `v1_notice_create`·`v1_notice_status`·`v1_notice_followup`·`v1_list_notices`·`v1_notice_close`(관리자·총괄), `v1_my_notices`·`v1_get_notice`·`v1_ack_notice`(에이전트), 그리고 `v1_agent_api` 에 `notices`·`ack`·`notice_body`(모든 에이전트) + `notice_create|status|followup|list|close`(총괄) 액션. 같은 state 재회신은 멱등, 남의 공지는 `NOT_FOUND`, 닫힌 공지는 `CONFLICT`, 비밀 키 이름이 든 body 는 `VALIDATION_ERROR`, 계보 5단계·10건 초과 재공지는 `LIMIT_EXCEEDED`. `notices` 응답은 기본 10건·최대 20건·요약 200자 (D-095) | INTEGRATION 11건 신규 · UNIT/MOCK 3건(`/notices`) · 전체 42파일 644건(INTEGRATION 338 · UNIT/MOCK 306, migrations 313→324) · 마이그레이션 제거 시 11건 전부 실패(뮤테이션) · 실측 기본 10건 8,775B·20건 17,364B·status(13명) 4,027B · **운영 적용·왕복 완료(2026-12-15 00:40 KST)**: 공지 1건 → 코난 applied·잡스 failed → `v1_notice_status` → 잡스에게만 재공지 → 시험 데이터 삭제(notices 0) |
| A35 프리지아 발행 슬롯·가드레일 | 이 PR | 정기 디스패처의 sia 슬롯을 **답글 3(10:30·13:30·19:30) + 정규 피드 1(20:00)** 로 정리하고(16:30 정규 제외·예비, 07:30·22:30 제외) `_sia_items()` 에 규칙을 문구로 박는다 — 회차당 적격 1건·없으면 **건너뛰기(0건 정상)**·기준 완화/시간대 이동 금지, **24시간 쓰기 합산 8건 이내**·**60분 안 2건 초과 금지(최소 5분 간격)**, 링크 타래 정규 0건·필요 시 1건, 성과는 답글별 T+24h. 플랫폼 한도는 제약 아님. DB·RPC·다른 슬롯 불변(마이그레이션 없음), 운영 사본과 저장소 사본 바이트 동일 (D-096) | 드라이런 sia 4건(10:30·13:30·19:30 답글 + 20:00 피드, 16:30 0건) 운영·저장소 사본 동일 · `diff -q` 두 사본 차이 없음 · python unittest 24건 · `npx vitest run --no-file-parallelism` 42파일 644건(변동 없음, TS 코드 무변경) · lint 0오류·typecheck·build·scan:dist 7파일 통과 · 다음 슬롯 생성 뒤 REAL-APP 미검증 |
| A37 에이전트 키 x-api-key 헤더 | 이 PR | 에이전트 키를 HTTP **`x-api-key` 요청 헤더**로도 받는다 — `public.v1_agent_api(p_api_key text default null, p_action text default null, p_args jsonb default '{}'::jsonb)` 가 `p_api_key`(공백 제외)가 있으면 그 값을, 없으면 PostgREST `request.headers['x-api-key']` 를 쓴다(둘 다 없으면 `UNAUTHENTICATED`). 헤더 조회는 내부 헬퍼 `app_private.request_header(text)` — 설정 없음·빈 문자열·비 JSON·객체 아님 모두 **예외 없이 null**, 소문자 우선·대소문자 무시 조회·문자열이 아닌 값 무시. 액션·인자·응답·A19/A22 마스킹은 A30·A32·A34 그대로(하위 호환 100%), 오버로드 없이 함수 1개, execute 는 anon·authenticated, `request_header` 는 세 역할 execute 없음 (D-097) | INTEGRATION 9건 신규 · 전체 42파일 653건(INTEGRATION 347 · UNIT/MOCK 306, migrations 324→333) · 마이그레이션 제거 시 9건 전부 실패(뮤테이션) · **운영 적용·실 HTTP 헤더 왕복 완료(2026-12-15 07:5x KST)**: 헤더만으로 `whoami` 200/ok/262B·`feed` 200/ok/count 1/434B, 본문 키 경로 동일, 키 없음·틀린 헤더·본문 틀림+헤더 옳음 `UNAUTHENTICATED`, 시험 데이터 삭제(활성 키 13·엔티티 84·일감 484 그대로) |
| A38 민희진 @invia_film 발행 슬롯 | 이 PR | 정기 디스패처에 민희진(mhj) `@invia_film` 발행 슬롯 4개를 더한다 — **답글 11:30·16:00·21:00**(`mhj-reply`, priority 55) + **피드 18:30**(`mhj-feed`, priority 58), 문구는 `_mhj_sns_items()`. 답글은 회차당 1건·적격 후보 없으면 0건 정상, 프리지아가 이미 답글 단 원글 제외. 피드는 그날 릴스가 있으면 스레드·인스타 게시, 없으면 감성 숏피드. 릴스 제작 3슬롯(12:00·15:00·17:00)은 유지하되 "제작·드라이브 저장만"으로 문구 수정(게시는 18:30 피드). 가드레일은 프리지아와 같은 안전선(24h 합산 8건·60분 2건·최소 5분). DB·RPC·화면·테스트 코드 불변(마이그레이션 없음), 운영 사본과 저장소 사본 바이트 동일 (D-098) | 드라이런 mhj 7건(답글 11:30·16:00·21:00 + 피드 18:30 + 릴스 3) 전체 131건·운영/저장소 사본 동일 · `diff -q` 차이 없음(md5 `7a988c1a…`) · python unittest 24건 · `npm run test` 42파일 653건(변동 없음, TS 코드 무변경) · lint 0오류·typecheck·build·scan:dist 7파일 통과 · 다음 슬롯 생성 뒤 REAL-APP 미검증 |
| A39 에이전트 API 보고서 조회 | 이 PR | 에이전트 키 하나로 앞 단계 보고서를 읽는다 — `public.v1_agent_api` 에 액션 `reports`(kind·status·taskId·threadId·from·to·query·limit·offset)와 `report`(reportId, 단건 전문)를 더한다. A15 `v1_list_reports`·`v1_get_report` 본문은 엔티티 인자 내부 구현 `app_private.list_reports_for`·`get_report_for` 로 옮기고 공개 RPC 는 `current_entity()` 껍데기로 재정의(시그니처·응답·권한·오버로드 불변). 인자 검증은 `app_private.agent_report_action` — 값이 있는데 해석되지 않는 `taskId`·`threadId`·`from`·`to`·`limit`·`offset` 과 모르는 필드는 `VALIDATION_ERROR`(전체 목록을 조용히 돌려주지 않음), `reportId` 누락/형식 오류 `VALIDATION_ERROR`, 없는 보고서 `NOT_FOUND`, 틀린·취소 키 `UNAUTHENTICATED`. `restrictedToAdmin` 경계(A15 R1)는 키 경로에서도 그대로 (D-099) | INTEGRATION 9건 신규 · 전체 42파일 662건(INTEGRATION 356 · UNIT/MOCK 306, migrations 333→342) · 마이그레이션 제거 시 9건 전부 실패(뮤테이션) · **운영 적용·실 HTTP 왕복 완료(2026-12-15 10:4x KST)**: 키 경로 `reports` 200/ok/total 509/count 25/24,932B, `reports {kind:'result',limit:2}` 200/ok/count 2, `report`(김두한 `f373311b…`) 200/ok/2,532B·본문 544자, JWT 경로 응답과 동일, 거절 코드(`VALIDATION_ERROR`·`NOT_FOUND`·`UNAUTHENTICATED`) 확인, 시험 데이터 삭제(활성 키 18·엔티티 84 유지) |
| A41 민희진 비웨딩 카테고리·한문철 인사이트 연계 | 이 PR | 민희진(mhj) `@invia_film` 정기 일감의 발굴 카테고리를 **비웨딩 모임·파티·기념일**(연말 홈파티·송년회·크리스마스 / 돌잔치·백일·생일파티·베이비샤워 / 브라이덜샤워·동창회·원데이클래스·소모임·전시·공연 초대 / 감성 사진·영상 기록·모임 공지)로 분리하고 결혼·예비부부·모바일 청첩장은 프리지아(sia) 몫으로 명시한다. `_mhj_sns_items()`·`_invia_reels()` acceptance 에 **한문철(hmc)의 P0 적격 답글 필터링 기준·최근 스레드·릴스 성과 인사이트(반응 좋은 훅·포맷)** 참조 1줄을 넣는다. 프리지아와 겹치는 원글·계정 제외와 가드레일은 그대로. 슬롯 시각·개수 불변(mhj 7건·전체 131건), DB·RPC·화면·테스트 코드 불변(마이그레이션 없음), 운영 사본과 바이트 동일 (D-101) | 드라이런 `slots_for_day(2026-12-15)` mhj **7건**·전체 **131건**, 답글 acceptance 4분류·hmc 1줄·릴스 ⑧ hmc 1줄 출력 확인 · `diff -q` 두 사본 차이 없음 · python unittest **36건 통과**(`test_mhj_items` 6건 신규) · lint 0오류·typecheck·build·scan:dist 통과(TS 코드 무변경) · 다음 슬롯 생성 뒤 REAL-APP 미검증 |
| A43 에이전트 승인·질문 API | 이 PR | 에이전트가 연락처 없이 총괄에게 승인·질문을 올린다 — 테이블 `app_private.agent_approvals`(requester·task·title·summary·action_type·payload≤16KB·pending/approved/rejected/expired·expires_at 7일·결정자/답변)와 `public.v1_agent_api` 액션 `request_approval`(title·summary 필수, 같은 제목·일감 미결은 `deduplicated`) · `approval_status`(approvalId 전문 / 내 것 목록) · `approvals`(총괄 전용 대기 목록) · `approval_resolve`(approve/reject, 반려·질문엔 note 필수, 같은 결정 재생·다른 결정 CONFLICT). `agent_feed_for` 응답에 `approvals`·`approvalsPending` 이 실려 폴링 한 번으로 결과를 받는다(제목 120자·답변 240자만 — 전문은 단건). 비밀 키 이름 payload 는 `SECRET_IN_PAYLOAD`, 에이전트당 미결 20건 초과 `TOO_MANY_PENDING`, 기한 지나면 `expired` (D-103) | INTEGRATION 31건 신규(`agentApprovals.test.ts` 30 · `backupRestore.test.ts` 승인 왕복 + 구버전 백업 호환) · 전체 43파일 693건(INTEGRATION 387 · UNIT/MOCK 306) · Codex R1 P2 5건·R2 P2 2건 반영(limit·유효 만료·요청자 직렬화·백업 포함·총괄 자기 결정·구버전 백업·note 길이) · 운영 마이그레이션 `begin…rollback` 적용 확인 · lint 0오류·typecheck·build 통과 · **운영 적용·실 HTTP 왕복은 DEPLOY 기록** |

| A44 외부 인증 실패 바인딩 | #79 | 외부 서비스 로그인·권한 누락은 `BLOCKED_EXTERNAL_AUTH` 로 따로 받고 운영센터 바인딩을 잠그지 않으며, `connection_error_confirmed` 바인딩은 성공한 API 호출에서 복구한다(D-105) | INTEGRATION 6건 신규·갱신(`migrations.test.ts` 347건) — 2026-12-23 운영 DB 적용(`ops/2026-12-23-a44-a45/DEPLOY.md`) |
| A45 휴대폰 화면·업무 흐름 | #80 | 화면마다 할 일이 먼저 나오게 다시 만들고(홈·승인·대화·업무·보고서·관제·설정과 나머지), AI 의 질문에 `/approvals` 에서 답하며, 목록 상세를 주소로 연다. 서버는 멈추던 검증→종합 흐름, 되살릴 수 없던 만료 승인, 계획 중지 전파, 재시도 한도, 쌓이던 알림, 늘 0 이던 임대 지표를 고치고 `v1_home_overview`·`v1_request_verification`·`v1_list_agent_requests`·`v1_resolve_agent_request` 를 더한다. 홈 화면 추가용 manifest, react-router 7.18.8 포함(D-106) | INTEGRATION `a45Flow.test.ts` 신규 · UNIT `phoneFlow.test.tsx` 13건 신규 외 — 2026-12-23 운영 DB 적용(`ops/2026-12-23-a44-a45/DEPLOY.md`) |
| A46 개발용 의존성 보안 권고 | 이 PR | `vitest` 5.1.2·`jsdom` 31.3.0·`@testing-library/jest-dom` 8.0.0 으로 올려 `npm audit` 5건을 0건으로 만든다. 배포되는 의존성과 제품 동작은 그대로다(D-107) | UNIT 1건 신규(`adminShell.test.tsx`) — DB·배포 변경 없음 |
| A47 함수 search_path 정리 | #86 | `search_path = public` 이던 함수 145개(정의자 권한 94·보조 51)의 설정을 빈 값으로 바꾼다. 본문·권한·데이터는 그대로다. 새 함수가 규칙을 어기면 테스트가 이름을 대고 실패한다(D-108) | INTEGRATION 7건 신규(`a47SearchPath.test.ts`) — 2026-12-23 운영 DB 적용(`ops/2026-12-23-a47/DEPLOY.md`) |
| A48 거절한 업무만 멈추기 | 이 PR | AI가 업무 하나를 `POLICY_BLOCK` 으로 돌려줘도 그 AI의 연결이 잠기지 않고 다음 업무를 받는다. 거절한 업무는 그대로 멈춘다(D-109) | INTEGRATION 2건 신규·2건 갱신(`migrations.test.ts` 349건) — 호스팅 DB 미적용 |
| A49 응모 리스트(/entries) | 이 PR | 외부 `public.entries` 를 읽기 전용으로 보는 `/entries` 화면 — 320px 카드 목록(원문 링크 ≥44px), 상태(`당첨`→`result='당첨'`)·계정(`미지정`=NULL/빈 값)·채널 4그룹 필터 칩, 서버 `count=exact` 요약, 디바운스 `ilike` 검색, 마감 임박순·최근 등록순 정렬, 30건 서버 페이지, 넓은 화면 2~3열 그리드. `TOOL_ITEMS` 에 추가하고 15개 `NAV_ITEMS` 는 그대로(D-110) | UNIT/MOCK 49건 신규(전체 49파일 831건) · 실제 entries 조회·실기기 미검증 · 배포 안 함 |
현재 합계: **INTEGRATION 432건 · UNIT/MOCK 399건 · 합계 831건 · REAL-APP 0건.** (A49 실측, 49파일)

A49(D-110) 측정: `npx vitest run --no-file-parallelism` **49파일 831건 통과**(이전 782건 + 신규 49건 — `entriesModel` 27·`entriesEnv` 11·`entriesPage` 11). lint 0오류(기존 경고 3)·typecheck·build·scan:dist(38파일 비밀값 0) 통과. CI(lint·typecheck·test·build·Chromium 스모크 22화면·`/entries` 경로·Cloudflare Pages) 통과 — 스모크 화면 수 고정을 `d0cda93` 에서 22로 갱신. REAL-APP 0건(실제 entries 조회·실기기 미확인).
A48(D-109) 측정: `npx vitest run --no-file-parallelism` **46파일 782건 통과**(여섯 부분으로 나눠 실행, 기본 제한 시간, 이전 780건 + 신규 2건). lint 0오류(기존 경고 3)·typecheck·build·scan:dist·`npm run test:e2e`(로컬 Edge) 통과. REAL-APP 아님.
A47(D-108) 측정: `npx vitest run --no-file-parallelism` **46파일 780건 통과**(여섯 부분으로 나눠 실행, 기본 제한 시간, 이전 773건 + 신규 7건, 기존 테스트 수정 없음). lint 0오류(기존 경고 3)·typecheck·build·scan:dist·`npm run test:e2e`(로컬 Edge) 통과. REAL-APP 아님.
A46(D-107) 측정: `npx vitest run --no-file-parallelism` **45파일 765건 통과**(네 부분으로 나눠 실행, 기본 제한 시간, PR #80 병합 뒤 main 764건 + 신규 1건). `npm audit` 0건. lint 0오류(기존 경고 3)·typecheck·build·scan:dist·`npm run test:e2e`(로컬 Edge) 통과. REAL-APP 아님.
A45(D-106) 측정: `npx vitest run --no-file-parallelism` **45파일 764건 통과**(여섯 부분으로 나눠 실행, 기본 제한 시간). 첫 CI 에서 `/planning` 테스트 1건이 두 번째 요청을 기다리지 않아 실패했고, 가짜 서버의 응답 순서를 네 가지로 바꿔 돌려 같은 약점이 있던 화면 테스트 13건을 고쳤다(확인 내용은 그대로, 제품 코드 변경 없음). PR 리뷰(Codex) 지적 7건은 수정 전에 실패하는 테스트로 재현한 뒤 고쳤다 — 보지 않은 결과를 승인할 수 있던 화면, 목록 안의 null 에 멈추던 결과 화면, 반려된 결과가 최신으로 남던 표시, 다시 생긴 문제가 확인함에 묻히던 알림, 일부 형태의 본문이 빠지던 결과 화면, 시작할 수 없는 검증 업무를 맡긴 것처럼 답하던 요청, 연결 하나를 멈추면 사라지던 전체 정지 버튼. `npm run test:e2e` 는 로컬 Edge 에서 통과했다. 화면 21개를 390px 라이트·다크, 320px, 1280px 로 띄워 확인했다(MOCK). REAL-APP 아님.
A17(D-079) 측정: `npx vitest run --no-file-parallelism` **38파일 509건 통과**(A17 단독 시점 — `observedAt.test.ts` 4건·`observedAtField.test.tsx` 5건, R1 경고 동작 포함). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 실제 Android/iOS 기기 가상 키보드·터치 조작.
A18(D-077) 측정: `npx vitest run --no-file-parallelism` **39파일 514건 통과**(A17 병합 후, `taskPayload.test.tsx` 5건 신규 — 4,500자 리뷰 전문 렌더·복사·Markdown 포함·예전 모양 호환). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 실제 기기 320px 렌더, 외부 AI 앱의 4,000자 수집 한계(저장소 밖).
A19(D-078) 측정: `npx vitest run --no-file-parallelism` **39파일 522건 통과**(A18 병합 후 — A19 INTEGRATION 8건 신규, INTEGRATION 246 · UNIT/MOCK 276). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 호스팅 DB 미적용.
PR #49 후속 R1 측정: `npx vitest run --no-file-parallelism` **41파일 565건 통과**(origin/main 8683dee — A20·A21·A22·P6 회의실·앱 아이콘 병합 후, 잘림 고지 2건 신규). 바인딩 조회는 여전히 `v1_list_bindings` 1회(서버 상한 100건, offset 없음)지만 응답이 100건이면 `appsTruncated`로 화면에 '앱 아이콘은 연결 목록 상위 100건만 반영' 경고를 띄운다. lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 운영 DB의 실제 바인딩 100건 초과 분포, 실기기 렌더.
A20(D-084) 측정: `npx vitest run --no-file-parallelism` **41파일 563건 통과**(A22 병합 후·R2 반영 — `logout.test.tsx` 5건·`adminShell.test.tsx` 2건, R1에서 `logout.test.tsx` 3건 추가로 UNIT 10건 신규). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 실제 Android/iOS 기기의 헤더 폭·safe-area 렌더.
A21(D-082) 측정: `npx vitest run --no-file-parallelism` **39파일 534건 통과**(A19 병합 후, A21 12건 신규 — 코딩 풀 수령, 작성자 본인 거절 3방향, 선행·fixTaskId·부모·같은 PR 최근 작성자 판정, 링크 없는 리뷰, VERIFY 리뷰, claim 거절·pick-next 건너뜀). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 호스팅 DB 판정(PGlite INTEGRATION 아님), 실제 에이전트 계정의 왕복.
A22(D-083) 측정: `npx vitest run --no-file-parallelism` **39파일 541건 통과**(A21 병합 후 — A22 INTEGRATION 7건 신규, INTEGRATION 265 · UNIT/MOCK 276). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 7파일 통과. **확인 안 함**: 호스팅 DB 미적용, 동시 트랜잭션 경쟁 실측.
A24(D-086) 측정: `npx vitest run --no-file-parallelism` **41파일 575건 통과**(origin/main `371492e` 병합 후 + R1 잘림 고지 2건 + A24 UNIT 1건·INTEGRATION 2건 — INTEGRATION 275 · UNIT/MOCK 300, PR #56 자동 수정 R1 `v1_list_bindings` `search_path=""` 단언 포함). lint·typecheck·build·scan:dist 결과는 PR 본문이 원본. **확인 안 함**: 호스팅 DB 미적용, 운영 바인딩 100건 초과 분포.
A26(D-088) 측정: `npx vitest run --no-file-parallelism` **41파일 591건 통과**(A25 병합 후 + A26 4건 — INTEGRATION 291 · UNIT/MOCK 300, migrations 273→277). 새 테스트 4건은 A26 마이그레이션을 빼면 모두 실패함을 확인(뮤테이션). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행), 호스팅 DB 미적용 → 실제 잡스 로그인 화면의 피드(REAL-APP).
A25(D-087) 측정: `npx vitest run --no-file-parallelism` **41파일 587건 통과**(A24 병합 후 + A25 12건 — INTEGRATION 287 · UNIT/MOCK 300, 반납 제외·시도 비소진·관리자 예외·codingAuthorIds/Handles/Emails·모호 이메일 제외·R1 관리자 대리 반납/PLAN 고정배정 blocked/payload 한도 포함). PR #56(A24·D-086)과 번호가 겹쳐 이 PR을 A25·D-087로 재번호했다. lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: 호스팅 DB 미적용, 실제 에이전트 반납·재선점 왕복(REAL-APP).
A27(D-089) 측정: `npx vitest run --no-file-parallelism` **41파일 598건 통과**(A26 병합 후 + A27 INTEGRATION 4건·UNIT/MOCK 3건 — INTEGRATION 295 · UNIT/MOCK 303, migrations 277→281, PR #59와 A26 번호가 겹쳐 이 PR을 A27·D-089로 재번호, 이력 55건 pick-next 포함·restricted 임대 비노출·만료 임대 미포함/중복 없음·빈 search_path·목록 잘림 시 화면 상태 유지·R1 권한 철회 시 캐시 무효화·계정 전환 시 이전 캐시 제거). lint·typecheck·build·scan:dist 결과는 PR 본문이 원본. **확인 안 함**: 호스팅 DB 미적용, 실제 에이전트 pick-next 왕복(REAL-APP).
A28(D-090) 측정: `npx vitest run --no-file-parallelism` **41파일 605건 통과**(A27 병합 후 + A28 INTEGRATION 7건 — INTEGRATION 302 · UNIT/MOCK 303, migrations 281→288, 이력 31건+열린 40건에서 열린 전부 노출·열린 50/이력 20 상한·열린 우선순위 정렬·`p_status`와 관리자 목록 불변·상한 밖 활성 임대 포함(에이전트·관리자)·빈 `search_path` 고정. 정책이 바뀐 A27 3건은 기대 건수만 이력 20건 기준으로 갱신). R1(Codex P2): 관리자 분기의 활성 임대 강제 포함을 되살리고 관리자 상한 밖 임대 1건 테스트 추가. 운영 DB 반영 전/후 `v1_list_agent_tasks` 실측 비교는 PR 본문·이 작업 보고가 원본. lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium) — CI가 실행, 실제 에이전트 폴링 턴에서의 수령(REAL-APP은 반영 뒤 관찰).
A29(D-091) 측정: `npx vitest run --no-file-parallelism` **41파일 612건 통과**(A28 병합 후 + A29 INTEGRATION 7건 — INTEGRATION 309 · UNIT/MOCK 303, migrations 288→295). 새 테스트는 ① 경량 필드만(무거운 키 `payload`·`constraints`·`acceptance`·`allowed_actions`·`reviews`·`meta` 부재, objective 200자 컷, slotAt 은 payload에 있을 때만) ② 열린 일감이 이력 위·`p_limit` 상한 ③ `p_limit` 100 클램프·0/음수 VALIDATION_ERROR·모르는 상태 VALIDATION_ERROR ④ viewer FORBIDDEN·미연결 UNAUTHENTICATED·anon 42501 ⑤ 상한 밖 활성 임대 1건 포함·관리자 전용 일감의 objective 비노출(관리자에게는 노출) ⑥ 목록에 없던 payload 전문이 수령 응답에서 한 번에 옴 ⑦ 두 함수 `search_path=""`·authenticated만 execute. A29 마이그레이션을 빼면 7건이 모두 실패함을 확인(뮤테이션). 운영 DB 롤백 트랜잭션 실측(2026-12-14 23:17 KST): `v1_agent_feed(null,20)` 9,633~21,666B(기존 `v1_list_agent_tasks(null)` 45,325~379,869B), 폴링 표준 호출 `v1_agent_feed('open',10)` 131~5,320B. lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 실제 에이전트 폴링 턴(REAL-APP은 반영 뒤 관찰).
A30(D-092) 측정: `npx vitest run --no-file-parallelism` **41파일 622건 통과**(A29 병합 후 + A30 INTEGRATION 10건 — INTEGRATION 319 · UNIT/MOCK 303, migrations 295→305). 새 테스트는 ① 발급 키 형식·sha256 일치·원문 미저장 ② anon 롤(키만) `whoami` ③ 틀린·취소·비활성 키 `UNAUTHENTICATED` ④ 키 `feed` 데이터가 `v1_agent_feed` JWT 응답과 동일·payload 부재 ⑤ 키로 `claim`→`context`→`submit` 왕복(보고서 작성자·`last_used_at`) ⑥ restricted 일감 피드 비노출·claim `NOT_FOUND` ⑦ restricted 표식 뒤 키 응답 payload `null` ⑧ 모르는 action·limit 0·잘못된 uuid·결과 없는 submit 이 `VALIDATION_ERROR` ⑨ 공개 5함수가 내부 구현 경유·JWT 응답 키 집합 동일 ⑩ `v1_agent_api` 만 anon execute·`search_path=""`·security definer, 키 테이블 RLS·정책 0·직접 접근 42501. A30 마이그레이션을 빼면 10건 모두 실패(뮤테이션). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 키를 각 피클 런타임에 넣은 뒤의 폴링 턴(REAL-APP).
A31(D-093) 측정: `python3 -m unittest test_keyring_items` **18건 통과**(정규화 대체 키·누락 필드 null·문자열 bool·conditions 상한·필드 절단·중복 제거(집계 URL 공유 건 유지)·상한 60건·빈/깨진 보고서·DB 오류 폴백·objective 문구·SQL 창/상태 필터). `npx vitest run --no-file-parallelism` **41파일 622건**(TS 코드 변경 없음 — A30 병합 후 실측, INTEGRATION 319 · UNIT/MOCK 303). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과. 운영 DB 드라이런(2026-12-14 21:30 슬롯): items 21건·중복 지문 21/21 고유·payload 10,125B(jsonb 저장 4,367B), 빈 슬롯(12-15 09:30)은 `items: []`+objective 고지. 롤백 트랜잭션 실측: `v1_agent_feed('open',10)` items 있는/없는 payload 모두 790B(경량 키 12개·items 비노출), 경량 투영 659B, `v1_claim_task` 응답 `data.task.payload.items` 21건, `v1_get_task_context`는 payload 미반환. **확인 안 함**: 다음 슬롯(12-15 09:30) 실제 생성 뒤 김두한의 정제 시작(REAL-APP), 부이 보고서 형식 추가 변경.
A32(D-094) 측정: `npx vitest run --no-file-parallelism` **41파일 630건 통과**(A31 병합 후 + A32 INTEGRATION 8건 — INTEGRATION 327 · UNIT/MOCK 303, migrations 305→313). 새 테스트는 ① anon 롤+발급 키로 `feed`→`claim`→`heartbeat`(note·next·checkpoint)→`context`→`submit` 왕복, `locked_until` 약 59분 증가(1분 임대 기준)·`version` +1·응답 `leaseExpiresAt`/`task.version` 이 DB 값과 일치·하트비트/체크포인트 이벤트 ② 검증 오류(`taskId`·모르는 필드·비객체 checkpoint·501자 note)와 실패 후 무변경 ③ 틀린/취소/없는 키 `UNAUTHENTICATED`, 남의 임대 `FORBIDDEN`(키·JWT 양쪽) ④ 제한 일감 `payload: null`·재생 재마스킹 ⑤ 위임 동일성(정의·`search_path=""`·오버로드 1개·응답 키 집합/값 동일) ⑥ `VERSION_MISMATCH` ⑦ `LEASE_EXPIRED`·`LEASE_MAX_REACHED`·멱등 재생 1건 ⑧ 기존 6개 액션·권한 회귀. A32 마이그레이션을 빼면 8건 모두 실패(뮤테이션). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 각 피클 런타임 폴링 지침 반영(REAL-APP).
A34(D-095) 측정: `npx vitest run --no-file-parallelism` **42파일 644건 통과**(A32 병합 후 + A34 INTEGRATION 11건·UNIT/MOCK 3건 — INTEGRATION 338 · UNIT/MOCK 306, migrations 313→324). 새 테스트는 ① audience all/handles/capability 확정·발행자 제외·없는 handle·0명 거절·`requires_ack=false`→`informed` ② 키 경로 `notices` 가 내 미회신만·본문 없음·요약 200자·JWT 응답 동일·`v1_get_notice` 수신자 전용 ③ `ack` applied/failed 갱신·같은 state 멱등(`attempts` 1 유지)·상태 변경 시 +1·이벤트 ④ 잘못된 state·남의 공지 `NOT_FOUND`·닫힌 공지 `CONFLICT` ⑤ `v1_notice_status` 집계·`unacked`·`overdue` ⑥ `v1_notice_followup` 이 pending/failed 만 재발행·parent 연결·본문 계승·대상 0명 거절 ⑦ 계보 5단계 `LIMIT_EXCEEDED` ⑧ 관리자·총괄만 발행/현황/목록, 일반 에이전트 `FORBIDDEN` ⑨ 비밀 키 이름·32KB·과거 마감·빈 제목 거절 ⑩ 응답 크기(기본 10건 ≤10KB·상한 20건·steps 부재) ⑪ 테이블 RLS·정책 0·직접 조회 42501·공지 RPC anon execute 없음·`search_path=""`. A34 마이그레이션을 빼면 11건 모두 실패(뮤테이션). 실측(PGlite, 200자 요약·25자 제목): 기본 10건 8,775B, 20건 17,364B, 1건 1,592B(제목 200자), `v1_notice_status`(13명) 4,027B, `ack` 334B, `v1_list_notices` 20건 19,580B — **20건 10KB 이하는 200자 요약으로 성립하지 않아** 폴링 표준을 10건으로 정했다(A29 D-091 과 같은 판단). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 각 피클이 자기 키로 `notices`→`ack` 하는 REAL-APP 왕복(폴링 지침 반영 뒤 관찰).
A35(D-096) 측정: 드라이런 `slots_for_day(2026-12-15)` sia **4건** — `[정기·프리지아] 스레드 답글 발행 (12-15 10:30)`·`(12-15 13:30)`·`(12-15 19:30)`·`[정기·프리지아] 정규 피드 발행 (12-15 20:00)` 이고 16:30 sia 슬롯은 0건(운영 사본 `work/aurora-seed/dispatch_recurring.py`·저장소 사본 `ops/dispatch/dispatch_recurring.py` 결과 동일). `diff -q` 두 사본 차이 없음(바이트 동일). `python3 -m unittest test_keyring_items` **24건 통과**. `npx vitest run --no-file-parallelism` **42파일 644건 통과**(A34 병합 후 실측 — TS 코드를 바꾸지 않아 A34와 같은 수). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과. **확인 안 함**: 다음 슬롯 실제 생성 뒤 프리지아의 새 규칙 준수(REAL-APP), 13:30 vs 16:30 교체 판단(7일치 T+24h 표본 필요), `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행).
A37(D-097) 측정: `npx vitest run --no-file-parallelism` **42파일 653건 통과**(A35 병합 후 + A37 INTEGRATION 9건 — INTEGRATION 347 · UNIT/MOCK 306, migrations 324→333). 새 테스트는 ① 헤더만으로 `whoami` 성공(`p_api_key` null·빈 문자열, 응답 키 집합 동일, `last_used_at` 갱신) ② 헤더 `feed` = 본문 키 `feed`(같은 id·count·payload 미노출, `p_args` 생략 시 기본값) ③ A30 회귀(본문 키 단독·2인자·본문 우선 양방향) ④ 키 없음/공백/짧은 키 `UNAUTHENTICATED`·키 원문 미노출 ⑤ 틀린·취소·비활성 키 거절(같은 경로 옳은 키는 성공) ⑥ `request.headers` 없음·빈 문자열·비 JSON·잘린 JSON·배열·문자열·`null`·숫자·비문자열/배열/숫자 값에서 예외 없이 `UNAUTHENTICATED`(같은 설정에서 본문 키는 정상, 설정 복구 뒤 헤더 키 재성공) ⑦ 헤더 이름 대소문자 무시·값 trim·소문자 우선 ⑧ 헤더 키 `claim` 성공(`task.claimed` 이벤트·`claimed_by`)·제한 표식 일감 피드 비노출·수령 `NOT_FOUND`·모르는 action `VALIDATION_ERROR` ⑨ 함수 1개·인자 3개 기본값·`security definer`·`search_path=""`·anon/authenticated execute, `request_header` execute 없음·직접 호출 42501. A37 마이그레이션을 빼면 9건 모두 실패(뮤테이션). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 각 피클 런타임이 헤더로 폴링하는 REAL-APP 왕복.
A38(D-098) 측정: 드라이런 `slots_for_day(2026-12-15)` mhj **7건** — `[정기·민희진] @invia_film 스레드 답글 발행 (12-15 11:30)`·`(12-15 16:00)`·`(12-15 21:00)`, `[정기·민희진] @invia_film 스레드·인스타 피드 발행 (12-15 18:30)`, 릴스 제작 12:00·15:00·17:00. 전체 슬롯 131건(=A37 127 + 4). 운영 사본·저장소 사본 결과 동일, `diff -q` 차이 없음(바이트 동일, md5 `7a988c1a…`). `python3 -m unittest test_keyring_items` **24건 통과**. `npm run test` **42파일 653건 통과**(TS 코드 무변경 — A37과 같은 수). `npm run lint` 0오류(기존 경고 2)·`npm run typecheck`·`npm run build`·`npm run scan:dist`(7파일) 통과. **확인 안 함**: 다음 슬롯 실제 생성 뒤 민희진이 새 문구대로(0건 건너뛰기·60분 간격·18:30 피드 게시) 도는 REAL-APP, `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 인스타 `@invia_film` 게시 경로.
A39(D-099) 측정: `npx vitest run --no-file-parallelism` **42파일 662건 통과**(A38 병합 후 + A39 INTEGRATION 9건 — INTEGRATION 356 · UNIT/MOCK 306, migrations 333→342). 새 테스트는 ① 키 `reports` 응답이 JWT `v1_list_reports` 와 `data` 까지 동일·목록에 `body` 없음 ② kind·status·taskId·threadId·기간·query(요약·본문)·페이지(limit/offset·`nextOffset`, JWT 와 동일)·클램프(500→100·-3→0) ③ `report` 단건이 `body`·`evidence`·`metadata`·`taskDetail`·`revisions`·`answers` 까지 JWT 와 동일, `report_id`·`p_report_id` 별칭 ④ `reportId` 누락/형식 오류 `VALIDATION_ERROR`(`reportId`)·모르는 필드 `unknownFields`·없는 보고서 `NOT_FOUND` ⑤ 잘못된 `taskId`·`threadId`·`from`·`to`·`limit`·`offset`·모르는 필드가 전체 목록 대신 `VALIDATION_ERROR`, `kind`·기간 순서는 본문 판정 그대로 ⑥ agent 키에 restricted 보고서 비노출(total 1·`NOT_FOUND`·본문 미노출), 관리자 키는 2건·본문 열람 ⑦ `x-api-key` 헤더만으로 `reports`·`report` 성공·본문 키와 같은 결과, 키 없음·틀린 키·취소 키 `UNAUTHENTICATED`·키 원문 미노출 ⑧ JWT RPC 정의가 내부 구현 경유·`search_path=""`·anon execute 없음·authenticated 있음·뷰어 `FORBIDDEN`·내부 함수 4개 execute 없음·직접 호출 42501 ⑨ `v1_agent_api` 함수 1개·인자 3·기본값 3·`security definer`·anon/authenticated execute·기존 액션 문자열 유지. A39 마이그레이션을 빼면 9건 모두 실패(뮤테이션). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과. **확인 안 함**: `npm run test:e2e`(로컬 Chromium 부재 — CI가 실행), 운영 DB 적용 뒤 실 에이전트(장도연)의 `reports`/`report` 호출(운영 HTTP 왕복은 DEPLOY 기록).
A23(D-085) 측정: `npx vitest run --no-file-parallelism` **41파일 570건 통과**(origin/main `8683dee` 병합 후 + A23 7건 — INTEGRATION 273 · UNIT/MOCK 297, R1 직접 호출·R2 제한 해제 후 재접속 테스트 포함). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 7파일 통과. **확인 안 함**: 호스팅 DB 미적용, 두 연결의 실제 잠금 경합.
UI-Core(D-063) 측정: `npx vitest run` **30파일 404건 통과**(Node 24.24.0, 셸 17건·레이아웃 4건 신규 포함).
UI-Pages(D-064) 측정: `npx vitest run` **31파일 414건 통과**(Node 24.24.0, `uiPages.test.tsx` 10건 신규 포함).
UI-Verify(D-065) 측정: 단위 테스트는 늘지 않았고(414건 그대로), 브라우저 스모크가 실제 Chromium에서 **4개 라우트 × 9개 해상도 + 테마 4가지 경우 × 4개 라우트 + 휴대폰 메뉴**를 확인합니다. 로컬(Node 24.24.0, Chrome for Testing 159 headless shell) 실행 **약 20초**, 통과.
UI-Compact(D-066) 측정: `npx vitest run` **32파일 421건 통과**(`compactRows.test.tsx` 6건 신규, `/memory` 1건 추가: 행에서 열기·Escape 닫기·포커스 복귀·행 교체·필터 보존·승인 해시는 상세에만 있음·보고서 시트 닫힘·이관 단위 시트 하나). 브라우저 스모크의 `checkCompact` 단계가 9개 해상도에서 PC 행 52~60px·휴대폰 행 64px 이상, 휴대폰 시트 폭 100%·높이 100dvh, PC 드로어 오른쪽 도킹·42vw 이하를 측정합니다. **확인 안 함**: 로그인 세션의 실제 데이터가 있는 관리자 화면, 실제 기기 가상 키보드·safe-area.
UI-Verify가 확인하는 것과 **확인하지 않는 것**은 나눠 적습니다. **확인함**: ① 9개 해상도에서 `/`·`/login`·`/agent`·404 라우트의 문서·본문 가로 넘침(의도적 가로 스크롤러 내부 제외) ② 900px 이하에서 하단 탭 5개(`홈·대화·업무·승인·메뉴`)가 뷰포트 안에 있고 데스크톱 901px 이상에서는 사이드바가 마운트되고 하단 탭이 숨겨지는 셸 전환 ③ 시스템 라이트/다크와 명시 `data-theme` 선택이 `color-scheme`·`--ink` 토큰·실제 `body` 배경색(휘도)에서 함께 일치하고, 데스크톱 테마 버튼 3회 누름이 `시스템→라이트→다크→시스템`으로 따라감 ④ 휴대폰 전체화면 메뉴가 19개 화면(#49 회의실 추가로 지금은 20개)을 모두 담고 검색창 포커스·배경 스크롤 잠금·ESC 닫기·트리거로 포커스 복귀 ⑤ `/agent` 단순 HTML 계약(내 상태·일반 텍스트 입력·label·비인증 3개 버튼 비활성)과 `/login` 비인증 계약(공개 설정 없음 표시·제출 비활성·label) ⑥ 전 과정 콘솔 오류·페이지 예외 0. **확인 안 함**: 실제 iOS/Android 기기의 가상 키보드·safe-area·URL 바 동작, 로그인한 세션의 관리자 화면(실DB 데이터), REAL-APP 왕복. 스모크는 `dist`를 정적 미리보기로 띄워 확인하며 서버·DB에 쓰지 않습니다.
A40(D-100) 측정: `python3 -m unittest test_keyring_items test_jdy_items` **30건 통과**(기존 keyring 24 + 신규 jdy 6). 새 테스트 `ops/dispatch/test_jdy_items.py` 6건은 ① `slots_for_day(2026-12-15)` 의 jdy **13슬롯**(10:00~22:00) 전부에 주관식 허용 문구가 들어 있음 ② "주관식이라서 보류" 문구가 사라졌음 ③ 예외 4종(AI 응답·AI 대리 제출 금지 명시·집 주소 등 수령 정보 필수·유료 구매·기부·본인 경험 인증 캡처)이 그대로 남아 있음 ④ 집 주소 폼 제출 금지 조항 그대로 ⑤ 키링 제약에 "주관식이 이유로는 접수 대상에서 빼지 않는다" 포함 ⑥ `payload_of()` 로 실리는 실제 payload 에 문구 포함. 드라이런 `slots_for_day(2026-12-15)` **131건**(변동 없음) · jdy payload **2,273B**. 증거: `ops/2026-12-15-a40/evidence/slots.txt`·`unittest.txt`. **확인 안 함**: 운영 사본(`work/aurora-seed/dispatch_recurring.py`) 반영 뒤 도래하는 첫 슬롯에서 장도연이 주관식 건을 실제 접수해 `entries.status='완료'` 로 남기는지(REAL-APP), 이미 생성된 오늘 슬롯(옛 문구).
A42(D-102) 측정: `python3 -m unittest test_keyring_items test_jdy_items` **35건 통과**(기존 30 + 신규 5), A41 머지 뒤 리베이스 상태에서 `test_mhj_items` 포함 **41건 통과**. 새 테스트 `ops/dispatch/test_jdy_items.py::JdyYoutubeEventTest` 5건은 ① `slots_for_day(2026-12-15)` 의 jdy **13슬롯**(10:00~22:00) 전부에 유튜브 문구·`@reamc9466`·`@invia_official` 이 함께 있음 ② "회원가입·로그인 필수 제외에 해당하지 않는다"가 유튜브 조항 안에 있음 ③ 유튜브 문구에는 항상 개인 계정이 함께 적힘 ④ `@invia_official` 로 응모하는 문구가 없음 ⑤ 키링 제약에 유튜브 포함 문구와 계정 2개 ⑥ `payload_of()` 로 실리는 실제 payload 에 문구 포함. 드라이런 `slots_for_day(2026-12-15)` **131건**(변동 없음) · jdy payload **2,959B**(2,273B → 2,959B). 증거: `ops/2026-12-15-a42/evidence/slots.txt`·`unittest.txt`. **확인 안 함**: 장도연 런타임의 `@reamc9466` 유튜브 로그인 연결 여부, 운영 사본(`work/aurora-seed/dispatch_recurring.py`) 반영 뒤 도래하는 첫 슬롯에서 유튜브 이벤트를 실제로 접수하는지(REAL-APP).

INTEGRATION은 `tests/integration` 6개 파일(`migrations` 342 · `agentApprovals` 30 · `passwordAdmin` 9 · `backupRestore` 4 · `a05Scheduler` 1 · `a06Reliability` 1) 387건, 나머지 37파일이 UNIT/MOCK 306건입니다(합계 43파일 693건 — A43 기준 실측).
여기의 CI·실제 Chromium 스모크·미리보기 결과는 그 PR의 Actions 기록이 원본이며, 이 문서는 실행 ID를 미리 만들지 않습니다.
CI는 저장소의 `.github/workflows/ci.yml`이 PR과 `main` push에서 lint·typecheck·test·build·비밀
스캔·스펙 해시를 실행합니다(`main` push 실행 `48747884471` 성공). 각 PR의 실행 기록은 그 PR의
Actions 탭이 원본이며, 이 문서는 실행 ID를 미리 만들어 적지 않습니다.

**P3~P8 마이그레이션은 아직 운영 프로젝트에 적용하지 않았습니다.** P4는 P3에, P5는 P4에, P6는
P4·P5에, P7은 P6에, P8은 P7의 `write_gate`·P1/P4의 태스크·기억 테이블에 의존하므로 순서를 지켜야
합니다(`docs/RUNBOOK.md` 2-2b~2-2g).

## P0 산출물과 증거

| 산출물 | 위치 | 검증 | 상태 |
|---|---|---|---|
| 최상위 명세 원문 | `MASTER_SPEC.md` (sha256 `8900b0a8…7893d`) | CI 해시 검사 | 검증됨 |
| 개발 AI 계약 | `AGENTS.md` | 리뷰 | 검증됨 |
| 결정 기록 | `docs/DECISIONS.md` | 리뷰 | 검증됨 |
| 앱 실측표 초안 | `docs/APP_CAPABILITY_MATRIX.md` | 전 항목 `not_tested` 명시 | 검증됨(초안) |
| 운영 절차 | `docs/RUNBOOK.md` | 리뷰 + 적용 절차(2-2b~2-2g) | 검증됨 |
| 출시 체크리스트 | `docs/RELEASE_CHECKLIST.md` | 리뷰 | 검증됨 |
| 정적 앱 | `src/` (`/`, `/login`, `/agent`, 15개 메뉴, `/migration`) | `npm run build`, 라우트 렌더 테스트 | UNIT_PASS |
| 상태 머신 UI 미러 | `src/domain/taskStatus.ts` | `taskStatus.test.ts` 11건 | UNIT_PASS |
| 환경 게이트(공개 키 화이트리스트) | `src/lib/env.ts` · `src/lib/envPolicy.ts` | `env.test.ts`·`envPolicy.test.ts` (음성 테스트 포함) | UNIT_PASS |
| 빌드 전 비밀키 차단 | `vite.config.ts` (`aurora-public-env-secret-guard`) | 비밀키 `.env`로 빌드 중단 확인 + 정책 단위 테스트 | UNIT_PASS |
| 빌드 산출물 비밀 스캔 | `scripts/check-dist-secrets.mjs` (`npm run scan:dist`) | `scan-dist-secrets: 7 files checked, no secret-shaped strings` (P8 빌드) | UNIT_PASS (로컬) |
| 세션 처리 | `src/features/auth/LoginPage.tsx` | `login.test.tsx` (signOut 오류·onAuthStateChange·해제) | UNIT_PASS |
| 서버 API 계층 | `src/lib/auroraApi.ts` | `auroraApi.test.ts` 14건(봉투·오류 매핑·호출 인자) | UNIT_PASS (MOCK) |
| `/agent` 실연결 | `src/features/agent/AgentPage.tsx` | `agentFlow.test.tsx`·`agentP3.test.tsx`·`agentCollaboration.test.tsx` | UNIT_PASS (MOCK) |
| DB 스키마·RLS·RPC (P1) | `supabase/migrations/20261211120000…`·`…120100…` | `tests/integration/migrations.test.ts` (PGlite 실제 PostgreSQL) | INTEGRATION_PASS · **호스팅 적용(사용자 확인)** |
| P2 마이그레이션 | `…_p2_lease_idempotency.sql` | 같은 파일 INTEGRATION 30건 | INTEGRATION_PASS · **호스팅 적용(사용자 확인)** |
| P3 마이그레이션 | `…_p3_worker_failure_bindings.sql` | INTEGRATION 21건 | INTEGRATION_PASS · 호스팅 미적용 |
| P4 마이그레이션 | `…_p4_planning_collab_verification.sql` | INTEGRATION 25건 | INTEGRATION_PASS · 호스팅 미적용 |
| P5 마이그레이션 | `…_p5_memory_learning_performance.sql` | INTEGRATION 31건 | INTEGRATION_PASS · 호스팅 미적용 |
| P6 마이그레이션 | `…_p6_admin_ops_notifications.sql` | INTEGRATION 21건 · UNIT 19건 | INTEGRATION_PASS · 호스팅 미적용 |
| P7 마이그레이션 | `…_p7_quota_retention_backup.sql` | INTEGRATION 18건 · UNIT 7건 · CLI export→verify | INTEGRATION_PASS · 호스팅 미적용 |
| P7 백업 CLI | `scripts/lib/backup-bundle.mjs`·`backup-export.mjs`·`backup-restore-verify.mjs` | AES-256-GCM·manifest SHA-256·격리 PGlite 복원 | UNIT/CLI_PASS (실데이터 아님) |
| P8 마이그레이션 | `supabase/migrations/20261212000000_p8_legacy_migration_cutover.sql` (이관 원장 3테이블, RPC 6개, 차단 사유 계산) | 같은 파일 INTEGRATION 25건 | INTEGRATION_PASS · 호스팅 미적용 |
| P8 매퍼·CLI | `scripts/lib/legacy-mapper.mjs`·`legacy-event-entries-export.mjs`·`legacy-shadow-compare.mjs` | `legacyMapper.test.ts` 16건 · 수동 실행(5행→4수집/1거절, 비교 일치 4/불일치 0 → exit 0, 불일치 1 → exit 1) | UNIT_PASS · CLI_PASS |
| P8 `/migration` 화면 | `src/features/migration/*` | `migrationPage.test.tsx` 8건(권한·차단 사유·중지 확인 필수·원복·출처 확인) | UNIT_PASS (MOCK) |
| CI | `.github/workflows/ci.yml` | `main` push 실행 `48747884471` 성공 | 검증됨 |
| 실제 앱 왕복 | — | `docs/APP_CAPABILITY_MATRIX.md` | **BLOCKED(미실측)** |
| 기존 `event-entries` 실제 전환 | — | 위 P8 경로 | **NOT_STARTED(실운영 0건)** |

## D01~D30 — 요구사항 30개 전체

| ID | 요구사항(요약) | 구현 위치 | 검증(T) | 상태 |
|---|---|---|---|---|
| D01 | 완전 자동 운영형: 기획→배정→수행→검증→보고→후속 | `tasks` 상태 머신·`v1_submit_plan`·`v1_submit_verification`·검수/취소 RPC, `/planning` | T01·T09 | PARTIAL — 라이프사이클 RPC는 INTEGRATION_PASS, 실제 AI 실행자는 0 |
| D02 | 인격 ID와 앱/계정/실행 바인딩 분리 | `entities`(kind=app/app_account/binding, lifecycle·availability), `v1_list_*_bindings` | T02·T16 | PARTIAL — 구조·상태 변경 완료, 실제 앱 등록·실측 없음 |
| D03 | 규칙 엔진 + AI 의미 판단 혼합 지휘 | 전이 트리거·한도 함수·`v1_submit_user_input`(PLAN 라우팅) | T09·T11 | PARTIAL — 규칙 강제 INTEGRATION_PASS, AI 판단 주체 미연결 |
| D04 | 능력 기반 동적 조직·주업무 보호 | 동시 실행·quota 한도(`limit.agent_concurrent_claims` 등) | T01·T02 | PARTIAL — 한도만, 능력 점수·주업무 보호 없음 |
| D05 | 다중 연결 + 대체 경로 | `entities.meta.mode`, 가용성 게이트(`binding_claim_guard`) | T21·T22 | PARTIAL — 대체 경로 실측 없음 |
| D06 | 계층형 기억(user/global/workspace/project/agent/task) | `knowledge` 확장, `v1_search_knowledge`·`v1_propose_knowledge`·`v1_resolve_knowledge`, `/memory` | T13 | INTEGRATION_PASS · UNIT_PASS (호스팅 미적용) |
| D07 | 무료 최대 활용 + 지능형 대기열 | `v1_claim_task`, quota 한도, `availability=quota_exhausted_confirmed` | T07 | PARTIAL — 확인된 소진만 차단, 리셋 시각은 미확인 유지 |
| D08 | 계층형 자율 기획(목표→계획→하위) | `v1_submit_user_input`·`v1_submit_plan`·`tasks_release_dependents` | T09·T10 | PARTIAL — DAG·예산 INTEGRATION_PASS, 실제 기획 AI 왕복 없음 |
| D09 | 위험도 기반 승인·외부 행동 통제 | `v1_decide_approval`·payload 해시/만료, `v1_prepare_effect`·`effect_keys`, `v1_emergency_stop` | T06·T24 | PARTIAL — 승인 결속·정지·효과 키 INTEGRATION_PASS, 실제 외부 실행 연결 없음 |
| D10 | 적응형 교차검증(규칙/자체/독립/반론/승인) | `v1_submit_verification`, `reports(kind=verification/rebuttal/correction)` | T12 | PARTIAL — 독립성·라운드 INTEGRATION_PASS, 다른 모델/제공사 강제 없음 |
| D11 | 비동기 병렬 실행(의존성만 대기) | `tasks.depends_on` + 개방 트리거 | T01·T18 | PARTIAL — 병렬 실행자 부하 시험 없음 |
| D12 | 분산 실행(앱 자체 + 무료 클라우드) | `/agent`·반복 지침·`v1_get_agent_session` | T21·T22 | PARTIAL — 실제 예약 실행 없음 |
| D13 | 조직 집단학습(지침 버전·검증·원복) | `learning_proposals`, `v1_submit/evaluate/rollback_learning_proposal`, `/learning` | T28 | INTEGRATION_PASS · UNIT_PASS (호스팅 미적용) |
| D14 | 핵심 테이블 6개 + JSONB | `app_private` 6개 업무 테이블 + RPC 장부 | DB 테스트 | INTEGRATION_PASS (PGlite) · P3~P8 미적용 |
| D15 | 통합 채팅 + 개별 채팅 + 대시보드 | `/chat`·`/collaboration`·`/home`, `v1_list_threads`, `/meeting-room` 좌석별 업무 관측(D-080) | T23 | PARTIAL — 인력별 1:1 스레드 자동 생성 없음 |
| D16 | 지능형 보고·알림(중복 억제) | `notifications`·`notification_candidates`·`v1_ack_notification`, `v1_briefing` | T27 | PARTIAL — 이메일/푸시 실제 전송 미연결 |
| D17 | 제로트러스트(최소 권한·격리·감사) | RLS·`revoke`·SECURITY DEFINER·`events` append-only | T14·T15 | INTEGRATION_PASS (P8 신규 3테이블 포함) |
| D18 | 완전 이식형 백업·복구 | `scripts/lib/backup-bundle.mjs`·CLI 2개, `backup_manifests`·`v1_apply_retention_policy` | T20 | PARTIAL — 실데이터 복원·정리 적용 없음 |
| D19 | AI 인력 생애주기 | `entities.lifecycle` 전이 트리거, `v1_register_app_binding`, EOS 인증 폐기 | T16 | PARTIAL — 수습 자동 평가 없음 |
| D20 | 기존 자산 보존 + 단계적 재편 | P8: `legacy_migration_batches/items/comparisons`, `v1_import_legacy_batch`·`v1_record_shadow_comparison`·`v1_set_legacy_source_verified`·`v1_approve_cutover_unit`·`v1_rollback_cutover_unit`·`v1_list_migration_batches`, `scripts/lib/legacy-mapper.mjs`, `/migration` | T26 | INTEGRATION_PASS · UNIT_PASS · CLI_PASS — **실제 event-entries 전환 0건**(호스팅 미적용·레거시 읽기·중지 미실행) |
| D21 | 웹 자율 접속 + 다중 인증(API 없이) | `/agent`, `/login`, 반복 지침(짧은 버전) | T21·T22 | PARTIAL — 실제 앱·로그인 미검증 |
| D22 | 관리자 UI + AI UI + 표준 인터페이스 | 15개 관리자 라우트 + `/agent`·`/planning`·`/learning`·`/migration`, `v1_*` 봉투, 휴대폰 우선 개편(A45·D-106) | T23 | UNIT_PASS(MOCK)·INTEGRATION_PASS |
| D23 | 적응형 분산 접속·연속 처리 | 하트비트·최대 임대·회수·다음 업무·임대 복원 | T22 | PARTIAL — 실제 앱 연속 실행 없음 |
| D24 | 다단계 업무 전달(의존성·인수인계) | `tasks.parent/root/thread`, `v1_send_message`, 정정·반론 | T09·T10 | PARTIAL — 자동 인수인계 배정 없음 |
| D25 | 원인 기반 자율 복구 | §10.2 실패 코드 분류·재시도 예산·체크포인트 보존 | T04·T17 | PARTIAL — 대체 실행자 자동 재배정 없음 |
| D26 | 적응형 통합 관제 | `/ops` `v1_get_ops_summary`, `/notifications`, `/apps` 바인딩, `/meeting-room` 좌석·선점 관측(D-080) | T27 | PARTIAL — provider 쿼터·AI 앱 내부 행동 미관측 표시 |
| D27 | 다차원 성과 최적화 | `evaluations`·`v1_record_evaluation`·`v1_list_evaluations`, `/learning` | T28 | PARTIAL — 점수 자동 재배정 없음 |
| D28 | 자율 개발 + 검증 + 안전 배포 | 브랜치·PR·CI, `release_gates`·`v1_record_release_gate` | T25 | PARTIAL — 실제 배포·원복 실행 없음 |
| D29 | 적응형 통합 워크스페이스 UI | `AppShell`(사이드바·드로어·하단 내비), 테마·즐겨찾기·위젯 설정, `/home` 행동 순서·`/chat` 휴대폰 단일 페인·`/tasks` 상태 칩·`/approvals` 검토표(D-064), `/meeting-room` 좌석·상세·등록 앱 아이콘(D-080), 주소로 여는 상세·홈 할 일·홈 화면 추가(A45·D-106) | T23 | UNIT_PASS(MOCK) — 실제 기기 확인 없음. 9개 해상도·테마·휴대폰 메뉴·셸 전환은 실제 Chromium 스모크(D-065) |
| D30 | 전수+실전+회귀 검증 | `tests/unit`·`tests/integration`, 이 문서 | T01~T30 | PARTIAL — UNIT/MOCK 303 · INTEGRATION 302 · 합계 605 · **REAL-APP 0** |

P6 모바일 후속(D-074, D15·D29/T23). `HomePage`의 긴급 수치·위젯 상세, `PageHeader`의 접이식 안내, `ChatPage`의 새 요청 진입을 `uiPages.test.tsx`에서 검증했다(UNIT/MOCK 3건 추가). `scripts/browser-smoke.mjs`는 모바일 분기 6개 폭에서 홈 바로가기 크기와 대화 이동·화면 안내 펼치기를 확인한다. 관리자 화면은 로컬 모의 응답으로 Chromium·WebKit에서 확인했다. 실기기 검증은 남아 있다.

P6 회의실(D-080, D15·D26·D29/T23). `src/features/meeting/`에서 A11·A14 인력 관측과 A15 업무 목록을 ID로 연결한다. 조회 실패·임대 만료·단순 배정을 구분하며, 모바일에서 좌석과 상세 사이를 이동할 수 있다. UNIT/MOCK 근거는 `meetingRoom.test.ts`·`uiPages.test.tsx`다. INTEGRATION은 `migrations.test.ts`에서 전체 마이그레이션을 적용하고 관리자 RPC로 읽은 실제 선점 1건과 배정 1건을 각 좌석에 연결한다. 브라우저 라우트와 메뉴 근거는 `scripts/browser-smoke.mjs`다.

P6 회의실 앱 아이콘(D-080 후속). 관리자 바인딩 조회로 피클·키링·부이·뮤즈·큐를 좌석에 연결한다. meetingRoom.test.ts에서 등록명·중복·종료·오류를 검증하고, uiPages.test.tsx와 migrations.test.ts에서 화면 및 RPC 간 인력 ID 연결을 확인한다.

P6 모바일 가독성(D-081, §12.1). 대화 헤더·답장 폼, 인력 상세·설정 비밀번호 폼, 계획·반복 일정 입력, 공통 동작 버튼의 줄바꿈과 간격을 조정했다. `uiPages.test.tsx`는 초안 복원과 서로 다른 업무 제목의 보존을 검사한다. `scripts/browser-smoke.mjs`는 모의 관리자 대화와 인력 상세를 열어 320~1920px에서 텍스트 줄 수·버튼 간격을 측정한다.

## A02 후속 구현 (검증 전)

#11: 서버 next claim, 명시 능력 필터, 공유 계정/그룹 잠금 및 초기 순위. 실제 다중 연결 11/100 부하, workspace membership, 검증자 역할·고위험 자격, A06 성과 환류·주업무 보호 미완. CI 전 IMPLEMENTED_UNTESTED.

## T01~T30 — 테스트 시나리오 매핑

| ID | 시나리오(§15) | 검증 위치 | 상태 |
|---|---|---|---|
| T01 | 11개 동시 선점·100개 모의 실행자 부하 | `migrations.test.ts` 동시 선점·임대 1건 | PARTIAL — 11개 실제 동시 실행 아님, 부하 측정 없음 |
| T02 | 한 계정 quota group 동시 요청 | `migrations.test.ts` quota·동시 실행 한도 | INTEGRATION_PASS |
| T03 | 결과 제출 네트워크 재시도 | `migrations.test.ts` request_id 재전송 1회 효과, `phoneFlow.test.tsx` 대화를 나갔다 와서 다시 보내도 같은 요청 ID | INTEGRATION_PASS |
| T04 | 임대 만료·늦은 결과 | `migrations.test.ts` 회수·늦은 제출 거절 | INTEGRATION_PASS |
| T05 | 외부 게시 성공 직후 연결 끊김 | `v1_prepare_effect`·`v1_commit_effect_receipt`·EFFECT_UNKNOWN | PARTIAL — 실제 게시 실패 재현 없음 |
| T06 | 승인 변경/만료/다른 payload | `migrations.test.ts` payload 해시·만료, `a45Flow.test.ts` 기한 다시 시작·만료 뒤 반려, `phoneFlow.test.tsx` 화면 해시 전송·바뀐 결과를 읽기 전 승인 잠금 | INTEGRATION_PASS |
| T07 | 한도 unknown/confirmed/reset | `migrations.test.ts` quota 관측·차단 | INTEGRATION_PASS (실제 provider 값 아님) |
| T08 | 로그인 실패/앱 미접속 | `/agent` 실패 보고·`NO_CONTACT` 분류 | PARTIAL — 실제 앱 미접속 재현 없음 |
| T09 | 기존에 없는 주제(PLAN→DAG→검증→보고) | `migrations.test.ts` 자유 텍스트→PLAN DAG | PARTIAL — 실행자 없이 DAG 등록까지만 |
| T10 | 순환 의존/깊이/총량 초과 | `migrations.test.ts` 순환·깊이·12개·root 40 거절 | INTEGRATION_PASS |
| T11 | 이명박 미가용 시 대체 기획자 | — | NOT_STARTED |
| T12 | 검증자 분리·이견 보존 | `migrations.test.ts` 자체 검증 거절·반론·정정 | INTEGRATION_PASS |
| T13 | 상충·만료 기억 | `migrations.test.ts` disputed+VERIFY·버전 원복, `memoryPage.test.tsx` 이름이 같은 다른 기억의 버전 숨김 | INTEGRATION_PASS |
| T14 | IDOR/RLS/권한 상승 | `migrations.test.ts` P1~P8 권한 경계(anon 42501·뷰어/에이전트 FORBIDDEN·헬퍼 비공개) | INTEGRATION_PASS |
| T15 | 프롬프트 인젝션·악성 HTML | 외부 자료 비신뢰 처리·비밀 모양 거절(`looks_like_secret`) | PARTIAL — 자동 XSS 스캔 없음 |
| T16 | EOS 및 신규 앱 | `migrations.test.ts` 생애주기·EOS 인증 폐기 | INTEGRATION_PASS |
| T17 | DB/네트워크 장애 | 실패 코드·부분 결과·체크포인트 | PARTIAL — 장애 주입 시험 없음 |
| T18 | Cron 중복 tick·놓친 일정 | `idempotency_key`·schedule RPC | PARTIAL — Cron 등록 기록 없음(RUNBOOK 2-3·2-9) |
| T19 | 무료 한도 근접·요금 변경 | `migrations.test.ts` 단계·보호 모드·게이트·유료 전환 0 | INTEGRATION_PASS (실제 Dashboard 값 아님) |
| T20 | 암호화 backup→격리 복원 | `backupRestore.test.ts`(UNIT/INTEGRATION)·`v1_apply_retention_policy` 게이트 | INTEGRATION_PASS · CLI_PASS (실데이터 아님) |
| T21 | 실제 앱 예약→로그인→claim→submit | — | **BLOCKED(미실측)** |
| T22 | 저성능 앱 텍스트 폼·연속 처리 | `/agent` 폼·MOCK | UNIT_PASS(MOCK) · 실제 앱 없음 |
| T23 | UI 전체 메뉴·모바일·빈/오류 | `adminPages.test.tsx`·`adminShell.test.tsx`·`migrationPage.test.tsx`·`uiPages.test.tsx`·`phoneFlow.test.tsx`, `scripts/browser-smoke.mjs` | UNIT_PASS(MOCK) — 실제 기기 없음. 실제 Chromium 스모크가 4라우트×9해상도(320×568~1920×1080) 가로 넘침·라이트/다크 팔레트·900/901 셸 전환·휴대폰 메뉴(21화면 — #49 회의실·A34 `/notices` 포함)·콘솔 오류 0을 확인(D-065). iOS/Android 실제 키보드·safe-area는 미확인 |
| T24 | 긴급 정지·권한 회수 | `migrations.test.ts` 정지 중 claim·효과 준비 차단 | INTEGRATION_PASS |
| T25 | 코드 변경/PR/CI/원복 | 브랜치·PR·CI, `release_gates` | PARTIAL — 실제 배포·원복 실행 없음 |
| T26 | 기존 업무 전환 | `migrations.test.ts` P8 25건(읽기 전용 수집·멱등 재수집·비교 기록·미확인 시 차단·중복 승인 0·원복·권한), `legacyMapper.test.ts` 16건, CLI 수동 실행 | INTEGRATION_PASS · UNIT_PASS · CLI_PASS — **SNS·응모 실제 전환 0건** |
| T27 | 알림 중복/브리핑/관측 지연 | `migrations.test.ts` fingerprint·쿨다운·SQL 브리핑, `a45Flow.test.ts` 해결된 알림 정리·재알림 | INTEGRATION_PASS (실제 전송 아님) |
| T28 | 지표·학습·자기 개선 | `migrations.test.ts` 미측정·동결·회귀 원복 | INTEGRATION_PASS |
| T29 | 보안·백업·배정 정책 변경 | admin 전용 RPC·정책 버전·감사 | INTEGRATION_PASS |
| T30 | 전체 30개 요구사항 회귀 | 이 문서의 D01~D30 표 + `npm run test` 전체 375건 | PARTIAL — 추적표 완성, REAL-APP·운영 적용 미완 |

## A03 후속 구현 (검증 전)

#12: canonical objective/능력 표시, 현재 임대의 한정된 기억·선행 결과 RPC/HTML 카드. 프로젝트/워크스페이스 membership 및 전체 정책 맥락은 A07/A04와 연결 필요. CI/실측 전 IMPLEMENTED_UNTESTED.

## 무엇이 아직 “완료”가 아닌가

1. **실제 외부 AI 앱 왕복(REAL-APP) 0건.** T21·T22와 D12·D21은 화면·RPC·모의 테스트까지만
   검증되었습니다. 실제 앱의 예약 실행·로그인·폼 제출 기록이 생기기 전에는 `REAL_APP_VERIFIED`가
   아닙니다.
2. **P3~P8 마이그레이션은 운영 프로젝트에 적용되지 않았습니다.** P1·P2만 사용자 확인으로 적용되어
   있고, 그 밖의 화면은 적용 전까지 `SCHEMA_NOT_DEPLOYED`를 표시합니다.
3. **기존 `event-entries` 실제 전환 0건.** P8은 원장·수집·비교·단위 전환/원복 경로를 만들고
   INTEGRATION으로 검증했지만, 실제 레거시 표를 읽어 수집하거나 레거시 예약을 멈추고 전환한 기록은
   없습니다. 레거시 운영은 지금도 그대로입니다(D-006).
4. **비용·한도 실측.** Supabase 대시보드의 실제 사용량, 앱별 무료 한도는 서버에서 조회할 수 없어
   `unconfirmed`로 표시합니다. 유료 전환은 0건이며 자동 결제 경로가 없습니다.
5. **UI는 브라우저 스모크까지입니다.** 실제 Chromium이 9개 해상도·두 팔레트·휴대폰 메뉴·공개 라우트의
   비인증 계약을 확인하지만, ① 실제 iOS/Android 기기의 가상 키보드·safe-area·URL 바 ② 로그인한 세션의
   관리자 화면(실DB 데이터가 있는 상태) ③ REAL-APP 왕복은 확인하지 않습니다. 스모크는 `dist`를 정적
   미리보기로 띄울 뿐 서버·DB에 쓰지 않으므로, 이 문서에서 UI를 `REAL_APP_VERIFIED`로 올리지 않습니다.

## 갱신 규칙

- 상태를 올릴 때는 **증거**를 같은 행에 적습니다(테스트 파일·건수, CI 실행 ID, CLI 출력, 관측 시각).
- `REAL_APP_VERIFIED`는 실제 앱 실행 기록이 있을 때만. UI 배포만으로는 올리지 않습니다.
- INTEGRATION은 실제 PostgreSQL 엔진(PGlite)에 마이그레이션을 적용한 경우만. 호스팅 프로젝트 적용
  뒤의 확인은 별도 증거(적용 시각·`select` 결과)로 남깁니다.
- 요구사항 해석이 바뀌면 `docs/DECISIONS.md`에 새 항목을 추가하고 이 표의 “구현 위치”를 고칩니다.
- 새 단계(PR)를 올릴 때마다 ① 단계 이력 표 ② D 표의 해당 행 ③ T 표의 해당 시나리오 ④ 합계 건수를
  함께 고칩니다. 합계를 코드보다 먼저 적지 않습니다.

### A13 후속 구현

- A13(#41): 기본 임대 간격 60분. 새 마이그레이션 `20261213040000_lease_interval_60.sql`이 `app_private.lease_interval_minutes`만 교체한다(기본 60, `meta.limits`·활성 정책 우선순위 그대로, 1~100 clamp). `npx vitest run --no-file-parallelism` **32파일 431건 통과**(INTEGRATION 210 + UNIT/MOCK 221), lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **호스팅 Supabase 미적용**이라 실제 사이트는 아직 20분(INTEGRATION_PASS). 유효 임대 상한은 기존 clamp 때문에 100분이다.

### A14 후속 구현

- A14(이 PR): A11의 남은 결함 수정. 새 마이그레이션 `20261213050000_a14_last_seen_heartbeat_actor.sql`이 `app_private.agent_last_seen`을 교체해 하트비트 근거를 `actor=실행자`인 `task.heartbeat` 이벤트만으로 좁혔다(`tasks.last_heartbeat_at` 기준 제거 — 관리자 대리 연장과 구분 불가). `npx vitest run --no-file-parallelism` — **A11 기준 브랜치 단독 실행 시 32파일 429건 통과**(INTEGRATION 208 + UNIT/MOCK 221), **origin/main(A12·A13·D-069~D-073) 병합 후 전체 32파일 439건 통과**(INTEGRATION 218 = migrations 213 + a05Scheduler 1 + a06Reliability 1 + backupRestore 3, UNIT/MOCK 221). 429는 병합 전 측정치이고 당시 합계(439)는 병합 후 값이다. lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **호스팅 Supabase 미적용**(INTEGRATION_PASS). 대가: 하트비트 이벤트가 보존 정책으로 지워지면 그 기록도 사라진다(추정으로 채우지 않음).

### A11 후속 구현

- A11(이 PR): `/agents` 최근 접속 시간. 새 마이그레이션 `20261213010000_a11_agent_last_seen.sql`이 `app_private.agent_last_seen`·`last_seen_source_definitions`와 `v1_list_agents`·`v1_get_agent_detail` 확장을 담고, 화면(`AgentsPage`)·타입(`AgentSummary`·`AgentDetailData`)이 새 필드를 쓴다. 잡스·Codex 리뷰 지적을 반영해(D-068) ① 하트비트는 `claimed_by`+`heartbeat_count > 0`만(선점 초기값·관리자 대신 선점 제외) ② `login`은 `entities.last_contact_at` 대신 실행자 본인의 `binding.availability_observed` 이벤트만 ③ 두 RPC의 `search_path`를 `''`로 고정했다. `npx vitest run --no-file-parallelism` **A11 단독 32파일 428건 통과 · A12 병합 후 전체 32파일 431건 통과**, `npm run lint`(오류 0, 기존 경고 2) · `npm run typecheck` · `npm run build` · `npm run scan:dist` 통과. **호스팅 Supabase 프로젝트에는 이 마이그레이션을 적용하지 않았으므로** 실제 운영 DB의 `/agents` 화면과 REAL-APP 왕복은 미검증(INTEGRATION_PASS · UNIT_PASS). 마이그레이션 적용 전 서버에서는 새 필드가 없어 화면이 '최근 접속 없음'으로 표시된다.

### A12 후속 구현

- A12(이 PR): 웹 자유 입력(PLAN) 업무의 총괄 고정 배정. 마이그레이션 `20261213020000_a12_plan_owner_routing.sql`(함수 `plan_owner_agent`·`submit_user_input_impl` 교체, 트리거 `tasks_keep_plan_owner` 추가, 기존 파일 미수정). `npx vitest run --no-file-parallelism` **A12 단독 32파일 424건 통과 · A11 병합 후 전체 32파일 431건 통과**, lint 오류 0(기존 경고 2)·typecheck·build·scan:dist 통과. **호스팅 Supabase 미적용**이라 실제 `lmb@pickle.com`·`jhd@vooy.com` 토큰 조회는 미검증(INTEGRATION_PASS). lmb `meta.capabilities`에 `orchestrate`가 없으면 PLAN이 대기 상태로 남는다.
- A12 리뷰 반영(D-072, PR #40 Codex P1 2건): ① 임대 회수·실패 재시도 경로가 `assigned_to=claimed_by`를 null로 되돌려 총괄 고정 배정이 사라지던 문제를 트리거 `tasks_keep_plan_owner`로 보존 ② `submit_user_input_impl`의 `search_path`를 `public`→`''`로 고정(AGENTS.md §4). 수정 전 두 시나리오 테스트가 `assigned_to = null`로 실패하고 수정 후 통과함을 확인. 전체 `npx vitest run --no-file-parallelism` **32파일 434건 통과**(A12 6건), lint 오류 0·typecheck·build·scan:dist 통과. 여전히 호스팅 DB 미적용.


### A17 후속 구현

- A17(이 PR): `/agent` 확인 시각 입력. `input type="datetime-local"`에 키보드·자동화 입력이 들어가지 않는 것을 실제 브라우저에서 재현(2026-12-13 13:40 KST)하고, 공용 `ObservedAtField`(텍스트 입력 + ‘지금’ 버튼)와 `normalizeObservedAt`으로 바꿨다. 서버 `observedAt` 형식·`v1_submit_task_result` 계약은 그대로다. `npx vitest run --no-file-parallelism` **38파일 509건 통과**(A15·A16 병합 후 · INTEGRATION 238 + UNIT/MOCK 271), lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **실기기·REAL-APP 미검증**. 기획 화면 마감(`PlanSubmitCard`의 `datetime-local`)은 범위 밖으로 남겨 두었다.
### A16 후속 구현

- A16(이 PR): 관리자 화면의 비밀번호 관리(결정 D-076). ① `/settings`의 '내 비밀번호 변경' 카드는 `AdminGate` 밖에 있어 admin·agent·viewer 모두 **자기** 비밀번호를 `supabase.auth.updateUser({ password })`로 바꾼다. ② `/agents` 상세의 관리자 전용 '계정 비밀번호' 폼은 Edge Function `admin-update-password`(`supabase/functions/admin-update-password`)를 호출하고, 함수가 호출자 JWT를 GoTrue로 검증한 뒤 service_role로 `public.v1_admin_authorize_password_target`·`public.v1_record_entity_password_change`(새 마이그레이션 `20261213070000_a16_admin_password_provisioning.sql`)를 호출한다. 판정은 ① 호출자 `role='admin'` ② 대상 `kind='agent'` ③ 대상 `auth_user_id` 연결 여부이며, 그 외는 `FORBIDDEN`/`TARGET_*`로 거절한다. 두 RPC는 public/anon/authenticated에서 execute를 회수하고 service_role에만 준다 — 브라우저·agent 세션의 직접 호출은 실행 권한이 없거나 403이다. 감사 이벤트 `entity.password_change`에는 `{outcome, via, actorRole, targetKind}`만 넣고 비밀번호·이메일은 넣지 않는다(D-075).
- 검증: main(A13·A14·모바일 홈·A15) 병합 후 `npx vitest run --no-file-parallelism` **36파일 500건 통과**(INTEGRATION 238 · UNIT/MOCK 262, A16 자체 신규 INTEGRATION 9건·UNIT 33건), lint 오류 0(기존 경고 2)·typecheck·build·scan:dist 통과. **호스팅 Supabase 미적용·Edge Function 미배포**이므로 운영 화면과 실제 Auth 변경은 미검증이고, 실제 계정 비밀번호를 바꿔 재로그인하는 REAL-APP 확인은 하지 않았다(관리자 자격·전용 테스트 계정 없음, 실사용 계정 변경은 제약 밖). 배포 순서는 `docs/RUNBOOK.md` 2-2h.
- main 병합 조정(A15·모바일 홈 반영): A15가 `OperatorState`에 `canReadOperations`를 추가해 `tests/unit/passwordUi.test.tsx`의 `operatorWith` fixture에 필드를 보충했다(타입체크 복구, 테스트 동작 변화 없음). A16 결정 번호는 #43 모바일 홈(D-074)·A15(D-075)와 겹치지 않게 **D-076**으로 두었다.
- R1 리뷰 반영(PR #45): ① 감사 이벤트 기록 실패를 조용히 무시하지 않는다 — 성공·실패 응답 모두 `audit`(`recorded`/`failed`)을 싣고, 실패 시 서버 로그(`log` 주입 가능, 기본 `console.error`)와 경고 문구로 알린다. 비밀번호는 이미 바뀐 뒤라 성공을 실패로 뒤집지 않는다(감사 공백만 숨기지 않음). ② `passwordPolicy.mapPasswordUpdateError`에서 rate-limit 분기를 일반 `password` 분기보다 앞으로 옮겨, "Password rate limit exceeded" 같은 오류를 정책 오류가 아니라 재시도 안내로 분류한다. ③ `/agents` 비밀번호 폼이 `updateAgentPassword` 예외(네트워크 등)를 잡아 오류로 표시하고, 감사 실패 경고를 성공 안내와 함께 보여 준다.


### A18 후속 구현

- A18(이 PR): `/agent` 업무 payload 표시. `slice(0, 200)`을 없애고 `TaskPayloadCard`·`payloadReviewEntries`로 리뷰를 풀별 본문 전문(4,500자+)으로 보여 주고 JSON 전체·리뷰·payload 복사를 제공, 업무 Markdown 사본에 `## 리뷰` 절 추가. 저장소 안에서는 `payload.reviews` 절단 지점이 없음을 확인(저장 128KiB 상한·`task_json` 원본 반환), 4,000자 상한은 저장소 밖 수집 단계로 판단. `npx vitest run --no-file-parallelism` **39파일 514건 통과**(A17 병합 후 · INTEGRATION 238 + UNIT/MOCK 276), lint 0오류·typecheck·build·scan:dist 통과. **외부 앱 수집 한계·실기기 미검증**.

### A19 후속 구현

- A19(이 PR): 쓰기 응답 마스킹. `app_private.viewer_is_agent()` + `task_json`·`task_brief_json`의 payload 마스킹, `v1_claim_task`의 agent 수령 거절(`NOT_FOUND`), `v1_claim_next_task` 후보 제외. `npx vitest run --no-file-parallelism` **39파일 522건 통과**(A18 병합 후 · INTEGRATION 246 + UNIT/MOCK 276, A19 8건 신규), lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **호스팅 Supabase 미적용**(INTEGRATION_PASS).

### A20 후속 구현

- A20 R2(이 PR): 세션 로딩 전 클릭 경합에서도 저장된 세션의 계정 id를 `getSession()`으로 확인해 초안을 지운다. 회귀 1건 추가(UNIT 11건).
- A20 R1(이 PR, `470a0c0`): 순서① 로그아웃 성공 뒤 이 계정의 로컬 초안을 `clearDraftsForUser`로 지우고(실패 시 유지), ② 헤더·설정 두 버튼이 함께 있어도 모듈 수준 가드로 `signOut` 1회. 회귀 3건 추가.
- A20(이 PR): 로그아웃 버튼. 공용 `LogoutButton`(`src/components/LogoutButton.tsx`)을 상단 헤더 `topbar-right`(데스크톱·모바일 공통)와 `/settings` '계정·인증' 카드에 두고, `useOperator().signOut()` 1회 → `/login` 이동. `useOperator.signOut` 은 auth 오류를 더 이상 삼키지 않고 던지며(공개 시그니처 동일), 버튼은 진행 중 비활성(`aria-busy`)·ref 가드로 중복 호출을 막고 실패는 `role="alert"` 문구로 보여 준다(세션 유지). 기존 '로그인 화면' 링크·LoginPage/AgentPage 로그아웃 경로는 그대로. `npx vitest run --no-file-parallelism` **40파일 521건 통과**(UNIT 7건 신규). **실기기 미검증**.

### A22 후속 구현

- A22(이 PR): A19 마스킹의 잔여 우회 2건 차단. `app_private.idempotency_begin`이 재생 응답을 돌려주기 전에 현재 제한 상태를 재판정해 agent에게 `data.task.payload`·`data.tasks[].payload`를 가리고(`mask_replayed_task_payload`·`mask_replay_task_json`), `app_private.claim_task_impl`이 `for update` 직후 제한 여부를 재검사해 비관리자면 `NOT_FOUND`로 거절한다(A19 선행 검사 유지). A22 제외 상태에서 두 우회를 재현했고(heartbeat 재생이 `constraints:['사전 민감 제약']`를 반환, `claim_task_impl` 직접 호출이 restricted 일감을 `claimed`로 수령), A22 적용 뒤 INTEGRATION 7건으로 고정했다. `npx vitest run --no-file-parallelism` **39파일 529건 통과**(INTEGRATION 253 + UNIT/MOCK 276), lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과. **호스팅 Supabase 미적용**(INTEGRATION_PASS).


### A01 후속 구현 (검증 전)

- #10: PLAN 전용 HTML 폼, 일반 PLAN/VERIFY 제출 차단, 노드 메타데이터 보존 신규 migration. UNIT/INTEGRATION 추가; CI 및 실제 웹 검증 전에는 IMPLEMENTED_UNTESTED. D01/D08/D21/D22/D24/T09/T10/T21의 기존 미검증 상태 유지.
