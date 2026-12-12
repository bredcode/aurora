import { useDetailSelection } from '../admin/useDetailSelection'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import {
  auroraApi,
  type ApprovalSummary,
  type EntitySummary,
  type PlanGraphData,
  type PlanTaskSummary,
  type TaskSummary,
  type ThreadMessage,
} from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import {
  OPERATIONAL_TASK_STATUS_LABEL_KO,
  isOperationalStatus,
} from '../../domain/taskStatus'
import { formatTime } from '../agent/agentLabels'
import {
  CompactList,
  CompactRow,
  DetailSheet,
} from '../admin/ui'

type Busy = null | 'load' | 'input' | 'graph' | 'approve' | 'message'

function statusLabel(status: string): string {
  return isOperationalStatus(status) ? OPERATIONAL_TASK_STATUS_LABEL_KO[status] : status
}

function statusBadge(status: string): string {
  return `badge ${statusTone(status)}`
}

/** The badge class without the base `badge` word, for the compact row chip. */
function statusTone(status: string): string {
  switch (status) {
    case 'open':
      return 'badge--ok'
    case 'waiting_dependency':
    case 'waiting_approval':
    case 'submitted':
      return 'badge--wait'
    case 'blocked':
    case 'failed':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

function shortId(id: string): string {
  return id.slice(0, 8)
}

/**
 * `/planning` — the minimum admin surface for P4 (§7.1–§7.3, §12.1).
 *
 * It is a real RPC client, not a mock: free text becomes a PLAN task, the
 * registered DAG is read back with its wait states, and an approval can only be
 * granted for a task the server put in `waiting_approval`. Every refusal shows
 * the server's own message; nothing here writes a status directly.
 */
export function PlanningPage() {
  const [env] = useState(() => resolvePublicEnv())
  const client = useMemo(() => {
    if (!env.configured) return null
    try {
      return getSupabaseClient(env)
    } catch {
      return null
    }
  }, [env])

  const [session, setSession] = useState<Session | null>(null)
  const [entity, setEntity] = useState<EntitySummary | null>(null)
  const [identityNote, setIdentityNote] = useState<string | null>(null)

  const [plans, setPlans] = useState<PlanTaskSummary[]>([])
  const [plansNote, setPlansNote] = useState<string | null>(null)
  const [approvals, setApprovals] = useState<ApprovalSummary[]>([])
  const [approvalsNote, setApprovalsNote] = useState<string | null>(null)

  const [text, setText] = useState('')
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null)
  const [graph, setGraph] = useState<PlanGraphData | null>(null)
  const [graphNote, setGraphNote] = useState<string | null>(null)
  const [messages, setMessages] = useState<ThreadMessage[]>([])
  const [messageText, setMessageText] = useState('')
  const [replyTo, setReplyTo] = useState<string | null>(null)

  const [busy, setBusy] = useState<Busy>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [approvalNote, setApprovalNote] = useState('')
  const approvalDetail = useDetailSelection()
  const selectedApproval = approvals.find((approval) => approval.id === approvalDetail.selectedId) ?? null

  useEffect(() => {
    if (!client) return
    let active = true

    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active) setSession(data.session)
      })
      .catch(() => {
        if (active) setIdentityNote('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })

    const { data: subscription } = client.auth.onAuthStateChange((_event, next) => {
      if (active) setSession(next)
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [client])

  const loadLists = useCallback(async () => {
    if (!client) return

    const [planList, approvalList] = await Promise.all([
      auroraApi.listPlanTasks(client),
      auroraApi.listApprovals(client),
    ])

    if (planList.ok) {
      setPlans(planList.data?.plans ?? [])
      setPlansNote(null)
    } else {
      setPlans([])
      setPlansNote(planList.message)
    }

    if (approvalList.ok) {
      setApprovals(approvalList.data?.approvals ?? [])
      setApprovalsNote(null)
    } else {
      setApprovals([])
      setApprovalsNote(approvalList.message)
    }
  }, [client])

  const loadGraph = useCallback(
    async (rootTaskId: string) => {
      if (!client) return
      setBusy('graph')
      const result = await auroraApi.getPlanGraph(client, rootTaskId)
      if (result.ok && result.data) {
        setGraph(result.data)
        setGraphNote(null)
        setSelectedPlanId(rootTaskId)
        setReplyTo(null)
        setMessageText('')

        const threadId = result.data.root.threadId
        if (threadId) {
          const list = await auroraApi.listThreadMessages(client, threadId)
          setMessages(list.ok ? list.data?.messages ?? [] : [])
        } else {
          setMessages([])
        }
      } else {
        setGraph(null)
        setGraphNote(result.message)
      }
      setBusy(null)
    },
    [client],
  )

  useEffect(() => {
    if (!client || !session) {
      setEntity(null)
      setPlans([])
      setApprovals([])
      setGraph(null)
      return
    }

    let active = true

    async function load() {
      setBusy('load')
      setIdentityNote(null)

      const who = await auroraApi.whoami(client as NonNullable<typeof client>)
      if (!active) return

      if (!who.ok || !who.data?.entity) {
        setEntity(null)
        setIdentityNote(who.message || '연결된 엔티티를 확인하지 못했습니다.')
        setBusy(null)
        return
      }

      setEntity(who.data.entity)

      if (who.data.entity.role === 'admin') {
        await loadLists()
      }

      setBusy(null)
    }

    void load()

    return () => {
      active = false
    }
  }, [client, session, loadLists])

  // Preselect the newest plan so the DAG is visible without a click.
  useEffect(() => {
    if (plans.length === 0) return
    if (selectedPlanId && plans.some((plan) => plan.id === selectedPlanId)) return
    void loadGraph(plans[0].id)
  }, [plans, selectedPlanId, loadGraph])

  async function handleSubmitInput(event: FormEvent) {
    event.preventDefault()
    if (!client || text.trim() === '' || busy !== null) return

    setBusy('input')
    setNotice(null)
    setError(null)

    const result = await auroraApi.submitUserInput(client, {
      text: text.trim(),
      requestId: newRequestId(),
    })

    if (result.ok && result.data) {
      setText('')
      setNotice(
        `기획(PLAN) 업무를 만들었습니다: ${result.data.task.title} · 대화 ${shortId(result.data.thread.id)}`,
      )
      await loadLists()
      await loadGraph(result.data.task.id)
    } else {
      setError(result.message)
    }

    setBusy(null)
  }

  async function handleDecision(taskId: string, decision: 'approve' | 'reject') {
    if (!client || busy !== null) return

    setBusy('approve')
    setNotice(null)
    setError(null)

    const result = await auroraApi.decideApproval(client, {
      taskId,
      decision,
      note: approvalNote.trim() || null,
      requestId: newRequestId(),
    })

    if (result.ok && result.data) {
      setNotice(
        decision === 'approve'
          ? '승인했습니다. 업무가 완료(done)로 이동했습니다.'
          : '반려했습니다. 업무가 다시 열려 재작업할 수 있습니다.',
      )
      setApprovalNote('')
      await loadLists()
      if (selectedPlanId) await loadGraph(selectedPlanId)
    } else {
      setError(result.message)
    }

    setBusy(null)
  }

  async function handleSendMessage(event: FormEvent) {
    event.preventDefault()
    if (!client || !graph || messageText.trim() === '' || busy !== null) return

    setBusy('message')
    setNotice(null)
    setError(null)

    const result = await auroraApi.sendMessage(client, {
      threadId: graph.root.threadId,
      parentTaskId: graph.root.id,
      text: messageText.trim(),
      kind: replyTo ? 'correction' : 'message',
      revisionOf: replyTo,
      requestId: newRequestId(),
    })

    if (result.ok) {
      setMessageText('')
      setReplyTo(null)
      if (graph.root.threadId) {
        const list = await auroraApi.listThreadMessages(client, graph.root.threadId)
        setMessages(list.ok ? list.data?.messages ?? [] : [])
      }
      setNotice('메시지를 남겼습니다.')
    } else {
      setError(result.message)
    }

    setBusy(null)
  }

  const canUse = Boolean(client && session && entity?.role === 'admin')

  return (
    <>
      <section className="page-head" aria-labelledby="planning-title">
        <p className="page-eyebrow">도구 · 기획·검증</p>
        <h1 id="planning-title" className="page-title">
          자유 텍스트 하나로
          <br />
          계획·검증·승인까지.
        </h1>
        <p className="page-lead">
          관리자가 요청을 적으면 서버가 대화(thread)와 기획(PLAN) 업무를 만들고, 기획 에이전트가
          <strong> DAG(선행 관계)</strong>로 하위 업무를 등록합니다. 중요 업무는 작성자와 다른
          에이전트의 <strong>독립 검증</strong>을 거치고, 위험도가 높으면 <strong>관리자 승인</strong>
          까지 가야 완료됩니다. 이 화면은 모두 실제 <span className="code-inline">v1_*</span> RPC를
          호출하며 상태를 직접 쓰지 않습니다.
        </p>
        <div className="btn-row">
          <Link className="btn" to="/agent">
            AI 워커 화면
          </Link>
          <Link className="btn" to="/apps">
            앱·바인딩
          </Link>
        </div>
      </section>

      {!env.configured ? (
        <p className="notice notice--warn">
          {env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing}
        </p>
      ) : null}

      {identityNote ? <p className="notice notice--warn">{identityNote}</p> : null}

      {client && session && entity && entity.role !== 'admin' ? (
        <p className="notice">
          현재 역할은 <strong>{entity.role}</strong>입니다. 기획 입력·승인은 관리자만 할 수 있고,
          에이전트는 <Link to="/agent">/agent</Link>에서 배정된 검증·실행 업무를 처리합니다.
        </p>
      ) : null}

      {notice ? <p className="notice notice--ok">{notice}</p> : null}
      {error ? <p className="notice notice--warn">{error}</p> : null}

      <section className="card" aria-labelledby="intake-title">
        <div className="card-head">
          <h2 className="card-title" id="intake-title">
            새 요청 접수
          </h2>
          <span className="badge badge--wait">v1_submit_user_input</span>
        </div>
        <p className="card-text">
          입력 문법을 강제하지 않습니다. 의미 해석이 필요한 요청은 기획 업무로 넘어가고, 서버는
          명시적인 기존 업무의 중지·검수 같은 버튼 동작만 직접 실행합니다.
        </p>
        <form className="form" onSubmit={handleSubmitInput} noValidate>
          <div className="field">
            <label className="label" htmlFor="planning-request">
              요청 내용<span className="req" aria-hidden="true">*</span>
            </label>
            <textarea
              id="planning-request"
              name="requestText"
              className="textarea"
              rows={4}
              maxLength={4000}
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-describedby="planning-request-help"
            />
            <p className="help" id="planning-request-help">
              4000자까지. 예: “새로운 무료 웹서비스로 수익 기회를 조사해서 후보 5개와 무료 정책을
              정리해 줘.”
            </p>
          </div>
          <div className="btn-row">
            <button
              type="submit"
              className="btn btn--primary"
              disabled={!canUse || text.trim() === '' || busy !== null}
            >
              {busy === 'input' ? '접수 중…' : '접수하고 기획 업무 만들기'}
            </button>
          </div>
        </form>
      </section>

      <div className="grid grid-2">
        <section className="card" aria-labelledby="plans-title">
          <div className="card-head">
            <h2 className="card-title" id="plans-title">
              기획(PLAN) 업무
            </h2>
            <span className="badge badge--muted">{plans.length}건</span>
          </div>
          {plansNote ? <p className="notice notice--warn">{plansNote}</p> : null}
          {plans.length === 0 ? (
            <p className="card-text">아직 접수된 요청이 없습니다.</p>
          ) : (
            <CompactList label="기획 업무 목록">
              {plans.map((plan) => (
                <CompactRow
                  key={plan.id}
                  title={plan.title}
                  status={{ label: statusLabel(plan.status), tone: statusTone(plan.status) }}
                  meta={[
                    shortId(plan.id),
                    `하위 ${plan.childCount}건 · 진행 ${plan.openChildCount}건 · 승인 대기 ${plan.waitingApprovalCount}건`,
                    formatTime(plan.createdAt),
                  ]}
                  open={selectedPlanId === plan.id}
                  onOpen={() => void loadGraph(plan.id)}
                />
              ))}
            </CompactList>
          )}
        </section>

        <section className="card" aria-labelledby="approvals-title">
          <div className="card-head">
            <h2 className="card-title" id="approvals-title">
              승인 대기
            </h2>
            <span className="badge badge--wait">{approvals.length}건</span>
          </div>
          <p className="card-text">
            레벨 4 또는 HIGH 위험 업무는 독립 검증을 통과해도 관리자 승인 없이는 완료되지 않습니다.
            승인은 요청 당시의 payload·결과 해시에 묶여, 그 뒤 내용이 바뀌면 서버가 거절합니다.
          </p>
          {approvalsNote ? <p className="notice notice--warn">{approvalsNote}</p> : null}
          {approvals.length === 0 ? (
            <p className="card-text">승인 대기 중인 업무가 없습니다.</p>
          ) : (
            <CompactList label="승인 대기 업무 목록">
              {approvals.map((approval) => (
                <CompactRow
                  key={approval.id}
                  title={approval.title}
                  status={{ label: statusLabel(approval.status), tone: statusTone(approval.status) }}
                  meta={[
                    `검증 레벨 ${approval.verificationLevel ?? 0} · 위험 ${approval.risk ?? 'LOW'}`,
                    `만료 ${approval.approvalExpiresAt ? formatTime(approval.approvalExpiresAt) : '미정'}`,
                  ]}
                  open={approvalDetail.selectedId === approval.id}
                  onOpen={approvalDetail.openFrom(approval.id)}
                />
              ))}
            </CompactList>
          )}
          {selectedApproval ? (
            <DetailSheet
              eyebrow="기획 승인 검토"
              title={selectedApproval.title}
              meta={`검증 레벨 ${selectedApproval.verificationLevel ?? 0} · 위험 ${selectedApproval.risk ?? 'LOW'} · 만료 ${
                selectedApproval.approvalExpiresAt ? formatTime(selectedApproval.approvalExpiresAt) : '미정'
              }`}
              badge={<span className={statusBadge(selectedApproval.status)}>{statusLabel(selectedApproval.status)}</span>}
              onClose={approvalDetail.close}
              returnFocusRef={approvalDetail.triggerRef}
              footer={
                <div className="approval-actions">
                  <button
                    type="button"
                    className="btn btn--primary btn--action"
                    disabled={busy !== null}
                    onClick={() => void handleDecision(selectedApproval.id, 'approve')}
                  >
                    {busy === 'approve' ? '처리 중…' : '승인'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--action"
                    disabled={busy !== null}
                    onClick={() => void handleDecision(selectedApproval.id, 'reject')}
                  >
                    반려
                  </button>
                </div>
              }
            >
              {error ? (
                <div className="notice notice--warn" role="alert">
                  {error}
                </div>
              ) : null}
              {selectedApproval.latestSummary ? <p className="card-text">{selectedApproval.latestSummary}</p> : null}
              <div className="field">
                <label className="label" htmlFor="approval-note">
                  승인·반려 메모
                </label>
                <input
                  id="approval-note"
                  name="approvalNote"
                  className="input"
                  type="text"
                  maxLength={2000}
                  value={approvalNote}
                  onChange={(event) => setApprovalNote(event.target.value)}
                />
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn--ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    // The graph renders in the page section, which a phone sheet
                    // covers — close the sheet so the result is actually visible.
                    void loadGraph(selectedApproval.rootTaskId ?? selectedApproval.id)
                    approvalDetail.close()
                  }}
                >
                  그래프 보기
                </button>
              </div>
              <p className="subtle-note">
                승인은 요청 당시의 payload·결과 해시에 묶입니다. 그 뒤 내용이 바뀌면 서버가 거절합니다.
              </p>
            </DetailSheet>
          ) : null}
        </section>
      </div>

      <section className="card" aria-labelledby="graph-title">
        <div className="card-head">
          <h2 className="card-title" id="graph-title">
            계획 그래프
          </h2>
          <span className="badge badge--muted">v1_get_plan_graph</span>
        </div>
        {graphNote ? <p className="notice notice--warn">{graphNote}</p> : null}
        {!graph ? (
          <p className="card-text">
            위에서 기획 업무를 고르면 하위 업무·선행 관계·검증/승인 상태를 서버에서 읽어옵니다.
          </p>
        ) : (
          <>
            <p className="card-text">
              <strong>{graph.root.title}</strong> ·{' '}
              <span className="code-inline">{shortId(graph.rootTaskId)}</span> · 업무 {graph.tasks.length}건
            </p>
            <ul className="task-list">
              {graph.tasks.map((task) => (
                <PlanTaskRow key={task.id} task={task} edges={graph.edges} />
              ))}
            </ul>
            {graph.edges.length > 0 ? (
              <p className="help">
                선행 관계: {graph.edges
                  .map((edge) => `${shortId(edge.from)} → ${shortId(edge.to)}`)
                  .join(' · ')}
              </p>
            ) : null}
            <p className="card-meta">
              상태 집계:{' '}
              {Object.entries(graph.counts)
                .map(([status, count]) => `${statusLabel(status)} ${count}`)
                .join(' · ') || '없음'}
            </p>
          </>
        )}
      </section>

      {graph && graph.root.threadId ? (
        <section className="card" aria-labelledby="thread-title">
          <div className="card-head">
            <h2 className="card-title" id="thread-title">
              대화 (thread)
            </h2>
            <span className="badge badge--wait">{messages.length}개 메시지</span>
          </div>
          {messages.length === 0 ? (
            <p className="card-text">아직 메시지가 없습니다.</p>
          ) : (
            <ul className="list">
              {messages.map((message) => (
                <li key={message.id}>
                  <strong>{message.authorName ?? '알 수 없음'}</strong>{' '}
                  <span className="code-inline">{message.kind}</span>{' '}
                  {message.text}
                  {message.revisionOf ? (
                    <span className="help"> · 정정 대상 {shortId(message.revisionOf)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <form className="form" onSubmit={handleSendMessage} noValidate>
            <div className="field">
              <label className="label" htmlFor="thread-message">
                메시지 남기기
              </label>
              <textarea
                id="thread-message"
                name="threadMessage"
                className="textarea"
                rows={3}
                maxLength={4000}
                value={messageText}
                onChange={(event) => setMessageText(event.target.value)}
              />
              <p className="help">
                {replyTo
                  ? `정정 대상 ${shortId(replyTo)}에 새 보고서로 연결됩니다. 원본은 수정되지 않습니다.`
                  : '업무 분할·권한·확인이 필요한 부분을 남깁니다.'}
              </p>
            </div>
            {replyTo ? (
              <div className="btn-row">
                <button type="button" className="btn" onClick={() => setReplyTo(null)}>
                  정정 취소
                </button>
              </div>
            ) : null}
            <div className="btn-row">
              <button
                type="submit"
                className="btn"
                disabled={messageText.trim() === '' || busy !== null}
              >
                {busy === 'message' ? '보내는 중…' : '메시지 보내기'}
              </button>
            </div>
          </form>
        </section>
      ) : null}
    </>
  )
}

function PlanTaskRow({ task, edges }: { task: TaskSummary; edges: { from: string; to: string }[] }) {
  const waitingOn = edges.filter((edge) => edge.to === task.id).map((edge) => shortId(edge.from))

  return (
    <li className="task-row">
      <p className="task-label">
        <span className="task-title">{task.title}</span>
        <span className={statusBadge(task.status)}>{statusLabel(task.status)}</span>
      </p>
      <p className="task-meta">
        <span className="code-inline">{task.kind}</span> · 깊이 {task.depth ?? 0} · 위험{' '}
        {task.risk ?? 'LOW'} · 검증 레벨 {task.verificationLevel ?? 0}
        {task.verificationRound ? ` (${task.verificationRound}라운드)` : ''} ·{' '}
        <span className="code-inline">{shortId(task.id)}</span>
        {waitingOn.length > 0 ? ` · 선행 ${waitingOn.join(', ')}` : ''}
        {task.verificationTargetTaskId
          ? ` · 검증 대상 ${shortId(task.verificationTargetTaskId)}`
          : ''}
        {task.verificationLevel !== undefined && task.verificationLevel >= 4
          ? ' · 승인 필요'
          : ''}
      </p>
    </li>
  )
}
