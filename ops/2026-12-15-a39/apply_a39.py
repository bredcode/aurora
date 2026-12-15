#!/usr/bin/env python3
"""A39 운영 DB 적용 — 1) 적용 전 스냅샷 2) 마이그레이션 적용 3) 스키마 리로드 4) 적용 후 객체 확인.

읽기 전용 DDL 만 실행한다. `app_private.events`(append-only) 트리거나 행은 건드리지 않는다.
"""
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
            "select p.proname, pg_get_functiondef(p.oid) as def, p.pronargs,"
            " p.pronargdefaults, md5(pg_get_functiondef(p.oid)) as md5"
            " from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            " where n.nspname = 'public'"
            " and p.proname in ('v1_agent_api','v1_list_reports','v1_get_report')"
            " order by p.proname"
        )
        print(json.dumps(rows, ensure_ascii=False)[:1500])
        if rows["ok"]:
            for row in rows["rows"]:
                (pre_dir / f"public.{row['proname']}_before_a39.sql").write_text(row["def"])
                print(row["proname"], "md5", row["md5"], "args", row["pronargs"], "defaults", row["pronargdefaults"])
        helpers = mgmt(
            "select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            " where n.nspname = 'app_private'"
            " and p.proname in ('list_reports_for','get_report_for','agent_report_action','arg_timestamptz')"
        )
        print("a39 helpers before:", helpers)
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
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'app_private'"
            "   and p.proname in ('list_reports_for','get_report_for','agent_report_action','arg_timestamptz'))::int as helpers,"
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_list_reports')::int as list_signatures,"
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_get_report')::int as detail_signatures,"
            " (select tgenabled from pg_trigger where tgname = 'events_no_update_delete') as events_trigger,"
            " (select count(*) from app_private.agent_api_keys where revoked_at is null)::int as live_keys,"
            " (select count(*) from app_private.entities)::int as entities,"
            " (select count(*) from app_private.tasks)::int as tasks,"
            " (select count(*) from app_private.reports)::int as reports"
        )
        print(json.dumps(checks, ensure_ascii=False, indent=1))
        return 0

    print("usage: apply_a39.py snapshot|apply <file>|sql <file>|state", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
