# ops/dispatch — AURORA 정기 일감 디스패처 (A31)

정기 슬롯 일감을 `app_private.tasks` 에 넣는 운영 스크립트입니다. 실제 운영 경로는 저장소 밖
`work/aurora-seed/` 이고(스케줄 실행 `scheduled-actions/🔄-aurora-정기-일감-생성`), 여기 있는 사본은
리뷰·추적용입니다. 두 사본의 내용은 같은 커밋에서 동기화합니다.

| 파일 | 역할 |
| --- | --- |
| `dispatch_recurring.py` | 슬롯 정의·도래 판정·INSERT. `--dry-run`·`--apply`·`--show-payload` |
| `keyring_items.py` | 부이 수집 보고서(`app_private.reports.body.items`) → 키링 일감 `payload.items` 정규화 |
| `aurora_common.py` | Management API SQL 도우미·14대 계정 바인딩 |
| `test_keyring_items.py` | `keyring_items` 단위 테스트 (stdlib unittest) |
| `pr_review_release.py` | 의존 일감 자동 해제 후보 선택(패턴별 쿼터·기아 방지)·해제 SQL·패턴별 로그 |
| `test_pr_review_release.py` | 기아 재현·회귀 테스트 (stdlib unittest) |

## A31 — 키링 일감 payload.items

키링(정제) 슬롯 일감을 만들 때, 직전 6시간 안에 도래한 부이(vooy) 슬롯의 최근 성공 보고서
(`r.status in ('submitted','verified')`, 최대 40건)의 `body.items` 를 모아 정규화·중복 제거 후
`payload.items` 에 싣습니다.

- 아이템 스키마: `{title, url, deadline, host, prize, conditions[], loginRequired, sourceSlot}`
  — 보고서에 없는 필드는 `null`(목록형은 `[]`)이고 추측해 채우지 않습니다.
- 중복 지문은 **링크만이 아니라 (링크·제목·주최·마감)** 입니다. `freeticket.co.kr/c/giftcard/`,
  `hongbotong.co.kr/...` 같은 집계 목록 URL 하나에 서로 다른 이벤트가 여러 건 실려 있어
  링크로만 접으면 실제 건이 사라집니다(2026-12-14 실측 21건 → 13건).
- 0건이면 `items: []` + `truncated: false` 를 넣고 objective 에 "이번 슬롯 수집분 없음"을 적습니다
  (키 누락과 빈 배열을 구분).
- 상한: items 60건 · title 200 · url 500 · deadline 64 · host 100 · prize 300자 · conditions 8건×300자.
  넘치면 잘라내고 `truncated: true`.
- 보고서 형식이 바뀌거나(items 없는 텍스트 보고서) DB 조회가 실패하면 빈 배열로 안전하게 떨어지고
  디스패처는 멈추지 않습니다.

소비 경로: `payload.items` 는 수령 응답(`v1_claim_task` → `data.task.payload.items`)으로 옵니다.
`v1_get_task_context` 는 payload 를 반환하지 않습니다. 경량 폴링 피드(`v1_agent_feed`, A29)에도
items 는 실리지 않습니다. 비어 있으면 직전 부이 보고서 `body.items` 로 폴백합니다.

## A35 — 프리지아(`@invia_official`) 발행 슬롯·가드레일 (D-096)

디스패처가 만드는 프리지아(sia) 일감은 **답글 3슬롯(10:30·13:30·19:30) + 정규 피드 1슬롯(20:00)** 입니다.
2026-12-15 확정된 발행 전략이며, `slots_for_day()` 의 sia 슬롯 목록과 `_sia_items()` 의 acceptance·constraints
문구가 그대로 규칙입니다. 16:30은 정규에서 뺐고(예비 교체 후보), 07:30·22:30은 쓰지 않습니다.

- 가드레일: **24시간 쓰기 합산(답글+피드+링크 타래) 8건 이내**, **같은 60분 안 2건 초과 금지·최소 5분 간격**
  (2026-11-22 다건·단간격 게시로 19시간 업로드 제한 이력). 플랫폼 한도는 제약이 아닙니다.
- 공급 부족: 회차당 최대 1건, 적격 후보가 없으면 **그 회차는 건너뜁니다(0건이 정상).** 기준 완화·시간대 억지 이동 금지.
- 링크 타래: 정규 0건, 필요할 때만 1건. 정규 피드 상한 2건/일 유지.
- 성과 판정은 답글별 T+24시간 조회·프로필 방문(Keep/Kill 지표는 `docs/RUNBOOK.md` 6-2).

슬롯 검증(기대값 4건 — 답글 3 + 피드 1):

```
python3 -c "import datetime, dispatch_recurring as dr; items=dr.slots_for_day(datetime.datetime(2026,12,15)); sia=[i for i in items if i.get('assignee')=='sia']; print(len(sia)); [print(i['title']) for i in sia]"
```

운영 사본(`work/aurora-seed/dispatch_recurring.py`)과 이 사본은 같은 커밋에서 동기화합니다 —
스케줄 실행(`scheduled-actions/🔄-aurora-정기-일감-생성`)은 운영 사본만 import 하므로, 여기만 고치면 운영에는
반영되지 않습니다.

## A38 — 민희진(`@invia_film`) 스레드·인스타 홍보 4슬롯 (D-098)

민희진(mhj)이 `@invia_film` 계정으로 하는 홍보는 **답글 3슬롯(11:30·16:00·21:00) + 피드 1슬롯(18:30)** 입니다.
슬롯 시각은 `slots_for_day()` 의 `("11:30", "16:00", "18:30", "21:00")` 루프가, 일감 문구는 `_mhj_sns_items()` 의
acceptance·constraints 가 원본입니다. 같은 mhj 의 릴스 제작 3슬롯(12:00·15:00·17:00, `_invia_reels()`)은 그대로 둡니다.

| 슬롯 | 키 | 일감 | 하는 일 |
| --- | --- | --- | --- |
| 11:30·16:00·21:00 | `mhj-reply` | `[정기·민희진] @invia_film 스레드 답글 발행` | 비웨딩 모임·파티·기념일 글에 감성 계정 톤 답글 1건(후보 없으면 0건 정상) — A41
| 18:30 | `mhj-feed` | `[정기·민희진] @invia_film 스레드·인스타 피드 발행` | 그날 만든 invia 릴스가 있으면 스레드+인스타 게시, 없으면 감성 숏피드 1건 |

- **게시 담당 분리**: 12:00·15:00·17:00 릴스 슬롯은 **제작·드라이브 저장만** 하고(프롬프트·영상·제목에 실제 이름 금지),
  SNS 게시는 18:30 피드 슬롯이 맡습니다. 예전 문구("SNS 게시는 프리지아 담당")는 실제 운영과 달라 이번에 고쳤습니다.
- **프리지아와 겹치지 않게**: `@invia_official`(sia)이 이미 답글을 단 원글·계정은 제외하고, 채널은 스레드 `@invia_film`,
  톤은 딱딱한 홍보문·안내문·AI 추천체·최상급 표현 없이 감성 계정으로 유지합니다.
- **가드레일은 프리지아와 같은 안전선**: 24시간 쓰기(답글+피드) 합산 8건 이내, 같은 60분 안 2건 초과 금지·최소 5분 간격,
  피드 상한 2건/일. 계정 경고·발행 제한이 뜨면 즉시 중단하고 사용자에게 보고합니다.
- DB·RPC·화면·테스트 코드는 바뀌지 않습니다(마이그레이션 없음). 스케줄 실행은 운영 사본만 import 하므로 다음 도래 슬롯부터 적용됩니다.

슬롯 검증(기대값 — mhj 7건: 답글 3 + 피드 1 + 릴스 제작 3):

```
python3 -c "import datetime, dispatch_recurring as dr; items=dr.slots_for_day(datetime.datetime(2026,12,15)); mhj=[i for i in items if i.get('assignee')=='mhj']; print(len(mhj)); [print(i['at'], i['slot'], i['title']) for i in mhj]"
```

## A41 — 민희진은 비웨딩 모임·파티 카테고리, 한문철 인사이트·P0 기준 참조 (D-101)

민희진(mhj)과 프리지아(sia)가 같은 글 풀에서 겹치지 않도록 발굴 카테고리를 나눴습니다. 슬롯 시각(답글 11:30·16:00·21:00,
피드 18:30, 릴스 12:00·15:00·17:00)은 A38 그대로이고, `_mhj_sns_items()`·`_invia_reels()` 의 acceptance·constraints 문구만 바뀝니다.

| 계정 | 담당 카테고리 |
| --- | --- |
| 프리지아 `@invia_official`(sia) | 결혼·예비부부·모바일 청첩장 중심(결혼 준비·청첩장 고민 글) |
| 민희진 `@invia_film`(mhj) | **비웨딩 모임·파티·기념일·감성 초대장** — ① 연말 홈파티·송년회·크리스마스 모임 준비 ② 돌잔치·백일·생일파티·베이비샤워 ③ 브라이덜샤워·동창회·원데이클래스·소모임·전시/공연 초대 ④ 감성 사진·영상 기록·모임 공지 고민 글 |

- **겹침 제외는 유지**: `@invia_official`(sia)이 이미 답글을 단 원글·계정, `@invia_film` 이 이미 답글한 원글은 계속 제외합니다.
- **한문철(hmc) 연계**: 답글·릴스 acceptance 에 `한문철(hmc)이 정리한 P0 적격 답글 필터링 기준과 최근 스레드·릴스 성과 인사이트(반응 좋은 훅·포맷)를 참고한다` 1줄을 넣었습니다(hmc 는 스레드·검색·Vercel 분석과 일일 회고로 이 기준·인사이트를 계속 갱신, `_hmc_items()`·`_hmc_review()`).
- 후보가 없으면 그 회차는 건너뛰고 0건 정상 보고, 가드레일(24h 8건·60분 2건·최소 5분)은 A38 그대로입니다.
- DB·RPC·화면은 바뀌지 않습니다(마이그레이션 없음). 새 문구를 고정하는 단위 테스트 `test_mhj_items.py`(6건)를 더합니다.
  슬롯 시각·개수도 그대로라 mhj 7건·전체 131건입니다.
- **상태**: INTEGRATION_PASS (DB 변경 없음 · 운영 사본 반영 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

## A42 — 장도연 응모에 유튜브 이벤트 포함 (`@reamc9466`, D-102)

2026-12-16부터 장도연(`jdy`) 정기 회차(매시 10:00~22:00, 13슬롯)는 **유튜브 구독·좋아요·댓글 이벤트도 직접 응모**합니다.
문구는 `_jdy_items()` 의 acceptance·constraints 가, 정제 단계 문구는 `_keyring_items()` 의 constraints 가 원본입니다.

- 개인 계정 **`@reamc9466`**(유튜브)으로만 참여하고, **`@invia_official` 채널은 이벤트 참여에 절대 쓰지 않습니다**(2026-11-25 규칙 유지).
- 유튜브는 "회원가입·로그인 필수" 제외 사유에 해당하지 않습니다 — 사용자 본인 계정으로 참여하는 응모 대상입니다.
  폼 응모는 계속 비로그인만 하고, AI 대리 제출 금지·집 주소 등 수령 정보 필수·유료 구매·기부·본인 경험 인증 건의 기존 선은 그대로입니다.
- 키링(정제) 단계에서도 "로그인 필요"를 이유로 유튜브 건을 떨어뜨리지 않고 그대로 장도연에게 넘깁니다.
- **상태**: INTEGRATION_PASS (DB 변경 없음 · 운영 사본 반영 · 다음 슬롯 생성 뒤 REAL-APP 관찰)

검증(기대값 — jdy 13건 전부에 유튜브·`@reamc9466`·`@invia_official` 문구):

```
python3 -c "import datetime, dispatch_recurring as dr; items=dr._jdy_items(datetime.datetime(2026,12,15),'10:00'); print(len(items)); print(' '.join(items[0]['constraints']))"
```

## 실행

```
python3 dispatch_recurring.py --dry-run                  # 도래 슬롯 미리보기(DB 쓰기 없음)
python3 dispatch_recurring.py --dry-run --at 2026-12-15T10:30:00 --lookback 1 --show-payload
python3 dispatch_recurring.py --apply                    # 실제 INSERT
python3 -m unittest test_keyring_items test_jdy_items test_mhj_items -v   # 단위 테스트 36건
```

`--show-payload` 는 이미 만들어진 슬롯이라도 "지금 만들었다면 들어갔을 payload" 를 그대로 출력합니다
(`payloadBytes` 포함).


## 의존 해제 기아 방지 (2026-12-17)

후보 질의가 `order by created_at asc limit 20` 이라 PR 링크 없는 PR 리뷰 34건이
앞 20칸을 점유해 [정기·잡스] 교차검증 8건이 후보에 들어오지 못했다.
`pr_review_release.py` 는 ① 제목 패턴(pr_review/recurring/other)별 쿼터(8/8/4)를
보장하고 ② 열 수 없는 PR 리뷰(선행 미완 + 부모 보고서에 PR 링크 없음)를 후보
창에서 빼 별도 목록(`missing_link_sql`)으로 보고하며 ③ 패턴별 해제 건수·연속
0건(3회 경고) 로그(`summarize`)를 남기고 ④ 해제 시 선행 보고서 id 를
`payload.dependsOnReports` 로 전달한다. 운영 사본
(`work/aurora-seed/pr_review_release.py`)과 같은 커밋에서 동기화해야 5분 폴링에
반영된다. DB 스키마·트리거는 바꾸지 않는다.
