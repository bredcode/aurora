import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { auroraApi, type MessageKind, type ThreadListItem, type ThreadMessage } from '../../lib/auroraApi'
import { newRequestId, requestIdFor, stablePayload, type PendingRequest } from '../../lib/requestId'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { formatTime } from '../agent/agentLabels'
import { messageKindLabel, taskStatusLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  Empty,
  Loading,
  PageHeader,
  Pager,
} from '../admin/ui'

const KINDS: { value: MessageKind; label: string }[] = [
  { value: 'message', label: '메시지' },
  { value: 'correction', label: '정정' },
  { value: 'rebuttal', label: '반론' },
]

interface ReplyDraft {
  text: string
  kind: MessageKind
  revisionOf: string
}

const EMPTY_REPLY: ReplyDraft = { text: '', kind: 'message', revisionOf: '' }

type ComposerMode = 'reply' | 'request'

function linkedTaskTitle(thread: ThreadListItem) {
  const title = thread.rootTask?.title
  return title && thread.title !== title && thread.title !== `업무 대화: ${title}` ? title : null
}

function ComposerPanel({ phone, hasDraft, children }: { phone: boolean; hasDraft: boolean; children: ReactNode }) {
  const form = <div className="composer">{children}</div>
  if (!phone) return form
  return (
    <details
      className="composer-bar mobile-disclosure"
      onToggle={({ currentTarget }) => {
        // Opening a docked bar puts it back after the entire message list.
        if (currentTarget.open) currentTarget.scrollIntoView?.({ block: 'start' })
      }}
    >
      <summary>답장 · 새 업무 요청{hasDraft && <small>초안 있음</small>}</summary>
      {form}
    </details>
  )
}

/**
 * `/chat` — one asynchronous conversation for the whole operation (§12.1).
 *
 * Desktop keeps the list and the thread side by side; `<= 900px` shows one pane
 * at a time (list, then thread, with 목록으로 back) because two 160px columns on a
 * phone are worse than a real screen change. The closed composer stays above
 * the bottom tabs. Its open form scrolls with the conversation.
 *
 * A new request goes through `v1_submit_user_input` (thread → message → PLAN
 * task). Replies use `v1_send_message`. The composer starts in 답장 for an
 * existing thread and in 새 업무 요청 for a new one, and the person can switch;
 * an unsent draft belongs to its own conversation and never appears in another.
 * There is no typing or streaming indicator: an external agent answers
 * asynchronously, and an animation would claim progress the server never saw.
 */
export function ChatPage() {
  const operator = useOperator()
  const phone = useMediaQuery('(max-width: 900px)')
  const [params] = useSearchParams()
  const [selected, setSelected] = useState<string | null>(null)
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list')
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<ComposerMode>('reply')

  const [intake, setIntake] = useState({ text: '', title: '' })
  const [drafts, setDrafts] = useState<Record<string, ReplyDraft>>({})
  const [stopReason, setStopReason] = useState('')
  const pendingIntake = useRef<PendingRequest | null>(null)
  const pendingFollowup = useRef<PendingRequest | null>(null)
  const intakeLock = useRef(false)

  const threads = useEnvelope(
    operator.client,
    `chat-threads:${query}:${page}`,
    () => auroraApi.listThreads(operator.client!, query || null, 20, page * 20),
    { enabled: operator.canReadOperations },
  )

  const activeThread = useMemo(() => {
    const list = threads.data?.threads ?? []
    return list.find((thread) => thread.id === selected) ?? list[0] ?? null
  }, [threads.data, selected])

  const otherTaskTitle = activeThread && linkedTaskTitle(activeThread)
  const draftKey = activeThread?.id ?? 'new'
  const reply = drafts[draftKey] ?? EMPTY_REPLY
  const setReply = (next: ReplyDraft) => setDrafts((current) => ({ ...current, [draftKey]: next }))

  const messages = useEnvelope(
    operator.client,
    `chat-messages:${activeThread?.id ?? 'none'}`,
    () => auroraApi.listThreadMessages(operator.client!, activeThread!.id, 100),
    { enabled: operator.canReadOperations && Boolean(activeThread) },
  )

  // A15 R1: agent 는 대화 목록은 읽지만 본문은 그 대화 관계자만 읽는다. 관계 없는 대화를 열면
  // 서버가 FORBIDDEN 을 돌려주는데, 이를 오류 배너로 띄우면 화면이 고장 난 것처럼 보인다.
  // 읽기 전용 역할에게는 “본문 열람 권한 없음” 안내로 보여 준다.
  const messagesBlocked = messages.error?.code === 'FORBIDDEN'

  const run = async (label: string, action: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(label)
    setMessage(null)
    setError(null)
    try {
      const answer = await action()
      if (answer.ok) {
        setMessage(answer.message)
        threads.reload()
        messages.reload()
        return true
      }
      setError(answer.message)
      return false
    } catch {
      setError('요청을 보내지 못했습니다.')
      return false
    } finally {
      setBusy(null)
    }
  }

  const openThread = (threadId: string) => {
    setSelected(threadId)
    setMode('reply')
    setMobileView('detail')
  }

  const submitIntake = async () => {
    if (!intake.text.trim()) {
      setError('요청 내용을 적어 주세요.')
      return
    }
    if (intakeLock.current) return
    intakeLock.current = true
    const input = { text: intake.text.trim(), title: intake.title.trim() || null }
    pendingIntake.current = requestIdFor(pendingIntake.current, stablePayload(input))
    const requestId = pendingIntake.current.id
    const answer = await run('intake', async () => {
      const result = await auroraApi.submitUserInput(operator.client!, {
        text: intake.text.trim(),
        title: intake.title.trim() || null,
        requestId,
      })
      if (result.ok && result.data) {
        setSelected(result.data.thread.id)
        setMobileView('detail')
      }
      return result
    })
    intakeLock.current = false
    if (answer) {
      pendingIntake.current = null
      setIntake({ text: '', title: '' })
    }
  }

  const sendReply = async (kind: MessageKind = reply.kind, text = reply.text) => {
    if (!activeThread) {
      setError('먼저 대화를 선택하거나 새 요청을 보내세요.')
      return
    }
    if (!text.trim()) {
      setError('보낼 내용을 적어 주세요.')
      return
    }
    const threadId = activeThread.id
    const requestId = newRequestId()
    const sent = await run('reply', () =>
      auroraApi.sendMessage(operator.client!, {
        threadId,
        text: text.trim(),
        kind,
        revisionOf: reply.revisionOf || null,
        requestId,
      }),
    )
    if (sent) setDrafts((current) => ({ ...current, [threadId]: { ...EMPTY_REPLY } }))
  }

  const submitFollowup = async () => {
    if (!activeThread || !reply.text.trim() || intakeLock.current) return
    intakeLock.current = true
    const threadId = activeThread.id
    const input = { threadId, text: reply.text.trim() }
    pendingFollowup.current = requestIdFor(pendingFollowup.current, stablePayload(input))
    const requestId = pendingFollowup.current.id
    const sent = await run('followup', () => auroraApi.submitUserInput(operator.client!, { ...input, requestId }))
    intakeLock.current = false
    if (sent) {
      pendingFollowup.current = null
      setDrafts((current) => ({ ...current, [threadId]: { ...EMPTY_REPLY } }))
      setMode('reply')
    }
  }

  const stopPlan = async () => {
    const root = activeThread?.rootTask
    if (!root) return
    await run('stop', () =>
      auroraApi.cancelTask(operator.client!, {
        taskId: root.id,
        reason: stopReason.trim() || '관리자가 대화 화면에서 중지',
        requestId: newRequestId(),
      }),
    )
  }

  const intakeForm = (
    <div className="form">
      {!phone ? (
        <div className="section-head">
          <h3 className="card-title">새 스레드로 요청</h3>
          <Badge tone="badge--muted">새 업무 요청</Badge>
        </div>
      ) : null}
      <p className="subtle-note">
        요청을 보내면 새 대화와 기획 업무가 생깁니다. 기존 대화에 추가하려면 해당 대화에서 ‘새 업무 요청’을 선택하세요.
      </p>
      <div className="field">
        <label className="label" htmlFor="intake-title-input">
          제목 (선택)
        </label>
        <input
          id="intake-title-input"
          className="input"
          value={intake.title}
          onChange={(event) => setIntake({ ...intake, title: event.target.value })}
          placeholder="예: 12월 무료 혜택 조사"
        />
      </div>
      <div className="field">
        <label className="label" htmlFor="intake-text">
          요청 <span className="req">*</span>
        </label>
        <textarea
          id="intake-text"
          className="textarea"
          value={intake.text}
          onChange={(event) => setIntake({ ...intake, text: event.target.value })}
          placeholder="하고 싶은 일을 그대로 적으세요."
        />
      </div>
      <button
        type="button"
        className="btn btn--primary"
        onClick={() => void submitIntake()}
        disabled={!operator.isAdmin || busy !== null || !intake.text.trim()}
      >
        {busy === 'intake' ? '접수 중…' : '요청 보내기'}
      </button>
      <p className="subtle-note">
        계획과 검증 결과는 업무 화면에서 확인할 수 있습니다.
      </p>
    </div>
  )

  return (
    <>
      <PageHeader
        eyebrow="오늘 · 통합 채팅"
        title="대화"
        lead={
          <>
            요청은 스레드 메시지와 PLAN 업무로 이어집니다. 답변·반론·정정은 같은 스레드에 남고, 중지는 서버의
            취소 RPC로만 합니다. <Link to="/collaboration">협업 타임라인</Link>에서 하위 업무와 함께 볼 수 있습니다.
          </>
        }
      />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={threads.error ?? (messagesBlocked ? null : messages.error)} />
        {message ? (
          <div className="notice notice--ok" role="status">
            {message}
          </div>
        ) : null}
        {error ? (
          <div className="notice notice--warn" role="alert">
            {error}
          </div>
        ) : null}

        <div className="chat-layout" data-mobile-view={mobileView}>
          <section className="card chat-pane chat-pane--list" aria-labelledby="thread-list-title">
            <div className="card-head">
              <h2 id="thread-list-title" className="card-title">
                스레드
              </h2>
              <Badge tone="badge--muted">{threads.data?.total ?? 0}건</Badge>
            </div>
            {phone ? (
              <details className="chat-intake mobile-disclosure" open={params.get('compose') === 'new'}>
                <summary>새 스레드로 요청</summary>
                {intakeForm}
              </details>
            ) : null}
            <div className="field">
              <label className="label" htmlFor="thread-search">
                스레드 검색
              </label>
              <input
                id="thread-search"
                className="input"
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setPage(0)
                }}
                placeholder="제목으로 찾기"
              />
            </div>
            {threads.loading && !threads.data ? <Loading /> : null}
            {threads.data && threads.data.threads.length === 0 ? (
              <Empty>아직 대화가 없습니다. 아래 새 요청에 내용을 적으면 스레드와 PLAN 업무가 만들어집니다.</Empty>
            ) : null}
            <ul className="list thread-list">
              {(threads.data?.threads ?? []).map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    className={`thread-button ${activeThread?.id === thread.id ? 'thread-button--active' : ''}`}
                    onClick={() => openThread(thread.id)}
                    aria-pressed={activeThread?.id === thread.id}
                  >
                    <span className="thread-title">{thread.title}</span>
                    <span className="thread-meta thread-facts">
                      <span>메시지 {thread.messageCount}</span>
                      <span>열린 업무 {thread.openTasks}</span>
                      <time dateTime={thread.lastMessageAt ?? undefined}>{formatTime(thread.lastMessageAt)}</time>
                    </span>
                    <span className="thread-meta">
                      {thread.rootTask
                        ? [`업무 ${taskStatusLabel(thread.rootTask.status)}`, linkedTaskTitle(thread)].filter(Boolean).join(' · ')
                        : '연결된 업무 없음'}
                    </span>
                    {thread.lastMessage ? <span className="thread-preview">{thread.lastMessage}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
            <Pager
              total={threads.data?.total ?? 0}
              offset={page * 20}
              limit={20}
              nextOffset={threads.data?.nextOffset ?? null}
              onOffset={(next) => setPage(Math.floor(next / 20))}
            />

            {!phone ? intakeForm : null}
          </section>

          <section className="card chat-pane chat-pane--detail" aria-labelledby="thread-view-title">
            <header className="thread-head">
              {(phone || activeThread?.rootTask) && (
                <div className="thread-tools">
                  {phone && (
                    <button
                      type="button"
                      className="btn btn--ghost chat-back"
                      onClick={() => setMobileView('list')}
                      aria-label="스레드 목록으로"
                    >
                      ← 목록으로
                    </button>
                  )}
                  {activeThread?.rootTask && (
                    <Badge tone="badge--wait">업무 {taskStatusLabel(activeThread.rootTask.status)}</Badge>
                  )}
                </div>
              )}
              <h2 id="thread-view-title" className="card-title">
                {activeThread ? activeThread.title : '대화를 선택하세요'}
              </h2>
              {otherTaskTitle && <p className="card-meta">연결 업무 · {otherTaskTitle}</p>}
            </header>

            {!activeThread ? (
              <Empty>목록에서 스레드를 고르면 메시지가 표시됩니다.</Empty>
            ) : messagesBlocked ? (
              <Empty>
                이 대화의 본문은 대화 관계자와 관리자만 볼 수 있습니다. 읽기 전용 역할에서는 목록의 요약만
                보입니다.
              </Empty>
            ) : messages.loading && !messages.data ? (
              <Loading label="메시지를 불러오는 중…" />
            ) : messages.data && messages.data.messages.length === 0 ? (
              <Empty>메시지가 없습니다.</Empty>
            ) : (
              <ol className="timeline" aria-label="메시지 타임라인">
                {(messages.data?.messages ?? []).map((item: ThreadMessage) => (
                  <li key={item.id} className={`timeline-item timeline-item--${item.kind}`}>
                    <div className="timeline-head">
                      <strong>{messageKindLabel(item.kind)}</strong>
                      <span className="muted">
                        {item.authorName ?? '알 수 없음'} · <time dateTime={item.createdAt}>{formatTime(item.createdAt)}</time>
                      </span>
                    </div>
                    <p className="timeline-text">{item.text}</p>
                    {item.revisionOf ? <p className="card-meta">정정 대상: {item.revisionOf}</p> : null}
                    {item.taskId ? (
                      <Link className="card-meta" to={`/tasks?query=${encodeURIComponent(item.taskId)}`}>
                        연결 업무 {item.taskId}
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}

            {activeThread ? (
              <p className="subtle-note">
                외부 에이전트는 비동기로 답합니다. 답이 없을 때 타이핑 표시나 가짜 진행률을 보여 주지 않습니다.
              </p>
            ) : null}

            {activeThread && !operator.isAdmin ? (
              <p className="subtle-note">
                읽기 전용으로 보고 있습니다(AI 실행자 역할). 답장·새 업무 요청은 관리자만 할 수 있습니다.
              </p>
            ) : null}

            {activeThread && operator.isAdmin ? (
              <ComposerPanel key={activeThread.id} phone={phone} hasDraft={Boolean(reply.text)}>
                <div className="composer-mode" role="group" aria-label="보내기 방식">
                  <button
                    type="button"
                    aria-pressed={mode === 'reply'}
                    onClick={() => setMode('reply')}
                  >
                    답장
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'request'}
                    onClick={() => setMode('request')}
                  >
                    새 업무 요청
                  </button>
                </div>
                <p className="composer-hint">
                  {mode === 'reply'
                    ? '이 스레드에 답장으로 남깁니다. 정정·반론은 같은 대화에 원본과 함께 보존됩니다.'
                    : '이 스레드에 새 PLAN 업무를 요청합니다. 스레드는 그대로 두고 업무만 새로 만들어집니다.'}
                </p>
                <div className="field">
                  <label className="label" htmlFor="reply-text">
                    답장 <span className="req">*</span>
                  </label>
                  <textarea
                    id="reply-text"
                    className="textarea"
                    value={reply.text}
                    onChange={(event) => setReply({ ...reply, text: event.target.value })}
                    placeholder={mode === 'reply' ? '정정·반론·추가 지시를 적습니다.' : '새로 요청할 일을 적습니다.'}
                  />
                </div>
                {mode === 'reply' ? (
                  <div className="filter-row">
                    <div className="field">
                      <label className="label" htmlFor="reply-kind">
                        종류
                      </label>
                      <select
                        id="reply-kind"
                        className="select"
                        value={reply.kind}
                        onChange={(event) => setReply({ ...reply, kind: event.target.value as MessageKind })}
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
                        정정 대상 메시지 (선택)
                      </label>
                      <select
                        id="reply-revision"
                        className="select"
                        value={reply.revisionOf}
                        onChange={(event) => setReply({ ...reply, revisionOf: event.target.value })}
                      >
                        <option value="">없음</option>
                        {(messages.data?.messages ?? []).map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.summary.slice(0, 60)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : null}
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void (mode === 'reply' ? sendReply() : submitFollowup())}
                    disabled={busy !== null || !reply.text.trim()}
                  >
                    {busy === 'reply' || busy === 'followup'
                      ? '보내는 중…'
                      : mode === 'reply'
                        ? '보내기'
                        : '업무 요청 보내기'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void submitFollowup()}
                    disabled={
                      busy !== null ||
                      !reply.text.trim() ||
                      reply.kind !== 'message' ||
                      Boolean(reply.revisionOf) ||
                      mode !== 'reply'
                    }
                  >
                    {busy === 'followup' ? '업무 접수 중…' : '이 대화에서 새 기획 업무 요청'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void sendReply('rebuttal', reply.text || '이 결과에 대한 재검증을 요청합니다.')}
                    disabled={busy !== null || mode !== 'reply'}
                  >
                    재검증 요청
                  </button>
                </div>
                <p className="subtle-note">작성 중인 내용은 이 대화에만 남습니다. 다른 스레드로 옮겨 가지 않습니다.</p>
              </ComposerPanel>
            ) : null}

            {activeThread?.rootTask && !['done', 'cancelled', 'failed'].includes(activeThread.rootTask.status) ? (
              <div className="form stop-box">
                <h3 className="card-title">계획 중지</h3>
                <div className="field">
                  <label className="label" htmlFor="stop-reason">
                    중지 사유
                  </label>
                  <input
                    id="stop-reason"
                    className="input"
                    value={stopReason}
                    onChange={(event) => setStopReason(event.target.value)}
                    placeholder="예: 다른 조사로 대체"
                  />
                </div>
                <button type="button" className="btn" onClick={() => void stopPlan()} disabled={busy !== null}>
                  {busy === 'stop' ? '중지하는 중…' : '계획 중지'}
                </button>
                <p className="help">
                  이미 외부 앱에서 시작된 행동은 이 중지로 멈추지 않습니다. 그 앱에서도 직접 중지해야 합니다.
                </p>
              </div>
            ) : null}
          </section>
        </div>
      </AdminGate>
    </>
  )
}
