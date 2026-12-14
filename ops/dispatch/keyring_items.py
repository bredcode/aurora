"""키링(정제) 일감 payload 에 넣을 응모 건 정규화 (A31).

부이(vooy-collect)가 `v1_submit_task_result` 로 낸 보고서의 `body.items` 에는
응모 건 원문(제목·링크·마감일·주최·경품·조건·로그인 필요)이 이미 들어 있다.
디스패처(`dispatch_recurring.py`)가 키링 슬롯을 만들 때 직전 부이 슬롯들의
최근 성공 보고서에서 그 items 를 모아 키링 일감 `payload.items` 로 옮긴다.

원칙
- 보고서에 없는 필드는 null(목록형은 [])로 두고 추측해 채우지 않는다.
- 같은 응모 건이 슬롯마다 반복 보고되므로 (링크·제목·주최·마감) 지문으로 중복을 제거한다.
  링크만으로 접으면 `freeticket.co.kr/c/giftcard/` 같은 집계 목록 URL 하나에
  서로 다른 이벤트 여러 건이 실려 있어 실제 건이 사라진다(2026-12-14 실측 21건 → 13건).
- 보고서 형식이 바뀌거나 깨져도 예외로 디스패처를 멈추지 않고 빈 배열로 떨어진다.
"""
from __future__ import annotations

import json

VOOY_SLOT = "vooy"

# 직전 부이 슬롯을 몇 시간까지 거슬러 볼지(키링은 1시간 간격, 부이는 15분 간격).
VOOY_WINDOW_HOURS = 6
# 한 번에 읽을 최근 부이 보고서 최대 건수(6시간 × 4건 = 24건이 상한 근처).
VOOY_REPORT_LIMIT = 40
# 성공으로 보는 보고 상태.
VOOY_REPORT_STATUSES = ("submitted", "verified")

# payload.items 상한과 필드 길이 상한(넘으면 잘라내고 truncated=true).
MAX_ITEMS = 60
# items 직렬화 바이트 예산. tasks_payload_check(pg_column_size(payload) <= 131072)을
# 넘으면 INSERT 자체가 거부되어 같은 트랜잭션의 다른 슬롯까지 롤백되므로,
# 아이템 합계를 미리 96KB 로 끊고 나머지는 truncated=true 로 남긴다.
MAX_ITEMS_BYTES = 96000
FIELD_LIMITS = {
    "title": 200,
    "url": 500,
    "deadline": 64,
    "host": 100,
    "prize": 300,
}
MAX_CONDITIONS = 8
CONDITION_LIMIT = 300

# 보고서 원본 키 이름 → 정규화 필드. 앞에서부터 처음 값이 있는 키를 쓴다.
RAW_KEYS = {
    "title": ("title", "name"),
    "url": ("url", "link", "href"),
    "deadline": ("deadline", "due", "dueDate", "due_at", "endDate"),
    "host": ("host", "owner", "organizer", "organization"),
    "prize": ("prize", "reward", "gift"),
    "conditions": ("conditions", "condition", "requirements", "requirement"),
    "loginRequired": ("loginRequired", "login_required", "requires_login", "requiresLogin"),
}


def _text(value, limit):
    """문자열 필드 정규화 → (값 또는 None, 잘림 여부)."""
    if value is None or isinstance(value, bool):
        return None, False
    if isinstance(value, (int, float)):
        value = str(value)
    if not isinstance(value, str):
        return None, False
    text = " ".join(value.split())
    if not text:
        return None, False
    if len(text) > limit:
        return text[:limit], True
    return text, False


def _flag(value):
    """로그인 필요 여부. 명시된 bool(또는 'true'/'false' 문자열)만 받고 나머지는 None."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered == "true":
            return True
        if lowered == "false":
            return False
    return None


def _conditions(value):
    """조건 목록. 문자열 1건은 1원소 목록으로, 목록은 문자열만 남긴다(추측·분해 없음)."""
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return [], False
    out, clipped = [], False
    for entry in value:
        text, cut = _text(entry, CONDITION_LIMIT)
        clipped = clipped or cut
        if text:
            out.append(text)
    if len(out) > MAX_CONDITIONS:
        out, clipped = out[:MAX_CONDITIONS], True
    return out, clipped


def _pick(raw, field):
    for key in RAW_KEYS[field]:
        if key in raw and raw[key] is not None:
            return raw[key]
    return None


def normalize_item(raw, source_slot):
    """보고서 items 의 한 건 → payload items 스키마 1건. 쓸 수 없으면 (None, False)."""
    if not isinstance(raw, dict):
        return None, False
    clipped = False
    item = {"title": None, "url": None, "deadline": None, "host": None,
            "prize": None, "conditions": [], "loginRequired": None,
            "sourceSlot": source_slot}
    for field in ("title", "url", "deadline", "host", "prize"):
        item[field], cut = _text(_pick(raw, field), FIELD_LIMITS[field])
        clipped = clipped or cut
    item["loginRequired"] = _flag(_pick(raw, "loginRequired"))
    item["conditions"], cut = _conditions(_pick(raw, "conditions"))
    clipped = clipped or cut
    if item["title"] is None and item["url"] is None:
        # 제목도 링크도 없으면 정제 대상으로 쓸 수 없다(추측해 만들지 않는다).
        return None, False
    return item, clipped


def _fingerprint(item):
    """응모 건 지문 — 같은 건이 슬롯마다 반복 보고되는 것을 하나로 모은다."""
    url = item.get("url") or ""
    title = (item.get("title") or "").casefold()
    host = (item.get("host") or "").casefold()
    deadline = item.get("deadline") or ""
    return "\x01".join((url, title, host, deadline))


def _item_bytes(item):
    """저장될 때의 대략적인 크기(UTF-8 직렬화 바이트)."""
    return len(json.dumps(item, ensure_ascii=False, separators=(",", ":")).encode())


def _raw_items(body):
    """보고서 body → items 원본 목록. 형식이 다르면 빈 목록(예외 없음)."""
    if not isinstance(body, dict):
        return []
    items = body.get("items")
    if not isinstance(items, list):
        # 일부 보고서는 본문 텍스트만 낸다({body: "...", schema, ...}) — items 없음.
        nested = body.get("body")
        items = nested.get("items") if isinstance(nested, dict) else None
    if not isinstance(items, list):
        return []
    return [it for it in items if isinstance(it, dict)]


def build_payload(reports):
    """(source_slot, body) 목록(최신 슬롯 먼저) → payload 조각.

    반환: {"items": [...], "truncated": bool, "itemsCollected": int}
    """
    items, seen, clipped = [], set(), False
    for report in reports or []:
        try:
            source_slot, body = report
        except (TypeError, ValueError):
            continue
        for raw in _raw_items(body):
            item, cut = normalize_item(raw, source_slot)
            if item is None:
                continue
            clipped = clipped or cut
            fingerprint = _fingerprint(item)
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            items.append(item)
    collected = len(items)
    kept, used = [], 0
    for item in items[:MAX_ITEMS]:
        size = _item_bytes(item)
        if used + size > MAX_ITEMS_BYTES:
            # 바이트 예산을 넘기면 남은 건은 싣지 않는다(INSERT 거부로 다른 슬롯까지 롤백되는 것을 막는다).
            break
        kept.append(item)
        used += size
    truncated = len(kept) < collected or clipped
    return {"items": kept, "truncated": truncated, "itemsCollected": collected, "itemsBytes": used}


def reports_sql(at, *, hours=VOOY_WINDOW_HOURS, limit=VOOY_REPORT_LIMIT):
    """`at` 시각 직전 hours 시간 안에 도래한 부이 슬롯들의 **슬롯당 최신** 성공 보고서.

    같은 슬롯이 재제출되면 예전 보고서도 `submitted` 로 남을 수 있어(재작성 경로),
    슬롯당 가장 새 보고서 하나만 고른다 — 지난 수집분이 되살아나지 않도록.
    관리자 전용(`restrictedToAdmin`) 보고서·일감은 정제 담당(에이전트)에게 넘기지 않는다.
    """
    from aurora_common import lit  # 순환 import 를 피하려고 함수 안에서 가져온다.

    statuses = ", ".join(lit(s) for s in VOOY_REPORT_STATUSES)
    at_lit = lit(at.isoformat())
    return (
        "with recent as (\n"
        "  select t.id as task_id, t.effect_key, t.due_at, r.id as report_id, r.created_at, r.body\n"
        "  from app_private.reports r\n"
        "  join app_private.tasks t on t.id = r.task_id\n"
        f"  where t.payload->>'slot' = {lit(VOOY_SLOT)}\n"
        f"    and t.due_at > {at_lit}::timestamptz - interval '{int(hours)} hours'\n"
        f"    and t.due_at <= {at_lit}::timestamptz\n"
        f"    and r.status in ({statuses})\n"
        "    and jsonb_typeof(r.body) = 'object'\n"
        "    and not app_private.restricted_to_admin(t.payload)\n"
        "    and not app_private.restricted_to_admin(r.body)\n"
        "), latest as (\n"
        "  select distinct on (task_id) * from recent order by task_id, created_at desc, report_id\n"
        ")\n"
        "select effect_key, report_id as id, body from latest\n"
        "order by due_at desc, created_at desc, report_id\n"
        f"limit {int(limit)};"
    )


def keyring_payload(at, sql_fn, *, hours=VOOY_WINDOW_HOURS, limit=VOOY_REPORT_LIMIT):
    """키링 슬롯 payload 조각. DB·형식 오류는 빈 배열로 안전하게 떨어진다."""
    try:
        rows = sql_fn(reports_sql(at, hours=hours, limit=limit))
    except Exception as exc:  # DB 오류(토큰·네트워크·타임아웃) → 일감은 만들되 정제 대상 없음
        return {"items": [], "truncated": False, "itemsCollected": 0, "itemsBytes": 0,
                "reports": 0, "error": type(exc).__name__}
    reports = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        reports.append((row.get("effect_key") or f"{VOOY_SLOT}:unknown", row.get("body")))
    result = build_payload(reports)
    result["reports"] = len(reports)
    return result


def objective_note(summary):
    """payload 를 만든 결과를 키링 일감 objective 뒤에 붙일 한 줄."""
    if not isinstance(summary, dict):
        return "이번 슬롯 수집분 없음 — 부이 보고서를 읽지 못해 직전 부이 보고서 `body.items` 로 폴백해 정제한다."
    count = len(summary.get("items") or [])
    reports = summary.get("reports") or 0
    if count:
        note = (f"이번 슬롯 정제 대상 {count}건(payload.items, 직전 {VOOY_WINDOW_HOURS}시간 부이 보고서 "
                f"{reports}건에서 중복 제거)")
        if summary.get("truncated"):
            note += f", 상한 {MAX_ITEMS}건·필드 길이 초과분 잘림(truncated=true)"
        return note + "."
    if summary.get("error"):
        return (f"이번 슬롯 수집분 없음 — 부이 보고서 조회 실패({summary['error']})로 payload.items 가 비었다. "
                "직전 부이 보고서 `body.items` 로 폴백해 정제한다.")
    return (f"이번 슬롯 수집분 없음 — 직전 {VOOY_WINDOW_HOURS}시간 부이 보고서 {reports}건의 items 가 0건이라 "
            "payload.items 가 빈 배열이다. 직전 부이 보고서 `body.items` 로 폴백해 정제한다.")
