"""의존 일감 자동 해제 — 후보 창 기아(starvation) 방지판.

운영 사본은 저장소 밖 ``work/aurora-seed/pr_review_release.py`` 이고 이 파일은
리뷰·추적용 사본이다(dispatch_recurring.py 와 같은 규칙: 같은 커밋에서 동기화).

배경(2026-12-17 실측): 후보 질의가 ``order by created_at asc limit 20`` 이라
PR 링크가 없어 열 수 없는 PR 리뷰 34건이 앞 20칸을 영구 점유했고, 그 뒤의
[정기·잡스] 교차검증 8건은 후보에 들어오지도 못했다(release-log 마지막 해제
2026-12-15 21:25 이후 0건).

수정:
1. 후보를 제목 패턴(pr_review / recurring / other)으로 나눠 패턴별 쿼터를
   보장한다 — 한 패턴의 적체가 다른 패턴을 굶기지 못한다.
2. 열 수 있는 후보(선행 done, 또는 PR 리뷰는 부모 보고서에 PR 링크 존재)를
   먼저 정렬하고, 열 수 없는 PR 리뷰는 후보 창에서 빼 별도 목록으로 보고한다.
3. 패턴별 해제 건수와 연속 0건 횟수를 로그로 남기고, 3회 연속 0건이면 경고한다.
4. 해제 시 선행 보고서 id 를 payload.dependsOnReports 로 전달해, 교차검증
   담당이 원본 없이 대체안을 검증하는 일을 막는다.
"""
import json
import re

RELEASE_LIMIT = 20
# 패턴별 최소 보장 칸. 합이 RELEASE_LIMIT 를 넘지 않게 유지한다.
PATTERN_QUOTAS = {"pr_review": 8, "recurring": 8, "other": 4}
ZERO_STREAK_WARN = 3

_PR_REVIEW_RE = re.compile(r"PR\s*#?\d+.*(리뷰|review)|code_review", re.IGNORECASE)
_RECURRING_RE = re.compile(r"^\[정기[·\]]")
_PR_LINK_RE = re.compile(r"github\.com/[\w.-]+/[\w.-]+/pull/\d+|PR\s*#\d+", re.IGNORECASE)


def pattern_of(title):
    title = title or ""
    if _PR_REVIEW_RE.search(title):
        return "pr_review"
    if _RECURRING_RE.search(title):
        return "recurring"
    return "other"


def has_pr_link(row):
    """부모 보고서/페이로드에 PR 링크가 있는지. row 는 dict 형태 후보."""
    for key in ("parent_report_body", "payload_text", "objective"):
        if _PR_LINK_RE.search(str(row.get(key) or "")):
            return True
    return bool(row.get("pr_url"))


def is_releasable(row):
    """지금 열 수 있는 후보인가.

    - 모든 선행이 done 이면 열 수 있다.
    - PR 리뷰는 선행이 submitted 여도 부모 보고서에 PR 링크가 있으면 연다
      (리뷰 대상이 이미 존재하므로). 링크가 없으면 열 수 없다 — 후보 창을
      점유하지 않도록 제외하고 missing_link 목록으로 보고한다.
    - 정기 일감은 PR 링크가 필요 없다. 선행이 submitted/done 이면 연다.
    """
    deps = row.get("deps") or []
    if all(d.get("status") == "done" for d in deps):
        return True
    if pattern_of(row.get("title")) == "pr_review":
        return has_pr_link(row) and all(
            d.get("status") in ("done", "submitted") for d in deps
        )
    return bool(deps) and all(d.get("status") in ("done", "submitted") for d in deps)


def select_candidates(rows, limit=RELEASE_LIMIT, quotas=None):
    """열 수 있는 후보만, 패턴별 쿼터를 보장해 고른다.

    rows 는 created_at 오름차순으로 정렬돼 있다고 가정한다.
    반환: (selected, missing_link) — missing_link 는 열 수 없어 제외된 PR 리뷰.
    """
    quotas = dict(quotas or PATTERN_QUOTAS)
    releasable, missing_link = [], []
    for row in rows:
        if is_releasable(row):
            releasable.append(row)
        elif pattern_of(row.get("title")) == "pr_review":
            missing_link.append(row)

    selected, taken = [], set()
    # 1차: 패턴별 쿼터만큼 먼저 확보한다(기아 방지).
    for pattern, quota in quotas.items():
        for row in releasable:
            if quota <= 0 or len(selected) >= limit:
                break
            if row["id"] in taken or pattern_of(row.get("title")) != pattern:
                continue
            selected.append(row)
            taken.add(row["id"])
            quota -= 1
    # 2차: 남은 칸은 오래된 순으로 채운다.
    for row in releasable:
        if len(selected) >= limit:
            break
        if row["id"] not in taken:
            selected.append(row)
            taken.add(row["id"])
    return selected, missing_link


def release_candidates_sql(limit=RELEASE_LIMIT):
    """운영 DB 후보 질의. 패턴별 row_number 로 쿼터를 DB 에서 보장한다.

    열 수 없는 PR 리뷰(선행 미완 + 부모 보고서에 PR 링크 없음)는 후보에서
    제외한다. 링크 판정은 보고서 본문의 pull URL / 'PR #번호' 패턴이다.
    """
    quota_case = " ".join(
        f"when '{p}' then {q}" for p, q in PATTERN_QUOTAS.items()
    )
    return f"""
with waiting as (
  select t.id, t.title, t.created_at, t.depends_on,
         case
           when t.title ~* 'PR\\s*#?[0-9]+.*(리뷰|review)|code_review' then 'pr_review'
           when t.title ~ '^\\[정기[·\\]]' then 'recurring'
           else 'other'
         end as pattern,
         not exists (
           select 1 from unnest(t.depends_on) as dep(id)
           left join app_private.tasks p on p.id = dep.id
           where p.id is null or p.status not in ('done', 'submitted')
         ) as deps_ready,
         exists (
           select 1 from app_private.reports r
           where r.task_id = any (t.depends_on)
             and r.body::text ~* 'github\\.com/[\\w.-]+/[\\w.-]+/pull/[0-9]+|PR\\s*#[0-9]+'
         ) as has_pr_link
    from app_private.tasks t
   where t.status = 'waiting_dependency'
),
releasable as (
  select *, row_number() over (partition by pattern order by created_at asc) as rn
    from waiting
   where deps_ready and (pattern <> 'pr_review' or has_pr_link)
)
select id, title, pattern, created_at
  from releasable
 where rn <= case pattern {quota_case} else 0 end
 order by created_at asc
 limit {int(limit)};
""".strip()


def missing_link_sql():
    """후보 창에서 제외된, PR 링크 없는 PR 리뷰 별도 보고용 질의."""
    return """
select t.id, t.title, t.created_at
  from app_private.tasks t
 where t.status = 'waiting_dependency'
   and t.title ~* 'PR\\s*#?[0-9]+.*(리뷰|review)|code_review'
   and not exists (
     select 1 from app_private.reports r
      where r.task_id = any (t.depends_on)
        and r.body::text ~* 'github\\.com/[\\w.-]+/[\\w.-]+/pull/[0-9]+|PR\\s*#[0-9]+'
   )
 order by t.created_at asc;
""".strip()


def predecessor_report_ids(row):
    """해제 시 payload 로 넘길 선행 보고서 id 목록(원본 전달 경로)."""
    return [d["report_id"] for d in (row.get("deps") or []) if d.get("report_id")]


def release_one_sql(task_id, report_ids):
    """일감 1건 해제 + 선행 보고서 id 를 payload 에 병합하는 SQL."""
    payload_patch = json.dumps(
        {"dependsOnReports": report_ids}, ensure_ascii=False
    ).replace("'", "''")
    safe_id = str(task_id).replace("'", "''")
    return (
        "update app_private.tasks "
        f"set status = 'open', version = version + 1, "
        f"payload = coalesce(payload, '{{}}'::jsonb) || '{payload_patch}'::jsonb "
        f"where id = '{safe_id}'::uuid and status = 'waiting_dependency' "
        "returning id;"
    )


def summarize(released_rows, missing_link_rows, previous_zero_streak=0):
    """패턴별 해제 건수·연속 0건 경고 로그 레코드."""
    by_pattern = {p: 0 for p in PATTERN_QUOTAS}
    for row in released_rows:
        by_pattern[pattern_of(row.get("title"))] = (
            by_pattern.get(pattern_of(row.get("title")), 0) + 1
        )
    total = len(released_rows)
    zero_streak = previous_zero_streak + 1 if total == 0 else 0
    return {
        "releasedByPattern": by_pattern,
        "releasedTotal": total,
        "missingLinkPrReviews": len(missing_link_rows),
        "zeroStreak": zero_streak,
        "warn": zero_streak >= ZERO_STREAK_WARN,
    }
