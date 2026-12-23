import { Link } from 'react-router-dom'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type AuditEvent, type AuditEventListData } from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { DECISION_EVENT_LABELS } from '../admin/labels'
import { ApiFailure, Empty, Loading } from '../admin/ui'

const PER_EVENT = 10

/**
 * Past decisions, asked for by event name. The screen used to read the last 60 events of
 * the whole system and keep the approvals among them, so a busy hour emptied it (A45).
 */
async function loadDecisions(client: SupabaseClient): Promise<ApiEnvelope<AuditEvent[]>> {
  const answers = await Promise.all(
    Object.keys(DECISION_EVENT_LABELS).map((eventType) => auroraApi.listEvents(client, { eventType, limit: PER_EVENT })),
  )
  const failed = answers.find((answer) => !answer.ok)
  if (failed) return failed as ApiEnvelope<AuditEventListData> as unknown as ApiEnvelope<AuditEvent[]>
  const events = answers
    .flatMap((answer) => answer.data?.events ?? [])
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
  return { ...answers[0], data: events }
}

const STATUS_LABELS: Record<string, string> = { approved: '승인', rejected: '반려', expired: '기한 지남' }

export function DecisionHistory({ client, requestsAvailable }: { client: SupabaseClient; requestsAvailable: boolean }) {
  const events = useEnvelope(client, 'decision-events', () => loadDecisions(client))
  const requests = useEnvelope(client, 'decided-requests', () => auroraApi.listAgentRequests(client, 'decided', 20), {
    enabled: requestsAvailable,
  })
  const answered = requests.data?.requests ?? []

  return (
    <>
      <ApiFailure error={events.error} onRetry={events.reload} />
      <ApiFailure error={requests.error} onRetry={requests.reload} />
      {events.loading && !events.data ? <Loading /> : null}

      {answered.length > 0 ? (
        <section aria-labelledby="answered-title">
          <h3 id="answered-title" className="card-title">
            AI에게 답한 것
          </h3>
          <ul className="list">
            {answered.map((item) => (
              <li key={item.id} className="history-item">
                <strong>{item.title}</strong>
                <span>
                  {STATUS_LABELS[item.status] ?? item.status}
                  {item.decision.note ? ` — ${item.decision.note}` : ''}
                </span>
                <span className="todo-meta">
                  {[item.requester?.name, formatTime(item.decision.at ?? item.expiresAt)].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {events.data ? (
        <section aria-labelledby="decision-events-title">
          <h3 id="decision-events-title" className="card-title">
            승인·반려·긴급 정지 기록
          </h3>
          {events.data.length === 0 ? (
            <Empty>아직 기록이 없습니다.</Empty>
          ) : (
            <ul className="list" aria-label="결정 기록">
              {events.data.map((event) => {
                const reason = event.payload.reason ?? event.payload.note
                return (
                  <li key={event.id} className="history-item">
                    <strong>{DECISION_EVENT_LABELS[event.eventType] ?? event.eventType}</strong>
                    {reason ? <span>{REASON_LABELS[String(reason)] ?? String(reason)}</span> : null}
                    <span className="todo-meta">
                      {event.actorName ?? '시스템'} · {formatTime(event.occurredAt)}
                      {event.targetType === 'task' && event.targetId ? (
                        <>
                          {' · '}
                          <Link to={`/tasks?query=${event.targetId}&open=${event.targetId}`}>업무 열기</Link>
                        </>
                      ) : null}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="subtle-note">종류마다 최근 {PER_EVENT}건씩 보여 줍니다. 기록은 고치거나 지울 수 없습니다.</p>
        </section>
      ) : null}
    </>
  )
}

const REASON_LABELS: Record<string, string> = {
  APPROVAL_EXPIRED: '기한이 지남',
  APPROVAL_PAYLOAD_CHANGED: '승인 요청 뒤에 내용이 바뀜',
}
