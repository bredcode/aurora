# 운영 Supabase pg_cron 활성화·예약 2건 등록 기록 (2026-12-23)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 적용 방식: Management API `POST /v1/projects/qhfkxytjtckkhchelwjl/database/query`, 자격 `SUPABASE_ACCESS_TOKEN`(vault)
- 등록 시각: 2026-12-23 14:03 KST (등록 직후 SQL Editor에서 `cron.job` 2행 확인)
- 10분 뒤 확인 시각: 2026-12-23 14:08 KST
- 변경 파일: 없음 (DB 설정·예약만. 코드·마이그레이션 변경 없음)

## 0. 적용 전 조회 (등록 전, 읽기 전용)

| 항목 | 값 | 기준 |
|---|---|---|
| `stuck_tasks` (`app_private.tasks` 중 `status='claimed'` ∧ `locked_until <= now()`) | **0** | 20건 초과면 등록 중단 |
| `old_records` (`app_private.idempotency_keys` 중 `outcome='completed'` ∧ `created_at < now() - 30 days`) | **0** | 정리 대상 참고값 |

20건 초과 조건에 해당하지 않아 그대로 등록을 진행했다.

## 1. pg_cron 기능 켜기

```sql
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
```

- 결과: 성공 (`[]`), 오류 없음.
- 이전까지 `cron` 스키마(예약 기능)가 없어 `cron.job` 조회가 오류를 냈던 상태였다(A44·A45 기록의 Cron 조회 오류와 같은 원인).

## 2. 예약 등록 (2건)

| jobname | schedule | 명령 | active |
|---|---|---|---|
| `aurora-reclaim-expired-leases` | `*/5 * * * *` (5분마다) | `select public.v1_reclaim_expired_leases_scheduler(50);` | `true` |
| `aurora-cron-history-cleanup` | `0 0 * * *` (매일 00:00) | `delete from cron.job_run_details where end_time < now() - interval '7 days'` | `true` |

- `cron.schedule` 반환: 첫째 `1`, 둘째 `2` (jobid).
- 정기 조사용 예약 `aurora-read-schedule-tick`은 지시대로 등록하지 않았다. RUNBOOK 2-3·Cron 두 개 절의 회수 cron과 같은 이름·같은 SQL이다.
- A45부터 `v1_reclaim_expired_leases_scheduler(50)` 실행은 만료 임대 회수와 함께 30일 지난 멱등 기록도 500건씩 정리한다.

## 3. 등록 10분 뒤 확인 (2026-12-23 14:08 KST)

### 3-가. `cron.job`

| jobname | schedule | active |
|---|---|---|
| `aurora-cron-history-cleanup` | `0 0 * * *` | `true` |
| `aurora-reclaim-expired-leases` | `*/5 * * * *` | `true` |

2건 모두 `active = true`.

### 3-나. `cron.job_run_details` (최근 실행, KST)

| status | return_message | start_kst | 비고 |
|---|---|---|---|
| `succeeded` | `1 row` | 2026-12-23 14:05:00 | `aurora-reclaim-expired-leases` 등록(14:03 KST) 뒤 첫 5분 경계 실행 |

- 실패·오류 기록 없음. `aurora-cron-history-cleanup`은 매일 00:00 실행이라 아직 실행 이력이 없는 것이 정상(첫 실행 2026-12-24 00:00 KST 예정).

### 3-다. `stuck_tasks`·`old_records` 재조회 (등록 후)

| 항목 | 적용 전 | 적용 후(14:08 KST) |
|---|---|---|
| `stuck_tasks` | 0 | **0** |
| `old_records` | 0 | **0** |

## 4. 되돌리기

```sql
select cron.unschedule('aurora-reclaim-expired-leases');
select cron.unschedule('aurora-cron-history-cleanup');
```

- 예약만 끄면 되고 데이터 변경은 없다. `pg_cron` 확장 자체를 제거하지 않아도 예약이 없으면 아무 동작도 하지 않는다.
