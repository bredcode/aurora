import { useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type AgentRequest, type ApiEnvelope } from '../../lib/auroraApi'
import { formatTime } from '../agent/agentLabels'
import { requestActionLabel } from '../admin/labels'
import { ResultView } from '../admin/ResultView'
import { RichText } from '../admin/RichText'
import { ApiFailure, Badge, DetailList, DetailSheet, TechnicalDetails } from '../admin/ui'
import { payloadFacts } from './payloadFacts'

/**
 * A question or a permission an agent asked for in the middle of its work (A43).
 *
 * The server needs words to answer a question or to turn a request down, because the
 * agent decides its next step from them; the buttons wait for that text instead of
 * sending something the server will refuse.
 */
export function AgentRequestDetail({
  request,
  client,
  note,
  onNote,
  onReload,
  onDone,
  onClose,
  returnFocusRef,
}: {
  request: AgentRequest
  client: SupabaseClient
  note: string
  onNote: (text: string) => void
  onReload: () => void
  onDone: (text: string) => void
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState<ApiEnvelope<unknown> | null>(null)
  const question = request.actionType === 'question'
  const written = note.trim().length > 0
  const hasPayload = Object.keys(request.payload).length > 0
  const noteId = `request-note-${request.id}`

  const answer = async (decision: 'approve' | 'reject') => {
    if (busy) return
    setBusy(decision)
    setError(null)
    try {
      const reply = await auroraApi.resolveAgentRequest(client, { id: request.id, decision, note: note.trim() || null })
      if (reply.ok) onDone(question && decision === 'approve' ? '답을 보냈습니다.' : reply.message)
      else setError(reply)
    } finally {
      setBusy(null)
    }
  }

  return (
    <DetailSheet
      eyebrow={question ? 'AI가 물어봅니다' : 'AI가 허락을 기다립니다'}
      title={request.title}
      meta={[request.requester?.name, formatTime(request.createdAt)].filter(Boolean).join(' · ')}
      badge={<Badge tone="badge--wait">{requestActionLabel(request.actionType)}</Badge>}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          {written ? null : (
            <p className="subtle-note">{question ? '답을 적으면 보낼 수 있습니다.' : '반려하려면 이유를 적어 주세요.'}</p>
          )}
          <div className="approval-actions">
            <button
              type="button"
              className="btn btn--primary btn--action"
              onClick={() => void answer('approve')}
              disabled={busy !== null || (question && !written)}
            >
              {busy === 'approve' ? '보내는 중…' : question ? '답 보내기' : '승인'}
            </button>
            <button
              type="button"
              className="btn btn--danger btn--action"
              onClick={() => void answer('reject')}
              disabled={busy !== null || !written}
            >
              {busy === 'reject' ? '보내는 중…' : '반려'}
            </button>
          </div>
        </>
      }
    >
      <ApiFailure error={error} onRetry={onReload} />
      <RichText text={request.summary} />

      <div className="field">
        <label className="label" htmlFor={noteId}>
          {question ? '답' : '메모'}
        </label>
        <textarea
          id={noteId}
          className="textarea"
          rows={question ? 4 : 2}
          maxLength={2000}
          value={note}
          onChange={(event) => onNote(event.target.value)}
          placeholder={question ? 'AI에게 전할 답을 적어 주세요' : '승인할 때는 비워 두어도 됩니다'}
        />
      </div>

      {hasPayload ? (
        <section>
          <h3 className="result-heading">함께 보낸 내용</h3>
          <ResultView body={request.payload} />
        </section>
      ) : null}

      <section aria-labelledby="request-facts-title">
        <h3 id="request-facts-title" className="result-heading">
          확인할 것
        </h3>
        <DetailList
          items={[
            ...(question ? [] : payloadFacts(request.payload)),
            ...(question
              ? []
              : [{ label: '되돌리기', value: '이미 외부에서 실행된 행동은 승인 취소로 자동 원복되지 않습니다', tone: 'is-missing' }]),
            { label: '기한', value: `${formatTime(request.expiresAt)}까지` },
          ]}
        />
      </section>

      {request.taskId ? (
        <Link to={`/tasks?query=${request.taskId}&open=${request.taskId}`}>관련 업무 · {request.taskTitle ?? '열기'}</Link>
      ) : null}

      {hasPayload ? (
        <TechnicalDetails title="원본 데이터">
          <pre className="pre-block">{JSON.stringify(request.payload, null, 2)}</pre>
        </TechnicalDetails>
      ) : null}
    </DetailSheet>
  )
}
