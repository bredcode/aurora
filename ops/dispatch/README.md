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

## 실행

```
python3 dispatch_recurring.py --dry-run                  # 도래 슬롯 미리보기(DB 쓰기 없음)
python3 dispatch_recurring.py --dry-run --at 2026-12-15T10:30:00 --lookback 1 --show-payload
python3 dispatch_recurring.py --apply                    # 실제 INSERT
python3 -m unittest test_keyring_items -v                # 단위 테스트 18건
```

`--show-payload` 는 이미 만들어진 슬롯이라도 "지금 만들었다면 들어갔을 payload" 를 그대로 출력합니다
(`payloadBytes` 포함).
