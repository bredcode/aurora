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
- **상태**: 구현 결정(위임 범위) · **현재 BLOCKED**: Pickle GitHub App에 `workflows` 권한이 없어 `.github/workflows/ci.yml`이 저장소에 포함되지 못했다(로컬 사본만 존재, Actions 실행 0건). CI green을 주장하지 않는다.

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

---

## 미결 — 사용자 결정이 필요한 항목

| 항목 | 필요한 결정 | 메모 |
|---|---|---|
| CI `workflows` 권한 | GitHub → Settings → Applications → Pickle → Repository permissions → **Workflows: Read and write**, 또는 사용자가 `.github/workflows/ci.yml` 직접 추가 | 그 전까지 Actions 0건 — CI 통과를 주장하지 않음(D-013) |
| 운영 배포 시점 | Cloudflare Pages 프로젝트 연결·첫 배포 승인 | 계정 연결은 사용자 손이 필요할 수 있음 |
| 관리자 Auth 계정 | Supabase Dashboard에서 관리자 계정 생성(초대) | 비밀번호는 에이전트가 다루지 않음 |
| 실제 앱 실측 일정 | 앱별 예약 확인·로그인 협조 | P0 게이트(1개 앱 왕복) |
| 기획 담당 | 이명박 외 대체 기획 AI 지정 여부 | 부재 시 PLAN 대기 |
| `event-entries` 이관 착수 | P8 일정과 방식 | 기존 운영 중단 금지 |
