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
   - 기획 에이전트 계정(`/agent`)으로 그 PLAN 업무 claim → `v1_submit_plan`은 UI가 아니라 API/폼으로
     제출해야 합니다(현재 화면은 PLAN 등록 폼을 제공하지 않음 — 에이전트가 JSON을 보내는 경로).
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
