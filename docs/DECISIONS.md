# DECISIONS — 설계·구현 결정 기록

기존 기록은 지우지 않고 새 항목을 추가합니다. 각 항목은 **이유 / 영향 / 검증 방법 / 승인 상태**를 가집니다.
`MASTER_SPEC.md`가 상위 기준이며, 여기 기록은 그 문서를 이 저장소에서 어떻게 구현했는지를 남깁니다.

상태 어휘: `승인됨(사용자)` · `구현 결정(위임 범위)` · `제안` · `보류`

---

## D-001 프로젝트명과 저장소

- **결정**: 제품명 `AURORA`(오로라), Private 저장소 `bredcode/aurora`, 기본 브랜치 `main`.
- **이유**: 사용자 합의. “Intelligence in motion.” 디자인 브리프(2026-12-11).
- **영향**: 모든 문서·앱 제목·패키지명이 `aurora`.
- **검증**: `gh repo view bredcode/aurora` → `visibility: PRIVATE`.
- **상태**: 승인됨(사용자)

## D-002 중앙 DB

- **결정**: Supabase Free 프로젝트 `aurora`, 서울 리전, project ref `qhfkxytjtckkhchelwjl`. 무료 프로젝트 1개 우선.
- **이유**: 사용자 합의. 무료 한도(프로젝트 2개, DB 500MB) 안에서 운영.
- **영향**: 프론트 설정은 URL + publishable key만. 마이그레이션은 P1에서 이 프로젝트에 **승인 후** 적용.
- **검증**: `.env.example`의 ref 표기, P1에서 `select current_database()`·리전 확인.
- **상태**: 승인됨(사용자)

## D-003 호스팅

- **결정**: Cloudflare Pages 무료 정적 호스팅을 기본 후보로 한다. GitHub Pages는 상업 이용 제한 정책을 확인한 뒤에만.
- **이유**: MASTER_SPEC §2.1. 인비아 연계 내부 관리 사이트의 상업성 판단이 불명확하므로 정책 리스크가 낮은 쪽을 기본값으로 둠.
- **영향**: `npm run build` → `dist/`, SPA 딥링크는 `public/_redirects`. 도메인 구입 없음.
- **검증**: 배포 후 `/`, `/login`, `/agent` 직접 새로고침 200 확인.
- **상태**: 승인됨(사용자 후보) · 실제 배포는 미실행(사용자 승인 필요)

## D-004 데이터 모델

- **결정**: 핵심 6개 업무 테이블 `entities`, `tasks`, `knowledge`, `reports`, `events`, `policies` 채택(D14).
- **이유**: 사용자 합의. 테이블 수 제한(2개)은 무료 정책이 아니며, 핵심 구조 컬럼 + JSONB 동적 정보로 분리.
- **영향**: P1 마이그레이션 6개 + 인덱스·제약·RLS. 업무 큐는 `tasks` 행 잠금 + `FOR UPDATE SKIP LOCKED`.
- **검증**: P1 DB 테스트(권한·상태 전이·동시성), T01·T02·T14.
- **상태**: 승인됨(사용자)

## D-005 외부 AI 연동 방식

- **결정**: 외부 AI 앱(피클·GPT·Gemini 등)은 각 앱의 **자체 예약 + 웹 로그인**으로 `/agent`에 접속해 Pull/Claim/Submit. AI API·자동 기동 없이 동작해야 한다.
- **이유**: MASTER_SPEC §2.2, D21·D22. 무료 범위 유지.
- **영향**: `/agent`는 텍스트·버튼만으로 완결. JSON 미지원 앱용 필드 제공. 웹사이트는 AI가 아니며, 의미 판단은 PLAN 작업으로 위임.
- **검증**: T21·T22 REAL-APP 실측(앱별 예약 → 접속 → claim → submit 2회차).
- **상태**: 승인됨(사용자) · 실측 전

## D-006 기존 `event-entries` 이관

- **결정**: 기존 응모 테이블 `event-entries`(프로젝트 `wuvjqqthyyprblowumtx`)는 **중단 없이** P8 또는 검증된 단계적 이관으로 옮긴다. 이관 전까지 기존 운영(장도연·머스크)을 유지한다.
- **이유**: 사용자 합의. 이관 중 응모 누락·중복 금지.
- **영향**: 읽기 전용 수집 → 출처 표시 → shadow run → 업무별 전환 승인 → 중복 실행 방지 → 원복 절차(§14.2).
- **검증**: T26. 이관 전후 행 수·멱등 키·중복 실행 0건.
- **상태**: 승인됨(사용자) · P8 이전 미착수

## D-007 브랜치 전략

- **결정**: `main`은 초기 README 1개 커밋으로 시작하고, P0 구조·문서·앱·CI는 `feat/p0-bootstrap` 브랜치의 PR로 검토받는다.
- **이유**: 사용자가 되돌리기 어려운 머지를 직접 검토. PR 본문에 “머지 금지” 문구는 쓰지 않는다(사용자 지시, 12-03).
- **영향**: 이후 단계도 단계별 브랜치 + PR. 머지·배포는 사용자.
- **검증**: PR 상태와 CI 결과.
- **상태**: 승인됨(사용자)

## D-008 프론트 스택: Tailwind 대신 CSS variables

- **결정**: Vite 6 + React 18 + TypeScript 5.6, 스타일은 `src/styles/tokens.css`의 CSS variables + 전역 클래스.
- **이유**: MASTER_SPEC은 “Tailwind 또는 가벼운 CSS”를 허용. 디자인 브리프의 5색 팔레트를 그대로 토큰화하면 되고, PostCSS/Tailwind 의존과 설정 표면이 줄어 P0 검증이 단순해진다. 다크 모드·반응형도 토큰 교체로 처리.
- **영향**: 유틸리티 클래스는 없음. P6에서 화면이 많아져 필요하면 그때 Tailwind 도입을 별도 결정으로 남긴다(기존 클래스와 병존 가능).
- **검증**: `npm run build` 결과 CSS 10.5kB(gzip 3.0kB), 900px 이하 레이아웃 확인.
- **상태**: 구현 결정(위임 범위)

## D-009 라우팅

- **결정**: `react-router-dom` BrowserRouter(`/`, `/login`, `/agent`) + 정적 호스트 SPA fallback(`public/_redirects`).
- **이유**: 외부 AI 앱이 `/agent` 같은 깨끗한 URL을 복사해 쓰는 편이 안전하고, 해시 라우터는 앱별 프롬프트에 `#`이 섞여 오해를 만든다.
- **영향**: 호스트는 딥링크 fallback이 필수. GitHub Pages는 404.html 우회가 필요하므로 Cloudflare Pages를 우선.
- **검증**: 배포 후 딥링크 새로고침 테스트(출시 체크리스트).
- **상태**: 구현 결정(위임 범위)

## D-010 Node 버전 고정

- **결정**: Node **24 LTS(Krypton) `24.24.0`** — `.nvmrc` `24.24.0`, `engines.node >=24.0.0`, CI(로컬 사본) `node-version: 24.24.0`.
- **이유**: 로컬 검증 환경과 CI를 일치시켜 “내 컴퓨터에선 됨”을 없앤다. 20.18.1은 EOL 계열이었고(Node.js EOL 표), Vite 6·Vitest 3 모두 Node 24를 지원한다.
- **영향**: Node 업그레이드는 별도 PR + CI 매트릭스 변경. 개발자는 `nvm use`(24.24.0)가 필요.
- **검증**: 2026-12-11 Node v24.24.0에서 `npm ci`(클린) 후 `lint` · `typecheck` · `test` · `build` 전부 통과 — 실측 근거는 D-017.
- **상태**: 구현 결정(위임 범위)
- **이력**: 20.18.1 → 24.24.0 (2026-12-11, PR #1 리뷰 3 반영)

## D-011 테스트 도구

- **결정**: Vitest 3 + jsdom + Testing Library. E2E(Playwright)는 P1.
- **이유**: MASTER_SPEC §15가 무료 도구 선택을 허용. P0에서는 순수 로직·렌더·접근성 계약을 단위로 고정.
- **영향**: `npm run test` 44건(6 파일). `npm run test:e2e`는 현재 **의도적으로 실패**(미구성 사실을 숨기지 않음).
- **검증**: `npm run test` 출력.
- **상태**: 구현 결정(위임 범위)

## D-012 인증 경계

- **결정**: 공개 회원가입 비활성, 관리자 초대 방식. 관리자 세션과 에이전트 실행 신원 분리(P2 바인딩).
- **이유**: MASTER_SPEC §11.
- **영향**: `/login`은 이메일·비밀번호 로그인만. 관리자 Auth 계정 생성은 사용자가 Supabase Dashboard에서 수행.
- **검증**: P1에서 signup 차단·RLS·IDOR 테스트(T14).
- **상태**: 승인됨(MASTER_SPEC) · 구현은 P1

## D-013 CI

- **결정**: PR과 `main` push에서 `npm ci → lint → typecheck → test → build`, 이어서 빌드 산출물 비밀 문자열 스캔과 `MASTER_SPEC.md` 무결성 해시 확인.
- **이유**: 테스트 실패를 우회하지 못하게 하고, 스펙 원문 변조·비밀 유입을 PR 단계에서 막는다.
- **영향**: 스펙을 바꾸려면 사용자 승인 + 해시 갱신이 같은 PR에 필요.
- **검증**: Actions 실행 로그.
- **상태**: 구현 결정(위임 범위) · **현재 BLOCKED 해소**: 2026-12-11 사용자가 `main`에 `.github/workflows/ci.yml`을 추가해 Actions가 동작한다(`48747884471` 성공). 경과는 D-024.

## D-014 개발/테스트 서버 호스트
- **결정**: `server.host`·`preview.host`를 `127.0.0.1`로 고정.
- **이유**: `/etc/hosts`가 없는 최소 컨테이너에서 `localhost` DNS 조회가 실패해 Vitest가 시작 단계에서 죽었다(실측). IP 고정으로 환경 의존을 제거.
- **영향**: 로컬 접속 주소 `http://127.0.0.1:5173`. 원격 접속이 필요한 경우 별도 설정.
- **검증**: `npm run test` 6 파일 44건 통과.
- **상태**: 구현 결정(위임 범위)

## D-015 P0 검증 순서 (부트스트랩 → smoke → 실앱 왕복)

- **결정**: PR #1(`feat/p0-bootstrap`)은 **P0 부트스트랩(스캐폴딩) 범위로만** 둔다. P0 게이트는 후속 **P0 smoke PR**에서 ① 최소 Auth + 권한 제한된 테스트 task의 claim / submit / DB 저장 구현 → ② 실제 AI 앱 1개 예약 → 접속 → claim → submit 왕복 → ③ 같은 앱 2회차 연속 실행 순서로 닫는다. P1(6개 테이블·RLS·RPC) 일부는 병렬 허용.
- **이유**: PR #1 리뷰 2. MASTER_SPEC §15의 P0 최소 실앱 왕복 기준과 P0 셸이 “P1~P3까지 미룸”으로 모순되는 지점을 순서로 고정한다. PR #1을 P0 완료나 제품 동작 완료로 표시하지 않는다.
- **영향**: `/agent`의 서버 버튼은 smoke PR 전까지 비활성 + 사유 표시 유지. 홈·문서의 “다음 단계”는 이 순서를 따른다.
- **검증**: `docs/RELEASE_CHECKLIST.md` P0 항목 순서, `docs/TRACEABILITY.md` P0 행.
- **상태**: 구현 결정(위임 범위) · 리뷰 2 반영

## D-016 외부 AI 실행 방식 — 공통 웹 UI (API/MCP 호출 없음)

- **결정**: AURORA는 외부 AI(피클·GPT·Gemini 등)를 API/MCP/원격 실행 서버로 호출하거나 실행하지 않는다. 각 AI가 자기 환경에서 일반 웹사이트처럼 `/login`으로 인증하고 `/agent`에서 업무를 조회(Pull)·가져오기(Claim)·제출(Submit)하는 **공통 웹 UI**가 기본이다. 앱별 전용 어댑터·사용량 API·상시 PC는 개발 필수가 아니다. Playwright는 이 사이트의 E2E 테스트 도구로만 쓰며 외부 앱 제어 수단이 아니다. **V2는 비활성 유지**(자동 재활성화 금지).
- **이유**: PR #1 리뷰 “외부 AI 실행 방식”, D21·D22, 무료 범위 유지(D-005).
- **영향**: `/agent`는 텍스트·버튼만으로 완결(JSON 미지원 앱 포함). 실제 웹 사용 테스트는 앱 1개 최소 왕복부터 하고, 예약·연속 실행 가능 여부는 앱별로 따로 기록한다.
- **검증**: `docs/APP_CAPABILITY_MATRIX.md` “외부 AI 실행 방식” 절, T21·T22.
- **상태**: 승인됨(리뷰 합의) · 실측 전

## D-017 Node 24 실측 환경

- **결정**: 이 저장소의 검증 기준 런타임은 Node v24.24.0이다. 2026-12-11 PR #1 리뷰 반영 시 작업 컨테이너에는 Node 20.18.1만 있었고 nvm이 없어, nodejs.org 공식 배포판 `node-v24.24.0-linux-x64.tar.gz`(sha256 `dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937`)를 내려받아 실행했다.
- **이유**: 리뷰 3 — EOL 런타임 대신 지원 중인 Node 24 LTS(지원 종료 2028-04)로 통일하고, 그 버전에서 실제로 `npm ci`와 전체 테스트를 돌린 근거를 남긴다.
- **영향**: D-010을 대체. `@types/node`는 22로 남겨 두었다(런타임이 아닌 타입 전용 — 추후 별도 정리).
- **검증**: Node v24.24.0 + npm 11.21.3에서 클린 `npm ci` → `lint` · `typecheck` · `test` · `build` 전부 통과.
- **상태**: 구현 결정(위임 범위)

## D-018 공개 키 화이트리스트 + 빌드 전 비밀키 차단

- **결정**: `VITE_SUPABASE_PUBLISHABLE_KEY`는 `sb_publishable_` + 8자 이상 토큰 형식만 `configured=true`로 통과시킨다. `sb_secret_`, 3분절 JWT(`eyJ…`, 레거시 anon/service_role 키 포함), `service_role` 문자열, `PRIVATE KEY` 블록은 `secret-key` 사유로 차단하고 값은 상태·로그·에러 메시지에 남기지 않는다. `vite.config.ts`의 `buildStart`가 모든 `VITE_*` 값을 같은 정책(`src/lib/envPolicy.ts`)으로 검사해 위반 시 **빌드를 실패**시킨다(키 이름과 사유만 출력).
- **이유**: 리뷰 4 — 런타임 검사만으로는 이미 번들에 인라인된 키를 보호할 수 없다.
- **영향**: 레거시 anon JWT 키를 쓰던 환경은 publishable 키로 교체해야 한다. CI 산출물 검사(ci.yml `Scan build output for secrets`)는 워크플로가 저장소에 들어간 뒤 함께 동작한다.
- **검증**: `src/lib/__tests__/env.test.ts` 음성 테스트 5건, `src/lib/__tests__/envPolicy.test.ts` 6건, 비밀키를 넣은 임시 `.env`에서 `npm run build`가 중단됨을 확인. 빌드 산출물은 `npm run scan:dist`(`scripts/check-dist-secrets.mjs`)로 검사하며 값은 출력하지 않는다.
- **상태**: 구현 결정(위임 범위)

## D-019 에이전트 드래프트 격리와 검증

- **결정**: 결과 드래프트 키를 `aurora:draft:{userId}:{taskId}`로 분리한다(식별자 정규화·64자 제한). 로드 시 JSON 구조·필드 타입·완료 상태·길이를 재검증하고 손상 값은 삭제한다. 로그아웃이 성공하면 그 계정의 모든 드래프트와 레거시 공용 키(`aurora.agent.result-draft.v1`)를 지운다.
- **이유**: 리뷰 6 — 브라우저 공통 localStorage 키는 다른 계정·업무의 초안을 섞는다.
- **영향**: P2에서 실제 `userId`(에이전트 바인딩 소유자)·`taskId`를 `AgentPage` props로 전달한다. P0 셸에서는 `anonymous`/`unassigned` 기본값.
- **검증**: `src/features/agent/__tests__/draftStorage.test.ts` 10건, `tests/unit/pages.test.tsx` 격리 테스트.
- **상태**: 구현 결정(위임 범위)

## D-020 업무 테이블은 `app_private` + RPC 전용

- **결정**: 6개 업무 테이블을 비공개 스키마 `app_private`에 두고, 6개 모두 RLS를 켠다. `public`/`anon`/`authenticated`에서 스키마·테이블·함수 권한을 모두 회수하고, 접근은 `public.v1_*` RPC 5개로만 허용한다(execute는 `authenticated`에만). `app_private`에는 RLS 정책을 하나도 두지 않아 grant가 실수로 생겨도 닫힌 상태(deny)가 유지된다. `events`는 UPDATE/DELETE를 예외로 막는 append-only 트리거를 가진다. `service_role`에도 테이블 grant를 주지 않았다.
- **이유**: MASTER_SPEC §11 — 업무 테이블 비공개 스키마, Data API 직접 노출 금지, 기본 execute 철회. 화면 숨김은 권한이 아니므로 서버가 최종 판단해야 한다.
- **영향**: 새 읽기/쓰기는 테이블 grant가 아니라 RPC 추가로만 연다. 관리자 계정 연결(entities 행)도 앱 UI가 아니라 SQL Editor 1회 작업이다(`supabase/seed/0001_admin_entity.sql.example`).
- **검증**: `tests/integration/migrations.test.ts` — 6개 테이블 `relrowsecurity = true`, `authenticated`/`anon`의 직접 SELECT가 `42501`, anon의 RPC 호출이 `42501`, events UPDATE/DELETE가 `42501`.
- **상태**: 구현 결정(위임 범위) · 실제 Supabase 프로젝트에는 미적용(승인 후 사용자 수행)

## D-021 v1 RPC 계약 (P0 smoke 범위)

- **결정**: 응답은 `{ok, code, message, data, requestId}` 봉투로 통일한다. `v1_whoami`(엔티티·역할), `v1_list_agent_tasks(p_status)`(admin 전체 / agent는 open+본인 claimed, 최대 50건), `v1_claim_task(p_task_id)`(open→claimed 원자 전이, 20분 임대), `v1_submit_task_result(p_task_id, p_summary, p_result)`(claimed→submitted, 보고서 1건), `v1_create_smoke_task(p_title, p_payload)`(admin 전용, 열린 SMOKE 50건 제한). 한 실행자는 동시에 유효 임대 1건만 가진다(같은 업무 재요청은 같은 임대 반환, 다른 업무는 `ACTIVE_LEASE_EXISTS`). 이미 제출된 업무는 `ALREADY_SUBMITTED`, 만료 임대는 `LEASE_EXPIRED`(admin만 대리 제출 가능).
- **이유**: P1 스키마 위에서 P0 smoke(생성→가져오기→제출)를 실제로 닫기 위한 최소 계약. 상태 전이·소유권 검증을 UI가 아니라 서버가 강제한다(§5.1, §6.1).
- **영향**: `request_id` 멱등, `lease_token`, 하트비트·체크포인트, EFFECT 키, 승인·정책 검사는 P2로 남긴다. 지금의 임대 소유자 판별은 `claimed_by + locked_until`이며 토큰은 발급하지 않는다. 보고서는 제출 후 불변이고 정정은 새 행으로 남긴다.
- **검증**: 같은 파일의 INTEGRATION 19건 — 중복 claim 1건만 성공, 두 번째 실행자 `TASK_NOT_OPEN`, 두 업무 동시 임대 차단, 중복 제출 시 보고서 1건 유지, 비소유자 제출 `FORBIDDEN`, 만료 임대 차단·admin 대리 성공.
- **상태**: 구현 결정(위임 범위) · P2에서 임대·멱등 확장 완료(D-025~D-030)

## D-022 프론트 실연결 (`/login`·`/agent`)

- **결정**: 브라우저→DB 경로를 `src/lib/auroraApi.ts` 하나로 모은다. 각 RPC 응답을 같은 봉투로 정규화하고, PostgREST 오류는 `SCHEMA_NOT_DEPLOYED`·`FORBIDDEN`·`UNAUTHENTICATED`·`NETWORK_ERROR`·`INVALID_RESPONSE`로 매핑한다. `/login`은 로그인 성공 후 `v1_whoami`로 엔티티·역할을 표시하고 연결이 없으면 사유를 보여 준다. `/agent`는 세션·whoami·목록을 읽고, 선택한 업무를 가져오기·결과 제출하며, admin에게만 smoke 생성 폼을 보여 준다. 환경 미설정·미로그인·엔티티 없음·마이그레이션 미적용이면 모든 서버 버튼을 비활성화하고 사유를 붙인다.
- **이유**: 서버 응답 없이 “연결됨/완료”를 표시하지 않는다(AGENTS.md §3). 실패를 숨기면 에이전트가 허위 성공을 보고하게 된다.
- **영향**: 결과 드래프트는 계정·업무 단위 localStorage 격리를 유지하고, 제출 성공 시 그 범위만 지운다. `/agent`의 추가 요청 전송은 여전히 미연결(P4 `v1_send_message`).
- **검증**: `tests/unit/auroraApi.test.ts` 7건, `tests/unit/agentFlow.test.tsx` 7건(`MOCK` — 모의 클라이언트). 실제 Supabase 왕복은 아직 미검증.
- **상태**: 구현 결정(위임 범위) · REAL-APP 미검증

## D-023 마이그레이션 INTEGRATION 테스트 (PGlite)

- **결정**: devDependency `@electric-sql/pglite`를 추가하고 `tests/integration/migrations.test.ts`에서 `supabase/migrations/*.sql`을 실제 PostgreSQL 엔진에 적용한다. Supabase의 `anon`/`authenticated` 역할과 `auth.users`/`auth.uid()`는 테스트에서 최소 스텁으로 만든다.
- **이유**: P1 체크리스트의 “마이그레이션 테스트가 CI에서 재현 가능”을 유료 DB 없이 만족한다. SQL을 문서로만 두면 RLS·SECURITY DEFINER 실수가 배포 전까지 드러나지 않는다.
- **영향**: `vitest` include에 `tests/integration/**` 추가. PGlite는 단일 슈퍼유저 환경이라 PostgREST·Supabase Auth 자체 동작은 이 테스트의 범위가 아니다(그것은 REAL-APP 단계).
- **검증**: 2026-12-11 Node 24.24.0에서 19건 통과(권한·상태 전이·이벤트·검증 오류).
- **상태**: 구현 결정(위임 범위)

## D-024 CI 차단 해소

- **결정**: D-013의 `BLOCKED`(Pickle GitHub App `workflows` 권한 없음)는 해소되었다. 사용자가 `main`에 `.github/workflows/ci.yml`을 추가했고(commit `dca1fba`), `main` push 실행 `48747884471`이 성공했다. 이 PR부터 모든 PR에서 같은 워크플로가 실행된다.
- **이유**: 저장소에 워크플로가 포함되면 PR 단계에서 lint·typecheck·test·build·비밀 스캔·스펙 해시 검사가 강제된다.
- **영향**: 홈 화면 CI 카드를 “구성됨”으로 바꾸고 실행 ID를 증거로 적었다. 워크플로 파일은 이 PR에서 수정하지 않았다.
- **검증**: `gh run list -R bredcode/aurora` → `48747884471 success push main` (2026-12-11T08:46:35Z).
- **상태**: 확인됨(사용자 작업)

## D-025 상태 전이 전체 표를 트리거로 강제

- **결정**: `app_private.task_transition_allowed(from, to)`를 상태 그래프의 유일한 정의로 두고, `tasks`의 `BEFORE UPDATE` 트리거(`tasks_enforce_transition`)가 모든 writer(UI·RPC·직접 SQL)에 대해 허용되지 않은 전이를 `23514`로 거절한다. 허용 간선은 `open→claimed/blocked/cancelled`, `claimed→submitted/open/blocked/cancelled`, `submitted→done/open/blocked/cancelled`, `blocked→open/cancelled`이며 `done`·`cancelled`는 종결이다. *누가* 그 간선을 쓸 수 있는지는 RPC가 판단한다(claim=실행자, submit=임대 소유자, review/cancel=admin, 회수=admin·스케줄러).
- **이유**: MASTER_SPEC §5.1 “모든 상태 전이는 서버 RPC에서 허용 표로 검증하고 UI/에이전트가 status를 임의 지정하지 않는다”. RPC만 검증하면 실수로 추가된 함수나 ad-hoc SQL이 그래프를 우회한다.
- **영향**: 새 전이(예: EFFECT_UNKNOWN 계열)를 도입하려면 함수·트리거·`docs/TRACEABILITY.md`를 함께 고친다. `v1_task_state_machine()`이 같은 정의를 읽어 화면·에이전트에 노출한다(중복 정의 없음).
- **검증**: INTEGRATION — `open→done`, `open→claimed`(claimant/lease 없이), `done→open` 직접 UPDATE가 `23514`; RPC 경유 전이는 성공. `v1_task_state_machine` 응답에 `done→*` 없음.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS(PGlite) · 운영 DB 미적용

## D-026 임대 하트비트·최대 임대·체크포인트

- **결정**: `tasks`에 `lease_started_at`·`last_heartbeat_at`·`heartbeat_count`·`attempt_count`·`checkpoint`·`finished_at`을 추가했다. `v1_heartbeat_lease(p_task_id, p_progress_note, p_next_step, p_checkpoint, p_request_id, p_expected_version)`는 임대 소유자(또는 admin)만 호출할 수 있고, 기본 20분(`limit.lease_interval_minutes`)씩 연장하되 임대 시작 + 기본 120분(`limit.lease_max_minutes`)을 넘지 못한다(`LEASE_MAX_REACHED`). 만료·비소유·비claimed는 각각 `LEASE_EXPIRED`·`FORBIDDEN`·`TASK_NOT_CLAIMED`로 거절한다. 체크포인트는 `tasks.checkpoint`(≤64KiB)에 저장하고 `task.heartbeat`·`task.checkpoint_saved` event를 남기며 보고서 행은 만들지 않는다.
- **이유**: MASTER_SPEC §5.4 — 임대 연장은 서버가 만료·최대 시간·권한을 검사하고, 하트비트에는 진행 요약·다음 단계·체크포인트 여부를 담는다. 브라우저 자동 갱신을 진행 증거로 쓰지 않기 위해 화면은 버튼 클릭으로만 호출한다.
- **영향**: 최대 임대에 도달하면 제출 후 재선점해야 한다. 체크포인트는 회수 후에도 보존되어 다음 실행자가 이어서 작업할 수 있다(회수 event에 `checkpointKept` 기록). 정책값은 `policies(kind='limit')` 또는 `entities.meta.limits`로 바꾸며 에이전트가 스스로 바꾸지 않는다.
- **검증**: INTEGRATION — 연장·event·카운트, 체크포인트 저장(보고서 0건), 비소유자/비claimed/만료 거절, `lease_started_at` 3시간 전이면 `LEASE_MAX_REACHED`, `p_expected_version` 불일치 `VERSION_MISMATCH`. UNIT(MOCK) — `/agent` 버튼이 `v1_heartbeat_lease`를 올바른 인자로 호출.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-027 request_id 멱등과 `idempotency_keys`

- **결정**: 상태 변경 RPC(`v1_claim_task`·`v1_heartbeat_lease`·`v1_submit_task_result`·`v1_review_task`·`v1_cancel_task`·`v1_reclaim_expired_leases`)에 선택 인자 `p_request_id uuid default null`을 추가하고, `app_private.idempotency_keys(actor_entity_id, request_id)`에 `rpc_name`·`payload_hash`(md5 of canonical jsonb)·`response`를 저장한다. 같은 actor·request_id·같은 payload 재전송은 저장된 봉투를 `replayed: true`로 반환하고, 같은 id에 다른 payload는 `IDEMPOTENCY_KEY_REUSED`로 거절한다. 인자는 기본값이므로 P1 호출 형태(`p_task_id`만)는 그대로 동작한다.
- **이유**: MASTER_SPEC §6.1 “request ID 재사용 시 동일 payload 검증; 불일치하면 CONFLICT”, T03(재시도 시 보고서 1건). 실패 응답도 저장해 재시도가 같은 판정을 받게 한다(다른 시도는 새 request_id).
- **영향**: `idempotency_keys`는 사용자 업무 테이블이 아니라 RPC 부기 테이블이다(D-004의 6개 업무 테이블은 그대로). `app_private`에 있고 RLS가 켜져 있으며 anon/authenticated grant가 없다. 보존 기간은 정책 대상이며 RUNBOOK에 정리 SQL 예시를 두었다. `v1_claim_task`·`v1_submit_task_result`는 인자 목록이 바뀌므로 P1 함수를 drop 후 재생성했다(하위 호출은 기본값으로 유지).
- **검증**: INTEGRATION — claim/submit/heartbeat 재전송이 각각 event·보고서·카운트를 1회만 만들고 같은 reportId/임대를 반환; 다른 업무에 같은 id 재사용은 `CONFLICT`; actor별로 id 공간 분리; 거절 응답도 재생. UNIT — 요청 id 생성·payload 지문·재사용 규칙.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-028 만료 임대 회수와 스케줄러 진입점 분리

- **결정**: `v1_reclaim_expired_leases(p_limit default 50, p_request_id)`(admin 전용, authenticated grant)와 `v1_reclaim_expired_leases_scheduler(p_limit default 50)`(service_role 전용, `auth.uid()`가 있으면 `FORBIDDEN`)를 분리했다. 둘 다 `app_private.reclaim_expired_leases_impl`을 호출해 `locked_until <= now()`인 `claimed` 업무를 batch(1~200)로 `open`으로 되돌리고, `claimed_by`/`locked_until`/임대 시각을 비우고 `task.lease_reclaimed` event(이전 소유자·만료 시각·하트비트 횟수·체크포인트 보존 여부)를 남긴다. `v1_claim_task`가 `assigned_to`에 복사한 암묵 배정은 회수 시 함께 지워 다른 실행자가 가져갈 수 있게 한다.
- **이유**: MASTER_SPEC §5.4 “Cron은 만료 작업을 제한된 batch로 회수”, §11 “Cron 전용 함수는 일반 사용자 호출 금지”. 한 함수로 합치면 인증 경계가 흐려진다.
- **영향**: 회수는 새 실행을 만들지 않고 재배정만 한다. 외부 부작용 업무의 EFFECT_UNKNOWN 전환은 P4/P5의 effect 계약에서 다룬다. Cron 등록은 사용자 승인 후 RUNBOOK 2-3 절차로 한다.
- **검증**: INTEGRATION — 만료 업무만 회수(살아 있는 임대 불변), batch limit, `attempt_count`/체크포인트 보존, event 기록, agent 호출 `FORBIDDEN`, authenticated의 scheduler 함수 실행 `42501`, JWT 없는 호출 성공.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · Cron 미등록

## D-029 동시 실행·quota group 한도

- **결정**: 실행자당 동시 `claimed` 한도를 `entities.meta.limits.concurrent_claims` → `policies('limit.agent_concurrent_claims')` → 기본 **1** 순서로 결정하고 `v1_claim_task`에서 강제한다(초과 시 `ACTIVE_LEASE_EXISTS`, `reason=CONCURRENCY_LIMIT`). `entities.meta.quota_group`이 있으면 같은 그룹의 살아 있는 임대 합계를 `limit.quota_group_concurrent_claims`(기본 1)와 비교해 초과 시 `QUOTA_EXCEEDED`(`reason=QUOTA_GROUP_LIMIT`)로 거절한다.
- **이유**: MASTER_SPEC §5.2 “동일 실행 바인딩·quota group의 동시 실행 제한을 트랜잭션으로 검증, 초기 계정당 1건”, D07. 화면 숨김이 아니라 서버가 최종 판단한다.
- **영향**: 기본값이 1이라 P1의 “한 실행자는 동시에 1건” 동작이 그대로 유지된다. 여러 건을 병렬로 쓰려면 관리자가 정책 또는 entity meta로 늘린다(에이전트는 자기 권한을 바꾸지 못한다).
- **검증**: INTEGRATION — 정책 max=2에서 3번째 claim 차단, entity meta 우선, 같은 quota group의 두 에이전트가 그룹 한도에서 차단.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-030 관리자 검수·취소와 `/agent` 확장

- **결정**: `v1_review_task(p_task_id, p_decision, p_note, p_request_id)`(admin)로 `submitted→done`(완료), `submitted→open`(재작업), `submitted→blocked`(차단), `blocked→open`(재개)을 수행하고 `v1_cancel_task(p_task_id, p_reason, p_request_id)`(admin)로 종결 전 업무를 `cancelled`로 닫는다. `/agent`에 임대 현황·진행 요약·다음 단계 입력, 하트비트/체크포인트 버튼, 임대 만료 경고와 제출 잠금, request_id 재사용 표시, admin 전용 검수·취소·만료 회수 카드를 추가했다.
- **이유**: 브리프 요구(전체 라이프사이클 폐쇄)와 MASTER_SPEC §12.2(업무 ID·임대 만료 시각·제출 성공/실패가 명확해야 함). 화면은 서버 응답만 표시하고 스스로 성공을 만들지 않는다.
- **영향**: 검수·취소는 감사 event(`task.reviewed`·`task.cancelled`)를 남긴다. 화면의 남은 시간은 안내일 뿐이며 서버 시각 판정이 최종이다. `/agent`의 “추가 요청” 전송은 여전히 P4(`v1_send_message`)다.
- **검증**: INTEGRATION — 완료/재작업/차단/재개/취소 전이와 event, agent `FORBIDDEN`, 잘못된 결정 `VALIDATION_ERROR`, 종결 후 재취소 `CONFLICT`. UNIT(MOCK) — 검수 카드 노출·호출 인자, 만료 시 제출 잠금, 같은 내용 재제출 시 같은 `p_request_id`.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · REAL-APP 미검증

## D-031 실패·부분 결과 보고 RPC와 `failed` 상태

- **결정**: `v1_report_task_failure(p_task_id, p_lease_token, p_failure_code, p_reason, p_partial_outcome, p_request_id, p_expected_version, p_binding_id)`를 추가하고, `tasks.status`에 **`failed`**를 더했다(그래프: `claimed → failed`, 종결). `app_private.failure_disposition(code)`가 §10.2 코드를 **blocked**(QUOTA_CONFIRMED·AUTH_REQUIRED·APPROVAL_REQUIRED·POLICY_BLOCK·BLOCKED_COST·EXTERNAL_EFFECT_UNKNOWN·EOS_CONFIRMED)와 **retry**(NO_CONTACT·LEASE_TIMEOUT·TRANSIENT_NETWORK·CAPABILITY_MISMATCH·INVALID_OUTPUT·MISSING_INPUT·DB_UNAVAILABLE)로 나누고, retry는 `attempt_count < 1 + limit.task_retry_attempts(기본 2)`이면 `open`, 예산을 넘으면 `failed`로 보낸다. 보고는 `reports`(kind=`result`, body `aurora.task-failure.v1`) 1건과 `task.failure_reported` event를 남기고, 부분 결과는 `tasks.checkpoint`(≤64KiB)에 병합해 다음 실행자가 이어받게 한다. 실패 시 임대·배정은 해제한다.
- **이유**: MASTER_SPEC §10.2 “원인별 처리”, §5.1 FAILED 종결, §5.4 응답 없음은 한도 소진으로 단정하지 않음. P2에는 실패를 서버에 남길 경로가 없어 워커가 실패를 조용히 버리거나 거짓 성공을 제출할 수밖에 없었다.
- **영향**: `failed`는 종결이라 수동 재개는 새 작업으로 연결한다(review reopen 대상 아님). `EXTERNAL_EFFECT_UNKNOWN`은 별도 상태 대신 `blocked` + `failure_code`로 남겨 읽기 전용 확인 전 재실행을 막는다. `v1_task_state_machine()`이 `failed`를 포함한 그래프를 노출하고, 기존 화면·테스트의 상태 목록을 함께 갱신했다.
- **검증**: INTEGRATION — POLICY_BLOCK→blocked(보고서·event·lease 해제), MISSING_INPUT→open(체크포인트·보고서 보존, 다른 실행자가 이어받음), TRANSIENT_NETWORK 3회차→failed(종결, claim·cancel 거절), ALREADY_SUBMITTED/TASK_TERMINAL 거절, 미지 코드·빈 사유 VALIDATION, 같은 request_id 재전송 보고서 1건.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS(PGlite) · 운영 DB 미적용

## D-032 임대 토큰 소유권 검증

- **결정**: `tasks.lease_token uuid`을 추가하고 `tasks_lease_bookkeeping` BEFORE UPDATE 트리거가 `claimed` 진입 시 발급, `claimed`를 벗어날 때 소거, 성공 제출 시 `failure_code`를 비운다. `v1_report_task_failure`는 비-admin에게 토큰을 필수로 요구하고(`LEASE_TOKEN_REQUIRED`), 토큰이 다르면 `LEASE_TOKEN_MISMATCH`로 거절한다. 토큰은 claim·heartbeat·review 응답의 `task.leaseToken`에만 실리고 목록·화면·복사문에는 넣지 않는다.
- **이유**: §6.2 “lease_token은 별도 인증 응답/메모리로 취급, 업무 내용 복사 텍스트에 포함하지 않음”, §5.1 “만료·회수된 임대의 늦은 결과는 공식 결과를 덮어쓰지 못함”. 회수 후 같은 실행자가 다시 가져가면 이전 토큰이 죽은 임대임을 구분해야 한다.
- **영향**: claim/submit/heartbeat 구현을 다시 쓰지 않고 트리거로 일관성을 유지한다. 관리자는 토큰 없이 대리 보고할 수 있지만(기존 admin override와 동일), 토큰을 주면 항상 검증한다. 화면 새로고침 시 `v1_claim_task` 재접속 응답으로 같은 토큰을 복원한다.
- **검증**: INTEGRATION — claim 발급/목록 미노출/제출 시 소거, 재접속 동일 토큰, 회수 후 비소유자 `FORBIDDEN`, 같은 실행자 재선점 후 옛 토큰 `LEASE_TOKEN_MISMATCH`, 관리자 토큰 없는 보고. UNIT — 복원된 토큰이 실패 보고 인자로 전달되고 문서 어디에도 렌더되지 않음.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-033 앱·계정·바인딩 상태 모델과 가용성 게이트

- **결정**: `entities`에 `lifecycle`(`candidate|probation|active|reserve|disabled|eos`), `availability`(`unknown|available_observed|busy|waiting|quota_exhausted_confirmed|connection_error_confirmed|stale|blocked`), `availability_observed_at`, `last_contact_at`, `agent_id`, `app_id`, `app_account_id`, `user_disabled`를 추가하고 `kind='binding'` 행에 shape 제약과 `(agent_id, app_account_id)` 부분 unique 인덱스를 둔다. 조회는 `v1_list_my_bindings`(본인), `v1_list_bindings`(admin), 변경은 `v1_update_binding_state`(admin), 관측은 `v1_observe_binding_availability`(소유 실행자·admin)만 허용한다. `user_disabled=true`인 바인딩은 `p_confirm_user_reenable=true` 없이는 다시 켜지지 않고, `eos`는 종결이다. 등록은 `supabase/seed/0002_app_bindings.sql.example`(관리자 1회 SQL)로 한다.
- **이유**: §9.3 생애주기와 현재 가용 상태 분리, “사용자가 disabled한 바인딩은 자동 활성화하지 않는다”, §11 최소 권한·알림 아닌 서버 판정. P2에는 바인딩 레코드가 없어 “어떤 앱이 어떤 계정으로 연결되었나”를 화면이 답할 수 없었다.
- **영향**: `v1_claim_task`가 `binding_claim_guard`를 먼저 호출해, 바인딩이 있는 실행자는 사용 가능한 바인딩이 없으면 `APP_UNAVAILABLE`/`QUOTA_CONFIRMED`로 거절된다. 바인딩이 없는 계정(기존 P1/P2 fixture·admin smoke)은 기존 동작 그대로다. 앱 UI는 표를 직접 쓰지 않는다.
- **검증**: INTEGRATION — 내/전체 목록 범위, lifecycle·availability 필터·검증, admin 전용 `FORBIDDEN`, 비활성→claim 거절→명시 재활성, EOS 종결·부활 거절, 버전 불일치, 남의 바인딩 관측 거절, 한도 소진/연결 오류/EOS가 claim을 막고 관측 시각을 남김.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용 · 실제 앱 등록·실측 미착수

## D-034 `/agent` P3 화면과 `/apps`

- **결정**: `/agent`에 ① §9.4 표준·짧은 반복 지침 원클릭 복사, ② 연결된 바인딩과 lifecycle/availability 표시, ③ 일반 필드 ↔ JSON/요약 미리보기 전환과 결과 Markdown·업무 Markdown 복사, ④ 실패/부분 결과 보고 폼(§10.2 코드 선택·사유·일반 필드 부분 결과·중복 방지 request_id), ⑤ 새로고침 시 임대 자동 복원(1회), ⑥ 다음 업무 가져오기와 세션 종료(로그아웃)를 추가했다. `/apps`는 내 바인딩·(admin) 전체 바인딩·상태 변경·실측 체크리스트를 보여 준다. 복사는 `navigator.clipboard` 실패 시 textarea 폴백을 쓰고, 실패하면 “복사하지 못했습니다”를 표시한다. 결과 초안의 저장 범위 표시와 기존 격리는 그대로다.
- **이유**: §12.2 “새로고침하면 기존 임대 복원”, “JSON 미지원 앱은 일반 필드로”, “Markdown 복사 버튼 제공”, “인증 토큰을 텍스트로 표시하지 않음”, §12.1 `/apps` 요구.
- **영향**: 토큰은 화면에 “있음/없음”으로만 표시한다. 실패 보고는 임대 토큰이 있어야 활성화되고(관리자 예외), 실패하면 서버 메시지를 그대로 보여 준다. 로그아웃은 그 계정의 브라우저 초안을 지운다(서버 임대는 서버 규칙대로 남음). 자동 복원은 최초 로드 1회만 수행해 직접 가져온 임대를 다시 announce하지 않는다.
- **검증**: UNIT(MOCK) — 지침 복사, 바인딩·토큰 표시, 실패 보고 인자·토큰 비노출, 필드↔JSON 전환·Markdown/JSON 복사, 업무 목표·제약·Markdown, 로그아웃·초안 삭제, 토큰 없음 잠금, 복사 실패 표시. `/apps` — 목록·체크리스트, 상태 변경 인자(version·confirm), 사용자 비활성 확인 요구, 비-admin 숨김.
- **상태**: 구현 결정(위임 범위) · UNIT_PASS(MOCK) · REAL-APP 미검증

## D-035 재시도 예산과 EOS 처리

- **결정**: 재시도 상한은 `policies('limit.task_retry_attempts')`(기본 2)로 두고 `attempt_count >= 1 + 상한`이면 `failed`로 종결한다. 실패 코드가 `EOS_CONFIRMED`이고 바인딩이 지정되면 그 바인딩의 `lifecycle`을 `eos`, `availability`를 `blocked`로 바꾸고 `binding.availability_observed` event를 남긴다. QUOTA_CONFIRMED·AUTH_REQUIRED는 lifecycle을 바꾸지 않고 availability만 관측값으로 기록한다.
- **이유**: §10.2 기본 재시도 2회·무한 루프 금지, §9.3 EOS는 공식 증거가 있을 때만·접속 장애와 구분. 연결 실패만으로 사용자의 바인딩을 자동 비활성화하면 복구 가능한 상태를 사람이 모르게 잃는다.
- **영향**: 재시도 예산은 정책 행으로만 늘릴 수 있고 실행자는 바꾸지 못한다. EOS로 종결된 바인딩은 새로 등록해야 하며, 관리자도 되살릴 수 없다(명시적 거절).
- **검증**: INTEGRATION — 3번째 실패에서 `failed`·`finished_at`, 정책 기본 2, EOS lifecycle/availability·부활 거절, QUOTA/AUTH에서 lifecycle 불변.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-036 자유 텍스트 접수와 PLAN 라우팅

- **결정**: 관리자의 자유 텍스트는 `v1_submit_user_input`으로 받아 `entities(kind='thread')` 대화와 `reports(kind='message')` 한 건을 만들고, 의미 해석이 필요한 요청은 `kind='PLAN'` 업무로 만든다. 입력 문법을 강제하지 않으며, 텍스트 안에 등록된 workspace 이름이 있으면 `workspaceCandidate`로만 제안하고 자동 배정하지 않는다. 별도 명령어 문법(예: “재실행: …”)은 P4에서 만들지 않았고, 기존의 명시적 버튼 RPC(`v1_cancel_task`, `v1_review_task`)가 규칙 실행의 자리다.
- **이유**: §7.1 “입력 문법을 강제하지 않는다”, “키워드만으로 승인·투자·개인정보 공유를 결정하지 않는다”. PLAN 업무는 기획 에이전트가 없으면 `open`으로 대기하므로(T11) 기획자 부재가 요청 유실로 이어지지 않는다.
- **영향**: 6개 업무 테이블을 유지하기 위해 대화는 `entities`, 메시지는 `reports`를 쓴다(일곱 번째 업무 테이블 없음). `tasks.thread_id`가 대화와 업무를 잇는다. 텍스트는 4000자, PLAN objective는 2000자로 자른다.
- **검증**: INTEGRATION — thread/message/PLAN 생성, root_task_id 자기 참조, 비관리자 거절, request_id 재전송 시 업무 1건.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-037 PLAN DAG 등록과 예산

- **결정**: `v1_submit_plan`이 `task_graph.nodes`(key·title·kind·objective·depends_on·risk·verification_level·required_capabilities·verify_target)를 받아 한 트랜잭션에서 하위 업무를 만든다. 서버가 ① key 형식·중복, ② 존재하지 않는 선행, ③ 자기/순환 의존, ④ 그래프 깊이(기본 3), ⑤ 한 계획 하위 업무(기본 12), ⑥ root workflow 총량(기본 40)을 검증하고, root 행을 잠근 뒤 예산을 센다. AI가 제출한 `risk`·`verification_level`은 제안이며 `risk_map.verification` 정책(없으면 LOW 1 / MEDIUM 2 / HIGH·BLOCKED 4)과 비교해 더 높은 쪽을 최종값으로 쓰고 `policyAdjustments`에 남긴다. `kind='VERIFY'` 노드는 `verify_target`이 반드시 선행이어야 하고, 그 대상의 검증 레벨을 최소 2로 올린다.
- **이유**: §4.3·§7.1·T10 “원자적 등록 실패 및 이유 표시”, “AI 제출 위험도는 제안”. DAG의 깊이는 `parent_task_id` 사슬이 아니라 선행 관계의 최장 경로로 센다(병렬 조사 2건 + 통합 + 검증 = 깊이 3).
- **영향**: 검증 업무가 대상의 결과를 판단해야 하므로, `VERIFY` 업무의 선행 대상은 `submitted`(검증 대기)만 되어도 열린다. 일반 하위 업무는 선행이 `done`이 되어야 열린다. 선행이 `failed`/`cancelled`이면 대기 중이던 후속 업무를 `blocked`로 바꾸고 `task.dependency_blocked` event를 남긴다(무한 대기 금지).
- **검증**: INTEGRATION — 4노드 DAG의 상태·깊이·검증 대상, 두 선행 중 하나만 완료 시 대기 유지, 둘 다 완료 시 자동 open, 순환/깊이/12개/root 40 예산 거절과 미삽입(원자성), 알 수 없는 선행·잘못된 key·검증 대상 불일치 거절.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-038 비동기 협업 메시지와 원본 불변

- **결정**: `v1_send_message`는 `reports`에 `kind='message'|'rebuttal'|'correction'`을 남기고 `thread_id`·`parent_task_id`로 연결한다. `rebuttal`·`correction`은 `revision_of`가 필수이며 같은 대화(또는 같은 업무)의 보고서만 가리킬 수 있다. 원본 보고서는 UPDATE하지 않고, 정정은 새 행이다. 검증 보고서(`kind='verification'`)도 같은 대화 목록에 요약으로 나타나, 실행자가 관리자 그래프 없이도 왜 업무가 멈췄는지 볼 수 있다. `/agent`의 죽어 있던 “추가 요청(미연결)” 블록을 이 RPC와 `v1_list_thread_messages`에 연결했다.
- **이유**: §4.5 “원본은 제출 후 불변, 정정은 새 버전/새 행과 revision_of”, §7.2 “실시간 채팅을 흉내 내지 않고 비동기 수신함”. 제출된 결과를 덮어쓰면 검증·승인이 무엇을 승인했는지 잃는다.
- **영향**: 대화 가시성은 admin, 그 대화에 글을 쓴 사람, 그 대화에 연결된 업무를 볼 수 있는 실행자(open·본인 claim/assign·본인 작성)로 제한한다. 메시지는 업무 결과를 대체하지 않는다.
- **검증**: INTEGRATION — 메시지 전송·목록, 정정의 revision_of 연결과 원본 불변, 정정 대상 없는 correction 거절, 다른 대화 보고서 정정 거절, 볼 수 없는 대화 FORBIDDEN. UNIT(MOCK) — 카드에서 전송 인자·거절 표시.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · UNIT_PASS(MOCK)

## D-039 독립 검증·라운드·승인 게이트

- **결정**: `v1_submit_verification`이 판정(`pass`·`pass_with_caveat`·`needs_revision`·`disputed`·`unverifiable`)과 주장별 claims·evidence를 `reports(kind='verification')`에 남긴다. 검증 레벨 2 이상이면 `author_agent_id`(제출자)와 같은 에이전트는 독립 검증으로 인정하지 않고 `FORBIDDEN`+`verification.denied`로 거절한다. 바인딩을 함께 제출하면 작성자 바인딩과 달라야 한다(제출하지 않으면 `independentBinding=false`로 기록). 라운드 상한은 `limit.verification_rounds`(기본 3)이며, 초과하면 `needs_revision`/`disputed`는 강제 합의 대신 `blocked`로 사람에게 넘긴다. `unverifiable`은 절대 성공으로 바꾸지 않는다. `pass`일 때 레벨 4 또는 HIGH 위험 업무는 `waiting_approval`로 가고, 그 외는 `done`이 된다. `v1_review_task(done)`은 레벨 2 이상의 독립 pass 없이는, 레벨 4/HIGH는 `v1_decide_approval` 없이는 완료를 거절한다.
- **이유**: §7.2·§7.3, T12 “작성자 자체 검증을 독립 검증으로 표시하지 않음”, “라운드 제한이 끝나면 강제 합의하지 않는다”, “AI끼리 의견 일치만으로 사실 확정 금지”. 같은 모델의 두 인격이 서로를 검증하는 것을 막는 것은 바인딩 수준에서만 가능하므로, 바인딩 미제출 시 한계를 보고서에 남긴다.
- **영향**: 검증 결과는 대상 업무의 상태만 바꾸고, 검증 업무 자신은 `submitted`로 남아 관리자 검수를 거친다. 검증 라운드·판정·독립 여부는 보고서 body에 남아 나중에 승인 근거가 된다.
- **검증**: INTEGRATION — 자체 검증 거절과 event, 다른 에이전트 pass 시 done, 레벨 2 완료 전 관리자 done 거절, 라운드 소진 시 blocked·event, unverifiable→blocked, HIGH→waiting_approval→approve→done, payload 변경·만료·비관리자 거절, 반려→open.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-040 긴급 정지 범위와 effect_key 기초

- **결정**: `v1_emergency_stop`은 `global`과 `binding` 범위만 지원하고 `workspace`는 `VALIDATION_ERROR`로 거절한다. `workspace` 범위를 저장만 하고 아무것도 막지 않는 거짓 안전장치를 만들지 않기 위해서다(멤버십 레지스트리는 P5 이후). 정지 중에는 새 claim(살아 있는 임대의 재접속은 허용), 승인(approve), 외부 효과 준비가 차단되고, 반려는 허용한다(실행을 앞으로 밀지 않으므로). 해제는 `v1_clear_emergency_stop`(admin)이 최신 정책 행을 `revoked`로 바꾼다. `v1_prepare_effect`/`v1_commit_effect_receipt`는 `effect_key` 하나에 외부 행동 하나를 묶어, 같은 키·같은 내용은 재생(replayed), 같은 키·다른 내용은 `EFFECT_KEY_CONFLICT`, 다른 업무가 선점한 키는 `EFFECT_KEY_TAKEN`으로 거절한다. `app_private.effect_keys`는 `idempotency_keys`처럼 RPC 장부이며 사용자 업무 테이블이 아니다. `events`에 §4.6의 `severity` 컬럼을 추가했다.
- **이유**: §5.5 “중앙 DB의 단일 선점은 외부 사이트에서 정확히 한 번 실행됨을 보장하지 않는다”, T06·T24. P4는 effect_key 기초까지만 담당하고, 실제 외부 실행과 영수증 대조는 P7/P8 실행 경로에서 붙인다.
- **영향**: `tasks.effect_key` 부분 unique + `effect_keys` PK로 이중 중복 방지. 승인 레코드는 `policies(kind='approval', policy_key='approval.<task_id>')`에 결정·payload 해시와 함께 남는다. 승인은 요청 시점의 payload+최신 결과 해시에 묶여, 그 뒤 정정·payload 변경이 있으면 `APPROVAL_PAYLOAD_CHANGED`로 거절되고 `approval.denied`(warning)가 남는다.
- **검증**: INTEGRATION — 전역 정지 중 claim·승인 차단과 해제 후 claim, workspace 범위 거절, 같은 키 재생/내용 충돌/다른 업무 선점, 영수증 커밋과 저장, 비소유자 거절.
- **상태**: 구현 결정(위임 범위) · INTEGRATION_PASS · 운영 DB 미적용

## D-041 `/planning` 최소 UI와 상태 미러 동기화

- **결정**: `/planning`(admin)에서 자유 텍스트 접수, PLAN 목록, DAG(깊이·위험·검증 레벨·선행), 승인 대기 approve/reject, 대화 메시지를 한 화면에서 다룬다. `/agent`의 협업 카드는 선택한 업무의 thread를 읽고 메시지를 보내며, VERIFY 업무를 claim한 상태면 판정을 제출한다. `src/domain/taskStatus.ts`에 서버가 실제로 쓰는 소문자 상태 그래프 `OPERATIONAL_TASK_STATUSES`/`OPERATIONAL_TASK_TRANSITIONS`를 추가하고, INTEGRATION 테스트가 `v1_task_state_machine()`의 상태·간선과 정확히 같은지 비교한다(대문자 §5.1 목록은 명세 어휘로 유지).
- **이유**: §12.1 관리자 화면·§12.2 AI 전용 페이지, 그리고 “UI 상태 머신과 서버 그래프의 완전 동기화”. 두 목록이 따로 놀면 화면이 서버가 허용하지 않는 상태를 보여 주게 된다.
- **영향**: 화면은 상태를 직접 쓰지 않고 서버 응답만 표시한다. 승인 결정은 `/planning`에서만 가능하고, `/agent`는 승인 대기 사유·만료만 보여 준다. 검증 제출은 임대 토큰이 있으면 함께 보내 소유권을 서버가 확인한다.
- **검증**: UNIT(MOCK) — 목록·DAG 대기 상태·승인 RPC 인자·payload 변경 거절 표시·세션 없음 비활성, 협업 카드 전송·검증 제출·자체 검증 거절·승인 대기 안내. INTEGRATION — 상태·간선 미러 일치.
- **상태**: 구현 결정(위임 범위) · UNIT_PASS(MOCK) · INTEGRATION_PASS · 운영 DB 미적용

## D-042 계층형 기억의 버전·충돌·입력 예산

- **결정**: `knowledge`에 `workspace_id`·`project_id`·`agent_id`·`scope_entity_id`·`valid_from`·`valid_until`·`supersedes_id`를 추가하고, 상태 집합에 `proposed`를 넣었다. 활성 버전은 `(scope, scope_entity_id, key)`당 하나만 존재하도록 부분 unique 인덱스로 강제한다. `v1_propose_knowledge`는 같은 키의 활성 행이 있으면 그 행을 덮어쓰지 않고 `status='proposed'`, `truth_state='disputed'` 행과 VERIFY 업무를 만든다. `v1_resolve_knowledge`(admin)가 `accept`·`reject`·`deprecate`·`restore`로 정리하며, `restore`는 현재 활성 행을 superseded로 내리고 과거 행을 새 버전 번호로 다시 활성화한다. `v1_search_knowledge`는 스코프→truth_state(user_directive → verified_fact → observed → inference) → 최신 유효기간 순으로 정렬하고, 기본 12건·12KiB(최대 20건)에서 멈추며 `nextOffset`으로 다음 페이지를 알려 준다.
- **이유**: §4.4·§8.1·§8.2, T13 “잘못된 사실 자동 승격 금지, 이전 버전 조회/원복”. AI가 같은 키에 새 관측을 했다는 이유만으로 기존의 검증된 사실을 조용히 바꾸면, 그 사실에 기반한 승인·보고가 무엇을 근거로 했는지 사라진다.
- **영향**: `disputed`/`deprecated`는 제안 API로 직접 만들 수 없다. `version`은 행 리비전이 아니라 키 이력의 순서로 쓰며, 상태 변경 시 올리지 않는다. 만료된 기억은 기본 검색에서 빠지고 `p_include_expired`로만 `expired=true`와 함께 보인다. `proposed` 행은 검색 결과에 포함하지 않는다(충돌함에서만).
- **검증**: INTEGRATION — 정상 제안·검색, 사용자 지시 우선 정렬, 충돌 시 기존 행 불변·disputed 제안·VERIFY 업무 생성, 승인 후 버전 이력 2건, 과거 버전 원복 후 새 행 보존, 만료 기본 제외/표시, 3000바이트 5건에서 4KiB 예산 1건·nextOffset, 실행자의 user_directive/global 거절, verified_fact의 source_report 필수.

## D-043 비밀값은 기억에 저장하지 않는다

- **결정**: `v1_propose_knowledge`는 `sensitivity='secret'`을 `SECRET_NOT_STORED`로 거절하고, `v1_search_knowledge`는 어떤 역할(admin 포함)에게도 secret 행을 반환하지 않는다. `restricted`·`sensitive`는 소유 에이전트 또는 그 스코프 엔티티, admin만 본다. 실행자는 `user` 스코프에서는 승인된 `user_directive`만, `global` 스코프는 만들 수 없다.
- **이유**: §4.4 “개인정보·비밀키 저장 금지”, §8.2 “민감 정보는 원문 대신 최소한의 안전한 요약만”, AGENTS.md §1. 기억은 프롬프트 패킷으로 여러 실행자에게 흘러가므로, 한 번 저장된 비밀은 회수할 수 없다.
- **영향**: 비밀은 볼트에 두고 기억에는 참조(이름·용도)만 남긴다. 화면의 sensitivity 선택지에도 secret이 없다. admin도 secret 행을 읽을 수 없으므로, 운영에서 secret 행이 생겼다면 그 자체가 사고 신호다(현재 API로는 생성 불가).
- **검증**: INTEGRATION — secret 제안 거절과 미저장, restricted 기억이 소유자에게만 보이고 다른 실행자에게 0건.

## D-044 학습 제안: 동결·표본·위험 등급·원복

- **결정**: `learning_proposals`는 `baseline`·`sample.minSampleSize`·`success_criteria`·`failure_criteria`·`rollback_version`을 필수로 저장한다. `v1_evaluate_learning_proposal`은 ① `policy.learning_experiment_freeze`(data.frozen=true, 만료 전)가 있으면 `EXPERIMENT_FROZEN`으로 아무것도 바꾸지 않고, ② 표본이 최소치에 못 미치면 `evaluating`으로 두고 `INSUFFICIENT_SAMPLE`, ③ 어떤 지표든 허용 오차를 넘겨 악화되면 승격하지 않고(이미 승격된 경우 `applied_knowledge_id`를 원복) `failure_reason`을 보존한다. `risk_class`가 `low`가 아니면(보안·비용·사용자 목표·핵심 코드·승인 정책) 실행자는 승격할 수 없고 admin만 승인한다. 실행자가 자기 제안을 스스로 평가해 low 위험을 자동 승격하는 것도 막는다(`selfReview`).
- **이유**: §8.3 “검증된 저위험 절차만 제한적으로 자동 승격”, “보안·비용·사용자 목표·핵심 코드·승인 정책 변경은 자동 승격 금지”, T28. 자동 승격을 넓히면 AI가 자기 지침을 스스로 완화할 수 있다.
- **영향**: 승격은 `target_knowledge_id`가 있을 때만 지식 버전을 만든다(없으면 절차 변경 기록만). 원복은 적용 행을 superseded로 내리고 `supersedes_id`의 이전 행을 다시 활성화하며, 실패 사유·표본·지표는 지우지 않는다. 동결 정책은 `policies`의 최신 활성 행을 따른다(해제는 state 변경).
- **검증**: INTEGRATION — 필수 필드 거절, 표본 미달 상태 유지, low 위험 승격과 지식 버전 생성, 원복 후 이전 행 활성·새 행 보존, security/cost 자동 승격 차단과 admin 승인, 동결 중 EXPERIMENT_FROZEN·상태 불변, 자가 평가 거절, 회귀 시 rejected/rolled_back과 실패 사유.

## D-045 성과 평가는 미측정을 0점으로 만들지 않는다

- **결정**: `evaluations.items`는 §8.4의 6개 항목(정확성·품질 25, 목표 기여 25, 활용 가치 20, 실행 성공률 10, 무료 자원 효율 10, 사용자 시간 절감 10)을 모두 요구한다. 가중치는 서버 상수이며 클라이언트가 보낸 weight는 무시한다. `measurement`가 `unmeasured`이면 `score`는 반드시 null이어야 하고(숫자를 보내면 `UNMEASURED_SCORE`), 총점은 측정·추정 항목만 합산한다. `measured_weight`와 `coverage(0~1)`를 함께 저장해 “무엇을 모르는지”를 드러낸다. 기록은 admin만, 조회는 admin 전체·실행자는 자기 평가만.
- **이유**: §8.4 “미확인 항목은 0점이나 만점으로 조작하지 않고 미측정 표시; 비교 시 공통 측정 항목 및 표본을 고려”, T28. 총점만 보이면 미측정 70점이 0점처럼 읽혀 순위가 왜곡된다.
- **영향**: 모든 항목이 미측정이면 `total_score`는 null이다. 점수 자동 재배정은 이 PR 범위 밖이며(§8.4의 표본 이후 규칙), 배정 가중치 변경은 학습 제안 + admin 승인 경로로만 한다.
- **검증**: INTEGRATION — 6항목 기록 시 총점 55·측정 비중 70%·coverage 0.7, 미측정 점수 거절, 항목 누락·배점 초과 거절, 비관리자 기록 거절, 실행자별 조회 범위.

## D-046 앱 생애주기·EOS·신규 앱 등록

- **결정**: 트리거 `entities_binding_lifecycle_guard`가 binding의 lifecycle 전이를 `candidate → probation → active → reserve → disabled → eos`로 제한한다(active→probation 같은 강등, disabled→active 재활성은 허용, eos는 종결). `eos`로 갈 때 availability를 `blocked`로, `meta.authRevokedAt`·`eosAt`을 기록하며 행·기억·보고서·업무 이력은 지우지 않는다. `v1_register_app_binding`(admin)이 app·app_account·binding을 한 트랜잭션에서 만들고, 신규 binding은 `candidate`/`probation`만 허용하며 같은 (agent, account) 중복을 `BINDING_EXISTS`로 거절한다. `/apps`에 등록 폼을 붙였다.
- **이유**: §9.1·§9.3, T16 “기존 인격/업무 이력 보존, 종료 바인딩 인증 폐기, 새 웹 호환 앱 데이터 등록”. EOS를 행 삭제로 처리하면 그 에이전트가 남긴 보고서·평가의 주체가 사라진다.
- **영향**: claim 가드가 이미 eos/disabled를 제외하므로 EOS 이후 새 임대는 없다. 인증 자체는 저장하지 않으므로 “폐기”는 재사용 금지 표시와 가용 차단이다. 신규 앱은 수습 업무 증거 없이 active로 등록할 수 없다(등록 API가 거절).
- **검증**: INTEGRATION — app/account/binding 생성과 `app.registered` event, 비관리자·중복·active 등록 거절, candidate→active 직접 전이 23514, candidate→probation→active, active→eos 후 availability blocked·meta 기록·행 유지·claim 거절·재활성 거절, `/apps` 등록 폼 UNIT(MOCK).

## D-047 관제 지표는 행에서 계산하고, 분모·관측이 없으면 비운다

- **결정**: `v1_get_ops_summary`가 §10.3의 `ready backlog`, `oldest ready age`, `lease timeout rate`, `completion rate`, `retry count`, `approval waiting`, `effect_unknown count`, `verified connection count`, 24시간 이벤트/에러, DB 크기와 무료 한도 밴드를 실제 행에서 계산한다. lease timeout rate는 최근 7일 `task_claimed` 이벤트를 분모로 쓰고, 분모가 0이면 `null`이다. completion rate는 최근 7일 `done/(done+failed)`이며 끝난 업무가 없으면 `measured=false`, `rate=null`이다. DB 크기는 `pg_database_size`가 실패하면 `observed=false`로 두고, 공급자 쿼터(egress·Storage·Edge)는 `unconfirmed`로 명시한다. AI 앱 내부 행동은 `unobservable` 목록으로 따로 적는다.
- **이유**: §10.3 “허구 퍼센트 금지”, §13.1 “실제 provider 사용량을 조회할 수 없다면 관리자 확인값 또는 명시적인 로컬 추정만 표시”, T27. 비율을 0%로 채우면 장애가 없는 것처럼 읽힌다.
- **영향**: 모든 지표에 `observedAt`이 붙고, 화면은 “측정값 없음/미관측”을 그대로 표시한다. `limit.db_free_bytes` 정책으로 한도만 조정할 수 있으며 기본 500MB는 2026-12-11 공식 문서 기준이다. 대시보드의 실제 사용량은 이 서버가 읽지 않는다.
- **검증**: INTEGRATION — 준비 backlog(의존 미완료 제외), oldest age, 임대 만료·활성 수, 7일 claim/lease_expired 비율, 완료율 1/3, 재시도, 승인 대기, effect_unknown, 7일 내 가용 관측 연결 수, 24시간 이벤트/에러, DB 한도·밴드·providerQuota unconfirmed, 장애 목록, 분모 없을 때 null, 비관리자 거절.

## D-048 알림은 조건 fingerprint와 확인 상태로 만든다

- **결정**: `notifications`는 조건의 fingerprint(`approval:<task>`, `failure:<task>`, `effect_unknown:<task>`, `quota:<binding>`, `stale_lease:<task>`, `event:<event>` 등)와 확인 상태를 저장한다. `v1_list_notifications`를 읽을 때 `app_private.notification_candidates()`가 현재 상태에서 조건을 다시 계산해 upsert하며, 같은 fingerprint는 쿨다운(기본 10분, `limit.notification_cooldown_minutes`) 안에서 `occurrence_count`를 늘리지 않는다. 확인·닫기·미루기는 `v1_ack_notification`이 감사 이벤트와 함께 기록하고, 닫힌 행은 같은 조건이 다시 관측되어도 되살리지 않는다. 조건이 사라진 알림은 삭제하지 않고 `stillActive=false`로 보여 준다.
- **이유**: §12.3 “알림은 동일 사건 fingerprint 및 쿨다운으로 중복 억제”, T27. 생산자(에이전트)가 알림을 쓰게 하면 알림이 없는 장애가 “알림 없음=정상”으로 읽힌다. 조건에서 파생하면 관측된 사실과 알림이 어긋나지 않는다.
- **영향**: 알림 행은 사용자가 확인한 이력이고, 조건 자체의 원본은 tasks/events/entities다. 방해 금지 시간(기본 22:00–07:00 Asia/Seoul)은 `notification_settings`에 저장하며 웹 알림 센터 표시는 막지 않는다. 이메일·웹푸시는 연결·수신 테스트 전까지 `not_connected`이고 `v1_set_notification_preferences`가 켜기를 `CHANNEL_NOT_CONNECTED`로 거절한다.
- **검증**: INTEGRATION — 조건에서 알림 생성·중요도 분류, 두 번 읽어도 1건·occurrence 1, 조건 해소 시 stillActive false, 확인 후 재관측 전 reopen 없음, ack/unack/snooze/dismiss와 감사 이벤트, 기본 22–07 시간대, 같은 시작·끝 거절, 잘못된 시간대·채널 거절, 방해 금지 중 일반 알림 억제 수, 비관리자 거절.

## D-049 브리핑은 SQL 사실 집계이며 AI 작성으로 표시하지 않는다

- **결정**: `v1_briefing`은 KST 하루 경계로 전일 완료·실패·신규 보고서·검증·기억 활성화·승인 대기·미확인 알림·무료 자원·오늘 계획을 집계하고 `observation.source='sql_facts'`, `aiGenerated=false`, `aiSummaryAvailable=false`를 함께 돌려준다. 화면은 “SQL 집계 · AI 요약 아님” 배지를 붙인다.
- **이유**: §12.3 “요약 AI가 부재하면 SQL 집계 기반 임시 브리핑을 표시하며 AI 작성으로 표시하지 않는다”, T27. 요약을 지어내면 사용자가 확인한 사실과 AI 추론을 구분할 수 없다.
- **영향**: 요약 AI가 연결되기 전까지 브리핑은 목록과 수치뿐이다. 관측 지연은 마지막 이벤트 시각과의 차이로 표시하고, 이벤트가 없으면 `null`이다.
- **검증**: INTEGRATION — 전일 완료·실패·미완료·오늘 마감·승인 대기 집계, `aiGenerated=false`, AI 요약 아님 문구, 비관리자 거절.

## D-050 워크스페이스·프로젝트·목표 계층과 측정

- **결정**: `entities.parent_id`를 추가해 project는 workspace에, goal은 workspace(또는 project)에 속한다. `v1_create_workspace`/`v1_create_project`/`v1_create_goal`은 admin 전용이고 감사 이벤트를 남긴다. 목표는 `baseline`·`target`·`direction`을 필수로 받고 같으면 거절한다. `goal_measurements`가 날짜·값·근거·기록자를 저장하며, 측정이 없으면 `progress.measured=false`, `percent=null`, `status='unmeasured'`다. 진행률은 `(value-baseline)/(target-baseline)`(감소 방향은 반대)로만 계산하고 0~100%로 자른 표시값과 원래 ratio를 함께 준다.
- **이유**: §4.2 goal(“사용자가 설정한 목표는 AI가 변경할 수 없음”), §12.1 `/goals` “진행률/미측정”, T28. 측정하지 않은 목표를 0%로 그리면 실적이 나쁜 것처럼 보이고, AI가 목표를 바꿀 수 있으면 기준선이 사라진다.
- **영향**: 목표·워크스페이스 생성·조회는 admin만 가능하며 에이전트는 목록도 읽지 못한다. 업무의 `goal_id`는 연결용이며 권한에는 쓰지 않는다. 기간은 시작·끝을 함께 주거나 둘 다 비워야 한다.
- **검증**: INTEGRATION — 워크스페이스/프로젝트 생성·중복·잘못된 식별자·비관리자 거절, 목표 필수값·같은 기준선·방향·반쪽 기간 거절, 측정 전 미측정, 증가 0.5·감소 0.75·달성 100%, 미래 측정 거절, 비관리자 거절, 목록의 워크스페이스 이름과 측정 횟수.

## D-051 15개 메뉴 셸: 로컬 표시 설정과 미동작 버튼 0

- **결정**: `src/app/navigation.ts`의 15개 §12.1 메뉴를 사이드바 그룹(오늘·일·기록·연결·시스템)으로 보여 주고, `/planning`·`/learning`·`/agent`는 도구 그룹으로 남긴다. 테마(라이트/다크/시스템), 메뉴 즐겨찾기, 홈 위젯 순서·숨김은 `localStorage`(`aurora.preferences.v1`)에만 저장하고 `data-theme`으로 적용한다. 모바일은 드로어 + 하단 5개 내비게이션을 쓴다. 모든 버튼은 onClick 또는 submit이어야 하며, 이를 `tests/unit/preferences.test.ts`가 소스에서 검사한다.
- **이유**: §12.1 “PC 사이드바/모바일 반응형, 라이트/다크/시스템 테마, 대시보드 위젯 순서/숨김, 메뉴 즐겨찾기, 검색·페이지네이션, 화면 모든 버튼에 실제 기능 또는 명확한 비활성 사유”, T23 “미동작 버튼 0”.
- **영향**: 표시 설정은 서버 정책이 아니며 다른 기기·다른 사용자에게 적용되지 않는다. 권한·정책은 여전히 서버 RPC가 판단하고, 비관리자에게는 화면이 거절 사유와 실제 역할을 보여 준다. 즐겨찾기 중복 표시로 같은 메뉴의 링크·별표가 두 곳에 나타날 수 있다(둘 다 실제 동작).
- **검증**: UNIT — 15개 메뉴 1회씩, 즐겨찾기 추가/해제와 저장, 테마 순환과 `data-theme`, 메뉴 검색 결과·무결과 문구, 드로어 열림/닫힘과 `aria-expanded`, 모든 버튼 onClick/submit 소스 검사, 13개 화면 렌더·주요 RPC 호출(브리핑 배지, 미측정 목표, 측정 기록, 알림 확인, 승인 payload 해시, 내보내기 활성 조건, 테마·긴급 정지).


## D-052 자원 단계와 보호 모드 게이트는 서버가 판정하고, P6 답은 그대로 둔다

- **결정**: `app_private.db_usage_stage(numeric)`가 §13.1의 단계 이름(`normal` <50%, `review_cleanup` <60%, `archive_start` <70%, `backup_cleanup` <90%, `protect_mode` <100%, `over_limit` ≥100%, `unobserved`)을 돌려주고, `v1_get_resource_budget`이 이를 보호 모드 상태·게이트 목록·공급자 쿼터(미확인)와 함께 노출한다. 보호 모드는 (a) 비율 90% 이상이면 자동으로 켜지고 화면에서 끌 수 없으며, (b) 관리자가 이유를 적어 수동으로 켜고 끌 수 있다(둘 다 `protect_mode_changed` 감사). 켜진 동안 `v1_create_smoke_task`(신규 업무)와 `v1_submit_plan`(자율 PLAN 전개)은 `PROTECT_MODE`로 거절되고 `protect_mode_blocked` 이벤트가 남는다. 조회·검수·승인·취소·긴급 정지·감사·백업·정리·보호 모드 해제는 계속 허용한다. P6의 `v1_get_ops_summary`·`v1_get_settings` 본문은 `app_private`로 옮겨 그대로 두고 `public` 래퍼가 `protectMode` 블록만 덧붙인다.
- **이유**: §13.1 “90% 보호 모드(비핵심 신규 데이터 제한)”, T19 “보호 모드, 유료 전환 0, 관측/추정 구분”. 보호 모드에서 복구 경로까지 막으면 디스크가 찬 상태에서 빠져나갈 수 없다. 자동 판정을 저장하지 않고 매번 계산하면 한도 정책을 바꿨을 때 낡은 플래그가 남지 않는다. P6 답을 복사해 고치지 않고 래퍼로 감싼 이유는 같은 지표를 두 곳에서 계산해 어긋나는 일을 막기 위해서다.
- **영향**: 보호 모드가 켜지면 관리자도 새 테스트 업무를 만들 수 없다(끄거나 정리해야 한다). 게이트는 현재 두 경로에만 집행되며 목록에 `enforcedBy`로 명시한다. 비율은 서버가 측정한 DB 크기와 정책 `limit.db_free_bytes`로만 계산하므로 공급자 대시보드 값과 다를 수 있다.
- **검증**: INTEGRATION — 정책 한도로 25%·200%를 만들어 `stage`/`protectMode.source`/게이트 상태 확인, 자동 보호 모드에서 `v1_create_smoke_task`가 `PROTECT_MODE`, 감사 이벤트 1건, 조회는 계속 통과, 수동 켜기(이유 없으면 `VALIDATION_ERROR`)·끄기와 이벤트 2건, `v1_get_ops_summary`의 P6 필드 유지 + `freeResources.protectMode` 추가, `v1_get_settings.protectMode`.

## D-053 보존 정리는 검증·복원 시험된 백업 없이는 실행되지 않는다

- **결정**: `v1_apply_retention_policy(p_limit, p_apply)`는 기본이 미리보기(`p_apply=false`)이고, 적용은 (1) 백업 기록이 있고, (2) 그중 `verified`가 있고, (3) `restore_tested=true`이며, (4) 그 백업의 `export_at`이 삭제 대상 중 가장 오래된 행보다 나중일 때만 진행한다. 아니면 `BACKUP_REQUIRED` / `UNVERIFIED_BACKUP` / `RESTORE_NOT_TESTED` / `BACKUP_STALE`로 거절한다. 후보는 `limit.report_retention_days`(기본 90일)가 지난 `result`·`checkpoint_summary`·`message`·`finding`·`notification` 중 `superseded`/`archived`만이며, 기억이 인용(`knowledge.source_report_id`)하거나, 개정본(`reports.revision_of`)이 있거나, 알림·효과 키가 참조하거나, 업무가 `done`/`cancelled`/`failed`가 아니면 제외한다. 검증·반론·정정·브리핑 보고서는 후보가 아니다. 감사(`events`)는 append-only 트리거로 삭제가 불가능하며 후보가 아니다.
- **이유**: §13.2 “보고서 원문은 필요에 따라 90일 후 백업 후보(정책 검증 후 적용). 감사 기록/승인/분쟁/활성 업무/정책 근거는 일괄 삭제하지 않는다”, §13.3 “운영 DB 삭제 전 독립 백업이 검증되고 정책에서 삭제를 허용하는지 확인”. 백업이 없는 상태의 “정리”는 복구 불가능한 삭제다.
- **영향**: 정리할 수 있는 양은 보고서 원문 일부로 제한되며, 가장 큰 용량(이벤트·감사)은 이 정책으로 줄지 않는다. 용량이 계속 90% 이상이면 보호 모드가 유지되고 사용자가 유료 전환/보관 정책을 결정해야 한다. 삭제 후 PostgreSQL 물리 크기는 즉시 줄지 않는다.
- **검증**: INTEGRATION — 미리보기에서 삭제 0건, `BACKUP_REQUIRED`→`UNVERIFIED_BACKUP`→`RESTORE_NOT_TESTED`→`BACKUP_STALE` 순차 거절, 성공 시 안전한 2건만 삭제되고 검증 보고서·기억 인용·활성 업무·제출 상태·최근 행 보존, 오래된 감사 이벤트 수 불변, `retention_applied` 감사 페이로드에 삭제 수·백업 id.

## D-054 암호화 백업 형식과 격리 복원 규칙

- **결정**: `scripts/lib/backup-bundle.mjs` 하나를 CLI와 테스트가 함께 쓴다. 암호화는 Node 표준 `crypto`의 AES-256-GCM, 키는 scrypt(N=16384, r=8, p=1, 32바이트)로 암호에서 유도하고 salt 16·iv 12·tag 16바이트를 파일 머리에 둔다. 암호는 환경변수(`AURORA_BACKUP_PASSPHRASE`)로만 받고 manifest·파일·로그에 남기지 않는다. manifest는 schema_version·export_at·표별 행 수·표별 SHA-256·payload SHA-256·파일 SHA-256·제거한 자격증명 컬럼·적용 규칙을 담는다. 자격증명 모양 컬럼(`password|token|secret|cookie|credential|api_key|private_key`, 현재는 `tasks.lease_token`)은 export 전에 제거하고 기록한다. Auth 행은 export하지 않는다. 복원 시 `claimed` 업무는 `open`으로 만들고 임대를 지우며, `schedule.*`/`cron.*` 정책은 `draft`로 되돌리고, `entities.auth_user_id`는 `null`로 만든다(재인증·재연결 필요). 각 변환은 `suppressed`에 나열한다. 실제 스키마의 FK 순환(`tasks.approval_report_id` ↔ `reports.task_id`)은 순환 컬럼만 NULL로 먼저 넣고 나중에 UPDATE하며, FK는 복원 내내 켜 둔다.
- **이유**: §13.3 “export: manifest … 암호화 압축 파일 … 암호화 키는 별도 사용자 관리”, “복원된 진행 중 외부 작업은 자동 재실행 금지. 기존 세션/토큰 폐기 또는 재연결, 스케줄은 기본 비활성 복원”, T20. GCM은 변조와 잘못된 암호를 구분해 주지 않으므로 둘을 구분해 주장하지 않고 같은 실패로 보고한다.
- **영향**: 백업 파일만으로 로그인·스케줄·외부 효과가 자동 복구되지는 않는다. 복원 대상은 빈 격리 DB를 전제로 하며(시드 1행은 지우고 백업으로 대체), `events`처럼 비어 있지 않은 append-only 테이블은 삭제가 거부되어 조용히 섞이지 않는다. 운영 Supabase 덤프는 JSON fixture로 넣어 암호화·검증한다.
- **검증**: UNIT 7건(왕복·짧은 암호 거절·다른 암호/변조/절단 실패·자격증명 컬럼 제거·행/체크섬/payload 변조 탐지·복원 계획·FK 순환) + INTEGRATION 3건(PGlite 실제 스키마 dump→암호화→복호화→검증→격리 복원→행 수/FK/claimed 해제/스케줄 비활성/Auth 연결 해제 확인, 사후 변조 탐지, 환경변수 불변). CLI 수동 실행: export→verify 성공, 잘못된 암호·파일 변조에서 exit 1.

## D-055 배포·원복 게이트는 기록이며 실행이 아니다

- **결정**: `app_private.release_gates` + `v1_record_release_gate` / `v1_list_release_gates`. `pr`·`ci`·`review`는 PR 번호가 필수, `deploy`·`rollback`은 커밋과 환경이 필수다. 요약·증거·메모에 `ghp_`·`sb_secret_`·JWT·PEM·Bearer·32자 이상 hex/base64 모양 문자열이 있으면 거절하고, 증거 객체의 `token`·`password`·`authorization` 같은 키도 거절한다. 목록은 마지막 통과 배포·원복 시각과 “마지막 배포 뒤 원복 여부”를 계산해 준다.
- **이유**: §14 P7 완료 게이트 “무료 범위 확인, 복원, 배포 원복, 실제 연결 안전성”, T25 “독립 검수, 테스트 증거, 승인된 배포, 이전 버전 복구 테스트”, AGENTS.md §1 비밀 노출 금지.
- **영향**: 이 화면은 배포를 실행하지 않고 GitHub Actions가 실행 로그의 원본이다. 기록이 없다고 배포가 없었다고 단정하지 않는다(`lastPassedDeployAt=null`, `rollbackAfterLastDeploy=null`).
- **검증**: INTEGRATION — PR/CI/배포/원복 기록과 필터·정렬, 필수값(PR 번호·커밋·환경) 거절, 잘못된 종류/상태 거절, 비밀 모양 요약·증거(토큰 키, `sb_secret_`, 21개 증거) 거절, `rollbackAfterLastDeploy` 계산. UNIT(MOCK) — `/development` 목록·기록 폼이 `v1_record_release_gate`를 PR 번호와 함께 호출.

## D-056 정적 번들 청크 분할 (경고 0)

- **결정**: `vite.config.ts`의 `build.rollupOptions.output.manualChunks`로 `vendor-supabase`, `vendor-react`(react-dom·react-router·scheduler), 나머지 `vendor`를 나눈다. 500kB 초과 경고를 `chunkSizeWarningLimit`으로 숨기지 않는다.
- **이유**: P6 빌드가 656.77kB 단일 엔트리로 경고를 냈고, 모든 라우트가 전체 번들을 기다렸다. T23의 화면 품질과 배포 크기 확인.
- **영향**: 파일 수는 늘고 총 크기는 거의 같다. 청크 경계는 패키지 그룹 기준이라 앱 코드 변경 시 vendor 캐시가 유지된다.
- **검증**: `npm run build` 출력 — `index` 274.41kB, `vendor-supabase` 208.24kB, `vendor-react` 157.38kB, `vendor` 15.22kB, 경고 0. `npm run scan:dist` 통과.

## D-057 이관 원장은 3개 테이블이고, 전환 가능 여부는 서버가 계산한다

- **결정**: `app_private.legacy_migration_batches`(수집 단위 묶음)·`legacy_migration_items`(레거시 행 1개 = 중앙 업무 1개)·`legacy_migration_comparisons`(필드별 비교 기록)를 둔다. 항목은 `source_system`·`source_id`로 유일하고, `source_hash`(레거시 행 원문의 SHA-256, 없으면 canonical jsonb의 md5)로 원본이 바뀐 것을 감지한다. 단계는 `imported_readonly → shadow_compared → cutover_approved → active_in_aurora`(또는 `rolled_back`)이며 배치 단계는 **아직 통과하지 못한 가장 이른 단계**다(다수결 아님). 전환을 거절하는 사유는 `app_private.legacy_cutover_blockers(item)` 한 곳에서 계산해 목록 화면과 승인 RPC가 같은 답을 쓴다.
- **이유**: §14.2 “읽기 전용 수집 → 출처·확정 여부 표시 → 안전하게 import → 비교 → 업무별 전환 승인 → 중복 실행 방지 → 결과 비교/문제 시 원복”, §15 T26. 화면이 자체 판단으로 버튼을 열면 서버와 어긋나고, 그 어긋남이 실제 응모 중복으로 이어진다.
- **영향**: 항목·비교 기록은 지워지지 않고 쌓인다(원복해도 이력 보존). 배치는 한 항목이라도 뒤처지면 완료로 읽히지 않는다. 운영 DB 크기에 영향을 주므로 배치당 항목 200개·비교 40필드로 상한을 두었다.
- **검증**: INTEGRATION — 수집·재수집·변경 감지·배치 append·거절 사유 6종·보호 모드 차단·request_id 재생, 비교 일치/불일치/최신 비교 게이트/필드 검증, 전환 6종 거절·중복 승인 0·승인만/활성 2단계·효과 키 충돌, 원복 4종(차단·취소·종료 보존·중복 원복), 목록 집계·필터, 권한 경계 + 테이블·헬퍼 비공개(P8 25건).

## D-058 수집은 읽기 전용이고, 들어온 업무는 `blocked`로 세워 둔다

- **결정**: `v1_import_legacy_batch`(admin)는 항목마다 중앙 `tasks` 1건(kind=EXECUTE, status=`blocked`, payload에 `migration.readOnlyImport=true`·`blockedReason=LEGACY_READONLY_IMPORT`)과 `knowledge` 1건(scope=workspace, truth_state=`observed`, sensitivity=`internal`, meta에 출처·해시·확인 여부)을 만든다. 레거시 쪽에는 어떤 쓰기도 하지 않으며, 같은 `source_id`를 다시 수집하면 아무 것도 만들지 않고 `duplicate`로 센다. `source_hash`가 달라졌으면 기존 수집본을 덮어쓰지 않고 `source_changed`로 보고한다. 90% 보호 모드에서는 수집 자체를 `PROTECT_MODE`로 거절하고 감사 이벤트를 남긴다.
- **이유**: §14.2 “읽기 전용 수집”, §5.2 대기열은 `READY`만 가져간다. `blocked`는 대기열 밖이므로 수집만으로 외부 행동이 실행될 수 없다. 덮어쓰기를 허용하면 이미 승인·원복한 근거가 사라진다.
- **영향**: 수집만 한 상태에서는 아무 것도 실행되지 않는다(그것이 목적). 거절된 항목은 부분 import되지 않으며, 사유(`TITLE_REQUIRED`·`EFFECT_KEY_REQUIRED`·`DUE_AT_INVALID`·`SOURCE_LOOKS_LIKE_SECRET` 등)를 응답에 남긴다. 레거시 표를 읽는 일 자체는 이 시스템이 하지 않으므로 사용자(소유자)가 한 번 내보낸 파일로만 수집한다.
- **검증**: INTEGRATION — 2항목 수집 후 task 2건이 모두 `blocked`·knowledge 2건이 `observed`·감사 1건, 재수집 시 업무/기억 0건 추가, 원본 변경 시 기존 값 보존, 같은 배치 키에 append, 6가지 거절 사유와 생성 0건, 배치 형식·비밀 모양 메모 거절, 보호 모드 차단과 해제 후 성공.

## D-059 비교 운전은 필드 단위이며, 최신 비교가 전환의 문이다

- **결정**: `v1_record_shadow_comparison(item_id, fields, note?)`는 `{field, legacy, aurora}` 배열(1~40개)을 받아 **서버가 직접** 일치 수를 세고 `result`를 정한다. 값은 문자열·숫자·불리언·null만 허용하고(타입도 일치해야 함), 500자·비밀 모양은 거절한다. 일치하면 `imported_readonly → shadow_compared`로 올리고, 불일치면 단계를 올리지 않는다. 전환 승인은 **가장 최근** 비교가 일치일 때만 통과한다(앞선 일치가 뒤의 불일치를 덮지 않음).
- **이유**: §14.2 “새로운 중앙 업무와 비교 → 읽기 전용 shadow run”, T26 “읽기 전용 비교”. 호출자가 보낸 “7/7 일치”를 믿으면 비교를 하지 않고도 전환할 수 있다.
- **영향**: 비교는 반복 기록할 수 있고 이력이 남는다(불일치도 지우지 않음). 비교 도구(`npm run legacy:compare`)는 불일치가 있으면 exit 1로 끝나 스크립트가 통과로 오인하지 않는다.
- **검증**: INTEGRATION — 일치 시 단계 상승·배치 refresh·감사, 불일치 시 필드명·건수·단계 유지, 일치 후 불일치 시 `SHADOW_MISMATCH_OPEN`으로 승인 거절, 5종 검증 실패, 존재하지 않는 항목. UNIT — `compareItem` 3건.

## D-060 전환은 단위별이고, 레거시 중지 확인 없이는 서버가 거절한다

- **결정**: `v1_approve_cutover_unit(item_id, reason, legacy_stopped, activate=true, expected_version?)`는 (1) 관리자, (2) 사유 1~500자, (3) `p_legacy_stopped = true`, (4) 출처 확인, (5) 최신 비교 일치, (6) 중앙 업무가 `blocked`/`open`, (7) 그 업무가 아닌 다른 업무가 같은 `effect_key`를 쓰지 않음 — 모두를 만족할 때만 통과한다. `activate=true`면 업무를 `blocked → open`으로 옮기고 항목을 `active_in_aurora`로, `false`면 `cutover_approved`로만 둔다. **이미 `active_in_aurora`인 항목을 다시 승인하면** 아무 것도 바꾸지 않고 `applied=false, alreadyActive=true`로 답하며 `migration.cutover_replayed` 감사만 남긴다. 승인 감사에는 사유·`legacyStopped=true`·효과 키·비교 id·업무 id를 남긴다.
- **이유**: §14.2 “업무별 전환 승인 → 기존 해당 예약 중복 실행 방지 → 신규 예약 활성”, “SNS/응모 실제 실행은 양쪽 동시 활성화 금지”, §16.7 “전체 신규 자동화 일괄 활성화하지 않는다”. 시스템은 레거시 예약을 멈출 수 없으므로, 멈췄다는 사실은 사람의 확인으로만 들어올 수 있다.
- **영향**: 확인 체크 없이는 화면 버튼이 비활성이고 서버도 `LEGACY_STOP_UNCONFIRMED`로 거절한다(둘 다 같은 규칙). 전환은 한 단위씩이며 일괄 승인 API는 없다. `p_activate=false`는 “승인만 먼저” 경로다.
- **검증**: INTEGRATION — 중지 미확인 거절(업무·항목·감사 불변), 비교 없음·출처 미확인 거절과 확인 후 통과, 승인 성공(업무 open·감사 warning·효과 키 기록), 중복 승인 시 업무 수·버전·승인 감사 불변, 승인만→활성 2단계, 다른 업무의 효과 키 충돌 거절, 버전 불일치·사유 없음·비밀 사유·없는 항목. UNIT — 사유+체크 전까지 버튼 비활성, 호출 인자, `LEGACY_STOP_UNCONFIRMED` 표시.

## D-061 원복은 예약을 되돌리며, 이미 실행된 외부 행동을 취소했다고 말하지 않는다

- **결정**: `v1_rollback_cutover_unit(item_id, reason, expected_version?)`는 사유를 필수로 받고, 중앙 업무가 `open`이면 `blocked`로, `claimed`/`submitted`면 `cancelled`로(임대 토큰 제거) 옮기며, `done`/`failed`/`cancelled`면 **상태를 바꾸지 않고** `taskStateKept=true`로 답한다. 항목은 `rolled_back`이 되고 `rolled_back_at/by/reason`이 남는다. 이미 원복된 항목은 `applied=false`로 아무 것도 바꾸지 않는다. 응답 문구는 “이미 실행된 외부 행동(게시·응모)은 자동으로 취소되지 않습니다”를 포함한다.
- **이유**: §5.1 “외부 부작용 작업의 취소는 새 실행 금지 및 취소 요청을 의미하며 이미 진행된 외부 행동을 자동 취소하지 않는다”, §14.2 “문제 시 원복”. 원복이 과거를 되돌린 것처럼 보이면 사용자가 실제 게시물·응모를 확인하지 않게 된다.
- **영향**: 끝난 업무의 결과 보고서는 그대로 남고, 레거시 운영으로 복귀한다. `effect_keys` 행은 지우지 않는다(같은 외부 행동의 재실행을 막는 장치이므로 남겨야 한다).
- **검증**: INTEGRATION — open→blocked·감사 warning·이유/상태 기록, claimed→cancelled·토큰 제거, done 유지+`taskStateKept`, 중복 원복 무변경, 사유 없음 거절, 원복 후 비교·출처 확인 거절.

## D-062 이관 키는 결정적으로 만들고, 비밀은 어느 산출물에도 옮기지 않는다

- **결정**: `scripts/lib/legacy-mapper.mjs`가 (1) `idempotencyKey = legacy:<sourceSystem>:<sourceId>`, (2) `effectKey = <sourceSystem>:<sourceId>:<actionKind>`(외부 행동이 있는 `respond`·`publish`만, `track`/`none`은 null), (3) `sourceHash = sha256(canonicalJson(legacy))`을 만든다. canonical JSON은 키 정렬이라 같은 행은 항상 같은 해시가 된다. 비밀 모양 문자열은 `[redacted]`로 바꾸고 `SECRET_SHAPE_REDACTED:<field>` 경고를 남긴다. 기한은 `YYYY-MM-DD`를 그날 23:59:59 KST로, `YYYY-MM-DD HH:mm`을 KST 시각으로 해석하고 해석 불가면 `dueAt=null`+경고다. 이 모듈은 네트워크·DB·시계를 쓰지 않는다(배치 키 기본값만 호출 시각 사용).
- **이유**: 키가 흔들리면 같은 응모를 두 번 가져오고, 외부 행동 두 번으로 이어진다. §14.2·§5.5, AGENTS.md §1(비밀·개인정보 미기록), `MASTER_SPEC.md` §0.5.
- **영향**: 레거시 스키마가 예상과 달라도(컬럼명·기한 형식) 거절/경고가 남고 조용히 다른 값으로 바뀌지 않는다. 제목·id 길이는 자르지 않고 거절한다(자르면 다른 행의 업무가 된다).
- **검증**: UNIT 16건 — 키 결정성·키 순서 무관 해시·행동별 키·필드 매핑·검증 거절 4종·비밀 마스킹·기한 5종·행동 추론 6종·배치 집계·중복·비교 3종. CLI 수동 실행 — 5행 → 수집 4/거절 1(경고 2), 비교 일치 4 → exit 0, 한 필드 변경 → 불일치 1 → exit 1.

## D-063 UI-Core — Aurora Mist/Night 테마, 크롬 유리 표면, 5탭·전체화면 메뉴, 접이식 사이드바

- **결정**: (1) `tokens.css`는 라이트 **Aurora Mist**와 다크 **Aurora Night** 두 팔레트로 정리하고, 시스템 동기화를 기본으로 두되 `/settings`에서 고른 `data-theme`가 시스템을 덮는다. 토큰은 두 팔레트에 같은 이름으로 넣는다. (2) 유리(blur)는 헤더·사이드바·하단 탭·전체화면 메뉴 같은 **크롬 표면에만** 적용하고 콘텐츠 카드는 불투명하게 둔다. (3) 카드 반경 `--radius-card: 18px`, 간격 4/8/12/16/24/32, 전환 150~200ms(`--dur-fast/base/slow`), 휴대폰(≤900px) 조작 요소 최소 44×44px(`--tap`). (4) `global.css`에 서로 덮어쓰던 `@media (max-width: 900px)` 블록 두 개를 **하나로** 합쳤다 — 앞 블록이 사이드바를 가로 flex로 만들고 `.nav-label`·`.sidebar-foot`를 숨긴 채 뒤 블록이 드로어로 바꾸면서, 드로어 안 메뉴가 가로로 흘러넘치고 테마 전환이 사라졌다. (5) 휴대폰 하단 탭은 `[홈, 대화, 업무, 승인, 메뉴]` 다섯 개이고 다섯째가 전체화면 메뉴를 연다. `/settings`는 하단 탭이 아니라 메뉴 안 15개 항목 중 하나로 남는다. (6) 전체화면 메뉴는 **열릴 때만 마운트**되는 `role="dialog" aria-modal="true"`로, 메뉴 검색·즐겨찾기·15개 관리자 메뉴+4개 도구·테마 전환을 담고 ESC·배경 누름·화면 선택으로 닫힌다. 열려 있는 동안 배경 스크롤을 잠그고 배경(`.main`·하단 탭·사이드바)을 `inert`로 만들어, Tab이 모달 안에서만 순환하며 닫을 때 연 버튼으로 포커스를 돌려준다. (7) PC 사이드바는 아이콘 레일로 접고 펼칠 수 있으며 선택은 이 브라우저의 `aurora.shell.sidebar.v1`에 남는다. 접힌 상태에서도 메뉴 이름은 `clip`으로 숨기기만 해 링크의 접근 가능한 이름이 유지된다. (8) 하단 탭의 `label.slice(0, 1)` 단일문자 표시를 24px 라인 SVG 아이콘으로 바꾸고, 메뉴마다 20px 아이콘을 붙였다. (9) 헤더·푸터의 개발 용어(`P8`, `15개 메뉴`, `Supabase 설정됨`, `실제 앱 왕복 검증 전에는…`)를 `Personal AI Workspace`·현재 화면 이름·`서비스 설정 완료`/`초기 설정 필요`로 바꿨다. 이 문구는 공개 설정이 입력되었다는 뜻일 뿐 연결 검증을 주장하지 않는다.
- **이유**: 2026-12-12 머스크·ChatGPT 사이의 UI/UX 리뉴얼 최종 디자인 합의(PR 1: UI-Core), `MASTER_SPEC.md` §12.1(PC 사이드바/모바일 반응형, 라이트/다크/시스템 테마, 메뉴 즐겨찾기·검색, 모든 버튼의 실제 기능), AGENTS.md §3(검증 전에는 "연결됨"으로 표시하지 않는다), §1(기능 삭제 금지).
- **영향**: 화면 구조·문구·아이콘·반응형 규칙이 바뀌고 라우트·RPC·권한·비용은 바뀌지 않는다. `/agent`의 단순 HTML 계약(§12.2)과 15개 메뉴의 경로는 그대로다. 테마·즐겨찾기·레일 접힘은 계속 이 브라우저에만 저장되는 표시 설정이다. 새 토큰(`--radius-card`, `--tap`, `--dur-*`, `--glass-*`, `--safe-*`)을 쓰지 않는 기존 화면도 `--radius-lg` 등 옛 이름이 남아 있어 함께 렌더된다.
- **검증**: UNIT — `tests/unit/adminShell.test.tsx` 17건(15개 메뉴·아이콘·즐겨찾기·테마·검색·레일 접힘/복원·헤더 문구·5탭·전체화면 메뉴 내용·스크롤 잠금/포커스 복귀·포커스 트랩·배경 `inert`·ESC·배경·경로 선택·메뉴 안 검색/즐겨찾기·휴대폰 뷰포트), `src/lib/__tests__/shellLayout.test.ts` 4건. `npm run lint`·`npm run typecheck`·`npm run build`·`npm run scan:dist` 통과. 실제 Chromium 정적 SPA 스모크(`npm run test:e2e`)와 Cloudflare Pages 미리보기는 PR의 CI에서 확인한다.
- **상태**: 승인됨(사용자, 2026-12-12 디자인 합의)

## D-064 UI-Pages — 행동 우선 홈, 휴대폰 채팅 단일 페인, 업무 상태 칩, 승인 검토표, 검증 상태 보드

- **결정**: (1) `/home`의 순서를 행동 순서로 다시 잡았다: ① 실패·승인·긴급 알림 배너 ② 업무 상태 요약(진행 중·대기·완료(7일)·실패(7일)) ③ 위젯 설정 순서를 따르는 브리핑·중요한 변화·승인 대기·실패·무료 자원·오늘 계획 ④ 새 업무 요청 CTA ⑤ AI 인력·최근 관측 ⑥ 무료 자원·시스템 상태 ⑦ “아직 안 되는 것”. 긴급 배너와 정직 표시는 위젯 숨김 대상이 **아니다** — 고장난 부분을 끌 수 있는 대시보드는 거짓말을 한다. 긴급 합계는 `v1_briefing`의 미리보기 배열(최대 8건)이 아니라 `facts.counts.failures` 전체 건수로 센다(Codex 리뷰 P2). (2) 홈의 개발 용어(`AURORA · P8 관리자 운영센터`, `이번 PR(#9)`)를 없애고, 저장소·DB·호스팅·CI는 “시스템 상태” 접이식 안으로 옮겼다(CI 근거 실행 ID는 그대로 인용). (3) `/chat`은 `<= 900px`에서 목록과 스레드를 한 번에 하나만 보여 주고 `data-mobile-view`로 전환한다(“목록으로”). 작성창은 `position: sticky`로 하단 탭·홈 인디케이터·`safe-area-inset-bottom` 위에 남는다. 답장/새 업무 요청은 토글(기존 스레드는 답장이 기본)이고, 미전송 초안은 스레드 id별로 분리해 다른 대화에 나타나지 않는다. 타이핑·스트리밍 표시는 넣지 않았다. (4) `/tasks` 상단에 가로 스크롤 상태 칩(전체·진행 중·대기·승인 대기·완료·실패·차단)을 두고 종류·선행·검색은 “고급 필터” 접이식으로 내렸다. 칩은 서버 `p_status` 하나에 1:1로 대응한다(여러 상태를 화면에서 합치면 총계가 틀려진다). (5) `/approvals`는 목적·대상·실행 내용(해시)·비용·개인정보·위험·유효기간·효과 키·원복을 표로 보여 준다. 서버 payload에 없는 값은 “비용 정보 없음 — 0원 확인 아님”처럼 **모른다고** 적는다. 승인/반려는 48px(휴대폰 56px) 버튼이고, 결정 중에는 둘 다 비활성화되어 두 번 전송되지 않으며, 성공 문구는 서버 응답 뒤에만 나온다. 거절 시 코드와 “최신 상태 새로고침”을 함께 보여 준다. (6) `/agents`는 이름·아바타(이름 이니셜, 업로드 이미지 없음)·핸들·종류·상태·마지막 접속 관측(바인딩 접촉 시각)을 보여 주고, 없으면 “관측 기록 없음”이라고 적는다. 역할은 상세 머리에 표시한다. (7) `/ops`에 “연결 검증 상태” 표를 두어 초기 설정 필요 / 설정 완료 · 검증 대기 / 가용 관측 · 접속 시각 기록 / 확인 필요 / 상태 미확인을 저장값으로만 계산한다. “로그인 확인”과 “업무 수행 확인”은 표시하지 않는다 — 관리자가 부른 `v1_observe_binding_availability`도 `last_contact_at`을 갱신하므로 실행자 로그인 증거가 아니고(Codex 리뷰 P1), 업무 수행은 바인딩 행만으로 만들 수 없다. 두 단계는 업무·보고서·감사에서 확인하라고 명시했다. (8) `/settings`의 중복 eyebrow(`시스템 · 설정`)를 없애고, 도구 화면 eyebrow에서 `P4`·`/memory` 같은 경로/단계 표기를 걷어냈다. (9) `global.css`에 우선순위 배너·칩 스크롤러·인물 행·검토 표·승인 액션·채팅 페인·고정 작성창 블록을 토큰만으로 추가하고, 그리드 자식 `min-width: 0`과 카드 `overflow-wrap`으로 320px에서 가로 넘침을 막았다. 새 `@media` 블록을 만들지 않고 기존 단일 900px 블록 안에 휴대폰 규칙을 넣었다. (10) `scripts/browser-smoke.mjs`가 실제 Chromium에서 320·375·768·900·1024·1440·1920px로 공개 라우트를 열어 문서/본문 가로 넘침을 검사한다(의도적 가로 스크롤러 내부는 제외).
- **이유**: 2026-12-12 UI/UX 리뉴얼 PR 2 합의(머스크 지시), `MASTER_SPEC.md` §12.1(/home·/chat·/tasks·/approvals, “모든 버튼에 실제 기능 또는 명확한 비활성 사유”, 반응형·테마), §11 승인 화면의 목적·대상·비용(0원 확인)·유효기간 표시, §9.3·§10.3 가용 상태와 관측 시각의 정직한 표시, AGENTS.md §3(검증 전 “연결됨” 금지), §1(기능 삭제 금지).
- **영향**: 라우트·RPC·권한·승인 정책·비용은 바뀌지 않았다. 홈은 `v1_list_agents`·`v1_list_bindings`, AI 인력·관제는 `v1_list_bindings`를 추가로 읽지만 없으면 “확인 불가”로 표시하고 화면을 비우지 않는다. 기존 6개 위젯의 순서·숨김은 그대로 동작하고, 새 구조 블록(긴급 배너·상태 요약·AI 인력·시스템 상태·정직 표시)은 표시 설정의 대상이 아니다. 휴대폰에서 대화는 두 페인을 동시에 보지 않으므로 한 번에 한 화면만 보인다. 승인 표의 “미확인” 문구는 승인을 막지 않는다(서버 정책 그대로). `/agent`의 단순 HTML 구조(§12.2)와 필드 label은 손대지 않았다. 실제 로그인 후 화면(데이터가 있는 상태)은 운영 DB·세션이 없어 이 PR의 브라우저 스모크에 포함되지 않았다.
- **검증**: UNIT(MOCK) — `tests/unit/uiPages.test.tsx` 10건(긴급 배너가 위젯 숨김에도 남음, 상태 요약이 서버 수치·힌트를 그대로 표시, P8·PR 표기 없음, 대화 초안 격리, 휴대폰 페인 전환·목록 복귀, 답장/새 업무 요청 토글·가짜 진행 표시 없음, 업무 상태 칩이 `p_status`로 전달·고급 필터 접힘, 승인 비용 미확인 문구·CONFLICT 후 새로고침 1회, 만료 승인 양쪽 버튼 비활성, /ops 검증 단계가 “로그인 확인”을 주장하지 않음) + 기존 `adminPages.test.tsx` 14건·`pages.test.tsx` 6건이 계약대로 통과. `npx vitest run` **31파일 414건 통과**(Node 24.24.0). `npm run lint`(오류 0, 기존 경고 2)·`npm run typecheck`·`npm run build`·`npm run scan:dist` 통과. 실제 Chromium 스모크(`npm run test:e2e`)는 로컬 러너에 NSS 라이브러리가 없어 실행하지 못했고, PR의 CI에서 실행된다.
- **리뷰 반영**: Codex 리뷰 P1(관리자 관측이 `last_contact_at`을 갱신하므로 “로그인 확인” 금지)·P2(승인 픽스처 만료일 고정)·P2(긴급 합계는 전체 실패 건수)를 반영했다. 승인 테스트 픽스처의 만료일은 2099년으로 고정해 실행 시계와 무관하게 재현된다.
- **상태**: 승인됨(사용자, 2026-12-12 UI/UX 리뉴얼 합의) · 실제 기기·운영 DB 화면 확인 전

---

## D-065 UI-Verify — 브라우저 스모크가 확인하는 범위를 9개 해상도·두 팔레트·휴대폰 메뉴로 넓힌다

- **결정**: `scripts/browser-smoke.mjs`를 합의된 검증 단계로 확장했다. (1) 해상도 행렬을 `320×568`·`360×800`·`390×844`·`430×932`·`768×1024`·`900×800`·`901×800`·`1280×800`·`1920×1080` 9개로 고정했다. `900/901`은 단일 휴대폰 분기점(`max-width: 900px`)의 양쪽이므로 두 폭을 항상 함께 본다. (2) `/`·`/login`·`/agent`·없는 주소(404) 4개 라우트를 직접 진입과 새로고침 두 번씩 열고, 각 해상도에서 `document.documentElement.scrollWidth <= window.innerWidth`(+1px 허용)와 `#main-content` 안에서 뷰포트를 넘는 요소를 검사한다. 의도적 가로 스크롤러(표·payload·칩) 내부는 예외다. (3) 셸 계약: 900px 이하에서는 사이드바가 **마운트되지 않고** 하단 탭 5개(`홈·대화·업무·승인·메뉴`)가 뷰포트 안에 있으며, 901px 이상에서는 사이드바가 마운트되고 하단 탭의 `display`가 `none`이다. React 상태와 CSS가 어긋나면 여기서 실패한다. (4) 테마: 시스템 라이트/다크와 명시 선택(`aurora.preferences.v1`의 `theme`) 4가지 경우를 4개 라우트에서 확인하되, 세 신호를 함께 본다 — `data-theme` 속성, 계산된 `color-scheme`, 그리고 `body`의 실제 배경색 휘도(0.85 초과/0.2 미만). 토큰만 보면 나중 규칙이 색을 덮어써도 통과하므로 휘도까지 본다. 시스템 다크 위의 명시 라이트가 이기는지도 같은 방법으로 확인한다. (5) 데스크톱 테마 버튼을 실제 마우스 이벤트로 3회 눌러 `시스템→라이트→다크→시스템` 사이클과 팔레트를 확인한다. (6) 휴대폰 메뉴: 하단 `메뉴` 탭을 실제 클릭해 전체화면 메뉴가 `role=dialog`·`aria-modal`·배경 스크롤 잠금·검색창 포커스·15개 관리자 메뉴+4개 도구(중복 없는 링크 19개)를 갖추고, ESC로 닫히며 포커스가 연 탭으로 돌아오는지 본다. (7) 콘솔 규칙: `Runtime.exceptionThrown`, `Runtime.consoleAPICalled(type=error)`, `Log.entryAdded(level=error)`를 단계 이름과 함께 모아 **한 건이라도 있으면 실패**한다. 경고는 세어서 출력만 한다(React Router 등 기존 경고를 실패로 바꾸지 않는다). 필터·화이트리스트는 두지 않았다 — 소음이 생기면 숨기지 말고 원인을 고친다.
- **이유**: 2026-12-12 UI/UX 리뉴얼 3단계 합의(머스크 지시) 중 PR 3의 범위다. `MASTER_SPEC.md` §12.1(반응형·테마·모바일 사용성), §12.2(`/agent` 단순 HTML·label·비활성 사유), AGENTS.md §3(검증 표기 분리)에 근거한다. UI-Core/UI-Pages의 단위 테스트는 jsdom이라 실제 레이아웃·미디어쿼리·`data-theme` 캐스케이드·포커스 이동을 볼 수 없고, 리뉴얼로 가장 쉽게 깨지는 것이 바로 그 부분이다.
- **영향**: 앱 코드·라우트·RPC·권한·비용은 바뀌지 않았다. 바뀐 것은 `scripts/browser-smoke.mjs`와 문서뿐이며, CI의 `npm run test:e2e` 단계가 같은 명령으로 더 넓게 검사한다. 로컬(Node 24.24.0, Chrome for Testing 159 headless shell)에서 라우트 4개×해상도 9개 + 테마 20회 + 메뉴 1회를 포함해 **약 20초**에 끝났다. 네비게이션이 36회로 늘었으므로 CI 여유(15분 잡) 안에서 충분하지만, 앞으로 단계를 늘릴 때는 이 시간을 함께 본다. 실패 메시지에는 단계(해상도·라우트)를 붙여 어느 조합이 깨졌는지 바로 알 수 있게 했다.
- **검증**: 같은 스크립트가 실제 Chromium에서 통과(`npm run test:e2e`). 검사기가 실제로 잡는지도 확인했다 — ① 320px에 999px 폭 요소를 넣으면 `scrolls sideways by 695px`로 실패 ② `system dark` 기대를 라이트로 바꾸면 `palette did not paint light (rgb(11, 14, 33))`로 실패 ③ `console.error`를 주입하면 `startup · error: probe error`로 실패. 이 세 가지는 검사기 확인용 임시 사본으로만 돌렸고 저장소에는 들어가지 않았다.
- **확인하지 않은 것**: 실제 iOS/Android 기기(iOS·Android의 가상 키보드, `safe-area-inset-*`, URL 바 축소), 로그인 세션의 관리자 화면(실DB), REAL-APP 왕복. PR 2까지 로컬 러너에 NSS 라이브러리가 없어 `test:e2e`를 로컬에서 돌리지 못했으나, 이번에는 Chrome for Testing headless shell과 필요한 라이브러리를 `/workspace/.tools`에 두어 로컬에서도 같은 검사를 실행했다. 저장소·CI 구성은 바뀌지 않는다(CI는 러너의 Chrome 사용).
- **상태**: 승인됨(사용자, 2026-12-12 UI/UX 리뉴얼 합의) · 실기기·운영 DB 화면 확인 전

---

## D-066 UI-Compact — 모든 목록은 요약 행, 누르면 상세 시트

- **결정**: (1) 공용 부품을 `src/features/admin/ui.tsx`에 두고 목록 화면 전부가 같은 모양을 쓴다. `CompactList`/`CompactRow`는 **한 줄 제목 + 최대 2~3개의 사실 + 상태 배지 + 열림 표시(›)** 만 가진 행이고, 실제 높이는 PC 52~60px·휴대폰 64~72px(`min-height` 56/64px), 제목 15px·메타 12.5px, 최소 터치 44px를 CSS가 강제한다. `DetailSheet`는 `role=dialog` 하나로, 휴대폰(`<=900px`)에서는 `inset:0`·`100dvh` 전체화면(고정 헤더, 자체 스크롤 본문, 고정 액션 바, 뒤 스크롤 잠금, `←` 닫기)이고 데스크톱에서는 오른쪽 드로어(최대 520px/42vw, 배경 스크림 없음)다. 1200px 이상에서는 `html[data-detail-open]`으로 본문 오른쪽 여백을 밀어 목록을 가리지 않고, 그 아래 폭에서는 드로어가 오른쪽을 덮되 왼쪽 목록은 그대로 읽고 누를 수 있다. (2) 동작 계약은 `useDetailSelection`(별도 모듈) 하나로 모았다: 행을 누르면 열리고, 다른 행을 누르면 내용만 바뀌며, `Escape`·닫기 버튼이 같은 일을 하고, 닫으면 **누른 그 행**으로 포커스가 돌아오고, 필터·페이지·목록 상태는 그대로 남는다. 필터나 페이지가 바뀌어 열린 항목이 목록에서 사라지면 시트는 닫히고 낡은 내용을 보여 주지 않는다. (3) 적용 범위: `/home`(실패·차단, 오늘 계획, AI 인력 — 한 시트를 종류별로 공유), `/tasks`(검수·취소는 고정 액션 바), `/approvals`(해시·만료·대상 표는 상세 안, 승인/반려는 고정 하단), `/reports`(목록+원문), `/goals`(미측정은 미측정으로), `/agents`, `/ops`(장애·지연), `/workspaces`, `/collaboration`(스레드→타임라인), `/apps`(전체 바인딩), `/learning`(학습 제안·성과 평가), `/memory`(검색·충돌), `/notifications`(확인·미루기·닫기), `/development`(개선 제안·정비 업무), `/planning`(기획·승인), `/migration`(이관 단위의 사유·레거시 중지 확인), `/settings`(정책 버전). `/chat`은 이미 대화 목록·단일 스레드·고정 작성창이라 구조를 유지했다. (4) 없앤 것은 **레이아웃뿐**이다. 상세로 옮긴 문구·필드·버튼은 하나도 지우지 않았고, 서버 RPC·권한·승인 규칙·`/agent` 단순 HTML 계약·긴급 배너·정직 표시는 그대로다. (5) 지표 타일(`.stat`)의 패딩·글자 크기를 줄여 요약 숫자도 같은 밀도로 맞췄다. (6) `scripts/browser-smoke.mjs`에 `checkCompact` 단계를 추가해 실제 Chromium에서 실제 클래스로 만든 프로브로 9개 해상도의 행 높이(PC 52~60px·휴대폰 64px 이상)와 시트 기하(휴대폰 폭 100%·높이 100dvh·상단 정렬, PC 오른쪽 도킹·높이 100dvh·46vw 이하)를 측정한다. 관리자 데이터는 세션이 필요해 스모크에서 채울 수 없으므로, 이 단계는 **밀도 계약**만 보고 데이터가 있는 화면은 단위 테스트가 본다.
- **이유**: 2026-12-12 사용자 지적 “지금 UI는 너무 업무를 보기 컴팩트하지 않아 보인다. 모든 걸 컴팩트하게 각 항목은 요약 형태로 보이게 하고 아이템을 누르면 각 아이템별 상세 내용이 나오게 해줘”와 그에 맞춰 확정한 설계 합의. 근거는 `MASTER_SPEC.md` §12.1(반응형·모바일 사용성), §12.3(정직한 상태 표시), AGENTS.md §1(기능 삭제 금지)·§3(검증 어휘). 카드 한 장이 250px 안팎이던 화면이 행 10개로 600px 안에 들어와, 같은 화면에서 두 배 이상 많은 항목을 훑을 수 있다.
- **영향**: 라우트·RPC·DB·권한·비용은 바뀌지 않았다. 새 파일은 `src/features/admin/useDetailSelection.ts` 하나이고, 나머지는 기존 화면의 렌더 구조 교체다. 테스트는 “행을 누른 뒤”를 확인하도록 함께 고쳤고(계약 자체는 그대로), 새로 `tests/unit/compactRows.test.tsx` 5건이 열기·`Escape`·포커스 복귀·행 교체·필터 보존·해시가 상세에만 있음·보고서 시트 닫힘·이관 단위 시트 하나만 열림을 확인한다. `card--list`, `.compact-*`, `.detail-sheet*` 블록은 토큰만 쓰므로 Aurora Mist/Night 양쪽에서 같은 구조다.
- **검증**: `npm run lint`(오류 0, 기존 경고 2) · `npm run typecheck` · `npx vitest run --no-file-parallelism` **32파일 421건 통과** · `npm run build` · `npm run scan:dist` · `npm run test:e2e`(실제 Chromium, 4라우트×9해상도 + 테마 + 휴대폰 메뉴 + **compact 행/시트 밀도 9해상도**) 통과.
- **리뷰 반영(Codex)**: P1 — 보고서 시트가 `useEnvelope`의 남은 데이터 때문에 닫히지 않던 문제를 고쳤다(`active`는 **현재 선택이 있을 때만** 계산하고, 상세 데이터는 그 id와 일치할 때만 쓴다). P2 — 이관 단위가 행마다 시트를 따로 열어 두 개가 겹치던 문제를 페이지 단위 선택(`useDetailSelection` 하나를 `MigrationPage → MigrationBatchCard → MigrationUnitRow`로 전달)으로 바꿔 한 번에 한 시트만 열리게 했다. P2 — 휴대폰 시트에 Tab 포커스 트랩과 배경 `inert`(시트 조상 경로 밖의 모든 형제 요소)를 넣었다. P2 — 승인 결정 실패가 시트 뒤 배너에만 보이던 문제를 고쳐, 거절 코드·사유·새로고침 버튼을 **시트 안**에도 표시한다. P2 — 4,000자까지 가능한 보고서 요약이 헤더를 뷰포트보다 크게 만들던 문제를 제목 3줄 클램프 + 헤더 `max-height: 40dvh`로 막고, 긴 요약(120자 초과)은 시트 본문에 전문으로 함께 보여 준다. 2차 리뷰 P2 — `/memory`·`/learning`이 목록마다 선택을 따로 두어 시트 두 개가 겹칠 수 있던 것을 **한 선택 + 접두어**로 바꿨고, 900px를 넘나들 때 시트가 모달 상태(스크롤 잠금·inert·포커스 트랩)를 그대로 들고 있던 문제를 `isPhone` 의존 효과로 고쳤으며, `/planning`의 “그래프 보기”가 시트 뒤 페이지 영역에 그래프를 그려 보이지 않던 문제를 시트를 닫고 보여 주도록 고쳤다. 3차 리뷰 P2 — 업무 검수·취소 거절(서버 코드·메시지)도 승인과 같이 **시트 안**에 표시한다. 4차 리뷰 P2 — 보고서 A를 본 뒤 B를 열면 `useEnvelope`가 남긴 A의 본문이 B의 제목·출처와 섞여 보이던 문제를 **선택 id 일치 검사**로 막고(AI 인력 상세도 같은 방식으로 막음), 보고서 내보내기가 헤더에만 있어 휴대폰 시트에서 쓸 수 없던 문제를 시트 하단에 같은 버튼을 두어 해결했으며, 협업 메시지 전송 거절도 시트 안에 표시한다. 5차 리뷰 P2 — `/planning` 승인 거절도 시트 안에 표시하고, 같은 부류를 함께 정리해 `/notifications`·`/memory`·`/learning`의 시트 안 액션 실패도 시트 본문에 오류를 보여 준다. 6차 리뷰 P2 — 상세 **조회** 실패(`/agents`·`/reports`)도 시트 안에서 코드·메시지와 "다시 불러오기"로 보여 주고, 이관 단위의 효과 키(외부 행동 키)를 시트 본문에 그대로 남겼다(휴대폰에서 세 번째 메타가 숨겨져도 확인 가능).
- **확인하지 않은 것**: 로그인 세션의 실제 데이터가 있는 관리자 화면(운영 DB 없음), 실제 iOS/Android 기기에서의 전체화면 시트·가상 키보드, REAL-APP 왕복.
- **상태**: 승인됨(사용자 지시 2026-12-12) · 실기기·운영 DB 화면 확인 전

---

## D-067 AI 인력 '최근 접속 시간' — 관측된 기록만, 출처와 함께 표시한다

- **결정**: (1) `/agents` 목록·상세의 최근 접속은 브라우저가 바인딩 표를 조합해 추정하지 않고, **서버가 한 곳에서 계산해 내려 준다**. 새 마이그레이션 `20261213010000_a11_agent_last_seen.sql`이 `app_private.agent_last_seen(uuid)`를 추가하고 `public.v1_list_agents`·`public.v1_get_agent_detail`을 `CREATE OR REPLACE`로 확장한다(기존 마이그레이션 파일은 수정하지 않음). (2) 값의 정의는 다음 세 기록 중 **가장 최근 것 하나**다: ① `heartbeat` — `v1_heartbeat`가 남긴 `tasks.last_heartbeat_at`/`task.heartbeat` 이벤트(진행 중인 작업의 증거) ② `event` — 하트비트 외 실행자 신원의 감사 이벤트(`task.claimed`·`task.submitted` 등, 요청을 보낸 증거) ③ `login` — 연결 바인딩의 `last_contact_at`(운영센터 로그인 세션 시각 자체는 저장하지 않으므로 "그 바인딩으로 마지막으로 닿은 시각"). 같은 시각이면 하트비트를 먼저 표시한다. (3) 응답 필드는 `lastSeenAt`(ISO-8601 문자열, 없으면 `null`)·`lastSeenSource`(`heartbeat|event|login`, 없으면 `null`)·`lastSeenRestricted`(관리자가 아니어서 숨겼는지)이고, 응답 최상위에 `lastSeenSources`로 각 출처의 뜻을 함께 내려 화면과 응답이 같은 정의를 쓴다. **기존 필드는 지우거나 이름을 바꾸지 않았다** — 추가만 했다. (4) 관리자 화면(`/agents`)과 관리자 RPC만 확장했다. `v1_list_agents`는 에이전트 계정에도 원래 열려 있으므로, 관리자가 아니면 시각·출처를 `null`로 두고 `lastSeenRestricted: true`를 준다(기록 없음과 권한 제한을 화면에서 구분). `v1_get_agent_detail`은 원래부터 관리자 전용이라 그대로다. `v1_list_agent_tasks`·`v1_whoami` 등 에이전트 경로는 건드리지 않았다. (5) 화면은 `최근 접속 2026. 12. 13. 오전 2:21 · 하트비트`처럼 시각과 출처를 함께 쓰고, 기록이 없으면 **'최근 접속 없음'**, 권한이 없으면 **'최근 접속 기록 권한 없음'**을 쓴다. 현재 시각으로 채우지 않는다. 상세에는 그 출처의 뜻(서버 정의)을 한 줄로 덧붙인다. 행의 가용성 표시는 기존 바인딩 관측을 그대로 쓰고, 접속 시각은 서버 값만 쓴다.
- **이유**: 2026-12-13 이명박 님이 등록한 EXECUTE 업무 “관리자 화면에 에이전트 최근 접속 시간 표시 추가해줘”(34f943fc). `MASTER_SPEC.md` §10.3이 관제 화면에 "마지막 실제 접속·마지막 하트비트"를 요구하고 §9.3·§3이 "관측값은 관측 시각과 함께, 지속 가용 보장 아님"을 요구한다. 바인딩 표만으로는 하트비트와 이벤트를 구분할 수 없고, 새 인력은 기록이 없는데도 '마지막 접속 관측 —'처럼 보여 "지금 접속 중"으로 오해될 수 있었다.
- **영향**: 라우트·권한·승인·비용은 바뀌지 않는다. 새 RPC 필드 3개(목록)·3개(상세 agent)와 응답 최상위 `lastSeenSources`가 추가되고, 내부 함수 2개(`agent_last_seen`, `last_seen_source_definitions`)는 어떤 역할에도 실행 권한을 주지 않는다. 쿼리는 인력 1명당 3개의 인덱스 조회(`tasks_claimant_idx`·`events_actor_idx`·`entities_binding_unique`)이며 인력 목록 상한 100건이다. 마이그레이션을 적용하지 않은 서버에서는 새 필드가 없어 화면이 '최근 접속 없음'으로 표시된다(기존 동작을 깨지 않는 저하).
- **검증**: `UNIT` — `tests/unit/adminPages.test.tsx` “shows the server-provided recent access time…” 1건(시각·출처 표시, 기록 없음 '최근 접속 없음', 상세의 출처 정의). `INTEGRATION` — `tests/integration/migrations.test.ts` “A11 agent last seen” 4건: 기록 없음 → `null`(현재 시각을 만들지 않음), 실제 `v1_heartbeat_lease` 후 `heartbeat`·저장값과 동일 ISO, 이벤트/바인딩 접촉 중 최신 값과 출처 전환, 에이전트 계정에는 값 대신 `lastSeenRestricted`·상세 `FORBIDDEN`·헬퍼 실행 42501. 실행: `npx vitest run` (아래 PR 본문의 전체 결과).
- **확인하지 않은 것**: 운영 Supabase 프로젝트에 이 마이그레이션을 적용하지 않았으므로 실제 운영 DB 데이터로 `/agents` 화면을 확인하지 못했다. 외부 앱 내부의 로그인·실행 시각은 이 시스템이 관측할 수 없어, 여전히 '운영센터에 남은 기록'만 보여 준다. REAL-APP 왕복 아님.
- **상태**: INTEGRATION_PASS·UNIT_PASS (호스팅 DB 미적용, 화면 실데이터 미검증)

---

## D-068 A11 리뷰 반영 — '최근 접속'은 실행자 본인이 인증된 요청으로 남긴 기록만 센다

- **결정**: D-067의 세 출처 정의를 다음처럼 좁힌다(마이그레이션 `20261213010000_a11_agent_last_seen.sql` 안에서 수정, 새 마이그레이션 파일을 추가하지 않음 — 아직 어느 환경에도 적용되지 않은 이 PR의 파일이다).
  - (1) `heartbeat` — **`tasks.claimed_by = 실행자` + `heartbeat_count > 0`** 인 `last_heartbeat_at`, 그리고 `actor = 실행자`의 `task.heartbeat` 이벤트. `assigned_to`는 쓰지 않는다: A02 `claim_task_impl`은 관리자가 배정된 업무를 대신 선점할 때 `claimed_by`만 관리자로 바꾸고 `assigned_to`는 실행자로 남기므로, `assigned_to`로 넓히면 요청한 적 없는 실행자에게 최근 접속이 생긴다. `last_heartbeat_at`은 선점 시 `now()`·`heartbeat_count = 0`으로 초기화되므로(A02) 그 값만 있는 경우는 하트비트가 아니라 `event`로 표시한다.
  - (2) `login` — **`entities.last_contact_at`을 쓰지 않는다.** P3 `v1_observe_binding_availability`가 관리자 호출에도 `last_contact_at = now()`를 찍어, 접속한 적 없는 실행자가 `login`으로 보이기 때문이다. 대신 `actor = 실행자`·`target = 그 실행자의 바인딩`인 `binding.availability_observed` 이벤트 시각을 쓴다(실행자 본인이 자기 바인딩으로 운영센터에 닿은 기록). `OpsPage.verificationStage`가 같은 이유로 `last_contact_at`을 로그인 확인에 쓰지 않는 것과 기준을 맞췄다.
  - (3) `event` — `actor_entity_id = 실행자`인 감사 이벤트 중 `task.heartbeat`·`binding.availability_observed`를 뺀 나머지. actor 기준이므로 관리자·다른 사람이 남긴 이벤트(관리자가 대신 선점한 `task.claimed` 등)는 포함되지 않는다.
  - (4) 같은 시각이면 `heartbeat > login > event` 순으로 더 구체적인 증거를 쓴다. `last_seen_source_definitions()` 문구도 이 정의와 일치시켰다.
  - (5) `v1_list_agents`·`v1_get_agent_detail`의 `search_path`를 `public`에서 **`''`(빈 문자열)**로 고정했다(AGENTS.md §4). 두 함수 본문의 객체 참조는 모두 `app_private.*`/`public.*`로 한정되어 있고, 남는 것은 `pg_catalog`(암묵 검색)뿐임을 INTEGRATION 테스트로 확인했다.
  - 지적 중 이번 범위가 아닌 것: `v1_list_agents`의 `lateral`을 관리자일 때만 실행하는 성능 개선 제안은 반영하지 않았다(별도 제안).
- **이유**: 2026-12-13 `/agent` 업무 `8ed49534`(“[수정 검토] PR #39 잡스 리뷰 지적 1·2·3번 판단 후 반영”)와 PR #39 Codex 리뷰 P2 3건. 세 지적 모두 코드로 확인해 **타당**했다: A02 `claim_task_impl`의 `assigned_to = coalesce(tk.assigned_to, p_entity.id)`와 `last_heartbeat_at = now(), heartbeat_count = 0`, P3 `v1_observe_binding_availability`의 `last_contact_at = now()`(관리자도 호출 가능), 그리고 두 RPC의 `search_path = public`.
- **영향**: 응답 필드·이름·타입은 그대로다(값의 의미만 좁아짐). 관리자 전용 경로만 바뀐다. 쿼리는 인력 1명당 인력 목록에서 3개 조회 그대로이고, `login` 조회가 `entities` max 대신 `events`(actor,event_type) 인덱스 + entities 조인으로 바뀐다. 비용·권한·승인 변화 없음.
- **검증**: `INTEGRATION` — `tests/integration/migrations.test.ts` “A11 agent last seen” 6건: 기록 없음 `null`, 실제 하트비트 → `heartbeat`, **선점만 한 경우 `event`이고 관리자 대신 선점·대신 하트비트는 실행자 기록을 바꾸지 않음**, **관리자의 바인딩 관측은 `login`이 아니고 실행자 본인 관측만 `login`**, 더 최신 실행자 이벤트가 이김, 에이전트 계정 제한·`FORBIDDEN`·헬퍼 42501, 두 RPC `proconfig = search_path=""`이면서 정상 응답. `UNIT` — `adminPages.test.tsx` 1건(화면 표시·없음·출처 정의) 기존 통과. 전체 `npx vitest run --no-file-parallelism` **32파일 428건 통과**.
- **확인하지 않은 것**: 운영 Supabase에 미적용(운영 DB 실데이터 화면 미검증). 외부 앱 내부 로그인·실행 시각은 여전히 관측 불가.
- **상태**: INTEGRATION_PASS·UNIT_PASS (호스팅 DB 미적용)

## D-069 웹 자유 입력(PLAN)은 총괄 이명박(lmb)에게 고정 배정한다

- **결정**: (1) 새 마이그레이션 `20261213020000_a12_plan_owner_routing.sql`이 `app_private.plan_owner_agent()`(kind='agent'·handle='lmb'·status='active')와 `app_private.submit_user_input_impl`(CREATE OR REPLACE)을 추가·교체한다. `v1_submit_user_input`이 만드는 PLAN 업무는 `assigned_to = lmb.id`, `required_capabilities = ARRAY['orchestrate']`로 생성되고, payload·이벤트·응답에 `planOwner`(agentId·handle·name·requiredCapabilities)가 함께 남는다. 기존 응답 키(thread·message·task·classification·workspaceCandidate)는 이름·타입 그대로이고 필드만 추가했다. (2) lmb을 찾지 못하면 thread·message·task를 하나도 만들지 않고 `PLAN_OWNER_MISSING`(agentHandle='lmb')으로 거절한다 — 배정 없는 PLAN이 조용히 생겨 모든 에이전트에게 노출되는 일을 막는다. (3) `claim_task_eligible`·관리자 예외는 건드리지 않았다. PLAN은 이제 `assigned_to`가 lmb이므로 기존 규칙만으로 lmb과 관리자만 수령할 수 있고, 다른 에이전트의 `v1_list_agent_tasks`는 open 업무 중 `assigned_to is null or = 나`만 보여 주므로 목록에도 나타나지 않는다(쿼리 변경 없음).
- **이유**: 2026-12-13 이명박 님이 등록한 EXECUTE 업무 “웹 자유 입력(PLAN) 업무가 항상 총괄 이명박(lmb)에게만 자동 배정되도록 수정”(2ae4ea71). 지금까지 PLAN은 배정 없이 생성되어 먼저 가져간 에이전트가 기획을 맡았고, 총괄이 접속하기 전에는 다른 실행자가 기획 업무를 가져갈 수 있었다. `MASTER_SPEC.md` §7.1은 “이명박 또는 능력이 검증된 기획 AI가 계획을 제출한다”, §5.2는 실행자 선정을 서버가 검증하도록 요구한다.
- **명세와의 긴장**: `MASTER_SPEC.md` §4.2·절대 제약은 “특정 에이전트명을 실행 로직에 고정하지 않는다”고 한다. 이 변경은 사용자의 명시적 지시에 따른 예외이며, handle 참조를 `app_private.plan_owner_agent()` 한 곳에만 두어 총괄이 바뀌면 그 함수만 새 마이그레이션으로 교체하면 되게 했다. T11(“이명박 미가용 시 다른 검증된 planner가 대체, 없으면 대기”)에서 **대체 경로는 비활성**이고 “대기”만 남는다 — 이번 지시가 “항상 lmb에게만”이기 때문이다. 대체 기획자를 허용하려면 사용자가 정책을 바꿔야 한다.
- **영향**: 새 업무 생성 경로만 바뀐다. 기존에 이미 만들어진 배정 없는 PLAN 업무는 이 마이그레이션이 바꾸지 않는다(원하면 별도 SQL로 일괄 배정). lmb의 `meta.capabilities`에 `orchestrate`가 없으면 lmb도 수령할 수 없어 PLAN이 대기 상태로 남는다 — 실제 lmb의 능력 선언 확인이 필요하다(아래 미확인). 관리자 계정은 기존처럼 모든 PLAN을 가져올 수 있다. 비용·권한·RLS 변화 없음.
- **테스트 변경**: PLAN의 수령·계획 제출·스레드 발신 주체가 총괄로 바뀌었으므로 기존 INTEGRATION(P4·A01·A03)에서 PLAN 업무를 가져오던 실행자와 `submitPlan` 기본 인자를 `lmb`로 바꾸고, 에이전트 목록 픽스처에 총괄(lmb, `orchestrate`)을 추가했다(목록 기대 인원 2→3). 검증 항목·기대값은 완화하지 않았다(자기검증 거절·비소유자 거절·동시성·승인 게이트 모두 그대로).
- **검증**: INTEGRATION `A12 plan owner routing` 3건 — ① PLAN 생성 결과 `assigned_to=lmb`, `required_capabilities={orchestrate}`, kind/status/root/thread/payload 유지, 응답 키 동일 + planOwner ② lmb 부재 시 `PLAN_OWNER_MISSING`이고 task·thread·report 0건(부분 쓰기 없음) ③ msk·agent2 목록에 미노출, 관리자 목록에는 노출, lmb 수령 성공, 관리자 예외 수령 성공. 전체 `npx vitest run --no-file-parallelism` 32파일 429건 통과.
- **확인하지 않은 것**: 운영 DB 미적용(마이그레이션 파일만). 실제 lmb 계정(`lmb@pickle.com`)의 `meta.capabilities`에 `orchestrate`가 있는지, 실제 msk·jhd 토큰으로 목록을 조회한 결과는 확인하지 못했다(관리자/각 계정 세션 없음). REAL-APP 아님.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용, 실제 계정 왕복 미검증)

## D-070 기본 임대(lease) 간격을 20분에서 60분으로 늘린다

- **결정**: `app_private.lease_interval_minutes(p_entity)`의 기본값을 20분에서 **60분**으로 바꾼다(새 마이그레이션 `20261213040000_lease_interval_60.sql`, 기존 함수 교체). 우선순위는 그대로다: 엔티티 `meta.limits.lease_interval_minutes` > 활성 정책 `limit.lease_interval_minutes` > 기본 60분(둘 다 1~100 clamp). `claim_task_impl`(v1_claim_task·v1_claim_next_task)과 `heartbeat_lease_impl`(v1_heartbeat_lease)이 이 값을 그대로 쓰므로 두 경로의 임대 간격이 함께 60분이 된다.
- **이유**: 2026-12-13 이명박 님이 등록한 EXECUTE 업무 222bb013(“작업 기본 임대 시간 20분 → 60분 연장”). 운영 DB(04:06 KST)에 `limit.lease_*` 활성 행이 없어 20분이 적용되고 있었고, 실제 PR 작업이 20분 임대 안에 끝나지 않아 임대 연장·회수 왕복이 잦았다.
- **바꾸지 않은 것**: `limit.lease_max_minutes`(기본 120분)와 회수(reclaim) 로직(`locked_until` 기준). 다만 기존 `meta_limit`/`policy_limit`이 값을 **1~100으로 clamp**하므로 정책 행이 없을 때 실제 최대는 120분이 아니라 **100분**이다(기존 동작, 이번에 손대지 않음). 그래서 기본 설정에서 한 임대는 선점 +60분 뒤 최대 +100분까지(추가 연장 1회, 40분분) 늘어나고, +100분을 지나면 `LEASE_MAX_REACHED`다. 회수 시점은 최대 60분 늦어진다.
- **영향**: 응답 필드·오류 코드 의미 변화 없음(`leaseExpiresAt`·`leaseMaxAt`·`heartbeatCount` 그대로). 동시 임대 1건·같은 업무 재요청 시 같은 임대·다른 업무 `ACTIVE_LEASE_EXISTS` 동작 그대로. 동작이 길어진 임대는 회수(reclaim) 시점만 늦춘다 — 만료 판정은 여전히 `locked_until` 기준이다. `MASTER_SPEC.md` §8의 “기본 임대 20분” 서술은 **고치지 않았다**: AGENTS.md §6이 MASTER_SPEC 원문 유지와 변경 시 별도 승인·CI 무결성 해시 갱신을 요구하므로, 이번에는 DECISIONS에 변경을 남기고 MASTER_SPEC 수정은 사용자 승인 후 별도 PR로 남긴다.
- **검증**: INTEGRATION `A13 default lease interval` 3건 — ① 선점 직후 `leaseExpiresAt`이 +60분(58~62분)이고 `locked_until - lease_started_at`이 60분 ② 하트비트가 60분씩 연장되고, 임대 시작 +상한(100분) 근처에서는 `leaseMaxAt`으로 잘리며, +100분을 지나면 `CONFLICT/LEASE_MAX_REACHED` ③ 활성 정책 `limit.lease_interval_minutes=30`이 있으면 기본값보다 우선. 전체 `npx vitest run --no-file-parallelism` **32파일 431건 통과**(INTEGRATION 210 + UNIT/MOCK 221).
- **확인하지 않은 것**: 호스팅 Supabase에 미적용 → 실제 사이트의 `/agent` 임대 만료 표시는 아직 20분. REAL-APP 아님.
## D-071 '최근 접속'의 하트비트는 행 인증된 실행자 이벤트만 센다

- **결정**: `app_private.agent_last_seen`의 하트비트 출처를 `tasks.last_heartbeat_at`(claimed_by 기준)이 아니라 **`actor_entity_id = 실행자`인 `events.event_type='task.heartbeat'` 이벤트**만으로 좁힌다(새 마이그레이션 `20261213050000_a14_last_seen_heartbeat_actor.sql`). `login`(실행자 본인의 `binding.availability_observed`)·`event`(그 밖의 실행자 이벤트)·tie-break(heartbeat > login > event)는 D-068 그대로다.
- **이유**: A11/D-068에서 `tasks.last_heartbeat_at`을 `claimed_by = 실행자` + `heartbeat_count > 0`으로 좁혔지만, `heartbeat_lease_impl`은 **관리자**가 남의 임대를 대신 연장해도 `claimed_by`를 그대로 두고 `last_heartbeat_at`·`heartbeat_count`만 갱신한다. 그래서 관리자가 대신 보낸 하트비트가 그 실행자의 '최근 접속'으로 보였다 — Codex 재리뷰 P2("Attribute heartbeats to their authenticated actor", 2026-12-12T18:58Z)와 뮤즈 R1 지적 1의 남은 부분(EXECUTE b1933c9b).
- **대가**: 하트비트 이벤트가 보존 정책(P7 retention)으로 삭제되면 그 실행자의 하트비트 기록도 최근 접속에서 사라진다. 추정으로 채우지 않는다는 원칙(AGENTS.md §3)을 택했다. 이벤트 보존 기간이 짧아 문제가 되면 하트비트 작성자 컬럼을 별도로 남기는 후속 변경이 필요하다(이번 범위 아님).
- **영향**: 응답 필드·이름·타입 변화 없음. 관리자 전용 경로만. 쿼리는 events(actor, event_type) 인덱스를 그대로 쓴다. 비용·권한·RLS 변화 없음.
- **검증**: INTEGRATION `A11 agent last seen` 7건(기존 6 + 추가 1) — 추가 1건은 관리자가 에이전트의 임대를 대신 하트비트해도(claimed_by=에이전트, heartbeat_count=1, 이벤트 actor=관리자) 에이전트의 `lastSeenSource`가 변하지 않고, 이어서 에이전트 본인이 하트비트하면 `heartbeat`가 되는지 확인한다. origin/main(A12·A13·D-069~D-073) 병합 후 전체 32파일 439건 통과(INTEGRATION 218 · UNIT/MOCK 221).
- **확인하지 않은 것**: 호스팅 Supabase 미적용 → 운영 `/agents` 화면 미검증. REAL-APP 아님.
## D-072 PLAN 총괄 고정 배정은 임대 회수·실패 재시도에서도 유지한다

- **결정**: (1) A12 마이그레이션(`20261213020000_a12_plan_owner_routing.sql`, 아직 어느 환경에도 적용되지 않은 이 PR의 파일)에 `BEFORE UPDATE` 트리거 `app_private.tasks_keep_plan_owner`를 추가한다. `kind='PLAN'`·`payload.planOwnerHandle` 존재(A12가 배정한 업무)이고, 상태가 `open`으로 돌아가면서 `assigned_to = claimed_by`인 '수령자 복사' 배정이 null로 지워지는 순간 `app_private.plan_owner_agent()`로 배정을 되돌린다. 총괄이 없으면(`null`) 기존처럼 배정 없이 둔다. (2) `app_private.submit_user_input_impl`의 `search_path`를 `public`→`''`로 고정한다(AGENTS.md §4). 본문 객체 참조는 모두 `app_private.*`로 한정되어 있고 남는 것은 `pg_catalog`뿐이다.
- **이유**: 2026-12-13 `/agent` 업무 `32c160bb`(“[자동 수정 R2] PR #40 리뷰 지적 검토 및 수정”)의 R2 리뷰 풀은 뮤즈 `pass`·큐 `unverifiable`이었지만, PR #40의 GitHub Codex 리뷰(run at `ea14c00`)에 **P1 미해결 2건**이 남아 있었다. 두 지적 모두 코드로 확인해 **타당**했다: ① `v1_claim_task`는 수령자를 `assigned_to`에 복사하고, 배정이 풀리는 세 경로(P2 `reclaim_expired_leases_impl`, P2 검수 되돌림, P3 `report_task_failure_impl`)가 `assigned_to = claimed_by`이면 null로 되돌린다 — lmb가 가져간 PLAN이 임대 만료나 재시도 가능한 실패 뒤 배정 없이 open이 되어 모든 에이전트 목록에 다시 나타나고 `orchestrate` 권한자가 먼저 가져갈 수 있었다(D-069의 취지 위반). 수정 전 새 테스트가 `expected null to be <lmb id>`로 **실제로 실패**함을 확인했다. ② 새로 추가한 `SECURITY DEFINER` 함수가 `search_path = public`이었다.
- **세 경로를 모두 복제하지 않은 이유**: P2·P3의 긴 함수 본문을 이 마이그레이션에 다시 복사하면 본문이 갈라져 이후 변경에서 조용히 되돌아갈 위험이 있다. 배정이 풀리는 순간은 세 경로가 모두 같은 형태(`assigned_to = claimed_by` → null, `claimed_by` → null)이므로 트리거 한 곳에서 잡고, 대상은 A12가 배정한 PLAN 업무로 좁혔다.
- **영향**: A12가 만든 PLAN 업무의 회수·재시도 결과만 달라진다(배정이 총괄에게 남음). 그 밖의 업무·상태 전이·응답 필드·권한·비용 변화 없음. 관리자가 PLAN을 대신 가져가는 경우(`assigned_to = lmb`, `claimed_by = admin`)에는 조건이 성립하지 않아 기존처럼 `assigned_to`가 lmb로 유지된다.
- **검증**: `INTEGRATION` — `A12 plan owner routing` 3건 추가: ① lmb 수령 → 임대 만료 → 관리자 회수 후 `status=open`·`claimed_by=null`·`assigned_to=lmb`, msk·agent2 목록 미노출, lmb 재수령 성공 ② lmb 수령 → `MISSING_INPUT`(재시도 가능 실패) 후 `assigned_to=lmb`, agent 목록 미노출 ③ `payload.planOwnerHandle`이 없는 PLAN 업무는 회수 후 `assigned_to=null`(기존 동작 유지). 수정 전 ①②가 실패, 수정 후 통과. 전체 `npx vitest run --no-file-parallelism` **32파일 434건 통과**, `npm run lint`(오류 0) · `npm run typecheck` · `npm run build` · `npm run scan:dist` 통과.
- **확인하지 않은 것**: 호스팅 Supabase 미적용이라 운영 DB에서의 동작·REAL-APP 왕복은 미검증. R2 리뷰 풀(뮤즈)은 GitHub status API 403으로 CI를 직접 조회하지 못해 보고 기준으로만 pass를 적었다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-073 임대 간격은 임대 최대를 넘지 않게 자른다 (큐 풀 지적 회귀)

- **결정**: `app_private.lease_interval_minutes(p_entity)`가 `least(기존 값, app_private.lease_max_minutes(p_entity))`를 돌려주게 한다(A13 마이그레이션 `20261213040000_lease_interval_60.sql`의 함수 본문 한 곳만 수정). 우선순위(엔티티 meta > 활성 정책 > 기본 60분)와 임대 최대(선언 120분·clamp로 실효 100분)는 그대로다. `claim_task_impl`·`heartbeat_lease_impl` 본문은 복제하지 않았다.
- **이유**: 2026-12-13 11:31 KST 큐 풀(황우석) 리뷰 지적(task 3566eaa9·report 3c9bc7bb). 활성 정책 `limit.lease_max_minutes=30`이고 `lease_interval_minutes` override가 없으면 간격이 60분이라 최초 선점이 `locked_until = now()+60분`이 되고 응답 `leaseMaxAt`은 `+30분`이 되어, 선점 직후부터 상한을 30분 넘겼다. heartbeat는 상한 이후 `LEASE_MAX_REACHED`만 돌려주고 이미 잡힌 `locked_until`은 그대로 두며, 회수는 `locked_until` 기준이라 넘긴 임대가 최대 30분 더 살아 있었다. 기본값이 20분이던 때도 간격>상한 조합은 깨졌지만, 20→60으로 바뀌면서 상한 20~59분의 정상 설정이 새로 영향권에 들어왔다.
- **왜 claim 쪽이 아니라 간격 함수인가**: 간격 값은 선점(`locked_until`)과 하트비트 연장이 함께 쓰는 유일한 출처이고, 여기서 자르면 응답 `leaseExpiresAt`·`leaseMaxAt`과 DB `tasks.locked_until`이 같은 상한을 가리킨다. claim 함수를 복사해 clamp를 넣는 방식은 P2·A02 본문을 이 마이그레이션에 중복시켜 이후 변경에서 조용히 갈라질 위험이 있다.
- **테스트로 확인한 것**: 회귀 INTEGRATION 1건(`A13 default lease interval` — 정책 `limit.lease_max_minutes=30`·간격 override 없음)이 수정 전 `expected 1797134386445 to be less than or equal to 1797132586445`(+60분 vs +30분)로 실제 실패했고, 수정 후 통과한다. 확인 항목: 응답 `leaseExpiresAt ≤ leaseMaxAt`, 저장값 `locked_until - lease_started_at = 30분`, 하트비트 연장도 상한 이하. 파일 전체 212건 통과.
- **영향**: 간격이 상한보다 큰 설정에서만 간격이 짧아진다(그 경우 어차피 하트비트가 상한에서 잘려 왔다). 기본 설정(간격 60·상한 100)은 동작 변화 없음. 응답 필드·오류 코드·회수 로직·권한·비용 변화 없음.
- **명세 차이**: `MASTER_SPEC.md` §8의 "기본 임대 20분" 서술은 이번에도 고치지 않았다(AGENTS.md §6: 원문 유지·변경은 별도 승인). 현재 코드(마이그레이션)는 기본 60분, 명세는 20분이며, 명세 변경은 사용자 승인 후 별도 PR이 필요하다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용 → 운영 DB에서 간격>상한 조합의 실제 동작은 미검증. REAL-APP 아님.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)
## D-074 모바일 홈의 첫 화면에 긴급 건수와 업무 상태를 함께 표시

- **이유** — 390×844 Chromium에서 실패 1건·승인 1건·긴급 알림 2건을 담은 동일한 관리자 fixture로 측정했다. 기존 홈의 첫 업무 상태 숫자는 위에서 805 CSS px 지점에 있어 하단 탭에 가렸다.
- **결정** — 기존 900px 분기 안에서 홈 제목 옆에 새 업무 요청을 놓고, 긴급 항목 세 종류와 업무 상태 네 가지를 바로 표시한다. 집계 상세에는 관측 시각과 산출 근거를 둔다. 기존 위젯은 설정에 저장된 순서대로 요약 행을 제공하며, 행을 열면 본문·출처·원본 링크를 볼 수 있다. 공통 관리자 헤더의 긴 설명은 ‘화면 안내’로 열고, 홈에서 새 업무 요청을 누르면 대화의 작성 양식이 펼쳐진다.
- **영향** — 관리자 화면의 탐색과 배치가 바뀐다. 서버 집계, 업무 접수 및 승인 절차는 기존 RPC를 사용한다. 집계를 읽지 못한 경우 수치 칸에는 ‘—’를 표시한다.
- **검증** — 변경 후 같은 fixture의 첫 업무 상태 숫자는 357 CSS px에 표시된다. Chromium·WebKit에서 320·390·430·768·900px로 집계 상세, 실패 위젯, 개별 업무 열기·닫기, 새 요청 작성까지 확인했다. 정적 빌드의 9개 해상도 Chromium 스모크와 모바일 전용 UNIT/MOCK 회귀를 함께 실행한다.
- **승인 상태** — 2026-12-13 사용자 요청으로 구현. 운영 반영은 PR 검토 후 승인 대상이다.

## D-075 agent 역할의 읽기 전용 조회 — 보고서·스레드·일감 현황

- **결정**: `agent` 역할이 보고서 목록·원본, 통합 채팅 스레드 목록, 전체 일감 현황을 읽을 수 있게 읽기 4종만 넓힌다(새 마이그레이션 `20261213060000_a15_agent_readonly_reads.sql`, P6 정의를 그대로 옮기고 역할 판정과 필터만 바꾼 `CREATE OR REPLACE`). `role <> 'admin'` → `role not in ('admin','agent')`.
- **이유**: 2026-12-13 이명박 님이 승인한 EXECUTE 업무 `1500ccb0`(총괄 `lmb` 경유 지시). 지금은 부이→키링→장도연 인계 내역과 누가 어떤 일감을 점유 중인지 AI 실행자가 확인할 수 없어, 앞 단계 결과를 읽지 못한 채 같은 일을 다시 조사하거나 남의 임대를 건드릴 위험이 있었다. AGENTS.md §1의 “에이전트는 자신의 권한을 스스로 바꾸지 않는다”는 사용자 승인 범위 안이므로 예외가 아니다 — 다만 요청 범위(읽기) 밖으로 넓히지 않는다.
- **민감 표식**: 보고서 `body`·일감 `payload`에 `restrictedToAdmin: true`가 있으면 agent 응답에서 제외한다. v1_list_reports·v1_list_tasks 는 count 와 목록 모두에서 빼고, v1_get_report 는 agent 에게 `NOT_FOUND`로 존재도 숨긴다. v1_list_threads 의 `messageCount`·`lastMessageAt`·`lastMessage` 미리보기도 같은 기준으로 거른다. 표식이 없는 기존 보고서·일감은 팀 공개로 본다(지금까지 관리자만 읽었으므로 새 노출이 생기지만, 그것이 이번 요청의 목적이다). 직접 항목뿐 아니라 중첩된 경로(수정본·답변·연결 일감·선행 일감·메시지 본문·agent 업무 피드)도 함께 거른다 — 아래 R1.
- **허용(agent 읽기)**: `v1_list_reports` · `v1_get_report` · `v1_list_threads` · `v1_list_tasks` — 4종만. 채팅 메시지 본문 `v1_list_thread_messages` 의 **판정은 넓히지 않았다**: 대화 목록은 보이지만 본문은 기존 `thread_visible`(관리자, 그 스레드의 보고서 작성자, 열린 업무·본인 수령·본인 배정·원 개설 실행자)만 읽는다(R1에서 바뀐 것은 판정이 아니라 본문의 `restrictedToAdmin` 표식 필터다).
- **계속 관리자 전용(금지)**: 설정 조회·변경(`v1_get_settings`, `v1_set_notification_preferences`), 승인·검수(`v1_decide_approval`, `v1_review_task`), 취소(`v1_cancel_task`), 바인딩·앱(`v1_register_app_binding`, `v1_observe_binding_availability`, `v1_list_bindings`), 스모크·레거시 생성(`v1_create_smoke_task`, `v1_import_legacy_batch`), 운영·백업·보존·비상정지(`v1_get_ops_summary`, `v1_list_backup_manifests`, `v1_record_backup_manifest`, `v1_apply_retention_policy`, `v1_emergency_stop`, `v1_clear_emergency_stop`), 학습 제안 평가·승격·롤백, 이관 컷오버 승인·롤백. `v1_list_agent_tasks`(자기 일감)·claim·heartbeat·submit·report_task_failure·풀 라우팅도 그대로다.
- **화면**: `/tasks`·`/reports`·`/chat` 만 agent 에게 열었다(`AdminGate allowAgent`). agent 화면에서는 검수·취소·답장·새 업무 요청 같은 쓰기 조작을 내지 않고 “읽기 전용” 안내를 보여 준다. `/approvals`·`/settings`·`/apps` 등은 지금처럼 관리자 전용 게이트에서 거절한다. 화면 숨김은 권한이 아니며 서버 RPC가 최종 판정한다(AGENTS.md §4).
- **영향**: 응답 필드·타입·페이지 계산 변화 없음. agent 의 읽기 범위만 넓어지고, restrictedToAdmin 표식이 있는 항목은 새로 노출되지 않는다. 비용·RLS·grant 변화 없음(app_private 직접 접근은 계속 거절).
- **검증**: `INTEGRATION` `A15 agent read-only reads` 4건 — ① agent 가 4종을 ok:true 로 읽고 admin 응답과 같은 항목을 본다(잘못된 필터는 VALIDATION_ERROR) ② `v1_get_settings`·`v1_cancel_task`·`v1_list_bindings`·`v1_get_ops_summary`·`v1_decide_approval` 5종이 agent 에게 FORBIDDEN ③ restrictedToAdmin 보고서는 agent 목록·원본에서 빠지고 admin 에게는 보인다 ④ restrictedToAdmin 일감·스레드 미리보기가 agent 응답에서 빠진다. `UNIT/MOCK` `A15 agent read-only screens` 4건 — /tasks 목록·상세에서 검수·취소 버튼 없음, /reports 목록, /chat 목록·작성창 없음, /approvals 는 agent 에게 계속 거절. 기존 P6 테스트의 “agent FORBIDDEN” 기대 3곳은 새 계약에 맞춰 viewer 거절 + agent 읽기 허용으로 바꿨다(기대값 완화 아님 — 요구사항이 바뀐 부분만 교체).
- **확인하지 않은 것**: 호스팅 Supabase 미적용(마이그레이션 파일만) → 운영 DB의 실제 agent 세션 왕복은 미검증, REAL-APP 아님. 브라우저 스모크는 공개 라우트만 검사하므로 로그인한 agent 화면의 시각 확인은 별도다.
- **상태**: INTEGRATION_PASS · UNIT_PASS (호스팅 DB 미적용)

### D-075 R1 — restrictedToAdmin 의 중첩 경로를 막는다 (2026-12-13)

- **리뷰 지적**: 큐 풀(P1)·뮤즈 풀이 같은 문제를 두 방향에서 지적했다 — 위 표식이 **직접 항목**만 거르고 ① `v1_get_report` 의 revisions(restricted 수정본 summary·작성자·시각)·answers(restricted 원본의 summary)·taskDetail(연결 일감 제목·목표) ② `v1_list_thread_messages` 의 메시지 본문(기존 A04 는 `thread_visible` 만 확인) ③ `v1_list_tasks` 의 dependsOn·`v1_list_threads` 의 rootTask·openTasks·정렬 시각 ④ 기존 `v1_list_agent_tasks` 피드로 새어 나간다. 황우석 님은 고정 head `e5b133b`에서 로컬 PGlite 의 agent RPC로 재현했다.
- **판단**: 네 경로 모두 타당한 결함이다. 표식이 붙은 항목은 “관리자 전용”이므로 agent 에게 제목·요약·시각·집계만 보이는 것도 노출이다. 직접 경로와 같은 원칙(존재도 숨김)을 중첩 경로에도 적용한다.
- **수정**: `app_private.restricted_to_admin(jsonb)` 한 곳으로 판정을 모으고, `v1_get_report`(수정본·답변·taskDetail·report.task) · `v1_list_reports`(report.task) · `v1_list_tasks`(dependsOn·waitingOn) · `v1_list_threads`(rootTask·openTasks·정렬 시각) · `v1_list_thread_messages`(메시지 본문) · `v1_list_agent_tasks`(restricted 일감 제외)에서 같은 기준으로 거른다. 응답 필드·타입·페이지 계산·정렬 규칙은 그대로 두고 값만 비운다(agent 에게는 `null`/`[]`/`0`).
- **화면**: agent 가 관계 없는 스레드를 열면 서버가 `FORBIDDEN`(THREAD_NOT_VISIBLE)을 돌려주는데, 이를 오류 배너로 띄우면 고장처럼 보인다. `/chat` 은 읽기 전용 역할에게 “본문은 대화 관계자와 관리자만 볼 수 있습니다” 안내로 보여 주고 오류 배너를 내지 않는다(권한은 서버가 계속 판정).
- **검증**: `INTEGRATION` `A15 agent read-only reads` 를 4건 → **9건**으로 늘렸다. 추가 5건: ① restricted 수정본·답변·연결 일감 제목·taskDetail 이 agent 응답에서 빠지고 admin 에게는 보인다 ② 대화를 볼 수 있는 agent 도 restricted 메시지 본문은 못 읽는다 ③ 스레드 요약의 openTasks·rootTask·lastMessageAt 이 restricted 를 빼고 계산된다 ④ 일감 목록의 dependsOn·waitingOn 이 restricted 선행을 빼고 계산된다 ⑤ restricted 일감은 agent 업무 피드에 오르지 않는다. `UNIT/MOCK` `A15 agent read-only screens` 는 4건 → **5건**(agent 가 관계 없는 스레드를 열 때 오류 배너 대신 읽기 전용 안내).
- **확인하지 않은 것**: 호스팅 Supabase 미적용은 그대로다(REAL-APP 아님). `v1_claim_task` 는 이번에 바꾸지 않았다 — restricted 일감의 id 는 위 필터로 어떤 agent 응답에도 나오지 않으므로 추측으로만 도달할 수 있고, claim 판정 변경은 이번 리뷰 범위(읽기 노출) 밖이라 후속 결정으로 남긴다.
- **상태**: INTEGRATION_PASS · UNIT_PASS (호스팅 DB 미적용)

### D-075 R2 — 임대 문맥의 restricted 선행 결과를 막는다 (2026-12-13)

- **리뷰 지적**: 자동 수정 R2 일감(`20853b60`)의 큐 풀 리뷰는 **고정 head `e5b133b`** 기준으로 ① `v1_get_report` 의 revisions·answers ② `v1_list_thread_messages` 의 메시지 본문 누출을 다시 지적했다. 같은 일감의 뮤즈 풀 리뷰는 `9e6ba6e` 재검토 결과 `pass`(네 경로 해결, 새 회귀 없음)였다.
- **판단**: 큐 지적 2건은 **R1에서 이미 반영된 내용**이라 현재 head `9e6ba6e` 에서는 재현되지 않는다(인용한 줄 번호 `:199-203`·`:231-246` 은 `e5b133b` 판본의 위치와 일치 — 리뷰가 R1 이전 head를 고정해 본 것). 다만 같은 종류의 **남은 간접 경로**가 하나 있어 함께 막았다: `v1_get_task_context`(A03)가 임대한 업무의 `depends_on` 선행 결과를 제목·요약·본문·시각까지 붙여 주므로, 그 선행이 restrictedToAdmin 이면 agent 가 관리자 전용 결과를 읽을 수 있었다(로컬 PGlite agent RPC로 재현 → 수정 후 회귀 테스트로 고정).
- **수정**: A15 마이그레이션 끝에 `v1_get_task_context` 를 `CREATE OR REPLACE` 로 다시 정의하고, 선행 결과 조회에 `(v_actor.role = 'admin' or not app_private.restricted_to_admin(t.payload))` 한 줄을 더했다. 판정·예산(12288B)·필드·정렬·limit 은 A03 그대로다.
- **검증**: `INTEGRATION` `A15 agent read-only reads` 를 9건 → **10건**. 추가: restricted 선행 일감의 결과(보고서 id·제목·요약·시각)가 agent 임대 문맥의 `predecessors` 에서 빠지고 admin 에게는 그대로 보인다. R1 지적 재현 테스트(revisions·answers·메시지 본문)도 현재 head에서 통과함을 확인했다.
- **R2 재검토 반영(코난, `bef9e1e` 지적 · 커밋 `fix(access): 임대 문맥의 제한 보고서 본문도 가린다`)**: R2 수정이 `v1_get_task_context` 선행 조회에서 **일감 payload만** 검사하고 보고서 `r.body`는 검사하지 않아, 제한 표식 없는 일감에 달린 `restrictedToAdmin: true` 보고서(요약·본문)가 agent 에게 노출되는 경로가 남아 있었다(P1). 같은 `where` 절에 `and (v_actor.role = 'admin' or not app_private.restricted_to_admin(r.body))` 한 줄을 더하고, 일감은 공개·보고서만 제한인 경우를 고정하는 INTEGRATION 1건(`A15 agent read-only reads` R2b)을 추가했다. 수정 전에는 agent 응답 `predecessors` 가 1건으로 채워져 실패하고, 수정 후 통과함을 확인했다(admin 에게는 그대로 보인다). A15 INTEGRATION은 **11건**이 되었다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(REAL-APP 아님). R2 리뷰 원문은 `/agent` 패킷에서 길이 상한으로 잘려(`payload.reviews` 가 `"고정 head e5b133b78be545a` 에서 절단) 후반부 항목은 확인하지 못했다.
- **상태**: INTEGRATION_PASS · UNIT_PASS (호스팅 DB 미적용)

## D-076 관리자 비밀번호 지정은 Edge Function + service_role 전용 RPC로만 한다

- **결정**: (1) **본인 비밀번호 변경**은 `/settings` 맨 위의 '내 비밀번호 변경' 카드에서 `supabase.auth.updateUser({ password })`로 처리한다. 이 카드는 `AdminGate` **밖에** 두어 admin·agent·viewer 모두 자기 계정의 비밀번호를 바꿀 수 있게 하고, 대상 계정을 고르는 입력은 두지 않는다(본인 세션에만 적용되는 API다). (2) **관리자에 의한 에이전트 비밀번호 지정**은 새 Edge Function `supabase/functions/admin-update-password`가 수행한다. 함수는 Authorization 헤더의 JWT를 GoTrue로 검증해 호출자 uid를 얻고, service_role로 새 RPC `public.v1_admin_authorize_password_target(p_caller_auth_user_id, p_target_entity_id)`를 호출해 ① 호출자 `role='admin'·status='active'` ② 대상 `kind='agent'`(admin/viewer 불가) ③ 대상 `auth_user_id` 연결 여부를 서버에서 다시 판정한 뒤, `auth.admin.updateUserById`로 비밀번호를 바꾸고 `public.v1_record_entity_password_change(...)`로 감사 이벤트(`entity.password_change`)를 남긴다. (3) 두 공개 RPC는 `public`/`anon`/`authenticated`에서 execute를 회수하고 **service_role에만** 준다. 새 마이그레이션 `20261213070000_a16_admin_password_provisioning.sql`은 함수 3개(`app_private.agent_password_target` 헬퍼 + 공개 2개)만 추가하며 테이블·RLS·기존 RPC·`v1_whoami`·`entities.role` 구조를 바꾸지 않는다. (4) 화면은 `/agents` 상세(관리자 전용)의 '계정 비밀번호' 폼이 Edge Function을 호출하고, 401/403/404/422/502를 성공으로 표시하지 않는다.
- **이유**: 2026-12-13 사용자 직접 지시(`a5378ce5`, “admin@aurora.com 하고픈데 슈퍼관리자계정 프론트0베이스말고 비번도 좀 변경가능한 화면도 만들고파”). 에이전트 계정 이메일은 내부용 주소(`@pickle.com`·`@cue.com`·`@muse.com`·`@keyring.com`·`@vooy.com`·`@aurora.local`)라 비밀번호 재설정 메일이 닿지 않아, 관리자가 직접 지정하는 경로가 실질적인 복구 수단이다. 동시에 제약대로 클라이언트가 `auth.users`를 직접 수정하지 않고(브라우저 `updateUser`는 본인만), service_role 키를 저장소·브라우저·PR에 두지 않으며, 요청 본문의 임의 user id를 신뢰하지 않는다(대상은 entity id로만 받고 `auth_user_id`는 서버가 찾는다).
- **권한 경계**: `authenticated`(브라우저)는 두 RPC의 실행 권한 자체가 없어 직접 호출이 불가능하고, agent 세션이 Edge Function을 호출하면 함수 내부 판정이 `FORBIDDEN`(42501)을 던져 **403 FORBIDDEN**으로 끝난다. 화면 숨김은 권한이 아니므로 서버 판정을 별도 테스트로 고정했다(AGENTS.md §4).
- **영향**: 새 public RPC 2개(둘 다 service_role 전용, 테이블 grant·RLS 변화 없음). `/settings`는 관리자 전용 화면에서 “본인 비밀번호 카드 + 나머지 관리자 영역(AdminGate)” 구조가 된다 — 비관리자는 카드만 보이고 나머지는 기존과 같은 거절 문구다. `/agents` 상세에 관리자 전용 폼이 붙는다. Edge Function은 **별도 배포**가 필요하며, 배포 전에는 폼이 404를 '함수가 배포되지 않았습니다'로 정직하게 표시한다. 관리자 계정(`admin@aurora.com`)의 이메일·비밀번호는 이 일감에서 바꾸지 않는다.
- **검증**: `INTEGRATION` — `tests/integration/passwordAdmin.test.ts` 9건: ① authenticated·anon의 RPC 실행 권한 없음(permission denied) ② 두 RPC `prosecdef=true`·`proconfig=search_path=""` ③ admin+에이전트 → 대상 `auth_user_id` 반환 ④ agent·viewer 호출자 `FORBIDDEN` ⑤ 연결 안 된 auth uid `FORBIDDEN` ⑥ admin·viewer·없는 엔티티 대상 `TARGET_NOT_AGENT` ⑦ `TARGET_UNLINKED`·`TARGET_ARCHIVED` ⑧ 감사 이벤트가 actor=admin·target=agent·`{outcome, via, actorRole, targetKind}`만 남고 이메일이 없음 ⑨ 감사 기록도 admin만, outcome은 success/failed만. `UNIT/MOCK` — `tests/unit/passwordAdmin.test.ts` 15건(401·403·422·400·405·502, 성공 시에만 setPassword/record('success'), 감사 실패가 성공을 뒤집지 않음, 감사 실패가 응답 `audit:'failed'`·경고·로그로 드러남), `tests/unit/passwordPolicy.test.ts` 7건(길이·공백·72바이트·확인 불일치, rate-limit 문구가 정책 문구보다 먼저 분류됨), `tests/unit/passwordUi.test.tsx` 11건(agent의 본인 변경 가능·타 계정 UI 없음, 확인 불일치·서버 거절을 성공으로 표시하지 않음, 감사 실패 경고 표시, 호출 예외 표시, `/agents`에서 agent 세션은 폼 미노출·관리자는 노출, Edge Function 호출 인자·404 안내). 전체 `npx vitest run --no-file-parallelism` **36파일 476건 통과**(INTEGRATION 222 · UNIT/MOCK 254). `npm run lint`(오류 0) · `npm run typecheck` · `npm run build` · `npm run scan:dist` 통과.
- **R1 리뷰 반영(2026-12-13, PR #45)**: ① **감사 기록 실패를 조용히 삼키지 않는다.** `handleAdminPasswordRequest`는 성공·실패 응답 모두 `audit: 'recorded' | 'failed'`를 싣고, 기록이 실패하면 `log`(기본 `console.error`)로 남기고 200 응답에 `warning`을 붙인다. 비밀번호는 GoTrue에서 이미 바뀐 뒤라 성공을 실패로 뒤집을 수 없지만, 감사 공백을 숨기지 않는다는 계약을 테스트로 고정했다(`가짜 기록 실패` 2건). ② `mapPasswordUpdateError`의 rate-limit 분기를 일반 `password` 분기 앞으로 옮겼다 — "Password rate limit exceeded" 같은 오류가 정책 오류로 오분류되어 재시도 대신 같은 값을 다시 넣게 하던 문제다. ③ `/agents` 비밀번호 폼이 `updateAgentPassword` 예외를 잡아 오류로 보여 주고, `audit:'failed'` 경고를 성공 안내와 함께 표시한다.
- **확인하지 않은 것**: ① 호스팅 Supabase에 마이그레이션 미적용(운영 DB에서의 판정 미검증) ② Edge Function 미배포(실제 GoTrue·Auth Admin 호출 왕복 미검증) ③ **실제 계정의 비밀번호를 바꾸고 재로그인하는 REAL-APP 확인은 하지 않았다** — 관리자 자격과 전용 테스트 계정이 없고, 실사용 계정(msk@pickle.com·admin@aurora.com)의 비밀번호를 이 일감에서 바꾸는 것은 제약 밖이다. ④ 실제 에이전트 계정 15명의 `auth_user_id` 연결 상태는 확인하지 못했다.
- **상태**: INTEGRATION_PASS · UNIT_PASS (호스팅 DB·Edge Function 미배포, REAL-APP 미검증)

---

## D-077 /agent 업무 payload는 자르지 않고, payload.reviews는 풀별 본문 전문으로 보여 준다

- **결정**: `/agent` 업무 패킷의 `payload` 표시에서 `JSON.stringify(payload).slice(0, 200)`을 없애고, 새 `TaskPayloadCard`(`src/features/agent/TaskPayloadCard.tsx`)로 ① `payload.reviews`를 풀(뮤즈·큐)·판정·본문으로 펼쳐 본문 전문을 `<pre>`로 보여 주고 ② payload JSON 전체를 접기/펼치기로 두고 ③ 리뷰 1건과 payload 전체를 복사하게 한다. 업무 Markdown 사본(`buildTaskBriefMarkdown`)에는 `## 리뷰` 절을 더해 리뷰 본문 원문을 넣는다(기존 `## 원본 payload` JSON 블록도 유지). 파싱은 `src/features/agent/taskPayload.ts`의 `payloadReviewEntries`가 맡고, 저장 형식(`payload.reviews`)은 바꾸지 않는다.
- **이유**: 2026-12-13 13:15 KST 제보(머스크, task ce631250) — 자동 수정 일감의 큐 리뷰(4,105자)가 4,000자 부근에서 끊긴 채 전달돼 '수정 필요' 뒤의 지적을 놓쳤다. 화면은 `AgentPage.tsx:1053`의 `slice(0, 200)`으로 첫 200자만 보여 리뷰 본문은 사실상 확인할 수 없었다.
- **잘림 위치 조사**: 저장소 안에는 `payload.reviews`를 자르는 곳이 없다. ① 저장은 `app_private.tasks.payload` jsonb(크기 상한 128KiB, `p1_core_schema` check) ② 읽기는 `app_private.task_json(t)`이 `t.payload`를 그대로 반환(`p1_rpc_smoke:85`), `v1_list_agent_tasks`·`v1_claim_task`도 같은 함수를 쓴다 ③ 남아 있는 4,000자 상한들은 보고서 요약·협업 메시지 본문(`v1_send_message`의 `left(v_text, 4000)`) 등 다른 경로다. 따라서 4,000자 잘림은 저장소 밖(외부 AI 앱이 페이지 패킷을 읽는 단계 또는 일감 생성 스크립트 `create_auto_fix`의 6,000자 상한)에서 생긴다. 저장소 안에서 할 수 있는 일은 화면·복사문에서 전문을 제공하는 것까지이며, 이번에 그 경로를 만들었다.
- **테스트로 확인한 것**: UNIT `tests/unit/taskPayload.test.tsx` 5건 — 4,500자를 넘는 리뷰 본문이 `<pre>`에 끝 문자까지(4,752자) 렌더됨, payload JSON 보기·전체 복사가 전문을 담음, 리뷰 1건 복사, 예전 모양(문자열 항목·summary/body 분리·빈 payload) 호환, Markdown 사본에 `## 리뷰`와 본문 끝 문장 포함. 전체 `npx vitest run --no-file-parallelism` **37파일 505건 통과**(A15·A16 병합 후 · INTEGRATION 238 · UNIT/MOCK 267).
- **영향**: payload 키·자료형·저장 형식 변화 없음 → 기존 일감도 그대로 읽힌다. 320px 모바일은 기존 `.pre-block`(white-space: pre-wrap, word-break: break-word, max-height·overflow: auto)을 쓰고 `.review-list`·`.payload-raw` 최소 스타일만 더했다.
- **번호**: D-074·D-075는 열린 PR #44·#45, D-076은 PR #46이 사용 중이라 D-077로 적는다.
- **확인하지 않은 것**: 실제 Android 기기 320px 렌더와 외부 AI 앱의 4,000자 수집 한계 자체는 저장소 밖이라 고치지 못했다(위치·근거만 남김). REAL-APP 아님.
- **상태**: UNIT_PASS

---

## D-078 쓰기 응답에서도 restrictedToAdmin 일감의 payload를 agent에게서 가린다

- **결정**: 새 마이그레이션 `20261213090000_a19_write_response_masking.sql`에서 ① `app_private.viewer_is_agent()`(현재 요청 실행자가 agent 역할인지 한 곳에서 판정)를 추가하고 ② `app_private.task_json`·`app_private.task_brief_json`이 호출자가 agent이고 일감 payload에 `restrictedToAdmin=true`가 있으면 `payload`를 `null`로 내려 보내게 하며 ③ `public.v1_claim_task`는 agent가 restricted 일감을 id로 수령하려 하면 idempotency 기록 전에 `NOT_FOUND`로 거절하고 ④ `public.v1_claim_next_task`는 후보·기존 임대 조회에서 agent에게 restricted 일감을 뺀다. 판정은 A15의 `app_private.restricted_to_admin(jsonb)`를 그대로 쓴다. 관리자 응답과 비-restricted 일감 응답은 그대로다.
- **이유**: 2026-12-13 일감 4c1377aa — A15는 읽기 경로 4종에만 마스킹을 넣었고 쓰기 응답(claim·claim_next·heartbeat·submit·report_task_failure·review)은 `task_json`이 payload를 그대로 돌려줬다(A15 주석에도 그렇게 적혀 있었다). agent가 restricted 일감을 id로 가져가면 제약·제출 조건 같은 민감 내용이 응답에 실렸다.
- **왜 함수 두 곳인가**: 쓰기 응답이 모두 `task_json`/`task_brief_json`을 거치므로(claim·heartbeat·submit·report_task_failure·review·cancel 등), 본문을 복제하는 대신 직렬화 두 곳에서 호출자 역할을 보게 했다. claim·claim_next만 후보/수령 판정이 따로 필요해 함수 본문을 교체했다.
- **이미 임대된 restricted 일감**: 임대·재시도 흐름을 깨지 않도록 heartbeat·실패 보고는 동작을 그대로 두고 payload만 가린다(회귀 테스트로 fromStatus claimed → toStatus open 확인).
- **테스트로 확인한 것**: INTEGRATION 5건 신규(`A19 write-response masking`) — agent의 restricted 일감 id 수령은 `NOT_FOUND`이고 업무는 open으로 남음(응답에 '관리자 전용 제약' 문자열 없음), admin은 같은 일감을 payload와 함께 정상 수령, 임대 중 표식이 붙으면 heartbeat·실패 보고 응답의 payload가 `null`이고 heartbeatCount 증가·재시도 상태 전이는 그대로, agent `v1_claim_next_task`는 restricted를 건너뛰고 admin은 받음, 비-restricted 응답은 변화 없음. 전체 `npx vitest run --no-file-parallelism` **36파일 508건 통과**(A19 R1 후 · INTEGRATION 246 · UNIT/MOCK 262).
- **영향**: agent 응답에서 restricted 일감의 payload만 `null`이 되고 다른 필드·상태·임대·오류 코드는 그대로다. 서비스/스케줄러(auth.uid() 없음)와 admin은 영향 없다.
- **번호**: D-074~D-077은 머지된 PR·열린 PR이 사용해 D-078로 적는다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(파일만 올림) → 운영 DB에서의 실제 응답은 미검증. REAL-APP 아님.
- **R1 리뷰 반영(PR #48, 큐·뮤즈 P1 2건)**: ① **멱등 재생 우회** — `v1_claim_next_task`가 저장된 응답을 restricted 재판정 없이 돌려줘, 일감을 받은 뒤 관리자가 표식을 붙이면 같은 request_id 재시도에서 예전 payload가 재생됐다. 이제 재생 직전에 현재 payload의 `restricted_to_admin`을 다시 보고 agent면 `NOT_FOUND`로 끝낸다(`v1_claim_task`는 게이트가 idempotency 기록보다 앞이라 이미 막힌다). ② **SECURITY DEFINER search_path** — 재정의한 `public.v1_claim_task`의 `search_path=public`을 `''`로 바꾸고 본문 참조를 스키마 한정으로 확인했다(AGENTS.md §4). 테스트 3건 추가(재생 우회·request_id 있는 restricted 수령 거절·idempotency 기록 없음·두 쓰기 RPC의 `search_path=""` 확인) → A19 8건, 전체 36파일 508건(INTEGRATION 246 · UNIT/MOCK 262).
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-079 /agent 확인 시각은 텍스트 입력 + ‘지금’ 버튼으로 받고 서버 형식으로 정규화한다

- **결정**: `/agent` 결과 제출과 실패/부분 결과 보고의 ‘확인 시각’ 입력을 `input type="datetime-local"`에서 공용 컴포넌트 `ObservedAtField`(`src/features/agent/ObservedAtField.tsx`)로 바꾼다. 텍스트 입력(`YYYY-MM-DD HH:MM`, `2026/12/13 9:05`, `202612130905` 허용)과 `지금` 버튼을 제공하고, 값은 `normalizeObservedAt`(`src/features/agent/observedAt.ts`)이 `YYYY-MM-DDTHH:MM`으로 정규화해 초안·임시 저장·제출 payload에 넘긴다. 서버 필드명(`observedAt`)·형식(문자열/null)·RPC 계약은 바꾸지 않는다.
- **이유**: 2026-12-13 13:15 KST 제보(머스크, task e08d58fc) — 확인 시각에 값이 입력되지 않아 `observedAt` 대신 비고 본문에 시각을 적어야 했다. 같은 날 13:40 KST 실제 브라우저(Chrome, aurora-2mc.pages.dev/agent)에서 재현: `datetime-local`에 `2026-12-13T13:40` 16자와 `202612131340` 12자를 입력했을 때 두 번 모두 “16 typed, none landed”·“12 typed, none landed”로 DOM 값이 비었다. 화면이 아니라 세그먼트 입력을 요구하는 `datetime-local`과 키보드·자동화 입력의 궁합 문제였고, 이 입력 방식은 외부 AI 앱이 붙는 `/agent`의 주 사용 경로를 막는다.
- **테스트로 확인한 것**: UNIT `tests/unit/observedAt.test.ts` 4건(텍스트·슬래시·압축 형식 수용, 2월 30일·24시·60분 거절, 표시 변환, 현재 시각 형식), UNIT `tests/unit/observedAtField.test.tsx` 4건(당시 기준 — 타이핑→초안 반영, ‘지금’→현재 시각, 복원된 초안 표시·재렌더 유지, 무효값 처리). R1에서 무경고 복원 금지·경고 해제 2건이 더해져 5건이 됐다. `tests/unit/agentFlow.test.tsx`의 제출 시나리오에 `확인 시각` 입력 → `p_result.observedAt: '2026-12-13T09:05'` 단언을 추가했다. 전체 `npx vitest run --no-file-parallelism` **38파일 509건 통과**(A15·A16 병합 후 · INTEGRATION 238 · UNIT/MOCK 271). 서버 payload 형식은 기존과 같다(문자열/null, `resultPayloadFromDraft` 변경 없음).
- **영향**: 같은 `/agent` 화면의 부분 결과 확인 시각(FailureReportCard)도 같은 컴포넌트를 써서 동작이 어긋나지 않는다. 기획 화면의 마감 시각(`PlanSubmitCard` `datetime-local`)은 이번 범위가 아니어서 그대로 두었다(후속 후보). 저장된 초안에 예전 형식 값이 있어도 입력란에 그대로 보이고, blur에서 정규화된다.
- **번호**: D-074·D-075·D-076은 main에 머지된 A12·A15·A16이 사용해 D-079로 옮겼다(P70 A17 브랜치가 처음 적은 D-076과 번호가 겹쳐 main 병합 때 정정).
- **확인하지 않은 것**: 실제 Android/iOS 기기 가상 키보드·터치 조작은 미검증(jsdom 컴포넌트 테스트와 CSS의 모바일 `min-height: 44px` 규칙으로만 확인). REAL-APP 아님.
- **상태**: UNIT_PASS (실기기 미검증)

---

## D-080 회의실은 기존 조회 RPC에서 확인한 업무를 좌석별로 표시한다

- **이유** — 관리자에게 각 에이전트가 가져간 업무, 배정을 받고 기다리는 업무, 최근 활동의 근거를 한 화면에서 제공한다.
- **계약** — `/meeting-room`은 관리자 화면이다. A11·A14의 `public.v1_list_agents(100)`에서 인력과 최근 활동 기록을 읽고, A15의 `public.v1_list_tasks`에서 `claimed`와 `open`을 상태별로 100건씩 읽는다. 비공개 스키마의 테이블이나 A16 계정 관리 기능을 직접 호출하는 경로는 추가하지 않는다.
- **판정** — 선점 상태는 `claimedBy`, 준비 상태의 배정은 `assignedTo`로 에이전트 ID에 연결한다. 조회 시각(기기 시계)에 이미 만료됐거나 만료 시각을 모르는 임대는 따로 표시한다. 시간은 KST다. 같은 업무가 두 번 관측되면 최신 `updatedAt`을 사용한다. 업무 조회는 여러 RPC이므로 호출 사이에 상태가 바뀔 수 있다.
- **영향** — 운영 DB 변경 없이 기존 관리자 권한으로 조회한다. 최초 진입과 새로고침 때 읽으며, 사용자가 ‘1분마다 갱신’을 켜면 보이는 탭에서만 재조회한다. 연결이 실패하면 서버 오류와 재시도 동작을 제공한다.
- **검증** — UNIT/MOCK에서 동명이인·임대 만료·미확인·중복·페이지네이션·오류·권한·좌석 전환·자동 갱신을 검증한다. 브라우저 스모크에는 회의실 딥링크·새로고침·휴대폰 메뉴를 추가했다.
- **승인 상태** — 2026-12-13 사용자 요청으로 구현. 운영 반영은 PR 검토 후 승인 대상이다.

---

### D-080 후속 — 좌석에 등록 앱 아이콘을 표시한다

사용자 요청에 따라 좌석과 선택 상세에 같은 앱 아이콘을 표시한다. 관리자용 `public.v1_list_bindings`의 `agentId`와 `appName`으로 인력에 연결한다. 서버 순서에서 인식한 첫 앱을 대표로 쓰고, 상세에는 인식한 앱 이름을 중복 없이 표시한다. 사용자가 비활성화한 바인딩과 종료·비활성 생애주기는 제외한다. 등록이 없거나 조회할 수 없으면 이름 아바타로 업무 현황을 계속 표시한다.

스토어 등록 아이콘은 `public/app-icons/`에 100×100 JPEG로 보관한다. [피클](https://apps.apple.com/kr/app/id6795790129) · [키링](https://apps.apple.com/kr/app/id6829167734) · [부이](https://apps.apple.com/kr/app/id6800661620) · [뮤즈](https://apps.apple.com/kr/app/id6760173601) · [큐](https://apps.apple.com/kr/app/id6808613358)

검증은 바인딩 목록 RPC를 읽는 PGlite INTEGRATION과 좌석·상세 이미지를 확인하는 UNIT/MOCK으로 수행한다. 운영 반영은 사용자 PR 검토 대상이다.

**R1(후속 PR)** — `v1_list_bindings`는 `p_limit`만 받고 offset·total이 없어 100건을 넘으면 조용히 잘린다. DB 계약을 바꾸지 않고, 응답이 100건이면 `appsTruncated`로 화면에 경고를 띄운다(100/99건 UNIT 테스트 2건). 실제 페이지 조회는 RPC 변경이 필요해 후속 후보로 남긴다.

## D-081 대화 읽기와 폼 조작을 좁은 화면에서도 구분한다

- **이유** — 긴 제목 옆의 ‘목록으로’가 320px에서 세 줄로 갈라지고, 휴대폰의 답장 폼이 메시지를 가렸다. 인력 상세와 설정에서는 비밀번호 확인 입력란과 저장 버튼이 맞닿았다.
- **결정** — 공통 화면의 한글은 어절 단위로 줄을 바꾸고 한 줄보다 긴 URL·식별자는 영역 안에서 나눈다. 대화의 목록 복귀와 업무 상태는 제목 위에 둔다. 연결 업무 제목이 대화 제목과 다르면 전문을 별도로 표시한다. 휴대폰의 답장 폼은 접어서 읽고 펼쳐서 쓰며, 초안은 스레드에 귀속된다.
- **영향** — 폼의 필드 사이에는 16px, 공통 버튼 그룹에는 12px를 둔다. 두 테마에서 주 동작은 단색 버튼으로 표시한다. 인력 상세의 비밀번호 폼과 관련 화면 이동은 별도 영역으로 두며, 승인·일정·계획 작성도 공통 간격을 사용한다. 데이터 조회·변경 계약은 기존과 같다.
- **검증 및 승인** — 브라우저 스모크에서 모의 관리자 계정으로 대화의 실제 텍스트 줄 수, 긴 URL의 너비, 입력란·버튼 간 거리와 터치 높이를 측정한다. 초안 접기·복원은 UNIT/MOCK으로 검사한다. 사용자 요청으로 구현했으며 운영 반영은 PR 검토 후 결정한다.

## D-082 머스크·뮤즈 코딩 로드밸런싱과 자기 PR 리뷰 금지(교차검증)

- **결정**: (1) **코딩 역량을 뮤즈에게도 준다.** `entities.meta.capabilities`에서 `js`(잡스)·`kn`(코난)에 `develop`·`code_change`·`pr_create`·`bug_fix`를 더하고, `msk`(머스크)에 `code_review_muse`를 더한다. 같은 값을 각자의 바인딩 `meta.capabilities`에도 맞춘다. 부이(`jhd`·`jjh`)·큐·키링의 역량은 건드리지 않으므로 코딩·뮤즈 리뷰를 가져갈 수 없다. (2) **판정은 한 곳, `app_private.claim_task_eligible`.** 리뷰 역량(`code_review_muse`·`code_review_cue`)을 요구하는 일감은 **리뷰 대상 코드를 쓴 실행자 본인**이 수령할 수 없다(`false`). 작성자는 ① 선행(`depends_on`) 중 코딩 역량 일감 전부의 `claimed_by`/`assigned_to` ② 없으면 `payload.fixTaskId`·`codingTaskId`·`targetTaskId`가 가리키는 코딩 일감 ③ 없으면 부모 일감이 코딩 일감일 때 그 실행자 ④ 없으면 같은 `payload.prNumber`의 가장 최근 코딩 일감 실행자 순으로 찾는다. 관리자(`role='admin'`)는 사람의 최종 판단이라 예외다(기존 규칙과 같다). (3) 새 헬퍼 5개(`coding_capabilities`·`review_capabilities`·`is_coding_task`·`is_cross_review_task`·`review_coding_authors`)와 `payload->>'prNumber'` 인덱스를 같은 마이그레이션에 둔다. 테이블 구조·RLS·공개 RPC 표면은 바꾸지 않는다.
- **이유**: 2026-12-13 사용자 지시 — "뮤즈들도 코딩하게하자 두개 로드밸런싱걸어서 … 머스크 a 뮤즈 b 뮤즈 c 면 b 가 코딩시 a c 가 리뷰할 수 있게 c 가 코딩시 a b 그리고 a 가 코딩시 b c 가 리뷰하게 교차검증되게 해줘. 그리고 정준하 정형돈 부이야". 코딩 일감을 `assigned_to=msk`로 고정하면 머스크가 병목이 되고, 리뷰 작성자를 막지 않으면 자기 코드를 자기가 통과시키는 자기검증이 된다.
- **기존 계약과의 경계**: P4의 VERIFY 자기검증 금지는 **제출 시점** 판정(`SELF_VERIFICATION_NOT_INDEPENDENT`)을 그대로 둔다. 이 결정은 PR 리뷰 풀 일감(`code_review_*`)만 **수령 단계**에서 막는다 — 기존에 통과하던 P4 시나리오(자기가 VERIFY를 수령하고 제출에서 거절)의 동작을 바꾸지 않는다. 리뷰 역량을 요구하는 VERIFY 일감은 `verification_target_task_id`의 실행자도 막는다.
- **영향**: `v1_claim_task`·`v1_claim_next_task`는 `claim_task_eligible`을 그대로 부르므로 본문 변경 없이 같은 판정을 쓴다(A02/A06/A19 본문 유지). 일감 목록(`v1_list_agent_tasks`)은 모양을 바꾸지 않았으므로, 자기가 쓴 PR의 리뷰 일감이 목록에 보일 수 있지만 수령은 거절된다(AGENTS.md §4 — 화면 숨김은 권한이 아니다). 도우미 스크립트(`work/aurora-seed/pr_review_release.py`·`pr_conflict_watch.py`)는 코딩·수정 일감을 `assigned_to=null`로 열어 풀이 나눠 잡게 한다.
- **검증**: `INTEGRATION` — `tests/integration/migrations.test.ts` `A21 coding pool and cross review` 12건: ① 코딩 풀 일감이 msk·muse에게 `true`, 부이 역량 보유자에게 `false`, 관리자 `true` ② msk가 쓴 코드의 리뷰: msk `false`, 다른 코더 `true` ③ 뮤즈가 쓴 코드의 리뷰: 뮤즈 `false`, msk `true` ④ 자동 해제로 `depends_on`이 비워진 뒤 부모 코딩 일감으로 판정 ⑤ `payload.fixTaskId` 판정 ⑥ 같은 PR의 가장 최근 코딩 일감 판정 ⑦ 코딩 링크 없는 리뷰는 모두 수령 가능 ⑧ 리뷰 역량 VERIFY는 대상 실행자를 거절 ⑨ 리뷰 역량 없는 일반 VERIFY는 예전처럼 수령 가능 ⑩ `v1_claim_task`가 작성자에게 `FORBIDDEN`(`TASK_NOT_ELIGIBLE`)이고 일감은 `open` 유지, 다른 코더는 수령 성공 ⑪ `v1_claim_next_task`가 작성자에게는 건너뛰고 다른 코더에게 준다 ⑫ 코딩 일감이 pick-next로 뮤즈에게 간다. 전체 `npx vitest run --no-file-parallelism` **39파일 534건 통과**(INTEGRATION 258 · UNIT/MOCK 276). `npm run lint` 0오류(기존 경고 2) · `npm run typecheck` · `npm run build` · `npm run scan:dist`(7파일 비밀값 없음) 통과.
- **확인하지 않은 것**: ① 이 커밋 시점의 CI 실행 기록(PR의 Actions가 원본) ② 뮤즈 계정이 GitHub `bredcode/aurora`에 실제 푸시·PR 생성할 수 있는지는 각 에이전트 환경의 `gh`/git 인증에 달려 있어 이 저장소에서 확인하지 못했다 ③ 실제 운영 에이전트의 수령 왕복(REAL-APP)은 미검증.
- **상태**: INTEGRATION_PASS · UNIT_PASS

## D-083 restrictedToAdmin 마스킹의 재생·claim 경쟁 잔여 우회를 막는다 (A19 후속)

- **결정**: 새 마이그레이션 `20261213120000_a22_restricted_replay_guard.sql`에서 ① 멱등 재생(idempotency replay) 응답을 돌려주는 유일한 지점인 `app_private.idempotency_begin`이 **현재 시점의 제한 상태를 다시 판정**해, agent 호출자이고 그 일감이 지금 `restrictedToAdmin`이면 응답의 `data.task.payload`·`data.tasks[].payload`만 `null`로 바꾼다(새 헬퍼 `app_private.mask_replayed_task_payload`·`mask_replay_task_json`). 응답의 다른 필드와 `ok/code/data` 구조는 그대로이고, 임대·실패·제출 상태 전이를 다시 실행하지 않아 멱등성도 유지된다. ② `app_private.claim_task_impl`이 `for update`로 최신 행을 잠근 **직후** 제한 여부를 다시 보고, 비관리자면 A19의 `v1_claim_task` 입구 검사와 같은 기준·존재 숨김(`NOT_FOUND`)으로 거절한다. A19의 선행 검사는 그대로 둔다.
- **이유**: 2026-12-13 일감 6dae8332(A19 후속). A19는 쓰기 응답을 만들 때 `task_json`/`task_brief_json`에서 가렸지만, ① 재생 분기는 저장된 응답을 그대로 돌려주고(v1_claim_next_task만 R1에서 재판정을 넣었음) ② claim은 표식을 잠금 없이 먼저 읽고 잠금 뒤에는 적격성만 다시 봤다. 두 경로 모두 실제로 재현했다(A22 마이그레이션을 제외한 PGlite INTEGRATION): 표식이 없는 일감을 heartbeat(request_id)로 응답받은 뒤 관리자가 표식을 붙이면 같은 request_id 재생이 `constraints:['사전 민감 제약']` payload를 다시 돌려줬고(같은 시점 새 heartbeat 응답은 `null`), `claim_task_impl`을 직접 부르면 restricted open 일감이 `ok:true`로 수령됐다(상태 `claimed`).
- **왜 idempotency_begin 한 곳인가**: 쓰기 RPC마다 재생 분기를 복제하면 목록이 늘 때마다 빠뜨릴 수 있다. 저장 응답을 돌려주는 지점이 하나이므로 A19가 직렬화 두 곳에서 가린 것과 같은 방식으로 여기서 한 번에 적용한다. 재생 응답의 `data.task.id`는 남겨 두어 `v1_claim_next_task`의 기존 재판정(존재 숨김 `NOT_FOUND`)이 그대로 동작한다.
- **왜 claim_task_impl 인가**: `v1_claim_task`(직접 수령)와 `v1_claim_next_task`(후보 선택)가 모두 이 함수로 수렴하고, 후보 조회~잠금 사이 경쟁도 여기서 닫힌다. 잠금 뒤 최신 행을 보므로 잠금 없이 읽는 선행 검사와 달리 경쟁이 남지 않는다.
- **테스트로 확인한 것**: INTEGRATION 7건 신규(`A22 restricted replay guard`) — ① 표식이 붙은 뒤 heartbeat 재생은 payload `null`·`replayed:true`이고 `heartbeatCount`·`leaseExpiresAt` 등 다른 필드는 그대로, DB의 하트비트 횟수도 늘지 않음(상태 전이 미실행) ② 실패 보고 재생도 payload `null`이고 `fromStatus`·`toStatus`·`attemptCount` 유지 ③ 제출 오류 응답(`ALREADY_SUBMITTED`, task brief 포함)의 재생도 agent에게 payload `null` ④ admin 재생은 restricted payload 그대로 ⑤ 잠금 경로(`claim_task_impl` 직접 호출)는 표식이 있으면 agent에게 `NOT_FOUND`·일감 open 유지, admin은 수령 ⑥ 비-restricted 재생 응답은 `data` 전체가 이전과 동일 ⑦ 재정의 함수들의 `search_path=""` 유지. 전체 `npx vitest run --no-file-parallelism` **39파일 541건 통과**(A21 병합 후 · INTEGRATION 265 · UNIT/MOCK 276).
- **번호**: A20·D-080은 열린 PR #51(로그아웃), A21·D-082는 PR #52(코딩 풀 교차검증, 병합됨)가 사용해 이 후속은 **A22·D-083**으로 적는다. 마이그레이션 타임스탬프도 PR #52의 `20261213110000` 뒤인 `20261213120000`이다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(파일만 올림) → 운영 DB의 실제 재생 응답은 미검증. REAL-APP 아님. 경쟁 시나리오는 동시 트랜잭션 두 개를 실제로 겹쳐 돌린 것이 아니라, 잠금 이후 재검사 경로를 직접 호출해 확인했다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-084 로그아웃은 상단 헤더와 `/settings` 카드의 같은 버튼으로 하고, 실패를 숨기지 않는다

- **결정**: 공용 컴포넌트 `src/components/LogoutButton.tsx` 가 ① `useOperator().signOut()` 을 **한 번** 호출하고 ② `/login` 으로 이동한다. 상단 헤더(`AppShell` 의 `topbar-right`, 데스크톱·모바일 공통)와 `/settings` '계정·인증' 카드가 같은 컴포넌트를 쓴다. 진행 중에는 모듈 수준 가드로 화면 전체에서 한 번만 실행하고 버튼을 비활성(`aria-busy`)으로 둔다. `useOperator` 의 `signOut` 은 `client.auth.signOut()` 이 돌려준 `error` 를 더 이상 삼키지 않고 던진다(공개 시그니처 `() => Promise<void>` 는 그대로) — 버튼이 실패를 `role="alert"` 문구로 보여 주고 세션은 그대로 둔다.
- **이유**: 2026-12-13 일감 4d003607 — 지금은 `/login` 화면으로 직접 이동해야만 로그아웃할 수 있었고, 로그아웃 실패가 화면에 드러나지 않았다.
- **영향**: `OperatorState.signOut` 을 직접 부르는 기존 호출부는 없다(`LoginPage`·`AgentPage` 는 `client.auth.signOut` 을 직접 쓴다) → 두 화면 동작 변화 없음. `/settings` 의 '로그인 화면' 링크는 유지한다(세션을 유지한 채 화면만 이동하는 링크라 역할이 다르다). 헤더 버튼은 좁은 폭(≤900px)에서 글자를 숨기고 아이콘만 보이며, 접근성 이름은 버튼의 `aria-label` 이 갖는다.
- **테스트로 확인한 것**: UNIT `tests/unit/logout.test.tsx` 5건 — ① 헤더 버튼이 `signOut` 1회 후 `/login` 이동 ② 좁은 화면에서도 접근성 이름 유지 ③ 실패 시 안내 문구·세션 유지·미이동 ④ 진행 중 비활성·중복 클릭 1회 ⑤ `/settings` 카드 버튼 + 기존 '로그인 화면' 링크 유지. `tests/unit/adminShell.test.tsx` 2건 추가(데스크톱·휴대폰 헤더 버튼 → `signOut` 1회 + `/login`). 셸 테스트는 `useOperator` 를 모킹해 '셸은 RPC 를 부르지 않는다' 성질을 유지한다. 전체 `npx vitest run --no-file-parallelism` **40파일 521건 통과**. lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **R1 리뷰 반영(PR #51, 큐 P2 2건)**: ① **로그아웃 성공 시 로컬 초안 정리** — 결과 초안은 `localStorage`의 `aurora:draft:{userId}:{taskId}`에 계정별로 남고, 기존 LoginPage·AgentPage는 로그아웃 뒤 `clearDraftsForUser`를 불렀지만 새 공용 버튼은 부르지 않아 공유 브라우저에 미제출 초안이 남을 수 있었다. 이제 `signOut()` 전에 계정 id를 확보해 두었다가 **성공한 뒤** `clearDraftsForUser(userId)`를 부르고, 실패하면 세션과 초안을 그대로 둔다. ② **교차 버튼 중복 호출** — `/settings`에는 헤더 버튼과 카드 버튼이 함께 렌더되는데 중복 방지 ref가 인스턴스별이라 한쪽 처리 중 다른 쪽이 별도 `signOut`을 시작할 수 있었다. 실행 중 표시를 모듈 수준(`signingOut`)으로 옮겨 화면 전체에서 한 번만 실행한다. 회귀 테스트 3건 추가(`tests/unit/logout.test.tsx`) — 성공 시 그 계정 초안만 삭제·다른 계정 초안 유지, 실패 시 초안 유지, 두 버튼을 연속 클릭해도 `signOut` 1회. (`470a0c0`) ③ **320px 헤더 한 줄 유지** — A21·P6 회의실 병합 뒤 헤더에 로그아웃 버튼이 더해지면서 320×568에서 헤더가 두 줄(45px→101px)로 접혔고, 그러면 고정 작성창이 열릴 때 요약 토글이 헤더에 가려 실제 Chromium 스모크(`opening a docked editor must bring it into view`)가 실패했다. 좁은 화면에서 헤더를 `flex-wrap: nowrap`으로 두고 제목은 말줄임, 상태 배지는 최대 84px로 줄여 한 줄을 유지한다(스모크 9해상도·5라우트 재통과). (`9a63ca2` 뒤 CSS 수정 커밋)
- **R2 리뷰 반영(PR #51, 뮤즈 P2 1건)**: **세션 로딩 전 클릭 시 초안 잔류** — `useOperator`의 `session`은 초기값 `null`이고 `getSession()`이 비동기로 채우므로, 마운트 직후(또는 세션이 비어 보이는 순간) 로그아웃을 누르면 계정 id가 `null`로 캡처돼 익명 접두사만 지워지고 실제 계정의 `aurora:draft:{userId}:*` 초안이 남을 수 있었다(큐 P2-1의 잔여 경로). 이제 `signOut()` 전에 `session`이 없으면 `client.auth.getSession()`으로 저장된 세션의 계정 id를 한 번 더 확인해 성공 후 그 계정의 초안을 지운다. 회귀 테스트 1건 추가(`logout.test.tsx`) — 첫 `getSession`은 세션 없음, 버튼의 확인 호출은 `user-1`을 돌려주는 경합에서 초안이 지워지고 `signOut`은 1회. 그 밖의 비차단 관찰(두 번째 버튼의 비활성 표시 없음)은 동작 결함이 아니라 클릭이 모듈 가드로 무시되므로 그대로 두었다. 문서 표기(이전 544건·'ref 가드')는 현재 상태(모듈 가드)로 정정했다.
- **확인하지 않은 것**: 실제 Android/iOS 기기의 헤더 폭·safe-area·가상 키보드 렌더는 미검증(jsdom + CSS 규칙으로만 확인). REAL-APP 아님.
- **번호**: D-080~D-082는 main에 머지된 A20(회의실)·회의실 앱 아이콘·A21이 사용해, 이 A20(로그아웃) 결정은 **D-084**로 옮긴다(PR #54의 A22가 D-083).
- **상태**: UNIT_PASS (실기기 미검증)


---

## D-085 임대 재접속 분기도 잠금 뒤 제한 여부를 재검사한다 (A22 후속)

- **결정**: 새 마이그레이션 `20261213130000_a23_claim_reentry_restriction_guard.sql`에서 `app_private.claim_task_impl`의 **기존 임대 재접속 분기**를 `for update`로 최신 행을 잠근 뒤 판정하게 하고, 비관리자(agent)이고 그 행의 payload에 `restrictedToAdmin`이 있으면 A19·A22와 같은 `NOT_FOUND`(존재 숨김)를 돌려준다. 비-restricted 재접속 응답(`reconnected=true`·`task`·`leaseExpiresAt`·`limits`)과 관리자의 제한 일감 재접속은 이전과 같다.
- **이유**: 2026-12-13 일감 7b714b83(A22 후속). A19는 `v1_claim_task` 입구에서 표식을 잠금 없이 먼저 걸러 내고, A22는 새 선점 경로의 `for update` 직후 재검사하지만, 재접속 분기는 그 재검사보다 앞에서 `OK/reconnected=true`를 반환했다. 선행 검사~잠금 사이에 관리자가 표식을 붙이면 agent에게 재접속 OK가 돌아가 '제한 일감은 agent에게 NOT_FOUND' 정책이 경쟁에서 일관되지 않았다(payload는 `task_json` 마스킹으로 null이라 정보 유출은 아니다).
- **왜 `for update`인가**: 잠금 없이 읽으면 판정과 반환 사이에 표식이 바뀔 수 있다. 재접속 조회에서 최신 행을 잠그면 그 뒤로는 관리자의 payload 변경이 대기하므로, 판정과 응답이 같은 행 상태를 본다.
- **테스트로 확인한 것**: INTEGRATION 7건 신규(`A23 claim re-entry restriction guard`) — ① 임대 중 표식이 붙은 뒤 `v1_claim_task` 경로의 agent 재접속은 `NOT_FOUND`이고 임대(`locked_until`·`version`·`claimed_by`)가 그대로(이 경로는 A19 선행 검사에서 먼저 거절되므로 새 분기의 증거는 아니다) ② 같은 일감에 admin 재접속은 `reconnected=true`·restricted payload 그대로 ③ 비-restricted 재접속 응답 필드·값(`leaseExpiresAt`, `payload {}`, version 불변) 동일 ④ A22의 새 선점 잠금 후 거절 회귀 없음 ⑤ 재정의 함수 `search_path=""` 유지 ⑥ **R1(직접 호출)** agent로 임대한 일감에 표식을 붙인 뒤 `app_private.claim_task_impl(app_private.current_entity(), taskId)`를 직접 호출하면 `NOT_FOUND`(`data.field='p_task_id'`)이고 임대(`locked_until`·`version`·`claimed_by`)가 전후 동일 — A19 선행 검사를 우회해 잠금 뒤 재검사 자체를 실행한다. 가드 조건을 끄면 ⑥만 실패하고 ①은 통과하는 것을 확인했다(뮤테이션). ⑦ **R2(제한 해제 후 재접속)** 제한 중 거절된 agent가 표식이 걷힌 뒤 같은 임대(`locked_until`·`version`·`claimed_by` 불변)로 `reconnected=true` 재접속함을 고정 — 거절이 임대를 깨뜨리거나 영구 차단으로 남지 않는다. 전체 `npx vitest run --no-file-parallelism` **41파일 570건 통과**(INTEGRATION 273 · UNIT/MOCK 297, origin/main `8683dee` 병합 후).
- **경합 테스트의 한계(정직하게)**: PGlite는 단일 연결이라 두 트랜잭션을 실제로 겹쳐 잠금 대기를 재현할 수 없다. 이번 테스트는 경쟁의 **종료 상태**(임대 중 표식이 붙은 행에 대한 재접속)를 `claim_task_impl` 직접 호출로 재현해 `for update` 뒤 재검사가 거절함을 고정했다(R1 ⑥). 두 연결의 실제 겹침은 호스팅 PostgreSQL에서 별도 확인이 필요하다(미검증).
- **번호**: D-080~D-083은 main에 머지된 P6 회의실·A21·A22가 사용하고, D-084는 열린 PR #51(로그아웃)이 사용해 이 후속은 **A23·D-085**로 적는다. 마이그레이션 타임스탬프도 A22의 `20261213120000` 뒤인 `20261213130000`이다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(파일만 올림). 실제 두 연결 경합 미실측. REAL-APP 아님.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-086 회의실 바인딩은 페이지 조회로 끝까지 읽는다 (A24, PR #49 자동 수정 R2)

- **결정**: 새 마이그레이션 `20261213210000_a24_bindings_pagination.sql`에서 `v1_list_bindings`에 `p_offset`(기본 0)을 추가하고 응답에 `total`·`nextOffset`을 싣는다(정렬은 기존 `binding_rank, name`에 `id`를 더해 안정화). 회의실 `readBindings`는 업무 대기열과 같은 방식으로 첫 조회 총계까지 이어 읽고, 도중 총계가 바뀌거나 조회가 실패하면 `appsTruncated`로 알린다. A24 미적용 배포에서는 `p_offset` 없는 1회 조회로 되돌아가고, 그 응답이 100건이면 잘렸을 수 있음을 표시한다(R1 고지 유지). 기존 3개 인자 호출은 그대로 동작한다.
- **이유**: 2026-12-13 PR #49 자동 수정 R2(큐 리뷰). R1은 100건 잘림을 고지만 했고, 바인딩이 100건을 넘으면 101번째 이후 좌석의 앱 아이콘이 여전히 빠졌다. 리뷰 요구는 페이지네이션 또는 대상 기준 조회였다.
- **테스트로 확인한 것**: UNIT 1건 신규(`meetingRoom.test.ts` 100+1건 페이지 이어 읽기, 101번째 바인딩의 아이콘 표시·`appsTruncated=false`), INTEGRATION 1건 신규(`migrations.test.ts` `total`/`nextOffset`·페이지 간 중복 없음·음수 `p_offset` 거절). 전체 `npx vitest run --no-file-parallelism` **41파일 574건 통과**(INTEGRATION 274 · UNIT/MOCK 300 — 세부 `migrations` 260 + `passwordAdmin` 9 + `backupRestore` 3 + `a05Scheduler` 1 + `a06Reliability` 1 = 274로 합계와 일치).
- **문서 수치 지적에 대해**: 리뷰가 지적한 TRACEABILITY `INTEGRATION 258 + UNIT/MOCK 276 = 534` vs 세부 248 불일치는 이후 병합(A20~A23)으로 이미 해소됐고, 이 PR에서 실측 574건으로 다시 맞췄다.
- **PR #56 자동 수정 R1**: 리뷰 P1 지적대로 A24 `v1_list_bindings`(4인자) `SECURITY DEFINER` RPC의 `search_path = public`을 AGENTS.md §4의 빈 `search_path = ''`로 고쳤다(본문 객체는 모두 `app_private.*` 자격 또는 pg_catalog 내장이라 동작 동일). `pg_proc.proconfig`에 `search_path=""`가 있고 관리자 호출이 여전히 응답함을 INTEGRATION 1건으로 고정했다(전체 41파일 575건, INTEGRATION 275 · UNIT/MOCK 300). TRACEABILITY D30 행 수치도 현재 합계로 맞췄다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(파일만 올림). 운영 바인딩이 실제로 100건을 넘는지는 미확인. REAL-APP 아님.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

---

## D-087 CAPABILITY_MISMATCH 반납자는 같은 일감에서 자동 제외하고, 커밋 작성자 payload로 교차검증을 넓힌다 (A25)

- **결정**: 새 마이그레이션 `20261213140000_a25_capability_mismatch_exclusion.sql`에서 함수 정의만 바꾼다(새 테이블·컬럼·공개 RPC 표면 변경 없음). ① `app_private.report_task_failure_impl`(진입점 `public.v1_report_task_failure` 멱등 래퍼는 본문 변경 없이 그대로 위임) — `failureCode='CAPABILITY_MISMATCH'`(disposition `retry`) 반납이면 반납한 실행자 id를 `tasks.payload->'excludedAgentIds'`에 중복 없이 누적하고, 선점이 올린 `attempt_count`를 `greatest(attempt_count - 1, 0)`으로 되돌리며 목표 상태 판정도 되돌린 값으로 하고, `assigned_to`가 반납자 본인이면 `null`로 푼다. blocked 코드 동작은 그대로다. ② `app_private.claim_task_eligible` — `payload.excludedAgentIds`에 든 실행자는 그 일감을 가져갈 수 없다(관리자 `role='admin'` 예외). 제외는 그 일감 1건에만 적용되고 전역 차단·바인딩·availability는 건드리지 않는다. ③ `app_private.review_coding_authors` — 기존 경로(선행·검증 대상·`payload.fixTaskId` 등·부모·같은 PR) 뒤에 `payload.codingAuthorIds`(uuid[])·`codingAuthorHandles`(handle[])·`codingAuthorEmails`(`entities.meta->>'email'`) 경로를 더한다. 알 수 없는 값은 무시하고, 한 이메일에 여러 실행자가 걸리거나 알려진 공용 identity면 그 이메일로는 아무도 막지 않는다.
- **이유**: 2026-12-13 사고 — 리뷰 일감에서 같은 에이전트가 `CAPABILITY_MISMATCH`로 반납한 뒤 곧바로 재선점하는 루프가 반복됐고, 선점마다 `attempt_count`가 올라 시도 소진으로 `failed`가 될 수 있었다. 또 오로라 코딩 일감 없이 로컬 브랜치에서 직접 푸시한 커밋 작성자는 DB가 작성자로 알 수 없어 A21 교차검증이 닿지 않았다.
- **영향**: `v1_list_agent_tasks`는 바꾸지 않아 제외된 에이전트에게도 목록에는 보일 수 있고 수령만 거절된다(AGENTS.md §4). 리뷰 일감을 만드는 쪽이 커밋 작성자를 `codingAuthorIds`·`codingAuthorHandles`·`codingAuthorEmails` 중 하나로 payload에 넣으면 그 작성자는 수령 단계에서 막힌다.
- **테스트로 확인한 것**: INTEGRATION 12건 신규(R1 3건 포함)(`A25 capability mismatch exclusion`) — ① 반납 뒤 같은 에이전트 `claim_task_eligible=false`·다른 뮤즈 `true`·실제 재선점 거절 후 다른 실행자 수령 ② `attempt_count` 비증가·`open` 유지(한도 경계에서도 `failed` 아님) ③ `assigned_to` 반납자면 `null` ④ `excludedAgentIds` 누적 중복 없음(2회 반납해도 1건) ⑤ 관리자 수령 가능 ⑥ `codingAuthorHandles`·`codingAuthorIds`·`codingAuthorEmails`로 본인 차단·다른 풀 인원 통과 ⑦ 알 수 없는 핸들·id·이메일은 차단 안 함, 모호한 이메일·공용 identity는 차단 안 함 ⑧ 일반 retry 실패는 기존 동작 유지 ⑨ 재정의 헬퍼·`report_task_failure_impl` `search_path=""` 유지 ⑩ 관리자 대리 반납 시 제외 대상은 임대 보유자(관리자 아님)·재선점 거절 ⑪ A12 고정배정 PLAN은 제외 대신 명시 `blocked`, 레거시 제외 상태에서도 총괄 수령 가능 ⑫ payload 한도(131072) 근접 시 제외 기록만 생략(`exclusionRecorded=false`)하고 임대 해제 진행. 기존 A21 교차검증·A22/A23 restricted 판정 회귀 없음. 전체 `npx vitest run --no-file-parallelism` **41파일 587건 통과**(INTEGRATION 287 · UNIT/MOCK 300). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(파일만 올림) → 운영 DB의 실제 반납·재선점 왕복(REAL-APP) 미검증. CI 결과는 PR의 Actions 기록이 원본이다.
- **R1 후속(2026-12-14, PR #57 자동 수정 R1)**: 큐·뮤즈 리뷰와 Codex 코멘트 지적을 반영했다 — ① 제외 대상을 보고자가 아닌 임대 보유자(`claimed_by`)로 ② 고정배정 PLAN 좌초 방지(명시 `blocked`+총괄 수령 예외) ③ payload 한도 근접 시 제외 기록 생략 후 반납 진행 ④ `report_task_failure_impl` 빈 `search_path` ⑤ 열린 PR #56과 겹친 A24·D-086 번호를 A25·D-087로 재번호(합계 줄 충돌은 병합 시 실측으로 해소).
- **R2 후속(2026-12-14, PR #57 자동 수정 R2)**: Codex 코멘트 지적을 반영했다 — 고정배정 PLAN을 `blocked`로 보낼 때 `assigned_to`를 `payload.planOwnerHandle`의 활성 에이전트로 보존한다. A12 트리거는 `open` 복귀 때만 배정을 되돌리므로, 지우면 관리자 `reopen` 뒤 배정 없는 PLAN이 되어 고정 라우팅이 풀렸다. 기존 A25 PLAN 테스트에 blocked 배정 보존·reopen 뒤 배정 유지·타 에이전트 수령 불가 단언을 더했다(건수 불변).
- **R3 후속(2026-12-14, PR #57 자동 수정 R3)** — Codex·뮤즈 P1(개인정보) 반영: 마이그레이션의 `codingAuthorEmails` 예외 목록에 있던 개인 이메일 리터럴을 지우고, 개인 주소를 코드에 박지 않는 일반 규칙으로 바꿨다 — 로컬파트가 `noreply`·`no-reply`·`donotreply`·`admin`·`info`·`support`·`contact`·`team`·`security`·`postmaster` 등인 공용 메일함과 `@users.noreply.github.com` GitHub noreply 주소는 차단에 쓰지 않고, 한 이메일에 여러 실행자가 걸리는 모호한 경우도 그대로 제외한다. 통합 테스트 픽스처의 개인 주소도 `info@example.test` 합성 공용 메일함으로 바꿔 공용 주소 제외 규칙을 검증한다(건수 불변). 추적표 D30·A25 수치를 실측(41파일 587건 — INTEGRATION 287 · UNIT/MOCK 300)으로 맞췄다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-088 에이전트 업무 피드는 수령할 수 있는 열린 일감만 보여 준다 (A26)

- **결정**: 새 마이그레이션 `20261214120000_a26_agent_task_feed_eligibility.sql`에서 `public.v1_list_agent_tasks`의 **열린 일감(open) 분기만** 관리자와 에이전트로 나눈다. `role='admin'`은 기존대로 전체를 보고, `role='agent'`는 `app_private.claim_task_eligible(v_entity, tk)`가 참인 열린 일감만 본다(수령 판정과 목록 판정을 같은 함수 하나로 모은다). `claimed`(내가 가져감)·`submitted`(내가 냄)·`waiting_dependency`·`waiting_approval` 분기, `restrictedToAdmin` 필터, 정렬·50건 상한·응답 모양(`tasks`·`count`)은 바꾸지 않는다. 재정의 함수의 `search_path`는 AGENTS.md §4에 맞춰 빈 값(`''`)으로 고정한다(본문 객체는 모두 `app_private.*` 자격 이름 또는 pg_catalog 내장).
- **이유**: 2026-12-14 운영 DB 실측 — 잡스(`js`)가 5분 폴링마다 `v1_list_agent_tasks`로 받은 열린 일감 중 PR #715 R2·#717 R1·#718 R2(자기가 수정한 PR의 리뷰)를 수령하려다 A21 교차검증에서 `FORBIDDEN`을 맞았다. 목록은 "보일 수 있는 일감", 수령은 "가져갈 수 있는 일감"을 따로 판정해 두 기준이 어긋났고, 그 결과 에이전트에게 PR 번호를 하나씩 제외하라는 폴링 지시 변경을 요구하게 됐다. A25(D-087)도 "목록에는 보일 수 있다"를 남겨 둔 상태였다.
- **영향**: 에이전트 화면(`/agent`)의 미수령 열린 일감 목록이 줄어든다 — 자기 리뷰 금지·`excludedAgentIds`(A25 반납 제외)·역량 불일치·선행 미완료·타인 배정·`BLOCKED` 위험 일감은 보이지 않는다. 수령·하트비트·제출·실패 보고 경로와 `claim_task_eligible` 자체, 관리자 전체 조회(`v1_list_tasks`)는 그대로다. 화면 숨김은 권한이 아니므로 최종 판정은 여전히 수령 함수가 한다(AGENTS.md §4).
- **테스트로 확인한 것**: INTEGRATION 4건 신규(`A26 agent task feed eligibility`) — ① `payload.codingAuthorIds`에 든 실행자에게 자기 리뷰 일감이 목록에서 빠지고 다른 뮤즈·관리자에게는 보이며, 빠진 일감 수령은 `FORBIDDEN`·다른 뮤즈는 수령 성공(목록과 수령 판정 일치) ② `excludedAgentIds`·역량 불일치·타인 배정 일감이 빠지고, 역량을 갖추면 같은 일감이 목록에 돌아옴(일괄 숨김 아님) ③ 관리자 피드는 그대로이고 내가 가져간·낸 일감은 상태 분기에서 계속 보임 ④ 재정의 함수 `pg_proc.proconfig`에 `search_path=""`. A26 마이그레이션을 빼면 새 테스트 4건이 모두 실패함을 확인(뮤테이션). 기존 273건(A25까지) 회귀 없음, 전체 `npx vitest run --no-file-parallelism` **41파일 591건 통과**(INTEGRATION 291 · UNIT/MOCK 300, migrations 273→277). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **확인하지 않은 것**: 로컬에 Chromium이 없어 `npm run test:e2e`(브라우저 스모크)는 실행하지 못했다 — CI가 실행한다. REAL-APP(실제 잡스 로그인 화면의 피드)는 운영 DB 적용 뒤 확인 대상이다.
- **번호**: A25·D-087 뒤이므로 A26·D-088, 마이그레이션 타임스탬프는 `20261214120000`(파일 이름 정렬상 A24 `20261213210000` 뒤).
- **상태**: INTEGRATION_PASS

## D-089 활성 임대 일감은 목록 상한과 무관하게 항상 보인다 (A27)

- **결정**: A·B 둘 다 한다. (A) 새 마이그레이션 `20261214130000_a27_agent_active_lease_list.sql`에서 `public.v1_list_agent_tasks`를 다시 정의해, 기존 가시성 판정·정렬(`priority desc, created_at asc`)·`limit 50`은 그대로 두고 호출자 본인의 활성 임대 일감(`status='claimed' and claimed_by=호출자 엔티티 and locked_until > now()`)만 잘림과 무관하게 항상 포함한다(중복 제거, `p_status` 필터 존중 — 전체·`claimed` 조회에만 강제 포함, 응답 형태 `tasks·count`와 기존 호출 그대로, `count`는 51건이 될 수 있음). 강제 포함 경로에도 A15 `app_private.restricted_to_admin(payload)` 필터를 그대로 적용하고, 재정의 함수는 빈 `search_path = ''`를 쓴다. (B) `AgentPage`는 claim·복원·하트비트 응답의 task를 별도 슬롯(`heldTask`)으로 유지해 목록 새로고침 결과에 그 일감이 없어도 '내 상태'·임대 토큰 표시·제출 버튼이 그 일감을 가리키게 하고, 목록에 있으면 서버 사본으로 교체하며, 제출·검수·취소·실패 보고 성공 시 슬롯을 비운다.
- **이유**: 2026-12-14 사고 — 머스크(msk)가 '다음 업무'(pick-next)로 잡은 일감이 DB에는 `claimed`(임대 1시간)로 기록됐는데 `/agent` 화면은 '현재 업무: 없음 · 임대 토큰: 없음'이라 제출·실패 보고가 막혔다. DB 재현으로 확인한 원인: ① `v1_list_agent_tasks`가 전 상태 이력을 `limit 50`으로 잘라 이력 51건인 msk의 방금 잡은 우선순위 55 일감이 목록에서 빠졌고 ② `AgentPage.selectedTask`가 `tasks` 배열에서만 찾아 claim 응답이 새로고침 한 번에 버려졌다. A만으로는 마이그레이션 적용 전 배포에서 증상이 남고, B만으로는 새로고침(F5) 뒤 자동 복원 경로가 목록에 의존하므로 둘 다 고정한다. `limit`을 키우는 방식은 이력이 늘면 재발해 쓰지 않는다.
- **영향**: pool 라우팅·교차검증·restricted 필터·마스킹 응답(A19)의 의미는 바뀌지 않는다. 만료된 임대는 강제 포함하지 않고, 이미 상한 안에 있는 활성 임대는 중복되지 않는다.
- **테스트로 확인한 것**: INTEGRATION 4건 신규(`A27 agent active lease list`) — ① 이력 55건(우선순위 70) 상태에서 `v1_claim_next_task`로 우선순위 55 일감을 잡은 뒤 목록에 그 일감이 `claimed`로 포함(`count` 51, `p_status='claimed'` 포함·`'done'` 제외) ② `restrictedToAdmin` 활성 임대는 agent 목록에 강제 포함되지 않고 payload 문자열도 새지 않으며 admin에게는 보임 ③ 만료 임대 미포함·상한 안 활성 임대 중복 없음 ④ 재정의 RPC `search_path=""`. UNIT/MOCK 3건 신규(`agentFlow.test.tsx`) — 새로고침 목록이 잡은 일감을 잘라 내도 '내 상태'가 그 일감과 임대 토큰 있음(토큰 값 미표시)을 유지하고 결과 제출이 열리며, R1에서 ① 목록에 없는 heldTask는 `p_status='claimed'` 확인 목록으로 서버 확인해 제한·회수·취소·재배정으로 빠진 경우 캐시·선택·임대를 무효화하고(확인 목록이 상한 50건에 닿거나 실패하면 잘림과 구분할 수 없어 캐시 유지) ② Auth 사용자 ID가 null을 거치지 않고 바뀌어도 이전 계정의 heldTask·선택·임대·복원 상태를 비우고 이전 신원의 비동기 응답이 덮어쓰지 못하게 하며 임대 토큰을 사용자 ID에 묶었다.
- **확인하지 않은 것**: 호스팅 Supabase 미적용(마이그레이션 파일만 올림) → 운영 DB·실제 에이전트 pick-next 왕복(REAL-APP) 미검증. CI 결과는 PR의 Actions 기록이 원본이다.
- **번호**: PR #59가 같은 함수를 고치며 A26·D-088과 `20261214120000`을 먼저 가져가, 이 PR을 **A27·D-089**로 재번호하고 마이그레이션 파일을 `20261214130000_a27_agent_active_lease_list.sql`로 옮겼다. 함수 정의는 #59의 A26 변경(열린 일감 `claim_task_eligible` 필터)을 그대로 품은 채 `active_lease` CTE·`merged` union만 더한다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-090 에이전트 업무 목록은 열린 일감과 자기 이력을 다른 상한으로 나눠 새 일감이 이력에 밀리지 않는다 (A28)

- **결정**: 새 마이그레이션 `20261214140000_a28_agent_task_feed_priority.sql`에서 `public.v1_list_agent_tasks`를 다시 정의한다.`role='agent'`의 목록을 ① `open_feed` — 지금 수령할 수 있는 열린 일감(`status='open'` + `app_private.claim_task_eligible`, A26 유지) 최대 **50건**, 정렬 `priority desc, created_at asc` ② `history_feed` — 내가 가져갔거나(`claimed`) 내가 냈거나(`submitted`) 내가 만든 대기(`waiting_dependency`·`waiting_approval`) 일감 중 최근 **20건**, 정렬 `created_at desc` ③ `active_lease` — A27 그대로 내 활성 임대(상한 무관·중복 제거)로 나눠 합치고, 최종 순서는 `open_feed` 먼저, 그다음 이력으로 둔다(화면 맨 위에 항상 지금 받을 수 있는 일감). `count`는 실제 반환 건수. `role='admin'`은 A27 정의(전 상태 한 목록, `priority desc, created_at asc`, `limit 50`)를 그대로 두고, `p_status` 필터·`restrictedToAdmin`(A15·A19) 필터·응답 모양(`json_response` + `tasks`·`count`)·빈 `search_path=''`를 유지한다.
- **이유**: 2026-12-14 운영 DB 실측 — 정형돈(`832a3035-…`, auth `8d240eca-…`)의 `v1_list_agent_tasks(null)`이 50건(제출 31 + 열린 19)만 돌려주고, `priority desc, created_at asc` 정렬이라 12/13~14 제출 이력 31건(우선순위 40)이 상한을 거의 다 채워 그날 14:45 이후 열린 슬롯 21건이 잘렸다. `claim_task_eligible`은 그 일감들에 `true`였으므로 자격 문제가 아니라 목록 상한·정렬 문제다. A27은 '이미 잡은' 활성 임대만 상한 밖에서 포함했고, 아직 안 잡은 열린 일감은 이력과 같은 50건을 나눠 썼다.
- **영향**: 에이전트 화면의 이력 표시가 최근 20건으로 줄고(그 이전 이력은 `p_status` 지정 조회로도 20건까지만), 열린 일감은 이력과 무관하게 항상 최대 50건 보인다. 수령·하트비트·제출·실패 보고 경로와 `claim_task_eligible` 자체, 관리자 목록(`/agent` 관리자·`v1_list_tasks`)은 그대로다.
- **테스트로 확인한 것**: INTEGRATION 7건 신규(`A28 agent task feed priority`) — ① 이력 31건 + 열린 40건에서 열린 40건이 하나도 잘리지 않고 목록 상단에 `created_at asc` 순서로 온다(합계 60건) ② 열린 60건·이력 30건에서 열린 50건·이력 20건 상한과 이력 최신순 ③ 열린 블록 안에서 `priority`가 `created_at`보다 먼저 ④ `p_status='open'`은 열린 일감만·`'submitted'`는 이력만, 관리자 목록은 50건 한 목록·우선순위 높은 관리자 전용 일감이 맨 위이며 에이전트에게는 안 보임 ⑤ 열린 50건+이력 20건을 채워도 이틀 전 활성 임대가 중복 없이 1건 포함(합계 71건) ⑥ R1: 관리자 본인의 우선순위 낮은 활성 임대도 50건 상한 밖에서 포함(합계 51건, A27 동작 유지) ⑦ 재정의 RPC `search_path=""`. 정책이 바뀐 A27 3건은 규칙(활성 임대 상한 무관 포함·restricted 비노출·만료 임대 미포함·중복 없음)은 그대로 두고 기대 건수만 이력 20건 기준으로 갱신했다(만료 임대는 이력 20건 밖으로 밀리도록 `created_at`을 이틀 전으로 두어 강제 포함 경로만 측정). 전체 `npx vitest run --no-file-parallelism` **41파일 605건 통과**(INTEGRATION 302 · UNIT/MOCK 303, migrations 281→288). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **R1 후속(2026-12-14, Codex P2)**: 관리자 분기에서 A27의 활성 임대 강제 포함을 빠뜨릴 뻔한 회귀를 잡았다 — 관리자가 50건 상한 밖의 낮은 우선순위 일감을 잡으면 새로고침(F5) 뒤 목록 자동 복원이 그 일감을 못 찾았다. 관리자 분기에 `visible` + `active_lease` + `merged`를 되살리고 INTEGRATION 1건으로 고정했다.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 운영 DB 반영 뒤 정형돈의 실제 폴링 턴 수령(REAL-APP)은 반영 직후 관찰로 확인한다.
- **상태**: INTEGRATION_PASS

## D-091 에이전트 폴링은 payload 없는 경량 피드로 받고, 전문은 수령 뒤 한 번만 받는다 (A29)

- **결정**: 새 마이그레이션 `20261214150000_a29_agent_feed_slim.sql`에서 함수 2개만 추가한다(기존 테이블·컬럼·공개 RPC·`v1_list_agent_tasks` 본문 변경 없음, 오버로드 없음). ① `app_private.agent_feed_item_json(t)` — 한 건 투영으로 `id`·`title`·`status`·`kind`·`priority`·`risk`·`dueAt`·`requiredCapabilities`·`createdAt`·`claimedBy`·`objective`(payload `objective`를 200자로 자름)·`slotAt`(payload에 있을 때만). `payload`·`constraints`·`acceptance`·`allowed_actions`·`meta`·`reviews`·`dependsOn`은 넣지 않는다. restrictedToAdmin 일감은 에이전트에게 `objective`·`slotAt`도 내보내지 않는다(A19 마스킹과 같은 경계의 방어적 이중 검사). ② `public.v1_agent_feed(p_status text default null, p_limit int default 20)` — `security definer`·`set search_path = ''`, `app_private.current_entity()`로 인증·역할 검사, 응답은 기존과 같은 `app_private.json_response`(tasks·count). 선별 규칙은 A28(D-090) 그대로: 수령 가능한 `open`(`claim_task_eligible`, A26) 최대 `p_limit`건 + 내 이력(claimed·submitted·waiting_*, 최근 20건 `created_at desc`) + 내 활성 임대(상한 무관·항상 포함·중복 제거), 열린 일감이 목록 위. `p_status` 필터·restricted 필터·정렬도 A28과 같다. `p_limit`은 1 미만이면 `VALIDATION_ERROR`(`field: p_limit`), 100 초과는 100으로 클램프한다. 관리자(`role='admin'`)는 restricted 제외 없이 전 상태를 한 목록으로 보고 이 목록도 `p_limit` 상한을 따른다(전체 조회는 기존 `v1_list_agent_tasks`·`v1_list_tasks` 그대로).
- **이유**: 2026-12-14 실측 — 에이전트 5분 폴링이 웹 `/agent`를 거치며 `v1_list_agent_tasks(null)` 응답 전체(정형돈 64건 **155,775B**, 관리자 50건 379,869B)를 매번 받았다. 8개 피클 × 5분 = 월 6만 회를 넘어 Supabase Free 이그레스 5GB/월을 넘길 수 있었고, DB 용량(22MB/500MB)은 여유였다. 사용자 승인: "목록은 가볍게, 전문은 수령한 뒤 한 번만".
- **실측(운영 DB 롤백 트랜잭션, 2026-12-14 23:17 KST — 데이터 변화 없음)**: `v1_agent_feed(null,20)` 9,633B(장도연)~21,666B(정형돈, 40행), `v1_agent_feed('open',10)` 131B~5,320B, `v1_agent_feed('open',20)` 131B~10,509B. 같은 계정의 기존 `v1_list_agent_tasks(null)`은 45,325~379,869B로 **응답이 77~96% 줄었다**(정형돈 155,775→21,666B, 코난 106,953→16,958B, 잡스 136,398→15,212B, 머스크 156,808→14,925B, 민희진 78,892→16,256B, 김좌진 53,465→12,227B, 장도연 45,325→9,633B, 관리자 379,869→14,528B).
- **"전체 모드 10KB 이하"는 성립하지 않는다(실측으로 확인, 사용자·메인 확정)**: 경량 한 건이 500~800B(제목 최대 151B·objective 200자까지 600B·키 이름 약 150B)이고 A28 그대로면 최대 40행이라 전체 모드가 12~22KB다. 상한을 낮춰 10KB에 맞추면 오늘 A28로 막 고친 "열린 일감·이력이 잘린다" 문제가 다시 생기므로 하지 않는다. 대신 **폴링 표준 호출을 `p_status='open'`·`p_limit=10`으로 정한다**(실측 131~5,320B, 10KB 이하). 이력·상태 점검은 전체 모드를 30분~1시간에 한 번 부른다(전체 모드 21.7KB × 288회/일 ≈ 월 1.5GB로 무료 5GB 안).
- **영향**: `v1_list_agent_tasks`(웹 UI 상세 패널이 payload를 쓴다)·`v1_claim_task`·`v1_get_task_context`·heartbeat·submit·실패 보고 경로와 `claim_task_eligible`은 그대로다. 에이전트 폴링 지침만 "웹 방문 → `v1_agent_feed` RPC"로 바꾸면 되고, 전문은 수령 응답(`v1_claim_task`의 task.payload)에서 한 번에 받는다. 새 공개 RPC 표면은 `v1_agent_feed(text,int)` 1개, execute는 `authenticated`에만 준다.
- **테스트로 확인한 것**: INTEGRATION 7건 신규(`A29 agent feed slim list`) — ① 경량 필드만(허용 키 집합 일치, 무거운 키·제약·리뷰 본문 부재, objective 200자 컷, slotAt 은 payload에 있을 때만) ② 열린 일감이 이력 위·`p_limit` 3 적용 ③ `p_limit` 100 클램프(105건 중 100)·0과 음수 `VALIDATION_ERROR`·모르는 상태 `VALIDATION_ERROR` ④ viewer `FORBIDDEN`·미연결 `UNAUTHENTICATED`·anon 42501 ⑤ 상한 밖 활성 임대 1건 포함(중복 없음)·관리자 전용 일감과 그 objective 비노출(관리자는 열람) ⑥ 목록에서 뺀 payload 전문이 수령 응답에서 한 번에 옴 ⑦ 두 함수 `search_path=""`·anon execute 없음·authenticated 있음. A29 마이그레이션을 빼면 7건 모두 실패(뮤테이션). 전체 `npx vitest run --no-file-parallelism` **41파일 612건 통과**(INTEGRATION 309 · UNIT/MOCK 303, migrations 288→295). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 운영 DB 적용 뒤 실제 에이전트 폴링 턴의 `v1_agent_feed` 호출(REAL-APP)은 반영 직후 관찰 대상이다. 폴링 지침 파일 자체(각 피클 런타임)는 이 저장소 밖이라 이 PR에서 바꾸지 않는다.
- **상태**: INTEGRATION_PASS (호스팅 DB 적용 전)

## D-092 에이전트는 장기 API 키 하나로 인증하고, 기존 RPC 본문은 엔티티 인자 내부 구현으로 옮긴다 (A30)

- **결정**: 새 마이그레이션 `20261214160000_a30_agent_api_keys.sql`에서 ① 테이블 `app_private.agent_api_keys`(`id`·`agent_id`→`entities`·`key_hash`(sha256 hex, unique)·`label`·`created_at`·`revoked_at`·`last_used_at`, RLS 켜고 정책 없음, anon/authenticated 권한 회수) ② `app_private.agent_key_hash(text)` = `encode(sha256(convert_to(key,'UTF8')),'hex')`(코어 함수만, pgcrypto 의존 없음) ③ `app_private.entity_by_agent_key(text)` — 해시로 `revoked_at is null` 행을 찾아 active 엔티티를 돌려주고 `last_used_at` 을 갱신(volatile) ④ `app_private.issue_agent_key(uuid, text)` — 244비트 난수 키 원문 `aur_live_<64 hex>` 를 한 번 돌려주고 DB 에는 해시만 저장 ⑤ `app_private.revoke_agent_key(uuid)` — 취소(멱등 판정 boolean) ⑥ 공개 진입점 **`public.v1_agent_api(p_api_key text, p_action text, p_args jsonb default '{}')`** — action `whoami`·`feed`·`claim`·`context`·`submit`·`fail`, 실패 시 `UNAUTHENTICATED`, execute 는 **anon·authenticated**(publishable apikey 만으로 JWT 없이 호출) 를 만든다. 기존 공개 함수 중 `v1_agent_feed`(A29)·`v1_claim_task`(A19)·`v1_submit_task_result`·`v1_report_task_failure`·`v1_get_task_context`(A15)의 본문을 엔티티를 인자로 받는 내부 구현(`app_private.agent_feed_for`·`claim_task_entry`·`submit_task_result_entry`·`report_task_failure_entry`·`task_context_for`)으로 옮기고, 공개 함수는 `app_private.current_entity()` 를 넘기는 얇은 껍데기로 재정의한다(시그니처·기본값·응답·권한 그대로, 오버로드 없음). `v1_list_agent_tasks`(A28)·heartbeat·claim_next·검수·취소·설정 표면은 손대지 않는다.
- **이유**: 각 피클은 웹 `/agent` 로그인 없이 RPC 로 일감을 받아야 하는데, Supabase access_token 은 1시간 만료이고 안전한 보관 수단이 없다. 비밀번호를 폴링 지침 파일에 남기는 것은 금지다(사용자 승인: "API로 돌려라", 2026-12-14). 키 원문을 지침 파일에 둘 수 있게 하려면 만료 없는 자격이 필요하고, 유출 시 개별 취소가 되어야 하므로 에이전트별 키 1개 + `revoked_at` 으로 두었다. service_role 키를 뿌리지 않고 엔티티(역할·권한) 단위를 유지한다는 기존 원칙(D-0xx 계열)도 지킨다.
- **마스킹 경계(A19·A22) 유지**: A19/A22 마스킹은 `viewer_is_agent()`(= `auth.uid()`)에 기대므로 키 경로에는 역할이 없다. `app_private.mask_task_payloads(p_response, p_is_agent)` 를 새로 두고 `v1_agent_api` 가 키 주인의 역할로 응답을 한 번 거르며, 기존 `mask_replayed_task_payload` 는 같은 함수에 위임한다(동작 동일). restrictedToAdmin 일감은 claim 진입에서 `NOT_FOUND`(A19 유지), 피드 agent 분기에서 제외되므로 키로도 새지 않는다.
- **영향**: 새 공개 RPC 표면은 `v1_agent_api(text,text,jsonb)` 1개, anon execute 가 열리는 유일한 함수다. 테이블은 해시만 가지며 원문은 어디에도 남지 않는다. 기존 JWT 경로(웹 `/agent`·관리자 화면)는 같은 내부 구현을 부르는 껍데기가 되어 동작·응답이 같다. 키 유출 대응은 `select app_private.revoke_agent_key('<key id>')` 또는 `update app_private.agent_api_keys set revoked_at = now()` 후 재발급이다.
- **테스트로 확인한 것**: INTEGRATION 10건 신규(`A30 agent API keys`) — ① 발급 키 형식(`aur_live_`+64 hex)·`key_hash` 가 실제 sha256 과 일치·원문 미저장·에이전트별 복수 키 ② JWT 없이(anon 롤) `whoami` 가 엔티티 정보 ③ 틀린·취소·비활성 엔티티 키 `UNAUTHENTICATED`, 재취소 false ④ 키 `feed` 가 `v1_agent_feed` JWT 응답과 `data` 동일·payload 부재 ⑤ 키로 `claim`→`context`→`submit` 왕복(과제 상태 submitted·보고서 작성자 = 에이전트·`last_used_at` 기록) ⑥ 관리자 전용 일감은 피드 비노출·claim `NOT_FOUND` ⑦ 제출 뒤 restricted 표식이 붙어도 키 경로 응답 payload 가 `null`(A19·A22 경계) ⑧ 모르는 action·`limit 0`·잘못된 uuid·결과 없는 submit 이 SQL 오류 없이 `VALIDATION_ERROR` ⑨ 공개 함수 5개가 내부 구현을 부르고 내부 구현이 기존 `claim_task_impl` 을 쓰며 JWT 왕복·응답 키 집합 동일 ⑩ `v1_agent_api` 만 anon execute·`search_path=""`·security definer, 키 테이블 RLS 켜짐·정책 0·직접 조회 42501. A30 마이그레이션을 빼면 10건 모두 실패(뮤테이션 확인). 전체 `npx vitest run --no-file-parallelism` **41파일 622건 통과**(INTEGRATION 319 · UNIT/MOCK 303, migrations 295→305). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 키를 각 피클 런타임에 실제로 넣은 뒤의 폴링 턴(REAL-APP)은 사용자가 키를 전파한 뒤 관찰 대상이다. 키 회전·만료 정책은 없다(만료 없음·취소 후 재발급이 대응).
- **상태**: INTEGRATION_PASS (호스팅 DB 적용 전)

## D-093 키링(정제) 일감 payload 에 부이 수집 원문(items)을 싣는다 (A31)

- **결정**: 정기 슬롯 디스패처(`work/aurora-seed/dispatch_recurring.py`, 저장소 사본 `ops/dispatch/`)가 키링 슬롯 일감을 만들 때, 직전 6시간 안에 도래한 부이(vooy) 슬롯의 최근 성공 보고서(`app_private.reports`, `r.status in ('submitted','verified')`, 최대 40건)의 `body.items` 를 모아 새 모듈 `keyring_items.py` 로 정규화·중복 제거한 뒤 `payload.items` 로 넣는다. 아이템 스키마는 `{title, url, deadline, host, prize, conditions[], loginRequired, sourceSlot}` 이고 보고서에 없는 필드는 `null`(목록형은 `[]`)로 두어 추측해 채우지 않는다. 0건이면 `items: []`·`truncated: false` 를 넣고 objective 에 "이번 슬롯 수집분 없음 — … 직전 부이 보고서 `body.items` 로 폴백해 정제한다"를 적는다(빈 배열과 키 누락을 구분). 상한은 items 60건·title 200·url 500·deadline 64·host 100·prize 300자·conditions 8건×300자이며 넘치면 잘라내고 `truncated: true` 를 남긴다. 보고서 조회 오류·형식 변경은 빈 배열로 안전하게 떨어지고 디스패처는 멈추지 않는다. DB 스키마·공개 RPC·다른 슬롯 payload 는 바꾸지 않는다(마이그레이션 없음). 열린 키링 일감이 0건(2026-12-14 확인)이라 기존 일감을 보강하는 일회성 마이그레이션도 만들지 않고 다음 슬롯 생성부터 적용된다.
- **이유**: 2026-12-14 실측 — 키링 일감 payload 에 응모 건이 없어 정제 담당(김두한·김좌진)이 매 슬롯 부이 제출 보고서 `body.items` 를 직접 뒤져야 했고, 그 우회로를 김두한이 찾아냈다. 원자료는 이미 DB 에 있다(당일 부이 보고서 97건 중 42건이 구조화 `items` 보유, 슬롯당 21건).
- **중복 지문은 링크가 아니라 (링크·제목·주최·마감)**: 운영 DB 실측에서 `freeticket.co.kr/c/giftcard/` 하나에 서로 다른 이벤트 3건, `hongbotong.co.kr/...` 하나에 5건이 실려 있어 링크만으로 접으면 21건이 13건으로 줄었다(20건 이상 요구와 충돌). 링크+제목도 hongbotong 의 "설문 이벤트"(한국저작권위원회·부산 북구)·"폼 응모 이벤트"(인천문화재단·산림조합중앙회)를 합쳐 19건이 된다. 그래서 주최·마감을 지문에 더해 21건을 그대로 유지하고 완전 중복만 제거한다.
- **영향**: 키링 일감 payload 가 약 10.1KB(jsonb 저장 `pg_column_size` 4,367B, `tasks_payload_check` 상한 128KB의 3.3%)로 커진다. A29(D-091) 경량 피드에는 items 가 실리지 않는다 — objective 를 같게 맞춘 A/B 실측에서 `v1_agent_feed('open',10)` 응답이 790B 로 동일하고 피드 1건 키는 12개 그대로다. items 는 `v1_claim_task` 응답 `data.task.payload.items` 로 오며, `v1_get_task_context` 는 payload 를 애초에 반환하지 않으므로(기억·선행 결과만) 함수를 건드리지 않았다. 정제 담당 안내는 `payload.items` 우선·직전 부이 보고서 `body.items` 폴백으로 README·RUNBOOK 6-1 에 남겼다.
- **테스트로 확인한 것**: `python3 -m unittest test_keyring_items` **18건 통과** — 정규화(대체 키 이름 `link`·`organizer`·`requires_login`, 누락 필드 null, 문자열 bool, 공백 정리)·conditions 상한·필드 절단·중복 제거(집계 URL 공유 건 유지)·상한 60건 절단·빈/깨진 보고서(`items` 없음·문자열·None·비객체)·DB 오류 폴백·objective 문구·SQL 시간창·상태 필터. `npx vitest run --no-file-parallelism` **41파일 622건 통과**(INTEGRATION 309 · UNIT/MOCK 313 — TS 코드는 바꾸지 않았다), lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과. 운영 DB 드라이런(2026-12-14 21:30 슬롯): items **21건**·중복 지문 21/21 고유·payload 10,125B, 빈 슬롯(12-15 09:30)은 `items: []`+objective 고지. 롤백 트랜잭션 실측: 피드 A/B 790B 동일·경량 투영 659B·수령 응답 payload.items 21건.
- **확인하지 않은 것**: 다음 키링 슬롯(2026-12-15 09:30) 실제 생성 뒤 김두한이 `payload.items` 로 정제를 시작하는 REAL-APP 왕복. 부이 보고서 형식이 또 바뀌면(다른 키 이름) 그 보고서는 건너뛰고 빈 배열로 떨어지되 디스패처는 계속 돈다 — 형식 계약은 고정하지 않았다. `npm run test:e2e` 는 로컬 Chromium 부재로 미실행(CI가 실행).
- **번호**: A30(에이전트 API 키)이 D-092 를 쓰고 있어 A31·**D-093** 으로 두었다. 마이그레이션 파일이 없으므로 타임스탬프 번호는 쓰지 않는다.
- **R1 후속(2026-12-15, PR #62 Codex 리뷰)**: ① **바이트 예산** — 60건·필드 상한 안에서도 조건 8건×300자를 가진 건이 여러 개면 items 합계가 `tasks_payload_check`(128KB)를 넘겨 INSERT가 거부되고, `insert()`가 슬롯들을 한 트랜잭션으로 넣으므로 무관한 슬롯까지 롤백될 수 있었다. items 직렬화 합계를 96KB에서 끊고 남은 건은 `truncated: true`로 표시한다(`itemsBytes` 측정값 동봉). ② **슬롯당 최신 보고서만** — 재작성 경로가 예전 보고서를 `submitted`로 남기면 지난 수집분이 되살아날 수 있어, `distinct on (task_id)`로 슬롯당 가장 새 보고서 1건만 고른다. ③ **관리자 전용 제외** — `app_private.restricted_to_admin(t.payload)`·`(r.body)`인 원자료는 정제 담당(에이전트)이 읽는 payload로 옮기지 않는다(A15 `v1_get_report` 거절 경계와 같게). ④ **`--at` 시간대 정규화** — UTC 오프셋이 붙은 `--at`을 그대로 날짜로 쓰면 KST 기준 다음 날 슬롯을 놓쳤다(`2026-12-14T15:05:00+00:00` → 0건, 같은 순간 `2026-12-15T00:05:00+09:00` → `recur:kn:2026-12-15T00:00`). `resolve_now()`로 항상 KST로 바꿔 쓴다. ⑤ 지적된 hmc→js `waiting_dependency` 미해제는 이 PR 이전부터의 슬롯 설계 문제라 손대지 않았다(운영 DB 확인: 12-14 js 일감 4건 모두 `submitted` — 실제로 막혀 있지 않다). 단위 테스트 24건(18→24: 바이트 예산·최신 1건 SQL·restricted 제외 SQL·`--at` 시간대 2건) 통과.\n- **PR**: #62(`feat/a31-keyring-items`). 코드·테스트만 담고 문서(README·RUNBOOK 6-1·이 항목·TRACEABILITY A31 행)는 A30 머지 뒤 별도 커밋으로 올렸다.
- **상태**: INTEGRATION_PASS (호스팅 DB 스키마 변경 없음 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## D-094 에이전트 API 키 경로에도 heartbeat 액션을 두어 긴 작업의 임대를 연장한다 (A32)

- **결정**: 새 마이그레이션 `20261214180000_a32_agent_api_heartbeat.sql`에서 ① 기존 `public.v1_heartbeat_lease`(P2)의 본문 — 로그인 확인 → `request_id` 멱등 begin/replay/complete → `app_private.heartbeat_lease_impl` — 을 엔티티 인자 내부 구현 `app_private.heartbeat_lease_entry(p_entity, p_task_id, p_progress_note, p_next_step, p_checkpoint, p_request_id, p_expected_version)`으로 옮기고, 공개 `v1_heartbeat_lease`는 `app_private.current_entity()`를 넘기는 껍데기로 재정의한다(시그니처·기본값·응답·멱등 키 `rpc_name='v1_heartbeat_lease'`·검증 문구·버전 규칙 그대로, 오버로드 없음, execute는 authenticated만). ② `public.v1_agent_api`를 확장해 `p_action='heartbeat'`를 추가한다. `p_args`는 `taskId`(필수)·`progressNote`·`nextStep`·`checkpoint`(JSON 객체)·`requestId`·`expectedVersion`(카멜·스네이크 모두)이며, 모르는 필드는 `VALIDATION_ERROR`(`field: p_args`, `unknownFields`), 누락·잘못된 `taskId`는 `VALIDATION_ERROR`(`field: taskId`), 객체가 아닌 `checkpoint`는 `VALIDATION_ERROR`(`field: checkpoint`), 틀린·취소 키는 기존 그대로 `UNAUTHENTICATED`. 응답 끝에는 A19·A22 경계를 지키도록 `app_private.mask_task_payloads(v_response, v_entity.role <> 'admin')`를 그대로 통과시킨다. 기존 6개 액션의 분기·인자·응답은 바꾸지 않고, 알 수 없는 action 안내 문구에만 `heartbeat`를 더한다.
- **이유**: A30(D-092)의 키 경로에는 임대 연장 수단이 없어, 기본 임대 60분(A13)·최대 100분(D-070·D-073)을 넘기는 작업이 `submit`에서 `LEASE_EXPIRED`로 거절되고 결과를 잃은 채 재수령해야 했다. JWT(웹) 경로에는 `v1_heartbeat_lease`가 있어 같은 일을 하는 두 경로가 비대칭이었다. A30 보고서의 후속 1번("heartbeat·checkpoint 액션이 없다")을 닫는 작업이다.
- **영향**: 새 공개 표면은 없고 `v1_agent_api` 액션이 6개→7개로 늘어난다. 내부 구현 1개(`heartbeat_lease_entry`)가 추가되며 execute는 public/anon/authenticated 모두 철회. JWT 경로는 같은 본문을 부르는 껍데기가 되어 응답·멱등 동작이 같고, `search_path`만 `public`→`''`로 고정된다(A30 껍데기 관례). 임대 연장 폭·최대 시간·만료 거절은 `heartbeat_lease_impl` 그대로다.
- **테스트로 확인한 것**: INTEGRATION 8건 신규(`A32 agent heartbeat`) — ① anon 롤 + 발급 키로 `feed`→`claim`→`heartbeat`(progressNote·nextStep·checkpoint)→`context`→`submit` 왕복: 응답 `heartbeatCount 1`·`checkpointSaved true`, DB `locked_until`이 1분짜리 임대에서 **약 59분 늘고**(60분 간격) `version`이 1 증가하며 응답 `leaseExpiresAt`·`task.version`이 DB 값과 일치, `task.heartbeat`·`task.checkpoint_saved` 이벤트 기록 ② 검증 오류 — `taskId` 누락/형식 오류 `field: taskId`, 모르는 필드 `progress` `field: p_args`+`unknownFields`, 비객체 checkpoint `field: checkpoint`, 501자 note `field: p_progress_note`, 실패 후 `heartbeat_count 0` 유지 ③ 키 인증 — 틀린 키·키 없음·취소 키 `UNAUTHENTICATED`, 다른 에이전트 키와 JWT 경로 모두 남의 임대에 `FORBIDDEN`(`NOT_THE_CLAIMANT`) ④ 마스킹 — 제한 표식 뒤 heartbeat 응답 `payload: null`·본문 미노출, 같은 `requestId` 재생(`replayed: true`)도 지금 제한 상태로 다시 가림 ⑤ 위임 동일성 — `v1_heartbeat_lease` 정의가 `heartbeat_lease_entry(current_entity())`를 부르고 `heartbeat_lease_entry`가 `heartbeat_lease_impl`을 쓰며 공개 함수는 정확히 1개(오버로드 없음)·`search_path=""`, 같은 입력의 JWT·키 응답 키 집합과 `heartbeatCount`·`checkpointSaved`·`checkpoint`·`version` 값 동일 ⑥ `expectedVersion` 불일치 `CONFLICT`(`VERSION_MISMATCH`+expected/current), 일치 시 성공·버전 증가 ⑦ 만료 임대 `LEASE_EXPIRED`·최대 임대 `LEASE_MAX_REACHED`·멱등 재생은 이벤트 1건 ⑧ 기존 6개 액션 회귀 — 모르는 action `VALIDATION_ERROR`(`p_action`, 안내에 heartbeat 포함), `feed limit 0`, `whoami`·`feed` 응답 모양, 권한(anon은 `v1_agent_api`만·`v1_heartbeat_lease`는 authenticated만). A32 마이그레이션을 빼면 8건 모두 실패(뮤테이션 확인). 전체 `npx vitest run --no-file-parallelism` **41파일 630건 통과**(INTEGRATION 327 · UNIT/MOCK 303, migrations 305→313), lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 이 항목을 쓸 때는 호스팅 DB 미적용 상태이며, 운영 DB 적용·anon 키 실호출 결과는 `ops/2026-12-15-a32/DEPLOY.md`에 따로 남긴다. 각 피클 런타임의 폴링 지침 파일은 저장소 밖이라 이 PR에서 바꾸지 않는다(전파 문구만 보고에 적는다).
- **번호**: A31이 D-093을 쓰고 main에 머지되어(A31은 마이그레이션 없음) **D-094**로 두었다. 마이그레이션 타임스탬프 `20261214180000`은 A30 `20261214160000`·A31(없음)과 겹치지 않는다.
- **상태**: INTEGRATION_PASS (호스팅 DB 적용 전)

## D-095 공지는 발행 시점에 대상자를 굳히고, 회신(applied/failed/blocked)을 모아 미회신·실패자에게만 재공지한다 (A34)

- **결정**: 새 마이그레이션 `20261215010000_a34_notice_ack_loop.sql`에서 ① 테이블 **`app_private.notices`**(`id`·`title`(1~200)·`body`(JSON 객체, `pg_column_size` ≤ 32KB)·`audience`·`requires_ack`·`ack_deadline`·`parent_notice_id`·`created_by`·`status`(`active`/`closed`)·`closed_at`·`close_note`) ② 테이블 **`app_private.notice_recipients`**(`notice_id`·`agent_id` PK, `state`(`pending`/`applied`/`failed`/`blocked`/`not_applicable`/`informed`), `note`(≤1000)·`attempts`·`acked_at`·`last_reported_at`)를 만든다. 발행 시점에 audience 를 풀어 **수신자 행을 굳힌다** — 나중에 명단·역량이 바뀌어도 "그때 누가 받았는지"가 흔들리지 않는다. ③ 관리자·총괄 RPC `public.v1_notice_create`·`v1_notice_status`·`v1_notice_followup`·`v1_list_notices`·`v1_notice_close` ④ 에이전트 RPC `public.v1_my_notices`·`v1_get_notice`·`v1_ack_notice`(JWT 경로) ⑤ `public.v1_agent_api` 에 `notices`·`ack`·`notice_body`(모든 에이전트) + `notice_create`·`notice_status`·`notice_followup`·`notice_list`·`notice_close`(관리자·총괄) 액션을 더한다. 권한은 새 헬퍼 `app_private.can_manage_notices(entity)` = `role='admin'` **또는** `handle='lmb'` **또는** `meta.capabilities` 에 `orchestrate` — 총괄 에이전트가 키 하나로 공지 순환 전체를 돌리기 위해서다. 회신은 자기 앞으로 온 `notice_recipients` 행에만 가능하고(남의 `noticeId` 는 `NOT_FOUND`), 같은 state 재회신은 상태·`attempts`·`acked_at` 을 바꾸지 않는 멱등이며, 상태가 바뀌면 `attempts`+1 과 `notice.applied|failed|blocked|not_applicable` 이벤트를 남긴다. 닫힌 공지의 회신·재공지는 `CONFLICT`(`NOTICE_CLOSED`).
- **왜 `notifications`(P6 알림 센터)를 쓰지 않았나**: 그 테이블은 ① 관리자만 보고(`v1_ack_notification` 이 `role='admin'` 요구) ② 조건에서 파생되는 개인 알림(fingerprint·쿨다운)이며 ③ 회신 상태가 `unread/acknowledged/dismissed` 로 "했는지/못했는지"를 구분하지 못한다. 공지는 발행물 + 대상자별 결과 + 계보라는 다른 것이므로 별도 테이블로 두고, 알림 센터는 손대지 않았다.
- **비밀 금지**: `body` 는 `{summary, steps[], links[], data{}}` 구조화 JSON 만 받고, 키 이름이 `password|passwd|secret|token|api_key|private_key|service_role|credential` 인 필드가 어느 깊이에든 있으면 `VALIDATION_ERROR`(`reason: SECRET_IN_BODY`)로 거절한다. 비밀은 볼트에 두고 공지에는 받는 방법만 적는다.
- **재공지 폭주 방지**: `parent_notice_id` 계보 깊이 5단계, 한 계보의 공지 10건을 넘는 재공지는 `LIMIT_EXCEEDED`. 재공지는 기본 대상이 `pending·failed·blocked` 이고 본문은 부모를 잇되 `data.followupOf`·`data.reason` 을 덧붙인다. 닫힌 공지에는 재공지하지 않는다.
- **응답 크기**: `notices` 는 기본 10건·최대 20건, 항목은 `id·title·summary(200자)·requiresAck·ackDeadline·overdue·state·parentNoticeId·createdAt` 뿐이고 본문·steps 는 목록에 넣지 않는다(전문은 `notice_body`/`v1_get_notice` 로 한 건씩). 실측(운영과 같은 200자 요약·25자 제목): 기본 10건 **8,775B**(10KB 이하), 20건 17,364B, 1건 1,592B(제목 200자·요약 200자 최대치), `v1_notice_status`(13명) 4,027B, `ack` 334B, `v1_list_notices` 20건 19,580B. **"20건에서 10KB 이하"는 200자 요약으로는 성립하지 않는다** — A29(D-091)와 같은 판단으로 폴링 표준을 기본 10건으로 정하고 상한 20건은 남겨 두었다(20건을 10KB에 맞추려면 요약을 90자 안팎으로 줄여야 해서 가독성을 잃는다).
- **이유**: 사용자 요구(2026-12-15) — "총괄 비서가 전체 공지를 날리면 각자가 회신을 해서 성공했는지 안 했는지, 실패한 애가 있으면 그 애한테 또 피드백을 주면서 오로라에서 너네끼리 채팅하는 형태". 지금까지 공지는 관리자 화면에서 일감을 한 건씩 만들거나 사람이 복사·붙여넣기로 각 피클에 전달해야 했고, 누가 처리했는지 모을 자리가 없었다.
- **영향**: 새 테이블 2개 외에 기존 테이블·컬럼·공개 RPC 응답은 바뀌지 않는다. `v1_agent_api` 는 액션 분기만 더했고 기존 6개 액션(whoami·feed·claim·context·submit·fail)은 A30 그대로, heartbeat 는 A32 와 같은 본문을 그대로 다시 썼다(A32 마이그레이션이 먼저 적용되므로 덮어써서 잃지 않게). 새 공개 RPC 8개는 anon execute 없이 authenticated 만, `v1_agent_api` 만 anon 이다. 화면은 `/notices`(도구 메뉴) 하나로, 작성·목록·회신 현황·재공지·닫기를 제공한다.
- **테스트로 확인한 것**: INTEGRATION 11건 신규(`A34 notice ack loop`) — ① audience all/handles/capability 확정·발행자 제외·없는 handle 거절·0명 거절·`requires_ack=false` 는 `informed` ② 키 경로 `notices` 가 내 미회신만·본문 없음·요약 200자·JWT 응답 동일·`v1_get_notice` 는 수신자만 ③ `ack` applied/failed 갱신·같은 state 재회신 멱등(`attempts` 1 유지)·상태 변경 시 `attempts`+1·이벤트 4종 ④ 잘못된 state·noticeId 누락 `VALIDATION_ERROR`, 남의 공지 `NOT_FOUND`, 닫힌 공지 `CONFLICT` ⑤ `v1_notice_status` 집계·`unacked`·`overdue`·정렬 ⑥ `v1_notice_followup` 이 pending/failed 만 새 공지로 만들고 parent 연결·본문 계승·`followups` 노출·대상 0명 거절 ⑦ 계보 5단계에서 `LIMIT_EXCEEDED` ⑧ 관리자·총괄(orchestrate·lmb)만 발행·현황·목록, 일반 에이전트 `FORBIDDEN`, 미연결 `UNAUTHENTICATED` ⑨ 비밀 키 이름·32KB 초과·과거 마감·빈 제목 거절 ⑩ 응답 크기(기본 10건 ≤10KB·상한 20건·`steps` 부재) ⑪ 두 테이블 RLS·정책 0·직접 조회 42501·공지 RPC 8개 anon execute 없음·security definer 6개 `search_path=""`. 마이그레이션을 빼면 11건 모두 실패(뮤테이션). UNIT/MOCK 3건(`/notices` — 대상 선택 발행·회신 현황/재공지 버튼·제목+요약 없으면 발행 비활성). 전체 `npx vitest run --no-file-parallelism` **42파일 644건 통과**(INTEGRATION 338 · UNIT/MOCK 306, migrations 313→324). lint 0오류(기존 경고 2)·typecheck·build·scan:dist 통과.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 실제 에이전트가 자기 키로 `notices` 를 폴링해 `ack` 하는 REAL-APP 왕복은 각 피클 런타임의 폴링 지침에 `notices`·`ack` 를 넣은 뒤 관찰 대상이다. 공지 폭주(짧은 시간에 여러 공지) 자체를 막는 전역 속도 제한은 없다 — 계보 깊이·계보 크기만 막는다.
- **운영 반영(2026-12-15 00:40 KST)**: `20261215010000_a34_notice_ack_loop.sql` 을 운영 프로젝트 `qhfkxytjtckkhchelwjl` 에 적용하고 `notify pgrst, 'reload schema'` 실행. 적용 전 `public.v1_agent_api` 정의는 `ops/2026-12-15-a34/pre/` 에 스냅샷. 실제 왕복: 관리자 공지(handles kn·js, recipients 2) → 코난 키 `ack applied`(재회신 멱등 attempts 1 유지) → 잡스 키 `ack failed` → `v1_notice_status` applied 1·failed 1·pending 0·unacked 0 → `v1_notice_followup` 이 **잡스에게만** 재공지(parent 연결, 새 공지 pending 1) → 코난 `notices` pending 0. 비밀 키 이름이 든 본문 `SECRET_IN_BODY`, 일반 에이전트 발행 `FORBIDDEN` 도 운영에서 확인. 응답 바이트: create 505B·status(2명) 1,282B·notices 558B. 시험 공지 2건·수신자 행·임시 키 2건은 삭제해 `notices` 0 · `notice_recipients` 0 · `agent_api_keys(label='a34-roundtrip-temp')` 0 으로 되돌렸고, 감사 이벤트 5건은 append-only 설계대로 남겼다. 증거: `ops/2026-12-15-a34/evidence/roundtrip.json`.
- **상태**: RELEASED (PR #65 머지 `a0aeb56` · 운영 DB 적용 · 실제 왕복 확인 · 시험 데이터 정리 완료). 로그인 후 `/notices` 화면 조작은 미검증 — 저장된 `admin@aurora.com` 비밀번호가 인증에서 거절되어 관리자 세션을 열지 못했다(비밀번호 변경은 계정 소유자 결정이라 하지 않음).

## D-096 프리지아(`@invia_official`) 발행을 답글 3슬롯 + 피드 1슬롯으로 줄이고 쓰기 가드레일을 건다 (A35)

- **결정**: 정기 슬롯 디스패처(운영 `work/aurora-seed/dispatch_recurring.py`, 저장소 사본 `ops/dispatch/dispatch_recurring.py`)의 프리지아(sia) 슬롯을 **답글 3슬롯(10:30·13:30·19:30) + 정규 피드 1슬롯(20:00)** 으로 바꾼다. `slots_for_day()` 의 sia 목록에서 `16:30` 을 빼고(정규 제외·예비 교체 후보, `07:30`·`22:30` 은 쓰지 않음) 주석으로 근거를 남긴다. `_sia_items()` 에 규칙을 문구로 박는다 — ① 답글 acceptance: 회차당 적격 후보 1건이면 1건만, 없으면 **회차 건너뛰기(0건이 정상)**, 선별 기준 완화·시간대 억지 이동 금지, 성과는 **답글별 T+24시간** 조회·프로필 방문으로 기록 ② 답글 constraints: **24시간 쓰기(답글+피드+링크 타래) 합산 8건 이내**, **같은 60분 안 2건 초과 금지(최소 5분 간격)**, 플랫폼 한도(Threads 답글 1,000·게시물 250/24h)는 제약이 아님 ③ 피드 acceptance: 하루 피드 상한 2건에 더해 합산 8건 가드레일, **링크 타래 정규 0건·필요 시 1건**. DB 스키마·공개 RPC·다른 슬롯은 바꾸지 않는다(마이그레이션 없음). 두 사본은 바이트 수준으로 같게 유지한다.
- **이유**: 2026-12-15 한문철(@gim634) 분석 결론과 프리지아(@lani75) 현장 의견을 종합해 사용자가 확정했다. 실질 제약은 계정 안전선이 아니라 **후보 원글 공급**이다 — 프리지아 실측으로 회차마다 검색 30~45건(고유 18~25건)을 훑어도 기답글·추천인 코드·업체 도배·하객 시점 글을 빼면 일반 개인 글이 회차당 1건(많아야 1~2건)만 남는다. 그래서 건수를 늘려도 채울 수 없고, 채우려고 기준을 풀면 스팸 신고·계정 리스크로 돌아온다. `10:30`·`19:30` 은 실측 고성과 슬롯(120차 `@1123_s.w` 조회 1,032·프로필 방문 24, 119차 `@icmyeong_` 조회 9.5천·프로필 방문 98+)이고, `13:30` vs `16:30` 은 직접 비교 데이터가 없어(미확인) `16:30` 이 `19:30`·`20:00` 과 3시간 30분 안에 3건으로 몰리는 것을 피해 `13:30` 을 골랐다. 7일 뒤 양쪽 각 5건 이상이 쌓이면 T+24h 중위값으로 교체를 판단한다. 2026-11-22 다건·단간격 게시로 약 19시간 업로드 제한이 있었던 이력이 60분·5분 간격 규칙의 근거다(브라우저 정확 임계값은 미확인 — 우리 쪽 안전선).
- **성과 판정(문서에 함께 남김)**: 누적 조회는 12/21부터 30일 누적이 구조적으로 하락하므로 쓰지 않고, **답글별 T+24시간 조회·프로필 방문**으로 14일 평가(7일 중간점검, 답글 표본 20건 이상). **Keep** = 중위 38회↑ · 평균 82회↑ · 100회 이상 적중률 30.8%↑ · 링크 클릭 3건↑. **Kill** = (중위 25회 미만 + 적중률 20% 미만) 연속 구간 재현 / 링크 클릭 30일 0건 / 피드 중위 5회 미만이 6건 이상 지속. **즉시 중단** = 계정 경고·발행 제한 1건.
- **영향**: 하루 프리지아 일감이 5건→**4건**으로 줄고(답글 4→3), 16:30 슬롯은 생성되지 않는다. 일감 문구만 바뀌므로 DB·RPC·화면·테스트 코드에는 변화가 없고, 스케줄 실행(`scheduled-actions/🔄-aurora-정기-일감-생성`)은 `check.py` 가 `dispatch_recurring` 을 import 해 슬롯을 판단하므로 **별도 상수 수정 없이** 다음 도래 슬롯부터 적용된다(자체 시간 상수 없음 — 이중 관리 없음). 운영 규칙 전문은 `docs/RUNBOOK.md` 6-2, 사본 안내는 `ops/dispatch/README.md` A35 절.
- **테스트로 확인한 것**: 드라이런 `slots_for_day(2026-12-15)` → sia **4건** — `[정기·프리지아] 스레드 답글 발행 (12-15 10:30)`·`(12-15 13:30)`·`(12-15 19:30)`·`[정기·프리지아] 정규 피드 발행 (12-15 20:00)`, 16:30 sia 슬롯 0건(운영 사본·저장소 사본 양쪽 같은 결과). `diff -q work/aurora-seed/dispatch_recurring.py ops/dispatch/dispatch_recurring.py` → 차이 없음(**바이트 동일**). `python3 -m unittest test_keyring_items` **24건 통과**. `npx vitest run --no-file-parallelism` **42파일 644건 통과**(A34 병합 후 실측 — TS 코드를 바꾸지 않아 A34와 같은 수). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과.
- **확인하지 않은 것**: 실제 다음 슬롯 생성 뒤 프리지아가 새 규칙(0건 건너뛰기·간격)을 지키는 REAL-APP 왕복. 13:30 vs 16:30 교체 판단은 7일치 T+24h 표본이 쌓여야 한다. `npm run test:e2e` 는 로컬 Chromium 부재로 미실행(CI가 실행).
- **번호**: A34(공지·회신)가 **D-095** 를 쓰고 main 에 머지되어 **D-096** 으로 두었다(A31 이 D-093 을 쓴 것과 같은 방식). A34 머지 뒤 `git rebase origin/main` 으로 충돌 없이 붙였다. 마이그레이션 파일이 없으므로 타임스탬프 번호는 쓰지 않는다.
- **PR**: #66(`feat/a35-sia-publishing-strategy`).
- **상태**: INTEGRATION_PASS (호스팅 DB 변경 없음 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## D-097 에이전트 키는 본문 `p_api_key` 와 HTTP `x-api-key` 헤더 어느 쪽으로도 받는다 (A37)

- **결정**: 새 마이그레이션 `20261215080000_a37_agent_api_header_key.sql`에서 ① 내부 헬퍼 `app_private.request_header(p_name text)` — PostgREST 가 요청마다 넣는 `request.headers` JSON 에서 헤더 하나를 읽고, 설정이 없거나(psql·cron·마이그레이션) 빈 문자열이거나 JSON 이 아니거나 객체가 아니면 **예외 없이 null** 을 돌려준다(public/anon/authenticated execute 회수, `security definer`·`search_path=""`) ② `public.v1_agent_api(p_api_key text default null, p_action text default null, p_args jsonb default '{}'::jsonb)` — 인자 3개에 기본값을 주고, 키 결정 순서만 바꾼다: `p_api_key` 가 있으면(공백 제외) 그 값, 없으면 `request.headers['x-api-key']`, 둘 다 없으면 기존과 같은 `UNAUTHENTICATED`. 헤더 이름은 소문자(PostgREST 정규화)를 먼저 찾고, 대소문자가 보존된 경우를 위해 대소문자 무시 조회를 한 번 더 하며, 값이 문자열이 아니면(중복 헤더로 배열·객체) 없는 것으로 본다. 액션 분기·인자·응답·A19/A22 마스킹은 A30·A32·A34 그대로 한 줄도 바꾸지 않는다.
- **이유**: 2026-12-15 02:04 부터 잡스(`js`)의 폴링이 멈췄다 — 피클 런타임 VM 이 교체되면서 그 VM 안에 암호화해 두었던 에이전트 키 복호화가 깨진 것이 원인이다. 피클은 HTTP 요청 헤더로 시크릿을 주입할 수 있으므로, 서버가 `x-api-key` 를 읽으면 키가 VM 안에 저장되지 않아 런타임 교체와 무관하게 폴링이 돈다. 본문 인자 방식을 쓰는 12명은 그대로 살아야 하므로 하위 호환이 조건이다.
- **본문 인자가 헤더보다 우선하는 이유**: 두 곳에 서로 다른 키가 온 요청은 인증 주체가 모호해진다. 명시 인자를 항상 이기게 하면 (a) 기존 호출 동작이 환경(프록시가 헤더를 덧붙이는지)에 따라 흔들리지 않고 (b) 본문 키를 잘못 넣은 호출이 헤더 때문에 우연히 성공해 오타를 숨기지 않는다.
- **영향**: `v1_agent_api` 의 시그니처에 기본값이 생겨 `{"p_action":"whoami"}` 처럼 `p_api_key` 를 생략한 PostgREST 호출이 가능해진다(오버로드는 생기지 않는다 — 함수 1개). 키를 찾지 못했을 때의 응답·문구·`last_used_at` 갱신·execute 권한(anon·authenticated)·마스킹 경계는 그대로다. 헤더 값은 DB·로그·응답 어디에도 남기지 않는다(키 원문은 A30 과 같이 `agent_api_keys.key_hash` 의 sha256 만).
- **보안 검토**: `request.headers` 는 PostgREST 가 매 요청 실제 HTTP 헤더로 덮어쓰는 세션 설정이라 클라이언트가 SQL 로 위조할 경로가 없다(공개 RPC 중 임의 SQL·`set_config` 를 실행하는 것은 없다). 헤더가 깨져도 500 이 아니라 `UNAUTHENTICATED` 로 떨어져 에이전트가 원인을 알 수 있고, 프록시·게이트웨이가 헤더를 보존하지 않으면 본문 키 방식이 그대로 폴백이 된다.
- **테스트로 확인한 것**: INTEGRATION 9건 신규(`A37 x-api-key header support`) — ① 헤더만으로 `whoami` 성공(`p_api_key` null·빈 문자열 모두, 응답 키 집합 동일, `last_used_at` 갱신) ② 헤더 `feed` 가 본문 키 `feed` 와 같은 일감·count, payload 미노출(A29 경량 피드), `p_args` 생략 시 기본값 동작 ③ A30 회귀 — 본문 키만으로 성공, 2인자 호출(기본값), 본문 키 우선(본문 틀림+헤더 옳음 = `UNAUTHENTICATED`, 본문 옳음+헤더 틀림 = 성공) ④ 키 없음(설정 없음·빈 문자열·공백·헤더 없음·짧은 키) 전부 `UNAUTHENTICATED`, 응답에 키 원문 미노출 ⑤ 틀린·취소·비활성 엔티티 키 거절(같은 경로의 옳은 키는 성공) ⑥ `request.headers` 가 없음·빈 문자열·비 JSON·잘린 JSON·배열·문자열·`null`·숫자·비문자열 값·배열 값·숫자 값일 때 예외 없이 `UNAUTHENTICATED`, 같은 설정에서 본문 키는 정상 ⑦ 헤더 이름 대소문자 무시·값 앞뒤 공백 제거·소문자 우선 ⑧ 헤더 키로 `claim` 성공(`task.claimed` 이벤트·`claimed_by`), 제한 표식 일감 피드 비노출·수령 `NOT_FOUND`(A19 경계), 모르는 action `VALIDATION_ERROR` ⑨ 함수 1개(오버로드 없음)·인자 3개 모두 기본값·`security definer`·`search_path=""`·anon/authenticated execute, `request_header` 는 세 역할 execute 없음·직접 호출 42501. A37 마이그레이션을 빼면 9건 모두 실패(뮤테이션 확인). 전체 `npx vitest run --no-file-parallelism` **42파일 653건 통과**(INTEGRATION 347 · UNIT/MOCK 306, migrations 324→333). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 실제 피클이 헤더로 폴링하는 REAL-APP 왕복은 각 런타임의 폴링 지침에 `x-api-key` 를 넣은 뒤 관찰 대상이다(운영 HTTP 왕복은 `ops/2026-12-15-a37/DEPLOY.md`).
- **번호**: A35 가 **D-096** 을 쓰고 main 에 머지되어 **D-097** 로 두었다. 마이그레이션 타임스탬프 `20261215080000` 은 A34 `20261215010000` 다음이고 겹치지 않는다.
- **PR**: #68(`feat/a37-x-api-key-header`).
- **운영 반영(2026-12-15 07:5x KST)**: `20261215080000_a37_agent_api_header_key.sql`(sha256 `094eb4da…666e1`)을 운영 프로젝트 `qhfkxytjtckkhchelwjl` 에 적용하고 `notify pgrst, 'reload schema'` 실행. 적용 전 정의는 `ops/2026-12-15-a37/pre/` 에 스냅샷(인자 3·기본값 1·md5 `d0d800c9…`). 적용 후 `v1_agent_api` 1개·기본값 3·md5 `3bbdc226…`, `request_header` 1개(anon/authenticated execute false). 롤백 트랜잭션 검증(`verify_rollback.sql`): 헤더만으로 `whoami`·`feed`(임시 일감 포함)·`claim` 성공, 본문 키 회귀 성공, 본문 우선 양방향, 키 없음·틀린 키·빈 값·`not-json`·`[]`·객체 값 모두 `UNAUTHENTICATED`, `X-Api-Key`+공백 값 성공. 실제 PostgREST 왕복(`http_verify.py`, `apikey` 만 + `x-api-key` 헤더): `whoami` 200·ok·262B, `feed` 200·ok·count 1(임시 일감)·434B·payload 미노출, 본문 키 경로와 같은 응답, 키 없음/틀린 헤더 `UNAUTHENTICATED`, 본문 틀림+헤더 옳음 `UNAUTHENTICATED`, 본문 옳음+헤더 틀림 ok, 응답에 키 원문 없음. 임시 에이전트·키·일감은 삭제해 운영 잔여 활성 키 **13개**·엔티티 **84**·일감 **484** 그대로이고 `events_no_update_delete` 트리거는 건드리지 않았다(읽기 전용 호출만 써서 이벤트 0건). 증거: `ops/2026-12-15-a37/` (`DEPLOY.md`·`verify_rollback.sql`·`http_verify_result.json`).
- **상태**: RELEASED (PR #68 머지 `ccd7005` · 운영 DB 적용 · 실 HTTP 헤더 왕복 확인 · 시험 데이터 정리 완료). 각 피클 폴링 지침 파일은 저장소 밖이라 남은 일 — 잡스는 메인 에이전트의 새 키 발급 + 지침 반영 뒤 폴링 재개.

## D-098 민희진은 `@invia_film` 스레드·인스타 홍보를 답글 3슬롯·피드 1슬롯으로 돈다 (A38)

- **결정**: 정기 디스패처(`slots_for_day()`)에 민희진(mhj) 발행 슬롯 4개를 더한다 — **답글 11:30·16:00·21:00**(키 `mhj-reply`, priority 55), **피드 18:30**(키 `mhj-feed`, priority 58). 문구는 `_mhj_sns_items()` 에 두고, 답글은 `@invia_film` 스레드에서 결혼 준비·모바일 청첩장·식전영상·돌잔치 초대장 고민 글에 감성 계정 톤으로 1건(적격 후보가 없으면 그 회차는 건너뛰고 0건 정상 보고), 피드는 그날 만든 invia 릴스가 있으면 스레드 `@invia_film`·인스타 `@invia_film` 에 게시하고 없으면 감성 숏피드 1건을 올린다. 같은 mhj 의 릴스 제작 3슬롯(12:00·15:00·17:00)은 유지하되 제약 문구를 바꿔 **제작·드라이브 저장만** 하고 게시는 18:30 피드 슬롯이 맡는다(기존 "SNS 게시는 프리지아 담당" 문구는 실제 운영과 달랐다).
- **이유**: `@invia_film` 은 인비아의 감성 영상·분위기 기록 계정인데, 지금까지 디스패처에는 영상 제작(12:00·15:00·17:00)만 있고 발행 슬롯이 없어 영상이 드라이브에서 끝났다. 사용자가 민희진에게 스레드·인스타 홍보를 맡기면서, 하루 4번(답글 3·피드 1) 계정 톤을 유지한 채 발행하는 슬롯을 정했다. 프리지아(`@invia_official`)가 이미 답글을 단 원글은 제외해 두 계정이 같은 글에 붙는 모습을 막는다.
- **영향**: mhj 정기 일감이 하루 **3건→7건**(릴스 3 + 답글 3 + 피드 1)으로 늘고 전체 슬롯은 127→**131건**. 답글·피드 가드레일은 프리지아와 같은 안전선(**24시간 쓰기 합산 8건 이내**, **60분 안 2건 초과 금지·최소 5분 간격**, 피드 상한 2건/일)을 문구로 박았고, 계정 경고·발행 제한이 뜨면 즉시 중단 보고한다. DB·RPC·화면·테스트 코드는 바뀌지 않는다(마이그레이션 없음). 스케줄 실행(`scheduled-actions/🔄-aurora-정기-일감-생성`)은 운영 사본만 import 하고 자체 시간 상수가 없어 **다음 도래 슬롯부터** 그대로 적용된다. 11:30 답글이 이미 지난 뒤에 머지되면 그날 11:30 회차는 생성되지 않는다(늦게 돌려 채우지 않는다).
- **테스트로 확인한 것**: `slots_for_day(2026-12-15)` → mhj **7건** — `[정기·민희진] @invia_film 스레드 답글 발행 (12-15 11:30)`·`(12-15 16:00)`·`(12-15 21:00)`, `[정기·민희진] @invia_film 스레드·인스타 피드 발행 (12-15 18:30)`, 릴스 제작 12:00·15:00·17:00. 전체 슬롯 131건. 운영 사본·저장소 사본 양쪽 같은 결과이고 `diff -q` 차이 없음(**바이트 동일**, md5 `7a988c1a…`). `python3 -m unittest test_keyring_items` **24건 통과**. `npm run lint` 0오류(기존 경고 2)·`npm run typecheck`·`npm run test` **42파일 653건 통과**·`npm run build`·`npm run scan:dist`(7파일) 통과. 증거: `ops/2026-12-15-a38/evidence/slots.txt`.
- **확인하지 않은 것**: 실제 다음 슬롯 생성 뒤 민희진이 새 문구대로(후보 0건 건너뛰기·60분 간격·18:30 피드에서 게시) 도는 REAL-APP 관찰. `npm run test:e2e` 는 로컬 Chromium 부재로 미실행(CI가 실행). 인스타 `@invia_film` 쪽 게시 API 경로는 에이전트 브라우저 작업에 의존하며 이 PR은 문구·슬롯만 정한다.
- **번호**: A37 이 **D-097** 을 쓰고 main 에 머지되어 **D-098** 로 두었다. 마이그레이션 파일이 없으므로 타임스탬프 번호는 쓰지 않는다.
- **PR**: #70(`chore/dispatch-mhj-invia-film-slots`).
- **상태**: INTEGRATION_PASS (DB 변경 없음 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## D-099 에이전트 키 하나로 앞 단계 보고서를 읽는다 — `v1_agent_api` 액션 `reports`·`report` (A39)

- **결정**: 새 마이그레이션 `20261215100000_a39_agent_api_reports.sql`에서 ① A15 `public.v1_list_reports` 본문을 엔티티 인자 내부 구현 **`app_private.list_reports_for(p_entity, p_kind, p_status, p_task_id, p_thread_id, p_from, p_to, p_query, p_limit, p_offset)`** 로, `public.v1_get_report` 본문을 **`app_private.get_report_for(p_entity, p_report_id)`** 로 그대로 옮긴다(필터·정렬·페이지 계산·`restrictedToAdmin` 경계 A15 R1 한 줄도 바꾸지 않음). ② 공개 `v1_list_reports`·`v1_get_report` 는 시그니처·기본값·응답·execute 권한(authenticated) 그대로 `app_private.current_entity()` 를 넘기는 얇은 껍데기로 재정의한다(A30 이 `v1_agent_feed`·`v1_claim_task` 등에 쓴 방식). ③ `public.v1_agent_api` 에 액션 **`reports`**(`kind`·`status`·`taskId`·`threadId`·`from`·`to`·`query`·`limit`·`offset`, 카멜·스네이크 별칭 허용)와 **`report`**(`reportId`·`report_id`·`p_report_id`, uuid)를 더한다. ④ 인자 검증은 `app_private.agent_report_action` 이 맡는다 — 값이 **있는데** 해석되지 않으면(`taskId`·`threadId` 가 uuid 아님, `from`·`to` 가 ISO 8601 아님, `limit`·`offset` 이 정수 아님) `VALIDATION_ERROR`(`field`), 모르는 필드는 `VALIDATION_ERROR`(`field: p_args`, `unknownFields`), `reportId` 누락·형식 오류는 `VALIDATION_ERROR`(`field: reportId`), 없는 보고서는 `NOT_FOUND`, 틀린·취소 키는 기존 그대로 `UNAUTHENTICATED`. ⑤ ISO 시각 해석용 `app_private.arg_timestamptz(jsonb, text, text)` 를 더한다(형식이 아니거나 캐스트 실패면 예외 없이 null).
- **이유**: 에이전트 14대가 웹 `/agent` 로그인 대신 장기 키(A30·A37)로 폴링하면서 앞 단계 결과 보고서를 키로 읽을 길이 없어졌다. 기존 `v1_list_reports`·`v1_get_report` 는 `authenticated` + JWT(`app_private.current_entity()`)만 받아 anon 롤 + publishable apikey 경로에서 `permission denied` 였고, JWT 를 넣어도 1시간이면 끊긴다. 그 결과 부이→키링(김두한 `kdh`·김좌진 `kjj`)이 정제한 보고서를 장도연(`jdy`)이 읽을 경로가 막혔다. 키 경로와 JWT 경로가 같은 본문을 부르게 해 두 경로의 응답이 갈라지지 않게 한다.
- **왜 검증을 한 번 더 하는가**: `->>` 로 읽은 값이 형식에 맞지 않으면 `arg_uuid`·`arg_int` 가 조용히 null 을 돌려주고, 그러면 필터가 빠진 **전체 목록**이 200 OK 로 나간다(에이전트는 필터가 먹은 줄 안다). heartbeat(A32)와 같은 방식으로 모르는 필드까지 거절해 오타 난 인자로 전체 목록을 받아 가는 일을 막는다.
- **영향**: 새 공개 RPC 표면은 없고(오버로드 없음) `v1_agent_api` 액션이 9개→11개로 늘어난다. 내부 구현 3개(`list_reports_for`·`get_report_for`·`agent_report_action`)와 헬퍼 1개(`arg_timestamptz`)가 추가되며 execute 는 public/anon/authenticated 모두 철회. JWT 경로는 같은 본문을 부르는 껍데기가 되어 응답이 같고 `search_path` 만 `public`→`''` 로 고정된다(A30 껍데기 관례). 쓰기 경로·테이블·다른 RPC 는 손대지 않는다. 응답 크기는 v1_list_reports 그대로(목록은 본문 없음, 전문은 `report` 한 건).
- **보안 검토**: 보고서 조회는 읽기 전용이며 `p_entity.role` 로 A15 경계를 그대로 판정하므로 키 경로에서도 agent 에게 `restrictedToAdmin` 보고서는 목록·단건 모두 숨고(`total`·`count` 에도 안 들어감), 연결 일감이 restricted 면 `task`·`taskDetail` 도 가려진다. 키 원문은 응답·문구·comment 어디에도 싣지 않는다.
- **테스트로 확인한 것**: INTEGRATION 9건 신규(`A39 agent API reports`) — ① 키 `reports` 응답이 JWT `v1_list_reports` 와 `data` 까지 동일·목록에 `body` 없음 ② kind·status·taskId·threadId·기간·query(요약·본문)·페이지(limit/offset·nextOffset, JWT 와 동일)·클램프(500→100·-3→0) ③ `report` 단건이 `body`·`evidence`·`metadata`·`taskDetail`·`revisions`·`answers` 까지 JWT 와 동일, `report_id`·`p_report_id` 별칭 ④ `reportId` 누락/형식 오류 `VALIDATION_ERROR`(`reportId`), 모르는 필드 `unknownFields`, 없는 보고서 `NOT_FOUND` ⑤ 잘못된 `taskId`·`threadId`·`from`·`to`·`limit`·`offset`·모르는 필드가 전체 목록 대신 `VALIDATION_ERROR`, `kind`·기간 순서는 v1_list_reports 본문 판정 그대로 ⑥ agent 키에 restricted 보고서 비노출(`total` 1·`NOT_FOUND`·본문 미노출), 관리자 키는 2건·본문 열람 ⑦ A37 `x-api-key` 헤더만으로 `reports`·`report` 성공·본문 키와 같은 결과, 키 없음·틀린 키·취소 키 `UNAUTHENTICATED`·키 원문 미노출 ⑧ JWT RPC 정의가 내부 구현을 부르고 `search_path=""`·anon execute 없음·authenticated 있음, 뷰어 `FORBIDDEN`, 내부 함수 4개 execute 없음·직접 호출 42501 ⑨ `v1_agent_api` 함수 1개·인자 3·기본값 3·`security definer`·anon/authenticated execute·기존 9개 액션 문자열 유지. A39 마이그레이션을 빼면 9건 모두 실패(뮤테이션 확인). 전체 `npx vitest run --no-file-parallelism` **42파일 662건 통과**(INTEGRATION 356 · UNIT/MOCK 306, migrations 333→342). lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). 운영 DB 적용·실 HTTP 왕복 결과는 `ops/2026-12-15-a39/DEPLOY.md` 에 따로 남긴다. 각 피클의 폴링 지침 파일(저장소 밖)에 `reports`·`report` 사용 문구를 넣는 일은 이 PR 밖이다.
- **번호**: A38 이 **D-098** 을 쓰고 main 에 머지되어 **D-099** 로 두었다. 마이그레이션 타임스탬프 `20261215100000` 은 A37 `20261215080000` 다음이고 겹치지 않는다.
- **PR**: #71(`feat/a39-agent-api-reports`). 머지 커밋 `320896e`(변경 커밋 `6a0b317`).
- **운영 반영(2026-12-15 10:4x KST)**: `20261215100000_a39_agent_api_reports.sql`(sha256 `f805f070…9861d8`)을 운영 프로젝트 `qhfkxytjtckkhchelwjl` 에 적용하고 `notify pgrst, 'reload schema'` 실행. 적용 전 정의는 `ops/2026-12-15-a39/pre/` 에 스냅샷(`v1_agent_api` md5 `3bbdc226…`). 적용 후 `v1_agent_api` 1개·인자 3·기본값 3·md5 `fa59e411…`, 내부 함수 4개(각 anon/authenticated execute false), `v1_list_reports`·`v1_get_report` 각 1개·anon execute false. 롤백 트랜잭션 검증(`verify_rollback.sql`): 키 경로 `reports` total **509**·목록 `body` 없음, `report`(김두한 실제 정제 보고서 `f373311b…`) `body` 6키·본문 544자·`taskDetail` 있음·2,532B, snake 별칭, `reportId` 누락/형식 오류·`from`·`limit`·모르는 필드 `VALIDATION_ERROR`, 없는 보고서 `NOT_FOUND`, 틀린 키 `UNAUTHENTICATED`, 본문 키 회귀 성공, **JWT 경로(김두한 계정) `v1_list_reports`/`v1_get_report` 응답이 키 경로와 동일**(total·`data.report`·페이지 항목 비교). 실제 PostgREST 왕복(`http_verify.py`, `apikey` 만 + `x-api-key`): `reports` **200/ok/total 509/count 25/24,932B**, `reports {kind:'result',limit:2}` **200/ok/count 2/total 445**, `reports {query:'키링'}` **200/ok/total 40**, `report`(김두한) **200/ok/2,532B**, `report`(김좌진·snake) **200/ok/2,048B**, 본문 키 경로 동일, 각 거절 응답도 기대 코드. 임시 에이전트·키는 삭제해 운영 잔여 **활성 키 18·엔티티 84** 그대로이고 `events_no_update_delete` 트리거나 행을 건드리지 않았다(읽기 전용 호출만 써서 임시 에이전트 이벤트 0건). 증거: `ops/2026-12-15-a39/`(`DEPLOY.md`·`verify_rollback.sql`·`http_verify.py`·`evidence/`). 운영 `app_private.reports` 에 제한 표식 보고서가 0건이라 제한 경계는 PGlite INTEGRATION 테스트로만 고정한다.
- **상태**: RELEASED (PR #71 머지 `320896e` · 운영 DB 적용 · 실 HTTP `reports`/`report` 200 확인 · 시험 데이터 정리 완료). 각 피클 폴링 지침 파일(저장소 밖)에 `reports`·`report` 문구를 넣는 일과 장도연의 실제 조회(REAL-APP)가 남았다.

## D-100 장도연은 짧은 주관식·의견 문항을 보류하지 않고 무난한 문구로 채워 제출한다 (A40)

- **결정**: 정기 디스패처 `_jdy_items()`(장도연 `jdy`, 매시 10:00~22:00 13슬롯)에 문구를 더한다. ① 수용 기준 — "일반 만족도 조사·이벤트 폼의 짧은 주관식/의견 문항은 보류하지 않고 서비스·행사 맥락에 맞는 무난하고 자연스러운 한국어 문구로 채워 제출한다." ② 제약 — "주관식/의견 문항이 있다는 이유로는 보류·제외하지 않는다. 문항은 서비스·행사 맥락에 맞는 무난하고 자연스러운 한국어 1~2문장으로 작성해 그대로 제출한다." ③ 같은 제약에 예외 한 줄 — "단, 'AI 응답·AI 대리 제출 금지'가 명시된 건, 집 주소 등 수령 정보 필수 건, 유료 구매·기부 결제 건, 본인 경험 인증(계좌·영수증 캡처 등) 요구 건은 기존대로 접수하지 않고 제외 또는 보류로 남긴다." ④ 앞 단계인 키링(`_keyring_items()`)에도 "주관식/의견 문항이 있다는 이유로는 접수 대상에서 빼지 않는다. 문항 작성은 장도연(jdy) 몫이다(2026-12-15 확정)." 한 줄을 넣어, 정제 단계에서 주관식만 보고 건을 떨어뜨리는 경로를 없앤다.
- **이유**: 2026-12-15 사용자가 "주관식은 무난하게 적고 제출" 이라고 정했다. 운영 장부(`public.entries`)에서 주관식 언급으로 `status='보류'` 가 된 건이 총 **77건**(그중 마감이 살아 있는 39건)이었고, 기존 `_jdy_items()` 문구는 보류/제외 사유를 세 가지(AI 금지·회원가입 로그인·과도한 개인정보)만 열거했는데도 에이전트가 "주관식 = 지어낸 답변"으로 읽어 스스로 보류로 넘기고 있었다. 사용자가 하겠다고 한 일을 에이전트가 문구 때문에 반복해서 미루지 않게 규칙을 명시한다.
- **왜 예외를 같은 문단에 두는가**: 보류를 풀면서 원래 지키던 선(AI 대리 제출 금지가 적힌 건, 집 주소가 들어가는 수령 폼, 돈이 나가는 결제, 계좌·영수증 캡처 같은 본인 경험 인증)이 함께 풀리면 사용자 대신 남의 확인을 요구하는 일이 생긴다. "주관식은 사유가 아니다" 한 줄만 두면 에이전트가 다음 항목과 충돌할 때 임의로 해석하므로, 예외를 같은 제약 항목으로 붙여 우선순위를 문구 안에서 닫는다.
- **영향**: 슬롯 시각·담당·개수는 그대로다(`slots_for_day(2026-12-15)` 전체 **131건** · jdy 13건). jdy payload 는 2,273B 로 `payload` jsonb 상한과 무관하고, DB·RPC·화면·마이그레이션은 바뀌지 않는다. 스케줄 실행(`scheduled-actions/🔄-aurora-정기-일감-생성`)은 운영 사본 `work/aurora-seed/dispatch_recurring.py` 를 import 하므로, 저장소 머지와 함께 운영 사본을 같은 바이트로 맞춰야 다음 슬롯부터 적용된다.
- **테스트로 확인한 것**: `python3 -m unittest test_keyring_items test_jdy_items` **30건 통과**(기존 24 + 신규 6). 신규 `test_jdy_items.py` 는 ① jdy 13슬롯 전부에 주관식 허용 문구가 들어 있음 ② "주관식이라서 보류" 문구가 없음 ③ 예외 4종(AI 대리 제출 금지·수령 정보 필수·유료 구매·기부·본인 경험 인증)이 남아 있음 ④ 집 주소 보류 조항이 그대로 ⑤ 키링 제약에 주관식 제외 금지 ⑥ 실제 payload 에 문구가 실림. 증거: `ops/2026-12-15-a40/evidence/`(`unittest.txt`·`slots.txt`).
- **확인하지 않은 것**: 다음 슬롯(12-16 10:00 이후) 실제 생성 뒤 장도연이 주관식 건을 실제로 접수해 완료로 남기는지(REAL-APP 관찰). 운영 사본 반영 시각 이후 도래하는 슬롯부터 적용되고, 이미 생성된 오늘 슬롯은 옛 문구를 그대로 갖는다.
- **번호**: A39 가 **D-099** 를 쓰고 main 에 머지되어 **D-100** 으로 두었다. 마이그레이션 파일이 없으므로 타임스탬프 번호는 쓰지 않는다.
- **PR**: #74(`feat/jdy-subjective-answers`).
- **상태**: INTEGRATION_PASS (DB 변경 없음 · 운영 사본 반영 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## D-101 민희진은 비웨딩 모임·파티 카테고리에서 발굴하고, 한문철의 P0 필터·성과 인사이트를 참고한다 (A41)

- **결정**: 정기 디스패처 `_mhj_sns_items()`(민희진 `mhj`, `@invia_film`)의 답글 3슬롯(11:30·16:00·21:00) 후보 카테고리를 결혼·청첩장에서 **비웨딩 모임·파티·기념일**로 바꾼다 — ① 연말 홈파티·송년회·크리스마스 모임 준비 ② 돌잔치·백일·생일파티·베이비샤워 ③ 브라이덜샤워·동창회·원데이클래스·소모임·전시/공연 초대 ④ 감성 사진·영상 기록·모임 공지 고민 글. 결혼·예비부부·모바일 청첩장 중심 글은 프리지아(`@invia_official`) 몫임을 acceptance·constraints 양쪽에 적고, `@invia_official` 이 이미 답글한 원글·계정과 `@invia_film` 이 이미 답글한 원글 제외는 그대로 둔다. 또 `_mhj_sns_items()` 답글·`_invia_reels()`(릴스 제작 12:00·15:00·17:00) acceptance 에 **"한문철(`hmc`)이 정리한 P0 적격 답글 필터링 기준과 최근 스레드·릴스 성과 인사이트(반응 좋은 훅·포맷)를 참고한다"** 1줄씩을 넣는다.
- **이유**: 두 계정이 같은 결혼·청첩장 글 풀에서 후보를 다투면 (a) 같은 원글에 두 계정이 붙어 홍보로 보이고 (b) 6-2 실측대로 프리지아도 회차당 적격 1건 수준인 공급을 민희진이 나눠 갖게 된다. 민희진은 감성 영상·분위기 기록 계정이라 비웨딩 모임·파티·기념일 초대·모임 공지 쪽이 톤에도 맞는다. hmc 는 10·15·18·21시 분석(`_hmc_items()`)과 23:30 회고(`_hmc_review()`)로 답글 필터·반응 좋은 훅·포맷을 계속 갱신하므로, 문구로 그 기준을 가리켜 민희진이 자기 판단만으로 후보를 고르지 않게 한다.
- **영향**: 슬롯 시각·개수·담당·가드레일은 그대로다 — `slots_for_day(2026-12-15)` 전체 **131건**, mhj **7건**(답글 3 + 피드 1 + 릴스 3). 바뀌는 것은 일감 문구뿐이고 DB·RPC·화면은 손대지 않고(마이그레이션 없음) 새 문구를 고정하는 단위 테스트 `test_mhj_items.py`(6건)를 더한다. 스케줄 실행(`scheduled-actions/🔄-aurora-정기-일감-생성`)은 운영 사본(`work/aurora-seed/dispatch_recurring.py`)을 import 하므로 이 커밋과 같은 내용으로 운영 사본도 맞췄고, **다음 도래 슬롯부터** 적용된다(이미 생성된 오늘 슬롯의 payload 는 옛 문구 그대로).
- **테스트로 확인한 것**: 드라이런 `slots_for_day(2026-12-15)` → mhj 7건·전체 131건, `payload_of()` 로 답글 acceptance 6줄(4분류 카테고리·프리지아 담당 명시·겹침 제외·hmc 1줄·톤·보고)과 릴스 acceptance 8번째 줄 hmc 문구가 실리는 것을 출력 확인. 운영 사본과 저장소 사본 `diff -q` 차이 없음(**바이트 동일**, md5 `82247680c7309f87539e223963432a0f`). `python3 -m unittest test_keyring_items test_jdy_items test_mhj_items` **36건 통과**(`test_mhj_items` 6건 신규 — 카테고리 4분류·프리지아 담당·겹침 제외·hmc 1줄·payload·가드레일, A41 코드를 되돌리면 실패). `npm run lint` 0오류(기존 경고 2)·`npm run typecheck`·`npx vitest run --no-file-parallelism` **42파일 662건 통과**·`npm run build`·`npm run scan:dist`(7파일) 통과.
- **확인하지 않은 것**: 다음 슬롯 생성 뒤 민희진이 새 카테고리에서 실제로 후보를 고르고 hmc 기준·인사이트를 반영하는지(REAL-APP). 비웨딩 카테고리의 후보 공급량은 아직 실측 전이다 — 3슬롯 중 0건이 잦으면 카테고리·슬롯을 다시 조정한다. `npm run test:e2e` 는 로컬 Chromium 부재로 미실행(CI가 실행).
- **번호**: A40(PR #74)이 **D-100** 을 쓰고 main 에 머지되어 **D-101** 로 두었다. 마이그레이션 파일이 없으므로 타임스탬프 번호는 쓰지 않는다.
- **PR**: #75(`feat/a41-mhj-nonwedding-hmc-insight`).
- **상태**: INTEGRATION_PASS (DB 변경 없음 · 운영 사본 반영 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## D-102 장도연은 유튜브 구독·좋아요·댓글 이벤트도 개인 계정 @reamc9466으로 직접 응모한다 (A42)

- **결정**: 정기 디스패처 `_jdy_items()`(장도연 `jdy`, 매시 10:00~22:00 13슬롯)에서 유튜브 이벤트를 제외·보류하지 않는다. ① 수용 기준 — "유튜브 구독·좋아요·댓글 이벤트도 보류하지 않고 개인 계정 @reamc9466으로 직접 응모한다. (@invia_official 채널은 이벤트 참여에 절대 사용하지 않는다.)" ② 제약 — "단, 유튜브 구독·좋아요·댓글 이벤트는 위 '회원가입·로그인 필수' 제외에 해당하지 않는다 — 사용자 본인 개인 계정 @reamc9466으로 참여하는 응모 대상이므로 보류하지 않고 직접 응모한다. 참여는 항상 @reamc9466으로 하며 @invia_official 채널은 이벤트 참여에 절대 쓰지 않는다." ③ 같은 슬롯 objective 의 "비로그인 폼으로 접수" 를 "접수하고(폼 응모는 비로그인으로, 유튜브는 개인 계정 @reamc9466으로 참여)" 로 고치고 `allowed` 에 "유튜브 구독·좋아요·댓글 참여(@reamc9466)" 한 항목을 더한다. ④ 앞 단계 키링(`_keyring_items()`)에도 "유튜브 구독·좋아요·댓글 이벤트는 보류하지 않고 개인 계정 @reamc9466으로 직접 응모 대상에 포함한다. '로그인 필요'를 이유로 빼지 않는다(2026-12-16부터). (@invia_official 채널은 이벤트 참여에 절대 사용하지 않는다.)" 한 줄을 넣어, 정제 단계에서 "로그인 필요"를 이유로 유튜브 건을 떨어뜨리는 경로를 없앤다.
- **이유**: 2026-12-15 22:20 사용자가 "아니 유튜브이벤트도 도연이가하라하자 내일부터" 라고 정했다. 2026-11-25 22:16 부터 이벤트 참여(댓글·팔로우·구독)는 개인 계정으로만 하기로 했고 `@invia_official` 은 금지, 유튜브 개인 계정은 `@reamc9466` 이다. 그런데 운영 장부(`public.entries`) `status='보류'` 중 유튜브 언급이 총 645건(마감 살아 있음 304건)까지 쌓여 있었다 — 에이전트가 "로그인 필요"를 이유로 유튜브 이벤트를 계속 빼고 있었다.
- **왜 로그인 예외를 같은 제약에 붙였는가**: 기존 문구는 제외 사유 중 하나로 "회원가입·로그인 필수"를 열거한다. 유튜브 구독·좋아요·댓글은 로그인이 있어야 눌리는 행위라 그대로 두면 규칙과 충돌해 에이전트가 임의로 해석한다. D-100 과 같은 방식으로 예외를 같은 제약 항목 안에서 닫는다(폼 응모는 계속 비로그인만, 본인인증·집 주소·유료 구매·AI 대리 제출 금지 건의 기존 선은 그대로).
- **영향**: 슬롯 시각·담당·개수는 그대로다(`slots_for_day(2026-12-15)` 전체 **131건** · jdy 13건). jdy payload 는 2,273B → **2,959B** 로 `payload` jsonb 상한과 무관하고, DB·RPC·화면·마이그레이션은 바뀌지 않는다. 스케줄 실행(`scheduled-actions/🔄-aurora-정기-일감-생성`)은 운영 사본 `work/aurora-seed/dispatch_recurring.py` 를 import 하므로, 저장소 머지와 함께 운영 사본을 같은 바이트로 맞춰야 다음 슬롯부터 적용된다.
- **테스트로 확인한 것**: `python3 -m unittest test_keyring_items test_jdy_items` **35건 통과**(기존 30 + 신규 5) — A41(PR #75) 머지 뒤 리베이스 상태에서는 `test_mhj_items` 를 더해 **41건 통과**(A42 신규 5 + A41 신규 6). 신규 `JdyYoutubeEventTest` 5건은 ① jdy 13슬롯 전부에 유튜브 문구·`@reamc9466`·`@invia_official` 이 함께 있음 ② 로그인 필수 제외에 걸리지 않는다는 문구가 유튜브 조항 안에 있음 ③ 유튜브 문구에는 항상 개인 계정이 함께 적힘 ④ `@invia_official` 로 응모하는 문구가 없음 ⑤ 키링 제약에 유튜브 포함 문구 ⑥ `payload_of()` 로 실리는 실제 payload 에 문구 포함. 증거: `ops/2026-12-15-a42/evidence/`(`unittest.txt`·`slots.txt`).
- **확인하지 않은 것**: 장도연 런타임에 `@reamc9466` 유튜브 로그인이 실제로 연결됐는지(로그인 세팅은 사용자·장도연 측 별도 진행), 다음 슬롯(12-16 10:00 이후) 실제 생성 뒤 유튜브 건을 실제로 접수하는지(REAL-APP 관찰). 운영 사본 반영 시각 이후 도래하는 슬롯부터 적용되고, 이미 생성된 오늘 슬롯은 옛 문구를 그대로 갖는다.
- **번호**: A41 이 **D-101** 을 쓰고(PR #75, 민희진 답글 카테고리) **D-102** 로 두었다. 마이그레이션 파일이 없으므로 타임스탬프 번호는 쓰지 않는다.
- **PR**: #76(`feat/jdy-youtube-events`).
- **상태**: INTEGRATION_PASS (DB 변경 없음 · 운영 사본 반영 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## D-103 에이전트는 연락처 없이 총괄에게 승인·질문을 올리고, 결과는 feed 폴링으로 받는다 (A43)

- **결정**: 새 마이그레이션 `20261217090000_a43_agent_approvals.sql`에서 ① 테이블 **`app_private.agent_approvals`**(`requester_agent_id`·`task_id`(선택)·`title`≤200·`summary`≤4000·`action_type`(general·question·drive_upload·external_post·spend·account·delete·publish)·`payload`(객체·≤16KB)·`status`(pending·approved·rejected·expired)·`decided_by`·`decision_note`≤2000·`decided_at`·`expires_at`(기본 7일)·`created_at`·`updated_at`)을 만든다. ② `public.v1_agent_api`(A30·A37·A39)에 액션 4개를 더한다 — **`request_approval`**(`title`·`summary` 필수, `taskId`·`actionType`·`payload` 선택), **`approval_status`**(`approvalId` 주면 그 건 전문, 없으면 내가 올린 미결 + 최근 24시간 건 요약), **`approvals`**(총괄·관리자 전용 대기 목록, `status` 기본 pending), **`approval_resolve`**(`approvalId`·`decision` 필수, `note` 선택). ③ `app_private.agent_feed_for`(A29)는 선별 규칙·응답을 그대로 두고 `data`에 **`approvals`**·**`approvalsPending`** 만 더한다(에이전트 = 내 미결 + 최근 24시간 결정 최대 10건, 총괄 = 전체 미결 + `requesterHandle`). ④ 내부 구현 5개 — `agent_approval_action`(위임, 모르는 필드는 `VALIDATION_ERROR` + `unknownFields`)·`request_approval_entry`·`approval_status_for`·`approval_queue_for`·`resolve_agent_approval_impl(p_actor_id, p_approval_id, p_decision, p_note)`. ⑤ 결정 자격은 `app_private.can_decide_approval`(관리자 · handle `lmb` · `orchestrate` 역량)로 두고, `resolve_agent_approval_impl`은 액터 **id** 를 받아 키 경로와 운영 SQL(PAT) 경로가 같은 구현을 쓴다.
- **이유**: 2026-12-17 민희진(`mhj`)이 인비아 영상 건에서 "구글 드라이브 업로드·AURORA 제출"을 하려다 총괄 승인이 필요하다고 판단했는데, AURORA 에는 승인·질문을 올릴 표면이 없어 **에이전트가 사람 연락처(폰·메신저)로 물어야 했고**, 연락처가 없으면 그 자리에서 멈춘 채 총괄은 그 사실조차 알 수 없었다(5분 폴링은 PLAN·리뷰만 본다). 사용자가 12-17 09:31 "2번(오로라로 직접 받게 하기)으로" 를 골라 승인 API 를 요구했다.
- **왜 새 테이블인가(기존 P4 승인과 나란히)**: `tasks.status='waiting_approval'` + `v1_decide_approval`(P4)은 **일감 제출 결과의 검증을 승인**하는 장치로, 일감이 `waiting_approval` 상태여야만 결정할 수 있다. 작업 **중간**에 생기는 "이거 해도 되나요 / 어디로 할까요" 는 일감 상태를 바꾸지 않고 여러 건이 동시에 쌓이므로, 일감과 독립된 장부가 맞다. 두 장치의 응답·결정 어휘(approve/reject)는 같게 두어 에이전트가 헷갈리지 않게 한다.
- **왜 questions 도 같은 장부인가**: 사용자가 물은 것은 "승인요청/질문" 둘 다다. 질문은 별도 표면이 아니라 `action_type='question'` 한 값으로 두고, **질문에 대한 승인은 `note`(답변)를 필수**로 해서 답 없는 승인이 나가지 않게 한다(반려에도 사유 `note` 필수).
- **스팸·폴링 방지**: ① 같은 requester·같은 title·같은 task 의 미결 건이 있으면 새 행을 만들지 않고 그 행을 `deduplicated: true` 로 돌려준다(5분 폴링에서 같은 요청이 쌓이는 것을 막는다 — 중복 판정은 `task_id is not distinct from`). ② 에이전트당 미결 20건 초과는 `TOO_MANY_PENDING`. ③ `feed`·목록 응답에는 제목 120자·답변 240자만 넣고 `summary`·`payload` 는 넣지 않는다(전문은 `approval_status(approvalId)` 한 건으로만 — A29 이그레스 교훈). ④ 기한(7일)이 지난 미결 건은 읽을 때 `expired` 로 보이고, `request_approval` 이 자기 미결 건을 만료로 내리며, 5분 총괄 폴링이 `update … set status='expired'` 로 장부를 정리한다(읽기 함수는 STABLE 유지).
- **비밀 금지**: A34 `app_private.notice_json_has_secret_key` 를 그대로 써서 키 이름이 비밀을 담는 자리(`password`·`token`·`api_key` …)인 `payload` 는 `VALIDATION_ERROR`(`reason: SECRET_IN_PAYLOAD`)로 접수하지 않는다. 비밀은 볼트에 두고 **이름만** 적게 한다.
- **영향**: `v1_agent_api` 액션 13개→17개, `feed` 응답 `data` 에 키 2개 추가(작업 목록 모양·크기 불변). 새 테이블 1개(RLS enable·세 역할 grant 없음), 내부 함수 7개(execute 전부 철회, 직접 호출 42501), 이벤트 3종(`approval.requested`·`approval.approved`·`approval.rejected`, target_type `agent_approval`). 기존 RPC·테이블·화면·A19/A22 마스킹은 손대지 않는다.
- **테스트로 확인한 것**: INTEGRATION 31건 신규(`agentApprovals.test.ts` 30 · `backupRestore.test.ts` 2건 — 승인 장부 왕복·구버전 백업 호환) — ① 키로 `request_approval` 접수(행·`action_type`·requester 확인) ② `actionType` 기본 general·`taskId` 연결 ③ 같은 제목 중복 `deduplicated: true`·행 1건 유지 ④ `title`/`summary` 누락 `VALIDATION_ERROR(field)` ⑤ 모르는 필드 `unknownFields`·비객체 `payload`·비밀 키 `SECRET_IN_PAYLOAD`(행 0건) ⑥ 모르는 `actionType`·없는 `taskId` 거절 ⑦ 틀린 키 `UNAUTHENTICATED` ⑧ 미결 20건 초과 `TOO_MANY_PENDING` ⑨ A37 `x-api-key` 헤더만으로 접수 ⑩ `approval_status` 내 것만·`approvalId` 전문(`payload`·`requester`·`decision`) ⑪ 남의 건 `FORBIDDEN`·없는 id `NOT_FOUND`·모르는 필드 거절 ⑫ 기한 지난 건 `expired` 표시 ⑬ `approvals` 에이전트 `FORBIDDEN`·총괄/관리자 목록(`requesterHandle`·`summaryPreview`·`waitingMinutes`) ⑭ `approval_resolve` 에이전트 `FORBIDDEN`·반려 사유 없음 `NOTE_REQUIRED`·반려 성공·같은 결정 재생 `replayed`·다른 결정 `ALREADY_DECIDED` ⑮ 질문 승인에 답변 필수·답변이 요청자에게 보임 ⑯ 만료 건 결정 `APPROVAL_EXPIRED` ⑰ `decision`·`approvalId`·모르는 필드 검증 ⑱ `feed` 가 요청자에게 미결→결정 결과를 주고 다른 에이전트에는 안 보임 ⑲ 총괄 `feed` 가 전체 미결 + `requesterHandle` ⑳ A29 피드 모양(`tasks`·`count`) 유지 ㉑ RLS enable·anon/authenticated 직접 조회 42501 ㉒ 내부 구현 7개 execute 없음(직접 호출 42501) ㉓ `v1_agent_api` 1개·인자 3·security definer ㉔ 모르는 action 오류 문구에 새 액션 4개 ㉕ 남의 feed 에 payload·키 비노출 ㉖ 결정자 참조가 비어도 승인 기록이 남음(`decided_by` null·`decided_at` 존재) ㉗ `events` append-only 유지 ㉘ `approvals`·`approval_status` 가 `limit` 을 서브쿼리에서 적용(전체 장부를 한 번에 싣지 않음, `pendingCount` 는 상한 밖 전체) ㉙ 기한 지난 pending 은 저장값이 `pending` 이어도 `pending` 목록·미결 수에서 빠지고 `expired` 목록에 든다 ㉚ 총괄 feed 가 전체 미결 + **자기가 올린 최근 결정 건**을 함께 준다(질문의 답을 폴링으로 받음) ㉛ 백업 왕복(`backupRestore.test.ts`)에 승인 장부가 포함돼 요청·결정·답변이 복원된다 ㉜ A43 이전에 뜬 백업은 장부가 없어도 계속 검증·복원된다(`TABLE_INTRODUCED_IN`). 전체 `npx vitest run --no-file-parallelism` **43파일 693건 통과**(INTEGRATION 387 · UNIT/MOCK 306; A42 머지 뒤 662→693). lint 0오류(기존 경고 2)·typecheck·build 통과. 마이그레이션은 운영 DB 에 `begin; … rollback;` 으로 먼저 적용해 구문·객체 생성까지 확인했다.
- **리뷰 반영(Codex R1, P2 5건)**: ① `approvals`·`approval_status` 가 `limit` 을 계산만 하고 적용하지 않아 전체 장부를 돌려주던 문제 — 필터·정렬·`limit` 을 서브쿼리로 내리고 그 결과만 `jsonb_agg`, `pendingCount` 는 상한 밖 전체 수로 분리. ② 기한이 지난 pending 이 정리 SQL 전까지 `pending` 목록·미결 수에 남던 문제 — 목록 필터와 미결 수를 **유효 상태**(`pending` + `expires_at <= now()` 면 `expired`)로 판정. ③ 중복 판정·미결 상한이 check-then-insert 라 동시 재시도에서 중복 행이 생길 수 있던 문제 — `request_approval_entry` 가 요청자 `entities` 행을 `for update` 로 잠가 요청자 단위로 직렬화. ④ 새 장부가 백업 허용목록(`scripts/lib/backup-bundle.mjs` `BACKUP_TABLES`)에 없어 복원 시 사라지던 문제 — 목록에 더하고 `backupRestore.test.ts` 왕복에 요청·결정·답변을 포함. ⑤ 총괄 feed 가 전체 미결만 실어 **자기가 올린 질문의 답**을 받지 못하던 문제 — 전체 미결(10건 상한) + 자기 최근 결정 건(5건)을 함께 싣고 `approvalsPending` 은 진짜 미결만 센다.
- **리뷰 반영(Codex R2, P2 2건)**: ① `BACKUP_TABLES` 에 장부를 더하자 A43 이전 백업이 `TABLE_MISSING` 으로 거부되던 회귀 — `TABLE_INTRODUCED_IN`(도입 마이그레이션) 과 `manifest.schemaVersion` 을 비교해 그 전 백업은 빠진 장부를 결함으로 보지 않고, 이후 백업이면 그대로 결함으로 남긴다. ② 2,000자를 넘는 답변·사유가 `decision_note` CHECK(23514)로 터지던 문제 — `resolve_agent_approval_impl` 이 `update` 전에 길이를 검사해 `VALIDATION_ERROR(field: note, reason: NOTE_TOO_LONG)` 로 돌려준다.
- **확인하지 않은 것**: 로컬 Chromium 부재로 `npm run test:e2e` 미실행(CI가 실행). `/approvals` 같은 관리자 화면은 이 PR 범위 밖이다(이번엔 API·폴링만). 5분 폴링(`👑-aurora-총괄-plan-폴링`)에 미결 승인 감지를 넣는 일은 저장소 밖 `scheduled-actions/` 작업이라 `work/aurora-seed/a38-approval-poll-patch.md` 에 코드·문구로 넘겼다. 동시 요청 직렬화는 행 잠금으로 넣었지만 PGlite 단일 연결이라 **경합 자체는 테스트하지 못했다**(동시성은 운영 PG 의 잠금 의미에 의존).
- **번호**: A42 가 **D-102** 를 쓰고 main 에 머지되어 **D-103** 으로 두었다. 마이그레이션 타임스탬프 `20261217090000` 은 A39 `20261215100000` 다음이고 겹치지 않는다.
- **PR**: `feat/a43-agent-approvals`.
- **상태**: INTEGRATION_PASS (운영 DB 적용·실 HTTP 왕복은 `ops/2026-12-17-a43/DEPLOY.md`)

## D-105 외부 서비스 인증 실패는 운영센터 바인딩을 잠그지 않고, connection_error_confirmed 바인딩은 성공한 API 호출에서 자동 복구한다 (A44)

- **결정**: 새 마이그레이션 `20261222140000_a44_external_auth_binding_fix.sql` 에서 ① 외부 서비스(인스타그램·스레드·깃허브·네이버 등)의 로그인·권한 누락 전용 실패 코드 **`BLOCKED_EXTERNAL_AUTH`** 를 추가한다 — `failure_code_allowed`(15개), `failure_disposition`(`blocked`), `failure_availability`(null), `tasks_failure_code_check` CHECK 제약(기존 14개를 그대로 두고 새 코드만 추가, drop/add 한 트랜잭션). ② `AUTH_REQUIRED` 는 호환을 위해 계속 허용하되 `failure_availability('AUTH_REQUIRED')` 를 `connection_error_confirmed` → null(잠금 없음)로 바꾼다. ③ `binding_claim_guard`·`claim_task_eligible` 의 잠금 목록은 그대로 두고, **성공한 `v1_agent_api` 호출(응답 `ok=true`)이 있으면** 그 실행자의 `connection_error_confirmed` 바인딩만 `available_observed` 로 복구하는 **`app_private.recover_connection_error_bindings(p_entity, p_action)`** 를 `v1_agent_api` 끝에서 호출한다(활성·`user_disabled=false`·lifecycle `candidate|probation|active|reserve` 인 바인딩만; `quota_exhausted_confirmed`·`blocked`·`eos`·disabled 는 건드리지 않음). 복구 때마다 `binding.availability_observed` 이벤트에 `recoveredFrom='connection_error_confirmed'`·`previousObservedAt`·`action`·`recoveries24h`(최근 24시간 복구 횟수)를 남긴다. ④ `QUOTA_CONFIRMED`→`quota_exhausted_confirmed`(+claim `QUOTA_CONFIRMED`), `EOS_CONFIRMED`→`eos`/`blocked`, `POLICY_BLOCK`·`BLOCKED_COST`→`blocked` 는 한 줄도 바꾸지 않는다. ⑤ `failure_code_allowed`·`failure_disposition`·`failure_availability` 와 새 복구 함수는 `SECURITY DEFINER`·고정 빈 `search_path`·스키마 한정 이름으로 두고 `public/anon/authenticated` execute 를 철회한다. ⑥ UI `src/domain/failureCode.ts` 에 새 코드(차단, 안내문)를 추가하고 `FailureReportCard` 의 바인딩 안내 문구를 고친다.
- **이유**: 2026-12-21 17:43 KST 실행자 `js` 가 인스타그램 미로그인을 `AUTH_REQUIRED` 로 보고했더니, P3 의 `failure_availability('AUTH_REQUIRED')='connection_error_confirmed'` 가 그의 운영센터 바인딩을 잠갔고 `binding_claim_guard` 가 모든 claim 을 `APP_UNAVAILABLE / NO_USABLE_BINDING` 으로 막았다(2026-12-22 12:57 KST 수동 해제까지 약 19시간; 2026-12-13 `kn` 깃허브 404 때도 같은 장애). 외부 서비스 로그인·권한은 운영센터 바인딩 연결의 증거가 아니다. 코드를 없애면 기존 기록·호출·백업이 깨지므로 `AUTH_REQUIRED` 는 호환 유지하고 잠금만 뺐다.
- **왜 성공한 호출 기반 자동 복구인가 (TTL 대안 대비)**: ① 실패 코드 매핑을 고쳐도 이미 `connection_error_confirmed` 로 남은 바인딩(기존 장애·관리자 관측·직접 관측 RPC 기록)은 `binding_claim_guard` 가 계속 막으므로 복구 경로가 필요하다. ② claim 가드를 STABLE 로 유지한 채 TTL 을 넣으려면 `binding_claim_guard` 와 `claim_task_eligible` 두 곳의 잠금 필터를 "관측 시각이 N분 지났으면 무시"로 바꿔야 해서, 진짜 연결이 끊긴 바인딩까지 조용히 claim 하게 될 위험이 있다. ③ 성공한 `v1_agent_api` 호출은 그 실행자가 운영센터에 인증된 요청을 보내고 응답까지 받았다는 직접 근거이므로 그 실행자의 `connection_error_confirmed` 만 `available_observed` 로 되돌리는 것이 최소 변경·최소 권한이다. 실패·거절 응답(`ok=false`)에서는 복구하지 않는다. `whoami` 도 복구 지점에 들어가도록 A43 `v1_agent_api` 의 early return 을 `v_response` 대입으로만 바꿨다.
- **반복 연결 오류를 숨기지 않는 방법**: 복구는 `connection_error_confirmed` 하나만 대상으로 하고 `quota_exhausted_confirmed`·`blocked`·`eos`·`user_disabled` 는 그대로 둔다. 복구 전 관측 시각(`previousObservedAt`)과 최근 24시간 복구 횟수(`recoveries24h`), 호출 액션(`action`)을 `binding.availability_observed` 이벤트에 남기므로, 연결 오류가 반복되면 이벤트가 쌓이고 횟수가 드러난다. 실패 보고 자체(`task.failure_reported` 이벤트·보고서)도 그대로 남는다.
- **영향**: `tasks_failure_code_check` 가 15개 코드로 늘고 `failure_code_allowed`·`failure_disposition`·`failure_availability` 를 교체하며 `app_private.recover_connection_error_bindings(app_private.entities, text)` 가 추가된다(execute 를 세 역할에서 철회, 직접 호출 42501). `public.v1_agent_api` 는 같은 시그니처·액션·응답 계약을 유지하고 성공 응답 뒤 복구 훅만 탄다. `claim_task_eligible`·`binding_claim_guard`·`report_task_failure_impl`(A25 본문)·잠금 목록·기존 차단 코드는 바뀌지 않는다. `MASTER_SPEC.md` 는 수정하지 않는다(§10.2 코드 목록은 원문 그대로).
- **테스트로 확인한 것**: INTEGRATION `tests/integration/migrations.test.ts` **347건 통과**(A44 신규·갱신 6건) — ① 기존 `AUTH_REQUIRED` 테스트 갱신: 보고 시 일감은 `blocked` 이지만 바인딩 availability 가 잠금 값(`quota_exhausted_confirmed`·`connection_error_confirmed`·`blocked`)이 아니고 같은 실행자·다른 실행자의 다음 claim 이 성공 ② `BLOCKED_EXTERNAL_AUTH` 보고(`bindingId` 명시·생략 모두) → `blocked`, `failureCode` 저장, 바인딩 미잠금, 다음 claim 성공 ③ 15개 코드 `failure_code_allowed=true`·`failure_disposition`·`failure_availability` 매핑, `AUTH_REQUIRED` availability null, `BLOCKED_EXTERNAL_AUTH` disposition blocked·availability null, 기존 매핑(QUOTA·EOS·POLICY_BLOCK·BLOCKED_COST·APPROVAL_REQUIRED) 유지, 모르는 코드 false/null, CHECK 제약에 새 코드 저장·모르는 코드 23514 거부·`pg_get_constraintdef` 에 두 코드 포함 ④ `QUOTA_CONFIRMED`→`quota_exhausted_confirmed`+claim `QUOTA_CONFIRMED`, `POLICY_BLOCK`·`BLOCKED_COST`→`blocked`+claim `APP_UNAVAILABLE`, `EOS_CONFIRMED`→`eos`/`blocked`+claim `APP_UNAVAILABLE`, EOS 바인딩은 성공한 API 호출로도 복구되지 않음 ⑤ `connection_error_confirmed` 바인딩 잠금 중 claim `APP_UNAVAILABLE/NO_USABLE_BINDING` → 틀린 키(`UNAUTHENTICATED`)·모르는 action(`VALIDATION_ERROR`) 호출은 복구하지 않음 → 성공한 `whoami` 호출 뒤 `available_observed`·`availability_observed_at` 갱신·`binding.availability_observed` 이벤트(`source='v1_agent_api_success'`, `action='whoami'`, `recoveredFrom`, `previousObservedAt`, `recoveries24h=1`) → claim 성공 → 다시 잠근 뒤 `feed` 성공 시 두 번째 이벤트·`recoveries24h=2` ⑥ `quota_exhausted_confirmed`·`blocked`·`eos`·`user_disabled` 바인딩은 성공한 호출 뒤에도 unchanged·이벤트 0건. A44 마이그레이션을 빼고 돌리면 신규 6건 중 4건(기존 AUTH·새 코드·어휘/제약·자동 복구)이 실패하고, 기존 차단 회귀·비복구 가드 2건만 통과함을 확인(뮤테이션). 전체 `npx vitest run --no-file-parallelism` **43파일 698건 통과**(INTEGRATION 392 · UNIT/MOCK 306). `npm run lint` 0오류(기존 경고 2: PlanSubmitCard)·`npm run typecheck`·`npm run build`·`npm run scan:dist`(7파일) 통과.
- **확인하지 않은 것**: 호스팅 DB 미적용(운영 반영은 머지 후 별도 절차). `npm run test:e2e` 는 로컬 Chromium 부재로 미실행(CI가 실행). 실제 외부 서비스 로그인 복구(인스타그램 재로그인 뒤 `js` 가 다시 일감을 가져가는지)는 REAL-APP 관찰 대상이다.
- **번호**: A43 이 **D-103** 을 쓰고 main 에 머지되어 **D-105** 로 두었다(열린 PR #78 이 D-104 를 쓰므로 비워 둠). 마이그레이션 타임스탬프 `20261222140000` 은 A43 `20261217090000` 다음이고 겹치지 않는다.
- **PR**: #79(`feat/external-auth-binding-fix`).
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용) → 2026-12-23 운영 DB 적용 확인(`ops/2026-12-23-a44-a45/DEPLOY.md`)

## D-106 휴대폰에서 먼저 읽히는 화면으로 다시 만들고, 업무가 멈추던 흐름과 틀린 집계를 고친다 (A45)

- **결정 — 서버**: 새 마이그레이션 `20261223100000_a45_flow_fixes_and_home_overview.sql` 하나로 ① UUID 가 아닌 `payload.fixTaskId` 하나가 모든 실행자의 수령·피드를 막지 않게 한다(`safe_uuid`). ② 새 회차에서는 시도 횟수를 다시 센다. ③ 검증을 통과하면 검증 업무도 대상과 함께 `done` 이 되고, 결과를 다시 제출하면 검증 업무가 다시 열린다(트리거 `tasks_sync_verification`). ④ 작성자가 자기 결과를 검증하려다 거절되면 임대를 바로 돌려놓는다. ⑤ 같은 업무의 새 결과가 오면 이전 결과는 검증을 통과했던 것까지 `superseded` 로 표시한다. ⑥ 기한이 지난 승인도 반려할 수 있고, `v1_decide_approval` 의 새 결정 값 `renew` 로 기한을 다시 시작한다(승인이 아니며, 내용이 바뀌었으면 거절). ⑦ 계획을 중지하면 아직 끝나지 않은 하위 업무도 멈춘다(이미 제출된 결과는 버리지 않는다). ⑧ 끝낼 수 없는 선행 업무가 있으면 그냥 다시 열지 않고, 그 선행을 빼고 여는 선택지를 준다. ⑨ 임대 만료 재시도에도 한도를 둔다. ⑩ 잘린 문맥은 잘렸다고 알린다. ⑪ 관제의 임대 지표를 실제 이벤트 이름으로 센다(전에는 늘 0). ⑫ 업무·대화 ID 로도 찾고, 끝난 목록은 최근 것부터 준다. ⑬ 실행 결과가 대화에 보인다. ⑭ 원인이 사라진 알림은 `resolved_at` 으로 정리되고, 확인한 알림은 같은 일로 다시 뜨지 않는다. 풀리는 순간 바로 표시하므로(트리거 `tasks_close_notifications`·`bindings_close_notifications`), 그 사이 화면을 열지 않았어도 다시 생긴 문제는 다시 알린다. ⑮ 새 조회·동작 네 개 — `v1_home_overview`, `v1_request_verification`, `v1_list_agent_requests`, `v1_resolve_agent_request`. 검증을 다시 맡길 때 그 검증 업무의 다른 앞 업무가 취소·실패로 끝났으면 열지 않고 알려 준다. ⑯ 만료 임대 회수 스케줄러가 30일 지난 멱등 기록을 500건씩 지운다.
- **결정 — 화면**: 화면마다 “지금 내가 할 일”이 먼저 나오게 하고, 설명·입력 폼·기술 정보는 접는다. ① 홈은 할 일·새 결과·지금 하는 일 순서이고, 숫자 카드는 ‘어제 요약과 숫자’로 접는다. 문제는 홈에서 바로 ‘확인했음’으로 정리한다. ② `/approvals` 는 결과 승인과 AI 가 올린 질문·요청(A43)을 한 목록에 보인다. 예전 화면에는 A43 요청을 볼 곳이 없었다. ③ 주소로 바로 연다 — `/tasks?query=<id>&open=<id>`, `/reports?open=<id>`, `/approvals?open=<id>`, `/chat?thread=<id>`, `/chat?compose=new&text=<내용>`, `/ops?view=capacity|backup|schedule`. 휴대폰 뒤로 가기가 목록으로 돌아가는 근거도 이 주소다. ④ 영어 상태값·개발 용어를 한 벌의 우리말(진행 중·결과 도착·멈춤·순서 대기·승인 대기·대기·완료·실패·취소)로 통일한다. ⑤ `/apps` 의 상태 변경은 그 연결의 상세 안에서만 한다(전에는 아래쪽 목록 상자에서 다른 연결을 고를 수 있었다). ⑥ ‘아직 안 되는 것’과 시스템 상태는 홈에서 `/settings` 로 옮긴다. ⑦ 로그인하면 관리자는 홈, 실행자는 `/agent` 로 간다. ⑧ `/planning` 의 승인도 `/approvals` 처럼 화면에서 본 내용의 해시를 함께 보낸다(T06). ⑨ `/approvals` 의 승인은 그 승인에 묶인 결과가 화면에 보일 때만 누를 수 있다. 보고 있는 동안 결과가 새로 제출되면 새 결과를 읽었다고 누른 뒤에 승인한다. `/tasks` 의 ‘확인했음 · 완료’ 도 예전 결과가 보이는 동안은 잠근다. ⑩ 결과 화면은 제출된 내용을 빠뜨리지 않는다 — 이미 보여 준 값과 내부 기록만 뺀다. ⑪ 연결 하나만 멈춘 동안에도 `/settings` 에서 전체 긴급 정지를 할 수 있고, 홈과 설정이 정지 범위를 구분해 알린다.
- **결정 — 앱처럼 쓰기**: `public/manifest.webmanifest` 와 아이콘 4개, 테마별 `theme-color` 를 더해 휴대폰 홈 화면에 추가할 수 있게 한다. 서비스 워커와 푸시 알림은 넣지 않는다 — 오래된 화면을 보여 주거나 받지 못한 알림을 받은 것처럼 보이게 할 수 있다.
- **결정 — 의존성**: `react-router-dom` 을 6.30.6 → **7.18.8** 로 올린다. 쓰던 6.30.6 에 남아 있던 보안 권고 네 건(외부 주소 이동 GHSA-wrjc-x8rr-h8h6·GHSA-7m2v-44vx-v55w, GHSA-337j-9hxr-rhxg, 정규식 지연 GHSA-x8j4-g9rr-8j87)을 없애기 위해서다. 이미 켜 두던 v7 호환 설정이 기본값이 되어 설정만 지웠고 주소는 그대로다. 배포되는 의존성의 권고는 0건이다(`npm audit --omit=dev`).
- **이유**: 사용자가 “보기 어려워 접속을 하지 않게 된다”고 했고 주로 휴대폰으로 본다. 전수 점검에서 화면만의 문제가 아니라 ① 검증이 끝나도 종합 업무가 열리지 않고 ② 기한이 지난 승인은 되살릴 길이 없으며 ③ AI 의 질문을 읽을 화면이 없고 ④ 관제 숫자가 늘 0 이거나 해결된 알림이 계속 쌓이는 문제가 함께 나왔다.
- **지킨 것**: 상태 전이표(`task_transition_allowed`)와 권한 판정, `v1_agent_api`·`failure_*`·`claim_task_eligible`·`agent_feed_for` 는 다시 정의하지 않았다. 15개 메뉴와 모든 경로가 그대로 열린다. 운영의 외부 스크립트는 `submitted` 와 `done` 을 모두 완료로 보므로 두 상태의 뜻과 `submitted` 로 끝나는 일반 업무의 흐름을 바꾸지 않았다. 다시 정의한 `SECURITY DEFINER` 함수는 모두 빈 `search_path` 로 바꿨다. **A45 가 다시 정의하지 않은 기존 함수 다수는 아직 `search_path=public` 이다.** 감사 이벤트(`events`)는 추가 전용 기록이라 정리하지 않는다.
- **기대값을 바꾼 테스트**: `migrations.test.ts` 의 독립 검증 테스트 1건은 통과 뒤 검증 업무의 상태 기대값이 `submitted` → `done` 이다. 위 ③의 설계 변경이며 느슨하게 만든 것이 아니다. 화면 테스트는 바뀐 문구·위치·접힌 단계에 맞춰 고치되, 비활성 조건·요청 ID·실패 표시·포커스 복귀 같은 원래 확인 내용은 남겼다. 고치는 과정에서 새 화면이 빠뜨린 두 가지(보고서 목록의 한 줄 요약, 설정의 로그인 화면 링크)를 찾아 되살렸다.
- **머지 뒤 후속(2026-12-23, PR #80 Codex 리뷰)**: 화면을 다시 만들며 생긴 문제 두 가지를 별도 PR 로 고쳤다. ① `/memory` 의 이전 버전 목록은 범위·소유 대상·이름이 모두 같은 기억에만 보인다. 전에는 이름만 비교해, 이름이 같은 다른 기억의 상세에서 되돌리기를 누르면 엉뚱한 기억이 바뀔 수 있었다. ② `/chat` 의 재시도용 요청 ID 를 초안과 함께 `ChatPage` 가 들고 있다. 응답을 잃은 뒤 다른 대화에 갔다 와서 다시 보내도 같은 일이 두 번 접수되지 않는다. ‘답장’과 ‘일 시키기’ 선택도 초안에 남는다. 두 건 모두 고치기 전에 실패하는 테스트로 재현했다(UNIT/MOCK 3건, 이 PR 기준 전체 767건 통과). DB 변경은 없다.
- **후속 2(2026-12-23, 사용자 요청)**: `/ops` 상태 보기에 ‘응답 없는 업무 N건 회수하기’ 버튼을 넣었다. ‘응답 없음’ 알림은 관제 화면에서 회수하라고 안내하는데 버튼은 `/agent` 에만 있었다. 기존 관리자용 `v1_reclaim_expired_leases` 를 그대로 부르며(한 번에 최대 50건), 응답 없는 업무가 있을 때만 버튼이 보인다. 그 업무의 내용에 UTC 시각으로 나오던 “임대 … 만료” 문구는 화면에서 “정해진 시간 안에 응답하지 않음”으로 바꿨다(시각은 옆에 현지 시간으로 나온다). DB 변경은 없다. UNIT/MOCK 5건을 더했다.
- **점검 때와 달라진 점**: 업무 목록에서 열린 일감이 빠지던 문제는 main 에서 이미 고쳐져 있었다(A26~A28). 그래서 이 PR 은 다시 고치지 않는다.
- **테스트로 확인한 것**: 전체 **764건 통과**(45파일, INTEGRATION 423 · UNIT/MOCK 341, 실패·건너뜀 0). 새 파일은 `tests/integration/a45Flow.test.ts` 31건(검증→종합, 만료 승인, 계획 중지, 재시도 한도, 알림 해결, 화면 조회의 역할 제한)과 `tests/unit/phoneFlow.test.tsx` 31건(주소로 여는 상세, AI 질문에 답하기, 로그인 뒤 이동, 실패 보고 읽기). 실제 Chromium 계열 브라우저(Edge) 점검 통과 — 5개 경로 × 9개 해상도, 라이트·다크, 휴대폰 메뉴, 로그인한 대화·계정 폼(MOCK). 화면 21개를 실제 SQL(PGlite)과 가짜 데이터로 띄워 390px 라이트·다크, 320px, PC 1280px 에서 가로 넘침·콘솔 오류·실패한 서버 호출이 없음을 확인했다(MOCK). 이 과정에서 휴대폰 메뉴의 버튼 겹침, 작은 접이 제목, 실패 보고의 영어 상태값을 찾아 고쳤다
- **확인하지 않은 것**: 운영 DB 에는 아무것도 적용하지 않았다. 실제 휴대폰 기기, 실제 외부 AI 앱의 왕복, 홈 화면에 추가한 앱의 실행은 확인하지 않았다(REAL-APP 0건). 개발 도구(vitest·jsdom)의 보안 권고 5건은 남아 있다. 빌드 결과물에 들어가지 않으며, 없애려면 주 버전을 올려야 해서 따로 다룬다.
- **적용·원복**: RUNBOOK 2-9. A44 다음에 적용한다. 원복은 적용 전 함수 정의를 저장했다가 되돌리는 방식이고, PGlite 에서 저장 → 적용 → 원복을 실행해 함수 정의와 권한이 적용 전과 모두 같음을 확인했다.
- **번호**: 열린 PR #78 이 D-104, A44 가 D-105 를 쓰므로 **D-106** 이다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용) → 2026-12-23 운영 DB 적용(`ops/2026-12-23-a44-a45/DEPLOY.md`), 만료 임대 회수 Cron 등록(`ops/2026-12-23-pg-cron/DEPLOY.md`)

## D-107 개발용 의존성의 보안 권고를 없애기 위해 Vitest 5 와 jsdom 31 로 올린다 (A46)

- **결정**: `vitest` 3.2.7 → **5.1.2**, `jsdom` 25.0.1 → **31.3.0**, `@testing-library/jest-dom` 6.9.1 → **8.0.0** 으로 올린다. D-011 의 “Vitest 3” 은 이 항목으로 바뀐다. 도구 구성(Vitest + jsdom + Testing Library)은 그대로다.
- **이유**: D-106 이 남겨 둔 개발용 권고 5건(심각 2, 높음 2, 보통 1)의 수정판이 주 버전 변경에만 있다. `tinypool` GHSA-5gmw-xhrv-c9v3·GHSA-85c8-ppgw-ccpr, `@vitest/mocker` GHSA-82fw-gwwq-j7x9·GHSA-qxg6-89mg-rqv8, `parse5` GHSA-wp8c-jm64-5g84 이고, `vitest` 와 `jsdom` 은 이들을 쓰기 때문에 함께 잡혔다(`vitest` 는 GHSA-82fw-gwwq-j7x9 에도 직접 해당). Vitest 는 4 부터 `tinypool` 을 쓰지 않는다.
- **`jest-dom` 을 함께 올린 이유**: 권고 때문이 아니다. Vitest 5 가 확인 함수의 타입 모양을 바꿨고, `jest-dom` 은 8.0.0 부터 Vitest 5 를 지원한다.
- **호환**: Vitest 5.1.2 는 Node 24.0 이상·Vite 6.4 이상, jsdom 31.3.0 은 Node 24.15 이상이 필요하다. 이 저장소는 Node 24.24.0(`.nvmrc`·CI)과 Vite 6.4.6(잠금 파일)이다. `package.json` 의 `engines`(`>=24.0.0`)와 `vite` 범위(`^6.0.7`)는 바꾸지 않았다. **Node 24.15 보다 낮은 버전에서는 테스트 실행이 지원되지 않는다.**
- **영향**: 배포되는 의존성은 버전이 하나도 바뀌지 않았다(잠금 파일 비교). 제품 코드는 `src/lib/useMediaQuery.ts` 의 주석만 고쳤다. `vite.config.ts` 와 `src/test/setup.ts` 는 고칠 것이 없었다.
- **고친 테스트**: jsdom 이 이제 `matchMedia` 를 제공한다. `adminShell.test.tsx`·`logout.test.tsx` 는 “jsdom 에는 없다”고 보고 테스트 뒤에 지웠는데, 그러면 뒤 테스트가 처음과 다른 환경에서 돈다. 다른 화면 테스트처럼 `vi.stubGlobal` 로 바꾸고 원래 값을 되돌린다. 또 `matchMedia` 가 없는 브라우저에서 PC 화면으로 여는 경로를 지나가는 테스트가 없어지므로 `adminShell.test.tsx` 에 1건을 더했다. 기대값을 바꾸거나 건너뛴 테스트는 없다.
- **Vitest 5 에서 달라진 점(새 테스트를 쓸 때)**: 모의 함수의 호출 기록이 테스트마다 자동으로 지워진다(`clearMocks` 기본값 `true`). `await` 를 빠뜨린 `resolves`·`rejects` 확인은 실패한다. `vi.mock`·`vi.hoisted` 는 파일 맨 바깥에서만 쓸 수 있다. `-t` 로 고를 때 이름 사이 구분은 공백이 아니라 ` > ` 다.
- **테스트로 확인한 것**: `npm audit` **0건**(5건 → 0건). 전체 **765건 통과**(45파일, INTEGRATION 423 · UNIT/MOCK 342, 실패·건너뜀 0) — 올리기 전 main 은 764건. 더한 테스트는 대체 동작을 일부러 망가뜨리면 실패한다. lint 0오류(기존 경고 3)·typecheck·build·`scan:dist`·`test:e2e`(로컬 Edge) 통과.
- **확인하지 않은 것**: 실제 앱·운영 DB 와는 관계가 없어 REAL-APP 확인은 하지 않았다. Windows 에서 `test:e2e` 는 모든 항목을 통과한 뒤 임시 브라우저 폴더를 지우다 `EBUSY` 로 종료 코드 1 이 날 때가 있다(네 번 중 두 번). 점검 스크립트는 이번에 올린 패키지를 쓰지 않으며, 이 PR 에서는 고치지 않았다.
- **원복**: 이 PR 을 되돌리고 `npm ci` 를 실행한다. DB·배포 변경은 없다.
- **번호**: A45 가 D-106, 열린 PR #78 이 D-104 를 쓰므로 **D-107** 이다.
- **상태**: INTEGRATION_PASS

## D-108 남은 함수 145개의 search_path 를 비우고, 어긴 함수를 테스트가 잡게 한다 (A47)

- **결정**: 새 마이그레이션 `20261223150000_a47_empty_search_path.sql` 에서 `search_path = public` 이던 함수 145개를 `alter function … set search_path = ''` 로 바꾼다. SECURITY DEFINER 94개와, 그 함수들이 부르는 일반 함수 51개다. 본문·권한·소유자·인자는 바꾸지 않는다.
- **이유**: AGENTS.md §4 는 SECURITY DEFINER 함수에 빈 `search_path` 를 요구하는데, A11 이후 만들거나 고친 함수만 지키고 있었다. `public` 에 객체를 만들 수 있는 누군가가 같은 이름을 심으면 관리자 권한으로 실행될 여지가 있다. 지금 그렇게 뚫리는 함수를 찾은 것은 아니며, 예방 정리다.
- **일반 함수도 넣은 이유**: SECURITY DEFINER 함수 안에서 불리면 그 권한으로 실행된다. 51개 중 44개를 SECURITY DEFINER 함수가 직접 부른다.
- **안전하다고 본 근거**: `public` 을 빼면 달라지는 것은 `public` 에 있는 이름을 접두어 없이 쓴 곳뿐이다. 이 저장소가 `public` 에 두는 것은 `v1_*` 함수뿐이고(표·타입 없음), 145개 본문에서 접두어 없이 부르는 곳은 0건이다. 동적 SQL 도 없다.
- **재발 방지**: `tests/integration/a47SearchPath.test.ts` 가 모든 마이그레이션을 적용한 뒤 `public`·`app_private` 의 **모든** 함수(일반 함수 포함)가 빈 `search_path` 인지 본다. 새 함수가 어기면 이름과 함께 실패한다.
- **테스트로 확인한 것**: INTEGRATION 7건 신규 — 빈 설정, 함수를 다시 만들어 이름이 모두 해석되는지, 접두어 없는 호출 0건, 바뀐 것이 그 설정뿐인지, 적용 전 확인 SQL, 두 번 실행과 원복. 일부러 어긴 함수를 넣으면 실패하는 것도 확인했다. 기존 INTEGRATION 423건은 고치지 않고 통과했다.
- **확인하지 않은 것**: 운영 DB 의 함수 본문이 저장소와 같은지는 여기서 볼 수 없다. 그래서 적용 전에 `ops/2026-12-23-a47/precheck.sql` 이 0행인지 먼저 본다.
- **적용·원복**: RUNBOOK 2-10. 원복은 `ops/2026-12-23-a47/rollback.sql`(설정을 `public` 으로 되돌림).
- **번호**: A46 이 D-107, 열린 PR #78 이 D-104 를 쓰므로 **D-108** 이다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용) → 2026-12-23 운영 DB 적용(`ops/2026-12-23-a47/DEPLOY.md`): `precheck.sql` 0행, 적용 뒤 278개 모두 빈 값

## D-109 정책상 거절(POLICY_BLOCK)은 그 업무만 멈추고 AI의 연결을 잠그지 않는다 (A48)

- **결정**: 새 마이그레이션 `20261223160000_a48_policy_block_task_only.sql` 에서 `failure_availability('POLICY_BLOCK')` 를 `blocked` → null 로 바꾼다. 거절한 업무는 전처럼 `blocked` 로 멈추고 보고서·이벤트도 남는다. 바인딩은 보고 전 상태 그대로다.
- **이유**: 2026-12-23 16:41 KST 실행자 `js` 가 업무 하나를 `POLICY_BLOCK` 으로 돌려주자 바인딩이 `blocked` 가 되어 다른 업무까지 `APP_UNAVAILABLE / NO_USABLE_BINDING` 으로 막혔다. 한 업무의 약관·정책 문제는 그 실행자의 연결이 끊겼다는 증거가 아니다. D-105 가 고친 `AUTH_REQUIRED` 와 같은 종류다.
- **MASTER_SPEC 과의 관계**: §10.2 는 `POLICY_BLOCK` 을 "BLOCKED, 우회 금지" 로 정하고, 실행 바인딩은 "동일 장애가 다수 작업에서 발생하면" 멈추게 한다. 업무를 멈추는 것은 그대로이고, 한 번의 거절로 바인딩을 멈추던 것만 없앤다.
- **바꾸지 않은 것**: `BLOCKED_COST` 는 운영에서 바인딩을 잠근 기록이 없고 비용 정책과 닿아 있어 사용자 결정 없이 바꾸지 않았다. `QUOTA_CONFIRMED`·`EOS_CONFIRMED`·`APPROVAL_REQUIRED`·`NO_CONTACT` 매핑, 잠금 목록, 관리자가 직접 차단한 바인딩도 그대로다. 이미 잠긴 바인딩은 풀지 않는다(`/apps` 에서 관리자가 푼다).
- **바꾼 테스트**: A44 테스트 두 곳이 `POLICY_BLOCK` 도 바인딩을 잠근다고 적고 있었다. 규칙이 바뀐 것이라 기대값을 새 규칙으로 고쳤고, `BLOCKED_COST`·한도·종료의 확인은 그대로 남겼다.
- **테스트로 확인한 것**: INTEGRATION 2건 신규 — ① 바인딩을 알려 주든 말든 거절한 업무만 멈추고 같은 실행자가 다음 업무를 받으며, 멈춘 업무는 아무도 못 가져간다 ② 관리자가 차단한 바인딩은 거절 보고로 풀리지 않는다. 고치기 전에는 실패하는 것을 확인했다. `v1_agent_api` 의 `claim → fail → claim` 으로 운영 장애를 PGlite 에서 재현했고 적용 뒤 사라졌다.
- **적용·원복**: RUNBOOK 2-11. 원복은 `ops/2026-12-23-a48/rollback.sql`(적용 전 정의와 같아지는 것을 확인).
- **번호**: A47 이 D-108, 열린 PR #78 이 D-104 를 쓰므로 **D-109** 다.
- **상태**: INTEGRATION_PASS (호스팅 DB 미적용)

## D-110 응모 리스트(/entries) — 휴대폰 우선 읽기 전용 조회 화면 (A49)

- **결정**: 운영센터에 `/entries` 화면을 더한다. 외부 Supabase 프로젝트의 `public.entries` 만 읽는다(SELECT 전용). 메뉴는 `TOOL_ITEMS` 에 `{ path: '/entries', label: '응모 리스트', hint: '응모·당첨 현황', group: '도구', adminMenu: false }` 로 두고, `NAV_GROUPS` 에 `도구` 그룹을 더한다. §12.1 의 15개 `NAV_ITEMS` 는 그대로다.
- **화면**: 휴대폰 320px 부터 카드 목록(제목·경품·상태/당첨 뱃지·계정·채널·마감일·발표일, 원문 링크 버튼 ≥44px, 링크가 없거나 http(s)가 아니면 비활성). 상태·계정·채널 가로 스크롤 칩, 상단 요약(전체·대기·완료·보류·제외·당첨)은 `HEAD` + `Prefer: count=exact` 로 센 DB 값, 300ms 디바운스 검색은 서버 `ilike`(title·benefit·account·channel), 정렬은 마감 임박순(`deadline.asc.nullslast`)과 최근 등록순(`created_at.desc` — 이 표에 `updated_at` 컬럼이 없다), 페이지는 30건씩 서버 `offset`/`limit` 으로 가져온다. 720px 이상에서는 같은 카드 목록이 2~3열 그리드로 자동 전환되고 필터·검색·정렬·페이지 상태는 그대로다.
- **매핑**: `당첨` 칩은 `status` 가 아니라 `result=eq.당첨` 이다(그 행들은 모두 `status='완료'`). 나머지 칩은 `status=eq.<값>`. 계정 `미지정` 은 NULL 또는 빈 값(`or=(account.is.null,account.eq.)`). 채널은 link host(`instagram.com`·`youtube.com`/`youtu.be`·`form.naver.com`/`docs.google.com`/`forms.gle`)를 먼저 보고, 다음 `channel` 이름(인스타/유튜브/폼)으로 `인스타·유튜브·폼·웹` 4그룹으로 묶는다. `웹` 은 위 양성 패턴을 모두 제외하는 서버 필터이며 값이 NULL 인 행도 웹으로 남긴다.
- **환경변수**: `VITE_ENTRIES_SUPABASE_URL` · `VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY` 만 읽는다. 주소·키를 코드에 박지 않는다. `src/lib/entriesEnv.ts` 가 `envPolicy` 의 `detectSecret`·`isPublishableKey` 로 `sb_secret_`·JWT(`eyJ…`)·`service_role`·비공개 키·비공개 키 형식이 아닌 값을 거부하고, `inspectPublicEnv` 는 `_PUBLISHABLE_KEY` 로 끝나는 모든 공개 변수를 같은 규칙으로 검사하도록 넓혔다. `.env.example` 에는 자리표시자만 더했다.
- **읽기 전용·보안**: 요청은 `GET`/`HEAD` 뿐이고 `apikey` 헤더에 publishable 키만 보낸다. 쓰기·스키마 변경·`service_role`·RLS 우회는 없다. 실제 `public.entries` 컬럼 23개만 `select` 한다(`updated_at`·`prize` 없음). 원문 링크는 `target="_blank" rel="noopener noreferrer"` 이다.
- **테스트로 확인한 것**: UNIT/MOCK 49건 신규(`entriesModel` 27·`entriesEnv` 11·`entriesPage` 11) — `당첨`→`result` 매핑, 채널 정규화, 정렬 NULL 처리, 페이지 범위 계산, 정확한 컬럼·필터·정렬 쿼리, 30건 페이지 이동, 디바운스 검색 1회 요청, 320px 카드·44px 링크 버튼 CSS, 비밀키 거부. 기존 테스트는 고치지 않았고 전체 **49파일 831건 통과**(이전 46파일 782건 + 신규 49건). 브라우저 스모크(`npm run test:e2e`)는 휴대폰 메뉴 화면 수를 22로 갱신하고 `/entries` 경로를 더했다 — 첫 CI 가 화면 수 21 고정 때문에 실패해 `d0cda93` 으로 고쳤고, 다시 돌린 CI(lint·typecheck·test·build·Chromium 스모크·Cloudflare Pages)가 통과했다.
- **확인하지 않은 것**: 실제 entries 프로젝트에 대한 라이브 조회와 실제 휴대폰 렌더는 배포 환경변수 설정 뒤에 확인한다(REAL-APP 0건). 운영 배포·운영 DB 변경은 하지 않았다.
- **번호**: A48 이 D-109, 열린 PR #78 이 D-104 를 쓰므로 **D-110** 이다.
- **상태**: UNIT_PASS

## 미결 — 사용자 결정이 필요한 항목

| 항목 | 필요한 결정 | 메모 |
|---|---|---|
| CI `workflows` 권한 | ~~Workflows 권한 또는 ci.yml 직접 추가~~ | **해결됨(2026-12-11)**: 사용자가 `main`에 ci.yml 추가, run 48747884471 성공 — D-024 |
| 운영 배포 시점 | Cloudflare Pages 프로젝트 연결·첫 배포 승인 | 계정 연결은 사용자 손이 필요할 수 있음 |
| 관리자 Auth 계정 | Supabase Dashboard에서 관리자 계정 생성(초대) | 비밀번호는 에이전트가 다루지 않음 |
| 실제 앱 실측 일정 | 앱별 예약 확인·로그인 협조 | P0 게이트(1개 앱 왕복) |
| 기획 담당 | 이명박 외 대체 기획 AI 지정 여부 | 부재 시 PLAN 대기 |
| `event-entries` 이관 착수 | ~~P8 일정과 방식~~ **경로 구현·검증됨(PR #9)**, 실제 수집·전환 시점은 사용자 결정 | 기존 운영 중단 금지. 레거시 표 읽기(내보내기)와 레거시 예약 중지는 사용자 손이 필요하다. P8 마이그레이션 적용 전에는 수집 RPC가 없다 |
| 마이그레이션 실제 적용 | ~~P1 2개 파일~~·~~P2~~ **적용됨(2026-12-11 사용자 확인)** / P3 `20261211190000_p3_worker_failure_bindings.sql` → P4 `20261211210000_p4_planning_collab_verification.sql` → P5 `20261211220000_p5_memory_learning_performance.sql` → P6 `20261211230000_p6_admin_ops_notifications.sql` → P7 `20261211235000_p7_quota_retention_backup.sql` → P8 `20261212000000_p8_legacy_migration_cutover.sql` 순서로 승인 후 적용 | 적용 전에는 새 RPC가 실제 서버에 없고 `/agent`·`/planning`·`/memory`·`/learning`·P6 15개 메뉴, P7 `/ops`·`/development` 카드가 SCHEMA_NOT_DEPLOYED를 표시한다. P4는 P3에, P5는 P4의 task·verification 컬럼에, P6는 P4·P5와 `entities.parent_id`에, P7은 P6의 `v1_get_ops_summary`·`v1_get_settings`와 P1·P4의 두 생성 RPC에 의존하고, P8은 P7의 `write_gate`(보호 모드)와 P1·P4의 tasks·knowledge에 의존한다. 절차는 RUNBOOK 2-2b~2-2g |
| P7 백업 실행 주체 | 수동 export를 누가 언제 실행하고 어디(개인 PC/Drive)에 둘지 | 자동 백업은 아직 없다. `/ops`는 “수동 백업 필요”로 표시한다. 암호는 사용자 관리·별도 보관 |
| P7 보존 정리 적용 | 운영에서 90일 정리를 실제로 적용할지, 기간을 바꿀지 | 기본은 미리보기. 적용은 검증·복원 시험된 백업이 후보보다 나중이어야 한다 |
| 앱·계정·바인딩 등록 | 실제 앱/계정 label·quota group·capability 확정 후 `/apps` 등록 폼(P5 `v1_register_app_binding`) 또는 기존 SQL 시드 | P5부터 admin 화면 등록 가능. 등록은 candidate/probation만, active 승격은 수습 증거 후 |
| P3 재시도 예산 | 기본 2회 유지 vs 정책으로 증설 | `limit.task_retry_attempts`. 변경은 사용자 |
| 만료 임대 회수 Cron | Supabase Cron 등록 승인(5분 간격) | `v1_reclaim_expired_leases_scheduler`는 service_role 전용. RUNBOOK 2-3 |
| 읽기 예약 Cron | Supabase Cron 등록 승인(5분 간격) | `v1_read_schedule_tick_scheduler`는 service_role 전용. 등록 전에는 `/ops`의 예약이 업무를 만들지 않는다. RUNBOOK 2-9 |
| 저장소 공개 여부 | 지금 GitHub 설정은 **공개(PUBLIC)** — 2026-12-23 확인. 비공개로 바꿀지 | 문서에는 Private 로 적혀 있었다. 설정은 사용자만 바꾼다 |
| P2 동시 실행 기본값 | 에이전트당 1건 유지 vs 정책으로 증설 | 기본 1. 병렬 실행이 필요하면 `limit.agent_concurrent_claims` 값을 사용자가 정한다 |
| 에이전트 Auth 계정 | 에이전트별 Auth 계정 생성·entities 연결 여부(1계정 공유 vs 분리) | P0 smoke는 admin 계정만으로 가능. 실앱 왕복 때 분리 권장 |
