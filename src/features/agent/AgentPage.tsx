import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import { auroraApi, type BindingSummary, type EntitySummary, type TaskSummary } from '../../lib/auroraApi'
import { payloadFingerprint, requestIdFor } from '../../lib/requestId'
import { copyText } from '../../lib/clipboard'
import {
  ANONYMOUS_USER_ID,
  COMPLETION_OPTIONS,
  EMPTY_RESULT_DRAFT,
  UNASSIGNED_TASK_ID,
  clearDraft,
  clearDraftsForUser,
  loadDraft,
  saveDraft,
  type Completion,
  type DraftIdentity,
  type DraftLoadStatus,
  type ResultDraft,
} from './draftStorage'
import { BindingStatusCard } from './BindingStatusCard'
import { CollaborationCard } from './CollaborationCard'
import { FailureReportCard } from './FailureReportCard'
import { TaskPayloadCard } from './TaskPayloadCard'
import { ObservedAtField } from './ObservedAtField'
import { RepeatInstructionCard } from './RepeatInstructionCard'
import { PlanSubmitCard, clearPlanDraft } from './PlanSubmitCard'
import { TaskContextCard } from './TaskContextCard'
import {
  buildResultMarkdown,
  buildTaskBriefMarkdown,
  resultPayloadFromDraft,
  taskBriefFields,
} from './instructions'
import {
  EMPTY_FAILURE_DRAFT,
  failureDraftReady,
  partialOutcomeFromDraft,
  type FailureDraft,
} from './failureDraft'
import { formatTime } from './agentLabels'
import { payloadReviewEntries } from './taskPayload'

export interface AgentPageProps {
  /**
   * Draft scope override. In the app the Auth user id is used; the prop exists
   * for tests and for embedding the form in another account scope.
   */
  userId?: string
  /** Draft scope override for the task. Defaults to the selected task. */
  taskId?: string
}

const EMPTY_MESSAGE = '아직 저장된 임시 결과가 없습니다.'

/**
 * A26: merge the task this page just claimed into the visible list. The list
 * RPC caps at 50 rows (priority desc, created_at asc), so a freshly claimed
 * low-priority task can be missing from the very next refresh even though the
 * server lease is alive; without this merge '내 상태' fell back to 없음 and
 * submit/failure/heartbeat locked. The RPC now also force-includes the
 * caller's active lease, and this merge keeps the page correct on a deploy
 * where that migration is not applied yet. Server order is preserved.
 */
function mergeHeldTask(tasks: TaskSummary[], held: TaskSummary): TaskSummary[] {
  const rest = tasks.filter((task) => task.id !== held.id)
  return [...rest, held].sort(
    (a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt),
  )
}

type Busy =
  | null
  | 'whoami'
  | 'tasks'
  | 'claim'
  | 'submit'
  | 'create'
  | 'heartbeat'
  | 'checkpoint'
  | 'review'
  | 'cancel'
  | 'reclaim'
  | 'failure'
  | 'logout'

type ReviewDecision = 'done' | 'rework' | 'blocked' | 'reopen'

function messageForStatus(status: DraftLoadStatus): string {
  switch (status) {
    case 'loaded':
      return '이 계정·업무 범위에 저장된 임시 결과를 불러왔습니다(서버 제출 아님).'
    case 'corrupted':
      return '저장된 임시 결과가 손상되어 비웠습니다. 내용을 다시 입력해 주세요.'
    case 'unavailable':
      return '브라우저 저장소를 쓸 수 없습니다. 내용을 복사해 두세요.'
    default:
      return EMPTY_MESSAGE
  }
}

function formatRemaining(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  if (ms <= 0) return '만료됨'
  const totalMinutes = Math.ceil(ms / 60_000)
  if (totalMinutes < 60) return `${totalMinutes}분 남음`
  const hours = Math.floor(totalMinutes / 60)
  return `${hours}시간 ${totalMinutes % 60}분 남음`
}

function badgeClass(status: string): string {
  switch (status) {
    case 'open':
      return 'badge--ok'
    case 'claimed':
      return 'badge--wait'
    case 'submitted':
    case 'done':
      return 'badge--muted'
    case 'blocked':
    case 'cancelled':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'open':
      return '대기 (open)'
    case 'claimed':
      return '가져감 (claimed)'
    case 'submitted':
      return '제출됨 (submitted)'
    case 'done':
      return '완료 (done)'
    case 'blocked':
      return '차단 (blocked)'
    case 'cancelled':
      return '취소 (cancelled)'
    default:
      return status
  }
}

/**
 * `/agent` — the only page an external AI app needs (MASTER_SPEC.md §6, D-016).
 *
 * Wired to the real v1 RPCs: whoami → list tasks → claim → submit. Nothing on
 * this page claims success it did not receive from the server; when the session,
 * the public env or the migration is missing, the buttons stay disabled with the
 * reason visible. The result form keeps its browser-only draft, scoped per
 * account and task, so a half-typed report survives a reload without pretending
 * to be a submission.
 */
export function AgentPage({ userId, taskId }: AgentPageProps = {}) {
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
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  // A26: the task claimed by this page, kept apart from the capped list so a
  // refresh that truncates it away cannot blank the current-work slot.
  const [heldTask, setHeldTaskState] = useState<TaskSummary | null>(null)
  const heldTaskRef = useRef<TaskSummary | null>(null)
  function setHeldTask(task: TaskSummary | null) {
    heldTaskRef.current = task
    setHeldTaskState(task)
  }
  const [tasksNote, setTasksNote] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [smokeTitle, setSmokeTitle] = useState('')
  const [progressNote, setProgressNote] = useState('')
  const [nextStep, setNextStep] = useState('')
  const [reviewNote, setReviewNote] = useState('')
  const [leaseNow, setLeaseNow] = useState(() => Date.now())
  // One id per attempt: reused when the same content is retried, replaced when
  // the content changes (see src/lib/requestId.ts).
  const pendingRequest = useRef<{ key: string; id: string } | null>(null)

  const [draft, setDraft] = useState<ResultDraft>(EMPTY_RESULT_DRAFT)
  const [draftMessage, setDraftMessage] = useState(EMPTY_MESSAGE)

  // P3: the lease token lives only in memory. It is never rendered or copied —
  // the page shows "있음/없음" instead (§6.2, §12.2).
  const [lease, setLease] = useState<{ taskId: string; token: string; userId: string | null } | null>(null)
  // A26 R1: identity-scoped caches (held task, selection, lease, restore
  // guards) belong to one Auth user. A session for a different user — even
  // delivered without an intervening null — must drop them, and async
  // responses started under the old identity must not write them back.
  const sessionUserIdRef = useRef<string | null>(null)
  const identityGenerationRef = useRef(0)
  const [bindings, setBindings] = useState<BindingSummary[]>([])
  const [bindingsNote, setBindingsNote] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'fields' | 'json'>('fields')
  const [copiedKey, setCopiedKey] = useState<'instructions' | 'short' | 'result' | 'task' | 'json' | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [failure, setFailure] = useState<FailureDraft>(EMPTY_FAILURE_DRAFT)
  const [failureMessage, setFailureMessage] = useState<string | null>(null)
  const restoredLeaseFor = useRef<string | null>(null)
  // Auto-restore is a first-load action only: a claim made by this page must not
  // be mistaken for a reload and re-announced.
  const autoRestoreChecked = useRef(false)

  const draftUserId = userId ?? session?.user.id ?? ANONYMOUS_USER_ID
  const draftTaskId = taskId ?? selectedId ?? UNASSIGNED_TASK_ID
  const identity = useMemo<DraftIdentity>(
    () => ({ userId: draftUserId, taskId: draftTaskId }),
    [draftUserId, draftTaskId],
  )

  const selectedTask = useMemo(
    () =>
      tasks.find((task) => task.id === selectedId) ??
      (heldTask?.id === selectedId ? heldTask : null),
    [tasks, selectedId, heldTask],
  )

  useEffect(() => {
    const result = loadDraft(identity)
    setDraft(result.draft)
    setDraftMessage(messageForStatus(result.status))
  }, [identity])

  // A lease countdown is a UI hint only; the server decides expiry on each call.
  useEffect(() => {
    const timer = window.setInterval(() => setLeaseNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  // §12.2: a reload restores the existing lease instead of claiming a new one.
  // `v1_claim_task` answers a re-entry with the same lease and its token, so the
  // failure form keeps working after a refresh.
  useEffect(() => {
    if (autoRestoreChecked.current) return
    if (!client || !entity || tasks.length === 0) return

    autoRestoreChecked.current = true

    const mine = tasks.find(
      (task) =>
        task.status === 'claimed' &&
        task.claimedBy === entity.id &&
        task.lockedUntil !== null &&
        Date.parse(task.lockedUntil) > Date.now(),
    )

    if (!mine) return
    if (selectedId !== null && selectedId !== mine.id) return
    if (restoredLeaseFor.current === mine.id) return

    restoredLeaseFor.current = mine.id
    void restoreLease(mine)
    // restoreLease only reads client + reads taken from `mine`; re-running on
    // every task refresh would only repeat the guard above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, entity, tasks, selectedId])

  function resetIdentityScopedState() {
    identityGenerationRef.current += 1
    setHeldTask(null)
    setSelectedId(null)
    setLease(null)
    setEntity(null)
    setTasks([])
    setBindings([])
    restoredLeaseFor.current = null
    autoRestoreChecked.current = false
    pendingRequest.current = null
  }

  function applySession(nextSession: Session | null) {
    const nextUserId = nextSession?.user.id ?? null
    if (sessionUserIdRef.current !== nextUserId) {
      // Account switch (including non-null -> different non-null) or sign-out:
      // nothing cached for the previous account may stay on screen.
      sessionUserIdRef.current = nextUserId
      resetIdentityScopedState()
    }
    setSession(nextSession)
  }

  // Session: read once, then follow sign-in/sign-out and expiry.
  useEffect(() => {
    if (!client) return
    let active = true
    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active) applySession(data.session)
      })
      .catch(() => {
        if (active) setIdentityNote('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })

    const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (active) applySession(nextSession)
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
    // applySession only reads refs and setState; re-subscribing per render
    // would drop auth events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  // Identity and queue: everything the page shows about the server comes from
  // these two calls, so a missing migration or entity is visible, not guessed.
  useEffect(() => {
    if (!client || !session) {
      setEntity(null)
      setHeldTask(null)
      setTasks([])
      setTasksNote(null)
      return
    }

    let active = true

    async function load() {
      setBusy('whoami')
      setIdentityNote(null)

      const who = await auroraApi.whoami(client as NonNullable<typeof client>)
      if (!active) return

      if (!who.ok || !who.data?.entity) {
        setEntity(null)
        setIdentityNote(who.message || '연결된 엔티티를 확인하지 못했습니다.')
        setTasks([])
        setBusy(null)
        return
      }

      setEntity(who.data.entity)

      const list = await auroraApi.listAgentTasks(client as NonNullable<typeof client>)
      if (!active) return

      if (list.ok) {
        const reconciled = await reconcileHeldTask(list.data?.tasks ?? [])
        if (!active || reconciled === null) return
        setTasks(reconciled)
        setTasksNote(null)
      } else {
        setTasks([])
        setTasksNote(list.message)
      }

      const bindingList = await auroraApi.listMyBindings(client as NonNullable<typeof client>)
      if (!active) return

      if (bindingList.ok) {
        setBindings(bindingList.data?.bindings ?? [])
        setBindingsNote(null)
      } else {
        setBindings([])
        setBindingsNote(bindingList.message)
      }
      setBusy(null)
    }

    void load()

    return () => {
      active = false
    }
    // reconcileHeldTask reads refs/client only; identity changes re-run via session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, session])

  /**
   * A26 R1: a held task missing from the capped list is not automatically a
   * truncation victim — it may have been restricted, reclaimed, cancelled or
   * reassigned, in which case keeping the cached title/payload on screen
   * outlives the permission that delivered it. Ask the server for the
   * claimed-only list (same visibility/restricted filters; with the A26
   * migration the caller's active lease is force-included there): if the
   * held task is confirmed claimed, merge the server copy; if that list is
   * below the 50-row cap and still lacks it, the lease/permission is gone,
   * so drop the cache, selection and lease. A capped or failed confirmation
   * cannot distinguish truncation from revocation, so the cache is kept
   * rather than blanking a live lease. Returns null when the identity
   * changed mid-flight and the caller must not write state.
   */
  async function reconcileHeldTask(listed: TaskSummary[]): Promise<TaskSummary[] | null> {
    if (!client) return listed
    const generation = identityGenerationRef.current
    const held = heldTaskRef.current
    if (!held) return listed
    const fresh = listed.find((task) => task.id === held.id)
    if (fresh) {
      // The server copy wins: status/lease fields stay authoritative.
      setHeldTask(fresh)
      return listed
    }
    if (held.status !== 'claimed') {
      setHeldTask(null)
      return listed
    }
    const confirmation = await auroraApi.listAgentTasks(client, 'claimed')
    if (generation !== identityGenerationRef.current) return null
    if (confirmation.ok) {
      const claimed = confirmation.data?.tasks ?? []
      const confirmed = claimed.find((task) => task.id === held.id)
      if (confirmed) {
        setHeldTask(confirmed)
        return mergeHeldTask(listed, confirmed)
      }
      if (claimed.length < 50) {
        setHeldTask(null)
        setSelectedId((prev) => (prev === held.id ? null : prev))
        setLease((prev) => (prev?.taskId === held.id ? null : prev))
        if (restoredLeaseFor.current === held.id) restoredLeaseFor.current = null
        return listed
      }
    }
    return mergeHeldTask(listed, held)
  }

  async function refreshTasks() {
    if (!client) return
    const generation = identityGenerationRef.current
    const list = await auroraApi.listAgentTasks(client)
    if (generation !== identityGenerationRef.current) return
    if (list.ok) {
      const reconciled = await reconcileHeldTask(list.data?.tasks ?? [])
      if (reconciled === null || generation !== identityGenerationRef.current) return
      setTasks(reconciled)
      setTasksNote(null)
    } else {
      setTasksNote(list.message)
    }
  }

  async function refreshBindings() {
    if (!client) return
    const generation = identityGenerationRef.current
    const list = await auroraApi.listMyBindings(client)
    if (generation !== identityGenerationRef.current) return
    if (list.ok) {
      setBindings(list.data?.bindings ?? [])
      setBindingsNote(null)
    } else {
      setBindingsNote(list.message)
    }
  }

  function update<K extends keyof ResultDraft>(key: K, value: ResultDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saveDraft(identity, draft) === 'saved') {
      setDraftMessage('이 계정·업무 범위에 브라우저 임시 저장했습니다. 서버 제출은 아닙니다.')
    } else {
      setDraftMessage('브라우저 저장소를 쓸 수 없습니다. 내용을 복사해 두세요.')
    }
  }

  function handleEndSession() {
    clearDraft(identity)
    clearPlanDraft(identity)
    setDraft(EMPTY_RESULT_DRAFT)
    setSmokeTitle('')
    setDraftMessage('이 계정·업무의 로컬 임시 결과를 지웠습니다(로컬). 서버 임대는 그대로 남아 있습니다.')
  }

  async function claimTask(target: TaskSummary | null) {
    if (!client) return
    setBusy('claim')
    setActionError(null)
    setActionMessage(null)

    const generation = identityGenerationRef.current
    const key = `claim:${target?.id ?? 'next'}`
    const id = takeRequestId(key)
    const result = target ? await auroraApi.claimTask(client, target.id, { requestId: id })
      : await auroraApi.claimNextTask(client, id)
    if (generation !== identityGenerationRef.current) return
    // Keep the same request ID when transport outcome is unknown.
    if (!['NETWORK_ERROR','RPC_ERROR','INVALID_RESPONSE','RETRY_LATER'].includes(result.code)) clearRequest(key)
    setBusy(null)

    if (result.ok && result.data?.task) {
      setSelectedId(result.data.task.id)
      const claimed = result.data.task
      setHeldTask(claimed)
      setTasks((prev) => mergeHeldTask(prev, claimed))
      const token = claimed.leaseToken ?? null
      setLease(token ? { taskId: result.data.task.id, token, userId: sessionUserIdRef.current } : null)
      setActionMessage(
        result.data.reconnected
          ? '이미 가져간 업무입니다. 같은 임대를 이어서 씁니다.'
          : `업무를 가져왔습니다. 임대 만료 ${formatTime(result.data.leaseExpiresAt)} (KST).`,
      )
      await refreshTasks()
      return
    }

    // An existing lease is not a failure to hide: point the page at that task.
    if (result.code === 'ACTIVE_LEASE_EXISTS' && result.data?.task) {
      setSelectedId(result.data.task.id)
      const held = result.data.task
      setHeldTask(held)
      setTasks((prev) => mergeHeldTask(prev, held))
    } else if (result.data?.task) {
      setSelectedId(result.data.task.id)
    }
    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleClaimSelected() {
    if (!selectedTask) return
    await claimTask(selectedTask)
  }

  async function handleClaimNext() {
    await claimTask(null)
  }

  async function handleSubmit() {
    if (!client || !entity || !selectedTask || selectedTask.kind === 'PLAN' || selectedTask.kind === 'VERIFY') return

    const summary = draft.title.trim()
    const resultPayload = {
      schema: 'aurora.agent-result.v1',
      body: draft.body,
      sourceUrl: draft.sourceUrl.trim() || null,
      observedAt: draft.observedAt || null,
      unknowns: draft.unknowns.trim() || null,
      completion: draft.completion,
    }
    // Same task + same content → same request id, so a retry after a timeout
    // can never create a second report. Editing the report makes a new attempt.
    const key = `submit:${selectedTask.id}:${payloadFingerprint({ summary, result: resultPayload })}`
    const requestId = takeRequestId(key)

    setBusy('submit')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.submitTaskResult(client, {
      taskId: selectedTask.id,
      summary,
      result: resultPayload,
      requestId,
    })

    setBusy(null)

    if (result.ok && result.data) {
      clearRequest(key)
      setLease(null)
      setHeldTask(null)
      clearDraft(identity)
      setDraft(EMPTY_RESULT_DRAFT)
      setDraftMessage('서버에 제출했습니다. 같은 업무는 다시 제출되지 않습니다.')
      setActionMessage(
        result.replayed
          ? `이미 처리된 제출입니다. 같은 request_id로 다시 보내 보고서 ${result.data.reportId}를 그대로 받았습니다.`
          : `결과를 제출했습니다. 보고서 ${result.data.reportId} · 업무 상태 ${result.data.taskStatus}.`,
      )
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleCreateSmoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!client) return
    setBusy('create')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.createSmokeTask(client, smokeTitle)
    setBusy(null)

    if (result.ok && result.data?.task) {
      setSmokeTitle('')
      setSelectedId(result.data.task.id)
      setActionMessage(`테스트 업무를 만들었습니다. ${result.data.task.title} (${result.data.task.id}).`)
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
  }

  function takeRequestId(key: string): string {
    const next = requestIdFor(pendingRequest.current, key)
    pendingRequest.current = next
    return next.id
  }

  function clearRequest(key: string) {
    if (pendingRequest.current?.key === key) pendingRequest.current = null
  }

  async function handleHeartbeat(saveCheckpoint: boolean) {
    if (!client || !selectedTask) return

    const note = progressNote.trim()
    const next = nextStep.trim()
    const key = `${saveCheckpoint ? 'checkpoint' : 'heartbeat'}:${selectedTask.id}:${payloadFingerprint({
      note,
      next,
    })}`

    setBusy(saveCheckpoint ? 'checkpoint' : 'heartbeat')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.heartbeatLease(client, {
      taskId: selectedTask.id,
      progressNote: note || null,
      nextStep: next || null,
      checkpoint: saveCheckpoint
        ? {
            note: note || null,
            nextStep: next || null,
            meta: { savedAt: new Date().toISOString(), savedBy: entity?.name ?? null },
          }
        : null,
      requestId: takeRequestId(key),
    })

    setBusy(null)

    if (result.ok && result.data) {
      clearRequest(key)
      if (result.data.task) {
        const touched = result.data.task
        setHeldTask(touched)
        setTasks((prev) => mergeHeldTask(prev, touched))
      }
      setLeaseNow(Date.now())
      setActionMessage(
        saveCheckpoint
          ? `체크포인트를 저장하고 임대를 ${formatTime(result.data.leaseExpiresAt)}(KST)까지 연장했습니다. 하트비트 ${result.data.heartbeatCount}회.`
          : `임대를 ${formatTime(result.data.leaseExpiresAt)}(KST)까지 연장했습니다. 하트비트 ${result.data.heartbeatCount}회.`,
      )
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleReview(decision: ReviewDecision) {
    if (!client || !selectedTask) return

    const key = `review:${selectedTask.id}:${decision}:${payloadFingerprint(reviewNote.trim())}`
    setBusy('review')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.reviewTask(client, {
      taskId: selectedTask.id,
      decision,
      note: reviewNote.trim() || null,
      requestId: takeRequestId(key),
    })

    setBusy(null)

    if (result.ok && result.data) {
      clearRequest(key)
      setLease(null)
      setHeldTask(null)
      setReviewNote('')
      setActionMessage(
        `${result.message} ${result.data.fromStatus} → ${result.data.toStatus}.`,
      )
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleCancel() {
    if (!client || !selectedTask) return

    const reason = reviewNote.trim()
    const key = `cancel:${selectedTask.id}:${payloadFingerprint(reason)}`
    setBusy('cancel')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.cancelTask(client, {
      taskId: selectedTask.id,
      reason: reason || null,
      requestId: takeRequestId(key),
    })

    setBusy(null)

    if (result.ok) {
      clearRequest(key)
      setLease(null)
      setHeldTask(null)
      setReviewNote('')
      setActionMessage(`${result.message} 취소한 업무는 다시 열 수 없습니다.`)
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleReclaim() {
    if (!client) return

    // Reclaim is naturally idempotent (already-open work no longer matches); a
    // per-click id keeps a failed attempt from replaying an old answer.
    const key = `reclaim:${Date.now()}`
    setBusy('reclaim')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.reclaimExpiredLeases(client, {
      limit: 50,
      requestId: takeRequestId(key),
    })

    setBusy(null)

    if (result.ok && result.data) {
      clearRequest(key)
      setActionMessage(
        result.data.reclaimed === 0
          ? '회수할 만료 임대가 없습니다.'
          : `만료 임대 ${result.data.reclaimed}건을 open으로 회수했습니다.`,
      )
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
  }

  async function restoreLease(task: TaskSummary) {
    if (!client) return

    const generation = identityGenerationRef.current
    const key = `restore:${task.id}:${task.version}`
    const result = await auroraApi.claimTask(client, task.id, { requestId: takeRequestId(key) })
    if (generation !== identityGenerationRef.current) return
    clearRequest(key)

    if (result.ok && result.data?.task) {
      const restored = result.data.task
      const token = restored.leaseToken ?? null
      setHeldTask(restored)
      setTasks((prev) => mergeHeldTask(prev, restored))
      setSelectedId(restored.id)
      setLease(token ? { taskId: restored.id, token, userId: sessionUserIdRef.current } : null)
      setActionMessage(
        `새로고침 전 임대를 복원했습니다. 임대 만료 ${formatTime(result.data.leaseExpiresAt)} (KST).`,
      )
      await refreshTasks()
    }
  }

  function updateFailure<K extends keyof FailureDraft>(key: K, value: FailureDraft[K]) {
    setFailure((prev) => ({ ...prev, [key]: value }))
  }

  async function handleReportFailure() {
    if (!client || !selectedTask) return

    const partialOutcome = partialOutcomeFromDraft(failure)
    const key = `failure:${selectedTask.id}:${failure.failureCode}:${payloadFingerprint({
      reason: failure.reason.trim(),
      partialOutcome,
      bindingId: failure.bindingId,
    })}`

    setBusy('failure')
    setActionError(null)
    setActionMessage(null)
    setFailureMessage(null)

    const result = await auroraApi.reportTaskFailure(client, {
      taskId: selectedTask.id,
      leaseToken,
      failureCode: failure.failureCode,
      reason: failure.reason.trim(),
      partialOutcome,
      requestId: takeRequestId(key),
      bindingId: failure.bindingId || null,
    })

    setBusy(null)

    if (result.ok && result.data) {
      clearRequest(key)
      setLease(null)
      setHeldTask(null)
      setFailure(EMPTY_FAILURE_DRAFT)
      setFailureMessage(
        result.replayed
          ? `이미 보고된 실패입니다. 같은 request_id로 보고서 ${result.data.reportId}를 그대로 받았습니다.`
          : `${result.message} ${result.data.fromStatus} → ${result.data.toStatus} · 보고서 ${result.data.reportId} · 시도 ${result.data.attemptCount}/${result.data.retryLimit + 1}.`,
      )
      await refreshTasks()
      await refreshBindings()
      return
    }

    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleCopy(key: 'instructions' | 'short' | 'result' | 'task' | 'json', text: string) {
    const outcome = await copyText(text)
    setCopyError(
      outcome === 'copied'
        ? null
        : '복사하지 못했습니다. 화면의 텍스트를 직접 선택해 복사하세요(브라우저가 클립보드를 막은 경우).',
    )
    setCopiedKey(outcome === 'copied' ? key : null)
  }

  async function handleSignOut() {
    if (!client) return

    setBusy('logout')
    setActionError(null)
    setActionMessage(null)

    const removed = clearDraftsForUser(draftUserId === ANONYMOUS_USER_ID ? null : draftUserId)
    setLease(null)

    const signOut = client.auth.signOut
    if (typeof signOut !== 'function') {
      setBusy(null)
      setActionError('브라우저 세션을 끝내는 함수를 찾지 못했습니다. 새로고침 후 다시 시도하세요.')
      return
    }

    const { error } = await signOut.call(client.auth)
    setBusy(null)
    restoredLeaseFor.current = null
    autoRestoreChecked.current = false

    if (error) {
      setActionError(`로그아웃 요청이 실패했습니다: ${error.message}`)
      return
    }

    setActionMessage(`로그아웃했습니다. 이 계정의 브라우저 임시 결과 ${removed}건을 지웠습니다.`)
  }

  const role = entity?.role ?? null
  const canWork = role === 'admin' || role === 'agent'
  const selectedIsOpen = selectedTask?.status === 'open' && canWork
  const selectedIsMineToSubmit =
    canWork &&
    selectedTask?.status === 'claimed' &&
    (role === 'admin' || selectedTask.claimedBy === entity?.id)
  // The token is bound to the selected task; picking another task hides it.
  const leaseToken =
    selectedTask && lease?.taskId === selectedTask.id && lease.userId === (session?.user.id ?? null)
      ? lease.token
      : null
  const taskFields = taskBriefFields(selectedTask?.payload, selectedTask?.objective)
  const jsonPreview = JSON.stringify(resultPayloadFromDraft(draft), null, 2)

  const leaseDeadline = selectedTask?.lockedUntil ? Date.parse(selectedTask.lockedUntil) : null
  const leaseExpired =
    selectedTask?.status === 'claimed' &&
    leaseDeadline !== null &&
    Number.isFinite(leaseDeadline) &&
    leaseDeadline <= leaseNow
  const leaseRemaining =
    leaseDeadline !== null && Number.isFinite(leaseDeadline)
      ? formatRemaining(leaseDeadline - leaseNow)
      : null
  const pendingSubmitId =
    pendingRequest.current && pendingRequest.current.key.startsWith(`submit:${selectedTask?.id ?? ''}:`)
      ? pendingRequest.current.id
      : null

  const envNote = env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing

  let serverReason: string | null = null
  if (!env.configured) {
    serverReason = `Supabase 공개 설정이 없어 서버 작업이 비활성입니다. ${envNote}`
  } else if (!session) {
    serverReason = '로그인이 필요합니다. /login 에서 관리자·에이전트 계정으로 로그인하세요.'
  } else if (identityNote) {
    serverReason = identityNote
  } else if (!entity) {
    serverReason = '연결된 엔티티를 확인하는 중입니다.'
  } else if (!canWork) {
    serverReason = `역할 ${role} 은(는) 업무를 가져오거나 제출할 수 없습니다.`
  }

  const failureReady = failureDraftReady(failure)
  const canReportFailure =
    !serverReason &&
    !!selectedIsMineToSubmit &&
    failureReady &&
    busy === null &&
    (role === 'admin' || !!leaseToken)

  const pendingFailureId =
    pendingRequest.current && pendingRequest.current.key.startsWith(`failure:${selectedTask?.id ?? ''}:`)
      ? pendingRequest.current.id
      : null

  const failureReasonText =
    serverReason ??
    (!selectedTask
      ? '실패를 보고할 업무를 목록에서 고르세요.'
      : selectedTask.status !== 'claimed'
        ? '가져온(claimed) 상태의 업무만 실패를 보고할 수 있습니다.'
        : !(role === 'admin' || selectedTask.claimedBy === entity?.id)
          ? '본인이 가져간 업무만 실패를 보고할 수 있습니다.'
          : !failure.failureCode
            ? '실패 코드를 고르세요.'
            : failure.reason.trim() === ''
              ? '실패 사유를 적으세요.'
              : '보고하면 서버가 코드에 따라 상태를 정하고 보고서 1건과 감사 event를 남깁니다.')

  const claimReason =
    serverReason ??
    (selectedTask
      ? selectedTask.status === 'open'
        ? '선택한 업무를 원자적으로 가져옵니다(이미 가져간 업무면 거절됩니다).'
        : 'open 상태의 업무만 가져올 수 있습니다. 아래에서 다른 업무를 고르세요.'
      : '가져올 업무를 아래 목록에서 고르세요.')

  const submitReason =
    serverReason ??
    (!selectedTask
      ? '먼저 업무를 가져오세요.'
      : selectedTask.status === 'claimed'
        ? role === 'admin' || selectedTask.claimedBy === entity?.id
          ? leaseExpired
            ? '임대가 만료되었습니다. 관리자가 회수하거나 다시 가져온 뒤 제출하세요.'
            : '제출하면 보고서 1건이 생성되고 업무는 submitted로 바뀝니다.'
          : '본인이 가져간 업무만 제출할 수 있습니다.'
        : 'claimed 상태의 업무만 제출할 수 있습니다.')

  const canSubmit =
    !serverReason &&
    !!selectedIsMineToSubmit &&
    !leaseExpired &&
    draft.title.trim() !== '' &&
    draft.body.trim() !== '' &&
    busy !== 'submit'

  const canTouchLease = !serverReason && !!selectedTask && !!selectedIsMineToSubmit && !leaseExpired
  const canReview = !serverReason && role === 'admin' && selectedTask?.status === 'submitted'
  const canCancel =
    !serverReason &&
    role === 'admin' &&
    !!selectedTask &&
    ['open', 'claimed', 'submitted', 'blocked'].includes(selectedTask.status)
  const canReclaim = !serverReason && role === 'admin'
  const canReopen = !serverReason && role === 'admin' && selectedTask?.status === 'blocked'

  const reviewReason =
    serverReason ??
    (!selectedTask
      ? '검수할 업무를 목록에서 고르세요.'
      : selectedTask.status === 'submitted'
        ? 'submitted 업무를 완료·재작업·차단 중 하나로 정합니다. 재작업으로 되돌리면 다음 실행자가 다시 가져갑니다.'
        : selectedTask.status === 'blocked'
          ? '차단된 업무는 다시 열 수 있습니다.'
          : selectedTask.status === 'done' || selectedTask.status === 'cancelled'
            ? '끝난 업무는 상태를 바꿀 수 없습니다.'
            : 'submitted 업무만 완료·재작업·차단할 수 있고, 끝나지 않은 업무는 취소할 수 있습니다.')

  const leaseReason =
    serverReason ??
    (!selectedTask
      ? '먼저 업무를 가져오세요.'
      : selectedTask.status !== 'claimed'
        ? 'claimed 상태의 업무만 임대를 연장할 수 있습니다.'
        : !(role === 'admin' || selectedTask.claimedBy === entity?.id)
          ? '본인이 가져간 업무만 임대를 연장할 수 있습니다.'
          : leaseExpired
            ? '임대가 만료되었습니다. 관리자 회수나 다시 가져오기 후 이어서 하세요.'
            : '하트비트는 서버 시각으로 임대를 연장하고 진행 요약을 events에 남깁니다. 임대 최대 시간은 서버 정책을 따릅니다.')

  const listBadge = tasksNote ? '목록 오류' : tasks.length > 0 ? `${tasks.length}건` : '없음'

  return (
    <>
      <section className="page-head" aria-labelledby="agent-title">
        <p className="page-eyebrow">AI 워커 · /agent</p>
        <h1 id="agent-title" className="page-title">
          작업 가져오기와 결과 제출
        </h1>
        <p className="page-lead">
          외부 AI 앱이 자체 예약으로 접속해 쓰는 최소 페이지입니다. 텍스트 입력과 버튼만으로 동작하며,
          JSON을 다루지 못하는 앱도 같은 흐름을 쓸 수 있습니다. 화면의 모든 상태는 서버 RPC 응답을
          그대로 옮긴 것입니다.
        </p>

        {!env.configured ? (
          <p className="notice notice--warn">{envNote}</p>
        ) : session ? (
          <p className={identityNote ? 'notice notice--warn' : 'notice notice--ok'}>
            {identityNote
              ? identityNote
              : entity
                ? `Supabase Auth 세션 확인 · 엔티티 ${entity.name} (${entity.role})`
                : 'Supabase Auth 세션 확인 · 엔티티 조회 중'}
          </p>
        ) : (
          <p className="notice notice--warn">
            로그인 전입니다. <Link to="/login">/login</Link>에서 로그인하면 업무 목록·가져오기·결과
            제출이 열립니다.
          </p>
        )}
      </section>

      <div className="grid grid-2">
        <section className="card" aria-labelledby="status-title">
          <div className="card-head">
            <h2 className="card-title" id="status-title">
              내 상태
            </h2>
            <span className={`badge ${entity ? 'badge--ok' : 'badge--wait'}`}>
              {entity ? `역할 ${entity.role}` : '세션 미연결'}
            </span>
          </div>
          <dl className="dl">
            <dt>실행 신원</dt>
            <dd>{entity ? `${entity.name} (${entity.role})` : '미확인'}</dd>
            <dt>로그인 계정</dt>
            <dd>{session?.user.email ?? session?.user.id ?? '미인증'}</dd>
            <dt>현재 업무</dt>
            <dd>{selectedTask ? `${selectedTask.title} · ${statusLabel(selectedTask.status)}` : '없음'}</dd>
            <dt>업무 ID</dt>
            <dd>
              {selectedTask ? <span className="code-inline">{selectedTask.id}</span> : '없음'}
            </dd>
            <dt>임대 토큰</dt>
            <dd>
              {selectedTask
                ? leaseToken
                  ? '있음 (화면·복사문에 표시하지 않음)'
                  : '없음 — 작업 가져오기로 발급받습니다'
                : '없음'}
            </dd>
            <dt>임대 만료</dt>
            <dd>
              {selectedTask?.lockedUntil
                ? `${formatTime(selectedTask.lockedUntil)} (KST) · ${leaseRemaining ?? '—'}`
                : '없음'}
            </dd>
            <dt>하트비트</dt>
            <dd>
              {selectedTask?.lastHeartbeatAt
                ? `${formatTime(selectedTask.lastHeartbeatAt)} (KST) · ${selectedTask.heartbeatCount ?? 0}회`
                : '없음'}
            </dd>
            <dt>체크포인트</dt>
            <dd>{selectedTask?.hasCheckpoint ? '저장됨 (이어서 작업 가능)' : '없음'}</dd>
            <dt>다음 예약</dt>
            <dd>미확인 — 외부 AI 앱의 자체 예약은 이 화면에서 알 수 없습니다</dd>
          </dl>
          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleClaimSelected}
              disabled={!selectedIsOpen || busy !== null}
              aria-describedby="claim-reason"
            >
              {busy === 'claim' ? '가져오는 중…' : '작업 가져오기'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={handleClaimNext}
              disabled={!canWork || busy !== null || !!serverReason}
              aria-describedby="claim-reason"
            >
              다음 업무
            </button>
          </div>
          <p className="help" id="claim-reason">
            {claimReason}
          </p>
        </section>

        <section className="card" aria-labelledby="task-title">
          <div className="card-head">
            <h2 className="card-title" id="task-title">
              업무 목록
            </h2>
            <span className={`badge ${tasksNote ? 'badge--warn' : 'badge--muted'}`}>{listBadge}</span>
          </div>

          {tasksNote ? (
            <p className="error-text" role="alert">
              업무 목록을 읽지 못했습니다. {tasksNote}
            </p>
          ) : null}

          {!tasksNote && session && tasks.length === 0 ? (
            <p className="card-text">
              지금 볼 수 있는 업무가 없습니다. 관리자가 테스트 업무를 만들면 여기에 나타납니다.
            </p>
          ) : null}

          {!session && env.configured ? (
            <p className="card-text">
              <Link to="/login">로그인</Link>하면 이 계정에 보이는 업무가 나열됩니다.
            </p>
          ) : null}

          {tasks.length > 0 ? (
            <ul className="task-list">
              {tasks.map((task) => (
                <li key={task.id} className="task-row">
                  <label className="task-label" htmlFor={`task-${task.id}`}>
                    <input
                      id={`task-${task.id}`}
                      type="radio"
                      name="agent-task"
                      value={task.id}
                      checked={selectedId === task.id}
                      onChange={() => setSelectedId(task.id)}
                    />
                    <span className="task-title">{task.title}</span>
                    <span className={`badge ${badgeClass(task.status)}`}>{statusLabel(task.status)}</span>
                  </label>
                  <p className="task-meta">
                    {task.kind} · 우선순위 {task.priority} · ID <span className="code-inline">{task.id}</span>
                    {task.lockedUntil ? ` · 임대 ${formatTime(task.lockedUntil)}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}

          {selectedTask ? (
            <>
              <hr className="divider" />
              <dl className="dl">
                <dt>업무 제목</dt>
                <dd>{selectedTask.title}</dd>
                <dt>종류·상태</dt>
                <dd>
                  {selectedTask.kind} · {statusLabel(selectedTask.status)}
                </dd>
                <dt>목표</dt>
                <dd>{taskFields.objective ?? '미확인 — 실행 전 목표를 확인하세요'}</dd>
                <dt>필수 능력</dt>
                <dd>{selectedTask.requiredCapabilities?.join(' · ') || '별도 요구 없음'}</dd>
                <dt>위험도·검증 수준</dt>
                <dd>{selectedTask.risk ?? '미확인'} · {selectedTask.verificationLevel ?? '미확인'}</dd>
                <dt>제약</dt>
                <dd>{taskFields.constraints.length > 0 ? taskFields.constraints.join(' · ') : '없음'}</dd>
                <dt>제출 조건</dt>
                <dd>{taskFields.acceptance.length > 0 ? taskFields.acceptance.join(' · ') : '없음'}</dd>
                <dt>허용 행동 제안 (서버 승인 정책 우선)</dt>
                <dd>{taskFields.allowedActions.join(' · ') || '없음'}</dd>
                <dt>payload</dt>
                <dd>
                  {Object.keys(selectedTask.payload ?? {}).length === 0 ? (
                    '{}'
                  ) : (
                    <span>
                      키 {Object.keys(selectedTask.payload ?? {}).length}개 · 리뷰{' '}
                      {payloadReviewEntries(selectedTask.payload).length}건 — 아래 ‘업무 payload 원본’에서 전문을
                      확인·복사할 수 있습니다.
                    </span>
                  )}
                </dd>
              </dl>
              <TaskPayloadCard payload={selectedTask.payload} />
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => void handleCopy('task', buildTaskBriefMarkdown(selectedTask))}
                >
                  {copiedKey === 'task' ? '업무 Markdown 복사됨' : '업무 Markdown 복사'}
                </button>
              </div>
            </>
          ) : null}

          <p className="help">
            업무 패킷의 원본 필드는 MASTER_SPEC.md §6.2를 따릅니다. 임대 토큰은 화면·복사용 텍스트에
            넣지 않습니다.
          </p>
        </section>
      </div>

      {selectedTask && selectedTask.kind !== 'SMOKE' && selectedIsMineToSubmit && !leaseExpired ? (
        <TaskContextCard key={identity.userId + ':' + selectedTask.id} client={client} taskId={selectedTask.id} leaseToken={leaseToken} enabled={role === 'admin' || !!leaseToken} />
      ) : null}

      {actionError ? (
        <p className="notice notice--warn" role="alert">
          {actionError}
        </p>
      ) : null}
      {actionMessage ? (
        <p className="notice notice--ok" role="status" aria-live="polite">
          {actionMessage}
        </p>
      ) : null}
      {copyError ? (
        <p className="notice notice--warn" role="alert">
          {copyError}
        </p>
      ) : null}

      <RepeatInstructionCard
        onCopy={(key, text) => void handleCopy(key, text)}
        copiedKey={copiedKey === 'instructions' || copiedKey === 'short' ? copiedKey : null}
      />

      <BindingStatusCard bindings={bindings} note={bindingsNote} />

      <section className="card" aria-labelledby="lease-title">
        <div className="card-head">
          <h2 className="card-title" id="lease-title">
            임대·체크포인트
          </h2>
          <span
            className={`badge ${
              leaseExpired ? 'badge--warn' : selectedIsMineToSubmit ? 'badge--ok' : 'badge--muted'
            }`}
          >
            {leaseExpired ? '임대 만료' : selectedIsMineToSubmit ? '연장 가능' : '임대 없음'}
          </span>
        </div>
        <p className="card-text">
          긴 작업은 하트비트로 임대를 연장합니다. 체크포인트는 중간 결과와 다음 단계를 저장해, 임대가
          회수되어도 다음 실행자가 이어서 할 수 있게 합니다. 임대 연장·회수 판정은 서버 시각과 서버
          정책이 최종 결정합니다.
        </p>
        <dl className="dl">
          <dt>임대 만료</dt>
          <dd>
            {selectedTask?.lockedUntil
              ? `${formatTime(selectedTask.lockedUntil)} (KST) · ${leaseRemaining ?? '—'}`
              : '없음'}
          </dd>
          <dt>임대 시작</dt>
          <dd>{selectedTask?.leaseStartedAt ? `${formatTime(selectedTask.leaseStartedAt)} (KST)` : '—'}</dd>
          <dt>마지막 하트비트</dt>
          <dd>
            {selectedTask?.lastHeartbeatAt
              ? `${formatTime(selectedTask.lastHeartbeatAt)} (KST) · ${selectedTask.heartbeatCount ?? 0}회`
              : '없음'}
          </dd>
          <dt>체크포인트</dt>
          <dd>
            {selectedTask?.hasCheckpoint
              ? `저장됨${selectedTask.checkpointSavedAt ? ` · ${formatTime(selectedTask.checkpointSavedAt)}` : ''}`
              : '없음'}
          </dd>
        </dl>

        <div className="field">
          <label className="label" htmlFor="progress-note">
            진행 요약
          </label>
          <input
            id="progress-note"
            name="progressNote"
            className="input"
            type="text"
            maxLength={500}
            value={progressNote}
            onChange={(event) => setProgressNote(event.target.value)}
            aria-describedby="progress-note-help"
          />
          <p className="help" id="progress-note-help">
            실제로 확인한 것만 적습니다(예: “5건 중 2건 공식 사이트 확인”). 확인 없는 임의 진행률은 쓰지
            않습니다.
          </p>
        </div>

        <div className="field">
          <label className="label" htmlFor="next-step">
            다음 단계
          </label>
          <input
            id="next-step"
            name="nextStep"
            className="input"
            type="text"
            maxLength={500}
            value={nextStep}
            onChange={(event) => setNextStep(event.target.value)}
          />
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn"
            onClick={() => void handleHeartbeat(false)}
            disabled={!canTouchLease || busy !== null}
            aria-describedby="lease-reason"
          >
            {busy === 'heartbeat' ? '연장하는 중…' : '임대 연장 (하트비트)'}
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleHeartbeat(true)}
            disabled={
              !canTouchLease || busy !== null || (progressNote.trim() === '' && nextStep.trim() === '')
            }
            aria-describedby="lease-reason"
          >
            {busy === 'checkpoint' ? '저장하는 중…' : '체크포인트 저장'}
          </button>
        </div>
        <p className="help" id="lease-reason">
          {leaseReason}
        </p>
      </section>

      {selectedTask?.kind === 'PLAN' ? (
        <PlanSubmitCard key={identity.userId + ':' + identity.taskId} client={client} task={selectedTask} identity={identity}
          enabled={!serverReason && !!selectedIsMineToSubmit && !leaseExpired && busy === null}
          onSubmitted={async () => { setLease(null); await refreshTasks() }} />
      ) : selectedTask?.kind === 'VERIFY' ? (
        <section className="card"><h2 className="card-title">독립 검증 업무</h2><p className="help">아래 협업 카드의 검증 결과 제출을 사용하세요.</p></section>
      ) : (
      <section className="card" aria-labelledby="result-title">
        <div className="card-head">
          <h2 className="card-title" id="result-title">
            결과 제출
          </h2>
          <span className={`badge ${selectedIsMineToSubmit ? 'badge--ok' : 'badge--muted'}`}>
            {selectedIsMineToSubmit ? '서버 제출 가능' : '로컬 임시 저장'}
          </span>
        </div>
        <p className="card-meta">
          임시 저장 범위: 계정 <span className="code-inline">{identity.userId || ANONYMOUS_USER_ID}</span> · 업무{' '}
          <span className="code-inline">{identity.taskId || UNASSIGNED_TASK_ID}</span> (키{' '}
          <span className="code-inline">aurora:draft:*</span>). 다른 계정·업무의 임시 결과와 섞이지 않으며
          로그아웃 시 지웁니다.
        </p>

        <div className="btn-row" role="group" aria-label="결과 입력 방식">
          <button
            type="button"
            className={viewMode === 'fields' ? 'btn btn--primary' : 'btn'}
            aria-pressed={viewMode === 'fields'}
            onClick={() => setViewMode('fields')}
          >
            일반 필드 입력
          </button>
          <button
            type="button"
            className={viewMode === 'json' ? 'btn btn--primary' : 'btn'}
            aria-pressed={viewMode === 'json'}
            onClick={() => setViewMode('json')}
          >
            JSON/요약 미리보기
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void handleCopy('result', buildResultMarkdown(draft))}
          >
            {copiedKey === 'result' ? '결과 Markdown 복사됨' : '결과 Markdown 복사'}
          </button>
        </div>
        <p className="help">
          JSON을 다루지 못하는 외부 앱은 일반 필드 모드로 제출하면 됩니다. 두 모드는 같은 본문을 가리키며,
          Markdown 사본에는 임대 토큰이 들어가지 않습니다.
        </p>
        {leaseExpired ? (
          <p className="notice notice--warn" role="alert">
            임대가 만료되었습니다(서버 판정이 최종). 제출 버튼이 잠겨 있습니다. 관리자가 만료 임대를
            회수하거나, 다시 가져오기로 새 임대를 받은 뒤 제출하세요.
          </p>
        ) : null}

        <form className="form" onSubmit={handleSaveDraft} noValidate>
          {viewMode === 'fields' ? (
            <>
              <div className="field">
                <label className="label" htmlFor="result-title-input">
                  결과 제목<span className="req" aria-hidden="true">*</span>
                </label>
                <input
                  id="result-title-input"
                  name="resultTitle"
                  className="input"
                  type="text"
                  value={draft.title}
                  onChange={(e) => update('title', e.target.value)}
                  maxLength={200}
                  required
                  aria-describedby="result-title-help"
                />
                <p className="help" id="result-title-help">
                  한 줄 요약입니다. 이 값이 제출 요약(p_summary)이 됩니다. 출처가 없으면 “미확인”을 함께
                  적습니다.
                </p>
              </div>

              <div className="field">
                <label className="label" htmlFor="result-body">
                  결과 내용<span className="req" aria-hidden="true">*</span>
                </label>
                <textarea
                  id="result-body"
                  name="resultBody"
                  className="textarea"
                  value={draft.body}
                  onChange={(e) => update('body', e.target.value)}
                  required
                  aria-describedby="result-body-help"
                />
                <p className="help" id="result-body-help">
                  확인한 사실과 추론을 구분해 적습니다. 확실하지 않은 값은 지어내지 않습니다.
                </p>
              </div>

              <div className="grid grid-2">
                <div className="field">
                  <label className="label" htmlFor="result-url">
                    원문 URL
                  </label>
                  <input
                    id="result-url"
                    name="sourceUrl"
                    className="input"
                    type="url"
                    inputMode="url"
                    placeholder="https://"
                    value={draft.sourceUrl}
                    onChange={(e) => update('sourceUrl', e.target.value)}
                    aria-describedby="result-url-help"
                  />
                  <p className="help" id="result-url-help">
                    형식 확인과 실제 내용 확인은 다릅니다. 열람 성공 여부를 따로 적습니다.
                  </p>
                </div>

                <div className="field">
                  <label className="label" htmlFor="result-observed-at">
                    확인 시각
                  </label>
                  <ObservedAtField
                    id="result-observed-at"
                    name="observedAt"
                    value={draft.observedAt}
                    onChange={(next) => update('observedAt', next)}
                    describedBy="result-observed-at-help"
                  />
                  <p className="help" id="result-observed-at-help">
                    실제로 확인한 시각입니다. 원문 게시일과 다를 수 있습니다. 24시간 형식(YYYY-MM-DD HH:MM)으로
                    적거나 ‘지금’을 누르세요.
                  </p>
                </div>
              </div>

              <div className="field">
                <label className="label" htmlFor="result-unknowns">
                  미확인 항목
                </label>
                <textarea
                  id="result-unknowns"
                  name="unknowns"
                  className="textarea"
                  value={draft.unknowns}
                  onChange={(e) => update('unknowns', e.target.value)}
                  aria-describedby="result-unknowns-help"
                />
                <p className="help" id="result-unknowns-help">
                  확인하지 못한 것은 비워 두지 말고 이곳에 남깁니다.
                </p>
              </div>

              <div className="field">
                <label className="label" htmlFor="result-completion">
                  완료 상태
                </label>
                <select
                  id="result-completion"
                  name="completion"
                  className="select"
                  value={draft.completion}
                  onChange={(e) => update('completion', e.target.value as Completion)}
                >
                  {COMPLETION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p className="help">
                  최종 성공 여부는 제출값이 아니라 서버·검증 정책이 결정합니다.
                </p>
              </div>

            </>
          ) : (
            <div className="field">
              <label className="label" htmlFor="result-json-preview">
                결과 JSON/요약 (읽기 전용)
              </label>
              <pre className="pre-block" id="result-json-preview" aria-label="결과 JSON 미리보기">
                {jsonPreview}
              </pre>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => void handleCopy('json', jsonPreview)}
                >
                  {copiedKey === 'json' ? 'JSON 복사됨' : 'JSON 복사'}
                </button>
              </div>
              <p className="help">
                제출 버튼은 이 미리보기와 같은 본문을 서버로 보냅니다. 필드를 고치려면 ‘일반 필드 입력’으로
                돌아가세요.
              </p>
            </div>
          )}

          <div className="btn-row">
            <button type="submit" className="btn" disabled={draft.title.trim() === '' || draft.body.trim() === ''}>
              브라우저에 임시 저장
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSubmit}
              disabled={!canSubmit}
              aria-describedby="submit-reason"
            >
              {busy === 'submit' ? '제출 중…' : '결과 제출'}
            </button>
          </div>
          <p className="help" id="submit-reason">
            {submitReason} 제출 버튼을 여러 번 눌러도 결과는 1건이어야 하며, 그 보장은 서버 상태
            전이(v1_submit_task_result)와 request_id 멱등이 담당합니다.
          </p>
          {pendingSubmitId ? (
            <p className="help">
              같은 내용으로 다시 제출하면 같은 request_id{' '}
              <span className="code-inline">{pendingSubmitId}</span> 로 재전송되어 중복 보고서가 생기지
              않습니다. 내용을 고치면 새 request_id가 발급됩니다.
            </p>
          ) : null}

          <p className="help" role="status" aria-live="polite">
            {draftMessage}
          </p>
        </form>
      </section>
      )}

      <FailureReportCard
        task={selectedTask}
        draft={failure}
        onChange={updateFailure}
        onSubmit={() => void handleReportFailure()}
        canSubmit={canReportFailure}
        disabledReason={failureReasonText}
        busy={busy === 'failure'}
        bindings={bindings}
        needsToken={role !== 'admin'}
        hasToken={!!leaseToken}
        message={failureMessage}
        requestId={pendingFailureId}
      />

      {role === 'admin' ? (
        <section className="card" aria-labelledby="review-title">
          <div className="card-head">
            <h2 className="card-title" id="review-title">
              검수·종료
            </h2>
            <span className="badge badge--ok">admin 전용</span>
          </div>
          <p className="card-text">
            제출된 업무를 완료로 닫거나, 근거가 부족하면 재작업·차단으로 남깁니다. 만료 임대 회수는
            관리자 호출이며, 실제 회수는 서버 시각 기준 <span className="code-inline">locked_until</span>이
            지난 업무만 대상입니다. 모든 결정은 감사 events에 남습니다.
          </p>
          <div className="field">
            <label className="label" htmlFor="review-note">
              검수 메모·사유
            </label>
            <textarea
              id="review-note"
              name="reviewNote"
              className="textarea"
              maxLength={2000}
              value={reviewNote}
              onChange={(event) => setReviewNote(event.target.value)}
              aria-describedby="review-reason"
            />
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleReview('done')}
              disabled={!canReview || busy !== null}
              aria-describedby="review-reason"
            >
              {busy === 'review' ? '처리 중…' : '완료 처리'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleReview('rework')}
              disabled={!canReview || busy !== null}
              aria-describedby="review-reason"
            >
              재작업으로 되돌리기
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleReview('blocked')}
              disabled={!canReview || busy !== null}
              aria-describedby="review-reason"
            >
              차단으로 남기기
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleReview('reopen')}
              disabled={!canReopen || busy !== null}
              aria-describedby="review-reason"
            >
              차단 해제
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleCancel()}
              disabled={!canCancel || busy !== null}
              aria-describedby="review-reason"
            >
              {busy === 'cancel' ? '취소 중…' : '업무 취소'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleReclaim()}
              disabled={!canReclaim || busy !== null}
              aria-describedby="review-reason"
            >
              {busy === 'reclaim' ? '회수 중…' : '만료 임대 회수'}
            </button>
          </div>
          <p className="help" id="review-reason">
            {reviewReason}
          </p>
        </section>
      ) : null}

      {role === 'admin' ? (
        <section className="card" aria-labelledby="smoke-title">
          <div className="card-head">
            <h2 className="card-title" id="smoke-title">
              P0 smoke 테스트 업무
            </h2>
            <span className="badge badge--ok">admin 전용</span>
          </div>
          <p className="card-text">
            v1_create_smoke_task로 open 업무를 만들고, 위에서 가져오기·제출까지 한 화면에서 확인합니다.
            열려 있는 테스트 업무가 50건을 넘으면 서버가 거절합니다.
          </p>
          <form className="form" onSubmit={handleCreateSmoke} noValidate>
            <div className="field">
              <label className="label" htmlFor="smoke-task-title">
                테스트 업무 제목<span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id="smoke-task-title"
                name="smokeTitle"
                className="input"
                type="text"
                maxLength={200}
                value={smokeTitle}
                onChange={(e) => setSmokeTitle(e.target.value)}
                aria-describedby="smoke-task-help"
              />
              <p className="help" id="smoke-task-help">
                예: “P0 smoke 2026-12-11”. kind는 SMOKE로 저장됩니다.
              </p>
            </div>
            <div className="btn-row">
              <button
                type="submit"
                className="btn btn--primary"
                disabled={smokeTitle.trim() === '' || busy !== null || !!serverReason}
              >
                {busy === 'create' ? '만드는 중…' : '테스트 업무 만들기'}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <div className="grid grid-2">
        <CollaborationCard client={client} session={session} task={selectedTask} />

        <section className="card" aria-labelledby="end-title">
          <h2 className="card-title" id="end-title">
            로컬 정리
          </h2>
          <p className="card-text">
            이 계정·업무의 브라우저 임시 결과만 지웁니다. 서버에 남은 임대·보고서는 그대로이며, 임대
            해제·종료 event는 이후 단계에서 추가됩니다.
          </p>
          <div className="btn-row">
            <button type="button" className="btn" onClick={handleEndSession}>
              로컬 임시 결과 삭제
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleSignOut()}
              disabled={!client || !session || busy !== null}
            >
              {busy === 'logout' ? '로그아웃 중…' : '세션 종료 (로그아웃)'}
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
