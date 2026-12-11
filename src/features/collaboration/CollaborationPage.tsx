import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type MessageKind } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { messageKindLabel, taskStatusBadge, taskStatusLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  Empty,
  Loading,
  PageHeader,
} from '../admin/ui'

const FILTERS = [
  { value: '', label: '전체' },
  { value: 'message', label: '메시지' },
  { value: 'rebuttal', label: '반론' },
  { value: 'correction', label: '정정' },
  { value: 'result', label: '결과' },
  { value: 'verification', label: '검증' },
]

/**
 * `/collaboration` — messages, child tasks and the rebuttal/correction timeline
 * (§12.1).
 *
 * The original message is never edited: a correction points at the message it
 * answers (`revisionOf`), so the disagreement stays visible.
 */
export function CollaborationPage() {
  const operator = useOperator()
  const [selected, setSelected] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<{ text: string; kind: MessageKind; revisionOf: string }>({
    text: '',
    kind: 'message',
    revisionOf: '',
  })

  const threads = useEnvelope(operator.client, 'collab-threads', () => auroraApi.listThreads(operator.client!, null, 50), {
    enabled: operator.isAdmin,
  })

  const activeThread = useMemo(() => {
    const list = threads.data?.threads ?? []
    return list.find((thread) => thread.id === selected) ?? list[0] ?? null
  }, [threads.data, selected])

  const messages = useEnvelope(
    operator.client,
    `collab-messages:${activeThread?.id ?? 'none'}:${kindFilter}`,
    async () => {
      const answer = await auroraApi.listThreadMessages(operator.client!, activeThread!.id, 100)
      if (!answer.ok || !answer.data) return answer
      const filtered = kindFilter
        ? answer.data.messages.filter((message) => message.kind === kindFilter)
        : answer.data.messages
      return { ...answer, data: { ...answer.data, messages: filtered, count: filtered.length } }
    },
    { enabled: operator.isAdmin && Boolean(activeThread) },
  )

  const childTasks = useEnvelope(
    operator.client,
    `collab-tasks:${activeThread?.id ?? 'none'}`,
    () => auroraApi.listAdminTasks(operator.client!, { threadId: activeThread!.id, limit: 50 }),
    { enabled: operator.isAdmin && Boolean(activeThread) },
  )

  const send = async () => {
    if (!activeThread) return setError('대화를 선택하세요.')
    if (!form.text.trim()) return setError('보낼 내용을 적어 주세요.')
    setBusy('send')
    setNotice(null)
    setError(null)
    try {
      const answer = await auroraApi.sendMessage(operator.client!, {
        threadId: activeThread.id,
        text: form.text.trim(),
        kind: form.kind,
        revisionOf: form.revisionOf || null,
        requestId: newRequestId(),
      })
      if (answer.ok) {
        setNotice(answer.message || '보냈습니다.')
        setForm({ ...form, text: '', revisionOf: '' })
        messages.reload()
        threads.reload()
      } else {
        setError(answer.message)
      }
    } finally {
      setBusy(null)
    }
  }

  const messagesList = messages.data?.messages ?? []

  return (
    <>
      <PageHeader
        eyebrow="연결 · 협업"
        title="협업 타임라인"
        lead="메시지·결과·검증·반론·정정을 시간순으로 봅니다. 정정은 원본을 덮어쓰지 않고 이전 메시지를 가리킵니다."
        actions={
          <Link className="btn btn--ghost" to="/chat">
            대화로 답장
          </Link>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={threads.error ?? messages.error ?? childTasks.error} />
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

        <div className="split">
          <section className="card" aria-labelledby="collab-threads-title">
            <div className="card-head">
              <h2 id="collab-threads-title" className="card-title">
                스레드
              </h2>
              <Badge tone="badge--muted">{threads.data?.total ?? 0}건</Badge>
            </div>
            {threads.loading && !threads.data ? <Loading /> : null}
            {threads.data && threads.data.threads.length === 0 ? <Empty>협업 스레드가 없습니다.</Empty> : null}
            <ul className="list">
              {(threads.data?.threads ?? []).map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    className={`thread-button ${activeThread?.id === thread.id ? 'thread-button--active' : ''}`}
                    onClick={() => setSelected(thread.id)}
                    aria-pressed={activeThread?.id === thread.id}
                  >
                    <span className="thread-title">{thread.title}</span>
                    <span className="thread-meta">
                      {thread.messageCount}개 · {formatTime(thread.lastMessageAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="card" aria-labelledby="collab-timeline-title">
            <div className="card-head">
              <h2 id="collab-timeline-title" className="card-title">
                {activeThread ? activeThread.title : '스레드를 고르세요'}
              </h2>
              <div className="field">
                <label className="label" htmlFor="collab-kind">
                  종류 필터
                </label>
                <select
                  id="collab-kind"
                  className="select"
                  value={kindFilter}
                  onChange={(event) => setKindFilter(event.target.value)}
                >
                  {FILTERS.map((filter) => (
                    <option key={filter.value} value={filter.value}>
                      {filter.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!activeThread ? (
              <Empty>스레드를 고르면 타임라인이 표시됩니다.</Empty>
            ) : messages.loading && !messages.data ? (
              <Loading />
            ) : messagesList.length === 0 ? (
              <Empty>이 조건에 맞는 메시지가 없습니다.</Empty>
            ) : (
              <ol className="timeline" aria-label="협업 타임라인">
                {messagesList.map((item) => (
                  <li key={item.id} className={`timeline-item timeline-item--${item.kind}`}>
                    <div className="timeline-head">
                      <strong>{messageKindLabel(item.kind)}</strong>
                      <span className="muted">
                        {item.authorName ?? '알 수 없음'} · {formatTime(item.createdAt)}
                      </span>
                    </div>
                    <p className="timeline-text">{item.text}</p>
                    {item.revisionOf ? (
                      <p className="card-meta">
                        정정 대상: {messagesList.find((m) => m.id === item.revisionOf)?.summary ?? item.revisionOf}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}

            {activeThread ? (
              <div className="form">
                <div className="field">
                  <label className="label" htmlFor="collab-text">
                    메시지 <span className="req">*</span>
                  </label>
                  <textarea
                    id="collab-text"
                    className="textarea"
                    value={form.text}
                    onChange={(event) => setForm({ ...form, text: event.target.value })}
                  />
                </div>
                <div className="grid grid-2">
                  <div className="field">
                    <label className="label" htmlFor="collab-form-kind">
                      종류
                    </label>
                    <select
                      id="collab-form-kind"
                      className="select"
                      value={form.kind}
                      onChange={(event) => setForm({ ...form, kind: event.target.value as MessageKind })}
                    >
                      <option value="message">메시지</option>
                      <option value="rebuttal">반론</option>
                      <option value="correction">정정</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="collab-revision">
                      정정 대상
                    </label>
                    <select
                      id="collab-revision"
                      className="select"
                      value={form.revisionOf}
                      onChange={(event) => setForm({ ...form, revisionOf: event.target.value })}
                    >
                      <option value="">없음</option>
                      {messagesList.map((item) => (
                        <option key={item.id} value={item.id}>
                          {messageKindLabel(item.kind)} · {item.summary.slice(0, 50)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void send()}
                  disabled={busy !== null || !form.text.trim()}
                >
                  {busy === 'send' ? '보내는 중…' : '보내기'}
                </button>
              </div>
            ) : null}

            {activeThread ? (
              <>
                <h3 className="card-title">하위 업무</h3>
                {childTasks.loading && !childTasks.data ? <Loading /> : null}
                {childTasks.data && childTasks.data.tasks.length === 0 ? (
                  <Empty>이 스레드에 연결된 업무가 없습니다.</Empty>
                ) : (
                  <ul className="list">
                    {(childTasks.data?.tasks ?? []).map((task) => (
                      <li key={task.id} className="list-row">
                        <span>
                          {task.title} <span className="muted">· {task.kind}</span>
                        </span>
                        <Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : null}
          </section>
        </div>
      </AdminGate>
    </>
  )
}
