import { useDetailSelection } from '../admin/useDetailSelection'
import { useState, type RefObject } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { auroraApi, type AdminTaskItem } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  taskStatusBadge,
  taskStatusLabel,
  verificationLevelLabel,
} from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  FilterChips,
  Loading,
  PageHeader,
  Pager,
  PermissionNote,
} from '../admin/ui'

const STATUSES = [
  'waiting_approval',
  'failed',
  'blocked',
  'open',
  'claimed',
  'submitted',
  'waiting_dependency',
  'done',
  'cancelled',
]

/**
 * The chips a phone user sees first (D-064). Each one is a single server status:
 * the RPC filters by one `p_status`, so a chip never pretends to be a group the
 * server cannot filter. “진행 중” is 실행 중(claimed); 업무를 이제 막 집어간 실행
 * 바인딩을 보여 준다. 그룹을 화면에서 만들어 두 가지 상태를 섞으면 총계가
 * 틀려지기 때문에 그렇게 하지 않는다.
 */
const STATUS_CHIPS = [
  { value: '', label: '전체' },
  { value: 'claimed', label: '진행 중' },
  { value: 'open', label: '대기' },
  { value: 'waiting_approval', label: '승인 대기' },
  { value: 'done', label: '완료' },
  { value: 'failed', label: '실패' },
  { value: 'blocked', label: '차단' },
]

const KINDS = ['PLAN', 'EXECUTE', 'VERIFY', 'SYNTHESIZE', 'MAINTENANCE', 'SMOKE']

/**
 * `/tasks` — the queue with its predecessors, review, cancel and reopen (§12.1).
 *
 * Review and cancel call the existing server RPCs; the page never edits a status
 * directly. A task waiting on a predecessor says which one and is not offered as
 * ready.
 */
export function TasksPage() {
  const operator = useOperator()
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? ''
  const kind = params.get('kind') ?? ''
  const query = params.get('query') ?? ''
  const readyOnly = params.get('ready') === '1'
  const page = Number(params.get('page') ?? '0') || 0
  const limit = 25

  const [draftQuery, setDraftQuery] = useState(query)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(kind || query || readyOnly))
  const detail = useDetailSelection()

  const tasks = useEnvelope(
    operator.client,
    `tasks:${status}:${kind}:${query}:${readyOnly}:${page}`,
    () =>
      auroraApi.listAdminTasks(operator.client!, {
        status: status || null,
        kind: kind || null,
        readyOnly,
        query: query || null,
        limit,
        offset: page * limit,
      }),
    { enabled: operator.canReadOperations },
  )

  const patch = (next: Record<string, string | null>) => {
    const merged = new URLSearchParams(params)
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === '') merged.delete(key)
      else merged.set(key, value)
    }
    setParams(merged, { replace: true })
  }

  const applyFilter = () => {
    patch({ query: draftQuery.trim(), page: null })
  }

  // The open row is looked up in the current page of rows, so a filter or page
  // change that drops it closes the detail instead of showing a stale task.
  const selected = tasks.data?.tasks.find((task) => task.id === detail.selectedId) ?? null

  return (
    <>
      <PageHeader
        eyebrow="일 · 업무"
        title="업무 대기열"
        lead="상태·종류·선행·우선순위로 거르고, 완료·재작업·차단·재개·취소를 서버 절차로만 처리합니다. 원본 payload와 마지막 실패 코드를 함께 봅니다."
        actions={
          <>
            <button type="button" className="btn" onClick={() => tasks.reload()} disabled={tasks.loading}>
              {tasks.loading ? '새로고침 중…' : '새로고침'}
            </button>
            <Link className="btn btn--ghost" to="/approvals">
              승인 대기
            </Link>
          </>
        }
      />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={tasks.error} />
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

        <section className="card" aria-labelledby="task-filter-title">
          <div className="card-head">
            <h2 id="task-filter-title" className="card-title">
              상태로 거르기
            </h2>
            <Badge tone={status ? 'badge--wait' : 'badge--muted'}>{status ? taskStatusLabel(status) : '전체'}</Badge>
          </div>
          <FilterChips
            label="업무 상태 필터"
            options={STATUS_CHIPS}
            value={status}
            onChange={(next) => patch({ status: next, page: null })}
          />
          <p className="subtle-note">
            진행 중 = 실행 중(claimed), 대기 = 지금 가져갈 수 있는 업무(open)입니다. 서버는 한 번에 한 상태로
            거르므로 화면이 여러 상태를 합쳐 세지 않습니다.
          </p>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((open) => !open)}
            >
              고급 필터{kind || query || readyOnly ? ' · 적용 중' : ''}
            </button>
            {status || kind || query || readyOnly ? (
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  setDraftQuery('')
                  setParams(new URLSearchParams(), { replace: true })
                }}
              >
                필터 초기화
              </button>
            ) : null}
          </div>
          {advancedOpen ? (
            <div className="form">
              <div className="filter-row">
                <div className="field">
                  <label className="label" htmlFor="filter-status">
                    상태 (전체 목록)
                  </label>
                  <select
                    id="filter-status"
                    className="select"
                    value={status}
                    onChange={(event) => patch({ status: event.target.value, page: null })}
                  >
                    <option value="">전체</option>
                    {STATUSES.map((value) => (
                      <option key={value} value={value}>
                        {taskStatusLabel(value)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="filter-kind">
                    종류
                  </label>
                  <select
                    id="filter-kind"
                    className="select"
                    value={kind}
                    onChange={(event) => patch({ kind: event.target.value, page: null })}
                  >
                    <option value="">전체</option>
                    {KINDS.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="filter-query">
                    검색
                  </label>
                  <input
                    id="filter-query"
                    className="input"
                    value={draftQuery}
                    onChange={(event) => setDraftQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') applyFilter()
                    }}
                    placeholder="제목·목표"
                  />
                </div>
                <div className="field">
                  <span className="label">선행 조건</span>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={readyOnly}
                      onChange={(event) => patch({ ready: event.target.checked ? '1' : null, page: null })}
                    />
                    지금 가져갈 수 있는 업무만
                  </label>
                </div>
              </div>
              <div className="btn-row">
                <button type="button" className="btn" onClick={applyFilter}>
                  검색 적용
                </button>
              </div>
            </div>
          ) : null}
        </section>

        {tasks.loading && !tasks.data ? <Loading label="업무를 불러오는 중…" /> : null}

        {tasks.data ? (
          <section className="card" aria-labelledby="task-table-title">
            <div className="card-head">
              <h2 id="task-table-title" className="card-title">
                업무 {tasks.data.total}건
              </h2>
              <Badge tone="badge--muted">
                {page + 1}페이지 · {tasks.data.count}건 표시
              </Badge>
            </div>
            {tasks.data.tasks.length === 0 ? (
              <Empty>조건에 맞는 업무가 없습니다. 필터를 줄이거나 새 요청을 /chat에서 보내세요.</Empty>
            ) : (
              <CompactList label="업무 목록">
                {tasks.data.tasks.map((task) => (
                  <CompactRow
                    key={task.id}
                    title={task.title}
                    status={{ label: taskStatusLabel(task.status), tone: taskStatusBadge(task.status) }}
                    meta={[
                      `${task.kind} · 우선순위 ${task.priority}`,
                      task.claimedAgentName
                        ? `실행 ${task.claimedAgentName}`
                        : task.assignedAgentName
                          ? `담당 ${task.assignedAgentName}`
                          : '담당 없음',
                      task.status === 'open' ? (task.claimable ? '선점 가능' : `선행 ${task.waitingOn}건 대기`) : formatTime(task.createdAt),
                    ]}
                    open={detail.selectedId === task.id}
                    onOpen={detail.openFrom(task.id)}
                  />
                ))}
              </CompactList>
            )}
            <Pager
              total={tasks.data.total}
              offset={page * limit}
              limit={limit}
              nextOffset={tasks.data.nextOffset}
              onOffset={(next) => patch({ page: String(Math.floor(next / limit)) })}
            />
            <PermissionNote>
              화면 숨김은 권한이 아닙니다. 검수·취소는 서버가 상태 전이를 검증하고, 이미 외부에서 시작된 행동은
              취소로 되돌릴 수 없습니다.
            </PermissionNote>
          </section>
        ) : null}

        {selected ? (
          <TaskDetail
            key={selected.id}
            task={selected}
            readOnly={!operator.isAdmin}
            client={operator.client!}
            error={error}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
            onDone={(text) => {
              setNotice(text)
              setError(null)
              tasks.reload()
            }}
            onError={(text) => {
              setError(text)
              setNotice(null)
            }}
          />
        ) : null}
      </AdminGate>
    </>
  )
}

function TaskDetail({
  task,
  client,
  error,
  readOnly,
  onClose,
  returnFocusRef,
  onDone,
  onError,
}: {
  task: AdminTaskItem
  /** A15: agent 는 읽기 전용이다. 검수·취소 조작을 화면에 내지 않는다. */
  readOnly: boolean
  client: NonNullable<ReturnType<typeof useOperator>['client']>
  /** A refused review or cancel is readable inside the sheet, not only behind it. */
  error: string | null
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
  onDone: (text: string) => void
  onError: (text: string) => void
}) {
  const [decision, setDecision] = useState<'done' | 'rework' | 'blocked' | 'reopen'>('done')
  const [note, setNote] = useState('')
  const [cancelReason, setCancelReason] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const cancelable = !['done', 'cancelled', 'failed'].includes(task.status)

  const review = async () => {
    setBusy('review')
    try {
      const answer = await auroraApi.reviewTask(client, {
        taskId: task.id,
        decision,
        note: note.trim() || null,
        requestId: newRequestId(),
      })
      if (answer.ok) onDone(answer.message || '검수 결과를 반영했습니다.')
      else onError(answer.message)
    } finally {
      setBusy(null)
    }
  }

  const cancel = async () => {
    setBusy('cancel')
    try {
      const answer = await auroraApi.cancelTask(client, {
        taskId: task.id,
        reason: cancelReason.trim() || '관리자가 업무 화면에서 취소',
        requestId: newRequestId(),
      })
      if (answer.ok) onDone(answer.message || '업무를 취소했습니다.')
      else onError(answer.message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <DetailSheet
      eyebrow={`업무 · ${task.kind}`}
      title={task.title}
      meta={`우선순위 ${task.priority} · ${verificationLevelLabel(task.verificationLevel)}${
        task.claimedAgentName ? ` · 실행 ${task.claimedAgentName}` : task.assignedAgentName ? ` · 담당 ${task.assignedAgentName}` : ''
      }`}
      badge={<Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge>}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={
        readOnly ? (
          <p className="subtle-note">
            읽기 전용으로 보고 있습니다(AI 실행자 역할). 검수·취소는 관리자만 할 수 있고, 서버도 같은 요청을
            거절합니다.
          </p>
        ) : (
        <>
          <div className="approval-actions">
            <button
              type="button"
              className="btn btn--primary btn--action"
              onClick={() => void review()}
              disabled={busy !== null}
            >
              {busy === 'review' ? '적용 중…' : '검수 적용'}
            </button>
            {cancelable ? (
              <button
                type="button"
                className="btn btn--danger btn--action"
                onClick={() => void cancel()}
                disabled={busy !== null}
              >
                {busy === 'cancel' ? '취소 중…' : '취소'}
              </button>
            ) : null}
          </div>
          <p className="subtle-note">검수·취소는 서버 상태 전이를 통과해야 반영됩니다.</p>
        </>
        )
      }
    >
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}

      {task.objective ? <p className="card-text">{task.objective}</p> : null}

      <div className="chips">
        <span className="chip">생성 {formatTime(task.createdAt)}</span>
        {task.dueAt ? <span className="chip">마감 {formatTime(task.dueAt)}</span> : null}
        {task.finishedAt ? <span className="chip">종료 {formatTime(task.finishedAt)}</span> : null}
        {task.attemptCount > 0 ? <span className="chip">시도 {task.attemptCount}</span> : null}
        {task.failureCode ? <span className="chip chip--warn">실패 코드 {task.failureCode}</span> : null}
        {task.goalTitle ? <span className="chip">목표 {task.goalTitle}</span> : null}
        {task.status === 'open' ? (
          <span className={`chip ${task.claimable ? 'chip--ok' : 'chip--warn'}`}>
            {task.claimable ? '선점 가능' : `선행 ${task.waitingOn}건 대기`}
          </span>
        ) : null}
      </div>

      {task.dependsOn.length > 0 ? (
        <div>
          <h3 className="card-title">선행 작업</h3>
          <ul className="list">
            {task.dependsOn.map((dep) => (
              <li key={dep.id} className="list-row">
                <span>{dep.title}</span>
                <Badge tone={taskStatusBadge(dep.status)}>{taskStatusLabel(dep.status)}</Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <details className="details">
        <summary>원본 payload (앞부분 500자)</summary>
        <pre className="pre-block">{task.payloadPreview}</pre>
      </details>

      {readOnly ? null : (
      <div className="row-actions">
        <div className="field">
          <label className="label" htmlFor={`review-${task.id}`}>
            검수 결과
          </label>
          <select
            id={`review-${task.id}`}
            className="select"
            value={decision}
            onChange={(event) => setDecision(event.target.value as typeof decision)}
          >
            <option value="done">완료</option>
            <option value="rework">재작업</option>
            <option value="blocked">차단</option>
            <option value="reopen">재개</option>
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor={`review-note-${task.id}`}>
            검수 메모
          </label>
          <input
            id={`review-note-${task.id}`}
            className="input"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </div>

      )}

      {cancelable && !readOnly ? (
        <div className="field">
          <label className="label" htmlFor={`cancel-${task.id}`}>
            취소 사유
          </label>
          <input
            id={`cancel-${task.id}`}
            className="input"
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
            placeholder="비우면 기본 사유가 기록됩니다"
          />
        </div>
      ) : null}
    </DetailSheet>
  )
}
