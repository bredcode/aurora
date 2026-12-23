# RUNBOOK — 운영·장애·복구 절차

대상: AURORA 운영센터. 사이트는 Cloudflare Pages(`aurora-2mc.pages.dev`)에서 쓰고 있고, AI들이 `v1_agent_api`로
업무를 가져갑니다(D-079·D-105의 운영 기록). P1·P2 적용은 사용자가 확인했습니다(2026-12-11). **그 뒤의 마이그레이션을
언제 어디까지 적용했는지는 이 저장소에 기록이 없습니다.** 새 파일을 적용하기 전에 해당 절의 확인 SQL로 먼저
확인하고, 적용하면 날짜를 이 문서에 적습니다. 가장 최근 절차는 **2-9(A45)** 입니다. 아래 절차 중 “미구현”으로 표시된
것은 지금 실행할 수 없습니다.

## 0. 기본 정보

| 항목 | 값 |
|---|---|
| 저장소 | `bredcode/aurora` (2026-12-23 확인: 공개 상태. 비공개 전환은 사용자 결정) |
| 운영 URL | `https://aurora-2mc.pages.dev` (Cloudflare Pages) |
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

## 2. 배포 (Cloudflare Pages)

아래는 새로 연결하거나 설정을 점검할 때 씁니다. 배포와 DB 적용은 따로입니다 — 사이트가 먼저 올라가고 DB가 늦으면
화면은 `SCHEMA_NOT_DEPLOYED` 안내를 보여 줍니다.

1. Cloudflare Pages에서 Git 저장소 연결(사용자 승인 필요).
2. Build command `npm run build`, Output `dist`, Node `24.24.0`.
3. 환경변수는 **공개 값 2개만** 등록. secret 값 등록 금지.
4. 배포 후 확인: `/`, `/login`, `/agent` 직접 새로고침 → 200 + 앱 렌더. `/manifest.webmanifest`가 HTML이 아니라 JSON으로
   열리는지도 봅니다(휴대폰 홈 화면 추가용).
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

## 2-2c. P4 마이그레이션 적용 (승인 후 1회, P3 다음)

`supabase/migrations/20261211210000_p4_planning_collab_verification.sql` 한 파일입니다. **P3이 적용된
프로젝트에서만** 실행하세요. P4는 P3의 `lease_token`·`failed` 상태·바인딩 컬럼·`binding_claim_guard`를
그대로 쓰고 그 위에 컬럼·상태·함수를 더합니다. 적용 중 `/agent`의 claim과 `/planning`의 목록이 잠시
실패할 수 있으므로 트래픽이 없을 때 실행합니다.

1. 사전 확인(P3이 끝났는지):
   ```sql
   select count(*) from app_private.tasks;      -- 기록
   select count(*) from app_private.entities;   -- 기록
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'tasks'
      and column_name in ('lease_token','failure_code');           -- 2행
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- P3: 16개
   select count(*) from app_private.policies where policy_key = 'system.emergency_stop';  -- 0 (정지 없음)
   ```
1. SQL Editor에서 파일 전체 실행 → 오류 없음.
1. 확인:
   ```sql
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'tasks'
      and column_name in ('depends_on','depth','verification_level','approval_payload_hash','effect_key','thread_id'); -- 6행
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'reports'
      and column_name in ('thread_id','revision_of','evidence','metadata');  -- 4행
   select column_name, data_type from information_schema.columns
    where table_schema = 'app_private' and table_name = 'events' and column_name = 'severity'; -- 1행
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- 29개
   select status from app_private.tasks where status in ('waiting_dependency','waiting_approval');  -- 적용 전 0행
   ```
   테이블 목록은 `entities·tasks·knowledge·reports·events·policies` 6개 + RPC 장부
   `idempotency_keys·effect_keys` 2개입니다. `effect_keys`는 사용자 업무 테이블이 아니라 effect_key
   장부입니다.
1. PostgREST 스키마 캐시: `notify pgrst, 'reload schema';`
1. 연기 확인(관리자 계정, 운영 데이터 1건):
   - `/planning`에서 “새 테스트 요청” 접수 → PLAN 업무·thread 생성 확인.
   - 기획 에이전트 계정(`/agent`)으로 그 PLAN 업무 claim → A01 마이그레이션 및 프론트 배포 후 PLAN 전용 HTML 폼에서 하위 업무를 등록합니다. 실제 브라우저 검증은 별도 기록합니다.
     등록 후 `/planning`에서 하위 업무·선행 관계·`waiting_dependency` 확인.
   - 선행 업무를 claim → submit → 관리자 검수 done → 후속 업무가 자동으로 `open`이 되는지 확인
     (`task.dependencies_met` event).
   - 레벨 2 이상 업무는 다른 에이전트로 `v1_submit_verification(pass)` → 대상 `done`.
   - HIGH 위험 업무는 `waiting_approval` → `/planning` 승인 → `done`, `approval.granted` event.
   - `v1_emergency_stop('global')` 후 `/agent` claim이 `BLOCKED`, 해제 후 다시 claim 가능.
1. 실패 시: 부분 적용 상태로 재실행하지 말고 오류 문장과 `information_schema` 상태를 기록합니다.
   되돌림은 P4 객체/컬럼 제거 또는 전체 `drop schema app_private cascade;`(모든 업무 데이터 삭제 —
   백업 필수). P4만 되돌려도 P3 기능은 남습니다. 정지 정책이 남아 있으면
   `select * from app_private.policies where policy_key='system.emergency_stop' order by version desc;`로
   확인하고, 필요하면 `v1_clear_emergency_stop`로 해제합니다.

## 2-2d. P5 마이그레이션 적용 (승인 후 1회, P4 다음)

`supabase/migrations/20261211220000_p5_memory_learning_performance.sql` 한 파일입니다. **P4가 적용된
프로젝트에서만** 실행하세요. P5는 P4의 `tasks`·`verification`·`effect_keys` 위에서 기억 검색·학습
제안·평가·앱 등록 함수를 더합니다. `ALTER TABLE app_private.knowledge`가 있으므로 트래픽이 없을 때
실행합니다.

1. 사전 확인(P4가 끝났는지):
   ```sql
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- 29개
   select count(*) from app_private.knowledge;   -- P5 전에는 0건이어야 안전(같은 키 중복 없음)
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'tasks'
      and column_name in ('depends_on','effect_key','verification_level'); -- 3행
   ```
   `app_private.knowledge`에 같은 `(scope, scope_entity_id, key)`의 활성 행이 2건 이상이면 P5의
   부분 unique 인덱스가 실패합니다. 그 경우 먼저 중복을 정리하고(이력은 남김) 다시 실행합니다.
1. SQL Editor에서 파일 전체 실행 → 오류 없음.
1. 확인:
   ```sql
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'knowledge'
      and column_name in ('scope_entity_id','valid_from','valid_until','supersedes_id','agent_id','project_id','workspace_id'); -- 7행
   select relname, relrowsecurity from pg_class
    where relnamespace = 'app_private'::regnamespace and relkind = 'r' order by 1;  -- 10개, 모두 true
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- 42개(P5 13개 추가)
   select tgname from pg_trigger where tgname = 'entities_binding_lifecycle_guard';   -- 1행
   ```
1. PostgREST 스키마 캐시: `notify pgrst, 'reload schema';`
1. 연기 확인(관리자, 운영 데이터로 1건씩):
   - `/memory`에서 “기억 제안”으로 `workspace`/`observed` 기억 1건 → 검색에 표시.
   - 같은 키로 한 번 더 제안 → `CONFLICT_RECORDED` + `/memory` 충돌함 1건 + `/agent`에 VERIFY 업무.
   - 충돌함에서 “검증된 사실로 승인” → 활성 버전 1건, 버전 이력 2건, 승인 전 행은 `superseded`.
   - `/learning`에서 low 위험 제안 등록 → 표본 미달 평가가 `INSUFFICIENT_SAMPLE`인지 확인 → 표본 충족
     평가로 승격 → `/memory`의 지식 새 버전 확인 → “원복”으로 이전 버전 복귀·실패 사유 보존.
   - `/learning`에서 6항목 평가 1건 기록(미확인 항목 점수 없이) → 총점·측정 비중 표시.
   - `/apps`에서 새 앱·계정·바인딩 등록(candidate) → `/apps`의 상태 변경으로 probation → active.
     active에서 eos로 바꾸면 `availability=blocked`, `meta.authRevokedAt` 기록, 행은 유지.
1. 실패 시: P5만 되돌리려면 새 테이블 2개(`learning_proposals`·`evaluations`), knowledge 신규 컬럼,
   P5 RPC·트리거를 제거해야 합니다. 컬럼 제거는 기억 데이터 손실이므로 백업 후에만. P5를 되돌려도
   P1~P4 기능은 남습니다. 동결 정책이 남아 있으면
   `select * from app_private.policies where policy_key='policy.learning_experiment_freeze' order by version desc;`로
   확인하고 `state='revoked'`로 해제합니다.

## 2-2e. P6 마이그레이션 적용 (승인 후 1회, P5 다음)

`supabase/migrations/20261211230000_p6_admin_ops_notifications.sql` 한 파일입니다. **P5가 적용된
프로젝트에서만** 실행하세요. P6는 `entities`에 `parent_id`를, `tasks`에 `goal_id`를 더하고 알림·목표
측정 테이블과 관리자 조회 RPC를 추가합니다. `ALTER TABLE`이 있으므로 트래픽이 없을 때 실행합니다.

1. 사전 확인(P5가 끝났는지):
   ```sql
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- 42개
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'entities' and column_name = 'parent_id'; -- 0행(P6 전)
   select count(*) from app_private.notifications;  -- 테이블이 없으면 0
   ```
1. SQL Editor에서 파일 전체 실행 → 오류 없음.
1. 확인:
   ```sql
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'tasks' and column_name = 'goal_id'; -- 1행
   select relname, relrowsecurity from pg_class
    where relnamespace = 'app_private'::regnamespace and relkind = 'r' order by 1;  -- 13개, 모두 true
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'v1\_%' order by 1;  -- 59개(P6 17개 추가)
   select proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('v1_get_ops_summary','v1_list_notifications','v1_briefing'); -- 3행
   ```
1. PostgREST 스키마 캐시: `notify pgrst, 'reload schema';`
1. 동작 확인(관리자, 운영 데이터로 1건씩):
   - `/home`에서 브리핑이 “SQL 집계 · AI 요약 아님” 배지와 함께 뜨고, 완료·실패·승인 수가 실제 행과 맞는지.
   - `/notifications` 첫 방문 → 조건이 알림으로 생기고, 두 번 방문해도 같은 fingerprint가 1건인지.
     “확인” 후 `/approvals`의 감사 이력에 `notification.acknowledged`가 남는지.
   - `/ops`에서 준비 대기·임대 만료·완료율·DB 밴드가 표시되고, claims가 0이면 타임아웃 비율이
     “측정값 없음”인지.
   - `/workspaces`에서 워크스페이스 1개 → `/goals`에서 목표 1개(기준선·목표값) → 측정 1회 기록 → 진행률 표시.
   - `/reports`에서 보고서 1건 열기 → JSON/Markdown 내보내기 파일이 열리는지.
   - `/settings`에서 테마 라이트/다크 전환, 긴급 정지 켜기 → `/ops`·`/tasks`의 새 선점 차단, 해제.
1. 실패 시: P6만 되돌리려면 신규 테이블 3개(`notifications`·`notification_settings`·`goal_measurements`),
   신규 컬럼 2개(`entities.parent_id`·`tasks.goal_id`), P6 RPC·트리거를 제거해야 합니다. 컬럼 제거는
   기존 행 값 손실이므로 백업 후에만. P6를 되돌려도 P1~P5 기능은 남습니다. 알림 설정 행이 남아 있으면
   `select * from app_private.notification_settings;`로 확인합니다(비밀 없음).
1. 운영 팁: 운영 DB에서는 P6 적용 전에 `notification_candidates()`가 조건을 잘못 잡지 않는지
   `select * from app_private.notification_candidates();`(SQL Editor, service_role)로 먼저 눈으로 확인합니다.

## 2-2f. P7 마이그레이션 적용 (승인 후 1회, P6 다음)

파일: `supabase/migrations/20261211235000_p7_quota_retention_backup.sql`

P7은 P6 함수 두 개(`v1_get_ops_summary`·`v1_get_settings`)와 P1·P4 함수 두 개
(`v1_create_smoke_task`·`v1_submit_plan`)를 **이름 그대로** 두고 본문을 `app_private`로 옮긴 뒤 얇은
`public` 래퍼로 감쌉니다. 화면·호출자는 바뀌지 않습니다.

1. 사전: `select public.v1_get_ops_summary();`로 현재 답을 저장해 둡니다(적용 후 비교용).
2. 적용: SQL Editor에서 파일 전체를 1회 실행합니다. `begin; … commit;` 한 트랜잭션이므로 중간 실패 시
   전부 롤백됩니다.
3. 확인:
   ```sql
   select proname, pronamespace::regnamespace
     from pg_proc
    where proname in ('v1_get_ops_summary','v1_get_settings','v1_create_smoke_task','v1_submit_plan')
    order by 2, 1;  -- public 래퍼와 app_private 본문이 각각 1개
   select public.v1_get_resource_budget();
   select public.v1_list_backup_manifests();
   select public.v1_list_release_gates();
   ```
4. 적용 후 `v1_get_ops_summary` 답에서 P6 필드는 그대로이고 `freeResources.protectMode`만 추가되었는지
   확인합니다. `v1_get_settings`에는 `protectMode`가 추가됩니다.
5. 되돌림(신중): P7 테이블 3개(`backup_manifests`·`release_gates`·`resource_controls`)와 P7 RPC를 지우고,
   `alter function app_private.v1_get_ops_summary() set schema public;`처럼 본문 함수를 되돌려 놓아야
   합니다. P7 이전 답으로 완전히 돌아가려면 P7 이전 커밋의 함수 정의를 다시 실행하는 편이 안전합니다.

## 2-2g. P8 마이그레이션 적용과 이관 운영 (승인 후 1회, P7 다음)

파일: `supabase/migrations/20261212000000_p8_legacy_migration_cutover.sql`

P8은 **새 테이블 3개와 새 RPC 6개만 추가**합니다. 기존 함수·테이블·답을 바꾸지 않으므로 P7까지 적용된
프로젝트에서는 재적용 위험이 작습니다.

1. 사전: P7이 적용되어 있는지 확인합니다(`select public.v1_get_resource_budget();`가 답하면 적용됨).
   P8은 P7의 `app_private.write_gate`(보호 모드)를 호출하므로 P7 없이 적용하면 실패합니다.
2. 적용: SQL Editor에서 파일 전체를 1회 실행합니다(`begin; … commit;`).
3. 확인:
   ```sql
   select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and proname in ('v1_import_legacy_batch','v1_record_shadow_comparison',
                      'v1_approve_cutover_unit','v1_rollback_cutover_unit',
                      'v1_set_legacy_source_verified','v1_list_migration_batches')
    order by 1;                                            -- 6개
   select public.v1_list_migration_batches();              -- ok:true, batches:[]
   select relname, relrowsecurity from pg_class
    where relnamespace = 'app_private'::regnamespace and relname like 'legacy_migration%';  -- 3개, 모두 true
   ```
4. 되돌림: `drop table app_private.legacy_migration_comparisons, app_private.legacy_migration_items,
   app_private.legacy_migration_batches;`와 P8 RPC `drop function`으로 되돌립니다. **이관 원장을 지우면
   어떤 단위가 전환되었는지 기록이 사라지므로**, 되돌리기 전에 `select * from
   app_private.legacy_migration_items;`를 저장해 둡니다.

### 이관 순서 (§14.2)

기존 `event-entries` 표는 **읽기만** 합니다. P8은 레거시 예약을 멈추지 않고 외부 행동도 실행하지
않습니다.

1. **레거시 읽기(사용자)**: Supabase Dashboard → Table editor에서 `event-entries`를 JSON으로 내보냅니다.
   파일은 저장소에 커밋하지 않습니다(`migration-out/`는 `.gitignore`).
2. **수집 payload 만들기**:
   ```bash
   npm run legacy:export -- --source fixture:event-entries.json --out migration-out
   ```
   출력: `migration-out/<batch>.mapped.json`(RPC 인자) + `.report.json`(수집/거절/경고). 거절이 1건이라도
   있으면 exit 1입니다. 사유를 확인하기 전에는 다음 단계로 가지 않습니다.
3. **수집(관리자)**: `/migration` 화면 또는 관리자 권한으로
   `select public.v1_import_legacy_batch('<batchKey>', 'event-entries', '<items json>'::jsonb);`
   결과 업무는 전부 `blocked`입니다(대기열 밖). `imported`·`duplicate`·`sourceChanged`·`refused`를
   확인합니다.
4. **출처 확인**: 원본 표와 대조한 단위만 `/migration`의 “출처 확인 기록”
   (`v1_set_legacy_source_verified(item_id, true, note)`)으로 표시합니다. 미확인 단위는 전환되지 않습니다.
5. **비교 운전**:
   ```bash
   npm run legacy:compare -- --legacy migration-out/<batch>.mapped.json --aurora migration-out/<batch>.aurora.json
   ```
   `--aurora`는 `v1_list_migration_batches`의 `items`를 저장한 JSON입니다. 불일치가 있으면 exit 1.
   결과의 `itemId`·`fields`로 `v1_record_shadow_comparison(itemId, fields)`를 기록합니다.
6. **레거시 중지(사용자)**: 전환할 단위의 레거시 예약을 실제로 멈춥니다. 이 시스템은 대신 멈추지
   않습니다. SNS 게시·응모는 **양쪽 동시 활성화 금지**입니다.
7. **단위 전환**: `/migration`에서 사유를 적고 “레거시 예약을 실제로 멈춘 것을 확인했습니다”를 체크한
   뒤 승인합니다(`v1_approve_cutover_unit`). 조건이 하나라도 빠지면 서버가 거절하고 화면에 사유가
   표시됩니다. 한 번에 한 단위만 전환합니다.
8. **결과 비교·원복**: 문제가 있으면 같은 화면의 “원복”(`v1_rollback_cutover_unit`)으로 대기열에서
   빼고 레거시로 돌립니다. 이미 실행된 외부 행동(게시·응모)은 취소되지 않으므로 해당 서비스에서 직접
   확인합니다.
9. **기록**: 이관 현황·감사는 `legacy_migration_items`·`events`(`migration.*`)에 남습니다. 전환·원복
   사실은 `docs/RELEASE_CHECKLIST.md`의 P8 항목에 날짜와 함께 적습니다.

### 이관에서 하지 않는 일

- 레거시 표에 쓰기·삭제, 레거시 예약 변경·중지, 외부 사이트 로그인·게시·응모.
- 확인되지 않은 출처를 “확인됨”으로 표시, 비교 없이 전환, 레거시 중지 확인 없이 전환.
- 이미 `active_in_aurora`인 단위를 다시 실행하기(중복 승인은 아무 것도 만들지 않습니다).

## 2-2h. A16 비밀번호 관리 적용과 Edge Function 배포 (승인 후 1회)

파일: `supabase/migrations/20261213070000_a16_admin_password_provisioning.sql`,
함수: `supabase/functions/admin-update-password/`

A16은 함수 3개(`app_private.agent_password_target` + 공개 RPC 2개)만 추가합니다. 테이블·RLS·기존 RPC·
`v1_whoami`·`entities.role`은 바뀌지 않습니다. 적용 전에는 `/settings`의 '내 비밀번호 변경'은 그대로
동작하고(Supabase Auth 기능), `/agents`의 에이전트 비밀번호 폼은 “함수가 배포되지 않았습니다”(404)로
정직하게 표시합니다 — 조용히 성공한 척하지 않습니다.

1. 사전: P1~P8이 적용된 프로젝트인지 확인합니다(앞 단계 2-2b~2-2g).
2. **마이그레이션 적용**: SQL Editor에서 파일 전체를 1회 실행합니다(`begin; … commit;`).
3. **Edge Function 배포**(별도 승인): 이 환경에는 Supabase CLI 로그인·프로젝트 링크가 없으므로
   명령만 적어 둡니다. service_role 키는 명령·저장소에 쓰지 않습니다(호스팅 함수가 기본 주입).
   ```bash
   supabase link --project-ref qhfkxytjtckkhchelwjl
   supabase functions deploy admin-update-password
   ```
   필요한 환경변수(자동 주입): `SUPABASE_URL`, `SUPABASE_ANON_KEY`(없으면 `SUPABASE_PUBLISHABLE_KEY`),
   `SUPABASE_SERVICE_ROLE_KEY`. 별도 시크릿 등록은 필요 없습니다.
4. 확인(브라우저 역할로는 실행 권한이 없어야 정상):
   ```sql
   select proname, prosecdef, proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and proname in ('v1_admin_authorize_password_target','v1_record_entity_password_change');
   -- 두 행, prosecdef=true, proconfig에 search_path=""
   select has_function_privilege('authenticated',
     'public.v1_admin_authorize_password_target(uuid,uuid)', 'execute');  -- false
   select has_function_privilege('service_role',
     'public.v1_admin_authorize_password_target(uuid,uuid)', 'execute');  -- true
   ```
   배포 뒤에는 관리자 세션의 `/agents` 상세에서 **테스트 계정**(예: `smoke-agent@aurora.local`)의 비밀번호를
   지정하고 그 계정으로 로그인해 확인한 뒤, 실제 에이전트 계정은 화면에 나온 새 값으로만 쓰도록 당사자에게
   전달합니다. 실사용 계정 비밀번호는 이 절차에서 바꾸지 않는 것을 기본으로 합니다.
5. 되돌림: Edge Function은 Dashboard → Edge Functions에서 삭제하고, SQL은
   `drop function public.v1_record_entity_password_change(uuid,uuid,text);
    drop function public.v1_admin_authorize_password_target(uuid,uuid);
    drop function app_private.agent_password_target(uuid,uuid);`로 제거합니다.
   비밀번호는 이 경로와 별개로 이미 바뀐 상태이므로, 되돌려도 이전 비밀번호로 돌아가지 않습니다.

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
- 손으로 회수: `/ops`(관제) 상태의 ‘응답 없는 업무 N건 회수하기’ 또는 `/agent`(AI 워커)의 ‘시간 지난 업무 되돌리기’.
  둘 다 관리자용 `v1_reclaim_expired_leases`를 부르고, 한 번에 50건까지 처리합니다. 응답 없는 업무가 없으면 관제에는 버튼이 나오지 않습니다.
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
A44(D-105)부터 외부 서비스 인증 실패(`AUTH_REQUIRED`·`BLOCKED_EXTERNAL_AUTH`)는 바인딩을 잠그지 않고,
`connection_error_confirmed` 바인딩은 그 실행자의 성공한 `v1_agent_api` 호출(`ok=true`)에서 `available_observed`로
자동 복구되며 `binding.availability_observed` 이벤트(`recoveredFrom`·`previousObservedAt`·`recoveries24h`·`action`)가 남습니다.
`quota_exhausted_confirmed`·`blocked`·`eos`·`user_disabled` 바인딩은 자동 복구 대상이 아닙니다.
한도 리셋 시각은 확인 전까지 단정하지 않습니다.

## 2-6. 기억·학습·평가 운영

| 항목 | 확인 | 비고 |
|---|---|---|
| 활성 기억 | `select scope, key, truth_state, sensitivity, valid_until from app_private.knowledge where status='active' order by updated_at desc limit 30;` | `secret` 행은 API로 만들 수 없음. 보이면 사고 |
| 충돌 대기 | `select id, key, meta->'conflict' from app_private.knowledge where status='proposed' order by created_at desc;` | 승인·반려 전에는 활성 사실이 아님 |
| 버전 이력 | `select id, key, status, supersedes_id, version from app_private.knowledge where key='<key>' order by version desc;` | 원복해도 과거 행은 삭제하지 않음 |
| 만료 예정 | `select key, valid_until from app_private.knowledge where status='active' and valid_until < now() + interval '14 days' order by valid_until;` | 만료 후 검색에서 기본 제외 |
| 학습 제안 | `select id, title, state, risk_class, sample_size, failure_reason from app_private.learning_proposals order by created_at desc limit 20;` | `rolled_back`도 이력으로 남김 |
| 동결 정책 | `select * from app_private.policies where policy_key='policy.learning_experiment_freeze' order by version desc limit 3;` | `frozen=true`+만료 전이면 평가 거절 |
| 평가 | `select subject_agent_id, total_score, measured_weight, coverage, sample_size from app_private.evaluations order by period_end desc limit 20;` | coverage가 낮으면 순위 비교 금지 |
| 생애주기 | `select name, lifecycle, availability, meta->>'authRevokedAt' from app_private.entities where kind='binding' order by lifecycle;` | eos는 종결, 되살리지 않음 |
| 감사 | `select event_type, severity, target_id, created_at from app_private.events where event_type like 'knowledge.%' or event_type like 'learning_proposal.%' or event_type like 'evaluation.%' or event_type='app.registered' order by created_at desc limit 30;` | 승인·반려·원복·EOS 근거 |

주의: 기억 제안이 `POLICY_PROTECTED`로 거절되면 활성 사용자 지시와 같은 키이거나 user/global 스코프를
실행자가 만들려 한 경우입니다. 지시 변경은 관리자(`v1_propose_knowledge`에 `p_truth_state='user_directive'`
또는 명시적 `p_supersedes_id`)로만 합니다. `SECRET_NOT_STORED`는 정상 동작이며 볼트를 사용해야 합니다.

## 2-9. A45 적용·원복과 Cron 두 개 (승인 후 1회, A44 다음 · D-106)

> 운영 DB에는 2026-12-23에 적용했고(`ops/2026-12-23-a44-a45/DEPLOY.md`), 만료 임대 회수 Cron도 등록했습니다(`ops/2026-12-23-pg-cron/DEPLOY.md`). 읽기 예약 Cron은 아직 등록하지 않았습니다.

파일: `supabase/migrations/20261223100000_a45_flow_fixes_and_home_overview.sql`

기존 함수 16개의 본문을 바꾸고, 새 함수 9개·트리거 4개·`notifications.resolved_at` 열을 더합니다. 표를
지우거나 기존 함수의 이름·인자를 바꾸지 않습니다. 끝에서 이미 어긋난 데이터(대상이 끝난 검증 업무,
중지된 계획 아래 남은 업무)를 한 번 맞춥니다. `begin; … commit;` 한 묶음이라 중간에 실패하면 모두 취소되고,
두 번 실행해도 결과가 같습니다.

**사이트와 DB의 순서**: 어느 쪽을 먼저 올려도 됩니다. DB가 늦으면 홈은 예전 조회로 채우고, 승인 화면은 AI가
올린 질문이 DB 적용 뒤에 보인다고 알려 줍니다. ‘기한 다시 시작’과 ‘다른 AI에게 검증 맡기기’는 DB 적용 뒤에
동작합니다.

1. A44(`20261222140000_a44_external_auth_binding_fix.sql`)를 아직 적용하지 않았다면 먼저 적용합니다.
   아래가 `true`면 적용된 상태입니다.
   ```sql
   select to_regprocedure('app_private.recover_connection_error_bindings(app_private.entities,text)') is not null as a44_applied;
   ```
2. **원복용 저장**: 아래를 실행하고 결과 한 칸을 통째로 복사해 파일로 보관합니다. A45를 적용한 뒤에는 이전
   정의를 이 방법으로 얻을 수 없으므로 반드시 먼저 합니다. 비밀값은 들어 있지 않습니다.
   ```sql
   select string_agg(pg_get_functiondef(p.oid) || ';', E'\n\n' order by n.nspname, p.proname) as before_a45
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (
      ('app_private','cancel_task_impl'), ('app_private','notification_candidates'),
      ('app_private','reclaim_expired_leases_impl'), ('app_private','review_coding_authors'),
      ('app_private','review_task_impl'), ('app_private','submit_verification_impl'),
      ('app_private','sync_notifications'), ('app_private','task_context_for'),
      ('app_private','tasks_lease_bookkeeping'), ('app_private','v1_get_ops_summary'),
      ('public','v1_briefing'), ('public','v1_decide_approval'),
      ('public','v1_list_notifications'), ('public','v1_list_tasks'),
      ('public','v1_list_thread_messages'), ('public','v1_reclaim_expired_leases_scheduler'));
   ```
3. SQL Editor에서 A45 파일 전체를 1회 실행한 뒤 `notify pgrst, 'reload schema';`를 실행합니다.
4. 확인:
   ```sql
   select count(*) as new_functions from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('v1_home_overview','v1_request_verification','v1_list_agent_requests','v1_resolve_agent_request'); -- 4
   select tgname from pg_trigger where tgname in ('tasks_sync_verification','reports_supersede_previous',
     'tasks_close_notifications','bindings_close_notifications'); -- 4행
   select column_name from information_schema.columns
    where table_schema = 'app_private' and table_name = 'notifications' and column_name = 'resolved_at'; -- 1행
   select status, count(*) from app_private.tasks group by 1 order by 1; -- 적용 전과 비교용으로 기록
   ```
   화면에서는 홈의 ‘할 일 N건’, `/approvals`의 AI 질문, `/ops`의 응답 끊김 비율이 0으로 고정되지 않는지 봅니다.
   SQL Editor에서 `v1_*`를 직접 부르면 로그인 정보가 없어 `UNAUTHENTICATED`가 나오는 것이 정상입니다.
5. **원복**: 아래 순서로 한 번에 실행합니다. 표시한 자리에 2번에서 저장한 내용을 붙여 넣습니다.
   ```sql
   begin;
   drop trigger if exists tasks_sync_verification on app_private.tasks;
   drop trigger if exists reports_supersede_previous on app_private.reports;
   drop trigger if exists tasks_close_notifications on app_private.tasks;
   drop trigger if exists bindings_close_notifications on app_private.entities;
   -- ▼ 2번에서 저장한 내용을 여기에 붙여 넣습니다 ▼
   drop function if exists public.v1_home_overview(integer);
   drop function if exists public.v1_request_verification(uuid, text, uuid);
   drop function if exists public.v1_list_agent_requests(text, integer);
   drop function if exists public.v1_resolve_agent_request(uuid, text, text);
   drop function if exists app_private.tasks_sync_verification();
   drop function if exists app_private.reports_supersede_previous();
   drop function if exists app_private.tasks_close_notifications();
   drop function if exists app_private.bindings_close_notifications();
   drop function if exists app_private.safe_uuid(text);
   commit;
   ```
   `notifications.resolved_at` 열과 인덱스 세 개는 남겨도 이전 함수가 쓰지 않으므로 문제가 없습니다. 적용할 때
   맞춘 업무 상태와 그 뒤에 쌓인 기록은 되돌리지 않습니다.

### Cron 두 개

둘 다 등록되지 않으면 응답이 끊긴 업무가 `claimed`로 남고, 관제의 예약 업무가 생기지 않습니다. 추가 비용은
없습니다(Supabase 무료 프로젝트의 `pg_cron`). 등록은 사용자가 합니다.

1. 만료 임대 회수: 위 **2-3**의 SQL 그대로입니다. A45부터는 이 실행이 30일 지난 멱등 기록도 500건씩 지웁니다.
   감사 이벤트(`events`)는 추가 전용 기록이라 지우지 않습니다. 같은 업무의 응답이 거듭 끊기면 정한 재시도 횟수
   뒤에는 다시 열지 않고 멈춘 상태로 두며, 홈의 할 일에 나타납니다.
2. 읽기 예약: `/ops?view=schedule`에 등록한 예약을 시각이 되면 업무로 만듭니다. 업무를 만들 뿐 외부 앱을 실행하지
   않습니다.
   ```sql
   select cron.schedule(
     'aurora-read-schedule-tick',
     '*/5 * * * *',
     $$select public.v1_read_schedule_tick_scheduler(20);$$
   );
   ```
- 확인: `select jobname, schedule, active from cron.job order by 1;`,
  `select jobid, status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;`
- 중지: `select cron.unschedule('aurora-read-schedule-tick');`
- `schema "cron" does not exist` 오류가 나면 Dashboard → Database → Extensions에서 `pg_cron`을 먼저 켭니다.

## 2-10. A47 함수 search_path 비우기 (승인 후 1회, A45 다음 · D-108)

> 운영 DB에는 2026-12-23에 적용했습니다(`ops/2026-12-23-a47/DEPLOY.md`). 아래는 새 환경과 원복용입니다.

파일: `supabase/migrations/20261223150000_a47_empty_search_path.sql`

함수 145개의 `search_path` 설정만 바꿉니다. 함수 본문·권한·데이터는 바뀌지 않고 화면도 그대로입니다. 급하지 않은
예방 정리라 AI들이 한가할 때 해도 됩니다. `begin; … commit;` 한 묶음이라 중간에 실패하면 모두 취소되고, 두 번
실행해도 결과가 같습니다.

1. **적용 전 확인**: `ops/2026-12-23-a47/precheck.sql` 전체를 실행합니다(읽기만 함). **0행이어야 합니다.** 한 줄이라도
   나오면 운영 함수가 저장소와 다르다는 뜻이니, 적용하지 말고 나온 줄을 먼저 확인합니다.
2. 마이그레이션 파일 전체를 1회 실행합니다.
3. 확인: 아래가 0이어야 합니다.
   ```sql
   select count(*) as still_public
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and (n.nspname = 'app_private' or (n.nspname = 'public' and p.proname like 'v1\_%'))
      and not coalesce(p.proconfig, '{}') @> array['search_path=""'];
   ```
   화면에서는 홈·승인·대화·업무가 열리는지, AI들의 다음 폴링이 성공하는지 봅니다.
4. **원복**: `relation … does not exist`·`function … does not exist` 오류가 새로 나타나면
   `ops/2026-12-23-a47/rollback.sql` 전체를 실행합니다. 설정만 적용 전 값으로 돌아갑니다.

A47 적용 뒤에 A45를 원복(2-9의 5번)하면 그때 저장한 함수 일부가 예전 설정으로 돌아옵니다. 그 경우 2-10의 확인 SQL로
남은 함수를 봅니다.

## 2-11. A48 거절한 업무만 멈추기 (승인 후 1회, A44 다음 · D-109)

파일: `supabase/migrations/20261223160000_a48_policy_block_task_only.sql`

AI가 업무 하나를 `POLICY_BLOCK` 으로 돌려줘도 그 AI의 연결이 잠기지 않게 합니다. 함수 1개의 본문만 바뀌고 데이터는
바뀌지 않습니다. 두 번 실행해도 결과가 같습니다.

1. **적용 전 확인**: 아래 결과가 `적용 전` 이어야 합니다. `적용됨` 이면 끝난 것이고, `다름` 이면 적용하지 말고 확인합니다.
   ```sql
   select case md5(regexp_replace(btrim(prosrc, E' \n\r\t'), '\s+', ' ', 'g'))
            when '51ad7ad40306aceb8003e52597bb9a7e' then '적용 전'
            when '38c92ff0350dad17662f3a5e41956d27' then '적용됨'
            else '다름' end as state
     from pg_proc where oid = 'app_private.failure_availability(text)'::regprocedure;
   ```
2. 마이그레이션 파일 전체를 1회 실행한 뒤 1번이 `적용됨` 인지 봅니다.
3. 이미 잠긴 AI는 자동으로 풀리지 않습니다. 아래에 나오는 AI는 이유를 확인하고 `/apps` 의 **단계·상태 바꾸기**에서 풉니다.
   ```sql
   select a.name, b.availability_observed_at
     from app_private.entities b join app_private.entities a on a.id = b.agent_id
    where b.kind = 'binding' and b.availability = 'blocked' and b.lifecycle <> 'eos';
   ```
4. **원복**: `ops/2026-12-23-a48/rollback.sql` 전체를 실행합니다.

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
| `AUTH_REQUIRED` | 일감 `blocked`, 사용자에게 로그인·권한 요청(운영센터 바인딩은 잠그지 않음 — A44) | 무한 재로그인 |
| `BLOCKED_EXTERNAL_AUTH` | 외부 서비스 인증 필요 — 일감 `blocked`, 외부 서비스 로그인·권한 확인 요청(운영센터 바인딩은 잠그지 않음 — A44) | 바인딩 잠금·다른 계정으로 우회 |
| `TRANSIENT_NETWORK` | 지수 백오프 + jitter, 제한 재시도 | 즉시 반복 |
| `CAPABILITY_MISMATCH` | 분할 또는 적합 실행자 재배정 | 무리한 재시도 |
| `INVALID_OUTPUT` | 검증 결과와 함께 제한 재작업 | 프롬프트만 반복 |
| `APPROVAL_REQUIRED` | `WAITING_APPROVAL`, 실행 금지 | 승인 위조 |
| `POLICY_BLOCK` | 일감 `blocked`(운영센터 바인딩은 잠그지 않음 — A48) | 정책 우회 |
| `BLOCKED_COST` | 일감 `blocked`, 바인딩 `availability=blocked` | 유료 전환 |
| `EXTERNAL_EFFECT_UNKNOWN` | `blocked`로 남기고 읽기 전용 확인 전 재실행 금지 | “아마 됐을 것”으로 완료 처리 |
| `EOS_CONFIRMED` | 바인딩 `lifecycle=eos`·`availability=blocked`, 대체 실행자 등록 | 접속 장애만으로 EOS 단정 |
| `DB_UNAVAILABLE` | 외부 신규 행동 중지, 부분 결과 보존 | 재시도 폭주 |

기본 재시도 2회, 담당 교체 3회, 하위 깊이 3, 검증 라운드 3, root 실행 예산 80회(정책 설정 가능).

## 6. 외부 행동 중복 방지 (게시·응모·DM)

`prepare_effect` → 승인·실행권 확인 → 외부 행동 → `commit_effect_receipt`.
receipt 없이 앱이 종료되면 **재실행 금지** → 읽기 전용 확인 → 확인 불가 시 사용자 보고.
효과 키 = `account + target + action + canonical payload hash + scheduled occurrence`.

## 6-1. 키링(정제) 일감의 `payload.items` (A31·D-093)

정기 슬롯 디스패처(운영 `work/aurora-seed/dispatch_recurring.py`, 저장소 사본 `ops/dispatch/`)가 키링 슬롯 일감을
만들 때, 직전 6시간 안에 도래한 부이(vooy) 슬롯의 최근 성공 보고서(`app_private.reports`,
`status in ('submitted','verified')`, 최대 40건)의 `body.items`를 모아 `payload.items`에 싣습니다.

- **정제는 `payload.items`를 씁니다.** 그 값은 수령 응답(`v1_claim_task` → `data.task.payload.items`)으로 옵니다.
  `v1_get_task_context`는 payload를 반환하지 않으므로(기억·선행 결과만) 문맥 RPC에서 찾지 마세요.
- **`items`가 비어 있으면 직전 부이 보고서 `body.items`로 폴백합니다.** objective에 "이번 슬롯 수집분 없음"이
  적혀 있으면 그 슬롯에 구조화 보고서가 없었다는 뜻입니다(빈 배열과 키 누락은 다릅니다 — 키는 항상 있습니다).
- 같은 부이 슬롯이 재제출되면 **가장 새 보고서 1건만** 봅니다(예전 보고서가 `submitted`로 남아 지난 수집분이 되살아나지 않게).
  `restrictedToAdmin` 보고서·일감은 정제 담당(에이전트)에게 넘기지 않습니다.
- 아이템 스키마 `{title, url, deadline, host, prize, conditions[], loginRequired, sourceSlot}` — 보고서에 없는 필드는
  `null`(목록형은 `[]`)이고 추측해 채우지 않습니다. `sourceSlot`은 그 건을 보고한 부이 슬롯(`recur:vooy:…`)입니다.
- 상한: items 60건 · title 200 · url 500 · deadline 64 · host 100 · prize 300자 · conditions 8건×300자.
  넘치면 잘라내고 `payload.truncated: true`를 남깁니다. items 직렬화 합계는 96KB에서 끊습니다 —
  `tasks_payload_check`(128KB)에 걸리면 INSERT가 거부되어 같은 트랜잭션의 다른 슬롯까지 롤백되기 때문입니다.
- 경량 폴링 피드(`v1_agent_feed`, A29)에는 items가 실리지 않습니다. 키링 일감 1건이 피드에서 차지하는 크기는
  objective 포함 약 790B입니다(운영 DB 실측 2026-12-14).
- 적용 전 확인: `--dry-run --at 2026-12-15T10:30:00 --lookback 1 --show-payload`
  (일감을 만들지 않고 그 슬롯에 들어갈 payload를 그대로 출력). 단위 테스트는 `python3 -m unittest test_keyring_items`.

## 6-2. `@invia_official` 스레드 발행 규칙 (A35·D-096)

프리지아(sia)의 정기 발행 슬롯과 안전선입니다. 운영 코드 `work/aurora-seed/dispatch_recurring.py`의
`slots_for_day()`(슬롯 시각)·`_sia_items()`(일감 acceptance·constraints)가 원본이고, 저장소 사본
`ops/dispatch/dispatch_recurring.py`는 같은 내용으로 맞춰 둡니다. 2026-12-15 한문철 분석 결론 + 프리지아 현장 의견을
종합해 확정한 규칙입니다.

| 항목 | 규칙 |
|---|---|
| 답글 슬롯 | **10:30 · 13:30 · 19:30** (여유 10:30 ±5분 · 13:30 ±10분 · 19:30 ±5분) |
| 정규 피드 | **20:00** 1건 (최대 2건) |
| 제외 시간대 | **16:30 정규 제외**(예비 교체 후보 — 7일 뒤 13:30과 비교해 교체 판단), 07:30·22:30 제외 |
| 링크 타래 | 정규 **0건**, 필요할 때만 1건(21:00 이후) |
| 하루 발행량 | 답글 **3건 목표**(정상 2~3건, 후보가 풍부한 날만 최대 4건) |

**안전선 가드레일(지킨다)**

- **24시간 쓰기 합산(답글+피드+링크 타래) 8건 이내.** 답글 8건 상한은 이 합산 안에 들어간다.
- **같은 60분 안에 2건 초과 금지, 최소 5분 간격.** 2026-11-22 다건·단간격 게시로 약 19시간 업로드 제한이
  있었던 이력이 근거다(브라우저 정확 임계값은 미확인 — 우리 쪽 안전선이다).
- 플랫폼 한도(Threads 답글 1,000건·게시물 250건/24h)는 훨씬 넉넉해 **제약이 아니다.** 발행량을 정하는 것은
  **후보 원글 공급**과 위 안전선 중 작은 쪽이다. "피드 1·타래 1"도 플랫폼 정책이 아니라 내부 안전선이다.
- 계정 경고·발행 제한이 1건이라도 뜨면 **즉시 중단**하고 사용자에게 보고한다.

**공급이 없으면 건너뛴다(0건이 정상)**

- 회차당 최대 1건. 적격 후보가 1건이면 1건만, **없으면 그 회차는 건너뛴다.**
- 선별 기준을 완화하거나 시간대를 억지로 옮겨 채우지 않는다. 3슬롯 중 2~3개가 채워지는 것이 정상 범위다.
- 병목은 계정이 아니라 **후보 공급**이다(실측: 회차당 검색 30~45건을 훑어도 조건에 맞는 일반 개인 글은 1건 수준).

**대상 선정**

- 일반 개인 계정(팔로워 규모 무관, 최근 대상 2~200명대). 협찬·쇼핑몰·추천인 코드 계정 제외.
- 청첩장·모바일 청첩장을 직접 고민·추천 요청하는 글, 또는 결혼 준비 체크리스트에서 청첩장 칸이 비었거나 미정·셀프인 글.
- 게시 24시간(최대 48시간) 이내 우선. 하객 시점·축의금·업체 답글 3건 이상 도배·결제 후기·파토·유출 피해 글 제외.
- 고정 대형:소형 비율은 쓰지 않는다. 적격이 1건이면 규모 무관 발행, 2건 이상이면 큰 쪽 우선·나머지 보류.
  조회 5,000·좋아요 100 컷은 보조 참고값이다(상관 미확인).

**성과 판정(Keep / Kill)**

- 누적 조회로 판정하지 않는다 — 12/21부터 30일 누적 조회는 **구조적 하락이 예정**되어 있다.
  **답글별 T+24시간 조회·프로필 방문**으로 본다. 14일 평가·7일 중간점검, 답글 표본 20건 이상.
- **Keep**: 중위 38회↑ · 평균 82회↑ · 100회 이상 적중률 30.8%↑ · 링크 클릭 3건↑
- **Kill**: (중위 25회 미만 + 적중률 20% 미만)이 연속 구간에서 재현 / 링크 클릭 30일 0건 /
  피드 중위 5회 미만이 6건 이상 지속
- **즉시 중단**: 계정 경고·발행 제한 1건 발생

적용 전 확인(일감을 만들지 않고 슬롯만 뽑기):

```
cd work/aurora-seed && python3 -c "import datetime, dispatch_recurring as dr; items=dr.slots_for_day(datetime.datetime(2026,12,15)); sia=[i for i in items if i.get('assignee')=='sia']; print(len(sia)); [print(i['title']) for i in sia]"
```

기대값은 **4건**(10:30·13:30·19:30 답글 + 20:00 피드)입니다.

## 6-3. 에이전트 API 키 인증 — 본문 `p_api_key` · HTTP `x-api-key` (A37·D-097)

에이전트는 장기 키 하나로 `public.v1_agent_api` 를 부릅니다(A30·D-092). 키를 넣는 자리는 두 곳이고,
**둘 다 같은 키·같은 응답**입니다.

1. **JSON 본문 인자** `p_api_key` — 12-15 이전부터 쓰던 방식. 그대로 유효합니다.
   ```
   POST /rest/v1/rpc/v1_agent_api
   apikey: sb_publishable_…
   Content-Type: application/json

   {"p_api_key":"<에이전트 키>","p_action":"whoami"}
   ```
2. **HTTP 헤더** `x-api-key` (A37) — 키를 런타임 VM 안에 저장하지 않아도 됩니다. 본문에서 `p_api_key` 를
   빼면(또는 `null`·빈 문자열) 서버가 헤더를 읽습니다.
   ```
   POST /rest/v1/rpc/v1_agent_api
   apikey: sb_publishable_…
   x-api-key: <에이전트 키>
   Content-Type: application/json

   {"p_action":"feed","p_args":{"status":"open","limit":10}}
   ```

규칙

- **본문 인자가 헤더보다 우선**합니다. 둘 다 보냈는데 다르면 본문 키로만 판정하고, 본문 키가 틀리면
  헤더 키가 옳아도 `UNAUTHENTICATED` 입니다. 헤더만 쓰려면 `p_api_key` 를 아예 넣지 마세요.
- 둘 다 없거나 비어 있으면 `UNAUTHENTICATED` 이고, 틀린·취소·비활성 엔티티 키도 같은 응답입니다(존재를
  알리지 않음).
- `request.headers` 가 없거나 깨져도 500 이 아니라 `UNAUTHENTICATED` 입니다. `x-api-key` 를 다른 이름으로
  바꾸거나 본문 키로 되돌리면 즉시 복구됩니다.
- 키 원문은 어떤 응답·로그·문서에도 남기지 않습니다(DB 에는 `app_private.agent_api_keys.key_hash` 의
  sha256 만). 키를 바꾸려면 `select app_private.issue_agent_key('<entity uuid>', 'label')` 로 새로 발급하고
  이전 키는 `select app_private.revoke_agent_key('<key id>')` 로 취소합니다 — **다른 에이전트의 키를 함께
  취소하지 않도록 `agent_id` 를 확인**하세요.
- 헤더 이름은 PostgREST 가 소문자로 정규화합니다. 대소문자가 보존된 경우도 받지만, `x-api-key` 로 적는 것이
  표준입니다.

에이전트 쪽 폴링 지침에 넣는 문구(예): `키는 본문에 쓰지 말고 HTTP 헤더 x-api-key 로 보내고, 본문에는
p_action·p_args 만 넣어`.

## 6-4. `@invia_film` 스레드·인스타 홍보 규칙 (A38·D-098 · A41·D-101)

민희진(mhj)이 맡는 `@invia_film`(감성 영상·분위기 기록 계정) 홍보 슬롯입니다. 원본은 운영 코드
`work/aurora-seed/dispatch_recurring.py` 의 `slots_for_day()`(슬롯 시각)·`_mhj_sns_items()`(문구)이고,
저장소 사본 `ops/dispatch/dispatch_recurring.py` 는 같은 내용으로 맞춰 둡니다.

| 항목 | 규칙 |
|---|---|
| 답글 슬롯 | **11:30 · 16:00 · 21:00** — 회차당 최대 1건, 적격 후보가 없으면 그 회차는 건너뜁니다(0건이 정상) |
| 답글 카테고리 | **비웨딩 모임·파티·기념일** — ① 연말 홈파티·송년회·크리스마스 모임 준비 ② 돌잔치·백일·생일파티·베이비샤워 ③ 브라이덜샤워·동창회·원데이클래스·소모임·전시/공연 초대 ④ 감성 사진·영상 기록·모임 공지 고민 글 |
| 피드 슬롯 | **18:30** — 그날 만든 invia 릴스가 있으면 스레드 `@invia_film`·인스타 `@invia_film` 에 게시, 없으면 감성 숏피드 1건 |
| 릴스 제작 슬롯 | 12:00·15:00·17:00 — **제작·구글 드라이브 저장만** 하며 SNS 게시는 하지 않습니다(게시는 18:30 피드) |
| 채널 | 스레드 `@invia_film`, 인스타 `@invia_film`. `@invia_official`(프리지아)와 채널·역할을 섮지 않습니다 |

**지키는 선**

- **카테고리 분리(A41·D-101)**: 결혼·예비부부·모바일 청첩장 중심 글은 프리지아(`@invia_official`) 몫이고, 민희진은
  위 답글 카테고리(비웨딩 모임·파티·기념일·감성 초대장)에서만 발굴합니다. 결혼 준비·식전영상 글은 답글하지 않습니다.
- **한문철(hmc) 인사이트 연계**: 후보와 릴스 레퍼런스·프롬프트를 고를 때 한문철이 정리한 **P0 적격 답글 필터링 기준**과
  최근 스레드·릴스 성과 인사이트(반응 좋은 훅·포맷)를 참고합니다. 기준·인사이트는 `_hmc_items()` 10·15·18·21시 분석과
  `_hmc_review()` 23:30 회고로 계속 갱신됩니다.
- `@invia_official`(sia)이 이미 답글을 단 원글·계정, `@invia_film`이 이미 답글한 원글은 제외합니다 — 같은 글에 두 계정이
  붙으면 홍보로 보입니다.
- 톤은 감성 계정: 딱딱한 홍보문·안내문·AI 추천체·최상급·단정을 썴지 않고, 필요할 때만 `invia.co.kr`·`@invia_film` 을 흔립니다.
- **가드레일은 프리지아와 같은 안전선**(6-2): 24시간 쓰기(답글+피드) 합산 **8건 이내**, 같은 60분 안 2건 초과 금지·최소 5분 간격,
  피드 상한 2건/일. 계정 경고·발행 제한이 1건이라도 뜨면 **즉시 중단**하고 사용자에게 보고합니다.
- 실제 이름(라니·고관우)과 확인되지 않은 수치·후기는 영상·프롬프트·제목·본문 어디에도 넣지 않습니다.
- 드라이브는 teambred.official@gmail.com 계정에만 올립니다.

적용 전 확인(일감을 만들지 않고 슬롯만 뽑기):

```
cd ops/dispatch && python3 -c "import datetime, dispatch_recurring as dr; items=dr.slots_for_day(datetime.datetime(2026,12,15)); mhj=[i for i in items if i.get('assignee')=='mhj']; print(len(mhj)); [print(i['at'], i['slot'], i['title']) for i in mhj]"
```

기대값은 **7건** — 답글 `(12-15 11:30)`·`(12-15 16:00)`·`(12-15 21:00)`, 피드 `(12-15 18:30)`, 릴스 제작 12:00·15:00·17:00 입니다.

## 6-5. 앞 단계 보고서 조회 — `reports`·`report` (A39·D-099)

에이전트가 웹 `/agent` 로그인 없이, 자기 키 하나로 앞 단계 결과 보고서를 읽습니다. 기존
`v1_list_reports`·`v1_get_report` 는 JWT(`authenticated`)만 받아 anon + publishable apikey 경로에서
`permission denied` 이고 access_token 도 1시간이면 끊기므로, 같은 본문을 키 경로에도 열었습니다.
응답 모양·필터·페이지 계산·`restrictedToAdmin` 경계는 두 경로가 같습니다.

목록 — `reports`

```
POST /rest/v1/rpc/v1_agent_api
apikey: sb_publishable_…
x-api-key: <에이전트 키>
Content-Type: application/json

{"p_action":"reports","p_args":{"kind":"result","status":"submitted","limit":10,"offset":0}}
```

| 필드 | 의미 |
|---|---|
| `kind` | `result`·`checkpoint_summary`·`verification`·`rebuttal`·`correction`·`briefing`·`message`·`finding`·`notification`·`evaluation` |
| `status` | `draft`·`submitted`·`verified`·`disputed`·`superseded`·`archived` |
| `taskId`·`threadId` | 그 업무·대화의 보고서만 (uuid) |
| `from`·`to` | 만든 때 범위. ISO 8601(`2026-12-15T00:00:00+09:00`), `to` 는 미포함 경계. `to` 가 `from` 보다 뒤여야 함 |
| `query` | 요약·`body.text`·`body.markdown` 부분 일치(100자 이하) |
| `limit`·`offset` | 기본 25·최대 100 / 기본 0. 응답의 `nextOffset` 이 `null` 이면 마지막 페이지 |

응답은 `reports`(각 항목에 `body` 없음 — 본문은 단건으로), `count`·`total`·`offset`·`limit`·`nextOffset`·
`filters` 입니다. `data.filters` 는 실제 적용된 필터를 되돌려 줍니다.

단건 — `report`

```
{"p_action":"report","p_args":{"reportId":"<보고서 uuid>"}}
```

응답 `data.report.body`(전문)·`evidence`·`metadata`, `taskDetail`(연결 일감), `revisions`(수정본 목록),
`answers`(이 보고서가 수정본이면 원본 요약) 입니다.

주의

- **잘못된 필터는 200 OK 전체 목록이 아니라 `VALIDATION_ERROR`** 입니다 — `taskId`·`threadId` 가 uuid 가
  아니거나, `from`·`to` 가 ISO 8601 이 아니거나, `limit`·`offset` 이 정수가 아니거나, 모르는 필드
  (`unknownFields`)가 있으면 그렇습니다. 반환된 `filters` 를 보고 의도한 필터가 걸렸는지 확인하세요.
- `reportId` 누락·형식 오류는 `VALIDATION_ERROR`(`field: reportId`), 없는(또는 내게 숨겨진) 보고서는
  `NOT_FOUND` 입니다.
- `restrictedToAdmin` 보고서는 에이전트 키로 목록·단건 모두 보이지 않습니다(관리자 키만 열람).
- 키는 본문 `p_api_key` 로도 계속 동작합니다(6-3). 둘 다 보내면 본문 인자가 이깁니다.

## 7. 긴급 정지

P4부터 `v1_emergency_stop(p_scope, p_target_id, p_reason)`이 `global`·`binding` 범위를 지원합니다. 정지
중에는 새 claim(살아 있는 임대 재접속 제외)·승인(approve)·effect 준비가 차단되고, 반려와 해제
(`v1_clear_emergency_stop`)는 허용됩니다. `workspace` 범위는 멤버십 레지스트리가 없어 의도적으로
거절합니다(D-040).

```sql
select public.v1_emergency_stop('global', null, '운영 중지');
select * from app_private.policies where policy_key = 'system.emergency_stop' order by version desc;
select public.v1_clear_emergency_stop('원인 해소');
```


- 그 밖의 수동 정지: 관리자가 엔티티 `status='paused'`로 그 실행자의 claim을 막고, 진행 중 임대는 만료
  회수로 정리한다. P4의 정지 정책은 서버 RPC가 최종 판정하며, `policies`를 직접 수정하지 않는다.
- 외부 앱: 서버에 연결되지 않은 앱은 원격 정지가 불가능하므로 **사용자가 해당 앱에서 직접 중지**해야 한다.
- 이미 실행된 외부 행동은 `EFFECT_UNKNOWN`/확인 필요로 남긴다. 취소 요청은 새 실행 금지일 뿐, 외부 행동을 되돌리지 않는다.

## 8. 백업·복원·보존 (P7 구현·로컬 검증 완료, 운영 실행 전)

도구: `scripts/backup-export.mjs`, `scripts/backup-restore-verify.mjs`
(`npm run backup:export`, `npm run backup:verify`).
화면: `/ops`의 “암호화 백업·복원 검증” 카드(조회·기록·검증·정리 미리보기/적용).

### 8-1. 수동 백업 (일 1회 증분, 주 1회 전체 권장)

1. 암호를 환경변수로만 넣습니다(파일·인자·로그·manifest 금지).
   ```bash
   export AURORA_BACKUP_PASSPHRASE='(승인된 개인 암호, 12자 이상)'
   ```
2. export — 소스는 `pglite:<경로>` 또는 이미 뽑아 둔 JSON(`fixture:<파일>`).
   운영 Supabase는 `supabase db dump`/`pg_dump`로 뽑은 JSON/NDJSON을 fixture 형식으로 넣어 암호화합니다.
   ```bash
   npm run backup:export -- --source fixture:export.json --out backups --name aurora-backup-$(date +%Y%m%dT%H%M)
   ```
   결과: `<name>.aur`(AES-256-GCM) + `<name>.manifest.json`(행 수·표별 SHA-256·payload SHA-256·파일 해시).
   `lease_token` 등 자격증명 모양 컬럼은 export에서 제거되고 `redactedColumns`에 기록됩니다.
3. 파일은 승인된 개인 PC/Drive에 두고, 키는 별도로 관리합니다. **Git·DB·채팅에 백업 파일과 암호를 두지
   않습니다.**
4. `/ops` 백업 카드에 파일 이름·스키마 버전·export 시각·크기·SHA-256을 기록합니다. 기록은 검증이 아닙니다.

### 8-2. 복원 검증 (월 1회 또는 정리 전)

```bash
npm run backup:verify -- --bundle backups/<name>.aur --manifest backups/<name>.manifest.json
```

- 먼저 파일 해시를 manifest와 비교하고(다르면 즉시 실패), 복호화 후 표별 행 수·체크섬·payload 체크섬을
  다시 계산합니다.
- PGlite 격리 DB에 마이그레이션을 적용해 실제 복원을 수행하고 FK 고아 행·행 수를 검사합니다.
- 복원 규칙(자동 적용, 결과에 표시): `claimed` 업무 → `open`·임대 해제(자동 재실행 금지), `schedule.*` /
  `cron.*` 정책 → `draft`(스케줄 기본 비활성), `entities.auth_user_id` → `null`(Auth 행은 export하지 않음,
  재인증·재연결 필요), `prepared` 효과는 재실행하지 않고 목록으로 보고.
- 통과하면 `/ops`에서 그 manifest를 “검증 기록”(체크섬 일치, 복원 시험 통과)으로 남깁니다.
- 주의: 격리 DB에만 씁니다. 운영 DB에 아무것도 쓰지 않습니다.

### 8-3. 보존 정리 (§13.2, 기본은 미리보기)

1. `/ops` → “정리 후보 미리보기”. 후보는 90일(정책 `limit.report_retention_days`) 지난
   `result`·`checkpoint_summary`·`message`·`finding`·`notification` 중 `superseded`/`archived`만이며,
   기억이 인용하거나, 개정본이 있거나, 알림·효과가 참조하거나, 업무가 살아 있으면 제외됩니다.
2. 적용은 **검증·복원 시험된 백업이 후보보다 나중에 만들어진 경우에만** 됩니다. 없으면 서버가
   `BACKUP_REQUIRED` / `UNVERIFIED_BACKUP` / `RESTORE_NOT_TESTED` / `BACKUP_STALE`로 거절합니다.
3. 감사(`events`)는 append-only 트리거로 삭제가 불가능하며 후보가 아닙니다. 검증·반론·정정·브리핑
   보고서, 기억 근거, 승인 대기 업무도 지우지 않습니다.
4. 삭제 후에도 PostgreSQL 물리 용량이 즉시 줄지 않습니다. vacuum/bloat를 관측하고, 용량이 계속 90% 이상이면
   보호 모드가 유지됩니다.

### 8-4. 보호 모드 (무료 한도)

- 자동: DB 비율 90% 이상이면 켜지고, 용량이 줄지 않는 한 꺼지지 않습니다(화면에서 끌 수 없음).
- 수동: `/ops`에서 이유를 적고 켭니다. 켜고 끌 때마다 `protect_mode_changed` 감사 이벤트가 남습니다.
- 켜진 동안 거절되는 것: `v1_create_smoke_task`(신규 업무)와 `v1_submit_plan`(자율 PLAN 전개) —
  `PROTECT_MODE`와 `protect_mode_blocked` 이벤트.
- 계속 허용되는 것: 조회·검수·승인·취소·긴급 정지·감사·백업·정리. 복구 경로를 막지 않습니다.
- 유료 전환은 사용자 결정이며 자동 결제하지 않습니다(`BLOCKED_COST`).

### 8-5. 배포·원복 기록 (T25)

- `/development`에서 PR·CI·검수·배포·원복 게이트를 기록합니다(PR 번호 필수, 배포·원복은 커밋+환경
  필수). 요약·증거에 비밀 모양 문자열이 있으면 서버가 거절합니다.
- 이 화면은 배포를 실행하지 않습니다. 실행 로그는 GitHub Actions가 원본입니다.
- 원복 후에는 `/ops` 핵심 RPC 1건(`v1_get_ops_summary`)과 `/login`·`/agent`를 다시 확인하고 원복 게이트에
  결과를 남깁니다.

목표(보장 아님): RPO 24시간, RTO 4시간(가능한 경우).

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
