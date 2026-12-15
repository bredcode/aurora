#!/usr/bin/env python3
"""AURORA 정기 일감 디스패처.

2026-12-13 사용자가 확정한 8종 정기 슬롯(KST) + 2026-12-14 추가된
인비아 릴스 제작 3슬롯(12:00·15:00·17:00, 민희진 전담 통합 1건)을 app_private.tasks 에 INSERT 한다.
(7종 + 23:30 한문철 일일 회고 → 학습 제안(learning_proposals) 제출 + 릴스 3슬롯)
effect_key 로 같은 날·같은 슬롯의 중복 INSERT 를 막는다(부분 유니크 인덱스
tasks_effect_key_unique).

  python3 dispatch_recurring.py --dry-run                 # 지금 도래한 슬롯 미리보기(DB 쓰기 없음)
  python3 dispatch_recurring.py --apply                   # 실제 INSERT
  python3 dispatch_recurring.py --dry-run --at 2026-12-13T10:00:00 --lookback 65

기본 대상 창: 현재 시각 기준 직전 15분 안에 도래한 슬롯만(--lookback 으로 조정).
과거 슬롯이 폭주하지 않도록 창을 넓게 잡지 않는다.
"""
import argparse
import json
import sys
from datetime import datetime, timedelta

import aurora_common as ac
import keyring_items as ki

LOOKBACK_MIN = 15

BASE_CONSTRAINTS = [
    "이 일감은 사용자가 확정한 정기 슬롯 일감이다. 같은 슬롯을 이미 수행했는지 결과·보고를 먼저 확인하고, 중복 수행하지 않는다.",
    "PR 머지·배포·결제·운영 데이터 삭제는 하지 않는다. 머지와 최종 승인은 사용자(이명박) 몫이다.",
    "계정 비밀번호·토큰·주소·전화번호 같은 개인정보를 결과·로그·보고 본문에 남기지 않는다.",
]

LABEL = {
    "kn": "코난",
    "cue": "큐",
    "hmc": "한문철",
    "js": "잡스",
    "sia": "프리지아",
    "vooy": "부이",
    "keyring": "키링",
    "jdy": "장도연",
    "reels": "민희진",
}


def now_kst():
    return datetime.now(ac.KST)


def resolve_now(value=None):
    """`--at` 문자열 → KST aware 시각. 슬롯 날짜 계산은 항상 KST 기준이다.

    UTC 오프셋이 붙은 ISO(예: 2026-12-14T15:05:00+00:00)를 그대로 `now.date()` 로 쓰면
    KST 기준 다음 날 슬롯을 놓치므로, 넘겨받은 시각을 KST 로 바꿔 돌려준다.
    """
    if not value:
        return now_kst()
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=ac.KST)
    return parsed.astimezone(ac.KST)


def _at(day, hhmm):
    hh, mm = (int(x) for x in hhmm.split(":"))
    return day.replace(hour=hh, minute=mm, second=0, microsecond=0)


def _item(key, at, title, *, assignee=None, caps=(), priority=50,
          objective="", acceptance=(), constraints=(), allowed=(), group=None,
          depends_group=None, kind="EXECUTE"):
    return {
        "slot": key,
        "effect_key": f"recur:{key}:{at:%Y-%m-%dT%H:%M}",
        "at": at,
        "title": title,
        "assignee": assignee,
        "caps": list(caps),
        "priority": priority,
        "objective": objective,
        "acceptance": list(acceptance),
        "constraints": list(BASE_CONSTRAINTS) + list(constraints),
        "allowed_actions": list(allowed),
        "kind": kind,
        "group": group,
        "depends_group": depends_group,
    }


# ---------------------------------------------------------------- 슬롯 정의

def _kn(day, hhmm):
    at = _at(day, hhmm)
    return _item(
        "kn", at,
        f"[정기·코난] dev.invia.co.kr 복합 청첩장 생성·삭제 QA 및 invia 헬스체크 ({day:%m-%d} {hhmm})",
        assignee="kn", caps=["qa", "login_audit", "generation_test", "health_check"],
        priority=65,
        objective=("dev.invia.co.kr에서 이미 로그인된 세션을 이용해 가능한 복잡한 형태(다양한 섹션·옵션 포함)로 청첩장을 생성·발행하고 "
                   "정상 노출 확인 후 테스트 청첩장 삭제까지 완료하며, invia.co.kr 운영 헬스체크를 수행한다. (가입·로그인 테스트 제외)"),
        acceptance=[
            "dev.invia.co.kr 에서 가입·로그인 테스트는 건너뛰고, 이미 로그인된 상태로 대시보드·생성 흐름에 진입한다.",
            "가능한 복잡한 형태(예: 커스텀 옵션, 갤러리/이미지, 예식장·지도, 계좌/연락처, 방명록·참석여부 등 주요 섹션을 가급적 많이 활성화·입력)로 테스트 청첩장을 생성해 발행까지 완료한다. (실제 개인정보·실명 대신 가명/테스트 값 사용)",
            "발행된 공유 링크가 실제로 정상 렌더링되는지 직접 열어 확인한 뒤, 테스트에 성공했으면 해당 테스트 청첩장을 삭제해 대시보드에 더미가 남지 않도록 정리한다.",
            "invia.co.kr 주요 경로(홈, 모바일 청첩장 샘플/갤러리, 생성 시작)의 응답 상태와 응답 시간을 확인한다.",
            "실패·UX 버그·오류가 있으면 결과 보고서에 증상·재현 절차·오류 메시지·확인 시각을 상세히 적어 제출한다(총괄 lmb가 머스크에게 수정 일감으로 전달).",
            "문제가 없으면 점검 범위와 생성·발행·삭제 성공 여부를 1~3줄로 결과에 남긴다.",
        ],
        constraints=[
            "운영(invia.co.kr)의 실사용자 청첩장 데이터는 조회·수정·삭제하지 않는다. 테스트 생성·삭제는 dev.invia.co.kr 에서 본인이 만든 테스트 건에만 한다.",
            "점검용 계정 비밀번호를 결과·로그에 적지 않는다.",
            "발견한 문제를 직접 고치거나 배포하지 않는다. 수정은 머스크(msk) 담당이다.",
        ],
        allowed=["dev.invia.co.kr·invia.co.kr 브라우저/HTTP 점검", "dev 테스트 청첩장 생성·삭제", "결과 제출(v1_submit_task_result)"],
    )


def _cue_items(day, hhmm):
    at = _at(day, hhmm)
    ts = f"({day:%m-%d} {hhmm})"
    out = []
    out.append(_item(
        "cue-seo", at, f"[정기·큐] SEO·경쟁사 동향 조사 {ts}",
        caps=["growth_research", "seo_research"], priority=50,
        objective="인비아(invia.co.kr)의 sitemap.xml 갱신 현황과 Google 검색 노출(색인·일반 검색 미노출) 원인 및 실행 가능한 개선 방안을 집중 조사해 정리한다.",
        acceptance=[
            "invia.co.kr/sitemap.xml 및 주요 공개 페이지의 Google 검색 노출/색인 한계 원인과 구조적 개선 포인트(메타·구조화 데이터·내부 링크·사이트맵 최신화 등)를 확인한다.",
            "항목마다 근거 링크와 확인 날짜를 적고, 확인된 사실과 추정을 구분한다.",
            "코딩 풀(머스크·잡스·코난)이 바로 PR로 고칠 수 있는 인비아 사이트맵·구글 노출 개선 과제를 우선순위와 함께 1~3건 적는다.",
        ],
        constraints=[
            "경쟁사 사이트에 로그인·결제·가입을 하지 않는다. 공개된 페이지만 본다.",
            "자사 홍보에 인용할 수 없는 외부 AI 요약 문구를 근거로 삼지 않는다.",
            "매번 invia.co.kr/robots.txt·sitemap.xml을 단순 반복 확인하지 말고, 직전 대비 달라진 점과 실제 개선할 기술/키워드 과제만 적는다.",
        ],
        allowed=["공개 웹 검색·조회", "결과 제출(v1_submit_task_result)"],
    ))
    out.append(_item(
        "cue-design", at, f"[정기·큐] 경쟁사 디자인·VoC → 기능 제안 {ts}",
        caps=["growth_research", "competitor_design", "voc_research"], priority=50,
        objective="경쟁 모바일 청첩장·초대장 서비스의 디자인·UX와 공개 후기(VoC)를 조사해 인비아 기능 제안으로 정리한다.",
        acceptance=[
            "경쟁 서비스 2곳 이상의 화면 흐름과 디자인 특징을 요약한다.",
            "공개 후기·커뮤니티에서 반복되는 불만·요청을 근거 링크와 함께 3건 이상 뽑는다.",
            "각 요청을 '무엇을·왜·예상 난이도' 형태의 인비아 기능 제안 1~3건으로 정리한다.",
        ],
        constraints=[
            "후기 작성자의 이름·연락처 등 개인정보를 옮겨 적지 않는다.",
            "디자인을 그대로 베끼자는 제안이 아니라 인비아 맥락의 개선 제안으로 쓴다.",
            "먼저 invia.co.kr/faq 및 /gallery에서 이미 있는 기능(예: 행사 다음날 계좌 자동 숨김 등)은 제외하고, 실제로 없는 뾰족한 기능/UX만 제안한다.",
        ],
        allowed=["공개 웹 검색·조회", "결과 제출(v1_submit_task_result)"],
    ))
    out.append(_item(
        "cue-inbound", at, f"[정기·큐] 지식인·블로그 유입 기회 포착 {ts}",
        caps=["growth_research", "inbound_opportunity"], priority=50,
        objective="지식인·블로그에서 인비아로 유입될 수 있는 질문·키워드 기회를 찾아 정리한다.",
        acceptance=[
            "최근 질문·글 중 인비아가 답할 수 있는 주제 3건 이상을 링크와 함께 정리한다.",
            "검색 유입 가능성이 높은 키워드와 그 이유를 적는다.",
            "직접 답글·댓글은 달지 않는다. 답변이 필요해 보이면 초안만 제안한다.",
        ],
        constraints=[
            "본인·회사 명의로 남는 게시판 답글은 직접 달지 않는다(초안만).",
            "상대 질문에 개인정보를 요구하지 않는다.",
        ],
        allowed=["공개 웹 검색·조회", "답변 초안 작성(게시 금지)", "결과 제출(v1_submit_task_result)"],
    ))
    return out


def _hmc_items(day, hhmm):
    at = _at(day, hhmm)
    ts = f"({day:%m-%d} {hhmm})"
    group = f"hmcjs:{at:%Y-%m-%dT%H:%M}"
    hmc = _item(
        "hmc", at, f"[정기·한문철] 스레드·검색·Vercel 분석 + 바이럴 기획 {ts}",
        assignee="hmc", caps=["analyze", "viral_plan"], priority=55, group=group,
        objective=("스레드·검색·Vercel 지표를 분석하고 이번 슬롯의 바이럴 기획안 1건을 만든다. "
                   "결과는 잡스(js)가 ChatGPT 교차검증을 거쳐 프리지아(sia)에게 전달한다."),
        acceptance=[
            "직전 발행 대비 스레드 노출·반응(조회·좋아요·답글·프로필 방문), 검색 유입, Vercel 배포·방문 지표를 확인해 3줄 이내로 요약한다.",
            "네이버 7개 키워드(invia.co.kr·무료 모바일 청첩장·모바일 청첩장 무료·초대장 무료 제작·모바일 초대장 무료·무료 청첩장·무료 초대장)와 구글 3개 키워드(invia.co.kr·무료 모바일 청첩장·초대장 무료 제작)의 실제 검색 노출 순위(페이지/순위 및 AI 브리핑 노출 여부)를 확인해 표/목록으로 기록한다.",
            "이번 슬롯 바이럴 기획 1건을 소재·훅 문장·게시 채널·예상 반응 형태로 정리한다.",
            "분석·기획만 한다. SNS 발행은 프리지아(sia) 몫이므로 직접 게시하지 않는다.",
        ],
        constraints=[
            "숫자를 추정해 부풀리지 않는다. 확인한 값과 추정을 구분해 표기한다.",
            "실사용자 개인정보를 결과에 옮기지 않는다.",
            "실제 이름(라니·고관우)을 홍보 문구에 쓰지 않는다.",
        ],
        allowed=["스레드·검색·Vercel 지표 조회", "결과 제출(v1_submit_task_result)"],
    )
    js = _item(
        "js", at, f"[정기·잡스] 바이럴 기획 교차검증 → 프리지아 전달 {ts}",
        assignee="js", caps=["cross_verify", "gpt_cross_check"], priority=52,
        group=group, depends_group=group, kind="EXECUTE",
        objective="한문철(hmc)의 분석·바이럴 기획을 ChatGPT로 교차검증하고, 검증된 기획 1건을 프리지아(sia)가 바로 쓸 수 있게 정리한다.",
        acceptance=[
            "원본 기획의 주장·수치·근거를 ChatGPT 에 넣어 반박·보완점을 받고, 수용·기각을 이유와 함께 적는다.",
            "최종 기획을 훅 문장·본문 초안·게시 채널 형태로 1건 정리한다.",
            "원본과 결론이 달라졌으면 차이를 명시한다.",
        ],
        constraints=[
            "ChatGPT 에 사용자 개인정보·계정 정보를 넣지 않는다.",
            "교차검증 없이 원본을 그대로 통과시키지 않는다.",
        ],
        allowed=["ChatGPT 교차검증", "결과 제출(v1_submit_task_result)"],
    )
    return [hmc, js]


def _hmc_review(day, hhmm):
    """매일 23:30 KST — 한문철 일일 회고 → 학습 제안(learning_proposals) 제출."""
    at = _at(day, hhmm)
    return _item(
        "hmc-review", at,
        f"[정기·한문철] 일일 회고 → 학습 제안 제출 ({day:%m-%d} {hhmm})",
        assignee="hmc", caps=["analyze", "plan"], priority=55,
        objective=(
            f"{day:%Y-%m-%d}(dateKey) 하루 동안 완료·실패·보류된 일감, PR 리뷰 지적사항, 오류 원인을 돌아보고 "
            "재발 방지·효율 개선을 위한 학습 제안(learning_proposals) 1~3건을 작성해 v1_submit_learning_proposal 로 직접 제출한다."
        ),
        acceptance=[
            "v1_list_agent_tasks 로 오늘(KST 00:00~23:30) 내가 수행한 일감을 확인하고 완료·실패·보류(대기 포함) 건수를 집계한다.",
            "실패·반려·재작업이 있었던 건은 원인(오류 메시지·빠뜨린 단계·도구 한계)을 건별 1줄로 정리한다.",
            "내가 볼 수 있는 오늘의 결과 보고서(v1_list_reports)·이벤트·PR 리뷰 지적사항에서 반복되는 지적·오류 패턴을 뽑는다. 볼 수 없는 데이터(다른 에이전트의 비공개 일감 등)는 추정하지 말고 '확인 불가'로 적는다.",
            "위 근거에서 재발 방지·효율 개선 제안 1~3건을 만든다. 각 제안은 kind(directive·research_method·report_format·assignment_weight·procedure 중 하나), 제목(200자 이내), 근거(오늘 확인한 사실, 8000자 이내), 적용 대상(target_entity_id 또는 null), 기대 효과, baseline(비어 있지 않은 JSON 객체 — 오늘 측정한 현재 값, 예: {\"dateKey\":\"...\",\"metric\":\"실패 건수\",\"value\":3}), sample({\"minSampleSize\": 3~7}), success_criteria·failure_criteria(각각 비어 있지 않은 JSON 객체, 지표명·숫자), rollback_version(200자 이내)을 갖춘다.",
            "v1_submit_learning_proposal 로 제안별 1건씩 제출한다(웹 앱 `학습·평가`(/learning)의 '학습 제안 등록' 폼을 써도 된다). p_request_id 는 제안마다 UUID 하나를 만들어 쓰고, 재시도 때는 같은 값을 다시 쓴다(중복 방지).",
            "제출 전 v1_list_learning_proposals 로 같은 제목·같은 취지의 기존 제안이 있는지 확인하고, 있으면 새로 만들지 않는다.",
            "결과 보고서에 제안별 proposal id·state(proposed)·한 줄 요약과, 사용자가 볼 화면(웹 '학습·평가' /learning)을 적는다. RPC 가 실패하면 오류 코드·메시지와 함께 위 항목을 구조화 JSON 으로 결과에 남겨 총괄(lmb)이 대신 등록할 수 있게 한다.",
            "오늘 학습할 만한 실패·개선점이 없으면 억지 제안을 만들지 않고 '제안 없음'과 그 근거(수행 건수·실패 0건 등)를 남긴다.",
        ],
        constraints=[
            "제안은 오늘 확인한 사실에 근거한다. 일반론·추측만으로 근거를 채우지 않는다.",
            "target_knowledge_id 는 본인 소유 기억이거나 null 만 쓴다. 다른 실행자의 기억·사용자 지시(user_directive) 변경 제안은 하지 않는다(서버가 거부한다).",
            "제안(state=proposed)까지만 한다. 스스로 평가·승격(evaluate/promote)·원복하지 않는다. 승인은 사용자 몫이다.",
            "minSampleSize 는 며칠 안에 실제 관측으로 채울 수 있는 작은 값(3~7)으로 잡아, 사용자가 한 번에 평가·승인할 수 있게 한다.",
            "비밀번호·토큰·개인정보·실사용자 데이터를 근거·본문에 쓰지 않는다.",
            "PR 머지·배포·데이터 삭제를 하지 않는다.",
            "같은 제안을 매일 반복 제출하지 않는다(중복 확인 후 새 근거가 있을 때만).",
        ],
        allowed=[
            "오늘 일감·보고서·이벤트 조회",
            "GitHub PR 리뷰·코멘트 읽기(읽기 전용)",
            "v1_submit_learning_proposal 제출",
            "결과 제출(v1_submit_task_result)",
        ],
    )


def _sia_items(day, hhmm):
    at = _at(day, hhmm)
    ts = f"({day:%m-%d} {hhmm})"
    if hhmm == "20:00":
        return [_item(
            "sia-feed", at, f"[정기·프리지아] 정규 피드 발행 {ts}",
            assignee="sia", caps=["sns_publish", "threads_feed"], priority=60,
            objective="인비아 스레드(@invia_official) 정규 피드 1건을 작성·검수·발행한다.",
            acceptance=[
                "소재를 고르고 초안을 쓴 뒤 말투 규칙으로 자체 검수해 기준 점수(90점 이상)를 넘긴 원안을 발행한다.",
                "발행 후 게시물 링크와 반응 확인 시각을 결과에 남긴다.",
                "하루 피드 상한(2건)을 넘기지 않는다. 답글·피드·링크 타래 합산 24시간 8건 가드레일도 함께 지킨다.",
                "링크 타래는 정규 0건, 필요할 때만 1건까지 쓴다(외부 링크 반복 첨부는 스팸 판정 위험).",
            ],
            constraints=[
                "채널은 스레드 @invia_official 단일 채널만 쓴다(인스타·유튜브·블로그 사용 금지).",
                "말투 규칙: [공감]+[무료·개인정보] 고정 공식, AI 추천체·최상급 표현·단정 금지. 안내문처럼 읽히면 다시 쓴다.",
                "실제 이름(라니·고관우)과 확인되지 않은 수치를 쓰지 않는다.",
            ],
            allowed=["스레드 접속·발행", "결과 제출(v1_submit_task_result)"],
        )]
    return [_item(
        "sia-reply", at, f"[정기·프리지아] 스레드 답글 발행 {ts}",
        assignee="sia", caps=["comment_reply", "threads_feed"], priority=55,
        objective="인비아 스레드 답글을 V3 단일 트랙으로 1회차 작성·발행한다(후보 선별 → 작성 → 검수 → 발행).",
        acceptance=[
            "이번 회차 후보를 선별하고, 이미 답글한 계정은 제외한다.",
            "V3 말투 규칙을 지켜 작성·검수한 뒤 발행하고, 회차 번호·게시물 링크·대상 계정을 결과에 남긴다.",
            "경쟁사·홍보성 계정, 정치·시사 논쟁 글은 제외한다.",
            "회차당 적격 후보가 1건이면 1건만 발행하고, 없으면 이 회차는 건너뛴다(0건이 정상). 기준을 완화하거나 시간대를 억지로 옮기지 않는다.",
            "성과는 답글별 T+24시간 조회·프로필 방문으로 남긴다(누적 조회는 12/21부터 구조적 하락 예정).",
        ],
        constraints=[
            "채널은 스레드 @invia_official 단일 채널만 쓴다.",
            "말투 규칙: [공감]+[무료·개인정보] 고정 공식, AI 추천체·최상급·단정 금지.",
            "기답글 계정에 중복 답글하지 않는다. 같은 계정 반복 답글로 스팸 신고를 만들지 않는다.",
            "24시간 쓰기(답글+피드+링크 타래) 합산 8건을 넘기지 않고, 같은 60분 안에 2건을 넘기지 않는다(최소 5분 간격). 11/22 다건·단간격 게시로 19시간 업로드 제한이 있었던 이력 반영.",
            "플랫폼 한도(Threads 답글 1,000·게시물 250/24h)는 훨씬 넉넉하므로, 발행량을 정하는 제약은 후보 공급과 위 안전선이다.",
            "실제 이름(라니·고관우)을 쓰지 않는다.",
        ],
        allowed=["스레드 접속·답글 발행", "결과 제출(v1_submit_task_result)"],
    )]


def _invia_reels(day, hhmm):
    """매일 12:00·15:00·17:00 KST — 인비아 릴스 탐색→프롬프트→영상 생성→DB 등록 통합 1건(민희진 전담).

    2026-12-14 사용자 확정: 3단계 바통터치(mhj→js→mjh)로 쪼개지 않고 한 사람이 끝까지 하는 통합 일감 1건.
    """
    at = _at(day, hhmm)
    ts = f"({day:%m-%d} {hhmm})"
    return _item(
        "reels", at,
        f"[정기·릴스제작] @invia_film 인스타 탐색·제미나이 영상 생성·DB 업로드 {ts}",
        assignee="mhj", caps=["growth_research"], priority=58,
        objective=(
            "인비아 인스타(@invia_film) 감성 릴스 레퍼런스를 찾아 어울리는 invia.co.kr 청첩장을 매칭하고, "
            "제미나이(Veo)용 영상 프롬프트를 만들어 영상을 생성·다운로드한 뒤, "
            "teambred.official 구글 드라이브에 업로드해 공유 링크를 뽑아 결과 보고로 제출한다(DB 등록은 보고 후 총괄이 처리)."
        ),
        acceptance=[
            "① 사전 확인(총괄 측 완료): 이 슬롯의 public.invia_videos 기존 영상 중복 여부는 일감 배정 시 이미 확인(0건)됐으므로 민희진은 DB를 따로 조회하지 않고 바로 진행한다.",
            "② @invia_film 인스타에서 감성·몽글한 릴스 레퍼런스를 1건 이상 찾아 링크·분위기·구도·캡처 포인트를 요약하고, 어울리는 invia.co.kr 청첩장 템플릿/샘플 URL을 함께 정리한다.",
            "③ 위 레퍼런스로 제미나이(Veo)에 최적화된 영상 프롬프트를 작성한다. 한글 자막·텍스트가 뭉개지지 않도록 감성 배경·무드·카메라 움직임·길이 중심으로 쓰고, 청첩장 화면이 필요하면 캡처 이미지를 첨부하는 가이드를 프롬프트에 함께 남긴다.",
            "④ 제미나이 웹(이미 로그인된 세션)에 프롬프트를 넣어 영상을 생성하고 .mp4 로 다운로드한다. 로그인이 풀려 있으면 다른 계정으로 우회하지 말고 '제미나이 로그인 필요'를 차단 사유로 즉시 결과 보고한다.",
            "⑤ 영상을 teambred.official@gmail.com 구글 드라이브의 인비아 릴스 폴더(없으면 새로 만들기)에 업로드하고, '링크가 있는 사용자 누구나(뷰어)'로 공유 설정해 공유 링크를 받는다. Supabase Storage에는 영상을 올리지 않는다(용량 절약).",
            "⑥ 공유 링크(예: https://drive.google.com/file/d/<fileId>/view)와 드라이브 파일명·파일 ID를 확인하고, 로그아웃/시크릿 상태에서 링크가 열리는지 한 번 확인한다.",
            "⑦ 결과 보고(v1_submit_task_result)에 아래 필드를 모두 적어 제출한다 — title(릴스 한 줄 제목), slot_at(이 슬롯 시각), reference_url, invia_template_url, prompt(실제 쓴 프롬프트), video_url(구글 드라이브 공유 링크), storage_path(드라이브 파일명/파일 ID), note(생성 모델·길이·드라이브 폴더). public.invia_videos 테이블 INSERT는 보고를 받은 총괄(lmb)이 처리한다.",
            "⑧ 한문철(hmc)이 정리한 P0 적격 답글 필터링 기준과 최근 스레드·릴스 성과 인사이트(반응 좋은 훅·포맷)를 참고한다.",
        ],
        constraints=[
            "이 슬롯은 영상 제작·드라이브 저장만 수행한다. @invia_film SNS 게시는 18:30 피드 슬롯에서 처리한다.",
            "드라이브는 teambred.official@gmail.com 계정에만 올린다(본인 계정 드라이브에 중복 보관하지 않는다).",
            "실제 이름(라니·고관우)을 영상·프롬프트·제목에 넣지 않는다. 확인되지 않은 수치·후기를 넣지 않는다.",
            "제미나이 로그인이 풀렸거나 생성이 차단되면 우회·다계정 시도로 넘어가지 않고 차단 사유로 보고한다.",
            "Supabase Storage 에 영상 파일을 업로드하지 않는다(용량·비용).",
            "민희진은 public.invia_videos DB에 직접 접근하지 않는다(권한 없음). 드라이브 공유 링크까지 뽑아 결과 보고로 제출하면 총괄이 DB에 적재한다.",
        ],
        allowed=[
            "@invia_film·인스타 공개 릴스 열람",
            "invia.co.kr 템플릿·샘플 열람",
            "제미나이(Veo) 웹 영상 생성·다운로드",
            "teambred.official 구글 드라이브 업로드·공유 링크 발급",
            "결과 제출(v1_submit_task_result)",
        ],
    )


def _mhj_sns_items(day, hhmm):
    """매일 11:30·16:00·21:00 답글(비웨딩 모임·파티·기념일) + 18:30 피드 — 민희진(@invia_film) 스레드·인스타 홍보."""
    at = _at(day, hhmm)
    ts = f"({day:%m-%d} {hhmm})"
    if hhmm == "18:30":
        return [_item(
            "mhj-feed", at, f"[정기·민희진] @invia_film 스레드·인스타 피드 발행 {ts}",
            assignee="mhj", caps=["growth_research"], priority=58,
            objective="인비아 @invia_film 스레드·인스타 계정에 감성 피드/릴스 1건을 발행한다.",
            acceptance=[
                "제작 완료된 invia_film 릴스 영상이 있으면 스레드 @invia_film과 인스타 @invia_film에 함께(또는 스레드 우선) 올리고, 영상이 없는 날은 웨딩·초대장 감성 숏피드 1건을 스레드 @invia_film에 발행한다.",
                "발행 후 게시물 링크(스레드·인스타)와 본문 요약을 결과 보고(v1_submit_task_result)에 남긴다.",
                "하루 피드 상한(2건)과 24시간 쓰기 합산 8건 가드레일을 지킨다.",
            ],
            constraints=[
                "@invia_film 감성 영상·분위기 기록 계정 톤을 유지하고, 딱딱한 안내문·AI 추천체·최상급 표현을 쓰지 않는다.",
                "실제 이름(라니·고관우)과 확인되지 않은 수치를 쓰지 않는다.",
            ],
            allowed=["스레드 @invia_film·인스타 @invia_film 발행", "결과 제출(v1_submit_task_result)"],
        )]
    return [_item(
        "mhj-reply", at, f"[정기·민희진] @invia_film 스레드 답글 발행 {ts}",
        assignee="mhj", caps=["growth_research"], priority=55,
        objective="인비아 @invia_film 스레드 계정에 감성 계정 톤의 대화형 답글 1건을 작성·발행한다.",
        acceptance=[
            "비웨딩 모임·파티·기념일 글 중 적격 후보 1건을 고른다 — ① 연말 홈파티·송년회·크리스마스 모임 준비 ② 돌잔치·백일·생일파티·베이비샤워 ③ 브라이덜샤워·동창회·원데이클래스·소모임·전시/공연 초대 ④ 감성 사진·영상 기록·모임 공지 고민 글(없으면 이 회차는 건너뛰고 0건 정상 보고).",
            "결혼·예비부부·모바일 청첩장 중심 글은 프리지아(@invia_official) 담당이므로 민희진은 프리지아와 겹치지 않는 비웨딩 모임·파티·감성 초대장 풀에서만 발굴한다.",
            "프리지아(@invia_official)가 이미 답글을 달았거나 @invia_film이 이미 답글한 원글·계정은 제외한다.",
            "한문철(hmc)이 정리한 P0 적격 답글 필터링 기준과 최근 스레드·릴스 성과 인사이트(반응 좋은 훅·포맷)를 참고한다.",
            "감성 영상·분위기 기록 계정(@invia_film) 톤으로 자연스럽게 공감하고 필요할 때만 invia.co.kr·@invia_film을 흘린다.",
            "발행 후 게시물 링크·대상 계정·작성 문구를 결과 보고(v1_submit_task_result)에 남긴다.",
        ],
        constraints=[
            "채널은 스레드 @invia_film을 사용한다.",
            "결혼·예비부부·모바일 청첩장·식전영상 글은 다루지 않는다(프리지아 몫). 비웨딩 모임·파티·기념일·감성 기록 글만 다룬다.",
            "@invia_official과 겹치는 딱딱한 홍보문·안내문·AI 추천체·최상급·단정을 쓰지 않는다.",
            "24시간 쓰기(답글+피드) 합산 8건을 넘기지 않고, 같은 60분 안에 2건을 넘기지 않는다(최소 5분 간격).",
            "실제 이름(라니·고관우)과 확인되지 않은 수치를 쓰지 않는다.",
        ],
        allowed=["스레드 @invia_film 답글 발행", "결과 제출(v1_submit_task_result)"],
    )]


def _vooy_items(day, hhmm):
    at = _at(day, hhmm)
    return [_item(
        "vooy", at, f"[정기·부이] 전 채널 응모·추첨 수집 ({day:%m-%d} {hhmm})",
        caps=["collect_all", "channel_scrape"], priority=40,
        objective="전 채널에서 진행 중인 무료 응모·추첨을 수집해 키링(keyring-triage) 풀에 넘긴다.",
        acceptance=[
            "이번 슬롯에서 새로 발견한 응모·추첨 건을 제목·링크·마감일·참여 조건과 함께 수집한다.",
            "중복·마감·조건 판단은 하지 않고 원본 그대로 넘긴다(정제는 키링 담당).",
            "수집 건수와 확인한 채널을 1줄로 남긴다.",
        ],
        constraints=[
            "로그인·가입·결제가 필요한 곳은 수집 목록에 조건으로 표시만 하고 진행하지 않는다.",
            "응모를 대신 제출하지 않는다. 수집만 한다.",
        ],
        allowed=["공개 이벤트 페이지 수집", "결과 제출(v1_submit_task_result)"],
    )]


def _keyring_items(day, hhmm):
    at = _at(day, hhmm)
    return [_item(
        "keyring", at, f"[정기·키링] 응모 정리·장도연 전달 ({day:%m-%d} {hhmm})",
        caps=["apply_triage", "dedupe_filter", "handoff_jdy"], priority=45,
        objective="부이(vooy-collect)가 수집한 응모 건의 중복·마감·조건을 정제해 장도연(jdy)에게 접수 가능한 건만 넘긴다.",
        acceptance=[
            "정제 대상은 이 일감 payload의 items(수집 원문)를 쓴다. items가 비어 있으면 직전 부이 보고서 body.items로 폴백한다(A31).",
            "중복 제거, 마감 지난 건 제외, 조건 미충족 표시를 거친 목록을 만든다.",
            "접수 가능 건을 마감 임박 순으로 정렬해 장도연(jdy)에게 전달한다.",
            "제외·보류 건은 사유와 함께 남긴다. 판단이 애매한 건은 '제외'가 아니라 '보류'로 넘긴다.",
        ],
        constraints=[
            "AI 대리 응모를 금지하는 이벤트, 회원가입·로그인 필수 건은 접수 대상에서 제외하고 사유를 남긴다.",
            # 2026-12-15 사용자 확정: 유튜브 이벤트도 장도연이 직접 응모한다(@reamc9466).
            "유튜브 구독·좋아요·댓글 이벤트는 보류하지 않고 개인 계정 @reamc9466으로 직접 응모 대상에 포함한다. "
            "'로그인 필요'를 이유로 빼지 않는다(2026-12-16부터). (@invia_official 채널은 이벤트 참여에 절대 사용하지 않는다.)",
            "주관식/의견 문항이 있다는 이유로는 접수 대상에서 빼지 않는다. 문항 작성은 장도연(jdy) 몫이다(2026-12-15 확정).",
            "응모를 직접 제출하지 않는다. 접수는 장도연(jdy) 몫이다.",
        ],
        allowed=["수집 목록 정제", "장도연에게 전달", "결과 제출(v1_submit_task_result)"],
    )]


def _jdy_items(day, hhmm):
    """장도연(jdy) 응모 접수 슬롯.

    유튜브 구독·좋아요·댓글 이벤트도 2026-12-16부터 직접 응모 대상이다(개인 계정 @reamc9466,
    @invia_official 채널은 이벤트 참여에 쓰지 않는다).
    """
    at = _at(day, hhmm)
    return [_item(
        "jdy", at, f"[정기·장도연] 응모 접수·당첨 확인 ({day:%m-%d} {hhmm})",
        assignee="jdy", caps=["apply_submit", "winner_check", "claim_deadline"], priority=55,
        objective="키링이 정제해 넘긴 응모 건을 접수하고(폼 응모는 비로그인으로, 유튜브는 개인 계정 @reamc9466으로 참여), 당첨자 발표·수령 마감을 확인한다.",
        acceptance=[
            "정제된 미접수 건을 마감 임박 순으로 접수하고 건별 결과(접수/보류/제외)와 사유를 남긴다.",
            "오늘 발표 예정·수령 마감 임박 건을 확인해 사용자 확인이 필요한 항목을 정리한다.",
            "AI 대리 응모 금지, 회원가입·로그인 필수, 과도한 개인정보 요구 건은 제외하고 사유를 남긴다.",
            # 2026-12-15 사용자 확정: 유튜브 구독·좋아요·댓글 이벤트도 장도연이 직접 응모한다(@reamc9466).
            "유튜브 구독·좋아요·댓글 이벤트도 보류하지 않고 개인 계정 @reamc9466으로 직접 응모한다. "
            "(@invia_official 채널은 이벤트 참여에 절대 사용하지 않는다.)",
            # 2026-12-15 사용자 확정: 주관식이 있다는 이유로 보류하지 않는다.
            "일반 만족도 조사·이벤트 폼의 짧은 주관식/의견 문항은 보류하지 않고 서비스·행사 맥락에 맞는 무난하고 자연스러운 한국어 문구로 채워 제출한다.",
        ],
        constraints=[
            "집 주소 등 수령 정보가 필요한 폼은 제출하지 않는다. 내용을 채워 두고 사용자 확인 대기로 남긴다.",
            "본인인증·문자 인증 단계는 대신 통과하지 않고 사용자에게 요청한다.",
            "유료 배송비·구매가 필요한 응모는 접수 전에 비용을 보고한다.",
            # 2026-12-15 사용자 확정: 주관식은 보류 사유가 아니다(위 예외만 그대로 유지).
            "주관식/의견 문항이 있다는 이유로는 보류·제외하지 않는다. 문항은 서비스·행사 맥락에 맞는 무난하고 자연스러운 한국어 1~2문장으로 작성해 그대로 제출한다.",
            "단, 'AI 응답·AI 대리 제출 금지'가 명시된 건, 집 주소 등 수령 정보 필수 건, 유료 구매·기부 결제 건, "
            "본인 경험 인증(계좌·영수증 캡처 등) 요구 건은 기존대로 접수하지 않고 제외 또는 보류로 남긴다.",
            # 2026-12-16부터: 유튜브는 '로그인 필수' 제외에 걸리지 않는다(사용자 본인 계정으로 참여).
            "단, 유튜브 구독·좋아요·댓글 이벤트는 위 '회원가입·로그인 필수' 제외에 해당하지 않는다 — "
            "사용자 본인 개인 계정 @reamc9466으로 참여하는 응모 대상이므로 보류하지 않고 직접 응모한다. "
            "참여는 항상 @reamc9466으로 하며 @invia_official 채널은 이벤트 참여에 절대 쓰지 않는다.",
        ],
        allowed=["비로그인 응모 폼 접수", "유튜브 구독·좋아요·댓글 참여(@reamc9466)", "당첨자 발표·수령 마감 확인", "결과 제출(v1_submit_task_result)"],
    )]


def slots_for_day(day):
    items = []
    for h in range(24):
        items.append(_kn(day, f"{h:02d}:00"))
    for hhmm in ("10:00", "15:00", "18:00", "21:00"):
        items.extend(_cue_items(day, hhmm))
    for hhmm in ("10:00", "15:00", "18:00", "21:00"):
        items.extend(_hmc_items(day, hhmm))
    # 한문철: 매일 23:30 일일 회고 → 학습 제안 제출
    items.append(_hmc_review(day, "23:30"))
    # 2026-12-15 한문철 전략 확정: 답글 3슬롯(10:30·13:30·19:30) + 피드 1슬롯(20:00).
    # 16:30은 정규 제외(예비 교체 후보), 07:30·22:30 제외.
    for hhmm in ("10:30", "13:30", "19:30", "20:00"):
        items.extend(_sia_items(day, hhmm))
    # 인비아 릴스 제작: 매일 12:00·15:00·17:00 민희진(mhj) 전담 통합 1건씩 (2026-12-14 확정)
    for hhmm in ("12:00", "15:00", "17:00"):
        items.append(_invia_reels(day, hhmm))
    # 2026-12-15 민희진(@invia_film) 스레드·인스타 홍보: 답글 3슬롯(11:30·16:00·21:00) + 피드 1슬롯(18:30)
    for hhmm in ("11:30", "16:00", "18:30", "21:00"):
        items.extend(_mhj_sns_items(day, hhmm))
    # 부이: 09:00~21:00 15분 간격
    minute = 9 * 60
    while minute <= 21 * 60:
        items.append(_vooy_items(day, f"{minute // 60:02d}:{minute % 60:02d}")[0])
        minute += 15
    # 키링: 09:30~21:30 1시간 간격
    minute = 9 * 60 + 30
    while minute <= 21 * 60 + 30:
        items.append(_keyring_items(day, f"{minute // 60:02d}:{minute % 60:02d}")[0])
        minute += 60
    for h in range(10, 23):
        items.extend(_jdy_items(day, f"{h:02d}:00"))
    items.sort(key=lambda it: (it["at"], it["effect_key"]))
    return items


def due_items(now, lookback_min=LOOKBACK_MIN):
    """(now - lookback, now] 에 도래한 슬롯들. 어제/오늘 두 날짜만 훑는다."""
    start = now - timedelta(minutes=lookback_min)
    items = []
    for day in {start.date(), now.date()}:
        for it in slots_for_day(datetime(day.year, day.month, day.day, tzinfo=ac.KST)):
            if start < it["at"] <= now:
                items.append(it)
    return items


def existing_keys(keys):
    if not keys:
        return set()
    rows = ac.sql(
        "select effect_key from app_private.tasks where effect_key in ("
        + ",".join(ac.lit(k) for k in keys)
        + ");"
    )
    return {r["effect_key"] for r in rows}


def missing_items(items):
    if not items:
        return []
    existing = existing_keys([it["effect_key"] for it in items])
    return [it for it in items if it["effect_key"] not in existing]


def payload_of(it):
    payload = {
        "source": "recurring",
        "slot": it["slot"],
        "slotAt": it["at"].isoformat(),
        "dateKey": it["at"].strftime("%Y-%m-%d"),
        "objective": it["objective"],
        "acceptance": it["acceptance"],
        "constraints": it["constraints"],
        "allowed_actions": it["allowed_actions"],
        "generatedBy": "lmb",
    }
    # A31: 키링 일감에만 부이 보고서에서 모은 응모 건 원문을 싣는다.
    # 0건이면 items: [] 를 넣어 키 누락과 구분한다.
    summary = it.get("payload_items")
    if summary is not None:
        payload["items"] = list(summary.get("items") or [])
        payload["truncated"] = bool(summary.get("truncated"))
    return payload


def attach_keyring_payload(items):
    """키링 슬롯 일감 payload 에 직전 부이 보고서의 응모 건을 채운다(다른 슬롯은 그대로)."""
    for it in items:
        if it["slot"] != "keyring" or it.get("payload_items") is not None:
            continue
        summary = ki.keyring_payload(it["at"], ac.sql)
        it["payload_items"] = summary
        note = ki.objective_note(summary)
        if note:
            it["objective"] = (it["objective"] + " " + note)[:2000]  # tasks_objective_len(2000)
    return items


def _insert_sql(it):
    status_sql = it.get("status_sql") or ac.lit(it["status"])
    assignee = ac.entity_id(it["assignee"]) if it["assignee"] else None
    return (
        "insert into app_private.tasks (title, kind, status, priority, objective, risk, "
        "verification_level, required_capabilities, assigned_to, depends_on, depth, "
        "author_agent_id, payload, effect_key, due_at) values ("
        f"{ac.lit(it['title'])}, {ac.lit(it['kind'])}, {status_sql}, {it['priority']}, "
        f"{ac.lit(it['objective'])}, 'LOW', 0, {ac.text_array(it['caps'])}, "
        f"{ac.uuid_or_null(assignee)}, {it['depends_on_sql']}, 0, "
        f"{ac.lit(ac.entity_id('lmb'))}::uuid, {ac.jsonb(payload_of(it))}, "
        f"{ac.lit(it['effect_key'])}, {ac.lit(it['at'].isoformat())}::timestamptz) "
        "on conflict (effect_key) where effect_key is not null do nothing returning id, effect_key;"
    )


def insert(items):
    """의존 그룹(한문철→잡스)을 고려해 한 트랜잭션으로 INSERT."""
    for it in items:
        it["status"] = "open"
        it["depends_on_sql"] = "'{}'::uuid[]"

    # 잡스(js)는 같은 슬롯의 한문철(hmc) 업무 결과 뒤에 시작한다.
    by_group = {}
    for it in items:
        if it.get("group") and not it.get("depends_group"):
            by_group[it["group"]] = it["effect_key"]
    for it in items:
        dep_group = it.get("depends_group")
        if not dep_group:
            continue
        it["status"] = "waiting_dependency"
        partner_key = by_group.get(dep_group)
        if partner_key:
            sub = f"(select id from app_private.tasks where effect_key = {ac.lit(partner_key)})"
        else:
            # 파트너가 이번 실행 창 밖에서 이미 만들어졌을 수 있다: 같은 슬롯 시각의 hmc 키를 찾는다.
            hmc_key = f"recur:hmc:{it['at']:%Y-%m-%dT%H:%M}"
            sub = f"(select id from app_private.tasks where effect_key = {ac.lit(hmc_key)})"
        it["depends_on_sql"] = (
            f"case when {sub} is null then '{{}}'::uuid[] else array[{sub}]::uuid[] end"
        )
        it["status_sql"] = f"case when {sub} is null then 'open' else 'waiting_dependency' end"

    stmts = ["begin;"]
    for it in items:
        stmts.append(_insert_sql(dict(it)))
    stmts.append("commit;")
    rows = ac.sql("\n".join(stmts))

    # 마지막 select 가 없으므로 created 목록은 effect_key 로 재조회한다.
    created = existing_keys([it["effect_key"] for it in items])
    return created


def render_human(items, missing):
    if not missing:
        return "도래한 슬롯 없음 또는 모두 이미 생성됨"
    lines = [f"도래 슬롯 {len(items)}건 중 미생성 {len(missing)}건"]
    for it in missing:
        who = it["assignee"] or ("풀:" + ",".join(it["caps"]))
        lines.append(f"- {it['at']:%m-%d %H:%M} [{LABEL[it['slot'].split('-')[0]]}] {it['title']} → {who} ({it['effect_key']})")
    return "\n".join(lines)


def main(argv=None):
    p = argparse.ArgumentParser(description="AURORA 정기 일감 디스패처")
    g = p.add_mutually_exclusive_group()
    g.add_argument("--dry-run", action="store_true", help="DB 쓰기 없이 미리보기")
    g.add_argument("--apply", action="store_true", help="실제 INSERT")
    p.add_argument("--at", help="기준 시각(ISO, 예: 2026-12-13T10:00:00). 없으면 지금(KST)")
    p.add_argument("--lookback", type=int, default=LOOKBACK_MIN, help="대상 창(분, 기본 15)")
    p.add_argument("--json", action="store_true", help="JSON 으로 출력")
    p.add_argument("--show-payload", action="store_true",
                   help="도래 슬롯의 실제 payload(키링이면 items 포함)를 JSON 으로 출력(DB 쓰기 없음)")
    args = p.parse_args(argv)

    if not args.dry_run and not args.apply:
        p.error("--dry-run 또는 --apply 중 하나가 필요합니다.")

    if args.at:
        now = resolve_now(args.at)
    else:
        now = now_kst()

    try:
        items = due_items(now, args.lookback)
        missing = missing_items(items)
        attach_keyring_payload(missing)
        if args.show_payload:
            # 이미 만들어진 슬롯이라도 "지금 만들었다면 들어갔을 payload"를 보여 준다.
            attach_keyring_payload(items)
        created = []
        if args.apply and missing:
            created = insert(missing)
    except ac.DBError as e:
        print(f"AURORA DB 오류: {e}", file=sys.stderr)
        return 2

    if args.show_payload:
        payloads = [{
            "effectKey": it["effect_key"],
            "slot": it["slot"],
            "alreadyExists": it["effect_key"] not in {m["effect_key"] for m in missing},
            "payloadBytes": len(json.dumps(payload_of(it), ensure_ascii=False).encode()),
            "payload": payload_of(it),
        } for it in items]
        print(json.dumps({
            "ok": True,
            "mode": "apply" if args.apply else "dry-run",
            "now": now.isoformat(),
            "lookbackMinutes": args.lookback,
            "payloads": payloads,
        }, ensure_ascii=False, indent=1))
    elif args.json:
        print(json.dumps({
            "ok": True,
            "mode": "apply" if args.apply else "dry-run",
            "now": now.isoformat(),
            "lookbackMinutes": args.lookback,
            "due": [{"effectKey": it["effect_key"], "title": it["title"]} for it in items],
            "missing": [{"effectKey": it["effect_key"], "title": it["title"]} for it in missing],
            "inserted": sorted(created),
        }, ensure_ascii=False, indent=1))
    else:
        print(render_human(items, missing))
        if args.apply:
            print(f"INSERT 완료: {len(created)}건(이미 있던 슬롯 포함 시 그 이하)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
