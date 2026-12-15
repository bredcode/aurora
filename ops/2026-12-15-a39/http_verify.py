#!/usr/bin/env python3
"""A39 운영 HTTP 검증 — 임시 에이전트/키로 실제 PostgREST 왕복을 확인하고 지운다.

- 읽기 전용 호출(whoami·reports·report)만 쓴다. claim·submit 같은 쓰기를 부르지 않으므로
  `app_private.events`(append-only)에 행이 생기지 않고, 정리에 트리거를 건드릴 필요가 없다.
- 조회 대상은 운영 DB 에 **실제로 있는 키링(kdh·kjj) 정제 보고서**다. 임시 보고서를 만들지 않는다.
- 키 원문은 이 프로세스 메모리에만 있고 화면·파일·로그에 남기지 않는다(output 에도 넣지 않는다).
"""
import json
import os
import sys
import urllib.error
import urllib.request

REF = "qhfkxytjtckkhchelwjl"
MGMT = f"https://api.supabase.com/v1/projects/{REF}/database/query"
API = f"https://{REF}.supabase.co/rest/v1/rpc/v1_agent_api"
PUBLISHABLE = "sb_publishable_BVzlMqRoDfZpcy54BkQrUg_01QhWYJz"
PAT = os.environ["AURORA_SUPABASE_PAT"]

HANDLE = "a39http"
# 운영에 실제로 있는 김두한(kdh) 정제 보고서와 김좌진(kjj) 보고서.
REPORT_KDH = "f373311b-65d0-43f8-8034-686e5b974581"
REPORT_KJJ = "0ae5e427-92b8-4482-a5c2-2109c0a7c896"


def mgmt(sql: str):
    req = urllib.request.Request(
        MGMT,
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {PAT}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode()
        return json.loads(raw) if raw.strip() else []
    except urllib.error.HTTPError as exc:  # pragma: no cover - 운영 오류 확인용
        print("MGMT ERROR", exc.code, exc.read().decode()[:500], file=sys.stderr)
        raise


def call(headers: dict, body: dict):
    """PostgREST rpc 호출. headers 는 apikey 외에 x-api-key 같은 실제 HTTP 헤더."""
    payload = json.dumps(body, ensure_ascii=False).encode()
    req = urllib.request.Request(
        API,
        data=payload,
        headers={"apikey": PUBLISHABLE, "Content-Type": "application/json", **headers},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode()
            return resp.status, len(raw), json.loads(raw)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode()
        try:
            return exc.code, len(raw), json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, len(raw), {"raw": raw[:300]}


def brief(res):
    status, size, body = res
    data = body.get("data") or {}
    return {"http": status, "bytes": size, "ok": body.get("ok"), "code": body.get("code")}


def main() -> int:
    out: dict = {}

    # 이전 실행이 남긴 같은 handle 정리(없으면 그대로).
    mgmt(
        "do $$ declare v uuid; begin"
        f"  select id into v from app_private.entities where handle = '{HANDLE}';"
        "  if v is not null then"
        "    delete from app_private.agent_api_keys where agent_id = v;"
        "    delete from app_private.entities where id = v;"
        "  end if; end $$;"
    )

    created = mgmt(
        "with e as ("
        "  insert into app_private.entities (role, kind, name, handle, meta)"
        f"  values ('agent','agent','A39 HTTP 검증','{HANDLE}','{{\"capabilities\":[\"execute\"]}}'::jsonb)"
        "  returning id"
        ") select e.id::text as id, app_private.issue_agent_key(e.id,'a39-http-verify') as key from e"
    )
    entity_id = created[0]["id"]
    key = created[0]["key"]

    wrong_key = "aur_live_" + "0" * 64
    responses: list = []

    try:
        # 1) 헤더만 — reports (기본 = 전체 목록, 실제 키링 보고서 포함)
        res = call({"x-api-key": key}, {"p_action": "reports"})
        responses.append(res)
        data = res[2].get("data") or {}
        items = data.get("reports") or []
        out["header_reports"] = {
            **brief(res),
            "total": data.get("total"),
            "count": data.get("count"),
            "limit": data.get("limit"),
            "next_offset": data.get("nextOffset"),
            "first_id": (items[0] or {}).get("id") if items else None,
            "list_item_has_body": "body" in (items[0] or {}) if items else None,
            "filters": data.get("filters"),
        }

        # 2) 헤더만 — reports 필터(kind=result, limit 2) + query
        res = call({"x-api-key": key}, {"p_action": "reports", "p_args": {"kind": "result", "limit": 2}})
        responses.append(res)
        data = res[2].get("data") or {}
        out["header_reports_kind"] = {
            **brief(res),
            "count": data.get("count"),
            "total": data.get("total"),
            "all_result": all((r or {}).get("kind") == "result" for r in (data.get("reports") or [])),
        }

        res = call({"x-api-key": key}, {"p_action": "reports", "p_args": {"query": "키링", "limit": 3}})
        responses.append(res)
        out["header_reports_query_keyring"] = {
            **brief(res),
            "count": (res[2].get("data") or {}).get("count"),
            "total": (res[2].get("data") or {}).get("total"),
        }

        # 3) 헤더만 — report 단건(김두한 실제 정제 보고서, 전문 포함)
        res = call({"x-api-key": key}, {"p_action": "report", "p_args": {"reportId": REPORT_KDH}})
        responses.append(res)
        data = res[2].get("data") or {}
        report = data.get("report") or {}
        out["header_report_kdh"] = {
            **brief(res),
            "id": report.get("id"),
            "kind": report.get("kind"),
            "status": report.get("status"),
            "summary_len": len(report.get("summary") or ""),
            "body_keys": sorted((report.get("body") or {}).keys()),
            "body_text_len": len((report.get("body") or {}).get("body") or (report.get("body") or {}).get("text") or ""),
            "evidence_count": len(report.get("evidence") or []),
            "metadata_keys": sorted((report.get("metadata") or {}).keys()),
            "has_task_detail": data.get("taskDetail") is not None,
            "revisions": len(data.get("revisions") or []),
        }

        # 4) 헤더만 — report 단건(김좌진), snake_case 별칭
        res = call({"x-api-key": key}, {"p_action": "report", "p_args": {"report_id": REPORT_KJJ}})
        responses.append(res)
        out["header_report_kjj_snake"] = {
            **brief(res),
            "id": ((res[2].get("data") or {}).get("report") or {}).get("id"),
        }

        # 5) 본문 키 회귀(A30) — 같은 응답인지 비교
        body_res = call({}, {"p_api_key": key, "p_action": "reports"})
        responses.append(body_res)
        out["body_key_reports"] = brief(body_res)
        out["body_and_header_reports_equal"] = (
            (body_res[2].get("data") or {}).get("total") == out["header_reports"]["total"]
            and [r.get("id") for r in ((body_res[2].get("data") or {}).get("reports") or [])]
            == [r.get("id") for r in (items or [])]
        )

        # 6) 인자 검증 · 거절
        cases = {
            "missing_report_id": ({"p_action": "report"}, "VALIDATION_ERROR"),
            "bad_report_id": ({"p_action": "report", "p_args": {"reportId": "not-a-uuid"}}, "VALIDATION_ERROR"),
            "absent_report": (
                {"p_action": "report", "p_args": {"reportId": "a3900000-0000-4000-8000-0000000000ff"}},
                "NOT_FOUND",
            ),
            "bad_from": ({"p_action": "reports", "p_args": {"from": "yesterday"}}, "VALIDATION_ERROR"),
            "bad_limit": ({"p_action": "reports", "p_args": {"limit": "many"}}, "VALIDATION_ERROR"),
            "unknown_field": ({"p_action": "reports", "p_args": {"since": "2026-12-01"}}, "VALIDATION_ERROR"),
            "unknown_action": ({"p_action": "reportz"}, "VALIDATION_ERROR"),
        }
        for name, (payload, expected) in cases.items():
            res = call({"x-api-key": key}, payload)
            responses.append(res)
            data = res[2].get("data") or {}
            out[name] = {
                **brief(res),
                "expected": expected,
                "field": data.get("field"),
                "unknown_fields": data.get("unknownFields"),
            }

        # 7) 키 없음 · 틀린 키
        res = call({}, {"p_action": "reports"})
        out["no_key"] = brief(res)
        res = call({"x-api-key": wrong_key}, {"p_action": "reports"})
        out["wrong_header"] = brief(res)

        # 8) 응답에 키가 새지 않는지
        out["key_never_echoed"] = key not in json.dumps(responses, ensure_ascii=False)

        # 9) DB 상태 — last_used_at 갱신 · 이벤트 0건(정리에 트리거가 필요 없다는 증거)
        out["db_state"] = mgmt(
            "select"
            " (select last_used_at is not null from app_private.agent_api_keys"
            f"   where agent_id = '{entity_id}') as key_used,"
            " (select count(*) from app_private.events"
            f"   where actor_entity_id = '{entity_id}')::int as events,"
            " (select count(*) from app_private.reports)::int as reports"
        )[0]
    finally:
        out["cleanup"] = mgmt(
            f"begin; delete from app_private.agent_api_keys where agent_id = '{entity_id}';"
            f" delete from app_private.entities where id = '{entity_id}';"
            " select (select count(*) from app_private.entities"
            f"   where id = '{entity_id}')::int as entities,"
            " (select count(*) from app_private.agent_api_keys"
            f"   where agent_id = '{entity_id}')::int as keys,"
            " (select tgenabled from pg_trigger where tgname = 'events_no_update_delete') as trigger_state,"
            " (select count(*) from app_private.agent_api_keys where revoked_at is null)::int as live_keys,"
            " (select count(*) from app_private.entities)::int as all_entities,"
            " (select count(*) from app_private.tasks)::int as all_tasks,"
            " (select count(*) from app_private.reports)::int as all_reports;"
            " commit;"
        )

    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
