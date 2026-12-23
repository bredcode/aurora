import { useContext, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type NotificationItem } from '../../lib/auroraApi'
import { HomeOverviewContext } from '../../lib/homeOverviewContext'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { categoryLabel, formatAgo, severityBadge, severityLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  FilterChips,
  Loading,
  PageHeader,
  Pager,
  TechnicalDetails,
} from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'

const SEVERITIES = ['critical', 'important', 'normal', 'trend', 'auto']
const PAGE_SIZE = 25

const EMPTY_TEXT: Record<string, string> = {
  unread: '새로 볼 알림이 없습니다.',
  acknowledged: '확인해 둔 알림이 없습니다.',
  resolved: '해결된 알림이 없습니다.',
}

function stateBadge(item: NotificationItem): { label: string; tone: string } {
  if (item.resolvedAt) return { label: '해결됨', tone: 'badge--ok' }
  return { label: severityLabel(item.severity), tone: severityBadge(item.severity) }
}

function stateNote(item: NotificationItem): string | null {
  if (item.state === 'acknowledged') return '확인함'
  if (item.state === 'dismissed') return '치워 둠'
  return null
}

/**
 * `/notifications` — what the system wants the person to know (§12.3, T27).
 *
 * The list comes first and starts with what has not been read. A cause that has gone
 * away is marked 해결됨 and leaves that first list by itself, so it does not have to be
 * confirmed one by one (A45). Quiet hours are a setting and live in /settings.
 */
export function NotificationsPage() {
  const operator = useOperator()
  const overview = useContext(HomeOverviewContext)
  const [state, setState] = useState('unread')
  const [severity, setSeverity] = useState('')
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const detail = useDetailSelection()

  const list = useEnvelope(
    operator.client,
    `notifications:${severity}:${state}:${page}`,
    () =>
      auroraApi.listNotifications(operator.client!, {
        severity: severity || null,
        state: state || null,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
    { enabled: operator.isAdmin },
  )

  const act = async (item: NotificationItem, action: 'ack' | 'unack' | 'dismiss' | 'snooze') => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    setError(null)
    try {
      const answer = await auroraApi.ackNotification(operator.client!, {
        notificationId: item.id,
        action,
        snoozeMinutes: action === 'snooze' ? 60 : null,
      })
      if (answer.ok) {
        setNotice(answer.message)
        detail.close()
        list.reload()
        overview?.reload()
      } else {
        setError(answer.message)
      }
    } catch {
      setError('보내지 못했습니다. 연결을 확인한 뒤 다시 누르세요.')
    } finally {
      setBusy(false)
    }
  }

  const data = list.data
  const selected = data?.notifications.find((item) => item.id === detail.selectedId) ?? null

  return (
    <>
      <PageHeader
        title="알림"
        lead="실패, 승인 대기, 용량 부족처럼 알아야 할 일을 모아 둡니다. 원인이 사라지면 ‘해결됨’으로 저절로 옮겨집니다."
      />
      <AdminGate operator={operator}>
        <ApiFailure error={list.error} onRetry={list.reload} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}

        <FilterChips
          label="알림 상태"
          options={[
            { value: 'unread', label: '새 알림', count: data?.counts.unread },
            { value: 'acknowledged', label: '확인함' },
            { value: 'resolved', label: '해결됨' },
            { value: '', label: '전체' },
          ]}
          value={state}
          onChange={(next) => {
            setState(next)
            setPage(0)
          }}
        />

        {list.loading && !data ? <Loading label="알림을 불러오는 중…" /> : null}
        {data ? (
          <section className="card" aria-labelledby="notification-list-title">
            <div className="card-head">
              <h2 id="notification-list-title" className="card-title">
                알림 {data.total}건
              </h2>
              <button type="button" className="btn btn--ghost btn--small" onClick={list.reload} disabled={list.loading}>
                {list.loading ? '확인 중…' : '새로고침'}
              </button>
            </div>
            {data.notifications.length === 0 ? (
              <Empty>{(!severity && EMPTY_TEXT[state]) || '조건에 맞는 알림이 없습니다.'}</Empty>
            ) : (
              <CompactList label="알림 목록">
                {data.notifications.map((item) => (
                  <CompactRow
                    key={item.id}
                    title={item.title}
                    status={stateBadge(item)}
                    meta={[categoryLabel(item.category), formatAgo(item.lastSeenAt), stateNote(item)].filter(
                      (part): part is string => Boolean(part),
                    )}
                    open={detail.selectedId === item.id}
                    onOpen={detail.openFrom(item.id)}
                  />
                ))}
              </CompactList>
            )}
            <Pager
              total={data.total}
              offset={page * PAGE_SIZE}
              limit={PAGE_SIZE}
              nextOffset={data.nextOffset}
              onOffset={(next) => setPage(Math.floor(next / PAGE_SIZE))}
            />
            <details className="details">
              <summary>중요도로 좁히기</summary>
              <div className="field">
                <label className="label" htmlFor="notif-severity">
                  중요도
                </label>
                <select
                  id="notif-severity"
                  className="select"
                  value={severity}
                  onChange={(event) => {
                    setSeverity(event.target.value)
                    setPage(0)
                  }}
                >
                  <option value="">전체</option>
                  {SEVERITIES.map((value) => (
                    <option key={value} value={value}>
                      {severityLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
            </details>
          </section>
        ) : null}

        {data ? (
          <p className="subtle-note">
            알림은 이 화면에서만 볼 수 있습니다. 이메일과 휴대폰 푸시는 아직 연결되지 않았습니다. 방해 금지 시간{' '}
            {data.quiet.start}–{data.quiet.end} · <Link to="/settings">설정에서 바꾸기</Link>
          </p>
        ) : null}

        {selected ? (
          <DetailSheet
            eyebrow={`알림 · ${categoryLabel(selected.category)}`}
            title={selected.title}
            meta={`${formatTime(selected.lastSeenAt)}${selected.occurrenceCount > 1 ? ` · ${selected.occurrenceCount}번 확인됨` : ''}`}
            badge={<Badge tone={stateBadge(selected).tone}>{stateBadge(selected).label}</Badge>}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
            footer={
              <div className="approval-actions">
                {selected.state === 'unread' ? (
                  <button type="button" className="btn btn--primary btn--action" onClick={() => void act(selected, 'ack')} disabled={busy}>
                    확인
                  </button>
                ) : (
                  <button type="button" className="btn btn--action" onClick={() => void act(selected, 'unack')} disabled={busy}>
                    새 알림으로 되돌리기
                  </button>
                )}
                {selected.resolvedAt ? null : (
                  <button type="button" className="btn btn--action" onClick={() => void act(selected, 'snooze')} disabled={busy}>
                    1시간 뒤에 다시
                  </button>
                )}
                {selected.state === 'dismissed' ? null : (
                  <button type="button" className="btn btn--action" onClick={() => void act(selected, 'dismiss')} disabled={busy}>
                    치우기
                  </button>
                )}
              </div>
            }
          >
            {error ? (
              <div className="notice notice--warn" role="alert">
                {error}
              </div>
            ) : null}
            <p className="card-text">{selected.summary}</p>
            {selected.resolvedAt ? (
              <p className="card-meta">원인이 사라져 {formatTime(selected.resolvedAt)}에 해결됐습니다. 따로 할 일은 없습니다.</p>
            ) : selected.reopened ? (
              <p className="card-meta">같은 일이 다시 확인돼 새 알림으로 올라왔습니다.</p>
            ) : null}
            {selected.snoozed ? <p className="card-meta">{formatTime(selected.snoozedUntil)}에 다시 알립니다.</p> : null}
            <div className="btn-row">
              {selected.taskId ? (
                <Link className="btn" to={`/tasks?query=${selected.taskId}&open=${selected.taskId}`}>
                  업무 열기
                </Link>
              ) : null}
              {selected.reportId ? (
                <Link className="btn" to={`/reports?open=${selected.reportId}`}>
                  보고서 열기
                </Link>
              ) : null}
              {selected.category === 'approval' ? (
                <Link className="btn" to={selected.taskId ? `/approvals?open=${selected.taskId}` : '/approvals'}>
                  승인 화면으로
                </Link>
              ) : null}
            </div>
            <TechnicalDetails>
              <pre className="pre-block">
                {JSON.stringify({ fingerprint: selected.fingerprint, meta: selected.meta }, null, 2)}
              </pre>
            </TechnicalDetails>
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}
