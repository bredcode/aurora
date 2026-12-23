import { useDetailSelection } from '../admin/useDetailSelection'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type MessageKind } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { messageKindLabel, taskKindLabel, taskStatusBadge, taskStatusLabel } from '../admin/labels'
import { RichText } from '../admin/RichText'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  FormDisclosure,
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
  const detailSelection = useDetailSelection()
  const [kindFilter, setKindFilter] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<{ text: string; kind: MessageKind; revisionOf: string }>({
    text: '',
    kind: 'message',
    revisionOf: '',
  })

  const threads = useEnvelope(
    operator.client,
    'collab-threads',
    () => auroraApi.listThreads(operator.client!, null, 50),
    {
      enabled: operator.isAdmin,
    },
  )

  const activeThread = useMemo(() => {
    const list = threads.data?.threads ?? []
    return list.find((thread) => thread.id === detailSelection.selectedId) ?? null
  }, [threads.data, detailSelection.selectedId])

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
        title="협업 기록"
        lead="AI들이 주고받은 말과 결과, 반론·정정을 시간순으로 봅니다. 정정해도 원래 말은 지워지지 않습니다."
        actions={
          <Link className="btn btn--ghost" to="/chat">
            대화 화면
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

        <section className="card" aria-labelledby="collab-threads-title">
          <div className="card-head">
            <h2 id="collab-threads-title" className="card-title">
              대화
            </h2>
            <Badge tone="badge--muted">{threads.data?.total ?? 0}건</Badge>
          </div>
          {threads.loading && !threads.data ? <Loading /> : null}
          {threads.data && threads.data.threads.length === 0 ? <Empty>아직 대화가 없습니다.</Empty> : null}
          {threads.data && threads.data.threads.length > 0 ? (
            <CompactList label="협업 대화 목록">
              {(threads.data?.threads ?? []).map((thread) => (
                <CompactRow
                  key={thread.id}
                  title={thread.title}
                  meta={[`메시지 ${thread.messageCount}개`, formatTime(thread.lastMessageAt)]}
                  open={activeThread?.id === thread.id}
                  onOpen={detailSelection.openFrom(thread.id)}
                />
              ))}
            </CompactList>
          ) : null}
        </section>

        {activeThread ? (
          <DetailSheet
            eyebrow="협업 기록"
            title={activeThread.title}
            meta={`메시지 ${activeThread.messageCount}개 · ${formatTime(activeThread.lastMessageAt)}`}
            onClose={detailSelection.close}
            returnFocusRef={detailSelection.triggerRef}
          >
            {error ? (
              <div className="notice notice--warn" role="alert">
                {error}
              </div>
            ) : null}

            <div className="field">
              <label className="label" htmlFor="collab-kind">
                볼 종류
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

            {messages.loading && !messages.data ? (
              <Loading />
            ) : messagesList.length === 0 ? (
              <Empty>이 조건에 맞는 메시지가 없습니다.</Empty>
            ) : (
              <ol className="timeline" aria-label="협업 기록">
                {messagesList.map((item) => (
                  <li key={item.id} className={`timeline-item timeline-item--${item.kind}`}>
                    <div className="timeline-head">
                      <strong>{messageKindLabel(item.kind)}</strong>
                      <span className="muted">
                        {item.authorName ?? '알 수 없음'} · {formatTime(item.createdAt)}
                      </span>
                    </div>
                    <div className="timeline-text">
                      <RichText text={item.text} />
                    </div>
                    {item.revisionOf ? (
                      <p className="card-meta">
                        정정한 메시지:{' '}
                        {messagesList.find((m) => m.id === item.revisionOf)?.summary ??
                          '이 목록에 없는 메시지'}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}

            <FormDisclosure title="메시지·반론·정정 남기기">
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
                    어느 메시지에 대한 것인가요?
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
            </FormDisclosure>

            <h3 className="card-title">연결된 업무</h3>
            {childTasks.loading && !childTasks.data ? <Loading /> : null}
            {childTasks.data && childTasks.data.tasks.length === 0 ? (
              <Empty>이 대화에 연결된 업무가 없습니다.</Empty>
            ) : (
              <ul className="list">
                {(childTasks.data?.tasks ?? []).map((task) => (
                  <li key={task.id} className="list-row">
                    <span>
                      <Link to={`/tasks?query=${task.id}&open=${task.id}`}>{task.title}</Link>{' '}
                      <span className="muted">· {taskKindLabel(task.kind)}</span>
                    </span>
                    <Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}
