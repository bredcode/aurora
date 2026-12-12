import { useDetailSelection } from '../admin/useDetailSelection'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type NotificationItem } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  categoryLabel,
  severityBadge,
  severityLabel,
} from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
  Pager,
  PermissionNote,
  Stat,
} from '../admin/ui'
import { QuietHoursForm } from '../admin/QuietHoursForm'

const SEVERITIES = ['critical', 'important', 'normal', 'trend', 'auto']
const STATES = ['unread', 'acknowledged', 'dismissed']

/**
 * `/notifications` — importance, acknowledgement, duplicate bundles and quiet
 * hours (§12.3, T27).
 *
 * The centre is derived from observed conditions. The same condition read twice
 * inside the cooldown is one row with an occurrence count; acknowledged rows stay
 * visible; a cleared condition is marked as no longer active instead of deleted.
 * Email and push are reported as not connected because nothing sends them yet.
 */
export function NotificationsPage() {
  const operator = useOperator()
  const [severity, setSeverity] = useState('')
  const [state, setState] = useState('')
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const detail = useDetailSelection()
  const limit = 25

  const list = useEnvelope(
    operator.client,
    `notifications:${severity}:${state}:${page}`,
    () =>
      auroraApi.listNotifications(operator.client!, {
        severity: severity || null,
        state: state || null,
        limit,
        offset: page * limit,
      }),
    { enabled: operator.isAdmin },
  )

  const act = async (item: NotificationItem, action: 'ack' | 'unack' | 'dismiss' | 'snooze') => {
    setBusy(item.id)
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
        list.reload()
      } else {
        setError(answer.message)
      }
    } finally {
      setBusy(null)
    }
  }

  const settings = list.data?.settings
  const selectedNotification =
    (list.data?.notifications ?? []).find((item) => item.id === detail.selectedId) ?? null

  return (
    <>
      <PageHeader
        eyebrow="시스템 · 알림"
        title="알림 센터"
        lead="중요도·확인 상태·중복 묶음·방해 금지 시간을 한 화면에서 봅니다. 같은 조건은 fingerprint로 묶여 한 번만 알리고, 확인한 알림은 이력으로 남습니다."
        actions={
          <>
            <button type="button" className="btn" onClick={() => list.reload()} disabled={list.loading}>
              {list.loading ? '동기화 중…' : '지금 동기화'}
            </button>
            <Link className="btn btn--ghost" to="/settings">
              정책 설정
            </Link>
          </>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={list.error} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="notice notice--warn" role="alert">
            {error}
          </div>
        ) : null}
        {list.loading && !list.data ? <Loading label="알림을 동기화하는 중…" /> : null}

        {list.data ? (
          <>
            <div className="stat-row">
              <Stat label="긴급" value={list.data.counts.bySeverity.critical} hint="확인 전 즉시" />
              <Stat label="중요" value={list.data.counts.bySeverity.important} hint="수시" />
              <Stat label="일반·추세" value={list.data.counts.bySeverity.normal + list.data.counts.bySeverity.trend} />
              <Stat label="미확인" value={list.data.counts.unread} hint={`전체 ${list.data.counts.total}건`} />
            </div>

            <div className="grid grid-2">
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">방해 금지 시간</h2>
                  <Badge tone={list.data.quiet.inQuietHours ? 'badge--wait' : 'badge--ok'}>
                    {list.data.quiet.inQuietHours ? '지금 방해 금지' : '지금 알림 가능'}
                  </Badge>
                </div>
                <p className="card-text">
                  {list.data.quiet.start}–{list.data.quiet.end} ({list.data.quiet.timezone}) · 현재{' '}
                  {list.data.quiet.localTime}
                </p>
                <p className="card-meta">{list.data.quiet.note}</p>
                {list.data.quiet.inQuietHours ? (
                  <p className="card-meta">일반·추세 알림 {list.data.quiet.suppressedCount}건이 외부 발송에서 보류됩니다.</p>
                ) : null}
                {settings ? (
                  <QuietHoursForm
                    client={operator.client!}
                    settings={settings}
                    onSaved={(text) => {
                      setNotice(text)
                      list.reload()
                    }}
                  />
                ) : null}
              </article>

              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">전달 경로</h2>
                  <Badge tone="badge--muted">실제 전송 상태</Badge>
                </div>
                <ul className="list">
                  {Object.entries(list.data.delivery).map(([channel, value]) => (
                    <li key={channel} className="list-row">
                      <span>{channel}</span>
                      <Badge tone={value.state === 'active' ? 'badge--ok' : 'badge--muted'}>{value.state}</Badge>
                    </li>
                  ))}
                </ul>
                <p className="card-meta">
                  웹 알림 센터가 지금 유일하게 실제로 보이는 경로입니다. 이메일·푸시는 연결과 수신 테스트 전에는
                  켜지 않습니다.
                </p>
                <h3 className="card-title">묶음</h3>
                {list.data.groups.length === 0 ? (
                  <Empty>묶을 알림이 없습니다.</Empty>
                ) : (
                  <div className="chips">
                    {list.data.groups.map((group) => (
                      <span className="chip" key={group.category}>
                        {categoryLabel(group.category)} {group.unread}/{group.count}
                      </span>
                    ))}
                  </div>
                )}
              </article>
            </div>

            <section className="card" aria-labelledby="notification-list-title">
              <div className="card-head">
                <h2 id="notification-list-title" className="card-title">
                  알림 {list.data.total}건
                </h2>
                <div className="btn-row">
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
                  <div className="field">
                    <label className="label" htmlFor="notif-state">
                      상태
                    </label>
                    <select
                      id="notif-state"
                      className="select"
                      value={state}
                      onChange={(event) => {
                        setState(event.target.value)
                        setPage(0)
                      }}
                    >
                      <option value="">전체</option>
                      {STATES.map((value) => (
                        <option key={value} value={value}>
                          {value === 'unread' ? '미확인' : value === 'acknowledged' ? '확인' : '닫힘'}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {list.data.notifications.length === 0 ? (
                <Empty>조건에 맞는 알림이 없습니다. 조건이 생기면 이 화면을 열 때 관측되어 추가됩니다.</Empty>
              ) : (
                <CompactList label="알림 목록">
                  {list.data.notifications.map((item) => (
                    <CompactRow
                      key={item.id}
                      title={item.title}
                      status={{ label: severityLabel(item.severity), tone: severityBadge(item.severity) }}
                      meta={[
                        item.state === 'unread' ? '미확인' : item.state === 'acknowledged' ? '확인' : '닫힘',
                        item.stillActive ? '진행 중' : '해소됨',
                        `${categoryLabel(item.category)} · ${formatTime(item.lastSeenAt)}`,
                      ]}
                      open={detail.selectedId === item.id}
                      onOpen={detail.openFrom(item.id)}
                    />
                  ))}
                </CompactList>
              )}
              <Pager
                total={list.data.total}
                offset={page * limit}
                limit={limit}
                nextOffset={list.data.nextOffset}
                onOffset={(next) => setPage(Math.floor(next / limit))}
              />
              <PermissionNote>
                같은 fingerprint의 반복 관측은 쿨다운 안에서 1건으로 셉니다. 닫은 알림도 조건이 다시 관측되면 새
                알림으로 나타납니다.
              </PermissionNote>
            </section>

            {selectedNotification ? (
              <DetailSheet
                eyebrow={`알림 · ${categoryLabel(selectedNotification.category)}`}
                title={selectedNotification.title}
                meta={`${formatTime(selectedNotification.lastSeenAt)} · 관측 ${selectedNotification.occurrenceCount}회`}
                badge={<Badge tone={severityBadge(selectedNotification.severity)}>{severityLabel(selectedNotification.severity)}</Badge>}
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
                footer={
                  <div className="approval-actions">
                    {selectedNotification.state !== 'acknowledged' ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--action"
                        onClick={() => void act(selectedNotification, 'ack')}
                        disabled={busy !== null}
                      >
                        확인
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--action"
                        onClick={() => void act(selectedNotification, 'unack')}
                        disabled={busy !== null}
                      >
                        미확인으로
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn--ghost btn--action"
                      onClick={() => void act(selectedNotification, 'snooze')}
                      disabled={busy !== null}
                    >
                      1시간 미루기
                    </button>
                    <button
                      type="button"
                      className="btn btn--danger btn--action"
                      onClick={() => void act(selectedNotification, 'dismiss')}
                      disabled={busy !== null}
                    >
                      닫기
                    </button>
                  </div>
                }
              >
                {error ? (
                  <div className="notice notice--warn" role="alert">
                    {error}
                  </div>
                ) : null}
                <div className="chips">
                  <Badge tone={selectedNotification.state === 'unread' ? 'badge--wait' : 'badge--muted'}>
                    {selectedNotification.state === 'unread'
                      ? '미확인'
                      : selectedNotification.state === 'acknowledged'
                        ? '확인'
                        : '닫힘'}
                  </Badge>
                  {selectedNotification.stillActive ? (
                    <Badge tone="badge--warn">진행 중</Badge>
                  ) : (
                    <Badge tone="badge--ok">해소됨</Badge>
                  )}
                </div>
                <p className="card-text">{selectedNotification.summary}</p>
                {selectedNotification.reopened ? (
                  <p className="card-meta">확인 뒤 새 관측이 있어 다시 열렸습니다.</p>
                ) : null}
                {selectedNotification.snoozed ? (
                  <p className="card-meta">다시 알림: {formatTime(selectedNotification.snoozedUntil)}</p>
                ) : null}
                {selectedNotification.taskId ? (
                  <Link className="link-button" to={`/tasks?query=${encodeURIComponent(selectedNotification.taskTitle ?? '')}`}>
                    업무 보기
                  </Link>
                ) : null}
                <details className="details">
                  <summary>fingerprint·메타</summary>
                  <pre className="pre-block">
                    {JSON.stringify({ fingerprint: selectedNotification.fingerprint, meta: selectedNotification.meta }, null, 2)}
                  </pre>
                </details>
              </DetailSheet>
            ) : null}
          </>
        ) : null}
      </AdminGate>
    </>
  )
}
