# TRACEABILITY — D01~D30 요구사항 추적

상태 어휘: `NOT_STARTED` · `IMPLEMENTED_UNTESTED` · `UNIT_PASS` · `INTEGRATION_PASS` · `REAL_APP_VERIFIED` · `BLOCKED` · `RELEASED`.
“파일이 있다”와 “실제로 작동한다”는 다릅니다. P0에서는 상태 머신·셸만 코드가 있고, 서버·DB·실측은 아직 없습니다. CI 워크플로 파일은 로컬 사본만 있어 **저장소에서 실행되지 않습니다(Actions 0건)**.

## P0 산출물과 증거

| 산출물 | 위치 | 검증 | 상태 |
|---|---|---|---|
| 최상위 명세 원문 | `MASTER_SPEC.md` (sha256 `8900b0a8…7893d`) | CI 해시 검사 | 검증됨 |
| 개발 AI 계약 | `AGENTS.md` | 리뷰 | 검증됨 |
| 결정 기록 | `docs/DECISIONS.md` | 리뷰 | 검증됨 |
| 앱 실측표 초안 | `docs/APP_CAPABILITY_MATRIX.md` | 전 항목 `not_tested` 명시 | 검증됨(초안) |
| 운영 절차 | `docs/RUNBOOK.md` | 리뷰 | 검증됨 |
| 출시 체크리스트 | `docs/RELEASE_CHECKLIST.md` | 리뷰 | 검증됨 |
| 정적 앱 | `src/` (`/`, `/login`, `/agent`) | `npm run build`, 라우트 렌더 테스트 | UNIT_PASS |
| 상태 머신 UI 미러 | `src/domain/taskStatus.ts` | `taskStatus.test.ts` 7건 | UNIT_PASS |
| 환경 게이트(공개 키 화이트리스트) | `src/lib/env.ts` · `src/lib/envPolicy.ts` | `env.test.ts`·`envPolicy.test.ts` (음성 테스트 포함) | UNIT_PASS |
| 빌드 전 비밀키 차단 | `vite.config.ts` (`aurora-public-env-secret-guard`) | 비밀키 `.env`에서 `npm run build` 중단 확인 + 정책 단위 테스트 | UNIT_PASS |
| 빌드 산출물 비밀 스캔 | `scripts/check-dist-secrets.mjs` (`npm run scan:dist`) | 정상 dist 통과·가짜 비밀 파일 주입 시 실패 확인 | UNIT_PASS (로컬) · CI 미실행 |
| 세션 처리 | `src/features/auth/LoginPage.tsx` | `login.test.tsx` (signOut 오류·onAuthStateChange·해제) | UNIT_PASS |
| 드래프트 격리·검증 | `src/features/agent/draftStorage.ts` | `draftStorage.test.ts` + 페이지 테스트 | UNIT_PASS |
| 페이지 계약 | `tests/unit/pages.test.tsx` | 6건(라벨·비활성 사유·로컬 저장·CI 미구성 표시·계정 격리) | UNIT_PASS |
| CI | `.github/workflows/ci.yml`(로컬 사본) | Actions 실행 **0건** | **BLOCKED** — Pickle GitHub App `workflows` 권한 대기 |
| P0 smoke (Auth + 테스트 task) | — | 후속 PR (D-015) | **NOT_STARTED** |
| 실제 앱 왕복 | — | `docs/APP_CAPABILITY_MATRIX.md` | **BLOCKED(미실측)** |
| DB·RPC | — | — | **NOT_STARTED** |

## 요구사항 매핑

| ID | 요구사항(요약) | 단계 | 구현 위치(예정) | 검증 | 상태 |
|---|---|---|---|---|---|
| D01 | 완전 자동 운영형(기획→배정→수행→검증→보고→후속) | P2·P4 | `supabase/functions`, `src/domain` | T01·T09 | NOT_STARTED (P0: 상태 머신 미러만) |
| D02 | 인격 ID와 앱/계정/실행 바인딩 분리 | P1 | `entities`(kind=agent/app/binding) | T02·T16 | NOT_STARTED |
| D03 | 규칙 엔진 + AI 의미 판단 혼합 지휘 | P2·P4 | RPC + PLAN 작업 | T09·T11 | NOT_STARTED |
| D04 | 능력 기반 동적 조직·주업무 보호 | P2 | 배정 점수 RPC | T01·T02 | NOT_STARTED |
| D05 | 다중 연결 + 대체 경로 | P3 | `ExecutionBinding.mode` | T21·T22 | NOT_STARTED |
| D06 | 계층형 기억(user/global/workspace/project/agent/task) | P1·P5 | `knowledge` | T13 | NOT_STARTED |
| D07 | 무료 최대 활용 + 지능형 대기열 | P2 | `v1_claim_task`, quota group | T07 | NOT_STARTED |
| D08 | 계층형 자율 기획(목표→계획→하위) | P4 | `v1_submit_plan` | T09·T10 | NOT_STARTED |
| D09 | 위험도 기반 승인·외부 행동 통제 | P2 | `policies`, approvals | T06·T24 | NOT_STARTED |
| D10 | 적응형 교차검증(규칙/자체/독립/반론/승인) | P4 | `reports`, verification RPC | T12 | NOT_STARTED |
| D11 | 비동기 병렬 실행(의존성만 대기) | P2 | `tasks.depends_on` | T01·T18 | NOT_STARTED |
| D12 | 분산 실행(앱 자체 + 무료 클라우드) | P3 | `/agent`, worker 후보 | T21·T22 | NOT_STARTED (셸만) |
| D13 | 조직 집단학습(지침 버전·검증·원복) | P5 | `knowledge`/proposal | T28 | NOT_STARTED |
| D14 | 핵심 테이블 6개 + JSONB | P1 | `supabase/migrations` | DB 테스트 | NOT_STARTED (스키마 계약만 문서화) |
| D15 | 통합 채팅 + 개별 채팅 + 대시보드 | P6 | `src/features/chat` 등 | T23 | NOT_STARTED |
| D16 | 지능형 보고·알림(중복 억제) | P6 | `reports`, notification | T27 | NOT_STARTED |
| D17 | 제로트러스트(최소 권한·격리·감사) | P1 | RLS·RPC grant·`events` | T14·T15 | NOT_STARTED |
| D18 | 완전 이식형 백업·복구 | P7 | `scripts/backup` | T20 | NOT_STARTED |
| D19 | AI 인력 생애주기 | P5 | `entities`(lifecycle) | T16 | NOT_STARTED |
| D20 | 기존 자산 보존 + 단계적 재편 | P8 | 이관 스크립트·비교 운전 | T26 | NOT_STARTED |
| D21 | 웹 자율 접속 + 다중 인증(API 없이) | P0·P3 | `/agent`, `/login` | T21·T22 | IMPLEMENTED_UNTESTED (실제 앱·실제 로그인 미검증) |
| D22 | 관리자 UI + AI UI + 표준 인터페이스 | P6 | `src/app`, `src/features` | T23 | PARTIAL (P0 라우트 3개) |
| D23 | 적응형 분산 접속·연속 처리 | P2·P3 | claim 루프·임대 정책 | T22 | NOT_STARTED |
| D24 | 다단계 업무 전달(의존성·인수인계) | P4 | `tasks`/`reports` | T09·T10 | NOT_STARTED |
| D25 | 원인 기반 자율 복구 | P2 | failure code 처리 | T04·T17 | NOT_STARTED |
| D26 | 적응형 통합 관제 | P6 | `/ops` | T27 | NOT_STARTED |
| D27 | 다차원 성과 최적화 | P5 | 평가 테이블/지표 | T28 | NOT_STARTED |
| D28 | 자율 개발 + 검증 + 안전 배포 | P0·P7 | 브랜치·PR·CI·배포 게이트 | T25 | PARTIAL (PR만, CI는 BLOCKED — `workflows` 권한 대기, 배포·원복 없음) |
| D29 | 적응형 통합 워크스페이스 UI | P6 | 반응형 레이아웃 | T23 | PARTIAL (기본 셸·모바일) |
| D30 | 전수+실전+회귀 검증 | P0~P8 | `tests/*`, 실측표 | T01~T30 | NOT_STARTED |

## 갱신 규칙

- 상태를 올릴 때는 **증거 링크**(CI 실행, 테스트 출력, event ID, 스크린샷 경로, 관측 시각)를 같은 행에 적는다.
- `REAL_APP_VERIFIED`는 실제 앱 실행 기록이 있을 때만. UI 배포만으로는 올리지 않는다.
- 요구사항 해석이 바뀌면 `DECISIONS.md`에 새 항목을 추가하고 이 표의 “구현 위치”를 고친다.
