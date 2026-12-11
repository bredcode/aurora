# supabase/ — 마이그레이션과 1회 부트스트랩

이 디렉터리는 AURORA의 DB 계약입니다. **아직 실제 Supabase 프로젝트에 적용되지 않았습니다.**
적용은 PR 검토·승인 뒤 사용자(또는 승인받은 사람)가 수행합니다 (AGENTS.md §2).

## 구성

| 경로 | 내용 |
|---|---|
| `migrations/20261211120000_p1_core_schema.sql` | `app_private` 스키마, 6개 테이블(`entities`·`tasks`·`knowledge`·`reports`·`events`·`policies`), 인덱스·제약, RLS enable, 권한 철회, `events` append-only 트리거 |
| `migrations/20261211120100_p1_rpc_smoke.sql` | 응답 봉투, 신원 해석, `v1_whoami`·`v1_list_agent_tasks`·`v1_claim_task`·`v1_submit_task_result`·`v1_create_smoke_task`, execute grant |
| `seed/0001_admin_entity.sql.example` | 관리자 Auth 계정과 entities 행을 연결하는 **1회 수동** SQL 템플릿 |

## 적용 순서 (Supabase Dashboard → SQL Editor)

1. `20261211120000_p1_core_schema.sql` 전체 실행
2. `20261211120100_p1_rpc_smoke.sql` 전체 실행
3. 관리자 Auth 계정을 만든 뒤(대시보드 Authentication → Users), `seed/0001_admin_entity.sql.example`의
   `<ADMIN_EMAIL>`을 실제 관리자 이메일로 바꿔 실행

마이그레이션은 한 번에 실행하도록 작성되었습니다. 중간에 실패하면 오류 지점을 먼저 확인하고,
부분 적용 상태로 다시 돌리지 마세요. 되돌릴 때는 `drop schema app_private cascade;`(모든 업무 데이터
삭제)이며, 실행 전 백업이 필요합니다.

## 보안 경계

- 업무 테이블은 `app_private`에 있고 Data API에 노출되지 않습니다. `anon`·`authenticated`는
  테이블 권한이 전혀 없으며, 접근은 `public.v1_*` RPC 5개로만 이루어집니다.
- 모든 RPC는 `SECURITY DEFINER`, `search_path = public`, 스키마 한정 이름을 쓰고 호출자를
  `auth.uid()`로만 해석합니다. 클라이언트가 보낸 entity id를 신뢰하지 않습니다.
- 신규 계정에 권한을 주려면 SQL Editor에서 entities 행을 추가합니다(앱에 권한 부여 UI는 없음).
- `service_role`에도 테이블 grant를 주지 않았습니다. 서버 작업이 필요해지면 RPC를 추가하는 쪽을
  우선하고, 테이블 직접 grant는 별도 승인·결정으로 남깁니다.

## 검증

`npm run test`가 실제 PostgreSQL 엔진(PGlite)에 이 파일들을 적용하고 권한·상태 전이·이벤트를
검사합니다(`tests/integration/migrations.test.ts`, INTEGRATION). Supabase 호스팅 프로젝트에
적용한 뒤의 확인은 `docs/RUNBOOK.md` 절차를 따릅니다.
