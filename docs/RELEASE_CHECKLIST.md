# RELEASE_CHECKLIST

출시(정식 릴리스) 전 점검표. **체크는 증거가 있을 때만** 합니다. 각 항목 옆에 증거 위치를 적습니다.

> 2026-12-23 현재: 사이트는 Cloudflare Pages에서 쓰고 있습니다. P1·P2 적용은 사용자가 확인했고(2026-12-11), 그 뒤의
> 마이그레이션을 어디까지 적용했는지는 저장소에 기록이 없습니다. 아래 P3~P8의 ‘운영 적용’ 칸은 확인 날짜를 적을 때
> 체크합니다. A44·A45는 2026-12-23에 적용했습니다(`ops/2026-12-23-a44-a45/DEPLOY.md`). A47도 같은 날 적용했습니다(`ops/2026-12-23-a47/DEPLOY.md`). **A48은 아직 적용하지 않았습니다**(RUNBOOK 2-11).

## P0 — 실제 연결 확인

> PR #2는 P1 DB + P0 화면 실연결이었고, 운영 프로젝트 적용·라이브 smoke는 확인되었습니다. 남은 P0 게이트는
> “실제 앱 1개 왕복(예약→접속→claim→submit, 2회차)”입니다(D-015).

- [x] CI 워크플로가 저장소에 포함되고 같은 HEAD에서 lint·typecheck·test·build green — `main` push 실행 `48747884471` 성공(2026-12-11 08:46Z). PR 실행은 PR 화면 Actions에서 확인 (증거: `gh run list -R bredcode/aurora`)
- [x] 신규 저장소(`bredcode/aurora`)·무료 Supabase 프로젝트·호스팅 정책 확인 — 저장소 Private, 프로젝트 `qhfkxytjtckkhchelwjl`(서울, Free), Cloudflare Pages 연결(D-002·D-003)
- [x] P0 smoke: 최소 Auth + 권한 제한된 테스트 task의 claim · submit · DB 저장 1건 — 운영 프로젝트에서 `v1_create_smoke_task → v1_claim_task → v1_submit_task_result` 왕복(사용자 확인, 2026-12-11)
- [x] 최소 `/login` 실제 인증 성공 — admin·agent Auth 계정으로 라이브 왕복에 사용(사용자 확인)
- [ ] `/agent`에서 실제 앱 1개 **예약 → 접속 → claim → submit** 왕복 (실행 ID·시각: )
- [ ] 같은 앱 2회차 실행(연속 처리) 확인 (증거: )
- [ ] 나머지 앱별 `failed` / `unsupported` / `not_tested` 기록 (`docs/APP_CAPABILITY_MATRIX.md`)
- [ ] “연결됨”으로 표시된 항목이 모두 증거를 가짐

## P1 — 기반·보안

- [x] 6개 업무 테이블 마이그레이션(`entities`,`tasks`,`knowledge`,`reports`,`events`,`policies`) — `supabase/migrations/20261211120000_p1_core_schema.sql` (증거: INTEGRATION `relrowsecurity` 검사)
- [x] 인덱스·제약·FK — 별도 `tasks.idempotency_key` 컬럼 대신 모든 쓰기 RPC가 `(actor, request_id)` 멱등(`idempotency_keys`)으로 중복을 막는다. P4의 요청 접수·계획·검증·승인·효과 준비도 같은 방식이며, `effect_key`만 별도 unique
- [x] RLS enable, `app_private` 스키마, anon/authenticated 기본 execute 철회 — INTEGRATION: 직접 SELECT/RPC 호출이 `42501`
- [x] SECURITY DEFINER 함수의 `search_path` 고정·schema-qualified — 코드 리뷰 + INTEGRATION 실행
- [x] 다른 workspace/binding 접근 차단 테스트(T14) 일부 — 테이블 접근 차단·비소유자 제출/하트비트/검수 차단, anon·authenticated grant 경계(INTEGRATION). workspace 스코프는 P6
- [ ] 프롬프트 인젝션·XSS 테스트(T15)
- [x] 마이그레이션 테스트가 CI에서 재현 가능 — `tests/integration/migrations.test.ts`가 `npm run test`에 포함(PGlite)
- [x] P1 마이그레이션 운영 프로젝트 적용 및 적용 후 재확인 — 2026-12-11(사용자 확인)

## P2 — 실행 코어

- [x] 상태 전이 서버 강제(UI 임의 status 금지) — 트리거 + RPC, 직접 UPDATE `23514` (INTEGRATION)
- [x] `v1_claim_task` 원자적 선점·재접속 — P1에서 `UPDATE … WHERE status='open'` 게이트. `FOR UPDATE SKIP LOCKED`는 후보 자동 선택(P3 이후)에서
- [x] 임대·하트비트·체크포인트 — `v1_heartbeat_lease`, 최대 임대 `LEASE_MAX_REACHED` (INTEGRATION)
- [x] 만료 회수 — `v1_reclaim_expired_leases`(admin)·`_scheduler`(service_role), 감사 event (INTEGRATION). Cron 등록은 [ ]
- [x] 멱등 제출(같은 request → 결과 1건) — `p_request_id` + `idempotency_keys` (INTEGRATION)
- [x] 동시 실행·quota group 한도 — 정책·entity meta (INTEGRATION)
- [x] 관리자 완료/재작업/차단/재개/취소 — `v1_review_task`·`v1_cancel_task` (INTEGRATION)
- [x] P2 마이그레이션 운영 프로젝트 적용 — 2026-12-11(사용자 확인)
- [ ] 만료 회수 Cron 등록 — RUNBOOK 2-3
- [x] `v1_prepare_effect`/`v1_commit_effect_receipt` 중복 외부 행동 방지 — effect_key 재생·충돌·선점, 영수증 (INTEGRATION)
- [x] 긴급 정지(`v1_emergency_stop`/`v1_clear_emergency_stop`) — global·binding, claim/승인/효과 준비 차단 (INTEGRATION)
- [ ] effect_key를 실제 외부 실행(게시·응모·DM)과 연결하고 영수증 대조 — P7/P8 실행 경로
- [ ] T01~T08, T10, T17, T18 통과 — T02·T03·T04(임대·멱등·회수)는 INTEGRATION으로 확인, T01(11개 동시·100 모의) 부하·T05·T06·T07·T08·T17·T18은 미실행

## P3 — AI 워커 UI·연결

- [x] `/agent`가 실제 P2 RPC에 연결됨(가짜 성공 표시 없음) — 코드·MOCK, P2 운영 적용 완료
- [x] 접근성: 모든 버튼 고유 이름, 모든 입력 label, 키보드만으로 완결 — `agentFlow`·`agentP3`·`appsPage`·`pages` 테스트
- [x] JSON 미지원 앱용 최소 폼(제목·내용·URL·날짜·미확인·상태) + 일반 필드 ↔ JSON/요약 전환·Markdown 복사
- [x] 실패/부분 결과 보고(`v1_report_task_failure`)와 §10.2 코드 분류 — INTEGRATION·MOCK
- [x] 새로고침 시 기존 임대 자동 복원 — `v1_claim_task` 재접속 + 화면 1회 복원(MOCK)
- [x] §9.4 반복 지침 표준·짧은 버전 원클릭 복사 — `/agent`
- [x] `/apps` 바인딩 관제(lifecycle/availability·관측 시각·admin 상태 변경) — MOCK
- [ ] P3 마이그레이션 운영 프로젝트 적용(승인 후 사용자) 및 적용 후 확인 — RUNBOOK 2-2b
- [ ] 앱·계정·바인딩 실제 등록(`0002_app_bindings.sql.example`) 및 앱별 예약 실측(T21·T22)
- [ ] 미지원 앱은 `manual_only`/`unsupported`로 표시

## P4 — 기획·협업·검증

- [x] 자유 텍스트 → thread 메시지 + PLAN → DAG 등록 → 선행 자동 개방 — `v1_submit_user_input`·`v1_submit_plan`·`tasks_release_dependents` (INTEGRATION)
- [x] 순환·깊이(3)·하위(12)·root(40) 초과 시 원자적 실패와 이유 — INTEGRATION (T10)
- [x] 검증자 분리(작성자≠검증자) — 레벨 2+ 자체 검증 거절·`verification.denied` (INTEGRATION, T12)
- [x] 반론·정정 보존(`revision_of`, 원본 불변) — INTEGRATION
- [x] `waiting_dependency`·`waiting_approval` 상태와 UI 미러 동기화 — INTEGRATION
- [x] 레벨 4/HIGH 승인: payload 해시·만료·payload 변경 차단·반려 — INTEGRATION (T06)
- [ ] 가능한 한 다른 모델/제공사 검증자 선택 — 바인딩 제출 시 분리 확인만, 모델/제공사 메타는 미구현
- [ ] 라운드 소진·`disputed` 후 원 주장/반론/확인/미확인 분리 보고 UI — 서버는 blocked·보고서 보존, 화면 분리 표시는 P6
- [ ] 기획자 부재 시 대기 표시(T11) — PLAN 업무 open 유지(간접), 전용 표시 없음
- [ ] SYNTHESIZE 실제 실행·최종 보고 왕복 — 노드 종류만 지원
- [ ] P3·P4 마이그레이션 운영 프로젝트 적용 및 적용 후 확인 — RUNBOOK 2-2b·2-2c

## P5 — 기억·성과·학습

- [x] 스코프별 기억 검색·권한 필터·입력 예산 — `v1_search_knowledge` (INTEGRATION, T13)
- [x] `truth_state` 구분, 상충 기억 검증 업무 — `v1_propose_knowledge`·`v1_resolve_knowledge`·VERIFY 업무 (INTEGRATION)
- [x] 기억 버전 이력·과거 버전 원복 — `supersedes_id`·`v1_list_knowledge_versions`·restore (INTEGRATION)
- [x] 평가 근거·표본·미측정 표시 — `evaluations`·`v1_record_evaluation` 6항목·coverage (INTEGRATION)
- [x] 개선 제안의 버전·검증·원복(T28) — 동결·표본·위험등급·회귀 원복·실패 사유 보존 (INTEGRATION)
- [x] 앱 생애주기·EOS 절차(T16) — 전이 가드, EOS 인증 폐기·가용 차단·이력 보존 (INTEGRATION)
- [x] 신규 앱·계정·바인딩 등록 — `v1_register_app_binding`·`/apps` 폼 (INTEGRATION·MOCK)
- [ ] P5 마이그레이션 운영 프로젝트 적용 및 적용 후 확인 — RUNBOOK 2-2d
- [ ] 운영 데이터로 기억 충돌 승인·학습 회귀 원복·EOS 전이 1회씩 확인 — RUNBOOK 2-2d 연기 확인

## P6 — 관리자 15개 메뉴·통합 관제·알림·보고

- [x] §12.1 15개 라우트(`/home`·`/chat`·`/workspaces`·`/agents`·`/apps`·`/tasks`·`/goals`·`/collaboration`·`/reports`·`/memory`·`/approvals`·`/notifications`·`/ops`·`/development`·`/settings`)와 `/agent`·`/planning`·`/learning` 유지
- [x] PC 사이드바·모바일 드로어/하단 내비, 라이트/다크/시스템 테마, 메뉴 즐겨찾기, 메뉴 검색, 페이지네이션, 빈/오류/로딩 상태
- [x] 홈 행동 우선 순서와 숨길 수 없는 긴급 배너·업무 상태 요약, 휴대폰 채팅 단일 페인·고정 작성창·스레드별 초안 격리, 업무 상태 칩·접이식 고급 필터, 승인 검토표·큰 결정 버튼·충돌 새로고침, /ops 연결 검증 상태 — UNIT `uiPages.test.tsx` 10건(D-064)
- [ ] 실제 Chromium 가로 넘침 320~1920px — `npm run test:e2e`가 CI에서 검사(로컬 러너 NSS 미설치로 미실행)
- [ ] 실제 기기(Android/iOS) 화면·키보드 확인 — 운영 DB·세션 필요
- [x] 모든 버튼 onClick/submit 소스 검사(미동작 버튼 0) — `tests/unit/preferences.test.ts`
- [x] 알림 fingerprint 중복 억제·쿨다운·확인/닫기/미루기·감사 이벤트, 방해 금지 22–07, 채널 미연결 표시 (T27)
- [x] §10.3 관제 지표·장애·DB 밴드·관측 한계, 분모 없는 비율 null
- [x] SQL 사실 브리핑(`aiGenerated=false`)과 보고서 원본·출처·JSON/Markdown 내보내기
- [x] 목표 KPI·기준선·목표값·측정·미측정 표시, 워크스페이스/프로젝트 생성(admin 전용)
- [x] INTEGRATION 21건(총 147건) · UNIT/MOCK 19건(총 93건, 합계 294건) 통과
- [ ] P6 마이그레이션 운영 프로젝트 적용 및 적용 후 확인 — RUNBOOK 2-2e
- [ ] 실제 기기(iOS/Android 브라우저)에서 드로어·하단 내비·테마 전환 확인(현재 UNIT/jsdom)
- [ ] 이메일·웹푸시 실제 발송 연결과 수신 테스트(미연결)
- [ ] GitHub PR·CI 실시간 조회(정적 앱 토큰 없음 — Actions가 원본)

## P7 — 무료·복구·자율 개발

- [x] DB 용량 단계(50·60·70·80·90%) 계산과 `v1_get_resource_budget` 노출 — INTEGRATION(정책 한도로 25%·200% 구성)
- [x] 보호 모드 임계(90%) 자동 동작과 수동 켜기/끄기(이유·감사) — INTEGRATION, 신규 업무·자율 PLAN `PROTECT_MODE`
- [x] egress·Storage·Edge·CI·호스팅 사용량을 미확인으로 표시(값을 만들지 않음) — `/ops`·INTEGRATION
- [x] 암호화 백업 실제 생성·checksum — `npm run backup:export` 로컬 실행(AES-256-GCM, manifest SHA-256), CLI 성공/변조 exit 1
- [x] 분리 환경 복원 성공(행 수·체크섬·FK·claimed 해제·스케줄 비활성·Auth 연결 해제) (T20) — `npm run backup:verify` + PGlite 격리 복원 INTEGRATION
- [x] 백업 없이 보존 삭제 차단(`BACKUP_REQUIRED`/`UNVERIFIED_BACKUP`/`RESTORE_NOT_TESTED`/`BACKUP_STALE`) — INTEGRATION
- [x] 배포·원복 게이트 기록(PR·CI·검수·배포·원복, 비밀 모양 거절) (T25) — INTEGRATION·UNIT
- [x] 빌드 청크 경고 0 (`npm run build`) — index 274kB · vendor-supabase 208kB · vendor-react 157kB
- [ ] 운영 프로젝트에 P7 마이그레이션 적용 및 적용 후 확인 — RUNBOOK 2-2f
- [ ] **운영 DB 백업 실행·실데이터 복원·정리 적용** — 사용자 승인·암호 보관·보관 위치 결정 후 (RUNBOOK 8)
- [ ] 실제 배포·원복 실행 시험(T25) — Cloudflare Pages 연결 뒤
- [ ] 실제 연결 안전성(외부 효과 중복 0) — 실제 앱 왕복 이후

## P8 — 이관·정식 출시

- [x] 이관 원장(`legacy_migration_batches`/`items`/`comparisons`)과 단계·해시·멱등 키·효과 키 — INTEGRATION(25건)
- [x] 읽기 전용 수집: 업무는 `blocked`로 입고, 재수집은 중복 0건, 원본 변경은 덮어쓰지 않고 `source_changed` 보고 — INTEGRATION
- [x] 필드별 비교 운전과 최신 비교 게이트 — INTEGRATION + `npm run legacy:compare`(불일치 시 exit 1)
- [x] 레거시 중지 확인 없이는 전환 거절(`LEGACY_STOP_UNCONFIRMED`), 중복 승인은 새 업무·새 효과 0 — INTEGRATION·UNIT
- [x] 단위 전환/원복, 원복 시 실행 전 업무는 차단·실행 중 업무는 취소 — INTEGRATION
- [x] `/migration` 화면(차단 사유 표시·버튼 비활성 사유·출처 확인·사유/체크 필수) — UNIT 8건
- [x] 매퍼 결정성·비밀 마스킹·기한 해석 — UNIT 16건, CLI 수동 실행
- [x] D01~D30 **30개 전체**와 T01~T30 매핑을 `docs/TRACEABILITY.md`에 실제 상태로 기록
- [ ] 운영 프로젝트에 P8 마이그레이션 적용 및 적용 후 확인 — RUNBOOK 2-2g
- [ ] 레거시 `event-entries` 실제 읽기(내보내기)·수집 — 사용자 손(소유자 권한), 파일은 저장소에 커밋하지 않음
- [ ] 실제 단위 전환 1건 이상: 출처 확인 → 비교 일치 → 레거시 예약 중지 확인 → 승인 (T26)
- [ ] SNS·응모 양쪽 동시 활성화 0건(T26) — 실제 전환 뒤 로그로 확인
- [ ] `event-entries` 이관 후 중복 실행 0 — 실제 실행 기록으로 확인

## A45 — 휴대폰 화면·업무 흐름 (D-106)

- [x] 새 마이그레이션이 두 번 실행해도 같은 결과이고, 저장 → 적용 → 원복이 함수 정의·권한까지 되돌린다 — PGlite 로컬 실행
- [x] 화면 단위 테스트와 새 흐름 테스트 통과 — UNIT(MOCK) `phoneFlow`·`uiPages`·`adminPages` 외
- [x] 390px 휴대폰·PC·다크 모드 화면 확인 — 로컬 Edge, 가짜 데이터(MOCK)
- [x] A44 적용 확인 뒤 A45 운영 적용 — RUNBOOK 2-9의 1~4번 (적용 날짜: 2026-12-23, 증거: `ops/2026-12-23-a44-a45/DEPLOY.md`)
- [x] 원복용 함수 정의 저장 — RUNBOOK 2-9의 2번, **적용 전에** (보관 위치: 저장소 밖 작업 공간의 `before_a45.sql`, 증거: 같은 DEPLOY.md 2-가)
- [x] 만료 임대 회수 Cron 등록(2-3) — 2026-12-23 첫 실행 `succeeded` (증거: `ops/2026-12-23-pg-cron/DEPLOY.md`)
- [ ] 읽기 예약 Cron 등록(2-9) — 관제의 예약 기능을 쓸 때
- [ ] 실제 휴대폰에서 홈 → 승인 → 대화 왕복, 홈 화면에 추가, 키보드가 입력칸을 가리지 않는지
- [ ] 실제 AI가 올린 질문 1건에 `/approvals`에서 답하고 AI가 `approval_status`로 받는지
- [ ] 저장소 공개 여부 결정

## A47 — 함수 search_path 정리 (D-108)

- [x] 함수 145개의 설정만 바뀌고 두 번 실행·원복이 정확하다 — INTEGRATION `a47SearchPath.test.ts`
- [x] 운영 적용 전 `precheck.sql` 0행 확인 (확인 날짜: 2026-12-23, 증거: `ops/2026-12-23-a47/DEPLOY.md` 3절)
- [x] 운영 적용과 확인 — RUNBOOK 2-10 (적용 날짜: 2026-12-23, 증거: 같은 DEPLOY.md 4·5절)

## A48 — 거절한 업무만 멈추기 (D-109)

- [x] 거절 뒤 같은 AI가 다음 업무를 받고, 거절한 업무는 멈춘 채 남는다 — INTEGRATION `migrations.test.ts`
- [ ] 운영 적용과 확인 — RUNBOOK 2-11 (적용 날짜: )

## 정식 릴리스 게이트

- [ ] P0~P8 완료, `docs/TRACEABILITY.md` D01~D30 전 행에 증거
- [ ] 필수 UNIT·INTEGRATION·E2E 통과 (skip 없음)
- [ ] 보안·중복·데이터 손실 치명 결함 0
- [ ] 실측된 자동 바인딩 목록 확보
- [ ] 무료 정책과 실제 사용량 검토, 유료 전환 0
- [ ] 백업 복원 성공
- [ ] 7일 관찰(예약 횟수·성공률·실패 원인·중복) 기록
- [ ] 미지원 앱이 `BLOCKED`/`UNSUPPORTED`로 명시되고 자동 경로로 집계되지 않음
- [ ] **사용자 승인** (승인일: ____ / 승인자: ____)

## 테스트 시나리오 체크(T01~T30)

- [ ] T01 동시 선점·부하 (활성 임대 1개, 중복 결과 0)
- [ ] T02 quota group 동시 요청
- [ ] T03 제출 재시도 멱등
- [ ] T04 임대 만료·늦은 결과
- [ ] T05 외부 게시 후 연결 끊김(EFFECT_UNKNOWN)
- [ ] T06 승인 변경·만료·다른 payload
- [ ] T07 한도 unknown/confirmed/reset
- [ ] T08 로그인 실패·앱 미접속
- [ ] T09 신규 주제 PLAN→DAG→보고
- [ ] T10 순환 의존·깊이·총량 초과
- [ ] T11 기획자 미가용
- [ ] T12 검증자 분리·이견
- [ ] T13 상충·만료 기억
- [ ] T14 IDOR/RLS/권한 상승
- [ ] T15 프롬프트 인젝션·악성 HTML
- [ ] T16 EOS·신규 앱
- [ ] T17 DB/네트워크 장애
- [ ] T18 Cron 중복 tick·놓친 일정
- [x] T19 무료 한도 근접·요금 변경 — INTEGRATION(P7 resource budget). 운영 사용량 확인은 미실시
- [x] T20 암호화 backup→격리 복원 — INTEGRATION + 로컬 CLI. 실데이터 복원은 미실시
- [ ] T21 실제 앱 예약→로그인→claim→submit
- [ ] T22 저성능 앱 텍스트 폼·연속 처리
- [ ] T23 UI 전체 메뉴·모바일·빈/오류 — UNIT(MOCK) `uiPages`·`adminPages`·`adminShell` 통과. D-074 모바일 홈·대화 흐름은 로컬 Chromium·WebKit의 관리자 fixture로 확인. 공개 라우트 가로 넘침은 Chromium 9개 해상도에서 확인. 실기기에서 큰 글자와 소프트 키보드를 켜고 업무 요청·상세 닫기·하단 탭을 확인할 것.
- [ ] D-080 회의실 — 관리자 계정에서 실제 등록 인력과 선점·준비 상태 업무를 대조하고 휴대폰에서 좌석 선택·복귀를 확인한다.
- [ ] D-080 앱 아이콘 — 앱·바인딩 화면의 등록 앱과 회의실 좌석·상세의 아이콘을 대조한다. 여러 계정이 같은 앱을 쓰는 인력과 등록 앱이 없는 인력도 확인한다.
- [ ] D-081 모바일 가독성 — 실제 휴대폰에서 긴 제목·URL이 있는 대화를 열고 본문 읽기, 답장 열기·접기, 키보드 표시를 확인한다. 인력 상세·설정의 비밀번호 폼에서 저장 버튼과 입력 포커스의 간격을 확인한다.
- [ ] T24 긴급 정지·권한 회수
- [x] T25 코드 변경·PR·CI·원복 — PR·CI·게이트 기록 INTEGRATION·UNIT. 실제 배포·원복 실행은 미실시
- [x] T26 기존 업무 전환 — P8 INTEGRATION 25건·UNIT 16건·CLI. 실제 event-entries 전환은 미실시
- [ ] T27 알림 중복·브리핑·관측 지연
- [ ] T28 지표·학습·자기 개선
- [ ] T29 보안·백업·배정 정책 변경 권한
- [x] T30 D01~D30 전체 회귀 — 추적표 30행 완성·전체 375건 통과(INTEGRATION 190·UNIT/MOCK 185). REAL-APP 0건은 추적표에 미완으로 표시

## 배포 직전 5분 점검

- [ ] `npm ci && npm run lint && npm run typecheck && npm run test && npm run build` 로컬 통과
- [ ] CI green, PR 리뷰 완료
- [ ] `.env`·`dist/`에 비밀 문자열 없음
- [ ] 배포 대상 URL과 Supabase ref가 의도한 것
- [ ] 롤백 대상(직전 배포) 확인
- [ ] 사용자에게 배포 사실·주소·중지 방법 보고

- [ ] A01(#10): PLAN HTML 입력→DAG 제출, 유형별 서버 제출 경계, metadata 저장, 실제 브라우저 검증 및 운영 migration 적용.

- [ ] A03(#12): canonical 업무 목표·선행 결과·관련 기억의 실제 웹 표시 및 권한/용량 확인; workspace/project 범위 확장 전 A07 권한 경계 확인.

- [ ] A02(#11): 실제 PostgreSQL 다중 연결 11/100 요청, capability·quota group·account 동시 제한 및 서버 next claim 실측. 초기 점수는 미측정 중립값 사용, A06 이후 성과 환류 검증.
