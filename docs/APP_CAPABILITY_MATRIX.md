# APP_CAPABILITY_MATRIX — 앱별 실제 연결 실측표 (초안)

> **현재 상태: 전 항목 `not_tested`.** 이 문서는 “무엇을 확인해야 하는지”를 고정한 초안이며, 어떤 앱도 실제 연결이 검증되었다는 뜻이 아닙니다.
> 판정 값은 `verified` · `failed` · `unsupported` · `not_tested` 네 가지뿐입니다. 증거 없이 `verified`로 바꾸지 않습니다.

> P3에서 앱·계정·바인딩 레코드(`entities` kind=app/app_account/binding), lifecycle·availability 분리,
> `/apps` 조회·상태 변경, 실패 코드 관측(`QUOTA_CONFIRMED`→`quota_exhausted_confirmed` 등)까지 **경로**가
> 생겼습니다. 그러나 실제 앱을 등록해 예약→접속→claim→submit을 수행한 적은 없으므로 모든 판정은 여전히
> `not_tested`입니다. 등록 절차는 `supabase/seed/0002_app_bindings.sql.example`, 운영은 RUNBOOK 2-5.

## 외부 AI 실행 방식 (고정)

AURORA는 외부 AI(피클·GPT·Gemini 등)를 **API/MCP/원격 실행 서버로 호출하지 않습니다.**

- 각 AI는 자기 환경에서 **일반 웹사이트처럼** `/login`으로 인증하고 `/agent`에서 업무를 조회(Pull)·가져오기(Claim)·제출(Submit)합니다. 공통 웹 UI 하나로 동작하며, 앱별 전용 어댑터는 개발 필수가 아닙니다.
- 사용량 API·상시 PC·키링 식 원격 제어도 전제로 두지 않습니다. 필요한 순간 상태는 `BLOCKED` / `manual_only`로 기록합니다.
- Playwright는 이 사이트의 E2E 테스트 도구로만 쓰고 외부 앱 제어에 쓰지 않습니다.
- 실제 웹 사용 테스트는 **앱 1개 최소 왕복**부터 하고, 예약·연속 실행 가능 여부는 앱별로 따로 기록합니다.
- **V2는 `disabled` 유지** — 자동 재활성화하지 않습니다.

근거: `docs/DECISIONS.md` D-016, 부트스트랩·smoke 순서는 D-015.

## 범례

| 코드 | 확인 항목 |
|---|---|
| FREE | 공식 무료 이용 정책(공식 URL·확인일·제한·미확인) |
| SCHED | 자체 반복 예약(실제 예약 UI/실행 기록) |
| LOGIN | 운영센터 개별 인증 성공/실패, MFA 필요 여부 |
| SESS | 다음 예약에서 세션 재사용·만료 처리 |
| HTML | HTML 버튼·폼 입력으로 claim→submit |
| TEXT | 짧은/복합 텍스트 지침 수행 |
| MULTI | 서로 다른 저위험 업무 2건 연속 처리 |
| HB | 하트비트·체크포인트 중간 제출 |
| QUOTA | 한도 상태 전달(직접 확인/보고/미확인) |
| CONC | 독립 동시 실행 가능 여부(계정 공유·제공사 정책) |
| EXT | 외부 대상 권한(읽기/작성/미지원, 대상별) |
| FAIL | 앱 장애·종료 시 오류 코드와 재시도·대체 가능 여부 |

## 등록 후보 (확인 필요)

이름·앱·계정 수·역할은 이전 대화에 제안과 추정이 섞여 있습니다. **원본 앱 화면에서 확인한 뒤** 행을 확정합니다(MASTER_SPEC §9.1).

| 인격/앱 후보 | 실행 방식 | FREE | SCHED | LOGIN | SESS | HTML | TEXT | MULTI | HB | QUOTA | CONC | EXT | FAIL |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 이명박 (개인비서·업무 종합보고) | web_pull 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| 김좌진 (인스타 관리·체험단/응모) | web_pull 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| 머스크 (개발·PR) | web_pull 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| 프리지아 (댓글·SNS 반응) | web_pull 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| 한문철 (분석) | web_pull 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| 키링 | manual_only 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| V | manual_only 후보 | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested | not_tested |
| V2 | disabled (자동 재활성화 금지) | — | — | — | — | — | — | — | — | — | — | — | — |

`manual_only` · `unsupported`는 완전 자동 연결 성공으로 집계하지 않습니다.

## P0 게이트

| 항목 | 기준 | 현재 |
|---|---|---|
| P0 smoke 선행 | 최소 Auth + 권한 제한된 테스트 task claim/submit/DB 저장 1건 (후속 PR) | **미착수** |
| 실제 앱 1개 왕복 | 예약 → `/agent` 접속 → claim → submit 2회차, 실행 ID·event·시각 기록 | **미완료** |
| 나머지 앱 | 각 앱 `failed` / `unsupported` / `not_tested`로 명시 | 미착수 |
| 잘못된 성공 표시 | 증거 없는 “연결됨” 0건 | 해당 없음(아직 연결 표시 자체가 없음) |

P0는 위 첫 항목이 실제 증거로 채워질 때까지 닫히지 않습니다.

## 앱 1건 기록 양식

```markdown
### <앱 이름 / 인격 / 계정 label>

- 등록 ID(UUID):            (P1 이후 entities.binding)
- 실행 방식:                web_pull | manual | official_api | authorized_worker
- lifecycle:                candidate | probation | active | reserve | disabled | eos
- quota_group:              (동일 한도를 공유하는 계정 묶음)
- 마지막 확인:              YYYY-MM-DD HH:MM KST

| 코드 | 판정 | 증거(링크/스크린샷 경로/event ID) | 관측 시각 |
|---|---|---|---|
| FREE  | not_tested | | |
| SCHED | not_tested | | |
| LOGIN | not_tested | | |
| SESS  | not_tested | | |
| HTML  | not_tested | | |
| TEXT  | not_tested | | |
| MULTI | not_tested | | |
| HB    | not_tested | | |
| QUOTA | not_tested | | |
| CONC  | not_tested | | |
| EXT   | not_tested | | |
| FAIL  | not_tested | | |

메모(실패 원인, 대체 경로, 사용자 확인 필요 사항):
```

## 증거 규칙

1. **URL 형식 확인 ≠ 내용 확인.** 원문 페이지 열람 성공 여부를 따로 적습니다.
2. 상태 표시는 `관측 시각`이 있어야 합니다. 관측이 오래되면 `stale`.
3. 한도 소진은 명시적 증거가 있을 때만 `quota_exhausted_confirmed`. 응답 없음은 `NO_CONTACT`로 두고 한도 소진으로 단정하지 않습니다.
4. 같은 앱의 다른 계정에 자동으로 같은 기능이 있다고 단정하지 않습니다.
5. 외부 서비스 로그인은 사용자 승인과 허용된 인증 방식만 사용합니다. 비밀번호·쿠키를 프롬프트·로그·스크린샷에 남기지 않습니다.
6. 스크린샷은 `browser/`(48시간 후 정리) 대신 저장소 밖 보관 경로에 두고, 개인정보가 보이면 마스킹합니다.
