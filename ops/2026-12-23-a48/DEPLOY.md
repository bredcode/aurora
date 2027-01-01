# 운영 Supabase A48 적용 및 계정·Storage 접근 정리 기록 (2026-12-23)

- 프로젝트: `aurora` / ref `qhfkxytjtckkhchelwjl`
- 작업 체크아웃: `work/aurora-a48` (기준 `main` `5605c29`, PR #89 머지 커밋)
- PR: https://github.com/bredcode/aurora/pull/90
- 적용 방식: Management API `POST /v1/projects/qhfkxytjtckkhchelwjl/database/query`, `PATCH /v1/projects/qhfkxytjtckkhchelwjl/config/auth`, 자격 `SUPABASE_ACCESS_TOKEN`
- 적용 시각: 2026-12-23 23:55 ~ 2026-12-24 00:01 KST
- 이 프로젝트에는 `supabase_migrations.schema_migrations` 스키마가 없다 — 파일·증거 보관 방식.

## 1. 작업 1 — 신규 가입 차단 및 Storage 쓰기 정책 정리

### 1-1. 새 사용자 가입 허용 끄기

- `GET /v1/projects/{ref}/config/auth`: `disable_signup=false` 확인.
- `PATCH /v1/projects/{ref}/config/auth` 에 `{"disable_signup":true}` → HTTP 200, `disable_signup=true`, `external_email_enabled=true`(이메일 로그인은 그대로 켜 둠).
- `GET https://{ref}.supabase.co/auth/v1/settings`: `disable_signup=true`, `external.email=true` 확인.
- 신규 가입 시도(공개 anon 키) → HTTP **422** `Signups not allowed for this instance` — 차단 동작 확인.
- 기존 이메일 로그인 경로: `POST /auth/v1/token?grant_type=password` 가 잘못된 비밀번호에 HTTP **400** `Invalid login credentials` 로 응답 — 로그인 경로 자체는 살아 있음.

### 1-2. Storage 버킷 `invia-videos` 객체 확인

- `storage.buckets`: `invia-videos` · `public=true` · `file_size_limit=209715200` · MIME 제한 없음 (생성 2026-12-14).
- `storage.objects` `bucket_id='invia-videos'` **12건** (2026-12-23 23:47 KST 기준과 동일) — 전부 임시 산출물이며 `owner`/`owner_id` 는 12건 모두 `null`.
- 실제 객체를 메모리로 받아 민감정보 패턴(이메일·전화·주민번호 형태·카드·계좌·토큰·비밀번호 리터럴 등)을 점검했다. **고객 개인정보나 비밀값은 발견되지 않았다.** (객체 내용·파일 이름은 공개 저장소에 적지 않는다.)
- 버킷은 아직 공개 읽기 상태 그대로다. **비공개 전환은 사용자 확인 전이므로 하지 않았다** — 아래 "남은 일" 참고.

### 1-3. 업로드 경로가 쓰는 권한

- `invia-videos` 로 올리는 경로(운영 스크립트·디스패처·에이전트 저장소 검색)를 확인했다. 업로드는 **`service_role` 키**로 수행하며(Management API 에서 메모리로만 획득), 일반 로그인(authenticated) 계정으로 올리는 경로는 없다. 객체 12건 전부 `owner` 가 `null` 인 것도 이와 일치한다.
- 따라서 아래 1-4 정책 삭제를 진행했다.

### 1-4. 열린 쓰기 정책 4개 삭제 (한 트랜잭션)

```sql
begin;
drop policy if exists invia_videos_objects_insert on storage.objects;
drop policy if exists invia_videos_objects_update on storage.objects;
drop policy if exists invia_videos_insert_auth on public.invia_videos;
drop policy if exists invia_videos_update_auth on public.invia_videos;
commit;
```

- 실행 결과: 성공 (`[]`).
- 삭제 전 상태는 `storage.objects` 의 `invia_videos_objects_insert`·`invia_videos_objects_update`(둘 다 `authenticated`)와 `public.invia_videos` 의 `invia_videos_insert_auth`·`invia_videos_update_auth`(둘 다 `authenticated`, `with_check=true`)였다.

### 1-5. 삭제 후 확인

| 확인 | 결과 |
|---|---|
| `open_write_rules` (지정 4개 정책명 개수) | **0** |
| 남은 정책 | `public.invia_videos`: `invia_videos_read_all`(anon·authenticated SELECT) · `storage.objects`: `invia_videos_objects_read`(anon·authenticated SELECT) 뿐 |
| `service_role` 업로드(평소 방식) | HTTP **200** — 임시 검증 객체 업로드 → 공개 URL GET 200(내용 일치) → 삭제 200 |
| 검증 뒤 객체 수 | 12 (검증 객체 잔여 0) |
| anon 업로드 시도 | 차단(HTTP 400) |
| 가입 차단 | HTTP 422 (위 1-1) |

- `invia_videos` 테이블 행은 0건 그대로.
- `public.invia_videos` 조회 정책과 `storage.objects` 의 버킷 읽기 정책은 건드리지 않았다(요청 범위는 쓰기 4개). 버킷 `public=true` 도 그대로다.

## 2. 작업 2 — A48 적용 (PR #89, main `5605c29`)

### 2-1. 사전 파일 해시 검증

기준 커밋 `5605c29353037aca514e3356d4655c67e78f804c` 에서 내려받아 SHA-256 을 대조했다.

| 파일 | 줄 | sha256 | 대조 |
|---|---|---|---|
| `supabase/migrations/20261223160000_a48_policy_block_task_only.sql` | 39 | `a6ab5d204e576036144545d9d34884e21e937dd6456f282d091e8fd8c24b8f63` | 일치 |
| `ops/2026-12-23-a48/rollback.sql` | 25 | `5816fecd81091a452f67a146bcc0c6c83022b63694c9bada7648879318667e43` | 일치 |

### 2-2. 적용 전 상태 (2-1 쿼리)

`app_private.failure_availability(text)` — **`적용 전`** (`51ad7ad40306aceb8003e52597bb9a7e`).

### 2-3. 적용

- 마이그레이션 파일 전체를 나누거나 고치지 않고 한 번에 실행(`begin … commit`) → 성공 (`[]`).
- 바꾼 것: `app_private.failure_availability(text)` 본문 하나 — `POLICY_BLOCK` 매핑만 `blocked` → `null`. 데이터·권한 변경 없음.

### 2-4. 적용 뒤 확인

- 2-1 쿼리 재실행: **`적용됨`** (`38c92ff0350dad17662f3a5e41956d27`).
- 함수 속성: `security definer` · `immutable` · `search_path=""` · anon/authenticated 실행 권한 **false** · 본문에 `POLICY_BLOCK` 문자열 없음(주석에만 남음).
- 현재 잠긴 AI 조회(요청 SQL): **0행** — 잠긴 바인딩(`availability='blocked'`, `lifecycle<>'eos'`) 없음.
- 적용 시각 2026-12-24 00:01 KST. 그 뒤 `app_private.agent_api_keys.last_used_at` 이 갱신된 에이전트 키 **8개** (00:00:02–00:02:44 KST), 적용 직후 같은 시간대 `app_private.events` 신규는 `task.claimed` 2건 · `task.submitted` 2건(모두 `info`). 오류·경고 이벤트 없음.
- `rollback.sql` 은 실행하지 않았다.

## 3. 남은 일 (사용자 확인 후)

- `invia-videos` 버킷은 아직 `public=true` 이고 읽기 정책 2개가 남아 있다. 비공개 전환(`public=false` + 읽기 정책 정리) 또는 임시 객체 정리는 사용자 확인 후 진행한다. 현재 일부 일감 payload 가 공개 URL 을 참조하고 있어 전환 전에 참조 여부를 확인해야 한다.
- 1-4 원복이 필요할 때만 삭제 전 정책 정의(별도 보관)로 되돌린다. (이번에는 하지 않았다.)

> 2026-12-24: 사용자 지시에 따라 서명 링크 전환(2-1) 뒤 2단계 비공개 전환을 실행했다 — 아래 4 참고.

## 4. 후속 — `invia-videos` 2단계 비공개 전환 (2026-12-24)

- 실행 시각: 2026-12-24 23:3x KST (일정 `🔒 invia-videos 2단계 비공개 전환`).
- 전환 방식: `update storage.buckets set public = false where id = 'invia-videos';` 1건. 파일 삭제·객체 변경 없음.
- 조건 확인 (전환 직전):
  - 조건 A — 업로드 경로가 서명 URL 발급으로 전환됨(`work/magamnote_deploy/`, 12-24 10:03~10:06 KST). 12-24 18:00 KST 이후 생성 일감 83건 중 공개 URL 참조 **0건**·서명 URL 참조 11건. 서명 URL 익명 GET 실측 **HTTP 200**(3종, 8,641 / 18,803 / 7,570 bytes).
  - 조건 B — 활성 일감(`done`·`submitted`·`cancelled`·`failed` 제외) 중 공개 URL 참조: **0건** (`last_due_kst = null`).
- 전환 결과:
  - `storage.buckets.invia-videos.public`: `true` → **`false`**. 객체 **18건** 그대로 유지.
  - 공개 URL: 캐시 없는 요청은 오리진에서 **HTTP 400**(`NoSuchBucket`). CDN 캐시가 남아 일반 URL 은 잠시 200 을 반환할 수 있어 1시간 뒤 재확인 예정.
  - 서명 URL: 전환 후에도 익명 **HTTP 200** (3종).
- 남은 확인: CDN 캐시 만료 뒤 공개 URL 400/403/404 재확인, 12-25 09:30 첫 일감에서 에이전트가 서명 링크를 정상 열람하는지 확인. `app_private.notices` 활성 공지 2건(12-22·12-23)이 옛 공개 URL 1건을 참조 중이나 과거 자료라 손대지 않았다.
