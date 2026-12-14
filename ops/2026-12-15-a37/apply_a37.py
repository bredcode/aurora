#!/usr/bin/env python3
"""A37 운영 DB 적용 — 1) 적용 전 스냅샷 2) 마이그레이션 적용 3) 스키마 리로드 4) 적용 후 객체 확인."""
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

REF = "qhfkxytjtckkhchelwjl"
MGMT = f"https://api.supabase.com/v1/projects/{REF}/database/query"
PAT = os.environ["AURORA_SUPABASE_PAT"]
HERE = pathlib.Path(__file__).resolve().parent


def mgmt(sql: str):
    req = urllib.request.Request(
        MGMT,
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {PAT}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode()
        return {"ok": True, "rows": json.loads(raw) if raw.strip() else []}
    except urllib.error.HTTPError as exc:
        return {"ok": False, "status": exc.code, "error": exc.read().decode()[:1200]}


def main() -> int:
    step = sys.argv[1]
    pre_dir = HERE / "pre"
    pre_dir.mkdir(exist_ok=True)

    if step == "snapshot":
        rows = mgmt(
            "select pg_get_functiondef(p.oid) as def, p.proconfig, p.prosecdef, p.pronargs,"
            " p.pronargdefaults, md5(pg_get_functiondef(p.oid)) as md5"
            " from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            " where n.nspname = 'public' and p.proname = 'v1_agent_api'"
        )
        print(json.dumps(rows, ensure_ascii=False)[:4000])
        if rows["ok"] and rows["rows"]:
            for i, row in enumerate(rows["rows"]):
                (pre_dir / f"public.v1_agent_api_before_a37_{i}.sql").write_text(row["def"])
                print("md5", row["md5"], "args", row["pronargs"], "defaults", row["pronargdefaults"])
        helpers = mgmt(
            "select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            " where n.nspname = 'app_private' and p.proname = 'request_header'"
        )
        print("request_header before:", helpers)
        return 0

    if step == "apply":
        sql = pathlib.Path(sys.argv[2]).read_text()
        result = mgmt(sql)
        print("apply:", json.dumps(result, ensure_ascii=False)[:600])
        reload = mgmt("notify pgrst, 'reload schema';")
        print("reload:", json.dumps(reload, ensure_ascii=False)[:300])
        return 0

    if step == "sql":
        sql = pathlib.Path(sys.argv[2]).read_text()
        result = mgmt(sql)
        print(json.dumps(result, ensure_ascii=False, indent=1)[:8000])
        return 0

    if step == "state":
        checks = mgmt(
            "select"
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api')::int as api_signatures,"
            " (select pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_args,"
            " (select pronargdefaults from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_defaults,"
            " (select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_md5,"
            " (select proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_config,"
            " has_function_privilege('anon', 'public.v1_agent_api(text, text, jsonb)', 'execute') as api_anon,"
            " has_function_privilege('authenticated', 'public.v1_agent_api(text, text, jsonb)', 'execute') as api_authed,"
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'app_private' and p.proname = 'request_header')::int as helper_count,"
            " (select prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'app_private' and p.proname = 'request_header') as helper_secdef,"
            " (select proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'app_private' and p.proname = 'request_header') as helper_config,"
            " has_function_privilege('anon', 'app_private.request_header(text)', 'execute') as helper_anon,"
            " has_function_privilege('authenticated', 'app_private.request_header(text)', 'execute') as helper_authed,"
            " (select count(*) from app_private.agent_api_keys where revoked_at is null)::int as live_keys,"
            " (select count(*) from app_private.entities)::int as entities,"
            " (select count(*) from app_private.tasks)::int as tasks,"
            " (select tgenabled from pg_trigger where tgname = 'events_no_update_delete') as events_trigger"
        )
        print(json.dumps(checks, ensure_ascii=False, indent=1))
        return 0

    print("usage: apply_a37.py snapshot|apply <file>|state")
    return 1


if __name__ == "__main__":
    sys.exit(main())
