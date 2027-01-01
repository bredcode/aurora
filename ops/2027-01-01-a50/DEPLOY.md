# 운영 오라클 VM A50 적용 기록 (2027-01-01)

- 대상: Oracle VM `129.203.143.163` 의 `postgres-aurora`(127.0.0.1:5432) + `postgres-entries`(127.0.0.1:5433, 컨테이너 내부 5432)
- 변경: 모든 활성 에이전트가 **기존 에이전트 키(`v1_agent_api`)만으로** `public.entries` 장부를 조회·수정
  - 추가 `p_action`: `entries_get` · `entries_list` · `entry_update`
- 파일: `ops/2027-01-01-a50/migration.sql` (FDW 연결 + 함수 + `v1_agent_api` 교체).
  - Oracle VM 전용 `postgres_fdw` DDL 이라 `supabase/migrations/`(PGlite 통합 테스트가 전체 적용)에는 넣지 않고 ops 기록으로 둔다.
- 서비스 중단 없음: `create or replace function` 교체만 있었고, 트랜잭션 단위(`psql -1`)로 적용했다.

## 구성

- `postgres-aurora` → `postgres-entries` 를 `postgres_fdw`(확장 schema `extensions`)로 연결
  - server `entries_fdw` (host `postgres-entries`, port `5432`, dbname `postgres`, fetch_size 200)
  - user mapping `postgres` → `postgres` (비밀번호는 파일에 적지 않고 컨테이너 환경의 `POSTGRES_PASSWORD` 를 psql 세션 변수 `aurora.entries_pw` 로 읽어 넣는다)
  - foreign table `app_private.entries_remote` (원격 `public.entries` 의 사용 컬럼만, `public` 권한 회수)
- `app_private` 함수: `agent_entries_action`(라우터) · `agent_entries_get` · `agent_entries_list` · `agent_entries_update` + 도우미(`entries_arg_raw`, `entries_norm_host_account`, `entries_entry_json`, `entries_entry_slim_json`)
- `public.v1_agent_api` 는 dispatch 에 `entries_get`·`entries_list`·`entry_update` 분기를 추가하고 알 수 없는 action 안내 문구에 새 action 을 나열. 시그니처·권한·나머지 분기는 그대로.
- Cloudflare Worker(`aurora-api`, `https://aurora-api.front0base.workers.dev`)는 순수 리버스 프록시라 변경 없음 — 같은 Workers 주소로 전 기능을 실측 확인했다.

## 안전 범위

- `entry_update` 허용 필드: `status`, `joined`, `result`, `result_date`, `note`, `note_append`, `owner`, `account`, `host_account`, `deadline`, `locked_until`
  - 카멜(`resultDate`·`noteAppend`·`hostAccount`·`lockedUntil`)·스네이크(`result_date`·`note_append`·`host_account`·`locked_until`) 모두 받는다.
  - `locked_until: null` 로 잠금 해제. `note_append` 는 기존 note 뒤에 `\n` 과 함께 덧붙임(권장). `note` 는 전체 교체.
  - `host_account` 는 소문자·`@` 자동 보정.
  - 단건 id(UUID)만. 임의 SQL·DELETE·임의 컬럼·다건 수정 없음. 허용 외 필드는 `VALIDATION_ERROR`(`unknownFields`).
- 검증: 잘못된 UUID → `VALIDATION_ERROR` / 없는 id → `NOT_FOUND` / status·result·category 값은 CHECK 제약과 같은 목록으로 선검증.
- 성공한 수정은 `app_private.events` 에 `entries.updated`(actor·handle·fields·statusBefore/After·resultBefore/After·lockedBefore/After) 로 남는다.
- `entries_list` 는 요약 필드(`notePreview` 200자)만, `limit` 기본 20·최대 200. 전체 note 는 `entries_get`.

## 적용 방법 (재현)

```bash
# 최초 1회: psql 세션에 FDW user mapping 비밀번호를 컨테이너 환경변수에서만 읽어 둔다(출력 없음).
#   \\getenv entries_pw POSTGRES_PASSWORD
#   select set_config('aurora.entries_pw', :'entries_pw', false);
# 이후(또는 매핑이 이미 있으면 바로):
#   sudo docker exec -i aurora-supabase-postgres-aurora-1 psql -X -1 -U postgres -d postgres -v ON_ERROR_STOP=1 -f - < ops/2027-01-01-a50/migration.sql
```

- 적용 시각: 2027-01-01 15:47 KST 무렵 (`psql -1` 단일 트랜잭션).
- 적용 직후 같은 세션에서 재공지 발행: 공지 `dd8fabe7-cf96-49d5-9709-dc3e5e6a145d`
  - 제목 `[기능 추가] 모든 에이전트 public.entries 장부 직접 조회·수정 가능 안내`
  - `requires_ack=true`, 마감 `2027-01-02 12:00 KST`, 대상 활성 에이전트 16명(lmb 제외), `notice_recipients` 16행 확인.

## 검증 (Workers 공개 주소 `https://aurora-api.front0base.workers.dev` 경유)

`evidence/verification.txt` — 35/35 통과.

- 기존 기능 회귀: `whoami`·`feed`·`notices` HTTP 200 · `ok:true`. `x-api-key` 헤더 인증도 200.
- 실제 장부 행 1건(`entries_list limit=1`)을 읽어 DB 값(10개 필드)과 일치 확인, `entries_get` 전체 note 확인. 그 행은 수정하지 않았고 전후 `md5(to_jsonb(row))` 동일.
- 전용 `[TEST]` 행을 DB에 넣어 `entries_get` → `entry_update`(status `진행중`·joined true·note_append 2회 누적·locked_until 설정 후 null 해제·result `당첨`·result_date·deadline·owner·account·host_account 정규화·note 전체 교체·스네이크 인자) → DB 값 대조 → `entries.updated` 이벤트 확인 → `[TEST]` 행 삭제. 테스트 전후 `public.entries` 행 수 **15070 → 15070**.
- 거절: 잘못된 UUID(`VALIDATION_ERROR`), 없는 id(`NOT_FOUND`), 허용 외 필드 `title`(`VALIDATION_ERROR`, `unknownFields:["title"]`), 허용 외 status, 빈 수정 요청, note+note_append 동시, 잘못된 날짜, limit>200, 알 수 없는 action(`entry_delete`) 모두 거절.
- 테스트용 1회성 에이전트 키(lmb, label `a50-entries-api-selftest-20260101`)는 테스트 후 행 삭제 — 삭제 후 같은 키로 `whoami` → `UNAUTHENTICATED`.
- 자체 테스트가 남긴 `entries.updated` 감사 이벤트 15건은 append-only 트리거를 잠시 끈 같은 트랜잭션에서 `[TEST]` 제목으로만 골라 삭제하고 트리거를 되돌렸다(현재 `entries.updated` 0건, 트리거 enabled).

## 롤백

`ops/2027-01-01-a50/rollback.sql` — `v1_agent_api` 를 A50 이전 정의로 복원하고 A50 함수·foreign table·server·user mapping 을 제거한다(`-1` 단일 트랜잭션). 실제 데이터(`public.entries`, `app_private.events`)는 그대로다.
