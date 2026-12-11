# RUNBOOK — 운영·장애·복구 절차

대상: AURORA 운영센터. 2026-12-11 기준 **정적 SPA + 마이그레이션·RPC 코드**가 있고, 마이그레이션은
아직 실제 프로젝트에 적용되지 않았습니다. 스케줄러(Cron)는 없습니다. 아래 절차 중 “미구현”으로 표시된
것은 지금 실행할 수 없으며, 해당 단계에서 실제 검증 후 이 문서를 갱신합니다.

## 0. 기본 정보

| 항목 | 값 |
|---|---|
| 저장소 | `bredcode/aurora` (Private) |
| 운영 URL | 미배포 (Cloudflare Pages 예정) |
| Supabase | ref `qhfkxytjtckkhchelwjl`, 서울 리전, Free |
| 프론트 공개 설정 | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |
| 비밀 보관 | Supabase Dashboard / 승인된 CI secret — **저장소·채팅 금지** |
| 로컬 Node | 24.24.0 (LTS Krypton) |

## 1. 로컬 개발이 안 될 때

| 증상 | 확인 | 조치 |
|---|---|---|
| `npm ci` 실패 | Node 버전 | `nvm use` (24.24.0), `node -v` |
| 흰 화면 | DevTools console | `.env`의 두 공개 값 확인. 값이 없으면 앱은 안내 화면을 보여야 정상 |
| 로그인 버튼 비활성 | `/login` 안내문 | “공개 설정 미입력”이면 `.env` 채우고 서버 재시작 |
| 테스트가 `getaddrinfo ENOTFOUND localhost` | `/etc/hosts` 없는 컨테이너 | `vite.config.ts`의 `server.host`가 `127.0.0.1`인지 확인 |
| 라우트 새로고침 404 | 호스트 fallback | `public/_redirects` 배포 여부 확인 |

## 2. 배포 (Cloudflare Pages, 미실행)

1. Cloudflare Pages에서 Git 저장소 연결(사용자 승인 필요).
2. Build command `npm run build`, Output `dist`, Node `24.24.0`.
3. 환경변수는 **공개 값 2개만** 등록. secret 값 등록 금지.
4. 배포 후 확인: `/`, `/login`, `/agent` 직접 새로고침 → 200 + 앱 렌더.
5. 실패 시: 직전 배포로 롤백(Cloudflare Deployments → 이전 배포 Promote).

GitHub Pages를 쓸 경우: 저장소 공개 여부·상업 이용 제한·비공개 저장소 Pages 지원을 먼저 확인하고, 딥링크 fallback(`404.html`)을 추가해야 합니다.

## 2-1. P1 마이그레이션 적용 (승인 후 1회)

에이전트는 운영 DB에 적용하지 않습니다(AGENTS.md §2). 승인받은 사람이 Supabase Dashboard →
SQL Editor에서 수행합니다.

1. 사전: 현재 스키마·행 수 기록. `select count(*) from information_schema.tables where table_schema = 'app_private';` → 0 이어야 신규 적용.
2. `supabase/migrations/20261211120000_p1_core_schema.sql` 전체 실행 → 오류 없음.
3. `supabase/migrations/20261211120100_p1_rpc_smoke.sql` 전체 실행 → 오류 없음.
4. 확인:
   ```sql
   select relname, relrowsecurity from pg_class
    where relnamespace = 'app_private'::regnamespace and relkind = 'r' order by 1; -- 6행, 모두 true
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1; -- 5개
   ```
5. 관리자 Auth 계정을 만든 뒤 `supabase/seed/0001_admin_entity.sql.example`의 `<ADMIN_EMAIL>`을
   실제 값으로 바꿔 실행(1회).
6. `/login` 로그인 → “연결된 엔티티 … (admin)” 표시, `/agent`에서 “P0 smoke 테스트 업무” 폼 표시 확인.
7. 실패 시: 먼저 오류 문장과 `information_schema` 상태를 기록하고, 부분 적용 상태로 재실행하지 않는다.
   되돌림은 `drop schema app_private cascade;`(모든 업무 데이터 삭제)이며 실행 전 백업이 필요하다.

적용 후 `/agent`에서 admin으로 테스트 업무 생성 → 가져오기 → 제출 1건을 수행하고, `app_private.tasks`·
`reports`·`events` 행과 `v1_whoami` 응답을 증거로 남깁니다(P0 smoke).

## 3. 비밀 유출 의심

1. 즉시 **배포 중지**(호스트에서 롤백/일시 정지).
2. Supabase Dashboard에서 해당 키 폐기·재발급(service_role이면 즉시 rotate). 필요 시 프로젝트 JWT secret 교체.
3. 저장소 이력에 남았다면 사용자에게 보고하고 이력 정리 방법을 승인받는다(강제 push는 사용자 결정).
4. 재발급 값을 로컬 `.env` 또는 CI secret에만 넣고 재배포.
5. 기록: 노출 범위(파일·커밋·PR·로그), 노출 시간, 폐기 시각.

> publishable key는 공개용이지만, RLS 없는 테이블과 함께 쓰이면 데이터가 열립니다. 키보다 **RLS·grant**를 먼저 확인합니다.

## 4. 무료 한도·프로젝트 상태

| 상황 | 확인 | 대응 |
|---|---|---|
| 무료 프로젝트 1주 비활성 일시정지 | Dashboard 접속 | Dashboard에서 복구. 복구 전까지 앱은 “DB 연결 불가” 표시 |
| DB 500MB 접근 | Dashboard 사용량 | 50% 정상 / 60% 정리 검토 / 70% 장기 보관 / 80% 백업 검증 후 정리 / 90% 보호 모드 |
| egress·Function 호출 급증 | Dashboard | 원인 쿼리·호출 식별, 목록 페이지네이션·realtime 구독 해제 |
| AI 앱 무료 한도 소진 | 앱 화면 | `QUOTA_CONFIRMED`로 배정 중단, 자동 결제 금지, 리셋 확인 후 재개 |

공식 한도는 변경될 수 있으므로 월 1회 재확인하고 `DECISIONS.md`에 확인일을 남깁니다.

## 5. 실패 코드별 처리 (P2 구현 대상)

| 코드 | 처리 | 금지 |
|---|---|---|
| `QUOTA_CONFIRMED` | quota group 신규 배정 중단, 확인된 리셋/예약 시 재확인 | 다른 계정으로 우회 |
| `NO_CONTACT` / `LEASE_TIMEOUT` | 임대 회수, 상태 미확인으로 표시 | 한도 소진 단정 |
| `AUTH_REQUIRED` | 연결 비활성, 사용자에게 로그인/권한 요청 | 무한 재로그인 |
| `TRANSIENT_NETWORK` | 지수 백오프 + jitter, 제한 재시도 | 즉시 반복 |
| `CAPABILITY_MISMATCH` | 분할 또는 적합 실행자 재배정 | 무리한 재시도 |
| `INVALID_OUTPUT` | 검증 결과와 함께 제한 재작업 | 프롬프트만 반복 |
| `APPROVAL_REQUIRED` | `WAITING_APPROVAL`, 실행 금지 | 승인 위조 |
| `POLICY_BLOCK` / `BLOCKED_COST` | `BLOCKED` | 유료 전환·정책 우회 |
| `EFFECT_UNKNOWN` | 읽기 전용 확인 전 재실행 금지 | “아마 됐을 것”으로 완료 처리 |
| `DB_UNAVAILABLE` | 외부 신규 행동 중지, 부분 결과 보존 | 재시도 폭주 |

기본 재시도 2회, 담당 교체 3회, 하위 깊이 3, 검증 라운드 3, root 실행 예산 80회(정책 설정 가능).

## 6. 외부 행동 중복 방지 (게시·응모·DM)

`prepare_effect` → 승인·실행권 확인 → 외부 행동 → `commit_effect_receipt`.
receipt 없이 앱이 종료되면 **재실행 금지** → 읽기 전용 확인 → 확인 불가 시 사용자 보고.
효과 키 = `account + target + action + canonical payload hash + scheduled occurrence`.

## 7. 긴급 정지

- 서버 측(P2): `v1_emergency_stop`으로 global/workspace/binding 신규 선점·효과 준비 차단.
- 외부 앱: 서버에 연결되지 않은 앱은 원격 정지가 불가능하므로 **사용자가 해당 앱에서 직접 중지**해야 한다.
- 이미 실행된 외부 행동은 `EFFECT_UNKNOWN`/확인 필요로 남긴다. 취소 요청은 새 실행 금지일 뿐, 외부 행동을 되돌리지 않는다.

## 8. 백업·복원 (P7)

- 주기: 일 증분/변경 export, 주 1회 논리 전체 백업. 실행 주체가 없으면 화면에 “수동 백업 필요”로 표시하고 완료인 척하지 않는다.
- 형식: manifest(schema_version, export_at, table counts, SHA-256) + SQL/NDJSON + Markdown/CSV.
- 암호화 압축 파일은 승인된 개인 PC/Drive에, 키는 별도 사용자 관리. Git에 데이터 백업 금지.
- 복원 훈련: 분리 환경에 복원 → checksum·행 수·FK 관계·권한·업무 상태 확인. 스케줄은 기본 비활성으로 복원 후 중복 실행 확인.
- 목표(보장 아님): RPO 24시간, RTO 4시간(가능한 경우).

## 9. CI 실패

> 현재 CI는 저장소에 포함되지 않았습니다(Pickle GitHub App `workflows` 권한 대기, Actions 0건). 아래 절차는 워크플로가 추가된 뒤의 기준이며, 그 전까지 검증은 로컬 실행으로만 기록합니다.

1. 실패 단계(lint/typecheck/test/build/secret-scan/spec-hash) 확인.
2. 로컬 재현: `npm ci && npm run lint && npm run typecheck && npm run test && npm run build`.
3. 테스트 우회 금지. 원인·수정·재실행 로그를 PR에 남긴다.
4. `MASTER_SPEC.md` 해시 불일치는 스펙 변경을 의미 → 사용자 승인 여부 확인 후 해시를 같은 PR에서 갱신.

## 10. 장애 기록 양식

```text
발생 시각(KST):
감지 경로(알림/사용자/모니터):
영향 범위(workspace/agent/binding/task):
증상과 실제 관측값:
추정 원인(관측 근거와 분리):
조치(누가, 무엇을, 언제):
외부 부작용 여부(EFFECT_UNKNOWN 포함):
복구 확인 근거:
재발 방지 및 문서 갱신:
```
