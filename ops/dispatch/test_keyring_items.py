#!/usr/bin/env python3
"""keyring_items 단위 테스트 (A31) — python3 -m unittest test_keyring_items"""
import json
import unittest
from datetime import datetime, timedelta, timezone

import dispatch_recurring
import keyring_items as ki

KST = timezone(timedelta(hours=9))
AT = datetime(2026, 12, 14, 21, 30, tzinfo=KST)

FULL = {
    "title": "식품이력퀴즈 이벤트",
    "link": "https://ssalmuk-yammy.tistory.com/6",
    "deadline": "2026-12-14 23:30",
    "organizer": "식품안전정보원",
    "prize": "아이스 아메리카노 모바일 쿠폰 (100명)",
    "conditions": "퀴즈 1문항 + 연락처 입력, 당첨 발표 12/18",
    "requires_login": False,
}


def report(slot, *items):
    return (slot, {"note": "수집", "count": len(items), "items": list(items), "channels": []})


class NormalizeTest(unittest.TestCase):
    def test_full_item_maps_to_payload_schema(self):
        item, clipped = ki.normalize_item(FULL, "recur:vooy:2026-12-14T21:00")
        self.assertFalse(clipped)
        self.assertEqual(set(item), {"title", "url", "deadline", "host", "prize",
                                     "conditions", "loginRequired", "sourceSlot"})
        self.assertEqual(item["title"], "식품이력퀴즈 이벤트")
        self.assertEqual(item["url"], "https://ssalmuk-yammy.tistory.com/6")
        self.assertEqual(item["deadline"], "2026-12-14 23:30")
        self.assertEqual(item["host"], "식품안전정보원")
        self.assertEqual(item["prize"], "아이스 아메리카노 모바일 쿠폰 (100명)")
        self.assertEqual(item["conditions"], ["퀴즈 1문항 + 연락처 입력, 당첨 발표 12/18"])
        self.assertIs(item["loginRequired"], False)
        self.assertEqual(item["sourceSlot"], "recur:vooy:2026-12-14T21:00")

    def test_missing_fields_stay_null_and_are_not_invented(self):
        item, clipped = ki.normalize_item({"title": "제목만 있는 건"}, "recur:vooy:x")
        self.assertFalse(clipped)
        self.assertEqual(item["title"], "제목만 있는 건")
        for field in ("url", "deadline", "host", "prize"):
            self.assertIsNone(item[field], field)
        self.assertIsNone(item["loginRequired"])
        self.assertEqual(item["conditions"], [])

    def test_url_only_item_is_kept_and_unusable_item_is_dropped(self):
        url_only, _ = ki.normalize_item({"link": "https://example.test/e/1"}, "slot")
        self.assertEqual(url_only["title"], None)
        self.assertEqual(url_only["url"], "https://example.test/e/1")
        self.assertEqual(ki.normalize_item({"prize": "커피"}, "slot"), (None, False))
        self.assertEqual(ki.normalize_item("문자열", "slot"), (None, False))
        self.assertEqual(ki.normalize_item(None, "slot"), (None, False))
        self.assertEqual(ki.normalize_item({}, "slot"), (None, False))

    def test_alternate_key_names_and_bool_strings(self):
        raw = {"name": "이름", "href": "https://a.test", "due": "12/20",
               "owner": "주최측", "reward": "기프티콘", "requirements": ["폼 제출"],
               "loginRequired": "true"}
        item, _ = ki.normalize_item(raw, "slot")
        self.assertEqual((item["title"], item["url"], item["deadline"], item["host"], item["prize"]),
                         ("이름", "https://a.test", "12/20", "주최측", "기프티콘"))
        self.assertEqual(item["conditions"], ["폼 제출"])
        self.assertIs(item["loginRequired"], True)
        # 명시되지 않은 문자열은 추측하지 않는다.
        self.assertIsNone(ki.normalize_item({"title": "t", "requires_login": "아마도"}, "s")[0]["loginRequired"])

    def test_conditions_list_is_bounded(self):
        raw = {"title": "t", "conditions": [f"조건{i}" for i in range(12)]}
        item, clipped = ki.normalize_item(raw, "slot")
        self.assertTrue(clipped)
        self.assertEqual(len(item["conditions"]), ki.MAX_CONDITIONS)
        long_cond = {"title": "t", "conditions": ["가" * 400]}
        item, clipped = ki.normalize_item(long_cond, "slot")
        self.assertTrue(clipped)
        self.assertEqual(len(item["conditions"][0]), ki.CONDITION_LIMIT)

    def test_long_fields_are_clipped_and_flagged(self):
        raw = {"title": "나" * 300, "link": "https://x.test/" + "p" * 600,
               "deadline": "1" * 200, "organizer": "주" * 300, "prize": "상" * 400}
        item, clipped = ki.normalize_item(raw, "slot")
        self.assertTrue(clipped)
        self.assertEqual(len(item["title"]), ki.FIELD_LIMITS["title"])
        self.assertEqual(len(item["url"]), ki.FIELD_LIMITS["url"])
        self.assertEqual(len(item["deadline"]), ki.FIELD_LIMITS["deadline"])
        self.assertEqual(len(item["host"]), ki.FIELD_LIMITS["host"])
        self.assertEqual(len(item["prize"]), ki.FIELD_LIMITS["prize"])

    def test_whitespace_is_collapsed(self):
        item, _ = ki.normalize_item({"title": "  두\n줄\t제목  "}, "slot")
        self.assertEqual(item["title"], "두 줄 제목")


class BuildPayloadTest(unittest.TestCase):
    def test_dedupes_repeated_reports_and_keeps_newest_slot(self):
        payload = ki.build_payload([
            report("recur:vooy:2026-12-14T21:00", FULL),
            report("recur:vooy:2026-12-14T20:45", FULL),
        ])
        self.assertEqual(len(payload["items"]), 1)
        self.assertEqual(payload["items"][0]["sourceSlot"], "recur:vooy:2026-12-14T21:00")
        self.assertEqual(payload["itemsCollected"], 1)
        self.assertFalse(payload["truncated"])

    def test_distinct_events_sharing_an_aggregator_link_are_kept(self):
        share = "https://freeticket.co.kr/c/giftcard/"
        payload = ki.build_payload([report(
            "slot1",
            {"title": "만족도 조사", "link": share, "organizer": "강북구청"},
            {"title": "OX 퀴즈", "link": share, "organizer": "한국관광공사"},
            {"title": "OX 퀴즈", "link": share, "organizer": "부산 북구"},
            {"title": "OX 퀴즈", "link": share, "organizer": "부산 북구"},  # 같은 건
        )])
        self.assertEqual(len(payload["items"]), 3)

    def test_same_link_and_title_with_different_deadline_are_kept_apart(self):
        a = {"title": "이벤트", "link": "https://a.test/e", "deadline": "2026-12-15"}
        b = {"title": "이벤트", "link": "https://a.test/e", "deadline": "2026-12-16"}
        self.assertEqual(len(ki.build_payload([report("s", a, b)])["items"]), 2)

    def test_item_cap_sets_truncated(self):
        items = [{"title": f"이벤트{i}", "link": f"https://a.test/{i}"} for i in range(ki.MAX_ITEMS + 5)]
        payload = ki.build_payload([report("slot", *items)])
        self.assertEqual(len(payload["items"]), ki.MAX_ITEMS)
        self.assertEqual(payload["itemsCollected"], ki.MAX_ITEMS + 5)
        self.assertTrue(payload["truncated"])

    def test_byte_budget_stops_before_database_limit(self):
        # 조건 8건×300자를 가진 건이 많으면 60건 상한 안에서도 131072B 를 넘길 수 있다.
        heavy = {"link": "https://a.test/heavy", "conditions": ["가" * 300] * 8,
                 "prize": "상" * 300, "title": "제목" * 100}
        items = [dict(heavy, link=f"https://a.test/{i}") for i in range(ki.MAX_ITEMS)]
        payload = ki.build_payload([report("slot", *items)])
        self.assertTrue(payload["truncated"])
        self.assertLessEqual(payload["itemsBytes"], ki.MAX_ITEMS_BYTES)
        self.assertLess(len(payload["items"]), ki.MAX_ITEMS)
        self.assertLessEqual(
            len(json.dumps(payload["items"], ensure_ascii=False, separators=(",", ":")).encode()),
            ki.MAX_ITEMS_BYTES)

    def test_small_payload_is_not_flagged_truncated(self):
        payload = ki.build_payload([report("slot", FULL)])
        self.assertFalse(payload["truncated"])
        self.assertLess(payload["itemsBytes"], ki.MAX_ITEMS_BYTES)

    def test_empty_and_malformed_reports_fall_to_empty_array(self):
        for reports in ([], None, [("slot", {})], [("slot", {"items": None})],
                        [("slot", {"items": "문자열"})], [("slot", {"body": "본문만 있는 보고서"})],
                        [("slot", None)], [("only-one-element",)], ["문자열"], [("slot", {"items": [None, 3, "x"]})]):
            payload = ki.build_payload(reports)
            self.assertEqual(payload["items"], [], reports)
            self.assertFalse(payload["truncated"], reports)
            self.assertEqual(payload["itemsCollected"], 0, reports)

    def test_nested_body_items_is_accepted(self):
        payload = ki.build_payload([("slot", {"schema": "x", "body": {"items": [FULL]}})])
        self.assertEqual(len(payload["items"]), 1)


class KeyringPayloadTest(unittest.TestCase):
    def test_reads_reports_and_counts_them(self):
        rows = [{"effect_key": "recur:vooy:2026-12-14T21:00", "status": "submitted",
                 "body": {"items": [FULL]}},
                {"effect_key": "recur:vooy:2026-12-14T20:45", "status": "submitted",
                 "body": {"body": "본문만", "schema": "x"}}]
        seen = {}

        def fake_sql(query):
            seen["query"] = query
            return rows

        payload = ki.keyring_payload(AT, fake_sql)
        self.assertEqual(len(payload["items"]), 1)
        self.assertEqual(payload["reports"], 2)
        self.assertTrue("'vooy'" in seen["query"])
        self.assertIn("interval '6 hours'", seen["query"])
        self.assertIn("2026-12-14T21:30:00+09:00", seen["query"])

    def test_db_error_falls_back_to_empty_items(self):
        def boom(_query):
            raise RuntimeError("HTTP 401")

        payload = ki.keyring_payload(AT, boom)
        self.assertEqual(payload["items"], [])
        self.assertFalse(payload["truncated"])
        self.assertEqual(payload["error"], "RuntimeError")
        note = ki.objective_note(payload)
        self.assertIn("이번 슬롯 수집분 없음", note)
        self.assertIn("RuntimeError", note)

    def test_sql_limits_and_status_filter(self):
        query = ki.reports_sql(AT)
        self.assertIn("t.due_at <= ", query)
        self.assertIn("r.status in ('submitted', 'verified')", query)
        self.assertIn(f"limit {ki.VOOY_REPORT_LIMIT};", query)

    def test_sql_keeps_only_latest_report_per_slot(self):
        query = ki.reports_sql(AT)
        self.assertIn("distinct on (task_id)", query)
        self.assertIn("order by task_id, created_at desc", query)

    def test_sql_excludes_admin_restricted_sources(self):
        query = ki.reports_sql(AT)
        self.assertIn("not app_private.restricted_to_admin(t.payload)", query)
        self.assertIn("not app_private.restricted_to_admin(r.body)", query)


class ObjectiveNoteTest(unittest.TestCase):
    def test_note_states_count_or_empty(self):
        filled = ki.build_payload([report("s", FULL)])
        self.assertIn("1건", ki.objective_note(filled))
        empty = ki.build_payload([])
        note = ki.objective_note(empty)
        self.assertIn("이번 슬롯 수집분 없음", note)
        self.assertIn("폴백", note)

    def test_note_mentions_truncation(self):
        items = [{"title": f"이벤트{i}", "link": f"https://a.test/{i}"} for i in range(ki.MAX_ITEMS + 1)]
        note = ki.objective_note(ki.build_payload([report("s", *items)]))
        self.assertIn("truncated=true", note)


class ResolveNowTest(unittest.TestCase):
    def test_utc_at_becomes_kst_so_next_day_slots_are_seen(self):
        # 2026-12-14T15:05Z == 2026-12-15T00:05 KST → KST 기준 다음 날 00:00 슬롯이 도래해야 한다.
        now = dispatch_recurring.resolve_now("2026-12-14T15:05:00+00:00")
        self.assertEqual(now.utcoffset(), timedelta(hours=9))
        self.assertEqual(now.date(), datetime(2026, 12, 15).date())
        keys = [it["effect_key"] for it in dispatch_recurring.due_items(now, 15)]
        self.assertIn("recur:kn:2026-12-15T00:00", keys)

    def test_naive_at_is_read_as_kst(self):
        now = dispatch_recurring.resolve_now("2026-12-14T21:30:00")
        self.assertEqual(now.utcoffset(), timedelta(hours=9))
        self.assertEqual((now.hour, now.minute), (21, 30))


if __name__ == "__main__":
    unittest.main(verbosity=2)
