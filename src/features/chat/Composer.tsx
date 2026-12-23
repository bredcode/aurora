import { useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type MessageKind, type ThreadMessage } from '../../lib/auroraApi'
import { requestIdFor, stablePayload, type PendingRequests } from '../../lib/requestId'
import { FormDisclosure } from '../admin/ui'

export interface ReplyDraft {
  mode: 'reply' | 'job'
  text: string
  kind: MessageKind
  revisionOf: string
}

export const EMPTY_REPLY: ReplyDraft = { mode: 'reply', text: '', kind: 'message', revisionOf: '' }

const KINDS: { value: MessageKind; label: string }[] = [
  { value: 'message', label: '일반 답장' },
  { value: 'correction', label: '정정 (틀린 내용을 바로잡음)' },
  { value: 'rebuttal', label: '반론 (결과에 동의하지 않음)' },
]

/**
 * Two ways to write into a conversation, with one send button each. A reply is a
 * message only; a job also creates a planning task. That difference is easy to miss,
 * so the line under the switch says what will happen (A45).
 */
export function Composer({
  client,
  threadId,
  phone,
  draft,
  attempts,
  messages,
  onDraft,
  onSent,
}: {
  client: SupabaseClient
  threadId: string
  phone: boolean
  draft: ReplyDraft
  attempts: PendingRequests
  messages: ThreadMessage[]
  onDraft: (next: ReplyDraft) => void
  onSent: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)
  const reply = draft.mode === 'reply'

  const send = async () => {
    const text = draft.text.trim()
    if (!text || lock.current) return
    lock.current = true
    setBusy(true)
    setError(null)
    const input = reply
      ? { threadId, text, kind: draft.kind, revisionOf: draft.revisionOf || null }
      : { threadId, text }
    // The same words sent again after a lost answer must not be taken twice.
    const slot = `${threadId}:${draft.mode}`
    const attempt = requestIdFor(attempts.get(slot) ?? null, stablePayload(input))
    attempts.set(slot, attempt)
    const requestId = attempt.id
    try {
      const answer = reply
        ? await auroraApi.sendMessage(client, { ...input, requestId })
        : await auroraApi.submitUserInput(client, { ...input, requestId })
      if (answer.ok) {
        if (attempts.get(slot) === attempt) attempts.delete(slot)
        onDraft(EMPTY_REPLY)
        onSent(answer.message)
      } else {
        setError(answer.message)
      }
    } catch {
      setError('보내지 못했습니다. 연결을 확인한 뒤 다시 보내세요.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const form = (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <div className="composer-mode" role="group" aria-label="보내기 방식">
        <button type="button" aria-pressed={reply} onClick={() => onDraft({ ...draft, mode: 'reply' })}>
          답장
        </button>
        <button type="button" aria-pressed={!reply} onClick={() => onDraft({ ...draft, mode: 'job' })}>
          일 시키기
        </button>
      </div>
      <div className="field">
        <label className="label" htmlFor="reply-text">
          {reply ? '답장 내용' : '시킬 일'}
        </label>
        <textarea
          id="reply-text"
          className="textarea"
          value={draft.text}
          onChange={(event) => onDraft({ ...draft, text: event.target.value })}
          aria-describedby="composer-hint"
        />
        <p id="composer-hint" className="composer-hint">
          {reply
            ? '이 대화에 글만 남깁니다. AI가 새로 움직여야 하면 ‘일 시키기’를 고르세요.'
            : '이 대화를 이어서 새 업무를 만듭니다. AI가 계획부터 세우고 시작합니다.'}
        </p>
      </div>
      {reply ? (
        <FormDisclosure title={draft.kind === 'message' ? '정정·반론으로 남기기' : '정정·반론으로 남기는 중'}>
          <div className="field">
            <label className="label" htmlFor="reply-kind">
              종류
            </label>
            <select
              id="reply-kind"
              className="select"
              value={draft.kind}
              onChange={(event) => onDraft({ ...draft, kind: event.target.value as MessageKind })}
            >
              {KINDS.map((kind) => (
                <option key={kind.value} value={kind.value}>
                  {kind.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="reply-revision">
              어떤 메시지에 대한 것인가요? (선택)
            </label>
            <select
              id="reply-revision"
              className="select"
              value={draft.revisionOf}
              onChange={(event) => onDraft({ ...draft, revisionOf: event.target.value })}
            >
              <option value="">고르지 않음</option>
              {messages.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.summary.slice(0, 60)}
                </option>
              ))}
            </select>
          </div>
        </FormDisclosure>
      ) : null}
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}
      <button type="submit" className="btn btn--primary btn--action" disabled={busy || !draft.text.trim()}>
        {busy ? '보내는 중…' : reply ? '보내기' : '업무로 보내기'}
      </button>
    </form>
  )

  if (!phone) return form
  return (
    <details
      className="composer-bar mobile-disclosure"
      onToggle={({ currentTarget, target }) => {
        // Opening a docked bar puts it back after the entire message list. The fold
        // inside the form also bubbles here in some browsers, and must not scroll.
        if (target === currentTarget && currentTarget.open) currentTarget.scrollIntoView?.({ block: 'start' })
      }}
    >
      <summary>답장 · 일 시키기{draft.text && <small>초안 있음</small>}</summary>
      {form}
    </details>
  )
}
