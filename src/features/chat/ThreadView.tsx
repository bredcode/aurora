import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ThreadListItem, type ThreadMessage } from '../../lib/auroraApi'
import { newRequestId, type PendingRequests } from '../../lib/requestId'
import { useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { messageKindLabel, taskStatusBadge, taskStatusLabel } from '../admin/labels'
import { RichText } from '../admin/RichText'
import { ApiFailure, Badge, Empty, Loading } from '../admin/ui'
import { Composer, type ReplyDraft } from './Composer'
import { linkedTaskTitle } from './threadTitle'

const ENDED = ['done', 'cancelled', 'failed']
const POLL_MS = 60_000

type RootTask = { id: string; title: string; status: string }

/** One conversation: what was said, what came out, and what can be done next. */
export function ThreadView({
  threadId,
  listed,
  listReady,
  client,
  isAdmin,
  phone,
  backButton,
  draft,
  attempts,
  onDraft,
  onChanged,
}: {
  threadId: string
  /** The row from the list page, or null when a link opened a thread that is not on it. */
  listed: ThreadListItem | null
  listReady: boolean
  client: SupabaseClient
  isAdmin: boolean
  phone: boolean
  backButton: ReactNode
  draft: ReplyDraft
  attempts: PendingRequests
  onDraft: (next: ReplyDraft) => void
  onChanged: () => void
}) {
  const [notice, setNotice] = useState<string | null>(null)
  const messages = useEnvelope(
    client,
    `chat-messages:${threadId}`,
    () => auroraApi.listThreadMessages(client, threadId, 100),
    { pollMs: POLL_MS },
  )
  const tasks = useEnvelope(
    client,
    `chat-thread-tasks:${threadId}`,
    () => auroraApi.listAdminTasks(client, { threadId, limit: 25 }),
    { enabled: listReady && !listed },
  )
  const found = tasks.data?.tasks.find((task) => !task.parentTaskId) ?? null
  const root: RootTask | null = listed ? listed.rootTask : found
  const title = listed?.title ?? messages.data?.thread.title ?? '대화'
  const task = linkedTaskTitle(title, root?.title)
  const items = messages.data?.messages ?? []

  // A15 R1: agent 는 대화 목록은 읽지만 본문은 그 대화 관계자만 읽는다. 관계 없는 대화를 열면
  // 서버가 FORBIDDEN 을 돌려주는데, 이를 오류 배너로 띄우면 화면이 고장 난 것처럼 보인다.
  // 읽기 전용 역할에게는 “본문 열람 권한 없음” 안내로 보여 준다.
  const blocked = messages.error?.code === 'FORBIDDEN'

  const changed = (message: string) => {
    setNotice(message)
    messages.reload()
    tasks.reload()
    onChanged()
  }

  return (
    <section className="card chat-pane chat-pane--detail" aria-labelledby="thread-view-title">
      <header className="thread-head">
        {backButton || root ? (
          <div className="thread-tools">
            {backButton}
            {root ? <Badge tone={taskStatusBadge(root.status)}>업무 {taskStatusLabel(root.status)}</Badge> : null}
          </div>
        ) : null}
        <h2 id="thread-view-title" className="card-title">
          {title}
        </h2>
        {task ? <p className="card-meta">연결 업무 · {task}</p> : null}
        {root ? <Link to={`/tasks?query=${root.id}&open=${root.id}`}>업무 열기</Link> : null}
      </header>

      {blocked ? null : <ApiFailure error={messages.error} onRetry={messages.reload} />}
      {blocked ? (
        <Empty>이 대화의 본문은 대화 관계자와 관리자만 볼 수 있습니다. 읽기 전용 역할에서는 목록의 요약만 보입니다.</Empty>
      ) : messages.loading && !messages.data ? (
        <Loading label="메시지를 불러오는 중…" />
      ) : messages.data ? (
        items.length === 0 ? (
          <Empty>메시지가 없습니다.</Empty>
        ) : (
          <Timeline items={items} client={client} isAdmin={isAdmin} phone={phone} onChanged={changed} />
        )
      ) : null}

      {notice ? (
        <div className="notice notice--ok" role="status">
          {notice}
        </div>
      ) : null}

      {isAdmin && !blocked ? (
        <>
          <Composer
            client={client}
            threadId={threadId}
            phone={phone}
            draft={draft}
            attempts={attempts}
            messages={items}
            onDraft={onDraft}
            onSent={changed}
          />
          {root && !ENDED.includes(root.status) ? <StopPlan client={client} root={root} onStopped={changed} /> : null}
        </>
      ) : null}
      {isAdmin ? null : (
        <p className="subtle-note">읽기 전용으로 보고 있습니다(AI 실행자 역할). 답장·새 업무 요청은 관리자만 할 수 있습니다.</p>
      )}
    </section>
  )
}

function Timeline({
  items,
  client,
  isAdmin,
  phone,
  onChanged,
}: {
  items: ThreadMessage[]
  client: SupabaseClient
  isAdmin: boolean
  phone: boolean
  onChanged: (message: string) => void
}) {
  const box = useRef<HTMLOListElement | null>(null)
  const newestId = items[items.length - 1]?.id

  // Open at the newest message: that is what the person came for. Its first line goes
  // to the top, because a result is often longer than the screen.
  useEffect(() => {
    const newest = box.current?.lastElementChild as HTMLElement | null
    if (!box.current || !newest || box.current.children.length < 2) return
    if (phone) newest.scrollIntoView?.({ block: 'start' })
    else box.current.scrollTop = newest.offsetTop - box.current.offsetTop
  }, [newestId, phone])

  return (
    <ol ref={box} className="timeline" aria-label="메시지">
      {items.map((item) => {
        const target = item.revisionOf ? items.find((other) => other.id === item.revisionOf) : null
        return (
          <li key={item.id} className={`timeline-item timeline-item--${item.kind}`}>
            <div className="timeline-head">
              <strong>
                {item.authorName ?? '알 수 없음'}
                {item.kind === 'message' ? '' : ` · ${messageKindLabel(item.kind)}`}
              </strong>
              <time className="muted" dateTime={item.createdAt}>
                {formatTime(item.createdAt)}
              </time>
            </div>
            {item.revisionOf ? (
              <p className="card-meta">가리키는 메시지: {target ? target.summary.slice(0, 80) : '이전 메시지'}</p>
            ) : null}
            <div className="timeline-text">
              <RichText text={item.text} />
            </div>
            {item.taskId ? (
              <div className="timeline-actions">
                <Link to={`/tasks?query=${item.taskId}&open=${item.taskId}`}>
                  {item.taskTitle ? `업무 · ${item.taskTitle}` : '연결 업무 열기'}
                </Link>
                {isAdmin && item.kind === 'result' && item.taskStatus === 'submitted' ? (
                  <VerifyButton client={client} taskId={item.taskId} onDone={onChanged} />
                ) : null}
              </div>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

/** Asks another AI to check a delivered result. It used to be a plain message nobody acted on. */
function VerifyButton({ client, taskId, onDone }: { client: SupabaseClient; taskId: string; onDone: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const request = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const answer = await auroraApi.requestVerification(client, { taskId, requestId: newRequestId() })
      if (answer.ok) onDone(answer.message)
      else setError(answer.message)
    } catch {
      setError('보내지 못했습니다. 연결을 확인한 뒤 다시 누르세요.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="btn btn--small" onClick={() => void request()} disabled={busy}>
        {busy ? '맡기는 중…' : '다른 AI에게 검증 맡기기'}
      </button>
      {error ? (
        <p className="notice notice--warn" role="alert">
          {error}
        </p>
      ) : null}
    </>
  )
}

function StopPlan({ client, root, onStopped }: { client: SupabaseClient; root: RootTask; onStopped: (message: string) => void }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const stop = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const answer = await auroraApi.cancelTask(client, {
        taskId: root.id,
        reason: reason.trim() || '관리자가 대화 화면에서 중지',
        requestId: newRequestId(),
      })
      if (answer.ok) {
        setAsking(false)
        onStopped(answer.message)
      } else {
        setError(answer.message)
      }
    } catch {
      setError('중지 요청을 보내지 못했습니다. 연결을 확인한 뒤 다시 누르세요.')
    } finally {
      setBusy(false)
    }
  }

  if (!asking) {
    return (
      <button type="button" className="btn btn--ghost stop-plan" onClick={() => setAsking(true)}>
        이 일 중지하기
      </button>
    )
  }
  return (
    <div className="form stop-box" role="group" aria-label="중지 확인">
      <p>이 일과 남은 하위 업무를 모두 중지할까요?</p>
      <div className="field">
        <label className="label" htmlFor="stop-reason">
          중지 사유 (선택)
        </label>
        <input id="stop-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
      <p className="help">이미 외부 앱에서 시작된 행동은 멈추지 않습니다. 그 앱에서도 직접 중지해 주세요.</p>
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}
      <div className="btn-row">
        <button type="button" className="btn btn--danger" onClick={() => void stop()} disabled={busy}>
          {busy ? '중지하는 중…' : '중지하기'}
        </button>
        <button type="button" className="btn" onClick={() => setAsking(false)} disabled={busy}>
          그대로 두기
        </button>
      </div>
    </div>
  )
}
