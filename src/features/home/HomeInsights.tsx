import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import {
  loadPreferences,
  moveWidget,
  orderedVisibleWidgets,
  savePreferences,
  toggleWidget,
} from '../../lib/preferences'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { bandBadge, bandLabel, failureLabel, formatBytes, formatPercent, taskStatusBadge, taskStatusLabel } from '../admin/labels'
import { ApiFailure, Badge, Empty, Loading, Stat } from '../admin/ui'
import { formatTime } from '../agent/agentLabels'

const WIDGET_TITLES: Record<string, string> = {
  briefing: '어제 요약',
  changes: '바뀐 것',
  failures: '어제 실패·멈춤',
  approvals: '승인 대기',
  free: '무료 용량',
  today: '오늘 마감',
}

/**
 * The daily numbers of §12.1 (briefing, changes, failures, approvals, free resources,
 * today), folded under the home. They are read only when opened: a phone on mobile
 * data should not fetch three aggregates to show a to-do list.
 *
 * Every number is the server's SQL aggregate. No AI wrote a summary here (§12.3).
 */
export function HomeInsights() {
  const [open, setOpen] = useState(false)
  return (
    <details className="card home-insights" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="card-title">어제 요약과 숫자</summary>
      {open ? <Insights /> : null}
    </details>
  )
}

function Insights() {
  const operator = useOperator()
  const [prefs, setPrefs] = useState(() => loadPreferences())
  const [editing, setEditing] = useState(false)
  const briefing = useEnvelope(operator.client, 'home-briefing', () => auroraApi.getBriefing(operator.client!), {
    enabled: operator.isAdmin,
  })
  const ops = useEnvelope(operator.client, 'home-ops', () => auroraApi.getOpsSummary(operator.client!), {
    enabled: operator.isAdmin,
  })
  const visible = useMemo(() => orderedVisibleWidgets(prefs), [prefs])
  const facts = briefing.data?.facts
  const queue = ops.data?.tasks.queue

  const update = (next: typeof prefs) => {
    setPrefs(next)
    savePreferences(next)
  }

  const cards: Record<string, ReactNode> = {
    briefing: facts ? (
      <div className="stat-row">
        <Stat label="완료" value={facts.counts.completed} />
        <Stat label="실패·멈춤" value={facts.counts.failures} />
        <Stat label="새 보고서" value={facts.counts.newReports} />
        <Stat label="새로 기억한 것" value={facts.counts.knowledgeActivated} />
      </div>
    ) : null,
    changes: facts ? (
      <p className="card-text">
        새 보고서 {facts.counts.newReports}건, 그중 검증된 보고서 {facts.counts.verifiedReports}건.{' '}
        <Link to="/reports">보고서 열기</Link>
      </p>
    ) : null,
    failures: facts ? (
      facts.failures.length === 0 ? (
        <Empty>어제 실패하거나 멈춘 업무가 없습니다.</Empty>
      ) : (
        <ul className="list">
          {facts.failures.map((task) => (
            <li key={task.id} className="list-row">
              <Link to={`/tasks?query=${task.id}&open=${task.id}`}>{task.title}</Link>
              <span className="muted">{failureLabel(task.failureCode) ?? taskStatusLabel(task.status)}</span>
            </li>
          ))}
          {facts.failures.length < facts.counts.failures ? (
            <li className="muted">
              전체 {facts.counts.failures}건 중 {facts.failures.length}건입니다. <Link to="/tasks?status=failed">모두 보기</Link>
            </li>
          ) : null}
        </ul>
      )
    ) : null,
    approvals: facts ? (
      <p className="card-text">
        {facts.counts.approvalsWaiting}건 기다리는 중. <Link to="/approvals">승인 열기</Link>
      </p>
    ) : null,
    free: ops.data ? (
      <p className="card-text">
        DB {formatBytes(ops.data.freeResources.db.observedBytes)} 사용 ({formatPercent(ops.data.freeResources.db.percent)}){' '}
        <Badge tone={bandBadge(ops.data.freeResources.db.band)}>{bandLabel(ops.data.freeResources.db.band)}</Badge>
      </p>
    ) : null,
    today: facts ? (
      facts.todayPlan.length === 0 ? (
        <Empty>오늘 마감인 업무가 없습니다.</Empty>
      ) : (
        <ul className="list">
          {facts.todayPlan.map((task) => (
            <li key={task.id} className="list-row">
              <Link to={`/tasks?query=${task.id}&open=${task.id}`}>{task.title}</Link>
              <span className="muted">
                <Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge> {formatTime(task.dueAt ?? null)}
              </span>
            </li>
          ))}
        </ul>
      )
    ) : null,
  }

  return (
    <div className="home-insights-body">
      <ApiFailure error={briefing.error ?? ops.error} />
      {!facts && !ops.data && (briefing.loading || ops.loading) ? <Loading /> : null}
      <section aria-labelledby="home-status-title">
        <h3 id="home-status-title" className="card-title">
          최근 7일
        </h3>
        <div className="stat-row">
          <Stat label="진행 중" value={queue ? queue.claimed : '—'} />
          <Stat label="대기" value={queue ? queue.open + queue.waitingDependency : '—'} />
          <Stat label="완료" value={ops.data?.completion.done7d ?? '—'} />
          <Stat label="실패" value={ops.data?.completion.failed7d ?? '—'} />
        </div>
      </section>
      {visible.map((id) =>
        cards[id] ? (
          <section key={id} aria-label={WIDGET_TITLES[id]}>
            <h3 className="card-title">{WIDGET_TITLES[id]}</h3>
            {cards[id]}
          </section>
        ) : null,
      )}
      <p className="subtle-note">
        서버가 센 숫자입니다. AI가 쓴 요약이 아닙니다. <Link to="/ops">관제에서 자세히</Link>
      </p>
      <button type="button" className="btn btn--small" aria-expanded={editing} onClick={() => setEditing(!editing)}>
        {editing ? '편집 끝내기' : '순서·숨김 바꾸기'}
      </button>
      {editing ? (
        <ul className="list">
          {prefs.widgets.map((widget, index) => {
            const title = WIDGET_TITLES[widget.id] ?? widget.id
            return (
              <li key={widget.id} className="list-row">
                <span>
                  {title} {widget.hidden ? <Badge>숨김</Badge> : null}
                </span>
                <span className="btn-row">
                  <button type="button" className="btn" disabled={index === 0} aria-label={`${title} 위로`} onClick={() => update(moveWidget(prefs, widget.id, -1))}>
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={index === prefs.widgets.length - 1}
                    aria-label={`${title} 아래로`}
                    onClick={() => update(moveWidget(prefs, widget.id, 1))}
                  >
                    ↓
                  </button>
                  <button type="button" className="btn" aria-label={`${title} ${widget.hidden ? '보이기' : '숨기기'}`} onClick={() => update(toggleWidget(prefs, widget.id))}>
                    {widget.hidden ? '보이기' : '숨기기'}
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
