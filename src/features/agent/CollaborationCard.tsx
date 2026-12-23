import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  auroraApi,
  type RpcClient,
  type TaskSummary,
  type ThreadMessage,
  type VerificationVerdict,
} from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { OPERATIONAL_TASK_STATUS_LABEL_KO, isOperationalStatus } from '../../domain/taskStatus'
import { FormDisclosure } from '../admin/ui'
import { messageKindLabel, riskLabel, taskKindLabel } from '../admin/labels'
import { formatTime } from './agentLabels'

export interface CollaborationCardProps {
  client: RpcClient | null
  session: Session | null
  task: TaskSummary | null
}

type Busy = null | 'load' | 'send' | 'verify'

const VERDICT_OPTIONS: { value: VerificationVerdict; label: string }[] = [
  { value: 'pass', label: '통과' },
  { value: 'pass_with_caveat', label: '조건부 통과' },
  { value: 'needs_revision', label: '수정 필요' },
  { value: 'disputed', label: '의견 다름' },
  { value: 'unverifiable', label: '검증 불가' },
]

function statusLabel(status: string): string {
  return isOperationalStatus(status) ? OPERATIONAL_TASK_STATUS_LABEL_KO[status] : status
}

/**
 * `/agent` collaboration card — the P4 replacement for the old dead
 * "추가 요청 (미연결)" block.
 *
 * It is connected to `v1_send_message` / `v1_list_thread_messages`, and for a
 * claimed VERIFY task it submits a verdict through `v1_submit_verification`.
 * The server still decides independence, rounds and approval; this card only
 * shows the answer, including every refusal.
 */
export function CollaborationCard({ client, session, task }: CollaborationCardProps) {
  const [messages, setMessages] = useState<ThreadMessage[]>([])
  const [threadId, setThreadId] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<Busy>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [verdict, setVerdict] = useState<VerificationVerdict>('pass')
  const [verdictSummary, setVerdictSummary] = useState('')

  const load = useCallback(async () => {
    if (!client || !task) {
      setMessages([])
      setThreadId(task?.threadId ?? null)
      return
    }

    if (!task.threadId) {
      setMessages([])
      setThreadId(null)
      return
    }

    setBusy('load')
    const result = await auroraApi.listThreadMessages(client, task.threadId)
    if (result.ok) {
      setMessages(result.data?.messages ?? [])
      setThreadId(result.data?.thread.id ?? task.threadId)
      setError(null)
    } else {
      setMessages([])
      setThreadId(task.threadId)
      setError(result.message)
    }
    setBusy(null)
  }, [client, task])

  useEffect(() => {
    setNotice(null)
    setError(null)
    setText('')
    setVerdictSummary('')
    void load()
  }, [load])

  async function handleSend(event: FormEvent) {
    event.preventDefault()
    if (!client || !task || text.trim() === '' || busy !== null) return

    setBusy('send')
    setNotice(null)
    setError(null)

    const result = await auroraApi.sendMessage(client, {
      threadId: task.threadId,
      parentTaskId: task.id,
      text: text.trim(),
      requestId: newRequestId(),
    })

    if (result.ok) {
      setText('')
      setThreadId(result.data?.threadId ?? threadId)
      setNotice('메시지를 남겼습니다. 같은 대화의 다른 에이전트도 읽을 수 있습니다.')
      await load()
    } else {
      setError(result.message)
    }

    setBusy(null)
  }

  async function handleVerification(event: FormEvent) {
    event.preventDefault()
    if (!client || !task || verdictSummary.trim() === '' || busy !== null) return

    setBusy('verify')
    setNotice(null)
    setError(null)

    const result = await auroraApi.submitVerification(client, {
      taskId: task.id,
      verdict,
      summary: verdictSummary.trim(),
      claims: [],
      evidence: [],
      leaseToken: task.leaseToken ?? null,
      requestId: newRequestId(),
    })

    if (result.ok && result.data) {
      setVerdictSummary('')
      setNotice(
        `검증 결과를 제출했습니다. 대상 업무 ${statusLabel(result.data.targetStatus)}` +
          (result.data.approvalRequired ? ' · 관리자 승인 대기' : ''),
      )
    } else {
      setError(result.message)
    }

    setBusy(null)
  }

  const canSend = Boolean(client && session && task)
  const isVerifyTask = task?.kind === 'VERIFY'
  const canVerify = isVerifyTask && task?.status === 'claimed'

  return (
    <FormDisclosure title="요청·검증" open={isVerifyTask}>
      {!task ? (
        <p className="card-text">위에서 업무를 고르면 그 업무의 대화가 열립니다.</p>
      ) : (
        <>
          <p className="card-text">
            <strong>{task.title}</strong> · {taskKindLabel(task.kind)} · {statusLabel(task.status)}
            {task.risk ? ` · 위험 ${riskLabel(task.risk)}` : ''}
          </p>

          {task.status === 'waiting_dependency' ? (
            <p className="notice">
              먼저 끝나야 하는 업무를 기다립니다. 끝나면 자동으로 시작할 수 있게 됩니다.
            </p>
          ) : null}

          {task.status === 'waiting_approval' ? (
            <p className="notice notice--warn">
              관리자 승인 대기 중입니다.{' '}
              {task.approvalExpiresAt ? `기한 ${formatTime(task.approvalExpiresAt)}.` : ''} 관리자가 승인
              화면에서 결정합니다.
            </p>
          ) : null}

          {task.verificationTargetTaskId ? (
            <p className="help">
              검증 대상 업무 <span className="code-inline">{task.verificationTargetTaskId.slice(0, 8)}</span>
            </p>
          ) : null}

          {notice ? <p className="notice notice--ok">{notice}</p> : null}
          {error ? <p className="notice notice--warn">{error}</p> : null}

          <h3 className="card-title">대화</h3>
          {busy === 'load' ? <p className="card-text">대화를 불러오는 중…</p> : null}
          {busy !== 'load' && messages.length === 0 ? (
            <p className="card-text">아직 대화가 없습니다. 확인이 필요한 것을 아래에 남기세요.</p>
          ) : null}
          {messages.length > 0 ? (
            <ul className="list">
              {messages.map((message) => (
                <li key={message.id}>
                  <strong>{message.authorName ?? '알 수 없음'}</strong>{' '}
                  <span className="card-meta">{messageKindLabel(message.kind)}</span> {message.text}
                </li>
              ))}
            </ul>
          ) : null}

          <form className="form" onSubmit={handleSend} noValidate>
            <div className="field">
              <label className="label" htmlFor="collab-message">
                기획·관리자에게 보낼 요청
              </label>
              <textarea
                id="collab-message"
                name="collabMessage"
                className="textarea"
                rows={3}
                maxLength={4000}
                value={text}
                onChange={(event) => setText(event.target.value)}
                aria-describedby="collab-message-help"
              />
              <p className="help" id="collab-message-help">
                원본 결과는 수정되지 않습니다. 정정·반론이 필요하면 새 메시지로 남깁니다.
              </p>
            </div>
            <div className="btn-row">
              <button
                type="submit"
                className="btn"
                disabled={!canSend || text.trim() === '' || busy !== null}
              >
                {busy === 'send' ? '보내는 중…' : '요청 보내기'}
              </button>
            </div>
          </form>

          {isVerifyTask ? (
            <form className="form" onSubmit={handleVerification} noValidate>
              <h3 className="card-title">검증 결과 제출</h3>
              <p className="help">결과를 만든 AI는 자기 일을 검증할 수 없습니다.</p>
              <div className="field">
                <label className="label" htmlFor="collab-verdict">
                  판정
                </label>
                <select
                  id="collab-verdict"
                  name="verdict"
                  className="input"
                  value={verdict}
                  onChange={(event) => setVerdict(event.target.value as VerificationVerdict)}
                >
                  {VERDICT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="collab-verdict-summary">
                  검증 요약
                  <span className="req" aria-hidden="true">
                    *
                  </span>
                </label>
                <textarea
                  id="collab-verdict-summary"
                  name="verdictSummary"
                  className="textarea"
                  rows={3}
                  maxLength={4000}
                  value={verdictSummary}
                  onChange={(event) => setVerdictSummary(event.target.value)}
                />
              </div>
              <div className="btn-row">
                <button
                  type="submit"
                  className="btn"
                  disabled={!canVerify || verdictSummary.trim() === '' || busy !== null}
                >
                  {busy === 'verify' ? '제출 중…' : '검증 결과 제출'}
                </button>
              </div>
            </form>
          ) : null}
        </>
      )}
    </FormDisclosure>
  )
}
