"""AURORA Supabase 공통 도우미 (Management API).

사용 환경변수: AURORA_SUPABASE_PAT
프로젝트: qhfkxytjtckkhchelwjl (aurora)
"""
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

REF = "qhfkxytjtckkhchelwjl"
MGMT = f"https://api.supabase.com/v1/projects/{REF}/database/query"

KST = timezone(timedelta(hours=9))


class DBError(RuntimeError):
    pass


def sql(query):
    """Management API로 SQL 한 덩어리를 실행하고 결과 행 목록을 돌려준다."""
    pat = os.environ.get("AURORA_SUPABASE_PAT")
    if not pat:
        raise DBError("AURORA_SUPABASE_PAT 환경변수가 없습니다.")
    req = urllib.request.Request(
        MGMT,
        data=json.dumps({"query": query}).encode(),
        headers={
            "Authorization": "Bearer " + pat,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as r:
            body = r.read().decode()
    except urllib.error.HTTPError as e:
        detail = e.read().decode()[:800]
        raise DBError(f"HTTP {e.code}: {detail}")
    except urllib.error.URLError as e:
        raise DBError(f"network: {e}")
    except TimeoutError:
        raise DBError("timeout")
    body = body.strip()
    return json.loads(body) if body else []


def lit(value):
    """SQL 문자열 리터럴."""
    if value is None:
        return "null"
    return "'" + str(value).replace("'", "''") + "'"


def jsonb(obj):
    return lit(json.dumps(obj, ensure_ascii=False)) + "::jsonb"


def text_array(values):
    if not values:
        return "'{}'::text[]"
    return "array[" + ",".join(lit(v) for v in values) + "]::text[]"


def uuid_or_null(value):
    return "null::uuid" if not value else lit(value) + "::uuid"


# 2026-12-13 확정된 14대 계정 바인딩 (AURORA-14대-계정-바인딩.md)
ENTITIES = {
    "lmb": ("3e3ba00a-f9ff-40e4-b778-8081f310989b", "이명박", ["orchestrate", "command", "approve", "pr_merge_report"]),
    "msk": ("1487cc7f-73c7-4a6b-b4fd-6d834aef34ab", "머스크", ["develop", "pr_create", "code_change", "bug_fix", "code_review_muse"]),
    "sia": ("04dee9a0-4b8c-4bd9-b704-f1df051cbaad", "프리지아", ["sns_publish", "comment_reply", "threads_feed"]),
    "hmc": ("8e94d11c-4af3-44f6-913d-d6f88a030b01", "한문철", ["analyze", "plan", "cross_verify", "viral_plan"]),
    "jdy": ("b37edec9-922f-418e-9b93-1dd325a96990", "장도연", ["apply_submit", "winner_check", "claim_deadline"]),
    "js": ("87c55fb0-02b5-439b-bee9-9a70e6299367", "잡스", ["analyze", "plan", "cross_verify", "gpt_cross_check", "code_review_muse", "develop", "code_change", "pr_create", "bug_fix"]),
    "kn": ("4ef2eb8f-69fa-45d3-b07b-2f2772605ef2", "코난", ["qa", "login_audit", "generation_test", "health_check", "code_review_muse", "develop", "code_change", "pr_create", "bug_fix"]),
    "hws": ("e72820c2-c519-4451-9002-81dd69c65e57", "황우석", ["growth_research", "seo_research", "competitor_design", "voc_research", "inbound_opportunity", "code_review_cue"]),
    "mhj": ("33c48593-2dfc-45ba-b9a4-6a3bbccd66ad", "민희진", ["growth_research", "seo_research", "competitor_design", "voc_research", "inbound_opportunity", "code_review_cue"]),
    "jdm": ("c55407f3-3d71-407d-90ec-50451a8d5f10", "장동민", ["growth_research", "seo_research", "competitor_design", "voc_research", "inbound_opportunity", "code_review_cue"]),
    "kdh": ("b8a54157-35f4-4802-846d-6154a64b4309", "김두한", ["apply_triage", "dedupe_filter", "handoff_jdy"]),
    "kjj": ("ece2eb52-cf72-4bbe-9786-078e038e3a9a", "김좌진", ["apply_triage", "dedupe_filter", "handoff_jdy"]),
    "jhd": ("832a3035-9e4b-43eb-a377-43d79d01e4d9", "정형돈", ["collect_all", "channel_scrape"]),
    "jjh": ("c0e37b45-5537-42ba-b4eb-20ea34e1b26d", "정준하", ["collect_all", "channel_scrape"]),
}


def entity_id(handle):
    try:
        return ENTITIES[handle][0]
    except KeyError:
        raise DBError(f"알 수 없는 handle: {handle}")


def caps_of(handle):
    return list(ENTITIES[handle][2])


def agents_with_caps(caps):
    """caps 를 모두 가진 handle 목록(풀 라우팅 확인용)."""
    return [h for h, (_, _, c) in ENTITIES.items() if set(caps) <= set(c)]
