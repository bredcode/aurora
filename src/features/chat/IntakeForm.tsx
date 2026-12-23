import { useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi } from '../../lib/auroraApi'
import { requestIdFor, stablePayload, type PendingRequests } from '../../lib/requestId'

export interface IntakeDraft {
  text: string
  title: string
}

const SLOT = 'new'

/** A new job: the server opens a conversation and a planning task for it. */
export function IntakeForm({
  client,
  value,
  attempts,
  onChange,
  onSent,
}: {
  client: SupabaseClient
  value: IntakeDraft
  attempts: PendingRequests
  onChange: (next: IntakeDraft) => void
  onSent: (threadId: string, message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)

  const submit = async () => {
    if (!value.text.trim() || lock.current) return
    lock.current = true
    setBusy(true)
    setError(null)
    const input = { text: value.text.trim(), title: value.title.trim() || null }
    // The same words sent again after a lost answer must not create a second job.
    const attempt = requestIdFor(attempts.get(SLOT) ?? null, stablePayload(input))
    attempts.set(SLOT, attempt)
    try {
      const answer = await auroraApi.submitUserInput(client, { ...input, requestId: attempt.id })
      if (answer.ok && answer.data) {
        if (attempts.get(SLOT) === attempt) attempts.delete(SLOT)
        onSent(answer.data.thread.id, answer.message)
      } else {
        setError(answer.message)
      }
    } catch {
      setError('요청을 보내지 못했습니다. 연결을 확인한 뒤 다시 보내세요.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="field">
        <label className="label" htmlFor="intake-text">
          요청 내용
        </label>
        <textarea
          id="intake-text"
          className="textarea"
          rows={6}
          value={value.text}
          onChange={(event) => onChange({ ...value, text: event.target.value })}
          placeholder="하고 싶은 일을 말하듯이 적으세요."
        />
      </div>
      <div className="field">
        <label className="label" htmlFor="intake-title-input">
          제목 (선택)
        </label>
        <input
          id="intake-title-input"
          className="input"
          value={value.title}
          onChange={(event) => onChange({ ...value, title: event.target.value })}
          placeholder="비우면 요청 내용으로 정합니다"
        />
      </div>
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}
      <button type="submit" className="btn btn--primary btn--action" disabled={busy || !value.text.trim()}>
        {busy ? '보내는 중…' : '요청 보내기'}
      </button>
      <p className="subtle-note">보내면 새 대화가 생기고, AI가 먼저 계획을 세운 뒤 일을 시작합니다.</p>
    </form>
  )
}
