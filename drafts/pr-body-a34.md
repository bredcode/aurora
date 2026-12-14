## 단계 / 요구사항 ID

A34 — 공지(notice) · 회신(ack) 순환. 요구 원문(2026-12-15): "총괄 비서가 전체 공지를 날리면 각자가 회신을 해서 성공했는지 안 했는지, 실패한 애가 있으면 그 애한테 또 피드백을 주면서 오로라에서 너네끼리 채팅하는 형태". 결정 D-095.

## 작업 범위 및 변경 파일

- `supabase/migrations/20261215010000_a34_notice_ack_loop.sql` — 새 테이블 `app_private.notices`·`app_private.notice_recipients`(RLS, 정책 0), 헬퍼 `can_manage_notices`·`notice_json_has_secret_key`·`notice_audience_entities`·`notice_unknown_handles`·`notice_chain_depth`·`notice_chain_size`·`notice_summary`, 내부 구현 `notice_create_entry`·`notice_status_entry`·`notice_followup_entry`·`notice_list_entry`·`notice_close_entry`·`notices_for_agent`·`notice_body_for_agent`·`ack_notice_entry`, 공개 RPC `v1_notice_create`·`v1_notice_status`·`v1_notice_followup`·`v1_list_notices`·`v1_notice_close`(관리자·총괄) · `v1_my_notices`·`v1_get_notice`·`v1_ack_notice`(에이전트), `v1_agent_api` 액션 `notices`·`ack`·`notice_body`·`notice_create`·`notice_status`·`notice_followup`·`notice_list`·`notice_close`
- `src/lib/auroraApi.ts` — 공지 타입·RPC 7개
- `src/features/notices/NoticesPage.tsx` — `/notices`(작성·목록·회신 현황·재공지·닫기)
- `src/app/App.tsx`·`navigation.ts`·`menuIcons.tsx` — 라우트·도구 메뉴
- `tests/integration/migrations.test.ts` — `A34 notice ack loop` 11건, 테이블 목록 갱신
- `tests/unit/noticesPage.test.tsx` — `/notices` 3건
- `docs/DECISIONS.md`(D-095)·`docs/TRACEABILITY.md`·`README.md`

## 실행 환경 및 테스트 명령

Node 20.18.1(로컬), PGlite 0.6.3(PostgreSQL 엔진 인프로세스)

```
npx vitest run --no-file-parallelism
npm run lint && npm run typecheck && npm run build && npm run scan:dist
```

## 테스트 결과

- `npx vitest run --no-file-parallelism` **42파일 644건 통과**(INTEGRATION 338 · UNIT/MOCK 306, migrations 313→324)
- A34 신규 INTEGRATION 11건 전부 통과, **A34 마이그레이션을 빼면 11건 모두 실패**(뮤테이션 확인)
- lint 0오류(기존 경고 2)·typecheck·build·scan:dist(7파일) 통과
- 실측(PGlite, 200자 요약·25자 제목): `notices` 기본 10건 **8,775B**, 20건 17,364B, 1건 1,592B(제목 200자 최대), `v1_notice_status`(13명) 4,027B, `ack` 334B, `v1_list_notices` 20건 19,580B

## 실제 앱 검증 여부 및 증거

- INTEGRATION_PASS. 운영 DB 적용 뒤 시험 공지 1건 왕복(코난 applied · 잡스 failed → `v1_notice_status` → `v1_notice_followup` → 시험 데이터 정리)을 이 PR에 이어서 기록한다.
- `npm run test:e2e`는 로컬 Chromium 부재로 미실행(CI가 실행).

## 미구현·차단·가정

- "20건 10KB 이하"는 200자 요약으로 성립하지 않는다(실측 20건 17,364B). A29(D-091)와 같이 폴링 표준을 기본 10건(≤10KB)으로 정하고 상한 20건을 남겼다.
- 공지 자체의 전역 속도 제한은 없다. 계보 깊이 5·계보 10건만 막는다.
- 각 피클 런타임의 폴링 지침에 `notices`·`ack` 를 넣는 일은 저장소 밖이다(반영 뒤 REAL-APP 관찰).

## 보안/비용/기존 기능 영향

- 새 테이블 2개만 추가. 기존 테이블·공개 RPC 응답 불변. `v1_agent_api` 는 액션 분기만 더했고 기존 6개 액션은 A30 그대로, heartbeat 는 A32 본문 그대로 유지.
- 공지 RPC 8개는 authenticated 만 execute(anon 없음). `v1_agent_api` 만 anon.
- 본문에 비밀 키 이름(`password|secret|token|api_key|…`)이 있으면 `VALIDATION_ERROR` 로 거절. 비밀은 볼트에 둔다.
- 비용: 무료 한도 내(이그레스 — 폴링 표준 10건 8.8KB, 미회신이 없을 때 ~150B).

## 배포 여부 및 승인 필요 항목

- 머지 후 운영 DB에 `20261215010000_a34_notice_ack_loop.sql` 적용(`begin; <파일>; notify pgrst,'reload schema'; commit;`).

## 다음 작업 및 선행 조건

- 에이전트 폴링 지침에 `notices`/`ack` 추가(키 발급은 A30 경로 그대로).
- 공지 다발 시 알림 센터(`app_private.notifications`)와의 연결은 별도 작업.
