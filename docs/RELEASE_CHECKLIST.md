# RELEASE_CHECKLIST

출시(정식 릴리스) 전 점검표. **체크는 증거가 있을 때만** 합니다. 각 항목 옆에 증거 위치를 적습니다.

> 2026-12-11 현재: P1 마이그레이션·RPC와 `/login`·`/agent` 실연결 코드가 PR로 올라와 있고, UNIT 77건·
> INTEGRATION 19건이 통과합니다. **실제 Supabase 프로젝트에는 SQL을 적용하지 않았습니다**(승인 후 사용자 수행).

## P0 — 실제 연결 확인

> PR #2(`feat/p1-db-and-p0-smoke`)는 P1 DB + P0 화면 실연결입니다. 남은 P0 게이트는 “실제 프로젝트 적용”과
> “실제 앱 1개 왕복”입니다(D-015).

- [x] CI 워크플로가 저장소에 포함되고 같은 HEAD에서 lint·typecheck·test·build green — `main` push 실행 `48747884471` 성공(2026-12-11 08:46Z). PR 실행은 PR 화면 Actions에서 확인 (증거: `gh run list -R bredcode/aurora`)
- [ ] 신규 저장소(`bredcode/aurora`)·무료 Supabase 프로젝트·호스팅 정책 확인 (증거: )
- [ ] 후속 P0 smoke PR: 최소 Auth + 권한 제한된 테스트 task의 claim · submit · DB 저장 1건 — 코드·INTEGRATION은 완료, 실제 프로젝트 저장은 미실행 (PR 번호·실행 ID: )
- [ ] 최소 `/login` 실제 인증 성공 (증거: )
- [ ] `/agent`에서 실제 앱 1개 **예약 → 접속 → claim → submit** 왕복 (실행 ID·시각: )
- [ ] 같은 앱 2회차 실행(연속 처리) 확인 (증거: )
- [ ] 나머지 앱별 `failed` / `unsupported` / `not_tested` 기록 (`docs/APP_CAPABILITY_MATRIX.md`)
- [ ] “연결됨”으로 표시된 항목이 모두 증거를 가짐

## P1 — 기반·보안

- [x] 6개 업무 테이블 마이그레이션(`entities`,`tasks`,`knowledge`,`reports`,`events`,`policies`) — `supabase/migrations/20261211120000_p1_core_schema.sql` (증거: INTEGRATION `relrowsecurity` 검사)
- [x] 인덱스·제약·FK (`idempotency_key` unique는 P2 — 현재 tasks에 해당 컬럼 없음)
- [x] RLS enable, `app_private` 스키마, anon/authenticated 기본 execute 철회 — INTEGRATION: 직접 SELECT/RPC 호출이 `42501`
- [x] SECURITY DEFINER 함수의 `search_path` 고정·schema-qualified — 코드 리뷰 + INTEGRATION 실행
- [ ] 다른 workspace/binding 접근 차단 테스트(T14) — 현재는 테이블 접근 차단·비소유자 제출 차단까지. workspace 스코프는 P2
- [ ] 프롬프트 인젝션·XSS 테스트(T15)
- [x] 마이그레이션 테스트가 CI에서 재현 가능 — `tests/integration/migrations.test.ts`가 `npm run test`에 포함(PGlite)
- [ ] 실제 Supabase 프로젝트에 마이그레이션 적용(승인 후 사용자) 및 적용 후 재확인

## P2 — 실행 코어

- [ ] 상태 전이 서버 강제(UI 임의 status 금지)
- [ ] `v1_claim_task` 원자적 선점(`FOR UPDATE SKIP LOCKED`)·재접속
- [ ] 임대·하트비트·체크포인트·만료 회수
- [ ] 멱등 제출(같은 request → 결과 1건)
- [ ] quota group 동시 실행 제한
- [ ] `prepare_effect`/`commit_effect_receipt` 중복 외부 행동 방지
- [ ] 긴급 정지(`v1_emergency_stop`)
- [ ] T01~T08, T10, T17, T18 통과

## P3 — AI 워커 UI·연결

- [ ] `/agent`가 실제 RPC에 연결됨(가짜 성공 표시 없음) — 코드·MOCK 7건 완료, 실제 프로젝트 적용 전이라 미완료
- [x] 접근성: 모든 버튼 고유 이름, 모든 입력 label, 키보드만으로 완결 — `agentFlow`·`pages` 테스트(로컬)
- [x] JSON 미지원 앱용 최소 폼(제목·내용·URL·날짜·미확인·상태)
- [ ] 새로고침 시 기존 임대 복원 — `v1_claim_task` 재접속은 서버에 있으나 화면 복원은 P3
- [ ] 앱별 예약 실측(T21·T22) 및 반복 지침 배포
- [ ] 미지원 앱은 `manual_only`/`unsupported`로 표시

## P4 — 기획·협업·검증

- [ ] 자유 텍스트 → PLAN → DAG → 실행 → 검증 → SYNTHESIZE
- [ ] 순환·깊이·예산 초과 시 원자적 실패(T10)
- [ ] 검증자 분리(작성자≠검증자, 가능한 다른 모델/제공사)
- [ ] 반론·정정 보존, `DISPUTED` 처리
- [ ] 기획자 부재 시 대기 표시(T11)

## P5 — 기억·성과·학습

- [ ] 스코프별 기억 검색·권한 필터·입력 예산
- [ ] `truth_state` 구분, 상충 기억 검증 업무
- [ ] 평가 근거·표본·미측정 표시
- [ ] 개선 제안의 버전·검증·원복(T28)
- [ ] 앱 생애주기·EOS 절차(T16)

## P6 — 관리자 전체 UI

- [ ] 15개 메뉴 실제 기능 연결(미동작 버튼 0)
- [ ] 빈/오류/로딩/오프라인 상태
- [ ] 모바일·키보드·스크린리더 기본 통과
- [ ] 검색·페이지네이션, realtime 구독 해제
- [ ] 알림 중복 억제·방해 금지 시간(T27)

## P7 — 무료·복구·자율 개발

- [ ] DB 용량·egress·함수·CI·빌드 사용량 추적
- [ ] 보호 모드 임계(90%) 동작
- [ ] 암호화 백업 실제 생성·checksum
- [ ] 분리 환경 복원 성공(권한·상태·예약 중복 없음) (T20)
- [ ] 배포·롤백 절차 실제 시험(T25)
- [ ] 실제 연결 안전성(외부 효과 중복 0)

## P8 — 이관·정식 출시

- [ ] 기존 지침·일정·보고·성과 읽기 전용 수집
- [ ] shadow run 비교 및 업무별 전환 승인
- [ ] SNS·응모 양쪽 동시 활성화 0건(T26)
- [ ] `event-entries` 이관 후 중복 실행 0
- [ ] D01~D30 추적표 완료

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
- [ ] T19 무료 한도 근접·요금 변경
- [ ] T20 암호화 백업→격리 복원
- [ ] T21 실제 앱 예약→로그인→claim→submit
- [ ] T22 저성능 앱 텍스트 폼·연속 처리
- [ ] T23 UI 전체 메뉴·모바일·빈/오류
- [ ] T24 긴급 정지·권한 회수
- [ ] T25 코드 변경·PR·CI·원복
- [ ] T26 기존 업무 전환
- [ ] T27 알림 중복·브리핑·관측 지연
- [ ] T28 지표·학습·자기 개선
- [ ] T29 보안·백업·배정 정책 변경 권한
- [ ] T30 D01~D30 전체 회귀

## 배포 직전 5분 점검

- [ ] `npm ci && npm run lint && npm run typecheck && npm run test && npm run build` 로컬 통과
- [ ] CI green, PR 리뷰 완료
- [ ] `.env`·`dist/`에 비밀 문자열 없음
- [ ] 배포 대상 URL과 Supabase ref가 의도한 것
- [ ] 롤백 대상(직전 배포) 확인
- [ ] 사용자에게 배포 사실·주소·중지 방법 보고
