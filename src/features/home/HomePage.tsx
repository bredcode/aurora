import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useOperator, useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  bandBadge,
  bandLabel,
  formatPercent,
  taskStatusLabel,
} from '../admin/labels'
import { ApiFailure, Badge, Empty, Loading, Stat } from '../admin/ui'
import {
  loadPreferences,
  moveWidget,
  orderedVisibleWidgets,
  savePreferences,
  toggleWidget,
} from '../../lib/preferences'
import { resolvePublicEnv } from '../../lib/env'

const WIDGET_TITLES: Record<string, string> = {
  briefing: '브리핑',
  changes: '중요한 변화',
  failures: '실패·차단',
  approvals: '승인 대기',
  free: '무료 자원',
  today: '오늘 계획',
}

/**
 * `/home` — the default screen (§12.1): briefing, important changes, failures and
 * approvals.
 *
 * The briefing is the server's SQL aggregate. It is labelled as such: this
 * deployment has no summarising AI, so the screen never presents these numbers
 * as an AI-written summary (§12.3, T27).
 */
export function HomePage() {
  const env = resolvePublicEnv()
  const operator = useOperator()
  const [prefs, setPrefs] = useState(() => loadPreferences())
  const [settingsOpen, setSettingsOpen] = useState(false)

  const briefing = useEnvelope(
    operator.client,
    'home-briefing',
    () => auroraApi.getBriefing(operator.client!),
    { enabled: operator.isAdmin },
  )
  const ops = useEnvelope(
    operator.client,
    'home-ops',
    () => auroraApi.getOpsSummary(operator.client!),
    { enabled: operator.isAdmin },
  )

  const update = (next: typeof prefs) => {
    setPrefs(next)
    savePreferences(next)
  }

  const visible = useMemo(() => orderedVisibleWidgets(prefs), [prefs])
  const facts = briefing.data?.facts
  const observation = briefing.data?.observation

  return (
    <>
      <section className="page-head" aria-labelledby="home-title">
        <p className="page-eyebrow">AURORA · P8 관리자 운영센터</p>
        <h1 id="home-title" className="page-title">
          오늘의 운영 상태
        </h1>
        <p className="page-lead">
          브리핑은 서버가 실제 행으로 계산한 집계입니다. 요약 AI가 없으므로 AI가 쓴 요약으로 표시하지 않습니다.
          승인·실패·무료 자원은 관측 시각과 함께 보여 주고, 확인하지 못한 값은 비워 둡니다.
        </p>
        <div className="btn-row">
          <Link className="btn btn--primary" to="/tasks">
            업무 대기열 열기
          </Link>
          <Link className="btn" to="/notifications">
            알림 센터
          </Link>
          <Link className="btn" to="/agent">
            AI 워커 화면 열기
          </Link>
          <Link className="btn" to="/settings">
            설정
          </Link>
        </div>
      </section>

      {!operator.env.configured ? (
        <div className="notice notice--warn">
          Supabase 공개 설정이 없어 브리핑·관제는 비활성 상태입니다. 설정을 넣고 다시 빌드하면 이 화면이 실제
          RPC로 채워집니다.
        </div>
      ) : operator.loading ? (
        <Loading label="세션과 브리핑을 확인하는 중…" />
      ) : !operator.session ? (
        <div className="notice notice--warn">
          로그인하면 브리핑·승인·실패·무료 자원이 여기에 표시됩니다. <Link to="/login">관리자 로그인</Link>
        </div>
      ) : operator.identityError ? (
        <div className="notice notice--warn">{operator.identityError}</div>
      ) : !operator.isAdmin ? (
        <div className="notice notice--warn">
          브리핑·관제는 관리자만 조회합니다. 현재 역할: <strong>{operator.entity?.role ?? '알 수 없음'}</strong>
        </div>
      ) : (
        <>
          <ApiFailure error={briefing.error ?? ops.error} />
          {briefing.loading && !facts ? <Loading label="브리핑 집계를 불러오는 중…" /> : null}

          <div className="grid">
            {visible.includes('briefing') && facts ? (
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">브리핑 · {briefing.data?.forDate}</h2>
                  <Badge tone="badge--wait">SQL 집계 · AI 요약 아님</Badge>
                </div>
                <p className="card-text">{observation?.note}</p>
                <div className="stat-row">
                  <Stat label="완료" value={facts.counts.completed} hint="전일 00:00–24:00 KST" />
                  <Stat label="실패·차단" value={facts.counts.failures} />
                  <Stat label="새 보고서" value={facts.counts.newReports} />
                  <Stat label="기억 활성화" value={facts.counts.knowledgeActivated} />
                </div>
                <p className="card-meta">
                  마지막 이벤트: {formatTime(observation?.lastEventAt ?? null)} · 지연{' '}
                  {observation?.observationDelaySeconds === null || observation?.observationDelaySeconds === undefined
                    ? '알 수 없음'
                    : `${observation.observationDelaySeconds}초`}
                </p>
              </article>
            ) : null}

            {visible.includes('approvals') && facts ? (
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">승인 대기</h2>
                  <Badge tone={facts.counts.approvalsWaiting > 0 ? 'badge--warn' : 'badge--ok'}>
                    {facts.counts.approvalsWaiting}건
                  </Badge>
                </div>
                <p className="card-text">
                  긴급 알림 {facts.counts.unreadCritical}건 · 중요 알림 {facts.counts.unreadImportant}건이 미확인입니다.
                </p>
                <div className="btn-row">
                  <Link className="btn" to="/approvals">
                    승인 화면
                  </Link>
                  <Link className="btn btn--ghost" to="/notifications">
                    알림 확인
                  </Link>
                </div>
              </article>
            ) : null}

            {visible.includes('changes') && facts ? (
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">중요한 변화</h2>
                  <Badge tone="badge--muted">전일</Badge>
                </div>
                <p className="card-text">
                  검증된 보고서 {facts.counts.verifiedReports}건 · 새 보고서 {facts.counts.newReports}건 · 기억 활성화{' '}
                  {facts.counts.knowledgeActivated}건.
                </p>
                <p className="card-meta">검증 수준과 출처는 보고서 화면에서 원문으로 확인합니다.</p>
                <Link className="btn btn--ghost" to="/reports">
                  보고서 열기
                </Link>
              </article>
            ) : null}

            {visible.includes('free') && ops.data ? (
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">무료 자원</h2>
                  <Badge tone={bandBadge(ops.data.freeResources.db.band)}>
                    {bandLabel(ops.data.freeResources.db.band)}
                  </Badge>
                </div>
                <p className="card-text">
                  DB {formatPercent(ops.data.freeResources.db.percent)} · 한도{' '}
                  {ops.data.freeResources.db.limitBytes.toLocaleString('ko-KR')} bytes
                </p>
                <p className="card-meta">
                  {ops.data.freeResources.db.observed ? '서버가 측정한 크기입니다.' : '서버가 크기를 노출하지 않아 미관측입니다.'}{' '}
                  공급자 청구·egress는 {ops.data.freeResources.providerQuota.state === 'unconfirmed' ? '미확인' : '확인됨'}
                  입니다.
                </p>
                <Link className="btn btn--ghost" to="/ops">
                  관제 열기
                </Link>
              </article>
            ) : null}
          </div>

          <div className="grid grid-2">
            {visible.includes('failures') && facts ? (
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">실패·차단</h2>
                  <Badge tone={facts.failures.length > 0 ? 'badge--warn' : 'badge--ok'}>전일 {facts.failures.length}건</Badge>
                </div>
                {facts.failures.length === 0 ? (
                  <Empty>전일 실패·차단으로 기록된 업무가 없습니다.</Empty>
                ) : (
                  <ul className="list">
                    {facts.failures.map((task) => (
                      <li key={task.id} className="list-row">
                        <Link to={`/tasks?status=${task.status}`}>{task.title}</Link>
                        <span className="muted">
                          {taskStatusLabel(task.status)} · {task.failureCode ?? '코드 없음'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ) : null}

            {visible.includes('today') && facts ? (
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">오늘 계획</h2>
                  <Badge tone="badge--muted">{facts.todayPlan.length}건</Badge>
                </div>
                {facts.todayPlan.length === 0 ? (
                  <Empty>오늘 마감으로 잡힌 업무가 없습니다.</Empty>
                ) : (
                  <ul className="list">
                    {facts.todayPlan.map((task) => (
                      <li key={task.id} className="list-row">
                        <span>{task.title}</span>
                        <span className="muted">
                          {taskStatusLabel(task.status)} · {formatTime(task.dueAt ?? null)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ) : null}
          </div>

          <article className="card">
            <div className="card-head">
              <h2 className="card-title">위젯 설정</h2>
              <button type="button" className="btn btn--ghost" onClick={() => setSettingsOpen((open) => !open)}>
                {settingsOpen ? '설정 접기' : '순서·숨김 바꾸기'}
              </button>
            </div>
            <p className="card-text">
              이 브라우저에만 저장되는 화면 설정입니다. 권한·정책은 바뀌지 않습니다.
            </p>
            {settingsOpen ? (
              <ul className="list">
                {prefs.widgets.map((widget, index) => (
                  <li key={widget.id} className="list-row">
                    <span>
                      {WIDGET_TITLES[widget.id] ?? widget.id} {widget.hidden ? <Badge tone="badge--muted">숨김</Badge> : null}
                    </span>
                    <span className="btn-row">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => update(moveWidget(prefs, widget.id, -1))}
                        disabled={index === 0}
                        aria-label={`${WIDGET_TITLES[widget.id] ?? widget.id} 위로`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => update(moveWidget(prefs, widget.id, 1))}
                        disabled={index === prefs.widgets.length - 1}
                        aria-label={`${WIDGET_TITLES[widget.id] ?? widget.id} 아래로`}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => update(toggleWidget(prefs, widget.id))}
                        aria-label={`${WIDGET_TITLES[widget.id] ?? widget.id} ${widget.hidden ? '보이기' : '숨기기'}`}
                      >
                        {widget.hidden ? '보이기' : '숨기기'}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </article>
        </>
      )}

      <section aria-labelledby="infra-title" className="page-head">
        <h2 id="infra-title" className="card-title">
          기반 상태
        </h2>
        <div className="grid">
          <article className="card">
            <div className="card-head">
              <h3 className="card-title">저장소</h3>
              <Badge tone="badge--ok">준비됨</Badge>
            </div>
            <p className="card-text">
              <span className="code-inline">bredcode/aurora</span> (Private). PR #1~#8(P0~P7)이{' '}
              <code>main</code>에 머지되어 있고, 이번 PR(#9)은 P8 이관·비교 운전·단위 전환/원복과 D01~D30
              30개 추적표를 올립니다.
            </p>
            <p className="card-meta">MASTER_SPEC.md 원문 그대로 포함 · CI 해시 검사 통과</p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">중앙 DB (Supabase)</h3>
              <Badge tone={env.configured ? 'badge--ok' : 'badge--wait'}>
                {env.configured ? '공개 설정 있음' : '설정 미입력'}
              </Badge>
            </div>
            <p className="card-text">
              무료 프로젝트 1개(서울, ref <span className="code-inline">qhfkxytjtckkhchelwjl</span>). P1·P2
              마이그레이션이 적용되어 있습니다(사용자 확인). P3~P8 파일은 검토·승인 후 사용자가 순서대로
              적용합니다. 이관 수집·전환은 해당 마이그레이션이 적용된 뒤에만 동작합니다.
            </p>
            <p className="card-meta">
              {env.configured
                ? '이 브라우저에서 공개 키를 읽었습니다. 실제 로그인·RPC 결과는 각 화면에 그대로 표시됩니다.'
                : '.env에 VITE_SUPABASE_URL · VITE_SUPABASE_PUBLISHABLE_KEY를 넣으면 로그인이 열립니다.'}
            </p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">호스팅</h3>
              <Badge tone="badge--muted">정적 SPA</Badge>
            </div>
            <p className="card-text">
              Vite 빌드 결과 <span className="code-inline">dist/</span>를 Cloudflare Pages 무료 정적 호스팅에
              올리는 구성입니다. GitHub Pages는 상업 이용 정책을 먼저 확인합니다.
            </p>
            <p className="card-meta">딥링크 새로고침은 public/_redirects로 처리 · 아직 배포 전</p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">CI</h3>
              <Badge tone="badge--ok">구성됨</Badge>
            </div>
            <p className="card-text">
              <span className="code-inline">.github/workflows/ci.yml</span>이 <code>main</code>에 포함되어 PR과{' '}
              <code>main</code> push에서 lint · typecheck · test · build · 비밀 스캔 · 스펙 해시 검사를
              실행합니다.
            </p>
            <p className="card-meta">
              증거: <code>main</code> push 실행 48747884471 성공(2026-12-11 08:46Z). 이 PR의 실행 결과는 PR
              화면의 Actions에서 확인합니다.
            </p>
          </article>
        </div>
      </section>

      <section className="grid grid-2" aria-label="되는 것과 안 되는 것">
        <article className="card">
          <div className="card-head">
            <h2 className="card-title">되는 것</h2>
            <Badge tone="badge--ok">구현됨</Badge>
          </div>
          <ul className="list">
            <li>15개 관리자 메뉴의 화면과 v1 RPC 연결, 빈/오류/로딩 상태</li>
            <li>알림 중복 억제(fingerprint·쿨다운)와 확인·닫기·미루기, 방해 금지 시간</li>
            <li>§10.3 관제 지표(대기열·임대·완료율·승인·효과 미확인·연결·DB 크기/한도 밴드)</li>
            <li>SQL 사실 기반 브리핑과 보고서 원본 내보내기, 목표 KPI 측정·진행률</li>
            <li>라이트/다크/시스템 테마, 모바일 드로어·하단 내비, 메뉴 즐겨찾기</li>
            <li>기존 event-entries 업무의 읽기 전용 수집·필드별 비교 운전·단위 전환/원복(레거시 중지 확인 필수)</li>
          </ul>
        </article>
        <article className="card">
          <div className="card-head">
            <h2 className="card-title">아직 안 되는 것</h2>
            <Badge tone="badge--warn">정직하게 표시</Badge>
          </div>
          <ul className="list">
            <li>실제 외부 AI 앱 왕복(REAL-APP) 검증 — 아직 0건</li>
            <li>P3~P8 마이그레이션의 운영 DB 적용 — 승인 후 사용자가 수행</li>
            <li>레거시 예약 중지와 외부 실행 — 이관 화면은 대신 멈추거나 실행하지 않습니다</li>
            <li>event-entries 실제 전환 — 비교·승인 절차만 있고 실운영 전환은 아직 0건</li>
            <li>이메일·웹푸시 실제 발송 — 연결·수신 테스트 전에는 켜지 않음</li>
            <li>GitHub PR·CI 실시간 조회 — 정적 앱은 토큰을 갖지 않으며 Actions가 원본</li>
            <li>AI 작성 요약 — 요약 AI가 없어 SQL 집계만 표시</li>
          </ul>
        </article>
      </section>
    </>
  )
}
