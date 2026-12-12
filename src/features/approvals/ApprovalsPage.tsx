import { useDetailSelection } from '../admin/useDetailSelection'
import { useState, type RefObject } from 'react'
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
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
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
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const detail = useDetailSelection()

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
    // One decision at a time: a second tap while the first request is in flight
    // would send two decisions for one payload hash.
    if (busy) return
    setBusy(approval.id)
    setNotice(null)
    setError(null)
    setErrorCode(null)
    try {
      const answer = await auroraApi.decideApproval(operator.client!, {
        taskId: approval.id,
        decision,
        note: notes[approval.id]?.trim() || null,
        payloadHash: approval.approvalPayloadHash,
        requestId: newRequestId(),
      })
      if (answer.ok) {
        // Success is shown only after the server answered (§12.1, T06).
        setNotice(answer.message || '결정을 반영했습니다.')
        approvals.reload()
        audit.reload()
      } else {
        setError(answer.message)
        setErrorCode(answer.code)
      }
    } catch {
      setError('결정을 보내지 못했습니다. 연결을 확인하고 최신 상태를 새로고침하세요.')
      setErrorCode('NETWORK_ERROR')
    } finally {
      setBusy(null)
    }
  }

  const auditEvents = (audit.data?.events ?? []).filter(
    (event) => event.eventType.includes('approval') || event.eventType.includes('emergency_stop'),
  )

  const isExpired = (approval: ApprovalSummary) =>
    approval.approvalExpiresAt ? new Date(approval.approvalExpiresAt).getTime() < Date.now() : false
  const selected = (approvals.data?.approvals ?? []).find((approval) => approval.id === detail.selectedId) ?? null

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
            {errorCode ? <strong>{errorCode}</strong> : null} {error}
            <div className="btn-row" style={{ marginTop: 'var(--space-2)' }}>
              <button type="button" className="btn" onClick={() => approvals.reload()} disabled={approvals.loading}>
                {approvals.loading ? '새로고침 중…' : '최신 상태 새로고침'}
              </button>
            </div>
            <p className="subtle-note">
              만료·버전 충돌이면 이 화면의 내용이 이미 낡았습니다. 새로고침하면 서버의 현재 상태와 해시를 다시
              읽습니다. 그래도 결정이 거절되면 서버 정책이 거절한 것이므로 여기서 반복하지 마세요.
            </p>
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

        <section className="card" aria-labelledby="approval-list-title">
          <div className="card-head">
            <h2 id="approval-list-title" className="card-title">
              대기 {approvals.data?.approvals.length ?? 0}건
            </h2>
            <Badge tone="badge--muted">누르면 승인 검토가 열립니다</Badge>
          </div>
          {(approvals.data?.approvals ?? []).length === 0 ? null : (
            <CompactList label="승인 요청 목록">
              {(approvals.data?.approvals ?? []).map((approval) => {
                const expired = isExpired(approval)
                return (
                  <CompactRow
                    key={approval.id}
                    title={approval.title}
                    status={{ label: expired ? '만료됨' : '대기', tone: expired ? 'badge--danger' : 'badge--wait' }}
                    meta={[
                      `위험도 ${approval.risk ?? '미지정'} · ${approval.kind}`,
                      `만료 ${formatTime(approval.approvalExpiresAt)}`,
                      approval.latestSummary ? `요약 ${approval.latestSummary}` : '요약 없음',
                    ]}
                    open={detail.selectedId === approval.id}
                    onOpen={detail.openFrom(approval.id)}
                  />
                )
              })}
            </CompactList>
          )}
        </section>

        {selected ? (
          <ApprovalDetail
            key={selected.id}
            approval={selected}
            expired={isExpired(selected)}
            note={notes[selected.id] ?? ''}
            onNote={(text) => setNotes({ ...notes, [selected.id]: text })}
            busy={busy}
            error={error}
            errorCode={errorCode}
            reloading={approvals.loading}
            onReload={() => approvals.reload()}
            onDecide={(decision) => void decide(selected, decision)}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
          />
        ) : null}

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

/**
 * The approval review, opened from its summary row.
 *
 * The decision buttons live in the sheet's sticky footer and stay tied to the
 * hash and expiry the server sent: a detail that was opened before a payload
 * change must be refreshed, not re-decided from memory.
 */
function ApprovalDetail({
  approval,
  expired,
  note,
  onNote,
  busy,
  error,
  errorCode,
  reloading,
  onReload,
  onDecide,
  onClose,
  returnFocusRef,
}: {
  approval: ApprovalSummary
  expired: boolean
  note: string
  onNote: (text: string) => void
  busy: string | null
  /** A refused or failed decision must be readable without closing the review. */
  error: string | null
  errorCode: string | null
  reloading: boolean
  onReload: () => void
  onDecide: (decision: 'approve' | 'reject') => void
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}) {
  const target = payloadText(approval.payload, ['target', 'target_url', 'url', 'recipient', 'account', 'accountLabel'])
  const cost = payloadText(approval.payload, ['cost', 'costKrw', 'amount', 'price', 'fee'])
  const privacy = payloadText(approval.payload, ['pii', 'personalData', 'personal_data', 'sensitivity'])

  return (
    <DetailSheet
      eyebrow={`승인 검토 · ${approval.kind}`}
      title={approval.title}
      meta={`우선순위 ${approval.priority} · 위험도 ${approval.risk ?? '미지정'} · 검증 ${verificationLevelLabel(approval.verificationLevel)}`}
      badge={<Badge tone={expired ? 'badge--danger' : 'badge--wait'}>{expired ? '만료됨' : '대기'}</Badge>}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <div className="approval-actions">
            <button
              type="button"
              className="btn btn--primary btn--action"
              onClick={() => onDecide('approve')}
              disabled={busy !== null || expired}
            >
              {busy === approval.id ? '반영 중…' : '승인'}
            </button>
            <button
              type="button"
              className="btn btn--danger btn--action"
              onClick={() => onDecide('reject')}
              disabled={busy !== null || expired}
            >
              반려
            </button>
          </div>
          {expired ? (
            <p className="subtle-note">
              만료된 승인은 서버가 거절합니다. 업무를 다시 열어 승인을 요청한 뒤 새 해시로 결정하세요.
            </p>
          ) : (
            <p className="subtle-note">
              결정은 위 해시에 묶입니다. payload·대상·권한이 바뀌면 서버가 거절하므로 이 화면을 믿지 말고 새로고침해
              확인하세요.
            </p>
          )}
        </>
      }
    >
      <p className="card-text">최근 요약: {approval.latestSummary ?? '제출된 요약이 없습니다.'}</p>

      {error ? (
        <div className="notice notice--warn" role="alert">
          {errorCode ? <strong>{errorCode}</strong> : null} {error}
          <div className="btn-row" style={{ marginTop: 'var(--space-2)' }}>
            <button type="button" className="btn" onClick={onReload} disabled={reloading}>
              {reloading ? '새로고침 중…' : '최신 상태 새로고침'}
            </button>
          </div>
          <p className="subtle-note">
            만료·버전 충돌이면 이 화면의 내용이 이미 낡았습니다. 새로고침하면 서버의 현재 상태와 해시를 다시
            읽습니다.
          </p>
        </div>
      ) : null}

      <h3 className="card-title">무엇을 승인하는지</h3>
      <DetailList
        items={[
          {
            label: '목적',
            value: approval.objective ?? approval.latestSummary ?? '목적 문구가 서버 응답에 없습니다',
          },
          {
            label: '대상',
            value: target ?? 'payload에 대상 필드 없음 — 원본 payload 확인',
            tone: target ? undefined : 'is-missing',
          },
          {
            label: '실행 내용',
            value: approval.approvalPayloadHash ?? 'payload 해시 없음 — 서버가 해시를 주지 않았습니다',
            tone: approval.approvalPayloadHash ? undefined : 'is-missing',
          },
          {
            label: '비용',
            value: cost ?? '비용 정보 없음 — 0원 확인 아님',
            tone: cost ? undefined : 'is-missing',
          },
          {
            label: '개인정보',
            value: privacy ?? 'payload에 개인정보 범위가 적혀 있지 않음 — 원본 확인',
            tone: privacy ? undefined : 'is-missing',
          },
          {
            label: '위험·검증',
            value: `${approval.risk ?? '위험도 미지정'} · ${verificationLevelLabel(approval.verificationLevel)}`,
          },
          {
            label: '유효기간',
            value: `요청 ${formatTime(approval.approvalRequestedAt)} · 만료 ${formatTime(approval.approvalExpiresAt)}`,
          },
          {
            label: '효과 키',
            value: approval.effectKey ?? '없음 — 외부 효과 키가 기록되지 않았습니다',
            tone: approval.effectKey ? undefined : 'is-missing',
          },
          {
            label: '원복',
            value: '이미 외부에서 실행된 행동은 승인 취소로 자동 원복되지 않습니다',
            tone: 'is-missing',
          },
        ]}
      />

      <div className="chips">
        <span className="chip">버전 {approval.version}</span>
        <span className={`chip ${expired ? 'chip--warn' : ''}`}>
          {expired ? '만료 시각이 지났습니다' : '유효한 승인 요청'}
        </span>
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
          value={note}
          onChange={(event) => onNote(event.target.value)}
        />
      </div>

      <div className="btn-row">
        <Badge tone={taskStatusBadge(approval.status)}>{approval.status}</Badge>
        <Link className="link-button" to={`/tasks?query=${encodeURIComponent(approval.title)}`}>
          업무 상세로
        </Link>
      </div>
    </DetailSheet>
  )
}

/**
 * Reads a scalar out of the approval payload by trying a few documented key
 * names. Anything missing returns null so the screen can say the field is not
 * there instead of filling it with a comforting default.
 */
function payloadText(payload: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim()) return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'boolean') return value ? '예' : '아니오'
  }
  return null
}
