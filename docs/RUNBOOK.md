# RUNBOOK — 운영·장애·복구 절차

대상: AURORA 운영센터. 2026-12-11 기준 **정적 SPA + P1·P2 마이그레이션 코드**가 운영 프로젝트에
적용되어 있습니다(사용자 확인). 이번 P3 코드(실패 보고·바인딩)는 **아직 운영 DB에 적용하지 않았습니다**.
스케줄러(Cron)는 아직 등록하지 않았습니다. 아래 절차 중 “미구현”으로 표시된 것은 지금 실행할 수 없으며,
해당 단계에서 실제 검증 후 이 문서를 갱신합니다.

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

## 2-1. P1 마이그레이션 적용 (2026-12-11 적용됨 · 재구성용 기록)

> 2026-12-11 사용자 확인: 두 파일이 운영 프로젝트에 적용되었고 admin·agent 계정으로
> `v1_create_smoke_task` → `v1_claim_task` → `v1_submit_task_result` 왕복을 확인했습니다. 아래 순서는
> 새 환경을 만들거나 상태를 점검할 때 쓰는 기록입니다(에이전트는 운영 DB에 적용하지 않습니다,
> AGENTS.md §2).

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

## 2-2. P2 마이그레이션 적용 (2026-12-11 적용됨 · 재구성용 기록)

> 사용자 확인: `20261211180000_p2_lease_idempotency.sql`이 운영 프로젝트에 적용되었습니다. 아래는 새
> 환경 구성·상태 점검용 기록입니다(에이전트는 운영 DB에 적용하지 않습니다).

`supabase/migrations/20261211180000_p2_lease_idempotency.sql` 한 파일입니다. P1이 적용된 프로젝트에서만
실행하세요(P1 함수 `v1_claim_task`·`v1_submit_task_result`를 drop 후 같은 이름·기본 인자로 재생성합니다).

1. 사전 확인:
   ```sql
   select count(*) from app_private.tasks;           -- 현재 업무 수 기록
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- P1: 5개
   ```
   운영 트래픽이 없을 때(또는 임대가 없는 상태) 실행합니다. drop/create 사이에 들어온 호출은 실패하므로
   적용 중에는 `/agent`를 쓰지 않습니다.
1. SQL Editor에서 파일 전체 실행 → 오류 없음.
1. 확인:
   ```sql
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;
   -- v1_claim_task, v1_submit_task_result 포함 11개 (P2 추가: heartbeat·reclaim·reclaim_scheduler·review·cancel·state_machine)
   select tgname from pg_trigger where tgrelid = 'app_private.tasks'::regclass;
   -- tasks_enforce_transition 이 있어야 함
   select relname, relrowsecurity from pg_class
    where relnamespace = 'app_private'::regnamespace and relkind = 'r' order by 1;  -- 7행, 모두 true
   select count(*) from app_private.idempotency_keys;  -- 테이블 존재
   ```
1. PostgREST 스키마 캐시가 새 시그니처를 모르면 `/agent`가 `SCHEMA_NOT_DEPLOYED`를 표시합니다. 그때는
   SQL Editor에서 `notify pgrst, 'reload schema';`를 실행하고 새로고침합니다.
1. 연기 확인(운영 데이터로 1회, 관리자 계정): `/agent`에서 테스트 업무 생성 → 가져오기 → 하트비트 →
   체크포인트 저장 → 제출 → 완료 처리를 각 1회. `app_private.tasks`·`events`·`idempotency_keys` 행과
   `v1_task_state_machine()` 응답을 증거로 남깁니다.
1. 실패 시: 부분 적용 상태로 재실행하지 말고 오류 문장과 `information_schema` 상태를 먼저 기록합니다.
   되돌림은 P2 객체만 제거(`drop trigger tasks_enforce_transition on app_private.tasks;` 등)하거나 전체를
   `drop schema app_private cascade;`(모든 업무 데이터 삭제 — 백업 필수). P2 이전으로 되돌리면 `/agent`의
   하트비트·검수 버튼은 `SCHEMA_NOT_DEPLOYED` 사유를 표시합니다.

## 2-2b. P3 마이그레이션 적용 (승인 후 1회)

`supabase/migrations/20261211190000_p3_worker_failure_bindings.sql` 한 파일입니다. P1·P2가 적용된
프로젝트에서만 실행하세요. 같은 이름의 함수(`v1_claim_task`, `v1_task_state_machine`,
`app_private.task_transition_allowed` 등)를 재생성하고, `tasks`·`entities`에 컬럼을 추가합니다.
컬럼 추가는 기존 행을 막지 않지만, 적용 중 `/agent`의 claim은 잠시 실패할 수 있으므로 트래픽이 없을 때
실행합니다.

1. 사전 확인:
   ```sql
   select count(*) from app_private.tasks;      -- 기록
   select count(*) from app_private.entities;   -- 기록
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- P2: 11개
   ```
1. SQL Editor에서 파일 전체 실행 → 오류 없음.
1. 확인:
   ```sql
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'tasks'
      and column_name in ('lease_token','failure_code','failure_reported_at');     -- 3행
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'entities'
      and column_name in ('lifecycle','availability','agent_id','app_account_id','user_disabled'); -- 5행
   select conname from pg_constraint where conrelid = 'app_private.tasks'::regclass
      and conname like 'tasks_status_check';   -- failed 포함
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- 16개
   ```
1. PostgREST 스키마 캐시가 새 함수를 모르면 SQL Editor에서 `notify pgrst, 'reload schema';` 실행.
1. 연기 확인(관리자 계정, 운영 데이터 1건): `/agent`에서 테스트 업무 생성 → 가져오기 → (실패 코드
   NO_CONTACT로) 실패 보고 → `task.failure_reported` event·보고서 1건·부분 결과 체크포인트 확인. 이어서
   `/apps`에서 바인딩 1건 상태 변경 → `binding.state_changed` event 확인.
1. 실패 시: 부분 적용 상태로 재실행하지 말고 오류 문장과 `information_schema` 상태를 기록합니다.
   되돌림은 P3 객체/컬럼 제거(`drop function public.v1_report_task_failure(...)` 등) 또는 전체
   `drop schema app_private cascade;`(모든 업무 데이터 삭제 — 백업 필수). P3 이전으로 되돌리면 `/agent`의
   실패 보고·바인딩 API는 `SCHEMA_NOT_DEPLOYED` 사유를 표시합니다.

## 2-3. 만료 임대 회수 Cron (승인 후)

`v1_reclaim_expired_leases_scheduler`는 **service_role 전용**이며 end-user JWT가 없는 호출만 받습니다.
Supabase Dashboard → Database → Cron(또는 SQL Editor의 `cron.schedule`)에서 5분 간격으로 등록합니다.

```sql
select cron.schedule(
  'aurora-reclaim-expired-leases',
  '*/5 * * * *',
  $$select public.v1_reclaim_expired_leases_scheduler(50);$$
);
```

- 확인: `select * from cron.job;`, 실행 후 `app_private.events where event_type = 'task.lease_reclaimed'`.
- 중지: `select cron.unschedule('aurora-reclaim-expired-leases');`
- 회수는 `claimed` + `locked_until <= now()`만 대상이며 batch는 1~200입니다. 회수된 업무는 `open`이 되고
  `assigned_to`의 암묵 배정이 지워져 다른 실행자가 가져갈 수 있습니다. 체크포인트는 보존됩니다.

## 2-4. 임대·멱등 운영

| 항목 | 확인 | 비고 |
|---|---|---|
| 살아 있는 임대 | `select id, claimed_by, locked_until, heartbeat_count from app_private.tasks where status='claimed' order by locked_until;` | 만료 예정 순 |
| 멱등 기록 | `select request_id, rpc_name, outcome, completed_at from app_private.idempotency_keys order by created_at desc limit 20;` | 값은 응답 봉투만 담고 비밀 없음 |
| 멱등 기록 정리 | `delete from app_private.idempotency_keys where completed_at < now() - interval '7 days';` | 보존 기간은 정책 결정. 감사 event는 별도 보존 |
| 동시 실행 한도 | `select policy_key, data from app_private.policies where kind='limit';` / `select name, meta->'limits' from app_private.entities;` | 기본 1건. 변경은 사용자만 |
| 체크포인트 | `select id, checkpoint from app_private.tasks where checkpoint <> '{}'::jsonb;` | 64KiB 제한, 비밀 금지 |

## 2-5. 바인딩 등록·상태 운영

등록은 관리자 SQL 1회(`supabase/seed/0002_app_bindings.sql.example`의 `<PLACEHOLDER>`를 채워 실행),
이후 상태 변경은 `/apps` 또는 RPC로만 합니다.

| 항목 | 확인 | 비고 |
|---|---|---|
| 바인딩 목록 | `select id, name, lifecycle, availability, agent_id, app_account_id from app_private.entities where kind='binding' order by name;` | lifecycle과 availability는 별개 |
| 가용성 관측 | `select name, availability, availability_observed_at, last_contact_at from app_private.entities where kind='binding' order by name;` | `available_observed`는 관측 시점일 뿐 지속 보장 아님 |
| 한도 소진 | `availability='quota_exhausted_confirmed'` | `QUOTA_CONFIRMED` 보고 또는 관리자 관측으로만 기록 |
| 비활성/종료 | `lifecycle in ('disabled','eos')` | disabled는 `user_disabled=true`; 재활성은 명시 확인 필요, EOS는 종결 |
| 상태 변경 감사 | `select * from app_private.events where event_type in ('binding.state_changed','binding.availability_observed') order by created_at desc limit 20;` | 누가·언제·무엇으로 바꿨는지 |
| 실패 보고 이력 | `select failure_code, failure_reported_at from app_private.tasks where failure_code is not null order by failure_reported_at desc limit 20;` + `task.failure_reported` events | 부분 결과는 `tasks.checkpoint` |

주의: 바인딩이 있는 실행자는 사용 가능한 바인딩이 하나도 없으면 `APP_UNAVAILABLE`/`QUOTA_CONFIRMED`로
claim이 거절됩니다. 복구는 관리자 관측(`v1_observe_binding_availability`) 또는 상태 변경으로 합니다.
한도 리셋 시각은 확인 전까지 단정하지 않습니다.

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

## 5. 실패 코드별 처리 (P3에서 §10.2 코드 분류·전이 구현, 승인/EFFECT 계약은 P4)

| 코드 | 처리 | 금지 |
|---|---|---|
| `QUOTA_CONFIRMED` | quota group 신규 배정 중단, 확인된 리셋/예약 시 재확인 | 다른 계정으로 우회 |
| `NO_CONTACT` / `LEASE_TIMEOUT` | 임대 회수(`v1_reclaim_expired_leases` / Cron), 상태 미확인으로 표시 | 한도 소진 단정 |
| `AUTH_REQUIRED` | 연결 비활성, 사용자에게 로그인/권한 요청 | 무한 재로그인 |
| `TRANSIENT_NETWORK` | 지수 백오프 + jitter, 제한 재시도 | 즉시 반복 |
| `CAPABILITY_MISMATCH` | 분할 또는 적합 실행자 재배정 | 무리한 재시도 |
| `INVALID_OUTPUT` | 검증 결과와 함께 제한 재작업 | 프롬프트만 반복 |
| `APPROVAL_REQUIRED` | `WAITING_APPROVAL`, 실행 금지 | 승인 위조 |
| `POLICY_BLOCK` / `BLOCKED_COST` | `BLOCKED` | 유료 전환·정책 우회 |
| `EXTERNAL_EFFECT_UNKNOWN` | `blocked`로 남기고 읽기 전용 확인 전 재실행 금지 | “아마 됐을 것”으로 완료 처리 |
| `EOS_CONFIRMED` | 바인딩 `lifecycle=eos`·`availability=blocked`, 대체 실행자 등록 | 접속 장애만으로 EOS 단정 |
| `DB_UNAVAILABLE` | 외부 신규 행동 중지, 부분 결과 보존 | 재시도 폭주 |

기본 재시도 2회, 담당 교체 3회, 하위 깊이 3, 검증 라운드 3, root 실행 예산 80회(정책 설정 가능).

## 6. 외부 행동 중복 방지 (게시·응모·DM)

`prepare_effect` → 승인·실행권 확인 → 외부 행동 → `commit_effect_receipt`.
receipt 없이 앱이 종료되면 **재실행 금지** → 읽기 전용 확인 → 확인 불가 시 사용자 보고.
효과 키 = `account + target + action + canonical payload hash + scheduled occurrence`.

## 7. 긴급 정지

- 서버 측(P2): **미구현** — `v1_emergency_stop`은 아직 없다. 현재는 관리자가 엔티티 `status='paused'`로
  그 실행자의 claim을 막고, 진행 중 임대는 만료 회수로 정리한다.
- 외부 앱: 서버에 연결되지 않은 앱은 원격 정지가 불가능하므로 **사용자가 해당 앱에서 직접 중지**해야 한다.
- 이미 실행된 외부 행동은 `EFFECT_UNKNOWN`/확인 필요로 남긴다. 취소 요청은 새 실행 금지일 뿐, 외부 행동을 되돌리지 않는다.

## 8. 백업·복원 (P7)

- 주기: 일 증분/변경 export, 주 1회 논리 전체 백업. 실행 주체가 없으면 화면에 “수동 백업 필요”로 표시하고 완료인 척하지 않는다.
- 형식: manifest(schema_version, export_at, table counts, SHA-256) + SQL/NDJSON + Markdown/CSV.
- 암호화 압축 파일은 승인된 개인 PC/Drive에, 키는 별도 사용자 관리. Git에 데이터 백업 금지.
- 복원 훈련: 분리 환경에 복원 → checksum·행 수·FK 관계·권한·업무 상태 확인. 스케줄은 기본 비활성으로 복원 후 중복 실행 확인.
- 목표(보장 아님): RPO 24시간, RTO 4시간(가능한 경우).

## 9. CI 실패

> CI는 `.github/workflows/ci.yml`로 저장소에 포함되어 PR과 `main` push에서 실행됩니다(D-024).
> 스펙 해시·비밀 스캔 단계가 함께 돌며, 테스트를 우회해 통과시키지 않습니다.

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
