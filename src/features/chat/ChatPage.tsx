import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { auroraApi, type ThreadListItem } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { useMediaQuery } from '../../lib/useMediaQuery'
import type { PendingRequests } from '../../lib/requestId'
import { formatAgo, taskStatusLabel } from '../admin/labels'
import { AdminGate, ApiFailure, Empty, Loading, PageHeader, Pager } from '../admin/ui'
import { EMPTY_REPLY, type ReplyDraft } from './Composer'
import { IntakeForm } from './IntakeForm'
import { ThreadView } from './ThreadView'
import { linkedTaskTitle } from './threadTitle'

const PAGE_SIZE = 20

/**
 * `/chat` — one asynchronous conversation for the whole operation (§12.1).
 *
 * The open conversation is in the address: `?thread=<id>` shows one and
 * `?compose=new&text=<…>` shows the form for a new job, already filled in. Desktop
 * keeps the list and the detail side by side; `<= 900px` shows one at a time, and the
 * address is what makes the phone's back gesture return to the list (A45).
 *
 * A new request goes through `v1_submit_user_input` (thread → message → PLAN task).
 * Replies use `v1_send_message`. An unsent draft belongs to its own conversation and
 * never appears in another. There is no typing or streaming indicator: an external
 * agent answers asynchronously, and an animation would claim progress the server
 * never saw.
 */
export function ChatPage() {
  const operator = useOperator()
  const phone = useMediaQuery('(max-width: 900px)')
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const threadParam = params.get('thread')
  const composing = !threadParam && params.get('compose') === 'new'
  const pushed = useRef(false)

  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [draftQuery, setDraftQuery] = useState('')
  const [intake, setIntake] = useState({ text: params.get('text') ?? '', title: '' })
  const [drafts, setDrafts] = useState<Record<string, ReplyDraft>>({})
  // Kept with the drafts: both outlive the pane they were written in.
  const [attempts] = useState<PendingRequests>(() => new Map())
  const [notice, setNotice] = useState<string | null>(null)

  const threads = useEnvelope(
    operator.client,
    `chat-threads:${query}:${page}`,
    () => auroraApi.listThreads(operator.client!, query || null, PAGE_SIZE, page * PAGE_SIZE),
    { enabled: operator.canReadOperations },
  )
  const list = useMemo(() => threads.data?.threads ?? [], [threads.data])
  const threadId = threadParam ?? (composing || phone ? null : (list[0]?.id ?? null))
  const listed = list.find((thread) => thread.id === threadId) ?? null

  /** The first pane opened is one step to go back from; swapping it is not another. */
  const show = (next: Record<string, string>, replace = Boolean(threadParam) || composing) => {
    if (!replace) pushed.current = true
    setNotice(null)
    setParams(next, { replace })
  }
  const backToList = () => {
    if (pushed.current) {
      pushed.current = false
      navigate(-1)
    } else {
      setParams({}, { replace: true })
    }
  }
  const backButton = phone ? (
    <button type="button" className="btn btn--ghost chat-back" onClick={backToList} aria-label="대화 목록으로">
      ← 목록으로
    </button>
  ) : null

  return (
    <>
      <PageHeader
        title="대화"
        lead={
          <>
            AI에게 일을 시키고 답을 받는 곳입니다. AI는 바로 답하지 않고, 업무를 마치면 이 대화에 결과를 남깁니다.
            하위 업무까지 한꺼번에 보려면 <Link to="/collaboration">협업 타임라인</Link>을 여세요.
          </>
        }
      />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={threads.error} onRetry={threads.reload} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}

        <div className="chat-layout" data-mobile-view={threadParam || composing ? 'detail' : 'list'}>
          <section className="card chat-pane chat-pane--list" aria-labelledby="thread-list-title">
            <div className="card-head">
              <h2 id="thread-list-title" className="card-title">
                대화 목록 {threads.data ? `${threads.data.total}건` : ''}
              </h2>
              {operator.isAdmin ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  aria-pressed={composing}
                  onClick={() => show({ compose: 'new' })}
                >
                  새 일 시키기
                </button>
              ) : null}
            </div>

            <form
              className="search-row"
              role="search"
              onSubmit={(event) => {
                event.preventDefault()
                setQuery(draftQuery.trim())
                setPage(0)
              }}
            >
              <label className="visually-hidden" htmlFor="thread-search">
                대화 검색
              </label>
              <input
                id="thread-search"
                className="input"
                type="search"
                enterKeyHint="search"
                value={draftQuery}
                onChange={(event) => setDraftQuery(event.target.value)}
                placeholder="제목으로 찾기"
              />
              <button type="submit" className="btn">
                찾기
              </button>
            </form>

            {threads.loading && !threads.data ? <Loading /> : null}
            {threads.data && list.length === 0 ? (
              <Empty>{query ? `‘${query}’(으)로 찾은 대화가 없습니다.` : '아직 대화가 없습니다. 새 일 시키기로 시작하세요.'}</Empty>
            ) : null}
            <ul className="list thread-list">
              {list.map((thread) => (
                <li key={thread.id}>
                  <ThreadButton thread={thread} active={threadId === thread.id} onOpen={() => show({ thread: thread.id })} />
                </li>
              ))}
            </ul>
            <Pager
              total={threads.data?.total ?? 0}
              offset={page * PAGE_SIZE}
              limit={PAGE_SIZE}
              nextOffset={threads.data?.nextOffset ?? null}
              onOffset={(next) => setPage(Math.floor(next / PAGE_SIZE))}
            />
          </section>

          {composing ? (
            <section className="card chat-pane chat-pane--detail" aria-labelledby="intake-title">
              {backButton}
              <h2 id="intake-title" className="card-title">
                새 일 시키기
              </h2>
              {operator.isAdmin ? (
                <IntakeForm
                  client={operator.client!}
                  value={intake}
                  attempts={attempts}
                  onChange={setIntake}
                  onSent={(id, message) => {
                    setIntake({ text: '', title: '' })
                    threads.reload()
                    show({ thread: id }, true)
                    setNotice(message)
                  }}
                />
              ) : (
                <Empty>읽기 전용입니다. 새 일은 관리자만 시킬 수 있습니다.</Empty>
              )}
            </section>
          ) : threadId ? (
            <ThreadView
              key={threadId}
              threadId={threadId}
              listed={listed}
              listReady={Boolean(threads.data || threads.error)}
              client={operator.client!}
              isAdmin={operator.isAdmin}
              phone={phone}
              backButton={backButton}
              draft={drafts[threadId] ?? EMPTY_REPLY}
              attempts={attempts}
              onDraft={(next) => setDrafts((current) => ({ ...current, [threadId]: next }))}
              onChanged={threads.reload}
            />
          ) : (
            <section className="card chat-pane chat-pane--detail">
              <Empty>목록에서 대화를 고르면 내용이 표시됩니다.</Empty>
            </section>
          )}
        </div>
      </AdminGate>
    </>
  )
}

function ThreadButton({ thread, active, onOpen }: { thread: ThreadListItem; active: boolean; onOpen: () => void }) {
  const task = linkedTaskTitle(thread.title, thread.rootTask?.title)
  return (
    <button
      type="button"
      className={`thread-button ${active ? 'thread-button--active' : ''}`}
      onClick={onOpen}
      aria-pressed={active}
    >
      <span className="thread-title">{thread.title}</span>
      {thread.lastMessage ? <span className="thread-preview">{thread.lastMessage}</span> : null}
      <span className="thread-meta thread-facts">
        <time dateTime={thread.lastMessageAt ?? undefined}>{formatAgo(thread.lastMessageAt)}</time>
        {thread.rootTask ? <span>업무 {taskStatusLabel(thread.rootTask.status)}</span> : null}
        {thread.openTasks > 0 ? <span>남은 업무 {thread.openTasks}</span> : null}
        {task ? <span>{task}</span> : null}
      </span>
    </button>
  )
}
