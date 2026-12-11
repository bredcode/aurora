# AURORA — Personal AI OS

> Intelligence in motion.

사람이 목표를 입력하면 가용한 AI 에이전트가 정해진 실행 기회에 업무를 **가져가(pull)** 분해·수행·검증·보고하는 운영센터입니다.
이 저장소는 그 운영센터의 **P0 부트스트랩**(저장소·문서·정적 앱·CI)이며, 데이터베이스·RPC·실제 앱 왕복은 아직 구현·검증 전입니다.

| 항목 | 값 |
|---|---|
| 제품명 | AURORA (오로라) |
| 저장소 | `bredcode/aurora` (Private) |
| 중앙 DB | Supabase 무료 프로젝트 `aurora` · 서울 리전 · ref `qhfkxytjtckkhchelwjl` |
| 호스팅 | Cloudflare Pages (무료 정적) 후보 · GitHub Pages는 상업 이용 정책 확인 후 |
| 스택 | Vite 6 + React 18 + TypeScript 5.6 + CSS variables |
| Node | 24 LTS (Krypton) `24.24.0` (`.nvmrc`) |
| 최상위 계약 | [`MASTER_SPEC.md`](./MASTER_SPEC.md) — 원문 그대로, 수정은 사용자 승인 |

## 지금 상태 (P0)

정직하게 구분합니다.

**되는 것**

- `npm run dev` / `build`로 정적 SPA 빌드, 라우트 `/` · `/login` · `/agent`
- 환경변수가 없을 때 흰 화면 대신 설정 안내 표시
- 업무 상태 머신(MASTER_SPEC §5.1)의 UI 미러 + 단위 테스트
- AI 워커 결과 양식의 계정·업무별 브라우저 임시 저장(localStorage)
- 로컬에서 lint → typecheck → test → build (Node 24.24.0)

**아직 안 되는 것 (미검증/미구현)**

- **CI 자동 실행 없음** — `.github/workflows/ci.yml`은 작성해 두었지만 Pickle GitHub App에 `workflows` 권한이 없어 저장소에 포함되지 못했습니다. Actions 실행 0건, 그래서 CI 통과로 표시하지 않습니다.
- 실제 외부 AI 앱 1개 이상의 예약 → 접속 → claim → submit 왕복 (P0 게이트, 미완료)
- 6개 업무 테이블 마이그레이션·RLS·RPC (P1·P2)
- 에이전트 실행 신원·임대 발급·멱등 제출 (P2)
- 운영 배포·백업·복원 (P7)
- E2E 자동화 (`npm run test:e2e`는 현재 의도적으로 실패합니다 — P1에서 Playwright)

## 시작하기

```bash
git clone https://github.com/bredcode/aurora.git
cd aurora
nvm use            # 24.24.0
npm ci
cp .env.example .env   # 공개 값만 채웁니다
npm run dev            # http://127.0.0.1:5173
```

### 환경변수

브라우저에 노출되는 값은 **두 개뿐**입니다.

```dotenv
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_<publishable-key>
```

- `VITE_SUPABASE_PUBLISHABLE_KEY`는 **`sb_publishable_…` 공개 키 형식만** 허용합니다. secret 키·JWT·`service_role`·개인키 블록은 런타임 검사(`src/lib/env.ts`)와 빌드 전 검사(`vite.config.ts`)에서 모두 차단되어 빌드가 실패합니다.
- `VITE_SUPABASE_PUBLISHABLE_KEY`는 공개용 키이지만, **모든 테이블 RLS와 RPC 명시 grant가 전제**일 때만 안전합니다(MASTER_SPEC §11).
- `service_role`(secret) 키, DB 비밀번호, JWT secret, AI 제공사 API 키, 사용자 세션·쿠키는 **이 저장소·빌드 산출물·보고서·채팅 어디에도 넣지 않습니다.** `.env`는 gitignore입니다.
- 실제 키는 사용자가 Supabase Dashboard에서 확인해 로컬 `.env`에만 넣습니다. 에이전트는 비밀값을 대신 읽거나 옮기지 않습니다.

## 명령

| 명령 | 하는 일 |
|---|---|
| `npm run dev` | 로컬 개발 서버 (127.0.0.1:5173) |
| `npm run lint` | ESLint 9 flat config |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test` | Vitest + jsdom + Testing Library |
| `npm run build` | typecheck 후 `dist/` 생성 (빌드 전 공개 env 비밀키 검사 포함) |
| `npm run scan:dist` | `dist/`에 비밀키 패턴이 없는지 검사 (CI와 같은 스크립트) |
| `npm run preview` | 빌드 결과 미리보기 |
| `npm run test:e2e` | 아직 없음(P1) — 현재 실패가 정상 |

## 구조

```text
MASTER_SPEC.md            제품 구현 계약(원문)
AGENTS.md                 개발 AI 행동 계약
docs/
  DECISIONS.md            합의·구현 결정 기록
  APP_CAPABILITY_MATRIX.md 앱별 실측표(초안, 전부 not_tested)
  RUNBOOK.md              장애·복구·무료 한도 대응
  TRACEABILITY.md         D01~D30 → 파일/테스트/증거
  RELEASE_CHECKLIST.md    P0~P8 및 출시 게이트
src/
  app/                    라우트·셸
  features/               home · auth · agent
  components/             공통 UI
  lib/                    env · supabase client
  domain/                 상태 머신 등 공통 규칙(UI 미러)
  styles/                 디자인 토큰·전역 스타일
tests/unit/               페이지 단위 테스트
scripts/                  check-dist-secrets.mjs (빌드 산출물 비밀 스캔)
public/                   favicon · _redirects
.github/workflows/ci.yml  PR/main 검증 — 로컬 사본만, 저장소 미포함(권한 대기)
```

## 디자인

브랜드 팔레트는 2026-12-11 디자인 브리프를 그대로 씁니다.

| 토큰 | 값 |
|---|---|
| Aurora Violet | `#8A5CFF` |
| Nebula Blue | `#4DA8FF` |
| Aurora Teal | `#2EE6C8` |
| Dawn Pink | `#FFB3E8` |
| Mist | `#F6F8FF` |

`src/styles/tokens.css`에 CSS variables로 두었고, 라이트/다크(시스템)와 900px 이하 모바일 레이아웃을 포함합니다.

## 배포 (아직 하지 않음)

Cloudflare Pages 기준:

- Build command: `npm run build`
- Output directory: `dist`
- Node version: `24.24.0`
- SPA 딥링크: `public/_redirects` (`/* /index.html 200`)
- 정적 산출물은 공개 접근 가능하므로 데이터 보호는 **Auth + RLS + RPC**가 담당합니다. 비밀은 절대 빌드에 포함하지 않습니다.

배포는 사용자 승인 후에만 수행합니다(MASTER_SPEC §16).

## 문서

- 설계·결정: [`docs/DECISIONS.md`](./docs/DECISIONS.md)
- 앱 실측: [`docs/APP_CAPABILITY_MATRIX.md`](./docs/APP_CAPABILITY_MATRIX.md)
- 운영 절차: [`docs/RUNBOOK.md`](./docs/RUNBOOK.md)
- 요구사항 추적: [`docs/TRACEABILITY.md`](./docs/TRACEABILITY.md)
- 출시 게이트: [`docs/RELEASE_CHECKLIST.md`](./docs/RELEASE_CHECKLIST.md)

## 원칙 (요약)

1. **유료 금지** — 추가 유료 서비스·AI API·유료 요금제·결제수단 등록을 전제로 하지 않습니다. 필요하면 `BLOCKED_COST`.
2. **비밀 금지** — 저장소·정적 자산·로그에 비밀값을 남기지 않습니다.
3. **PR 기반** — 모든 변경은 브랜치 + PR + 테스트 + 문서. 머지는 사용자가 검토 후 직접.
4. **정직한 보고** — 실제 작동 확인 없이 “완료”라 하지 않고, MOCK/UNIT/INTEGRATION/REAL-APP/PRODUCTION을 구분합니다.
5. **기존 인비아 운영 보호** — 이 저장소는 별도 시스템이며, 인비아 소스·DB·배포·마케팅을 건드리지 않습니다.
