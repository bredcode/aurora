import { useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type ApprovalSummary } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { eventSeverityLabel, taskStatusBadge, verificationLevelLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  Empty,
  Loading,
  PageHeader,
  PermissionNote,
} from '../admin/ui'

/**
 * `/approvals` — the exact action, its payload hash, approve/reject, expiry and
 * the audit trail (§12.1).
 *
 * The hash shown is the one the server computed over payload+result. It is sent
 * back with the decision, so an approval cannot silently apply to a changed
 * payload (T06). An expired request is shown with its time, not hidden.
 */
export function ApprovalsPage() {
  const operator = useOperator()
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})

  const approvals = useEnvelope(
    operator.client,
    'approvals',
    () => auroraApi.listApprovals(operator.client!, 50),
    { enabled: operator.isAdmin },
  )

  const audit = useEnvelope(
    operator.client,
    'approval-audit',
    () => auroraApi.listEvents(operator.client!, { limit: 60 }),
    { enabled: operator.isAdmin },
  )

  const decide = async (approval: ApprovalSummary, decision: 'approve' | 'reject') => {
    setBusy(approval.id)
    setNotice(null)
    setError(null)
    try {
      const answer = await auroraApi.decideApproval(operator.client!, {
        taskId: approval.id,
        decision,
        note: notes[approval.id]?.trim() || null,
        payloadHash: approval.approvalPayloadHash,
        requestId: newRequestId(),
      })
      if (answer.ok) {
        setNotice(answer.message || '결정을 반영했습니다.')
        approvals.reload()
        audit.reload()
      } else {
        setError(answer.message)
      }
    } finally {
      setBusy(null)
    }
  }

  const auditEvents = (audit.data?.events ?? []).filter(
    (event) => event.eventType.includes('approval') || event.eventType.includes('emergency_stop'),
  )

  return (
    <>
      <PageHeader
        eyebrow="일 · 승인"
        title="승인 대기"
        lead="승인은 payload 해시와 만료 시각에 결속됩니다. 승인 뒤 payload·대상·권한이 바뀌면 서버가 거절하고 감사 이벤트가 남습니다."
        actions={
          <>
            <Link className="btn btn--ghost" to="/tasks?status=waiting_approval">
              업무에서 보기
            </Link>
            <Link className="btn btn--ghost" to="/settings">
              긴급 정지
            </Link>
          </>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={approvals.error ?? audit.error} />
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
        {approvals.loading && !approvals.data ? <Loading /> : null}

        {approvals.data && approvals.data.approvals.length === 0 ? (
          <article className="card">
            <Empty>승인 대기 중인 업무가 없습니다. 승인이 필요한 업무가 생기면 여기와 알림 센터에 나타납니다.</Empty>
            <PermissionNote>
              승인이 필요 없는 저위험 업무는 정책 범위 안에서 자동으로 진행됩니다. 정책 변경은 설정에서 관리자만
              합니다.
            </PermissionNote>
          </article>
        ) : null}

        <div className="task-cards">
          {(approvals.data?.approvals ?? []).map((approval) => {
            const expired = approval.approvalExpiresAt
              ? new Date(approval.approvalExpiresAt).getTime() < Date.now()
              : false
            return (
              <article className="card" key={approval.id}>
                <div className="card-head">
                  <div>
                    <h2 className="card-title">{approval.title}</h2>
                    <p className="card-meta">
                      {approval.kind} · 우선순위 {approval.priority} · 위험도 {approval.risk} · 검증{' '}
                      {verificationLevelLabel(approval.verificationLevel)}
                    </p>
                  </div>
                  <Badge tone={expired ? 'badge--danger' : 'badge--wait'}>
                    {expired ? '만료됨' : '대기'}
                  </Badge>
                </div>
                {approval.objective ? <p className="card-text">{approval.objective}</p> : null}
                <p className="card-text">
                  최근 요약: {approval.latestSummary ?? '제출된 요약이 없습니다.'}
                </p>
                <div className="chips">
                  <span className="chip">요청 {formatTime(approval.approvalRequestedAt)}</span>
                  <span className="chip">만료 {formatTime(approval.approvalExpiresAt)}</span>
                  <span className="chip">payload {approval.approvalPayloadHash ?? '해시 없음'}</span>
                  <span className="chip">버전 {approval.version}</span>
                </div>
                <details className="details">
                  <summary>원본 payload (앞부분)</summary>
                  <pre className="pre-block">{JSON.stringify(approval.payload, null, 2).slice(0, 1500)}</pre>
                </details>
                <div className="field">
                  <label className="label" htmlFor={`approval-note-${approval.id}`}>
                    결정 메모
                  </label>
                  <input
                    id={`approval-note-${approval.id}`}
                    className="input"
                    value={notes[approval.id] ?? ''}
                    onChange={(event) => setNotes({ ...notes, [approval.id]: event.target.value })}
                  />
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void decide(approval, 'approve')}
                    disabled={busy !== null || expired}
                  >
                    {busy === approval.id ? '반영 중…' : '승인'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void decide(approval, 'reject')}
                    disabled={busy !== null || expired}
                  >
                    반려
                  </button>
                  {expired ? (
                    <span className="muted">만료된 승인은 서버가 거절합니다. 업무를 다시 열어 승인을 요청하세요.</span>
                  ) : null}
                </div>
                <div className="btn-row">
                  <Badge tone={taskStatusBadge(approval.status)}>{approval.status}</Badge>
                  <Link className="link-button" to={`/tasks?query=${encodeURIComponent(approval.title)}`}>
                    업무 상세로
                  </Link>
                </div>
              </article>
            )
          })}
        </div>

        <section className="card" aria-labelledby="approval-audit-title">
          <div className="card-head">
            <h2 id="approval-audit-title" className="card-title">
              감사 이력
            </h2>
            <Badge tone="badge--muted">{auditEvents.length}건</Badge>
          </div>
          {audit.loading && !audit.data ? <Loading /> : null}
          {audit.data && auditEvents.length === 0 ? (
            <Empty>승인·반려·긴급 정지 이벤트가 아직 없습니다.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">시각</th>
                    <th scope="col">이벤트</th>
                    <th scope="col">심각도</th>
                    <th scope="col">주체</th>
                    <th scope="col">사유</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.map((event) => (
                    <tr key={event.id}>
                      <td>{formatTime(event.occurredAt)}</td>
                      <td>{event.eventType}</td>
                      <td>{eventSeverityLabel(event.severity)}</td>
                      <td>{event.actorName ?? '시스템'}</td>
                      <td>{String(event.payload.reason ?? event.payload.note ?? '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PermissionNote>감사 이벤트는 append-only이며 수정·삭제 기록은 남지 않습니다.</PermissionNote>
        </section>
      </AdminGate>
    </>
  )
}
