import { useState, type RefObject } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { auroraApi, type AdminTaskItem } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  failureLabel,
  formatAgo,
  riskLabel,
  TASK_KIND_LABELS,
  TASK_STATUS_NOTES,
  taskKindLabel,
  taskStatusBadge,
  taskStatusLabel,
  verificationLevelLabel,
} from '../admin/labels'
import { ResultView } from '../admin/ResultView'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  Empty,
  FilterChips,
  Loading,
  PageHeader,
  Pager,
  TechnicalDetails,
} from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'
import { useTaskResult } from './useTaskResult'

/**
 * Each chip is a single server status: the RPC filters by one `p_status`, so a chip
 * never pretends to be a group whose total the server did not count (D-064).
 */
const STATUS_CHIPS = ['', 'submitted', 'claimed', 'open', 'blocked', 'failed', 'waiting_approval', 'done'].map((value) => ({
  value,
  label: value ? taskStatusLabel(value) : '전체',
}))

const ALL_STATUSES = [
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

const LIMIT = 25
const FINISHED = ['done', 'cancelled', 'failed']

/**
 * `/tasks` — the queue with its predecessors, results, review, cancel and reopen
 * (§12.1).
 *
 * Every change goes through a server RPC; the page never edits a status directly. A
 * task waiting on a predecessor says which one and is not offered as ready.
 */
export function TasksPage() {
  const operator = useOperator()
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? ''
  const kind = params.get('kind') ?? ''
  const query = params.get('query') ?? ''
  const readyOnly = params.get('ready') === '1'
  const page = Number(params.get('page') ?? '0') || 0

  const [draftQuery, setDraftQuery] = useState(isId(query) ? '' : query)
  const [notice, setNotice] = useState<string | null>(null)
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
        limit: LIMIT,
        offset: page * LIMIT,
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

  // The open row is looked up in the current page of rows, so a filter or page
  // change that drops it closes the detail instead of showing a stale task.
  const selected = tasks.data?.tasks.find((task) => task.id === detail.selectedId) ?? null
  const narrowed = Boolean(kind || readyOnly || status === 'waiting_dependency' || status === 'cancelled')

  return (
    <>
      <PageHeader title="업무" lead="AI에게 맡긴 일의 상태와 결과입니다. 누르면 결과를 읽고 완료·다시 시키기·취소를 할 수 있습니다." />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={tasks.error} onRetry={tasks.reload} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}

        <FilterChips
          label="업무 상태 필터"
          options={STATUS_CHIPS}
          value={status}
          onChange={(next) => patch({ status: next, page: null, query: isId(query) ? null : query })}
        />

        <form
          className="search-row"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            patch({ query: draftQuery.trim(), page: null })
          }}
        >
          <label className="visually-hidden" htmlFor="filter-query">
            검색
          </label>
          <input
            id="filter-query"
            className="input"
            type="search"
            enterKeyHint="search"
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.target.value)}
            placeholder="제목·내용에서 찾기"
          />
          <button type="submit" className="btn">
            찾기
          </button>
        </form>

        <details className="details" open={narrowed || undefined}>
          <summary>자세히 거르기{narrowed ? ' · 적용 중' : ''}</summary>
          <div className="filter-row">
            <div className="field">
              <label className="label" htmlFor="filter-status">
                상태
              </label>
              <select
                id="filter-status"
                className="select"
                value={status}
                onChange={(event) => patch({ status: event.target.value, page: null })}
              >
                <option value="">전체</option>
                {ALL_STATUSES.map((value) => (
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
                {Object.keys(TASK_KIND_LABELS).map((value) => (
                  <option key={value} value={value}>
                    {taskKindLabel(value)}
                  </option>
                ))}
              </select>
            </div>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={readyOnly}
                onChange={(event) => patch({ ready: event.target.checked ? '1' : null, page: null })}
              />
              지금 시작할 수 있는 업무만
            </label>
          </div>
        </details>

        {status || kind || query || readyOnly ? (
          <div className="active-filter">
            <span>{isId(query) ? '연결된 업무만 보는 중' : [status && taskStatusLabel(status), query && `“${query}”`].filter(Boolean).join(' · ') || '걸러서 보는 중'}</span>
            <button
              type="button"
              className="btn btn--small"
              onClick={() => {
                setDraftQuery('')
                setParams(new URLSearchParams(), { replace: true })
              }}
            >
              필터 초기화
            </button>
          </div>
        ) : null}

        {tasks.loading && !tasks.data ? <Loading label="업무를 불러오는 중…" /> : null}

        {tasks.data ? (
          <section className="card" aria-labelledby="task-table-title">
            <h2 id="task-table-title" className="card-title">
              업무 {tasks.data.total}건
            </h2>
            {tasks.data.tasks.length === 0 ? (
              <Empty>조건에 맞는 업무가 없습니다.</Empty>
            ) : (
              <CompactList label="업무 목록">
                {tasks.data.tasks.map((task) => (
                  <CompactRow
                    key={task.id}
                    title={task.title}
                    status={{ label: taskStatusLabel(task.status), tone: taskStatusBadge(task.status) }}
                    meta={rowFacts(task)}
                    open={detail.selectedId === task.id}
                    onOpen={detail.openFrom(task.id)}
                  />
                ))}
              </CompactList>
            )}
            <Pager
              total={tasks.data.total}
              offset={page * LIMIT}
              limit={LIMIT}
              nextOffset={tasks.data.nextOffset}
              onOffset={(next) => patch({ page: String(Math.floor(next / LIMIT)) })}
            />
          </section>
        ) : null}

        {selected ? (
          <TaskDetail
            key={selected.id}
            task={selected}
            readOnly={!operator.isAdmin}
            client={operator.client!}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
            onDone={(text) => {
              setNotice(text)
              detail.close()
              tasks.reload()
            }}
          />
        ) : null}
      </AdminGate>
    </>
  )
}

function isId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)
}

function rowFacts(task: AdminTaskItem): string[] {
  const who = task.claimedAgentName ?? task.assignedAgentName ?? '담당 없음'
  if (task.status === 'open' && !task.claimable) return [who, `앞 업무 ${task.waitingOn}건 기다림`]
  if (task.failureCode && (task.status === 'blocked' || task.status === 'failed')) {
    return [who, failureLabel(task.failureCode) ?? '']
  }
  return [who, formatAgo(task.finishedAt ?? task.updatedAt)]
}

type Pending = 'done' | 'rework' | 'reopen' | 'reopen_without_failed' | 'verify' | 'cancel'

function TaskDetail({
  task,
  client,
  readOnly,
  onClose,
  returnFocusRef,
  onDone,
}: {
  task: AdminTaskItem
  /** A15: agent 는 읽기 전용이다. 검수·취소 조작을 화면에 내지 않는다. */
  readOnly: boolean
  client: NonNullable<ReturnType<typeof useOperator>['client']>
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
  onDone: (text: string) => void
}) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<Pending | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The server refuses to open a task whose predecessor is gone; it says whether the
  // task can start without it.
  const [canSkip, setCanSkip] = useState(false)
  const result = useTaskResult(client, task.id, task.version)
  const report = result.data?.report ?? null
  const failedReport = report?.body?.schema === 'aurora.task-failure.v1'
  const needsVerification = task.verificationLevel >= 2 || task.risk === 'HIGH'

  const run = async (action: Pending) => {
    if (busy) return
    setBusy(action)
    setError(null)
    setCanSkip(false)
    try {
      const input = { taskId: task.id, note: note.trim() || null, requestId: newRequestId() }
      const answer =
        action === 'cancel'
          ? await auroraApi.cancelTask(client, {
              taskId: task.id,
              reason: note.trim() || '관리자가 업무 화면에서 취소',
              requestId: input.requestId,
            })
          : action === 'verify'
            ? await auroraApi.requestVerification(client, input)
            : await auroraApi.reviewTask(client, { ...input, decision: action })
      if (answer.ok) {
        onDone(answer.message)
        return
      }
      setError(answer.message)
      setCanSkip((answer.data as { canSkip?: boolean } | null)?.canSkip === true)
    } finally {
      setBusy(null)
    }
  }

  // “Checked” is about the result on the screen, so it waits while that is an older one.
  const action = (name: Pending, label: string, tone = '') => (
    <button
      type="button"
      className={`btn btn--action ${tone}`}
      onClick={() => void run(name)}
      disabled={busy !== null || (name === 'done' && result.stale)}
    >
      {busy === name ? '처리 중…' : label}
    </button>
  )

  const cancelButton = confirmCancel ? (
    <div className="confirm-row" role="group" aria-label="취소 확인">
      <span>{task.kind === 'PLAN' ? '계획과 남은 하위 업무를 모두 취소할까요?' : '이 업무를 취소할까요?'}</span>
      {action('cancel', '취소하기', 'btn--danger')}
      <button type="button" className="btn btn--action" onClick={() => setConfirmCancel(false)} disabled={busy !== null}>
        그대로 두기
      </button>
    </div>
  ) : (
    <button type="button" className="btn btn--action btn--danger" onClick={() => setConfirmCancel(true)} disabled={busy !== null}>
      업무 취소
    </button>
  )

  let footer = null
  if (readOnly) {
    footer = <p className="subtle-note">읽기 전용입니다. 완료·취소는 관리자만 할 수 있습니다.</p>
  } else if (confirmCancel) {
    footer = cancelButton
  } else if (task.status === 'submitted') {
    footer = (
      <>
        {needsVerification ? (
          <p className="subtle-note">중요한 업무라서 다른 AI의 검증을 통과해야 완료됩니다.</p>
        ) : null}
        <div className="approval-actions">
          {needsVerification ? null : action('done', '확인했음 · 완료', 'btn--primary')}
          {needsVerification ? action('verify', '검증 맡기기', 'btn--primary') : null}
          {action('rework', '다시 시키기')}
        </div>
      </>
    )
  } else if (task.status === 'waiting_approval') {
    footer = (
      <Link className="btn btn--primary btn--action" to={`/approvals?open=${task.id}`}>
        승인 화면에서 결정하기
      </Link>
    )
  } else if (task.status === 'blocked') {
    footer = (
      <div className="approval-actions">
        {canSkip ? action('reopen_without_failed', '앞 업무 빼고 다시 열기', 'btn--primary') : action('reopen', '다시 열기', 'btn--primary')}
        {cancelButton}
      </div>
    )
  } else if (task.status === 'failed') {
    footer = (
      <Link
        className="btn btn--primary btn--action"
        to={`/chat?compose=new&text=${encodeURIComponent([task.title, task.objective].filter(Boolean).join('\n').slice(0, 1500))}`}
      >
        새 요청으로 다시 시키기
      </Link>
    )
  } else if (!FINISHED.includes(task.status)) {
    footer = cancelButton
  }

  const showsNote = !readOnly && (task.status === 'submitted' || task.status === 'blocked' || confirmCancel)

  return (
    <DetailSheet
      title={task.title}
      meta={[task.claimedAgentName ?? task.assignedAgentName, formatAgo(task.finishedAt ?? task.updatedAt)].filter(Boolean).join(' · ')}
      badge={<Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge>}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={footer}
    >
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}

      <p className="state-line">
        {TASK_STATUS_NOTES[task.status] ?? taskStatusLabel(task.status)}
        {task.failureCode ? <strong> 이유: {failureLabel(task.failureCode)}</strong> : null}
      </p>

      {task.dependsOn.length > 0 && task.waitingOn > 0 && !FINISHED.includes(task.status) ? (
        <section>
          <h3 className="result-heading">먼저 끝나야 할 업무</h3>
          <ul className="list">
            {task.dependsOn.map((dep) => (
              <li key={dep.id} className="list-row">
                <Link to={`/tasks?query=${dep.id}&open=${dep.id}`}>{dep.title}</Link>
                <Badge tone={taskStatusBadge(dep.status)}>{taskStatusLabel(dep.status)}</Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ApiFailure error={result.error} onRetry={result.reload} />
      {result.loading && !result.data ? <Loading label="결과를 불러오는 중…" /> : null}
      {report ? (
        <section aria-labelledby="task-result-title">
          <h3 id="task-result-title" className="result-heading">
            {failedReport ? '마지막 보고' : '결과'}
          </h3>
          <ResultView body={report.body} summary={report.summary} />
          <Link to={`/reports?open=${report.id}`}>보고서로 열기 · 내려받기</Link>
        </section>
      ) : null}

      {task.objective ? (
        <section>
          <h3 className="result-heading">시킨 일</h3>
          <p className="result-body">{task.objective}</p>
        </section>
      ) : null}

      {showsNote ? (
        <div className="field">
          <label className="label" htmlFor={`task-note-${task.id}`}>
            메모 (선택)
          </label>
          <textarea
            id={`task-note-${task.id}`}
            className="textarea"
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={confirmCancel ? '취소하는 이유' : '다시 시킬 때 고칠 점을 적어 주세요'}
          />
        </div>
      ) : null}

      {task.threadId ? <Link to={`/chat?thread=${task.threadId}`}>이 업무의 대화 보기</Link> : null}

      <TechnicalDetails title="자세한 정보">
        <DetailList
          items={[
            { label: '종류', value: taskKindLabel(task.kind) },
            { label: '만든 시각', value: formatTime(task.createdAt) },
            { label: '마감', value: formatTime(task.dueAt) },
            { label: '우선순위', value: task.priority },
            { label: '위험도', value: riskLabel(task.risk) },
            { label: '검증 수준', value: verificationLevelLabel(task.verificationLevel) },
            { label: '시도 횟수', value: `${task.attemptCount}번` },
            ...(task.goalTitle ? [{ label: '목표', value: task.goalTitle }] : []),
            ...(task.failureCode ? [{ label: '실패 코드', value: task.failureCode }] : []),
            { label: '업무 ID', value: task.id },
          ]}
        />
        <h4 className="result-heading">전달된 원본 데이터 (앞 500자)</h4>
        <pre className="pre-block">{task.payloadPreview}</pre>
      </TechnicalDetails>
    </DetailSheet>
  )
}
