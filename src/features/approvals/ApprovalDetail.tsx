import { useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApprovalSummary } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { formatTime } from '../agent/agentLabels'
import { riskLabel, taskKindLabel, verificationLevelLabel } from '../admin/labels'
import { ResultView } from '../admin/ResultView'
import { ApiFailure, Badge, DetailList, DetailSheet, Loading, TechnicalDetails } from '../admin/ui'
import { useTaskResult } from '../tasks/useTaskResult'
import { payloadFacts } from './payloadFacts'

type Decision = 'approve' | 'reject' | 'renew'

/**
 * The review of one finished result: what came out first, then what approving it
 * means (§11). The decision stays tied to the hash the server sent, so a sheet opened
 * before a change must be refreshed, not re-decided from memory (T06). The hash moves
 * on with the list, so approving also waits for the report it belongs to: it has to be
 * on the screen, and one that replaced another while the sheet was open has to be read.
 */
export function ApprovalDetail({
  approval,
  expired,
  client,
  note,
  onNote,
  reloading,
  onReload,
  onDone,
  onClose,
  returnFocusRef,
}: {
  approval: ApprovalSummary
  expired: boolean
  client: SupabaseClient
  note: string
  onNote: (text: string) => void
  reloading: boolean
  onReload: () => void
  onDone: (text: string) => void
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}) {
  const [busy, setBusy] = useState<Decision | null>(null)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [renewed, setRenewed] = useState<string | null>(null)
  const result = useTaskResult(client, approval.id, approval.version, approval.approvalReportId)
  const bound = approval.approvalReportId
  const loaded = result.data?.report ?? null
  const report = bound && loaded?.id !== bound ? null : loaded
  const unread = bound ? !report : result.stale
  const [readHash, setReadHash] = useState(approval.approvalPayloadHash)
  const replaced = approval.approvalPayloadHash !== readHash

  const decide = async (decision: Decision) => {
    // One decision at a time: a second tap while the first request is in flight
    // would send two decisions for one payload hash.
    if (busy) return
    setBusy(decision)
    setError(null)
    setRenewed(null)
    try {
      const answer = await auroraApi.decideApproval(client, {
        taskId: approval.id,
        decision,
        note: note.trim() || null,
        payloadHash: approval.approvalPayloadHash,
        requestId: newRequestId(),
      })
      if (!answer.ok) {
        setError({ code: answer.code, message: answer.message })
      } else if (decision === 'renew') {
        // Not an approval yet: the sheet stays open so it can be approved now.
        setRenewed(answer.message)
        onReload()
      } else {
        // Success is shown only after the server answered (§12.1, T06).
        onDone(answer.message)
      }
    } catch {
      setError({ code: 'NETWORK_ERROR', message: '결정을 보내지 못했습니다. 연결을 확인한 뒤 새로고침하세요.' })
    } finally {
      setBusy(null)
    }
  }

  const button = (decision: Decision, label: string, tone: string) => (
    <button
      type="button"
      className={`btn btn--action ${tone}`}
      onClick={() => void decide(decision)}
      disabled={busy !== null || (decision === 'approve' && (unread || replaced))}
    >
      {busy === decision ? '처리 중…' : label}
    </button>
  )

  return (
    <DetailSheet
      eyebrow="결과 승인"
      title={approval.title}
      meta={`요청 ${formatTime(approval.approvalRequestedAt)}`}
      badge={<Badge tone={expired ? 'badge--danger' : 'badge--wait'}>{expired ? '기한 지남' : '승인 대기'}</Badge>}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          {expired ? (
            <p className="subtle-note">기한이 지나 바로 승인할 수 없습니다. 기한을 다시 시작하면 승인할 수 있습니다.</p>
          ) : unread && result.error ? (
            <p className="subtle-note">결과를 불러와야 승인할 수 있습니다.</p>
          ) : null}
          <div className="approval-actions">
            {expired ? button('renew', '기한 다시 시작', 'btn--primary') : button('approve', '승인', 'btn--primary')}
            {button('reject', '반려', 'btn--danger')}
          </div>
        </>
      }
    >
      {error ? (
        <div className="notice notice--warn" role="alert">
          <p>{error.message}</p>
          <p className="subtle-note">
            오류 코드 <code>{error.code}</code>
          </p>
          <button
            type="button"
            className="btn"
            disabled={reloading}
            onClick={() => {
              setError(null)
              result.reload()
              onReload()
            }}
          >
            최신 상태 새로고침
          </button>
        </div>
      ) : null}
      {renewed ? (
        <div className="notice notice--ok" role="status">
          {renewed}
        </div>
      ) : null}

      <section aria-labelledby="approval-result-title">
        <h3 id="approval-result-title" className="result-heading">
          승인할 결과
        </h3>
        {replaced ? (
          <div className="notice notice--warn" role="status">
            <p>보고 있는 동안 결과가 새로 제출됐습니다. 새 결과를 읽어야 승인할 수 있습니다.</p>
            {unread ? null : (
              <button type="button" className="btn" onClick={() => setReadHash(approval.approvalPayloadHash)}>
                새 결과를 읽었습니다
              </button>
            )}
          </div>
        ) : null}
        <ApiFailure error={result.error} onRetry={result.reload} />
        {result.loading && !report ? <Loading label="결과를 불러오는 중…" /> : null}
        {report ? (
          <>
            <ResultView body={report.body} summary={report.summary} />
            <Link to={`/reports?open=${report.id}`}>보고서로 열기 · 출처 보기</Link>
          </>
        ) : !result.loading && !(bound && result.error) ? (
          <p className="card-text">{approval.latestSummary ?? '제출된 결과가 없습니다.'}</p>
        ) : null}
      </section>

      <section aria-labelledby="approval-facts-title">
        <h3 id="approval-facts-title" className="result-heading">
          승인 전에 확인할 것
        </h3>
        <DetailList
          items={[
            { label: '목적', value: approval.objective ?? '목적이 적혀 있지 않습니다', tone: approval.objective ? undefined : 'is-missing' },
            ...payloadFacts(approval.payload),
            { label: '위험도', value: `${riskLabel(approval.risk)} · 검증 수준 ${verificationLevelLabel(approval.verificationLevel)}` },
            { label: '되돌리기', value: '이미 외부에서 실행된 행동은 승인 취소로 자동 원복되지 않습니다', tone: 'is-missing' },
            { label: '기한', value: approval.approvalExpiresAt ? formatTime(approval.approvalExpiresAt) : '없음' },
          ]}
        />
      </section>

      <div className="field">
        <label className="label" htmlFor={`approval-note-${approval.id}`}>
          메모 (선택)
        </label>
        <textarea
          id={`approval-note-${approval.id}`}
          className="textarea"
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(event) => onNote(event.target.value)}
          placeholder="반려할 때는 고칠 점을 적어 주세요"
        />
      </div>

      <Link to={`/tasks?query=${approval.id}&open=${approval.id}`}>업무 열기</Link>

      <TechnicalDetails title="자세한 정보">
        <DetailList
          items={[
            { label: '종류', value: taskKindLabel(approval.kind) },
            { label: '우선순위', value: approval.priority },
            {
              label: '내용 확인값',
              value: approval.approvalPayloadHash ?? '서버가 확인값을 주지 않았습니다',
              tone: approval.approvalPayloadHash ? undefined : 'is-missing',
            },
            {
              label: '중복 방지 키',
              value: approval.effectKey ?? '없음 — 외부 행동 키가 기록되지 않았습니다',
              tone: approval.effectKey ? undefined : 'is-missing',
            },
            { label: '버전', value: approval.version },
          ]}
        />
        <p className="subtle-note">승인 요청 뒤에 내용이 바뀌면 확인값이 달라져 서버가 승인을 거절합니다.</p>
        <pre className="pre-block">{JSON.stringify(approval.payload, null, 2).slice(0, 1500)}</pre>
      </TechnicalDetails>
    </DetailSheet>
  )
}
