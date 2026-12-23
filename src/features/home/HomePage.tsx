import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type AttentionItem, type HomeOverviewData } from '../../lib/auroraApi'
import { useHomeOverview } from '../../lib/homeOverviewContext'
import { loadSeenResultsAt, saveSeenResultsAt } from '../../lib/preferences'
import { useOperator } from '../../lib/useOperator'
import { failureLabel, formatAgo, requestActionLabel, taskStatusLabel } from '../admin/labels'
import { AdminGate, ApiFailure, Avatar, Badge, Empty, Loading } from '../admin/ui'
import { HomeInsights } from './HomeInsights'

/**
 * `/home` — what a person needs when they pick up the phone (§12.1, A45).
 *
 * Three questions in this order: 내가 할 일이 있나, 새 결과가 나왔나, 지금 무엇이
 * 돌아가고 있나. The counters, the briefing and the widgets of the earlier home are
 * one tap below. An open approval, a question or a failure cannot be hidden by any
 * display setting: a home that can switch off its broken parts is not a report.
 */
export function HomePage() {
  const operator = useOperator()
  const overview = useHomeOverview()
  const data = overview.data
  const total = data?.counts.total ?? 0

  return (
    <>
      <section className="page-head home-head" aria-labelledby="home-title">
        <div>
          <h1 id="home-title" className="page-title">
            {data ? (total > 0 ? `할 일 ${total}건` : '할 일이 없습니다') : '오늘'}
          </h1>
          <p className="home-date">
            {new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })}
          </p>
        </div>
        <Link className="btn btn--primary" to="/chat?compose=new">
          새 일 시키기
        </Link>
      </section>

      <AdminGate operator={operator}>
        <ApiFailure error={overview.error} onRetry={overview.reload} />
        {data?.emergencyStop ? (
          <div className="notice notice--warn" role="status">
            <strong>긴급 정지 중입니다.</strong> 새 업무를 시작하지 않습니다.
            {data.emergencyStop.reason ? ` 이유: ${data.emergencyStop.reason}` : ''} <Link to="/settings">설정에서 해제</Link>
          </div>
        ) : null}
        {!data && overview.loading ? <Loading /> : null}
        {data ? (
          <div className="home-columns">
            <AttentionSection data={data} onChanged={overview.reload} />
            <div className="home-side">
              <ResultsSection data={data} />
              <ActiveSection data={data} />
            </div>
          </div>
        ) : null}
        {data || overview.error ? <HomeInsights /> : null}
      </AdminGate>
    </>
  )
}

const KIND_BADGES: Record<string, { label: string; tone: string }> = {
  approval: { label: '승인', tone: 'badge--wait' },
  check: { label: '의견 엇갈림', tone: 'badge--warn' },
  problem: { label: '문제', tone: 'badge--danger' },
}

const PROBLEM_LABELS: Record<string, string> = {
  failure: '실패',
  blocked: '멈춤',
  effect_unknown: '결과 확인 필요',
  quota: '한도 소진',
  system: '긴급',
}

function attentionBadge(item: AttentionItem) {
  if (item.kind === 'agent_request') return { label: requestActionLabel(item.actionType), tone: 'badge--wait' }
  if (item.kind === 'problem') return { label: PROBLEM_LABELS[item.actionType ?? ''] ?? '문제', tone: 'badge--danger' }
  return KIND_BADGES[item.kind] ?? { label: item.kind, tone: 'badge--muted' }
}

function attentionLink(item: AttentionItem): string {
  if (item.kind === 'approval' || item.kind === 'agent_request') return `/approvals?open=${item.id}`
  if (item.taskId) return taskLink(item.taskId)
  return '/notifications'
}

function taskLink(taskId: string): string {
  return `/tasks?query=${taskId}&open=${taskId}`
}

/** Agents often start a summary with the task title; reading it twice helps nobody. */
function withoutTitle(summary: string, title: string): string {
  const rest = summary.startsWith(title) ? summary.slice(title.length) : summary
  return rest.replace(/^[\s:·—-]*(결과[\s:·—-]+)?/, '')
}

function AttentionSection({ data, onChanged }: { data: HomeOverviewData; onChanged: () => void }) {
  const operator = useOperator()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problems = data.attention.filter((item) => item.kind === 'problem')
  const hidden = data.counts.total - data.attention.length

  const acknowledge = async (items: AttentionItem[]) => {
    if (busy || !operator.client) return
    setBusy(true)
    setError(null)
    try {
      for (const item of items) {
        const answer = await auroraApi.ackNotification(operator.client, { notificationId: item.id, action: 'ack' })
        if (!answer.ok) {
          setError(answer.message)
          break
        }
      }
    } finally {
      setBusy(false)
      onChanged()
    }
  }

  return (
    <section className="card" aria-labelledby="home-todo-title">
      <h2 id="home-todo-title" className="visually-hidden">
        내가 할 일
      </h2>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {data.attention.length === 0 ? (
        <Empty>승인할 것도, 답할 질문도, 확인할 문제도 없습니다.</Empty>
      ) : (
        <ul className="todo-list" aria-label="내가 할 일 목록">
          {data.attention.map((item) => {
            const badge = attentionBadge(item)
            const reason = item.kind === 'problem' ? failureLabel(item.failureCode) : null
            const text = [reason, withoutTitle(item.detail ?? '', item.title)].filter(Boolean).join(' — ')
            return (
              <li key={`${item.kind}-${item.id}`} className="todo">
                <Link className="todo-link" to={attentionLink(item)}>
                  <span className="todo-top">
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                    <span className="todo-meta">
                      {[item.agentName, formatAgo(item.at)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <strong className="todo-title">{item.title}</strong>
                  {text ? <span className="todo-detail">{text}</span> : null}
                  {item.expired ? (
                    <span className="todo-meta todo-meta--warn">기한 지남</span>
                  ) : item.expiresAt ? (
                    <span className="todo-meta">기한 {formatAgo(item.expiresAt)}</span>
                  ) : null}
                </Link>
                {item.kind === 'problem' ? (
                  <button
                    type="button"
                    className="btn btn--small"
                    disabled={busy}
                    aria-label={`확인했음: ${item.title}`}
                    onClick={() => void acknowledge([item])}
                  >
                    확인했음
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {problems.length > 1 || hidden > 0 ? (
        <div className="todo-foot">
          {problems.length > 1 ? (
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => void acknowledge(problems)}>
              문제 {problems.length}건 모두 확인했음
            </button>
          ) : null}
          {hidden > 0 ? <Link to="/notifications">나머지 {hidden}건은 알림에서 보기</Link> : null}
        </div>
      ) : null}
    </section>
  )
}

function ResultsSection({ data }: { data: HomeOverviewData }) {
  // The dot compares with the previous visit, so it is read once and the new time is
  // written for the next one.
  const [seenAt] = useState(() => loadSeenResultsAt())
  const newest = data.results[0]?.createdAt
  useEffect(() => {
    if (newest) saveSeenResultsAt(newest)
  }, [newest])

  return (
    <section className="card" aria-labelledby="home-results-title">
      <div className="card-head">
        <h2 id="home-results-title" className="card-title">
          새 결과
        </h2>
        <Link to="/reports">모두 보기</Link>
      </div>
      {data.results.length === 0 ? (
        <Empty>아직 나온 결과가 없습니다.</Empty>
      ) : (
        <ul className="result-list" aria-label="새 결과 목록">
          {data.results.slice(0, 5).map((result) => {
            const summary = withoutTitle(result.summary, result.title)
            const fresh = seenAt !== null && result.createdAt > seenAt
            return (
              <li key={result.reportId}>
                <Link className="result-link" to={`/reports?open=${result.reportId}`}>
                  <strong className="todo-title">
                    {fresh ? (
                      <span className="fresh-dot">
                        <span className="visually-hidden">새로 나옴</span>
                      </span>
                    ) : null}
                    {result.title}
                  </strong>
                  {summary ? <span className="todo-detail">{summary}</span> : null}
                  <span className="todo-meta">
                    {[result.agentName, formatAgo(result.createdAt), result.verified ? '검증됨' : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function ActiveSection({ data }: { data: HomeOverviewData }) {
  const working = data.agents.filter((agent) => agent.working)
  const lastSeen = data.agents
    .filter((agent) => agent.lastSeenAt)
    .sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''))[0]
  return (
    <section className="card" aria-labelledby="home-active-title">
      <div className="card-head">
        <h2 id="home-active-title" className="card-title">
          지금 하는 일
        </h2>
        <Link to="/agents">AI 인력</Link>
      </div>
      <p className="home-counts">
        <Link to="/tasks?status=claimed">진행 중 {data.counts.active}</Link>
        <Link to="/tasks?status=open">대기 {data.counts.waiting}</Link>
        <Link to="/tasks?status=submitted">오늘 결과 {data.counts.resultsToday}</Link>
      </p>
      {data.active.length === 0 ? (
        <Empty>
          지금 진행 중인 업무가 없습니다.
          {lastSeen ? ` 마지막 활동은 ${lastSeen.name}, ${formatAgo(lastSeen.lastSeenAt)}입니다.` : ''}
        </Empty>
      ) : (
        <ul className="result-list" aria-label="진행 중 업무 목록">
          {data.active.map((task) => (
            <li key={task.taskId}>
              <Link className="result-link result-link--person" to={taskLink(task.taskId)}>
                <Avatar name={task.agentName ?? '?'} size="sm" />
                <span className="result-main">
                  <strong className="todo-title">{task.title}</strong>
                  {task.progressNote ? <span className="todo-detail">{task.progressNote}</span> : null}
                  <span className="todo-meta">
                    {[task.agentName, task.startedAt ? `${formatAgo(task.startedAt)} 시작` : taskStatusLabel('claimed')]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {working.length > data.active.length ? <p className="todo-meta">일하는 AI {working.length}명</p> : null}
    </section>
  )
}
