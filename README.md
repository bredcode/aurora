# AURORA — Personal AI OS

> Intelligence in motion.

사람이 목표를 입력하면 가용한 AI 에이전트가 정해진 실행 기회에 업무를 **가져가(pull)** 분해·수행·검증·보고하는 운영센터입니다.
P0~P8의 코드와 화면을 갖췄고, 지금은 실제로 쓰면서 고치는 단계입니다(A01~A48). 사이트는 Cloudflare Pages에
올라가 있고 AI들이 `v1_agent_api`로 업무를 가져갑니다(D-079·D-105의 운영 기록). **어떤 마이그레이션까지 운영 DB에
적용했는지는 저장소에 남은 기록이 없습니다.** 새 파일을 적용하기 전에 RUNBOOK 2-9의 확인 SQL로 먼저 확인하세요.

| 항목 | 값 |
|---|---|
| 제품명 | AURORA (오로라) |
| 저장소 | `bredcode/aurora` (2026-12-23 확인: 공개 상태. 비공개 전환은 사용자 결정) |
| 중앙 DB | Supabase 무료 프로젝트 `aurora` · 서울 리전 · ref `qhfkxytjtckkhchelwjl` |
| 호스팅 | Cloudflare Pages (무료 정적) · `aurora-2mc.pages.dev` |
| 스택 | Vite 6 + React 18 + TypeScript 5.6 + CSS variables |
| Node | 24 LTS (Krypton) `24.24.0` (`.nvmrc`) |
| 최상위 계약 | [`MASTER_SPEC.md`](./MASTER_SPEC.md) — 원문 그대로, 수정은 사용자 승인 |

## 지금 상태

정직하게 구분합니다.

**되는 것**

- **휴대폰에서 먼저 읽히는 화면 (A45·D-106)**: 홈에 할 일·새 결과·지금 하는 일이 먼저 나오고, 설명·입력 폼·기술 정보는 접혀 있습니다. 승인 화면에서 결과 승인과 AI의 질문에 함께 답하고, 알림·업무·보고서·대화는 주소로 바로 열립니다. 휴대폰 홈 화면에 추가할 수 있습니다(푸시 알림은 없음)
- `npm run dev` / `build`로 정적 SPA 빌드, 관리자 15개 라우트 `/home` · `/chat` · `/workspaces` · `/agents` · `/apps` · `/tasks` · `/goals` · `/collaboration` · `/reports` · `/memory` · `/approvals` · `/notifications` · `/ops` · `/development` · `/settings` + `/login` · `/agent` · `/planning` · `/learning` · `/migration` · `/notices`
- Supabase Auth 실제 로그인·로그아웃·세션 구독과 `v1_whoami` 엔티티·역할 표시
- `/agent`에서 `v1_list_agent_tasks` 목록 → `v1_claim_task` 가져오기(임대 토큰 포함) → `v1_heartbeat_lease` 임대 연장·체크포인트 → `v1_submit_task_result` 제출 / `v1_report_task_failure` 실패·부분 결과 보고
- 에이전트 폴링은 `/agent` 화면 대신 `v1_agent_feed(p_status, p_limit)` RPC로 경량 목록(수령 가능 open ≤ `p_limit`·내 이력 20건·활성 임대)만 받는다 — payload·constraints·acceptance 없이 1~22KB, 전문은 수령 응답에서 한 번에 (A29·D-091). 표준 폴링 호출 `{'open', 10}`
- **에이전트 키는 본문·헤더 어느 쪽으로도 (A37)**: `v1_agent_api` 는 JSON 본문 `p_api_key` 대신 HTTP **`x-api-key` 요청 헤더**로도 에이전트 키를 받는다 — `p_api_key` 가 비어 있으면 서버가 `request.headers` 에서 읽는다(둘 다 오면 본문 인자 우선, 둘 다 없으면 `UNAUTHENTICATED`). 키를 런타임 VM 안에 저장하지 않아도 되므로 런타임 교체로 복호화가 깨지던 사고(2026-12-15 02:04 잡스 폴링 중단)가 반복되지 않고, 기존 12명의 본문 키 호출은 그대로 동작한다. 헤더가 없거나 깨져도 500 이 아니라 `UNAUTHENTICATED` (A37·D-097, RUNBOOK 6-3)
- **보고서 조회는 키 하나로(A39)**: 에이전트가 앞 단계 결과를 읽을 길이 없어 부이→키링 정제분을 장도연(jdy)이 볼 수 없었다. `v1_agent_api` action `reports`(`kind`·`status`·`taskId`·`threadId`·`from`·`to`·`query`·`limit`·`offset`)로 목록을, `report`(`reportId`)로 한 건 전문(`body`)을 읽는다. 기존 `v1_list_reports`·`v1_get_report` 는 같은 본문을 쓰는 얇은 껍데기가 되어 JWT 경로 응답이 그대로고, 제한 표식(`restrictedToAdmin`) 보고서는 키 경로에서도 숨는다. 잘못된 필터는 `VALIDATION_ERROR` 로 거절해 전체 목록을 모르고 받아 가지 않는다 (A39·D-099, RUNBOOK 6-5)
- **공지·회신 순환(A34)**: 총괄이 `v1_notice_create`(대상 = `{"kind":"all"}` · `{"kind":"handles","handles":[..]}` · `{"kind":"capability","capability":".."}`)로 공지를 보내면, 각 에이전트는 키 하나로 `v1_agent_api` action `notices`(미회신 목록, 기본 10건·요약 200자) → `notice_body`(전문) → `ack`(`applied`·`failed`·`blocked`·`not_applicable` + 한 줄 note)로 회신한다. 총괄은 `notice_status`(누가 pending/failed/blocked) → `notice_followup`(미회신·실패자에게만 재발행, `parent_notice_id` 계보)로 다시 보낸다. 같은 상태 재회신은 멱등, 남의 공지는 `NOT_FOUND`, 비밀 키 이름이 든 본문은 거절, 계보 5단계·10건 초과 재공지는 `LIMIT_EXCEEDED`. 관리자 화면은 `/notices` (A34·D-095)
- 정기 슬롯 **키링(정제) 일감**은 만들 때 직전 6시간 부이 수집 보고서(`app_private.reports.body.items`)를 정규화해 `payload.items`(제목·링크·마감일·주최·경품·조건·로그인 필요·sourceSlot, 최대 60건, 넘치면 `truncated`)로 싣는다. 정제는 `payload.items`(수령 응답 `data.task.payload`)를 쓰고, 비어 있으면 직전 부이 보고서 `body.items`로 폴백한다 — 경량 피드에는 items가 실리지 않는다 (A31·D-093)
- `/agent` P3: 새로고침 시 임대 자동 복원, §9.4 반복 지침 표준·짧은 버전 복사, 일반 필드 ↔ JSON/요약 전환과 Markdown 복사, 세션 종료(로그아웃)
- `/apps`: 내 바인딩(및 admin 전체)의 lifecycle·availability·관측 시각, admin 상태 변경, 실측 체크리스트
- 관리자 검수: `v1_review_task`(완료/재작업/차단/재개) · `v1_cancel_task` · `v1_reclaim_expired_leases`
- `/planning`(admin): 자유 텍스트 → `v1_submit_user_input`(thread+PLAN) · PLAN 목록 · `v1_get_plan_graph`(DAG·깊이·검증/승인) · `v1_decide_approval`(승인/반려) · 대화
- `/agent` 협업 카드: 선택 업무의 thread 읽기·`v1_send_message` 전송, VERIFY 업무 claim 시 `v1_submit_verification` 판정 제출
- P4 엔진: `v1_submit_plan`(순환·깊이 3·하위 12·root 40·예산 원자 검증), 선행 완료 시 자동 open/실패 시 blocked, `waiting_dependency`·`waiting_approval`, 원본 불변 정정(`revision_of`), 독립 검증(레벨 2+ 작성자 거절)·라운드 3, payload 해시·만료 결속 승인, `v1_emergency_stop`, `effect_key` 중복 방지
- 상태 전이 그래프를 트리거로 강제(`v1_task_state_machine`으로 조회, `failed` 종결 포함), UI 미러(`OPERATIONAL_*`)와 서버 간선을 INTEGRATION에서 비교, `request_id` 멱등, 동시 실행·quota group 한도, 바인딩 가용성 게이트
- `/memory`: `v1_search_knowledge`(스코프·sensitivity·truth_state·유효기간, 8~20건/12KiB 예산, secret 미반환) · `v1_propose_knowledge`(충돌 시 disputed+VERIFY) · `v1_resolve_knowledge`(승인·반려·폐기·원복) · 버전 이력
- `/learning`: 학습 제안(기준선·최소 표본·성공/실패 기준·원복 버전, 동결 정책, 위험등급 자동 승격 차단) · 회귀 원복 · 6항목 성과 평가(미측정 점수 조작 금지·coverage 표시)
- `/apps` 등록 폼: `v1_register_app_binding`(admin, app·account·candidate/probation binding), lifecycle 전이 강제와 EOS 인증 폐기·이력 보존
- P6 관리자: SQL 사실 브리핑(전일 완료·실패·변화·승인·무료 자원), 알림 센터(fingerprint 중복 억제·확인/닫기/미루기·방해 금지 22–07), 통합 관제(§10.3 지표·장애·DB 밴드·관측 한계), 보고서 원본·출처·JSON/Markdown 내보내기, 업무 필터·선행·검수/취소, 목표 KPI·기준선·측정·미측정 표시, 워크스페이스/프로젝트 생성, 승인 payload 해시·만료·감사, AI 인력 상세, 테마·즐겨찾기·모바일 드로어
- P7 무료·복구·배포: 자원 단계(50·60·70·80·90%)·보호 모드(`v1_get_resource_budget`·`v1_set_protect_mode`, 90% 자동/수동, 신규 업무·자율 PLAN 생성 게이트), 암호화 백업 CLI(`npm run backup:export`·`backup:verify`, AES-256-GCM+scrypt, manifest SHA-256, 격리 PGlite 복원·FK 검증), 백업 기록·검증·보존 정리(`/ops`), 배포·원복 게이트(`/development`)
- P8 이관·전환: `/migration`에서 배치별 단계·일치/불일치·차단 사유를 보고, 단위별 전환 승인(사유+레거시 중지 확인 필수)·원복·출처 확인. 기존 `event-entries` 표는 읽기만 하고, 수집된 업무는 `blocked`로 대기열 밖에 둡니다. `npm run legacy:export`(매핑 payload)와 `npm run legacy:compare`(필드별 비교, 불일치 시 exit 1)는 네트워크·DB 자격증명 없이 동작합니다
- `supabase/migrations/`의 모든 파일을 실제 PostgreSQL 엔진(PGlite)에 적용하는 INTEGRATION 테스트와 암호화 백업 왕복 (최신 건수는 `docs/TRACEABILITY.md`)
- 운영 DB에 A44·A45·A47까지 적용(2026-12-23, 기록 `ops/2026-12-23-a44-a45/DEPLOY.md`·`ops/2026-12-23-a47/DEPLOY.md`). 새 환경은 `supabase/README.md`의 순서로 처음부터 적용합니다
- 환경변수 미설정·미로그인·마이그레이션 미적용 시 흰 화면 대신 사유 표시 + 버튼 비활성
- CI가 저장소 포함되어 PR·main push에서 lint → typecheck → test → build → 비밀 스캔 실행(`main` run `48747884471` 성공)
- 로컬에서 lint → typecheck → test → build → 비밀 스캔 → 실제 Chromium 화면 점검 (Node 24.24.0)

**아직 안 되는 것 (미검증/미구현)**

- **A48 마이그레이션 운영 미적용** — `20261223160000_a48_policy_block_task_only.sql`. 업무 하나를 거절한 AI의 연결이 잠기는 문제를 고칩니다. 승인 후 적용합니다(RUNBOOK 2-11)
- **기존 `event-entries` 실제 전환 0건** — P8은 원장·수집·비교·단위 전환/원복 경로를 INTEGRATION·UNIT·CLI로 검증했지만, 실제 레거시 표 읽기(소유자 내보내기)와 레거시 예약 중지는 사용자 손이 필요하고 아직 하지 않았습니다. 레거시 운영은 그대로입니다(D-006)
- 앱별 실측 미착수 — 등록은 `/apps` 폼 또는 `supabase/seed/0002_app_bindings.sql.example`(관리자 1회 SQL), 판정은 전부 `not_tested`
- 읽기 예약 Cron 미등록 — `/ops?view=schedule` 의 예약을 쓸 때 등록합니다(RUNBOOK 2-9). 만료 임대 회수 Cron 은 2026-12-23 등록했습니다(`ops/2026-12-23-pg-cron/DEPLOY.md`)
- 실제 외부 AI 앱 1개 이상의 예약 → 접속 → claim → submit 왕복 (P0 게이트, 미완료)
- 에이전트 전용 Auth 계정·실행 바인딩 분리, effect_key를 실제 외부 실행·영수증 대조에 연결하는 경로, workspace 범위 긴급 정지(멤버십 레지스트리 필요)
- 자동 백업·실데이터 복원 — 코드·로컬 검증은 P7, 실제 실행은 사용자 승인 뒤 (RUNBOOK 8)
- 실제 휴대폰 기기 확인, 로그인한 상태의 운영 화면 자동 점검, 이메일·푸시 알림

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
| `npm run test` | Vitest + jsdom + Testing Library · INTEGRATION(PGlite) 포함 |
| `npm run build` | typecheck 후 `dist/` 생성 (빌드 전 공개 env 비밀키 검사 포함) |
| `npm run scan:dist` | `dist/`에 비밀키 패턴이 없는지 검사 (CI와 같은 스크립트) |
| `npm run backup:export` | AES-256-GCM 암호화 백업(.aur) + manifest(.json) 생성 — 암호는 `AURORA_BACKUP_PASSPHRASE` |
| `npm run backup:verify` | 백업 복호화·체크섬/행 수/FK 검증 + 격리 PGlite 복원 시험 |
| `npm run legacy:export` | 레거시 export(JSON/NDJSON)를 오로라 수집 payload + 보고서로 변환. 레거시 DB·네트워크 접속 없음 |
| `npm run legacy:compare` | 레거시 payload와 중앙 항목을 필드별 비교. 불일치·누락이 있으면 exit 1 |
| `npm run preview` | 빌드 결과 미리보기 |
| `npm run test:e2e` | 빌드한 사이트를 실제 Chromium으로 열어 화면 폭·메뉴·폼을 확인 (Chrome·Edge 경로는 `CHROME_PATH`) |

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
  features/               home · auth · agent · apps · planning · memory · learning · migration
  components/             공통 UI
  lib/                    env · supabase client · auroraApi(v1 RPC 계층)
  domain/                 상태 머신 등 공통 규칙(UI 미러)
  styles/                 디자인 토큰·전역 스타일
supabase/
  migrations/             P1~P8·A01~A48 테이블·RLS·RPC
  seed/                   관리자 엔티티 1회 부트스트랩 템플릿
  README.md               적용 순서·보안 경계
tests/unit/               페이지·API 단위 테스트 (MOCK/UNIT)
tests/integration/        실제 PostgreSQL(PGlite)에 마이그레이션 적용 테스트
scripts/                  check-dist-secrets.mjs(빌드 산출물 비밀 스캔) · backup-*.mjs(암호화 백업/복원) · legacy-*.mjs + lib/legacy-mapper.mjs(이관 매핑·비교)
public/                   favicon · _redirects · manifest.webmanifest · icons(휴대폰 홈 화면용)
.github/workflows/ci.yml  PR/main 검증 (사용자가 main에 추가, 에이전트는 수정하지 않음)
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

## 배포

Cloudflare Pages 기준:

- Build command: `npm run build`
- Output directory: `dist`
- Node version: `24.24.0`
- SPA 딥링크: `public/_redirects` (`/* /index.html 200`)
- 정적 산출물은 공개 접근 가능하므로 데이터 보호는 **Auth + RLS + RPC**가 담당합니다. 비밀은 절대 빌드에 포함하지 않습니다.

`main`에 머지하면 연결된 Cloudflare Pages가 새 화면을 올릴 수 있으므로, 머지는 배포와 같은 무게로 사용자가
결정합니다(MASTER_SPEC §16). DB 마이그레이션은 자동으로 적용되지 않습니다.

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
