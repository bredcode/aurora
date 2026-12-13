import { useMemo, useState, type ReactNode } from 'react'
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
import { ApiFailure, Avatar, Badge, CompactList, CompactRow, DetailList, DetailSheet, Empty, Loading, Stat } from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'
import {
  loadPreferences,
  moveWidget,
  orderedVisibleWidgets,
  savePreferences,
  toggleWidget,
} from '../../lib/preferences'
import { resolvePublicEnv } from '../../lib/env'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { IconBell, IconChecklist, IconPulse, IconReport, IconShield, IconTarget } from '../../components/icons'

const WIDGET_TITLES: Record<string, string> = {
  briefing: '브리핑',
  changes: '중요한 변화',
  failures: '실패·차단',
  approvals: '승인 대기',
  free: '무료 자원',
  today: '오늘 계획',
}

const WIDGET_ICONS = {
  briefing: IconReport, changes: IconPulse, failures: IconBell,
  approvals: IconShield, free: IconTarget, today: IconChecklist,
}

function HomeWidget({ phone, id, title = WIDGET_TITLES[id], badge, preview, children }: {
  phone: boolean
  id: keyof typeof WIDGET_ICONS
  title?: string
  badge: ReactNode
  preview: string
  children: ReactNode
}) {
  if (phone) {
    const Icon = WIDGET_ICONS[id]
    return (
      <details className="widget-row">
        <summary>
          <Icon size={19} />
          <strong>{WIDGET_TITLES[id]}</strong>
          <span className="widget-preview">{preview}</span>
        </summary>
        <div className="widget-body">
          <div className="card-head"><h3 className="card-title">{title}</h3>{badge}</div>
          {children}
        </div>
      </details>
    )
  }
  return (
    <article className="card">
      <div className="card-head"><h2 className="card-title">{title}</h2>{badge}</div>
      {children}
    </article>
  )
}

/**
 * `/home` — the default screen (§12.1).
 *
 * The order is the order in which a person actually has to act: what is broken
 * or waiting for a decision, then today's numbers, then the shortcut to ask for
 * something, then who is on the team and what was last observed, then the free
 * plan and the system's own state.
 *
 * Two things sit outside the widget settings on purpose. The urgent banner
 * (failures, approvals, critical alerts) cannot be hidden — a dashboard where the
 * broken parts can be switched off is a dashboard that lies. The honesty section
 * ("아직 안 되는 것") stays visible for the same reason.
 *
 * The briefing is the server's SQL aggregate and is labelled as such: this
 * deployment has no summarising AI, so the screen never presents these numbers as
 * an AI-written summary (§12.3, T27).
 */
export function HomePage() {
  const env = resolvePublicEnv()
  const phone = useMediaQuery('(max-width: 900px)')
  const operator = useOperator()
  const [prefs, setPrefs] = useState(() => loadPreferences())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const detail = useDetailSelection()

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
  const agents = useEnvelope(
    operator.client,
    'home-agents',
    () => auroraApi.listAgents(operator.client!, 12),
    { enabled: operator.isAdmin },
  )
  const bindings = useEnvelope(
    operator.client,
    'home-bindings',
    () => auroraApi.listBindings(operator.client!, { limit: 50 }),
    { enabled: operator.isAdmin },
  )

  const update = (next: typeof prefs) => {
    setPrefs(next)
    savePreferences(next)
  }

  const visible = useMemo(() => orderedVisibleWidgets(prefs), [prefs])
  const facts = briefing.data?.facts
  const observation = briefing.data?.observation
  const queue = ops.data?.tasks.queue ?? null
  // One detail surface for the three activity lists; the key carries the kind so
  // a failure, a planned task and a person never collide on an id.
  const [detailKind, detailId] = (detail.selectedId ?? '').split(':')

  // The urgent banner never depends on a widget being shown. It counts the SQL
  // totals, not the preview rows: `facts.failures` is capped by the server, so
  // using its length would report twenty failures as eight (Codex review on
  // PR #34). A screen that failed to load says so instead of 0.
  const failures = facts?.failures ?? []
  const failureCount = facts?.counts.failures ?? 0
  const approvalsWaiting = facts?.counts.approvalsWaiting ?? 0
  const unreadCritical = facts?.counts.unreadCritical ?? 0
  const urgentCount = failureCount + approvalsWaiting + unreadCritical
  const urgentKnown = Boolean(facts)
  const urgentTitle = !urgentKnown
    ? (briefing.error ? '긴급 항목 집계 불가' : '긴급 항목 집계 중')
    : urgentCount === 0 ? '지금 처리할 실패·승인이 없습니다' : `지금 처리할 ${urgentCount}건`
  const missing = '관제 집계를 불러오지 못했습니다'
  const metrics = [
    {
      label: '진행 중',
      value: queue ? queue.claimed + queue.submitted : '—',
      hint: queue ? `실행 중 ${queue.claimed} · 제출됨 ${queue.submitted}` : missing,
      tone: 'stat--accent',
    },
    {
      label: '대기',
      value: queue ? queue.open + queue.waitingDependency + queue.waitingApproval : '—',
      hint: queue ? `준비 ${queue.open} · 선행 ${queue.waitingDependency} · 승인 ${queue.waitingApproval}` : missing,
    },
    { label: '완료 (7일)', value: ops.data?.completion.done7d ?? '—', hint: ops.data?.completion.note ?? missing },
    {
      label: '실패 (7일)',
      value: ops.data?.completion.failed7d ?? '—',
      hint: ops.data ? `재시도 ${ops.data.retries.retryCount7d}회` : missing,
    },
  ]
  const queueLinks = (
    <div className="btn-row">
      <Link className="btn" to="/tasks?status=claimed">진행 중 업무</Link>
      <Link className="btn btn--ghost" to="/tasks?ready=1">지금 가져갈 수 있는 업무</Link>
      <Link className="btn btn--ghost" to="/ops">관제 지표</Link>
    </div>
  )

  const lastContactFor = (agentId: string) => {
    const rows = (bindings.data?.bindings ?? []).filter((binding) => binding.agentId === agentId)
    const times = rows
      .map((binding) => binding.lastContactAt)
      .filter((value): value is string => Boolean(value))
      .sort()
    return times.length > 0 ? times[times.length - 1] : null
  }

  // The three activity lists share one detail surface. The row is a summary; the
  // sheet says exactly what the server sent about that one item.
  const selectedFailure = detailKind === 'failure' ? facts?.failures.find((task) => task.id === detailId) ?? null : null
  const selectedPlan = detailKind === 'today' ? facts?.todayPlan.find((task) => task.id === detailId) ?? null : null
  const selectedAgent =
    detailKind === 'agent' ? (agents.data?.agents ?? []).find((agent) => agent.id === detailId) ?? null : null
  const selectedAgentBindings = selectedAgent
    ? (bindings.data?.bindings ?? [])
        .filter((binding) => binding.agentId === selectedAgent.id)
        .map((binding) => ({
          id: binding.id,
          app: binding.appName ?? '앱 미등록',
          account: binding.accountLabel ?? '계정 미기록',
          mode: binding.mode,
          lifecycle: binding.lifecycle,
          lastContactAt: binding.lastContactAt,
        }))
    : []
  const detailTitle = selectedFailure?.title ?? selectedPlan?.title ?? selectedAgent?.name ?? ''

  const cards: Record<string, ReactNode> = {
    briefing: facts ? (
      <HomeWidget
        phone={phone}
        key="briefing"
        id="briefing"
        title={`브리핑 · ${briefing.data?.forDate}`}
        preview={`전일 완료 ${facts.counts.completed}건`}
        badge={<Badge tone="badge--wait">SQL 집계 · AI 요약 아님</Badge>}
      >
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
      </HomeWidget>
    ) : null,

    approvals: facts ? (
      <HomeWidget
        phone={phone}
        key="approvals"
        id="approvals"
        preview={`${facts.counts.approvalsWaiting}건`}
        badge={<Badge tone={facts.counts.approvalsWaiting > 0 ? 'badge--warn' : 'badge--ok'}>{facts.counts.approvalsWaiting}건</Badge>}
      >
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
      </HomeWidget>
    ) : null,

    changes: facts ? (
      <HomeWidget
        phone={phone}
        key="changes"
        id="changes"
        preview={`새 보고서 ${facts.counts.newReports}건`}
        badge={<Badge>전일</Badge>}
      >
        <p className="card-text">
          검증된 보고서 {facts.counts.verifiedReports}건 · 새 보고서 {facts.counts.newReports}건 · 기억 활성화{' '}
          {facts.counts.knowledgeActivated}건.
        </p>
        <p className="card-meta">검증 수준과 출처는 보고서 화면에서 원문으로 확인합니다.</p>
        <Link className="btn btn--ghost" to="/reports">
          보고서 열기
        </Link>
      </HomeWidget>
    ) : null,

    free: ops.data ? (
      <HomeWidget
        phone={phone}
        key="free"
        id="free"
        preview={`DB ${formatPercent(ops.data.freeResources.db.percent)}`}
        badge={<Badge tone={bandBadge(ops.data.freeResources.db.band)}>{bandLabel(ops.data.freeResources.db.band)}</Badge>}
      >
        <p className="card-text">
          DB {formatPercent(ops.data.freeResources.db.percent)} · 한도{' '}
          {ops.data.freeResources.db.limitBytes.toLocaleString('ko-KR')} bytes
        </p>
        <p className="card-meta">
          {ops.data.freeResources.db.observed ? '서버가 측정한 크기입니다.' : '서버가 크기를 노출하지 않아 미관측입니다.'}{' '}
          공급자 청구·egress는 {ops.data.freeResources.providerQuota.state === 'unconfirmed' ? '미확인' : '확인됨'}입니다.
        </p>
        <Link className="btn btn--ghost" to="/ops">
          관제 열기
        </Link>
      </HomeWidget>
    ) : null,

    failures: facts ? (
      <HomeWidget
        phone={phone}
        key="failures"
        id="failures"
        preview={`전일 ${facts.counts.failures}건`}
        badge={<Badge tone={facts.counts.failures > 0 ? 'badge--warn' : 'badge--ok'}>전일 {facts.counts.failures}건</Badge>}
      >
        {facts.counts.failures === 0 ? (
          <Empty>전일 실패·차단으로 기록된 업무가 없습니다.</Empty>
        ) : (
          <CompactList label="전일 실패·차단 업무">
            {facts.failures.map((task) => (
              <CompactRow
                key={task.id}
                title={task.title}
                status={{ label: taskStatusLabel(task.status), tone: 'badge--danger' }}
                meta={[`실패 코드 ${task.failureCode ?? '없음'}`]}
                open={detail.selectedId === `failure:${task.id}`}
                onOpen={detail.openFrom(`failure:${task.id}`)}
              />
            ))}
          </CompactList>
        )}
        {facts.failures.length < facts.counts.failures ? (
          <p className="card-meta">
            앞부분 {facts.failures.length}건만 표시합니다. 전체 {facts.counts.failures}건은 업무 화면에서 확인하세요.
          </p>
        ) : null}
      </HomeWidget>
    ) : null,

    today: facts ? (
      <HomeWidget
        phone={phone}
        key="today"
        id="today"
        preview={`마감 ${facts.todayPlan.length}건`}
        badge={<Badge>{facts.todayPlan.length}건</Badge>}
      >
        {facts.todayPlan.length === 0 ? (
          <Empty>오늘 마감으로 잡힌 업무가 없습니다.</Empty>
        ) : (
          <CompactList label="오늘 마감 업무">
            {facts.todayPlan.map((task) => (
              <CompactRow
                key={task.id}
                title={task.title}
                status={{ label: taskStatusLabel(task.status), tone: 'badge--muted' }}
                meta={[`마감 ${formatTime(task.dueAt ?? null)}`]}
                open={detail.selectedId === `today:${task.id}`}
                onOpen={detail.openFrom(`today:${task.id}`)}
              />
            ))}
          </CompactList>
        )}
      </HomeWidget>
    ) : null,
  }

  return (
    <>
      <section className="page-head home-head" aria-labelledby="home-title">
        <h1 id="home-title" className="page-title">
          오늘의 운영 상태
        </h1>
        {phone ? (
          <Link className="btn btn--primary" to="/chat?compose=new">새 업무 요청</Link>
        ) : (
          <>
            <p className="page-lead">
              지금 처리할 일, 오늘의 숫자, 인력과 마지막 관측, 무료 한도를 순서대로 봅니다. 숫자는 서버가 실제 행으로
              계산한 집계이며, 요약 AI가 없으므로 AI가 쓴 요약으로 표시하지 않습니다.
            </p>
            <div className="btn-row">
              <Link className="btn btn--primary" to="/chat">
                새 업무 요청
              </Link>
              <Link className="btn" to="/tasks">
                업무 대기열 열기
              </Link>
              <Link className="btn btn--ghost" to="/notifications">
                알림 센터
              </Link>
              <Link className="btn btn--ghost" to="/agent">
                AI 워커 화면 열기
              </Link>
            </div>
          </>
        )}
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

          {phone ? (
            <section className={`urgent-overview${urgentKnown && urgentCount > 0 ? ' urgent-overview--active' : ''}`} aria-labelledby="home-urgent-title">
              <h2 id="home-urgent-title"><IconBell size={18} />{urgentTitle}</h2>
              <div className="urgent-counts">
                <Link to="/tasks"><span>전일 실패·차단</span><strong>{urgentKnown ? failureCount : '—'}</strong></Link>
                <Link to="/approvals"><span>승인 대기</span><strong>{urgentKnown ? approvalsWaiting : '—'}</strong></Link>
                <Link to="/notifications"><span>미확인 긴급 알림</span><strong>{urgentKnown ? unreadCritical : '—'}</strong></Link>
              </div>
              {failureCount > 0 ? (
                <details className="mobile-disclosure">
                  <summary>실패·차단 내역</summary>
                  <p className="card-text">{failureCodeSummary(failures)}{failures.length < failureCount ? ` · 표본 ${failures.length}건` : ''}</p>
                  <div className="btn-row">
                    <Link className="btn" to="/tasks?status=failed">실패 업무</Link>
                    <Link className="btn" to="/tasks?status=blocked">차단 업무</Link>
                  </div>
                </details>
              ) : null}
            </section>
          ) : (
            <section
              className={`alert-banner${urgentCount === 0 && urgentKnown ? ' alert-banner--clear' : ''}`}
              aria-labelledby="home-urgent-title"
            >
              <div className="alert-banner-head">
                <div>
                  <p className="page-eyebrow">지금 확인할 것</p>
                  <h2 id="home-urgent-title" className="alert-banner-title">
                    {urgentTitle}
                  </h2>
                </div>
                <div className="btn-row">
                  <Link className="btn" to="/approvals">
                    승인 {approvalsKnownText(facts)}
                  </Link>
                  <Link className="btn btn--ghost" to="/tasks?status=failed">
                    실패 업무
                  </Link>
                  <Link className="btn btn--ghost" to="/notifications">
                    긴급 알림
                  </Link>
                </div>
              </div>
              {urgentKnown ? (
                urgentCount === 0 ? (
                  <p className="card-text">
                    전일 실패·차단 0건 · 승인 대기 0건 · 미확인 긴급 알림 0건입니다. 이 배너는 위젯 설정으로 숨길 수
                    없습니다.
                  </p>
                ) : (
                  <ul className="alert-list">
                    {failureCount > 0 ? (
                      <li className="alert-item">
                        <strong>전일 실패·차단 {failureCount}건</strong>
                        <span>
                          {failureCodeSummary(failures)}
                          {failures.length < failureCount ? ` · 표본 ${failures.length}건` : ''}
                        </span>
                      </li>
                    ) : null}
                    {approvalsWaiting > 0 ? (
                      <li className="alert-item">
                        <strong>승인 대기 {approvalsWaiting}건</strong>
                        <span>payload 해시·만료·대상을 확인한 뒤 승인하거나 반려합니다.</span>
                      </li>
                    ) : null}
                    {unreadCritical > 0 ? (
                      <li className="alert-item">
                        <strong>미확인 긴급 알림 {unreadCritical}건</strong>
                        <span>방해 금지 시간에도 긴급 알림은 숨기지 않습니다.</span>
                      </li>
                    ) : null}
                  </ul>
                )
              ) : (
                <p className="card-text">브리핑 RPC가 답하지 않아 0건이라고 말하지 않습니다. 위 오류 코드를 확인하세요.</p>
              )}
              <p className="subtle-note">
                실패·승인·긴급 알림은 위젯 숨김과 무관하게 항상 표시됩니다. 숨길 수 있는 것은 아래 숫자 카드뿐입니다.
              </p>
            </section>
          )}

          <section className="card queue-overview" aria-labelledby="home-status-title">
            <div className="card-head">
              <h2 id="home-status-title" className="card-title">
                업무 상태 요약
              </h2>
              {phone ? <Link to="/tasks" className="queue-link">업무 대기열 <span aria-hidden="true">›</span></Link>
                : <Badge tone="badge--muted">관제 집계 {ops.data ? formatTime(ops.data.observedAt) : '미관측'}</Badge>}
            </div>
            <div className="stat-row">
              {metrics.map((metric) => <Stat key={metric.label} {...metric} hint={phone ? undefined : metric.hint} />)}
            </div>
            {phone ? (
              <details className="mobile-disclosure">
                <summary>집계 상세</summary>
                <p className="card-meta">관제 집계 {ops.data ? formatTime(ops.data.observedAt) : '미관측'}</p>
                <DetailList items={metrics.map(({ label, hint }) => ({ label, value: hint }))} />
                {queueLinks}
              </details>
            ) : queueLinks}
          </section>

          <div className="grid home-widgets">
            {visible.map((id) => cards[id] ?? null)}
          </div>

          <article className="card" aria-labelledby="home-agents-title">
            <div className="card-head">
              <h2 id="home-agents-title" className="card-title">
                AI 인력 · 최근 관측 활동
              </h2>
              <Badge tone="badge--muted">{agents.data ? `${agents.data.count}명` : '미확인'}</Badge>
            </div>
            {agents.error ? (
              <p className="card-meta">
                AI 인력 목록을 불러오지 못했습니다({agents.error.code}). 이름을 지어내지 않고 비워 둡니다.
              </p>
            ) : null}
            {agents.data && agents.data.agents.length === 0 ? (
              <Empty>등록된 AI 인력이 없습니다. /apps에서 앱·바인딩을 등록할 때 에이전트를 지정합니다.</Empty>
            ) : null}
            {agents.data && agents.data.agents.length > 0 ? (
              <CompactList label="AI 인력 목록">
                {(agents.data?.agents ?? []).map((agent) => {
                  const lastContact = lastContactFor(agent.id)
                  return (
                    <CompactRow
                      key={agent.id}
                      title={agent.name}
                      meta={[
                        agent.handle ? `@${agent.handle}` : '핸들 없음',
                        agent.status,
                        bindings.error
                          ? '관측 기록 확인 불가'
                          : lastContact
                            ? `마지막 접속 관측 ${formatTime(lastContact)}`
                            : '관측 기록 없음',
                      ]}
                      open={detail.selectedId === `agent:${agent.id}`}
                      onOpen={detail.openFrom(`agent:${agent.id}`)}
                    />
                  )
                })}
              </CompactList>
            ) : null}
            <p className="card-meta">
              마지막 접속은 서버가 기록한 실행 바인딩의 접촉 시각입니다. 외부 앱 안에서의 로그인·업무 수행은 서버가
              볼 수 없으므로 “수행 확인”으로 표시하지 않습니다.
            </p>
            <div className="btn-row">
              <Link className="btn" to="/meeting-room">에이전트 회의실</Link>
              <Link className="btn btn--ghost" to="/agents">AI 인력 자세히</Link>
            </div>
          </article>

          <article className="card">
            <div className="card-head">
              <h2 className="card-title">위젯 설정</h2>
              <button type="button" className="btn btn--ghost" onClick={() => setSettingsOpen((open) => !open)}>
                {settingsOpen ? '설정 접기' : '순서·숨김 바꾸기'}
              </button>
            </div>
            <p className="card-text">
              이 브라우저에만 저장되는 화면 설정입니다. 권한·정책은 바뀌지 않습니다. 긴급 배너와 정직 표시는 숨길
              수 없습니다.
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

          {detail.selectedId && detailTitle ? (
            <DetailSheet
              eyebrow={
                selectedFailure
                  ? '전일 실패·차단'
                  : selectedPlan
                    ? '오늘 마감 업무'
                    : 'AI 인력'
              }
              title={detailTitle}
              meta={
                selectedAgent
                  ? `${selectedAgent.handle ? `@${selectedAgent.handle}` : '핸들 없음'} · 상태 ${selectedAgent.status}`
                  : selectedFailure
                    ? `상태 ${taskStatusLabel(selectedFailure.status)} · 실패 코드 ${selectedFailure.failureCode ?? '없음'}`
                    : `상태 ${taskStatusLabel(selectedPlan?.status ?? '')} · 마감 ${formatTime(selectedPlan?.dueAt ?? null)}`
              }
              badge={
                selectedAgent ? (
                  <Badge tone="badge--muted">{selectedAgent.status}</Badge>
                ) : (
                  <Badge
                    tone={
                      selectedFailure
                        ? 'badge--danger'
                        : selectedPlan?.status === 'done'
                          ? 'badge--ok'
                          : 'badge--muted'
                    }
                  >
                    {taskStatusLabel(selectedFailure?.status ?? selectedPlan?.status ?? '')}
                  </Badge>
                )
              }
              onClose={detail.close}
              returnFocusRef={detail.triggerRef}
            >
              {selectedFailure ? (
                <>
                  <div className="chips">
                    <span className="chip chip--warn">실패 코드 {selectedFailure.failureCode ?? '없음'}</span>
                    <span className="chip">{taskStatusLabel(selectedFailure.status)}</span>
                  </div>
                  <p className="card-text">
                    브리핑은 전일 실패·차단 업무의 앞부분만 준다. 전체 건수와 검수 기록은 업무 화면에서 확인한다.
                  </p>
                  <div className="btn-row">
                    <Link className="btn" to={`/tasks?query=${encodeURIComponent(selectedFailure.title)}`}>
                      업무 상세로
                    </Link>
                    <Link className="btn btn--ghost" to={`/tasks?status=${selectedFailure.status}`}>
                      같은 상태 전체
                    </Link>
                  </div>
                </>
              ) : null}

              {selectedPlan ? (
                <>
                  <div className="chips">
                    <span className="chip">{taskStatusLabel(selectedPlan.status)}</span>
                    <span className="chip">마감 {formatTime(selectedPlan.dueAt ?? null)}</span>
                  </div>
                  <div className="btn-row">
                    <Link className="btn" to={`/tasks?query=${encodeURIComponent(selectedPlan.title)}`}>
                      업무 상세로
                    </Link>
                  </div>
                </>
              ) : null}

              {selectedAgent ? (
                <>
                  <div className="person-row">
                    <Avatar name={selectedAgent.name} size="md" />
                    <div className="person-main">
                      <span className="person-name">{selectedAgent.name}</span>
                      <span className="person-meta">
                        {selectedAgent.handle ? `@${selectedAgent.handle}` : '핸들 없음'} · 마지막 접속 관측{' '}
                        {formatTime(lastContactFor(selectedAgent.id))}
                      </span>
                    </div>
                  </div>
                  <h3 className="card-title">연결 바인딩 {selectedAgentBindings.length}건</h3>
                  {selectedAgentBindings.length === 0 ? (
                    <Empty>이 인력에 연결된 앱 바인딩이 없습니다. /apps에서 등록합니다.</Empty>
                  ) : (
                    <ul className="list">
                      {selectedAgentBindings.map((binding) => (
                        <li key={binding.id} className="list-row">
                          <span>
                            {binding.app} · {binding.account}
                          </span>
                          <span className="muted">
                            {binding.mode} · {binding.lifecycle} · {formatTime(binding.lastContactAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="subtle-note">
                    마지막 접속은 서버가 기록한 실행 바인딩의 접촉 시각입니다. 외부 앱 안에서의 로그인·업무 수행은 서버가 볼
                    수 없으므로 “수행 확인”으로 표시하지 않습니다.
                  </p>
                  <div className="btn-row">
                    <Link className="btn" to="/agents">
                      AI 인력 자세히
                    </Link>
                    <Link className="btn btn--ghost" to="/apps">
                      앱·바인딩
                    </Link>
                  </div>
                </>
              ) : null}
            </DetailSheet>
          ) : null}
        </>
      )}

      <section aria-labelledby="infra-title" className="page-head">
        <div className="section-head">
          <h2 id="infra-title" className="section-title">
            시스템 상태
          </h2>
          <Badge tone={env.configured ? 'badge--ok' : 'badge--wait'}>
            {env.configured ? '공개 설정 있음' : '설정 미입력'}
          </Badge>
        </div>
        <details className="details">
          <summary>저장소·중앙 DB·호스팅·CI의 확인된 상태</summary>
          <div className="grid">
            <article className="card card--flush">
              <div className="card-head">
                <h3 className="card-title">저장소</h3>
                <Badge tone="badge--ok">준비됨</Badge>
              </div>
              <p className="card-text">
                <span className="code-inline">bredcode/aurora</span> (Private). 관리자 UI와 서버 RPC가 같은 저장소에
                있고, 모든 변경은 브랜치와 PR로만 들어갑니다.
              </p>
              <p className="card-meta">MASTER_SPEC.md 원문 그대로 포함 · CI 해시 검사 통과</p>
            </article>

            <article className="card card--flush">
              <div className="card-head">
                <h3 className="card-title">중앙 DB (Supabase)</h3>
                <Badge tone={env.configured ? 'badge--ok' : 'badge--wait'}>
                  {env.configured ? '공개 설정 있음' : '설정 미입력'}
                </Badge>
              </div>
              <p className="card-text">
                무료 프로젝트 1개(서울, ref <span className="code-inline">qhfkxytjtckkhchelwjl</span>). 적용되지 않은
                마이그레이션이 있으면 해당 화면은 빈 목록 대신 SCHEMA_NOT_DEPLOYED를 표시합니다.
              </p>
              <p className="card-meta">
                {env.configured
                  ? '이 브라우저에서 공개 키를 읽었습니다. 실제 로그인·RPC 결과는 각 화면에 그대로 표시됩니다.'
                  : '.env에 VITE_SUPABASE_URL · VITE_SUPABASE_PUBLISHABLE_KEY를 넣으면 로그인이 열립니다.'}
              </p>
            </article>

            <article className="card card--flush">
              <div className="card-head">
                <h3 className="card-title">호스팅</h3>
                <Badge tone="badge--muted">정적 SPA</Badge>
              </div>
              <p className="card-text">
                Vite 빌드 결과 <span className="code-inline">dist/</span>를 Cloudflare Pages 무료 정적 호스팅에
                올리는 구성입니다. 딥링크 새로고침은 public/_redirects로 처리합니다.
              </p>
              <p className="card-meta">GitHub Pages는 상업 이용 정책을 먼저 확인합니다.</p>
            </article>

            <article className="card card--flush">
              <div className="card-head">
                <h3 className="card-title">CI</h3>
                <Badge tone="badge--ok">구성됨</Badge>
              </div>
              <p className="card-text">
                <span className="code-inline">.github/workflows/ci.yml</span>이 PR과 <code>main</code> push에서 lint ·
                typecheck · test · build · 실제 Chromium 스모크 · 비밀 스캔 · 스펙 해시 검사를 실행합니다.
              </p>
              <p className="card-meta">
                증거: <code>main</code> push 실행 48747884471 성공(2026-12-11 08:46Z). 각 PR의 실행 결과는 PR 화면의
                Actions에서 확인합니다.
              </p>
            </article>
          </div>
        </details>
        {phone ? <Link className="btn" to="/agent">AI 워커 화면 열기</Link> : null}
      </section>

      <section className="card" aria-labelledby="home-honesty-title">
        <div className="card-head">
          <h2 id="home-honesty-title" className="card-title">
            아직 안 되는 것
          </h2>
          <Badge tone="badge--warn">정직하게 표시</Badge>
        </div>
        <ul className="list">
          <li>실제 외부 AI 앱 왕복(REAL-APP) 검증 — 아직 0건</li>
          <li>적용되지 않은 마이그레이션의 운영 DB 반영 — 승인 후 사용자가 수행</li>
          <li>레거시 예약 중지와 외부 실행 — 이관 화면은 대신 멈추거나 실행하지 않습니다</li>
          <li>event-entries 실제 전환 — 비교·승인 절차만 있고 실운영 전환은 아직 0건</li>
          <li>이메일·웹푸시 실제 발송 — 연결·수신 테스트 전에는 켜지 않음</li>
          <li>GitHub PR·CI 실시간 조회 — 정적 앱은 토큰을 갖지 않으며 Actions가 원본</li>
          <li>AI 작성 요약 — 요약 AI가 없어 SQL 집계만 표시</li>
        </ul>
      </section>
    </>
  )
}

function approvalsKnownText(facts: { counts: { approvalsWaiting: number } } | undefined): string {
  if (!facts) return '확인'
  return facts.counts.approvalsWaiting > 0 ? `${facts.counts.approvalsWaiting}건` : '확인'
}

function failureCodeSummary(failures: { failureCode?: string | null }[]): string {
  const counts = new Map<string, number>()
  for (const task of failures) {
    const code = task.failureCode ?? '코드 없음'
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .map(([code, count]) => `${code} ${count}건`)
    .join(' · ')
}
