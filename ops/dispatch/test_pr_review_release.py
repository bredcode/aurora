"""pr_review_release 기아 회귀 테스트 (stdlib unittest).

2026-12-16~17 실측 재현: PR 링크 없는 PR 리뷰 34건이 앞을 점유하고
[정기·잡스] 교차검증 8건이 뒤에 있는 상태에서, 옛 질의(limit 20)는
잡스를 0건 반환하고 새 선택은 잡스 8건을 모두 후보에 넣어야 한다.
"""
import unittest

import pr_review_release as rel


def pr_review(i, link=False, dep_status="submitted"):
    return {
        "id": f"pr-{i}",
        "title": f"[리뷰] PR #{700 + i} 코드 리뷰",
        "deps": [{"status": dep_status, "report_id": f"rep-pr-{i}"}],
        "parent_report_body": (
            f"https://github.com/bredcode/aurora/pull/{700 + i}" if link else "링크 없음"
        ),
    }


def jobs(i):
    return {
        "id": f"js-{i}",
        "title": f"[정기·잡스] 바이럴 기획 교차검증 ({i})",
        "deps": [{"status": "submitted", "report_id": f"rep-js-{i}"}],
    }


class StarvationTest(unittest.TestCase):
    def setUp(self):
        # 실측 순서: PR 리뷰 34건(링크 없음) 뒤에 잡스 8건
        self.rows = [pr_review(i) for i in range(34)] + [jobs(i) for i in range(8)]

    def test_old_query_starves_recurring(self):
        old = self.rows[: rel.RELEASE_LIMIT]
        self.assertEqual([r for r in old if r["id"].startswith("js-")], [])

    def test_new_selection_includes_all_recurring(self):
        selected, missing = rel.select_candidates(self.rows)
        self.assertEqual(
            sorted(r["id"] for r in selected), [f"js-{i}" for i in range(8)]
        )
        self.assertEqual(len(missing), 34)

    def test_linked_pr_reviews_do_not_starve_recurring(self):
        rows = [pr_review(i, link=True) for i in range(34)] + [jobs(i) for i in range(8)]
        selected, missing = rel.select_candidates(rows)
        self.assertEqual(len(missing), 0)
        self.assertEqual(
            len([r for r in selected if r["id"].startswith("js-")]), 8
        )
        self.assertLessEqual(len(selected), rel.RELEASE_LIMIT)

    def test_unready_deps_not_released(self):
        row = jobs(99)
        row["deps"] = [{"status": "claimed", "report_id": None}]
        selected, _ = rel.select_candidates([row])
        self.assertEqual(selected, [])

    def test_done_deps_release_without_link(self):
        row = pr_review(1, link=False, dep_status="done")
        selected, missing = rel.select_candidates([row])
        self.assertEqual([r["id"] for r in selected], ["pr-1"])
        self.assertEqual(missing, [])


class LogAndPayloadTest(unittest.TestCase):
    def test_summarize_pattern_counts_and_zero_streak(self):
        s = rel.summarize([jobs(1), pr_review(2, link=True)], [pr_review(3)], 2)
        self.assertEqual(s["releasedByPattern"]["recurring"], 1)
        self.assertEqual(s["releasedByPattern"]["pr_review"], 1)
        self.assertEqual(s["missingLinkPrReviews"], 1)
        self.assertEqual(s["zeroStreak"], 0)
        self.assertFalse(s["warn"])

    def test_zero_streak_warns_at_three(self):
        s = rel.summarize([], [], 2)
        self.assertEqual(s["zeroStreak"], 3)
        self.assertTrue(s["warn"])

    def test_predecessor_report_ids_carried(self):
        self.assertEqual(rel.predecessor_report_ids(jobs(1)), ["rep-js-1"])
        sql = rel.release_one_sql("js-1", ["rep-js-1"])
        self.assertIn("dependsOnReports", sql)
        self.assertIn("rep-js-1", sql)
        self.assertIn("waiting_dependency", sql)

    def test_sql_has_pattern_quota_and_link_filter(self):
        sql = rel.release_candidates_sql()
        self.assertIn("partition by pattern", sql)
        self.assertIn("has_pr_link", sql)
        self.assertIn("limit 20", sql)


if __name__ == "__main__":
    unittest.main()
