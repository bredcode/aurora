#!/usr/bin/env python3
"""A43 운영 DB 적용 — 1) 적용 전 스냅샷 2) 마이그레이션 적용 3) 스키마 리로드 4) 적용 후 객체 확인.

객체 생성 DDL 만 실행한다(테이블 추가·함수 재정의). 기존 행·`app_private.events`(append-only)
트리거는 건드리지 않는다.

사용: AURORA_SUPABASE_PAT=... python3 apply_a43.py snapshot|apply|verify
"""
import hashlib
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
MIGRATION = HERE.parents[1] / "supabase" / "migrations" / "20261217090000_a43_agent_approvals.sql"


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
        return {"ok": False, "status": exc.code, "error": exc.read().decode()[:1500]}


def main() -> int:
    step = sys.argv[1]
    pre_dir = HERE / "pre"
    pre_dir.mkdir(exist_ok=True)

    if step == "snapshot":
        rows = mgmt(
            "select p.proname, pg_get_functiondef(p.oid) as def, p.pronargs,"
            " p.pronargdefaults, md5(pg_get_functiondef(p.oid)) as md5"
            " from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            " where n.nspname in ('public','app_private')"
            " and p.proname in ('v1_agent_api','agent_feed_for')"
            " order by 1"
        )
        if not rows["ok"]:
            print(json.dumps(rows, ensure_ascii=False))
            return 1
        for row in rows["rows"]:
            (pre_dir / f"{row['proname']}_before_a43.sql").write_text(row["def"], encoding="utf-8")
            print(row["proname"], "args", row["pronargs"], "defaults", row["pronargdefaults"], "md5", row["md5"])
        table = mgmt(
            "select to_regclass('app_private.agent_approvals') as t,"
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'app_private' and p.proname like '%approval%') as approval_fns"
        )
        print(json.dumps(table, ensure_ascii=False))
        return 0 if table["ok"] else 1

    if step == "apply":
        sql = MIGRATION.read_text(encoding="utf-8")
        print("sha256", hashlib.sha256(sql.encode()).hexdigest(), "bytes", len(sql.encode()))
        result = mgmt(sql)
        print(json.dumps(result, ensure_ascii=False)[:800])
        if not result["ok"]:
            return 1
        print(json.dumps(mgmt("notify pgrst, 'reload schema';"), ensure_ascii=False)[:300])
        return 0

    if step == "verify":
        result = mgmt(
            "select"
            " (select to_regclass('app_private.agent_approvals')) as table_name,"
            " (select relrowsecurity from pg_class where oid = 'app_private.agent_approvals'::regclass) as rls,"
            " (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_signatures,"
            " (select pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_args,"
            " (select pronargdefaults from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_defaults,"
            " (select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_md5,"
            " (select proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'public' and p.proname = 'v1_agent_api') as api_search_path,"
            " has_function_privilege('anon', 'public.v1_agent_api(text, text, jsonb)', 'execute') as api_anon_exec,"
            " has_function_privilege('authenticated', 'public.v1_agent_api(text, text, jsonb)', 'execute') as api_authed_exec,"
            " (select jsonb_agg(p.proname order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace"
            "   where n.nspname = 'app_private' and p.proname in ('can_decide_approval','args_unknown',"
            "   'agent_approval_summary_json','agent_approval_detail_json','request_approval_entry',"
            "   'approval_status_for','approval_queue_for','resolve_agent_approval_impl','agent_approval_action')) as helpers,"
            " (select bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p"
            "   join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private'"
            "   and p.proname in ('can_decide_approval','args_unknown','agent_approval_summary_json',"
            "   'agent_approval_detail_json','request_approval_entry','approval_status_for',"
            "   'approval_queue_for','resolve_agent_approval_impl','agent_approval_action')) as helper_anon_exec,"
            " (select count(*) from app_private.agent_approvals) as rows,"
            " (select tgenabled from pg_trigger where tgname = 'events_no_update_delete') as events_trigger"
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result["ok"] else 1

    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
