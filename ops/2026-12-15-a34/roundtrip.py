#!/usr/bin/env python3
"""A34 운영 DB 왕복 시험 — 관리자 공지 → 코난 applied · 잡스 failed → 현황 → 재공지.

비밀(키 원문)은 파일·로그에 남기지 않는다. 이 스크립트는 결과 요약만 출력한다.
"""
import json, os, urllib.request

REF = "qhfkxytjtckkhchelwjl"
PAT = os.environ["AURORA_SUPABASE_PAT"]
ADMIN_UID = os.environ["ADMIN_UID"]
KN_UID = os.environ["KN_UID"]
JS_UID = os.environ["JS_UID"]

def q(sql):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{REF}/database/query",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {PAT}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return {"error": e.read().decode()[:600]}

def as_user(uid, sql):
    return q(f"begin; set local role authenticated; set local request.jwt.claim.sub = '{uid}'; select {sql} as r; commit;")

def as_anon(sql):
    return q(f"begin; set local role anon; select {sql} as r; commit;")

out = {}
body = json.dumps({
    "summary": "A34 시험 공지입니다. 실제 업무 지시가 아니며 발행 직후 정리됩니다.",
    "steps": ["1. 이 공지를 읽는다", "2. 회신 상태를 한 줄 남긴다"],
    "links": [],
}, ensure_ascii=False)
aud = json.dumps({"kind": "handles", "handles": ["kn", "js"]}, ensure_ascii=False)
created = as_user(ADMIN_UID, f"public.v1_notice_create('A34 운영 왕복 시험', $j${body}$j$::jsonb, $a${aud}$a$::jsonb, true, null, null)")
out["create"] = created
notice_id = created[0]["r"]["data"]["notice"]["id"]

out["status_before"] = as_user(ADMIN_UID, f"public.v1_notice_status('{notice_id}'::uuid)")

# 에이전트 키 경로(실제 에이전트 호출과 같은 경로). 키 원문은 출력하지 않는다.
kn_key = q("select app_private.issue_agent_key((select id from app_private.entities where handle='kn'), 'a34-roundtrip-temp') as k")[0]["k"]
js_key = q("select app_private.issue_agent_key((select id from app_private.entities where handle='js'), 'a34-roundtrip-temp') as k")[0]["k"]

def api(key, action, args):
    body = json.dumps(args, ensure_ascii=False).replace("'", "''")
    return as_anon(f"public.v1_agent_api('{key}', '{action}', $j${body}$j$::jsonb)")

out["kn_notices"] = api(kn_key, "notices", {})
out["js_notices"] = api(js_key, "notices", {})
out["kn_ack"] = api(kn_key, "ack", {"noticeId": notice_id, "state": "applied", "note": "시험: 반영 완료로 회신"})
out["kn_ack_repeat"] = api(kn_key, "ack", {"noticeId": notice_id, "state": "applied", "note": "시험: 같은 상태 재회신"})
out["js_ack"] = api(js_key, "ack", {"noticeId": notice_id, "state": "failed", "note": "시험: 일부러 실패로 회신"})
out["status_after"] = as_user(ADMIN_UID, f"public.v1_notice_status('{notice_id}'::uuid)")
out["followup"] = as_user(ADMIN_UID, f"public.v1_notice_followup('{notice_id}'::uuid, null, null, null, null, null)")
followup_id = out["followup"][0]["r"]["data"]["notice"]["id"]
out["status_parent_after_followup"] = as_user(ADMIN_UID, f"public.v1_notice_status('{notice_id}'::uuid)")
out["js_notices_after_followup"] = api(js_key, "notices", {})
out["kn_notices_after_followup"] = api(kn_key, "notices", {})
out["admin_list"] = as_user(ADMIN_UID, "public.v1_list_notices(null, 5)")

# 비밀 키 이름이 든 본문은 거절되는지(운영 판정 확인)
out["secret_reject"] = as_user(ADMIN_UID, "public.v1_notice_create('비밀 시험', '{\"summary\":\"x\",\"data\":{\"apiKey\":\"redacted\"}}'::jsonb, '{\"kind\":\"handles\",\"handles\":[\"kn\"]}'::jsonb, true, null, null)")
# 관리자 아닌 에이전트의 발행 거절
out["agent_forbidden"] = api(kn_key, "notice_create", {"title": "몰래", "body": {"summary": "x"}, "audience": {"kind": "all"}})

out["counts_and_bytes"] = {
    "noticeId": notice_id,
    "followupId": followup_id,
    "create_bytes": len(json.dumps(created, ensure_ascii=False).encode()),
    "status_bytes": len(json.dumps(out["status_after"], ensure_ascii=False).encode()),
    "notices_bytes": len(json.dumps(out["kn_notices"], ensure_ascii=False).encode()),
}

print(json.dumps(out, ensure_ascii=False, indent=1))
