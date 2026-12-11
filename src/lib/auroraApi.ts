/**
 * AURORA server API — the only path from the browser to the database.
 *
 * Every call is a versioned `v1_*` RPC in the public schema. The tables live in
 * the private schema `app_private` and are not reachable from the Data API, so
 * this module never queries a table directly (MASTER_SPEC.md §11).
 *
 * Each RPC answers with the shared envelope
 * `{ ok, code, message, data, requestId }` (§6.1). Transport failures are
 * normalised into the same shape so a page can show one kind of message and
 * never mistake a failed request for success.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

/** Only the RPC surface is needed, which keeps tests free of a real client. */
export type RpcClient = Pick<SupabaseClient, 'rpc'>

export interface ApiEnvelope<T> {
  ok: boolean
  code: string
  message: string
  data: T | null
  requestId: string | null
  /**
   * Set by the server's idempotency layer when this answer was replayed from an
   * earlier call with the same request_id (nothing was executed twice).
   */
  replayed?: boolean
}

export interface EntitySummary {
  id: string
  role: 'admin' | 'agent' | 'viewer' | (string & {})
  kind: string
  name: string
  handle: string | null
  status: string
}

export type TaskStatus =
  | 'waiting_dependency'
  | 'waiting_approval'
  | 'open'
  | 'claimed'
  | 'submitted'
  | 'done'
  | 'blocked'
  | 'cancelled'
  | 'failed'

export interface TaskSummary {
  id: string
  title: string
  kind: string
  status: TaskStatus | (string & {})
  priority: number
  claimedBy: string | null
  assignedTo: string | null
  lockedUntil: string | null
  dueAt: string | null
  payload: Record<string, unknown>
  version: number
  createdAt: string
  updatedAt: string
  // P2 lease fields. Optional so a P1-shaped response still renders.
  leaseStartedAt?: string | null
  lastHeartbeatAt?: string | null
  heartbeatCount?: number
  attemptCount?: number
  hasCheckpoint?: boolean
  checkpoint?: Record<string, unknown> | null
  checkpointSavedAt?: string | null
  finishedAt?: string | null
  /** Last failure reported by the lease owner (§10.2). Cleared by a submit. */
  failureCode?: string | null
  failureReportedAt?: string | null
  // P4 planning / verification fields. Optional so older answers still render.
  objective?: string | null
  parentTaskId?: string | null
  rootTaskId?: string | null
  threadId?: string | null
  risk?: string
  verificationLevel?: number
  verificationRound?: number
  requiredCapabilities?: string[]
  dependsOn?: string[]
  depth?: number
  authorAgentId?: string | null
  verificationTargetTaskId?: string | null
  effectKey?: string | null
  approvalRequestedAt?: string | null
  approvalExpiresAt?: string | null
  approvalDecision?: string | null
  /**
   * Opaque lease id, present only in claim / heartbeat / review answers. It is
   * required to report a failure and must never be rendered or copied (§6.2).
   */
  leaseToken?: string | null
}

/** §9.3 binding state as returned by v1_list_my_bindings / v1_list_bindings. */
export interface BindingSummary {
  id: string
  name: string
  lifecycle: string | null
  availability: string
  availabilityObservedAt: string | null
  lastContactAt: string | null
  agentId: string | null
  agentName: string | null
  appId: string | null
  appName: string | null
  appAccountId: string | null
  accountLabel: string | null
  mode: string | null
  priority: number | null
  scheduleEvidence: string | null
  capabilities: string[]
  quotaGroup: string | null
  userDisabled: boolean
  entityStatus: string
  version: number
  createdAt: string
  updatedAt: string
}

export interface BindingVocabulary {
  lifecycle: string[]
  availability: string[]
  terminalLifecycle: string[]
}

export interface BindingListData {
  bindings: BindingSummary[]
  count: number
  /** Present on v1_list_my_bindings. */
  agentId?: string
  vocabulary: BindingVocabulary
}

export interface BindingUpdateData {
  binding: BindingSummary
  fromLifecycle: string | null
  toLifecycle: string | null
  fromAvailability: string
  toAvailability: string
}

export interface FailureReportData {
  task: TaskSummary
  reportId: string
  failureCode: string
  disposition: 'blocked' | 'retry' | (string & {})
  fromStatus: string
  toStatus: string
  attemptCount: number
  retryLimit: number
  partialKept: boolean
  binding: BindingSummary | null
}

export interface TaskListData {
  tasks: TaskSummary[]
  count: number
}

export interface ClaimData {
  task: TaskSummary
  leaseExpiresAt: string | null
  leaseMaxAt?: string | null
  limits?: {
    concurrentClaims?: number
    quotaGroup?: string | null
    quotaGroupLimit?: number | null
  }
  reconnected: boolean
}

export interface SubmitData {
  reportId: string
  taskStatus: string
  version?: number
}

export interface HeartbeatData {
  task: TaskSummary
  leaseExpiresAt: string
  leaseMaxAt: string
  heartbeatCount: number
  checkpointSaved: boolean
}

export interface ReviewData {
  task: TaskSummary
  decision: string
  fromStatus: string
  toStatus: string
}

export interface CancelData {
  task: TaskSummary
  fromStatus: string
  toStatus: string
}

export interface ReclaimData {
  reclaimed: number
  taskIds: string[]
  batchLimit: number
}

export interface TaskStateMachineData {
  statuses: string[]
  terminal: string[]
  transitions: { from: string; to: string; actor: string }[]
}

export interface WhoamiData {
  entity: EntitySummary
}

export interface CreateSmokeTaskData {
  task: TaskSummary
}

export interface SubmitInput {
  taskId: string
  summary: string
  result: Record<string, unknown>
  requestId?: string | null
  expectedVersion?: number | null
}

export interface HeartbeatInput {
  taskId: string
  progressNote?: string | null
  nextStep?: string | null
  checkpoint?: Record<string, unknown> | null
  requestId?: string | null
  expectedVersion?: number | null
}

export interface ReviewInput {
  taskId: string
  decision: 'done' | 'rework' | 'blocked' | 'reopen'
  note?: string | null
  requestId?: string | null
}

export interface CancelInput {
  taskId: string
  reason?: string | null
  requestId?: string | null
}

export interface ReportFailureInput {
  taskId: string
  leaseToken: string | null
  failureCode: string
  reason: string
  partialOutcome?: Record<string, unknown> | null
  requestId?: string | null
  expectedVersion?: number | null
  bindingId?: string | null
}

export interface BindingFilter {
  lifecycle?: string | null
  availability?: string | null
  limit?: number
}

export interface BindingUpdateInput {
  bindingId: string
  lifecycle?: string | null
  availability?: string | null
  reason?: string | null
  requestId?: string | null
  expectedVersion?: number | null
  confirmUserReenable?: boolean
}

export interface ThreadSummary {
  id: string
  title: string
  status: string
  workspaceId: string | null
  createdBy: string | null
  createdAt: string
}

export type MessageKind = 'message' | 'rebuttal' | 'correction'

export interface ThreadMessage {
  id: string
  threadId: string
  taskId: string | null
  kind: MessageKind | (string & {})
  status: string
  summary: string
  text: string
  revisionOf: string | null
  authorEntityId: string
  authorName: string | null
  createdAt: string
}

export interface MessageListData {
  thread: ThreadSummary
  messages: ThreadMessage[]
  count: number
}

export interface SendMessageData {
  message: ThreadMessage
  thread: ThreadSummary
  threadId: string
}

export interface UserInputData {
  thread: ThreadSummary
  message: ThreadMessage
  task: TaskSummary
  classification: string
  workspaceCandidate: { id: string; name: string } | null
}

export interface PlanNodeInput {
  key: string
  title: string
  kind: 'EXECUTE' | 'VERIFY' | 'SYNTHESIZE'
  objective?: string
  risk?: 'LOW' | 'MEDIUM' | 'HIGH' | 'BLOCKED'
  verification_level?: number
  depends_on?: string[]
  verify_target?: string
  required_capabilities?: string[]
}

export interface PlanGraphInput {
  intent?: string
  goal?: string
  clarification_needed?: boolean
  assumptions?: string[]
  risk_flags?: string[]
  success_criteria?: string[]
  expected_final_output?: string
  stop_conditions?: string[]
  nodes: PlanNodeInput[]
}

export interface PlanAdjustment {
  key: string
  field: string
  proposed: number
  effective: number
  reason: string | null
}

export interface SubmitPlanData {
  planTaskId: string
  reportId: string
  nodes: TaskSummary[]
  createdCount: number
  rootTaskId: string
  rootWorkflowTaskCount: number
  policyAdjustments: PlanAdjustment[]
  budget: {
    maxChildTasks: number
    maxDepth: number
    maxRootWorkflowTasks: number
    verificationRounds: number
  }
}

export type VerificationVerdict =
  | 'pass'
  | 'pass_with_caveat'
  | 'needs_revision'
  | 'disputed'
  | 'unverifiable'

export interface SubmitVerificationData {
  reportId: string
  verdict: VerificationVerdict | (string & {})
  targetTaskId: string
  targetStatus: string
  verificationRound: number
  roundsLimit: number
  independent: boolean
  independentBinding: boolean
  approvalRequired: boolean
  approvalExpiresAt: string | null
  verifyTaskStatus: string
}

export interface DecideApprovalData {
  task: TaskSummary
  decision: 'approve' | 'reject'
  fromStatus: string
  toStatus: string
  payloadHash?: string
}

export interface PlanTaskSummary extends TaskSummary {
  childCount: number
  openChildCount: number
  waitingApprovalCount: number
}

export interface PlanListData {
  plans: PlanTaskSummary[]
  count: number
}

export interface PlanGraphData {
  root: TaskSummary
  rootTaskId: string
  tasks: TaskSummary[]
  edges: { from: string; to: string }[]
  approvals: TaskSummary[]
  counts: Record<string, number>
}

export interface ApprovalSummary extends TaskSummary {
  approvalPayloadHash: string | null
  approvalReportId: string | null
  latestSummary: string | null
}

export interface ApprovalListData {
  approvals: ApprovalSummary[]
  count: number
}

const SCHEMA_NOT_DEPLOYED_MESSAGE =
  'DB에 v1 RPC가 아직 없습니다. supabase/migrations 적용 전이면 마이그레이션을 먼저 적용해야 합니다.'
const NETWORK_ERROR_MESSAGE = '서버에 연결하지 못했습니다. 네트워크와 Supabase 주소를 확인하세요.'

function failure<T>(code: string, message: string, data: T | null = null): ApiEnvelope<T> {
  return { ok: false, code, message, data, requestId: null }
}

/**
 * Supabase/PostgREST errors carry a message but no stable code for our cases.
 * The message is mapped and the original text is never shown to the user.
 */
function mapTransportError(message: string): { code: string; message: string } {
  const m = message.toLowerCase()
  if (m.includes('could not find the function') || m.includes('schema cache')) {
    return { code: 'SCHEMA_NOT_DEPLOYED', message: SCHEMA_NOT_DEPLOYED_MESSAGE }
  }
  if (m.includes('permission denied')) {
    return { code: 'FORBIDDEN', message: '이 함수를 실행할 권한이 없습니다.' }
  }
  if (m.includes('jwt') || m.includes('not authenticated')) {
    return { code: 'UNAUTHENTICATED', message: '세션이 만료되었습니다. 다시 로그인하세요.' }
  }
  if (m.includes('failed to fetch') || m.includes('network') || m.includes('timeout')) {
    return { code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE }
  }
  return { code: 'RPC_ERROR', message: '서버 요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.' }
}

function isEnvelope(value: unknown): value is ApiEnvelope<unknown> {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.ok === 'boolean' && typeof candidate.code === 'string'
}

/**
 * Calls one v1 RPC and returns the envelope as-is, or a normalised failure.
 * `data` is returned untouched so callers can rely on the SQL shape only.
 */
export async function callAurora<T>(
  client: RpcClient,
  fn: string,
  args?: Record<string, unknown>,
): Promise<ApiEnvelope<T>> {
  let response: { data: unknown; error: { message: string } | null }
  try {
    response = (await client.rpc(fn, args ?? {})) as unknown as {
      data: unknown
      error: { message: string } | null
    }
  } catch {
    return failure('NETWORK_ERROR', NETWORK_ERROR_MESSAGE)
  }

  if (response.error) {
    const mapped = mapTransportError(response.error.message)
    return failure(mapped.code, mapped.message)
  }

  if (!isEnvelope(response.data)) {
    return failure('INVALID_RESPONSE', '서버 응답 형식이 올바르지 않습니다.')
  }

  const envelope = response.data
  const replayed = (envelope as { replayed?: unknown }).replayed === true
  return {
    ok: envelope.ok,
    code: envelope.code,
    message: typeof envelope.message === 'string' ? envelope.message : '',
    data: (envelope.data as T | null) ?? null,
    requestId: typeof envelope.requestId === 'string' ? envelope.requestId : null,
    ...(replayed ? { replayed: true } : {}),
  }
}

export const auroraApi = {
  whoami: (client: RpcClient) => callAurora<WhoamiData>(client, 'v1_whoami'),

  listAgentTasks: (client: RpcClient, status?: TaskStatus | null) =>
    callAurora<TaskListData>(client, 'v1_list_agent_tasks', { p_status: status ?? null }),

  claimTask: (client: RpcClient, taskId: string, options: { requestId?: string | null } = {}) =>
    callAurora<ClaimData>(client, 'v1_claim_task', {
      p_task_id: taskId,
      p_request_id: options.requestId ?? null,
    }),

  heartbeatLease: (client: RpcClient, input: HeartbeatInput) =>
    callAurora<HeartbeatData>(client, 'v1_heartbeat_lease', {
      p_task_id: input.taskId,
      p_progress_note: input.progressNote ?? null,
      p_next_step: input.nextStep ?? null,
      p_checkpoint: input.checkpoint ?? null,
      p_request_id: input.requestId ?? null,
      p_expected_version: input.expectedVersion ?? null,
    }),

  submitTaskResult: (client: RpcClient, input: SubmitInput) =>
    callAurora<SubmitData>(client, 'v1_submit_task_result', {
      p_task_id: input.taskId,
      p_summary: input.summary,
      p_result: input.result,
      p_request_id: input.requestId ?? null,
      p_expected_version: input.expectedVersion ?? null,
    }),

  reviewTask: (client: RpcClient, input: ReviewInput) =>
    callAurora<ReviewData>(client, 'v1_review_task', {
      p_task_id: input.taskId,
      p_decision: input.decision,
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  cancelTask: (client: RpcClient, input: CancelInput) =>
    callAurora<CancelData>(client, 'v1_cancel_task', {
      p_task_id: input.taskId,
      p_reason: input.reason ?? null,
      p_request_id: input.requestId ?? null,
    }),

  reclaimExpiredLeases: (client: RpcClient, options: { limit?: number; requestId?: string | null } = {}) =>
    callAurora<ReclaimData>(client, 'v1_reclaim_expired_leases', {
      p_limit: options.limit ?? 50,
      p_request_id: options.requestId ?? null,
    }),

  taskStateMachine: (client: RpcClient) =>
    callAurora<TaskStateMachineData>(client, 'v1_task_state_machine'),

  reportTaskFailure: (client: RpcClient, input: ReportFailureInput) =>
    callAurora<FailureReportData>(client, 'v1_report_task_failure', {
      p_task_id: input.taskId,
      p_lease_token: input.leaseToken,
      p_failure_code: input.failureCode,
      p_reason: input.reason,
      p_partial_outcome: input.partialOutcome ?? {},
      p_request_id: input.requestId ?? null,
      p_expected_version: input.expectedVersion ?? null,
      p_binding_id: input.bindingId ?? null,
    }),

  listMyBindings: (client: RpcClient, filter: Pick<BindingFilter, 'lifecycle' | 'limit'> = {}) =>
    callAurora<BindingListData>(client, 'v1_list_my_bindings', {
      p_lifecycle: filter.lifecycle ?? null,
      p_limit: filter.limit ?? 25,
    }),

  listBindings: (client: RpcClient, filter: BindingFilter = {}) =>
    callAurora<BindingListData>(client, 'v1_list_bindings', {
      p_lifecycle: filter.lifecycle ?? null,
      p_availability: filter.availability ?? null,
      p_limit: filter.limit ?? 25,
    }),

  updateBindingState: (client: RpcClient, input: BindingUpdateInput) =>
    callAurora<BindingUpdateData>(client, 'v1_update_binding_state', {
      p_binding_id: input.bindingId,
      p_lifecycle: input.lifecycle ?? null,
      p_availability: input.availability ?? null,
      p_reason: input.reason ?? null,
      p_request_id: input.requestId ?? null,
      p_expected_version: input.expectedVersion ?? null,
      p_confirm_user_reenable: input.confirmUserReenable ?? false,
    }),

  observeBindingAvailability: (
    client: RpcClient,
    input: { bindingId: string; availability: string; note?: string | null; requestId?: string | null },
  ) =>
    callAurora<{ binding: BindingSummary }>(client, 'v1_observe_binding_availability', {
      p_binding_id: input.bindingId,
      p_availability: input.availability,
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  createSmokeTask: (client: RpcClient, title: string, payload: Record<string, unknown> = {}) =>
    callAurora<CreateSmokeTaskData>(client, 'v1_create_smoke_task', {
      p_title: title,
      p_payload: payload,
    }),

  submitUserInput: (
    client: RpcClient,
    input: { text: string; threadId?: string | null; title?: string | null; requestId?: string | null },
  ) =>
    callAurora<UserInputData>(client, 'v1_submit_user_input', {
      p_text: input.text,
      p_thread_id: input.threadId ?? null,
      p_title: input.title ?? null,
      p_request_id: input.requestId ?? null,
    }),

  sendMessage: (
    client: RpcClient,
    input: {
      threadId?: string | null
      text: string
      parentTaskId?: string | null
      kind?: MessageKind
      revisionOf?: string | null
      requestId?: string | null
    },
  ) =>
    callAurora<SendMessageData>(client, 'v1_send_message', {
      p_thread_id: input.threadId ?? null,
      p_text: input.text,
      p_parent_task_id: input.parentTaskId ?? null,
      p_kind: input.kind ?? 'message',
      p_revision_of: input.revisionOf ?? null,
      p_request_id: input.requestId ?? null,
    }),

  listThreadMessages: (client: RpcClient, threadId: string, limit = 50) =>
    callAurora<MessageListData>(client, 'v1_list_thread_messages', {
      p_thread_id: threadId,
      p_limit: limit,
    }),

  submitPlan: (
    client: RpcClient,
    input: {
      taskId: string
      graph: PlanGraphInput
      requestId?: string | null
      expectedVersion?: number | null
    },
  ) =>
    callAurora<SubmitPlanData>(client, 'v1_submit_plan', {
      p_task_id: input.taskId,
      p_task_graph: input.graph,
      p_request_id: input.requestId ?? null,
      p_expected_version: input.expectedVersion ?? null,
    }),

  submitVerification: (
    client: RpcClient,
    input: {
      taskId: string
      verdict: VerificationVerdict
      summary: string
      claims?: unknown[]
      evidence?: unknown[]
      targetTaskId?: string | null
      bindingId?: string | null
      leaseToken?: string | null
      requestId?: string | null
      expectedVersion?: number | null
    },
  ) =>
    callAurora<SubmitVerificationData>(client, 'v1_submit_verification', {
      p_task_id: input.taskId,
      p_verdict: input.verdict,
      p_summary: input.summary,
      p_claims: input.claims ?? [],
      p_evidence: input.evidence ?? [],
      p_target_task_id: input.targetTaskId ?? null,
      p_binding_id: input.bindingId ?? null,
      p_lease_token: input.leaseToken ?? null,
      p_request_id: input.requestId ?? null,
      p_expected_version: input.expectedVersion ?? null,
    }),

  decideApproval: (
    client: RpcClient,
    input: {
      taskId: string
      decision: 'approve' | 'reject'
      note?: string | null
      payloadHash?: string | null
      requestId?: string | null
    },
  ) =>
    callAurora<DecideApprovalData>(client, 'v1_decide_approval', {
      p_task_id: input.taskId,
      p_decision: input.decision,
      p_note: input.note ?? null,
      p_payload_hash: input.payloadHash ?? null,
      p_request_id: input.requestId ?? null,
    }),

  listPlanTasks: (client: RpcClient, limit = 25) =>
    callAurora<PlanListData>(client, 'v1_list_plan_tasks', { p_limit: limit }),

  getPlanGraph: (client: RpcClient, rootTaskId: string) =>
    callAurora<PlanGraphData>(client, 'v1_get_plan_graph', { p_root_task_id: rootTaskId }),

  listApprovals: (client: RpcClient, limit = 25) =>
    callAurora<ApprovalListData>(client, 'v1_list_approvals', { p_limit: limit }),
}

export { SCHEMA_NOT_DEPLOYED_MESSAGE, NETWORK_ERROR_MESSAGE }
