#!/usr/bin/env python3
"""A43 운영 HTTP 검증 — 임시 에이전트/키로 실제 PostgREST 왕복을 확인하고 지운다.

흐름: request_approval(요청자 키) → approval_status → approvals(총괄 키) →
      approval_resolve(총괄 키) → feed(요청자 키) → approve/answer/expired 거절 → 정리.

- 임시 에이전트 2대(`a43req` 요청자, `a43orch` orchestrate 보유 결정자)와 키는 이 프로세스가
  만든 뒤 **삭제**한다. 승인 행은 엔티티 삭제(on delete cascade)로 함께 사라진다.
- `app_private.events` 는 append-only 라 감사 이벤트(`approval.requested`·`approval.approved`)는
  지우지 않는다(actor 는 엔티티 삭제로 null). 이 사실은 DEPLOY.md 에 적는다.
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

REQ_ID = "a43c0000-0000-4000-8000-000000000001"
ORCH_ID = "a43c0000-0000-4000-8000-000000000002"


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
        print("MGMT ERROR", exc.code, exc.read().decode()[:600], file=sys.stderr)
        raise


def call(headers: dict, action: str, args: dict):
    """PostgREST rpc 호출. headers 는 apikey 외에 x-api-key 같은 실제 HTTP 헤더."""
    body = {"p_action": action, "p_args": args}
    req = urllib.request.Request(
        API,
        data=json.dumps(body, ensure_ascii=False).encode(),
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


def show(label: str, status: int, size: int, payload: dict, keys=None) -> dict:
    data = payload.get("data") or {}
    picked = {k: data.get(k) for k in (keys or [])} if keys else None
    print(
        f"{label}: HTTP {status} size {size}B ok={payload.get('ok')} code={payload.get('code')}"
        + (f" {json.dumps(picked, ensure_ascii=False)}" if picked else "")
    )
    return payload


def main() -> int:
    created_entities = False
    try:
        # 0) 적용 확인
        rows = mgmt(
            "select to_regclass('app_private.agent_approvals') as t,"
            " (select count(*) from app_private.agent_approvals) as rows,"
            " (select count(*) from app_private.entities where id in "
            f"('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid)) as temp_entities"
        )
        print("PRE", json.dumps(rows, ensure_ascii=False))
        if rows[0]["t"] is None:
            print("A43 not applied", file=sys.stderr)
            return 1
        if rows[0]["temp_entities"]:
            mgmt(f"delete from app_private.entities where id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid);")

        # 1) 임시 에이전트 2대 + 키
        mgmt(
            "insert into app_private.entities (id, role, kind, name, handle, meta) values"
            f" ('{REQ_ID}', 'agent', 'agent', 'A43 http requester', 'a43req', "
            "'{\"capabilities\":[\"sns_publish\"]}'::jsonb),"
            f" ('{ORCH_ID}', 'agent', 'agent', 'A43 http orchestrator', 'a43orch', "
            "'{\"capabilities\":[\"orchestrate\"]}'::jsonb);"
        )
        created_entities = True
        keys = mgmt(
            "select"
            f" app_private.issue_agent_key('{REQ_ID}'::uuid, 'verify-a43-http-req') as req_key,"
            f" app_private.issue_agent_key('{ORCH_ID}'::uuid, 'verify-a43-http-orch') as orch_key"
        )[0]
        req_h = {"x-api-key": keys["req_key"]}
        orch_h = {"x-api-key": keys["orch_key"]}

        # 2) 요청자 — 접수
        created = show(
            "request_approval", *call(req_h, "request_approval", {
                "title": "[검증] 드라이브 업로드 승인",
                "summary": "A43 운영 HTTP 검증용 요청입니다.",
                "actionType": "drive_upload",
                "payload": {"files": 2, "folder": "verify"},
            }),
            keys=["id", "status", "actionType", "createdAt"],
        )
        approval_id = (created.get("data") or {}).get("id")
        if not approval_id:
            print("request_approval 실패 — 이후 검증 불가", file=sys.stderr)
            return 1

        show("duplicate", *call(req_h, "request_approval", {
            "title": "[검증] 드라이브 업로드 승인", "summary": "같은 요청",
        }), keys=["id", "deduplicated"])

        show("no_title", *call(req_h, "request_approval", {"summary": "제목 없음"}))
        show("secret", *call(req_h, "request_approval", {
            "title": "비밀", "summary": "요약", "payload": {"accessToken": "redacted"},
        }))
        show("unknown_field", *call(req_h, "request_approval", {
            "title": "제목", "summary": "요약", "text": "오타",
        }))

        question = show("question", *call(req_h, "request_approval", {
            "title": "[검증] 폴더 위치", "summary": "어디에 만들까요", "actionType": "question",
        }), keys=["id", "actionType"])
        question_id = (question.get("data") or {}).get("id")

        # 3) 요청자 — 조회·권한 경계
        show("approval_status list", *call(req_h, "approval_status", {}),
             keys=["count", "pendingCount"])
        show("approval_status one", *call(req_h, "approval_status", {"approvalId": approval_id}),
             keys=["approval"])
        show("approvals forbidden", *call(req_h, "approvals", {}))
        show("approval_resolve forbidden", *call(req_h, "approval_resolve", {
            "approvalId": approval_id, "decision": "approve",
        }))
        show("feed before", *call(req_h, "feed", {}), keys=["approvalsPending", "count"])

        # 4) 총괄 — 목록·결정·재생·질문 답변
        show("approvals queue", *call(orch_h, "approvals", {}),
             keys=["count", "pendingCount"])
        show("no_note_question", *call(orch_h, "approval_resolve", {
            "approvalId": question_id, "decision": "approve",
        }))
        show("answer_question", *call(orch_h, "approval_resolve", {
            "approvalId": question_id, "decision": "approve",
            "note": "연도 폴더 아래 날짜 폴더로 만들어 주세요.",
        }), keys=["status"])
        show("resolve approve", *call(orch_h, "approval_resolve", {
            "approvalId": approval_id, "decision": "approve", "note": "올려도 됩니다.",
        }), keys=["status"])
        show("replay", *call(orch_h, "approval_resolve", {
            "approvalId": approval_id, "decision": "approve", "note": "올려도 됩니다.",
        }))
        show("conflict", *call(orch_h, "approval_resolve", {
            "approvalId": approval_id, "decision": "reject", "note": "마음이 바뀜",
        }))

        # 5) 요청자 — feed 로 결과 확인
        show("feed after", *call(req_h, "feed", {}), keys=["approvalsPending", "approvals"])

        # 6) 만료 건 결정 거절
        mgmt(
            "update app_private.agent_approvals"
            " set expires_at = now() - interval '1 minute'"
            f" where id = '{question_id}'::uuid;"
        )
        show("expired resolve", *call(orch_h, "approval_resolve", {
            "approvalId": question_id, "decision": "reject", "note": "늦음",
        }))

        # 7) 정리 — 이 검증이 만든 행만 지운다. `events` 는 append-only 라
        #    A32 와 같은 방식으로 같은 트랜잭션 안에서 잠시 트리거를 끄고 지운 뒤 바로 켠다.
        cleanup = (
            "begin;"
            "alter table app_private.events disable trigger events_no_update_delete;"
            "delete from app_private.events where actor_entity_id in "
            f"('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid) or target_id in "
            f"(select id from app_private.agent_approvals where requester_agent_id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid));"
            f"delete from app_private.agent_approvals where requester_agent_id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid);"
            f"delete from app_private.entities where id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid);"
            "alter table app_private.events enable trigger events_no_update_delete;"
            "commit;"
        )
        mgmt(cleanup)
        created_entities = False
        after = mgmt(
            "select"
            " (select count(*) from app_private.agent_approvals) as approvals,"
            " (select count(*) from app_private.entities where id in "
            f"('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid)) as temp_entities,"
            " (select count(*) from app_private.agent_api_keys k where k.agent_id in "
            f"('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid)) as temp_keys,"
            " (select count(*) from app_private.events where payload ->> 'actionType' is not null"
            "   and payload ->> 'title' like '[검증]%') as leftover_events,"
            " (select count(*) from app_private.entities) as entities,"
            " (select tgenabled from pg_trigger where tgname = 'events_no_update_delete') as events_trigger"
        )
        print("AFTER", json.dumps(after, ensure_ascii=False))
        return 0
    finally:
        if created_entities:
            mgmt(
                "begin;"
                "alter table app_private.events disable trigger events_no_update_delete;"
                "delete from app_private.events where actor_entity_id in "
                f"('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid) or target_id in "
                f"(select id from app_private.agent_approvals where requester_agent_id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid));"
                f"delete from app_private.agent_approvals where requester_agent_id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid);"
                f"delete from app_private.entities where id in ('{REQ_ID}'::uuid,'{ORCH_ID}'::uuid);"
                "alter table app_private.events enable trigger events_no_update_delete;"
                "commit;"
            )
            print("cleanup: 임시 에이전트·키·승인 행·검증 이벤트 삭제", file=sys.stderr)


if __name__ == "__main__":
    sys.exit(main())
