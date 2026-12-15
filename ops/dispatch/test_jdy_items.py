#!/usr/bin/env python3
"""장도연(jdy) 정기 일감 지침 테스트 — python3 -m unittest test_jdy_items

2026-12-15 사용자 확정: 일반 만족도 조사·이벤트의 짧은 주관식/의견 문항은
보류 사유가 아니며, 무난하고 자연스러운 한국어 문구로 채워 바로 제출한다.
(예외: AI 대리 제출 금지 명시, 수령 정보 필수, 유료 구매·기부, 본인 경험 인증)
"""
import unittest
from datetime import datetime, timedelta, timezone

import dispatch_recurring

KST = timezone(timedelta(hours=9))
DAY = datetime(2026, 12, 15, tzinfo=KST)


def jdy_slots():
    return dispatch_recurring._jdy_items(DAY, "10:00")


class JdySubjectiveAnswerTest(unittest.TestCase):
    def test_every_jdy_item_allows_subjective_answers(self):
        items = dispatch_recurring.slots_for_day(DAY)
        jdy = [it for it in items if it["slot"] == "jdy"]
        self.assertTrue(jdy, "jdy 정기 슬롯이 생성되어야 한다")
        for it in jdy:
            joined = " ".join(it["acceptance"] + it["constraints"])
            self.assertIn("주관식", joined, it["effect_key"])
            self.assertIn("무난하고 자연스러운 한국어", joined, it["effect_key"])

    def test_missing_subjective_question_is_not_a_hold_reason(self):
        it = jdy_slots()[0]
        text = " ".join(it["constraints"])
        self.assertIn("이유로는 보류·제외하지 않는다", text)
        self.assertNotIn("주관식 문항이 있는 폼은 제출하지 않는다", text)

    def test_exceptions_are_kept(self):
        it = jdy_slots()[0]
        text = " ".join(it["constraints"])
        for keep in ("AI 응답·AI 대리 제출 금지", "수령 정보 필수", "유료 구매·기부", "본인 경험 인증"):
            self.assertIn(keep, text)

    def test_address_hold_still_stands(self):
        it = jdy_slots()[0]
        self.assertTrue(any("집 주소" in c and "제출하지 않는다" in c for c in it["constraints"]))

    def test_keyring_does_not_drop_subjective_items(self):
        items = dispatch_recurring._keyring_items(DAY, "10:30")
        text = " ".join(items[0]["constraints"])
        self.assertIn("주관식", text)
        self.assertIn("빼지 않는다", text)

    def test_payload_carries_rule(self):
        it = jdy_slots()[0]
        payload = dispatch_recurring.payload_of(it)
        joined = " ".join(payload["acceptance"] + payload["constraints"])
        self.assertIn("주관식", joined)


if __name__ == "__main__":
    unittest.main()
