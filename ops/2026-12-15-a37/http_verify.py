#!/usr/bin/env python3
"""A37 운영 HTTP 검증 — 임시 에이전트/키를 만들어 실제 PostgREST 로 x-api-key 헤더 왕복을 확인하고 지운다.

- 읽기 전용 호출(whoami·feed)만 쓴다. claim·submit 같은 쓰기는 이 스크립트에서 부르지 않으므로
  `app_private.events`(append-only)에 행이 생기지 않고, 정리에 트리거를 건드릴 필요가 없다.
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

HANDLE = "a37http"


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
        f"  values ('agent','agent','A37 HTTP 검증','{HANDLE}','{{\"capabilities\":[\"execute\"]}}'::jsonb)"
        "  returning id"
        ") select e.id::text as id, app_private.issue_agent_key(e.id,'a37-http-verify') as key from e"
    )
    entity_id = created[0]["id"]
    key = created[0]["key"]

    wrong_key = "aur_live_" + "0" * 64

    # 임시 열린 일감 1건(요구 역량 없음) — 헤더 피드가 실제 데이터를 담는지 확인용.
    # 만들었다가 바로 지우며, 수령하지 않으므로 이벤트는 생기지 않는다.
    temp_task = "a3700000-0000-4000-8000-0000000000ff"
    mgmt(
        "insert into app_private.tasks (id, title, kind, status, priority, payload) values "
        f"('{temp_task}','A37 HTTP 헤더 피드 검증(임시)','EXECUTE','open',40,"
        "'{\"objective\":\"A37 x-api-key 헤더 피드 HTTP 검증\"}'::jsonb)"
    )

    try:
        # 1) 헤더만 — whoami
        status, size, who = call({"x-api-key": key}, {"p_action": "whoami"})
        out["header_whoami"] = {
            **brief((status, size, who)),
            "entity_handle": ((who.get("data") or {}).get("entity") or {}).get("handle"),
            "entity_keys": sorted(((who.get("data") or {}).get("entity") or {}).keys()),
        }

        # 2) 헤더만 — feed (폴링 표준 호출)
        status, size, feed = call(
            {"x-api-key": key},
            {"p_action": "feed", "p_args": {"status": "open", "limit": 10}},
        )
        feed_data = feed.get("data") or {}
        out["header_feed"] = {
            **brief((status, size, feed)),
            "count": feed_data.get("count"),
            "has_temp_task": temp_task in [t.get("id") for t in (feed_data.get("tasks") or [])],
            "task_keys": sorted((feed_data.get("tasks") or [{}])[0].keys()) if feed_data.get("tasks") else [],
            "has_payload": "payload" in json.dumps(feed_data, ensure_ascii=False),
        }

        # 3) 본문 키만 (A30 회귀) — 헤더 없음
        status, size, body_who = call({}, {"p_api_key": key, "p_action": "whoami"})
        out["body_whoami"] = {
            **brief((status, size, body_who)),
            "entity_handle": ((body_who.get("data") or {}).get("entity") or {}).get("handle"),
        }

        status, size, body_feed = call(
            {}, {"p_api_key": key, "p_action": "feed", "p_args": {"status": "open", "limit": 10}}
        )
        out["body_feed"] = {**brief((status, size, body_feed)),
                            "count": (body_feed.get("data") or {}).get("count")}

        # 4) 우선순위/거절
        status, size, none = call({}, {"p_action": "whoami"})
        out["no_key"] = brief((status, size, none))

        status, size, wrong = call({"x-api-key": wrong_key}, {"p_action": "whoami"})
        out["wrong_header"] = brief((status, size, wrong))

        status, size, mixed1 = call(
            {"x-api-key": key}, {"p_api_key": wrong_key, "p_action": "whoami"}
        )
        out["body_wrong_header_good"] = brief((status, size, mixed1))

        status, size, mixed2 = call(
            {"x-api-key": wrong_key}, {"p_api_key": key, "p_action": "whoami"}
        )
        out["body_good_header_wrong"] = {**brief((status, size, mixed2)),
                                         "entity_handle": ((mixed2.get("data") or {}).get("entity") or {}).get("handle")}

        status, size, unknown = call({"x-api-key": key}, {"p_action": "poll"})
        out["unknown_action"] = {**brief((status, size, unknown)),
                                 "field": (unknown.get("data") or {}).get("field")}

        # 5) 응답에 키가 새지 않는지
        out["key_never_echoed"] = key not in json.dumps(
            [who, feed, body_who, body_feed, none, wrong, mixed1, mixed2, unknown], ensure_ascii=False
        )

        # 6) DB 상태 — last_used_at 갱신 · 이벤트 0건(정리에 트리거가 필요 없다는 증거)
        state = mgmt(
            "select"
            " (select last_used_at is not null from app_private.agent_api_keys"
            f"   where agent_id = '{entity_id}') as key_used,"
            " (select count(*) from app_private.events"
            f"   where actor_entity_id = '{entity_id}')::int as events,"
            " (select count(*) from app_private.tasks"
            f"   where claimed_by = '{entity_id}')::int as tasks"
        )[0]
        out["db_state"] = state
    finally:
        cleanup = mgmt(
            f"begin; delete from app_private.agent_api_keys where agent_id = '{entity_id}';"
            f" delete from app_private.tasks where id = '{temp_task}';"
            f" delete from app_private.entities where id = '{entity_id}';"
            " select (select count(*) from app_private.entities"
            f"   where id = '{entity_id}')::int as entities,"
            " (select count(*) from app_private.agent_api_keys"
            f"   where agent_id = '{entity_id}')::int as keys,"
            " (select count(*) from app_private.tasks"
            f"   where id = '{temp_task}')::int as temp_tasks,"
            " (select tgenabled from pg_trigger where tgname = 'events_no_update_delete') as trigger_state,"
            " (select count(*) from app_private.agent_api_keys where revoked_at is null)::int as live_keys,"
            " (select count(*) from app_private.entities)::int as all_entities,"
            " (select count(*) from app_private.tasks)::int as all_tasks;"
            " commit;"
        )
        out["cleanup"] = cleanup

    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
