#!/usr/bin/env python3
"""민희진(mhj) 정기 일감 지침 테스트 — python3 -m unittest test_mhj_items

A41(D-101): 민희진(@invia_film) 답글은 결혼·청첩장이 아니라 비웨딩 모임·파티·기념일
카테고리에서 후보를 고르고(결혼·예비부부·청첩장은 프리지아 담당), 답글·릴스 모두
한문철(hmc)의 P0 적격 답글 필터링 기준과 최근 스레드·릴스 성과 인사이트를 참고한다.
"""
import unittest
from datetime import datetime, timedelta, timezone

import dispatch_recurring

KST = timezone(timedelta(hours=9))
DAY = datetime(2026, 12, 15, tzinfo=KST)
HMC_INSIGHT = "한문철(hmc)이 정리한 P0 적격 답글 필터링 기준과 최근 스레드·릴스 성과 인사이트"


def mhj_slots():
    items = dispatch_recurring.slots_for_day(DAY)
    return [it for it in items if it.get("assignee") == "mhj"]


class MhjNonWeddingCategoryTest(unittest.TestCase):
    def test_reply_slots_are_three_and_still_present(self):
        replies = [it for it in mhj_slots() if it["slot"] == "mhj-reply"]
        self.assertEqual(len(replies), 3, "답글 3슬롯(11:30·16:00·21:00)이 유지되어야 한다")

    def test_reply_categories_are_non_wedding(self):
        for it in [x for x in mhj_slots() if x["slot"] == "mhj-reply"]:
            text = " ".join(it["acceptance"])
            for category in (
                "연말 홈파티·송년회·크리스마스 모임 준비",
                "돌잔치·백일·생일파티·베이비샤워",
                "브라이덜샤워·동창회·원데이클래스·소모임·전시/공연 초대",
                "감성 사진·영상 기록·모임 공지",
            ):
                self.assertIn(category, text, it["effect_key"])
            self.assertNotIn(
                "결혼 준비·모바일 청첩장·식전영상·돌잔치 초대장 고민 글 중 적격 후보",
                text,
                it["effect_key"],
            )

    def test_wedding_pool_is_left_to_freesia(self):
        for it in [x for x in mhj_slots() if x["slot"] == "mhj-reply"]:
            acc = " ".join(it["acceptance"])
            con = " ".join(it["constraints"])
            self.assertIn("프리지아(@invia_official) 담당", acc, it["effect_key"])
            self.assertIn("프리지아 몫", con, it["effect_key"])
            # 같은 글에 두 계정이 붙지 않도록 하는 겹침 제외는 그대로 남는다.
            self.assertIn("이미 답글을 달았거나", acc, it["effect_key"])

    def test_reply_and_reels_reference_hmc_criteria(self):
        replies = [x for x in mhj_slots() if x["slot"] == "mhj-reply"]
        reels = [x for x in mhj_slots() if x["slot"] == "reels"]
        self.assertEqual(len(reels), 3, "릴스 제작 3슬롯이 유지되어야 한다")
        for it in replies + reels:
            self.assertIn(HMC_INSIGHT, " ".join(it["acceptance"]), it["effect_key"])

    def test_payload_carries_the_new_wording(self):
        reply = [x for x in mhj_slots() if x["slot"] == "mhj-reply"][0]
        payload = dispatch_recurring.payload_of(reply)
        self.assertIn(HMC_INSIGHT, " ".join(payload["acceptance"]))
        self.assertIn("비웨딩 모임·파티·기념일", payload["acceptance"][0])

    def test_guardrails_are_unchanged(self):
        reply = [x for x in mhj_slots() if x["slot"] == "mhj-reply"][0]
        text = " ".join(reply["constraints"])
        self.assertIn("24시간 쓰기(답글+피드) 합산 8건", text)
        self.assertIn("같은 60분 안에 2건", text)


if __name__ == "__main__":
    unittest.main()
