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
  /** Present on v1_list_bindings (A24 pagination). Absent on older deployments. */
  total?: number
  nextOffset?: number | null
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

export interface TaskContextItem {
  id: string
  title: string
  text: string
  state: string
  sourceReportId?: string | null
  sourceUrl?: string | null
  observedAt?: string | null
  version?: number
}
export interface TaskContextData {
  taskId: string
  memory: TaskContextItem[]
  predecessors: TaskContextItem[]
  usedBytes: number
  budgetBytes: number
  truncated: boolean
  scopeNote: string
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
  /** `reopen_without_failed` drops predecessors that ended in failure or cancellation (A45). */
  decision: 'done' | 'rework' | 'blocked' | 'reopen' | 'reopen_without_failed'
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
  offset?: number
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
  /** A45: set on a `result` message — the task that produced it. */
  taskTitle?: string
  taskStatus?: string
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
  /**
   * 기획(PLAN) 업무의 고정 담당. 서버가 lmb(총괄)를 찾아 배정하며, 찾지 못하면
   * 접수 자체가 PLAN_OWNER_MISSING 으로 거절된다(업무가 만들어지지 않음).
   * 이전 서버 응답에는 없을 수 있어 optional 이다.
   */
  planOwner?: { agentId: string; handle: string; name: string; requiredCapabilities: string[] }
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
  priority?: number
  difficulty?: 'LOW' | 'MEDIUM' | 'HIGH'
  due_at?: string
  constraints?: string[]
  acceptance?: string[]
  allowed_actions?: string[]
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

export type AttentionKind = 'approval' | 'agent_request' | 'check' | 'problem'

/** One thing that waits for the person. `id` is a task, a request or an alert, by kind. */
export interface AttentionItem {
  kind: AttentionKind | (string & {})
  id: string
  taskId: string | null
  title: string
  detail: string | null
  severity: string
  at: string | null
  expiresAt: string | null
  expired: boolean
  agentName: string | null
  /** For `agent_request` the requested action, for `problem` the alert category. */
  actionType: string | null
  failureCode: string | null
}

export interface HomeOverviewData {
  attention: AttentionItem[]
  counts: {
    total: number
    approvals: number
    agent_requests: number
    checks: number
    problems: number
    active: number
    waiting: number
    resultsToday: number
    unreadNotifications: number
  }
  results: {
    reportId: string
    taskId: string | null
    title: string
    summary: string
    agentName: string | null
    taskStatus: string | null
    verified: boolean
    createdAt: string
  }[]
  active: {
    taskId: string
    title: string
    kind: string
    agentName: string | null
    startedAt: string | null
    lastHeartbeatAt: string | null
    progressNote: string | null
  }[]
  agents: { id: string; name: string; handle: string | null; lastSeenAt: string | null; working: boolean }[]
  emergencyStop: { reason: string | null; scope: string | null; activatedAt: string } | null
  generatedAt: string
}

export interface AgentRequest {
  id: string
  status: 'pending' | 'approved' | 'rejected' | 'expired' | (string & {})
  title: string
  summary: string
  actionType: string
  taskId: string | null
  taskTitle?: string | null
  payload: Record<string, unknown>
  requester: { id: string; handle: string | null; name: string } | null
  decision: { by: { name: string } | null; note: string | null; at: string | null }
  createdAt: string
  expiresAt: string
}

export interface AgentRequestListData {
  requests: AgentRequest[]
  count: number
}

// ---------------------------------------------------------------------------
// P5 — memory, learning, evaluations and app registration
// ---------------------------------------------------------------------------

export type KnowledgeScope = 'user' | 'global' | 'workspace' | 'project' | 'agent' | 'task'

export type KnowledgeTruthState =
  | 'user_directive'
  | 'verified_fact'
  | 'observed'
  | 'inference'
  | 'unverified'
  | 'disputed'
  | 'deprecated'

export type KnowledgeSensitivity = 'public' | 'internal' | 'restricted' | 'sensitive'

export interface KnowledgeItem {
  id: string
  scope: KnowledgeScope | (string & {})
  scopeEntityId: string | null
  key: string
  title: string | null
  bodyMd: string
  truthState: KnowledgeTruthState | (string & {})
  sensitivity: string
  confidence: number | null
  status: 'proposed' | 'active' | 'superseded' | 'archived' | (string & {})
  validFrom: string
  validUntil: string | null
  expired: boolean
  /** Set by v1_search_knowledge: a future-dated memory is not yet valid. */
  notYetValid?: boolean
  supersedesId: string | null
  sourceReportId: string | null
  workspaceId: string | null
  projectId: string | null
  agentId: string | null
  resolvedAt: string | null
  resolvedBy: string | null
  metadata: Record<string, unknown>
  version: number
  createdAt: string
  updatedAt: string
}

export interface KnowledgeSearchData {
  items: KnowledgeItem[]
  count: number
  total: number
  offset: number
  limit: number
  nextOffset: number | null
  truncated: boolean
  budgetBytes: number
  usedBytes: number
  /** True when the first row alone is larger than the initial budget. */
  overBudget?: boolean
  scopes: string[] | null
  truthStates: string[] | null
  includeExpired: boolean
  budgetPolicy: { maxItems: number; maxBytes: number }
}

export interface KnowledgeProposalData {
  knowledge: KnowledgeItem
  conflict: boolean
  conflictWith: {
    knowledgeId: string
    existingTruthState: string
    proposedTruthState: string
    existingVersion: number
  } | null
  verifyTaskId: string | null
  supersededId: string | null
}

export interface KnowledgeResolutionData {
  decision: 'accept' | 'reject' | 'deprecate' | 'restore' | (string & {})
  knowledge: KnowledgeItem
}

export interface KnowledgeHistoryData {
  scope: string
  key: string
  versions: KnowledgeItem[]
  count: number
}

export interface KnowledgeConflictData {
  conflicts: KnowledgeItem[]
  count: number
}

export interface KnowledgeSearchInput {
  scopes?: string[] | null
  query?: string | null
  truthStates?: string[] | null
  includeExpired?: boolean
  limit?: number
  offset?: number
  budgetBytes?: number
  projectId?: string | null
  agentId?: string | null
}

export interface KnowledgeProposeInput {
  scope: KnowledgeScope
  key: string
  bodyMd: string
  title?: string | null
  truthState?: KnowledgeTruthState
  sensitivity?: KnowledgeSensitivity
  confidence?: number | null
  scopeEntityId?: string | null
  projectId?: string | null
  agentId?: string | null
  validFrom?: string | null
  validUntil?: string | null
  sourceReportId?: string | null
  supersedesId?: string | null
  requestId?: string | null
}

export type LearningRiskClass = 'low' | 'security' | 'cost' | 'user_goal' | 'core_code' | 'approval_policy'

export type LearningProposalState =
  | 'proposed'
  | 'evaluating'
  | 'promoted'
  | 'rejected'
  | 'rolled_back'

export interface LearningFreezeState {
  frozen: boolean
  until?: string | null
  reason?: string | null
  policyId?: string
  policyVersion?: number
}

export interface LearningMetric {
  name: string
  baseline: number
  candidate: number
  higherIsBetter?: boolean
  tolerance?: number
}

export interface LearningProposal {
  id: string
  kind: string
  title: string
  rationale: string
  riskClass: LearningRiskClass | (string & {})
  state: LearningProposalState | (string & {})
  targetEntityId: string | null
  targetKnowledgeId: string | null
  proposedBodyMd: string | null
  baseline: Record<string, unknown>
  sample: Record<string, unknown>
  successCriteria: Record<string, unknown>
  failureCriteria: Record<string, unknown>
  rollbackVersion: string
  rollbackKnowledgeId: string | null
  appliedKnowledgeId: string | null
  sampleSize: number | null
  metrics: LearningMetric[]
  failureReason: string | null
  autoPromotable: boolean
  proposedBy: string
  proposedByName: string | null
  decidedBy: string | null
  evaluatedAt: string | null
  promotedAt: string | null
  rolledBackAt: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface LearningProposalData {
  proposal: LearningProposal
  freeze?: LearningFreezeState
}

export interface LearningProposalListData {
  proposals: LearningProposal[]
  count: number
  freeze: LearningFreezeState
}

export interface LearningEvaluationData {
  outcome: 'promoted' | 'promoted_with_approval' | 'manual_approval_required' | 'regression' | (string & {})
  proposal: LearningProposal
  autoPromotable: boolean
  selfReview: boolean
  appliedKnowledgeId: string | null
  reportId: string | null
}

export interface LearningRegressionData {
  reason: 'REGRESSION' | (string & {})
  proposal: LearningProposal
  regressions: LearningMetric[]
  restoredKnowledgeId: string | null
  reportId: string | null
}

export interface LearningSubmitInput {
  kind: string
  title: string
  rationale: string
  riskClass: LearningRiskClass
  baseline: Record<string, unknown>
  sample: Record<string, unknown>
  successCriteria: Record<string, unknown>
  failureCriteria: Record<string, unknown>
  rollbackVersion: string
  targetKnowledgeId?: string | null
  proposedBodyMd?: string | null
  rollbackKnowledgeId?: string | null
  targetEntityId?: string | null
  requestId?: string | null
}

export type EvaluationMeasurement = 'measured' | 'estimated' | 'unmeasured'

export interface EvaluationItem {
  key: string
  label: string
  weight: number
  score: number | null
  measurement: EvaluationMeasurement | (string & {})
  evidence?: unknown
}

export interface EvaluationSummary {
  id: string
  subjectAgentId: string
  subjectName: string | null
  evaluatorEntityId: string
  evaluatorName: string | null
  periodStart: string
  periodEnd: string
  items: EvaluationItem[]
  totalScore: number | null
  maxScore: number
  measuredWeight: number
  coverage: number
  sampleSize: number | null
  evidence: unknown[]
  note: string | null
  version: number
  createdAt: string
}

export interface EvaluationListData {
  evaluations: EvaluationSummary[]
  count: number
  weights: Record<string, number>
}

export interface EvaluationInput {
  subjectAgentId: string
  periodStart: string
  periodEnd: string
  items: { key: string; score: number | null; measurement: EvaluationMeasurement; evidence?: unknown }[]
  sampleSize?: number | null
  evidence?: unknown[]
  note?: string | null
  requestId?: string | null
}

export interface AgentSummary {
  id: string
  name: string
  handle: string | null
  kind: string
  status: string
  /**
   * 마지막으로 관측된 접속 시각(ISO-8601, 없으면 null). 서버 정의:
   * max(하트비트, 실행자 감사 이벤트, 바인딩 마지막 접촉) — 실제 외부 앱 내부
   * 실행은 관측할 수 없으므로 '지금 접속 중'이라는 뜻이 아니다.
   * 관리자가 아닌 역할에는 값이 없고 lastSeenRestricted=true가 온다.
   */
  lastSeenAt?: string | null
  lastSeenSource?: 'heartbeat' | 'event' | 'login' | (string & {}) | null
  lastSeenRestricted?: boolean
}

export interface AgentListData {
  agents: AgentSummary[]
  count: number
  /** lastSeenSource 값의 의미(서버가 내려 주는 정의). */
  lastSeenSources?: Record<string, string>
}

export interface AppRegistrationInput {
  app: {
    name: string
    handle: string
    provider?: string | null
    url?: string | null
    freePolicyUrl?: string | null
    freePolicyCheckedAt?: string | null
    eosEvidence?: string | null
  }
  account: { label: string; quotaGroup?: string | null; resetRule?: string | null; known?: boolean }
  binding: {
    name?: string | null
    agentId: string
    lifecycle: 'candidate' | 'probation'
    mode?: 'web_pull' | 'scheduled' | 'manual' | 'api'
    priority?: number
    capabilities?: string[]
    scheduleEvidence?: string | null
  }
  requestId?: string | null
}

export interface AppRegistrationData {
  app: { id: string; name: string; handle: string | null; meta: Record<string, unknown>; created: boolean }
  account: { id: string; name: string; created: boolean }
  binding: BindingSummary
  lifecycle: string
}

const SCHEMA_NOT_DEPLOYED_MESSAGE =
  '서버 DB에 이 기능이 아직 없습니다. 최신 DB 업데이트(마이그레이션)를 적용하면 열립니다.'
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

  getTaskContext: (client: RpcClient, taskId: string, leaseToken: string | null) =>
    callAurora<TaskContextData>(client, 'v1_get_task_context', { p_task_id: taskId, p_lease_token: leaseToken }),

  claimNextTask: (client: RpcClient, requestId: string | null = null) =>
    callAurora<ClaimData>(client, 'v1_claim_next_task', { p_request_id: requestId }),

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
      // Only send p_offset when paging, so older deployments without A24 still answer.
      ...(filter.offset === undefined ? {} : { p_offset: filter.offset }),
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
      /** `renew` restarts the deadline of an unchanged request; it is not an approval (A45). */
      decision: 'approve' | 'reject' | 'renew'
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

  /** A45: everything the home screen needs in one call. */
  getHomeOverview: (client: RpcClient, limit = 20) =>
    callAurora<HomeOverviewData>(client, 'v1_home_overview', { p_limit: limit }),

  /** A45: approvals and questions an agent raised in the middle of its work (A43). */
  listAgentRequests: (client: RpcClient, status: 'pending' | 'decided' | 'all' = 'pending', limit = 30) =>
    callAurora<AgentRequestListData>(client, 'v1_list_agent_requests', { p_status: status, p_limit: limit }),

  resolveAgentRequest: (
    client: RpcClient,
    input: { id: string; decision: 'approve' | 'reject'; note?: string | null },
  ) =>
    callAurora<AgentRequest>(client, 'v1_resolve_agent_request', {
      p_approval_id: input.id,
      p_decision: input.decision,
      p_note: input.note ?? null,
    }),

  requestVerification: (client: RpcClient, input: { taskId: string; note?: string | null; requestId?: string | null }) =>
    callAurora<{ verifyTaskId: string; status: string; created: boolean }>(client, 'v1_request_verification', {
      p_task_id: input.taskId,
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  searchKnowledge: (client: RpcClient, input: KnowledgeSearchInput = {}) =>
    callAurora<KnowledgeSearchData>(client, 'v1_search_knowledge', {
      p_scopes: input.scopes ?? null,
      p_query: input.query ?? null,
      p_truth_states: input.truthStates ?? null,
      p_include_expired: input.includeExpired ?? false,
      p_limit: input.limit ?? 12,
      p_offset: input.offset ?? 0,
      p_budget_bytes: input.budgetBytes ?? 12288,
      p_project_id: input.projectId ?? null,
      p_agent_id: input.agentId ?? null,
    }),

  proposeKnowledge: (client: RpcClient, input: KnowledgeProposeInput) =>
    callAurora<KnowledgeProposalData>(client, 'v1_propose_knowledge', {
      p_scope: input.scope,
      p_key: input.key,
      p_body_md: input.bodyMd,
      p_title: input.title ?? null,
      p_truth_state: input.truthState ?? 'observed',
      p_sensitivity: input.sensitivity ?? 'internal',
      p_confidence: input.confidence ?? null,
      p_scope_entity_id: input.scopeEntityId ?? null,
      p_project_id: input.projectId ?? null,
      p_agent_id: input.agentId ?? null,
      p_valid_from: input.validFrom ?? null,
      p_valid_until: input.validUntil ?? null,
      p_source_report_id: input.sourceReportId ?? null,
      p_supersedes_id: input.supersedesId ?? null,
      p_request_id: input.requestId ?? null,
    }),

  resolveKnowledge: (
    client: RpcClient,
    input: {
      knowledgeId: string
      decision: 'accept' | 'reject' | 'deprecate' | 'restore'
      truthState?: string | null
      note?: string | null
      requestId?: string | null
    },
  ) =>
    callAurora<KnowledgeResolutionData>(client, 'v1_resolve_knowledge', {
      p_knowledge_id: input.knowledgeId,
      p_decision: input.decision,
      p_truth_state: input.truthState ?? null,
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  listKnowledgeVersions: (
    client: RpcClient,
    input: { scope: string; key: string; scopeEntityId?: string | null; limit?: number },
  ) =>
    callAurora<KnowledgeHistoryData>(client, 'v1_list_knowledge_versions', {
      p_scope: input.scope,
      p_key: input.key,
      p_scope_entity_id: input.scopeEntityId ?? null,
      p_limit: input.limit ?? 20,
    }),

  listKnowledgeConflicts: (client: RpcClient, limit = 25) =>
    callAurora<KnowledgeConflictData>(client, 'v1_list_knowledge_conflicts', { p_limit: limit }),

  submitLearningProposal: (client: RpcClient, input: LearningSubmitInput) =>
    callAurora<LearningProposalData>(client, 'v1_submit_learning_proposal', {
      p_kind: input.kind,
      p_title: input.title,
      p_rationale: input.rationale,
      p_risk_class: input.riskClass,
      p_baseline: input.baseline,
      p_sample: input.sample,
      p_success_criteria: input.successCriteria,
      p_failure_criteria: input.failureCriteria,
      p_rollback_version: input.rollbackVersion,
      p_target_knowledge_id: input.targetKnowledgeId ?? null,
      p_proposed_body_md: input.proposedBodyMd ?? null,
      p_rollback_knowledge_id: input.rollbackKnowledgeId ?? null,
      p_target_entity_id: input.targetEntityId ?? null,
      p_request_id: input.requestId ?? null,
    }),

  evaluateLearningProposal: (
    client: RpcClient,
    input: { proposalId: string; sampleSize: number; metrics: LearningMetric[]; note?: string | null; requestId?: string | null },
  ) =>
    callAurora<LearningEvaluationData>(client, 'v1_evaluate_learning_proposal', {
      p_proposal_id: input.proposalId,
      p_sample_size: input.sampleSize,
      p_metrics: input.metrics,
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  rollbackLearningProposal: (
    client: RpcClient,
    input: { proposalId: string; reason: string; requestId?: string | null },
  ) =>
    callAurora<LearningProposalData & { restoredKnowledgeId: string | null }>(
      client,
      'v1_rollback_learning_proposal',
      {
        p_proposal_id: input.proposalId,
        p_reason: input.reason,
        p_request_id: input.requestId ?? null,
      },
    ),

  listLearningProposals: (client: RpcClient, state?: string | null, limit = 25) =>
    callAurora<LearningProposalListData>(client, 'v1_list_learning_proposals', {
      p_state: state ?? null,
      p_limit: limit,
    }),

  recordEvaluation: (client: RpcClient, input: EvaluationInput) =>
    callAurora<{ evaluation: EvaluationSummary }>(client, 'v1_record_evaluation', {
      p_subject_agent_id: input.subjectAgentId,
      p_period_start: input.periodStart,
      p_period_end: input.periodEnd,
      p_items: input.items,
      p_sample_size: input.sampleSize ?? null,
      p_evidence: input.evidence ?? [],
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  listEvaluations: (client: RpcClient, subjectAgentId?: string | null, limit = 20) =>
    callAurora<EvaluationListData>(client, 'v1_list_evaluations', {
      p_subject_agent_id: subjectAgentId ?? null,
      p_limit: limit,
    }),

  registerAppBinding: (client: RpcClient, input: AppRegistrationInput) =>
    callAurora<AppRegistrationData>(client, 'v1_register_app_binding', {
      p_app: input.app,
      p_account: input.account,
      p_binding: input.binding,
      p_request_id: input.requestId ?? null,
    }),

  listAgents: (client: RpcClient, limit = 50) =>
    callAurora<AgentListData>(client, 'v1_list_agents', { p_limit: limit }),

  // --- P6 admin operations centre ------------------------------------------
  listReports: (client: RpcClient, filter: ReportFilter = {}) =>
    callAurora<ReportListData>(client, 'v1_list_reports', {
      p_kind: filter.kind ?? null,
      p_status: filter.status ?? null,
      p_task_id: filter.taskId ?? null,
      p_thread_id: filter.threadId ?? null,
      p_from: filter.from ?? null,
      p_to: filter.to ?? null,
      p_query: filter.query ?? null,
      p_limit: filter.limit ?? 25,
      p_offset: filter.offset ?? 0,
    }),

  getReport: (client: RpcClient, reportId: string) =>
    callAurora<ReportDetailData>(client, 'v1_get_report', { p_report_id: reportId }),

  listNotifications: (
    client: RpcClient,
    filter: { state?: string | null; severity?: string | null; limit?: number; offset?: number } = {},
  ) =>
    callAurora<NotificationListData>(client, 'v1_list_notifications', {
      p_state: filter.state ?? null,
      p_severity: filter.severity ?? null,
      p_limit: filter.limit ?? 25,
      p_offset: filter.offset ?? 0,
    }),

  ackNotification: (
    client: RpcClient,
    input: { notificationId: string; action: 'ack' | 'unack' | 'dismiss' | 'snooze'; snoozeMinutes?: number | null; note?: string | null },
  ) =>
    callAurora<AckNotificationData>(client, 'v1_ack_notification', {
      p_notification_id: input.notificationId,
      p_action: input.action,
      p_snooze_minutes: input.snoozeMinutes ?? null,
      p_note: input.note ?? null,
    }),

  // --- A34 공지·회신 순환 ---------------------------------------------------
  listNotices: (client: RpcClient, filter: { status?: string | null; limit?: number } = {}) =>
    callAurora<NoticeListData>(client, 'v1_list_notices', {
      p_status: filter.status ?? null,
      p_limit: filter.limit ?? 20,
    }),

  getNoticeStatus: (client: RpcClient, noticeId: string) =>
    callAurora<NoticeStatusData>(client, 'v1_notice_status', { p_notice_id: noticeId }),

  createNotice: (
    client: RpcClient,
    input: {
      title: string
      body: Record<string, unknown>
      audience: Record<string, unknown>
      requiresAck?: boolean
      ackDeadline?: string | null
    },
  ) =>
    callAurora<NoticeCreateData>(client, 'v1_notice_create', {
      p_title: input.title,
      p_body: input.body,
      p_audience: input.audience,
      p_requires_ack: input.requiresAck ?? true,
      p_ack_deadline: input.ackDeadline ?? null,
      p_parent_notice_id: null,
    }),

  followupNotice: (
    client: RpcClient,
    input: { noticeId: string; onlyStates?: string[]; title?: string | null; ackDeadline?: string | null },
  ) =>
    callAurora<NoticeFollowupData>(client, 'v1_notice_followup', {
      p_notice_id: input.noticeId,
      p_only_states: input.onlyStates ?? ['pending', 'failed', 'blocked'],
      p_title: input.title ?? null,
      p_body: null,
      p_requires_ack: null,
      p_ack_deadline: input.ackDeadline ?? null,
    }),

  closeNotice: (client: RpcClient, input: { noticeId: string; note?: string | null }) =>
    callAurora<{ noticeId: string; status: string; closeNote?: string | null; idempotent?: boolean }>(
      client,
      'v1_notice_close',
      { p_notice_id: input.noticeId, p_note: input.note ?? null },
    ),

  myNotices: (client: RpcClient, options: { includeAcked?: boolean; limit?: number } = {}) =>
    callAurora<MyNoticesData>(client, 'v1_my_notices', {
      p_include_acked: options.includeAcked ?? false,
      p_limit: options.limit ?? 10,
    }),

  ackNotice: (client: RpcClient, input: { noticeId: string; state: string; note?: string | null }) =>
    callAurora<NoticeAckData>(client, 'v1_ack_notice', {
      p_notice_id: input.noticeId,
      p_state: input.state,
      p_note: input.note ?? null,
    }),

  getOpsSummary: (client: RpcClient) => callAurora<OpsSummaryData>(client, 'v1_get_ops_summary'),

  getBriefing: (client: RpcClient, forDate?: string | null) =>
    callAurora<BriefingData>(client, 'v1_briefing', { p_for_date: forDate ?? null }),

  listWorkspacesGoals: (client: RpcClient, kind?: string | null, limit = 100) =>
    callAurora<WorkspaceGoalListData>(client, 'v1_list_workspaces_goals', {
      p_kind: kind ?? null,
      p_limit: limit,
    }),

  createWorkspace: (client: RpcClient, input: { name: string; slug?: string | null; description?: string | null }) =>
    callAurora<CreateWorkspaceData>(client, 'v1_create_workspace', {
      p_name: input.name,
      p_slug: input.slug ?? null,
      p_description: input.description ?? null,
    }),

  createProject: (
    client: RpcClient,
    input: { workspaceId: string; name: string; description?: string | null },
  ) =>
    callAurora<CreateProjectData>(client, 'v1_create_project', {
      p_workspace_id: input.workspaceId,
      p_name: input.name,
      p_description: input.description ?? null,
    }),

  createGoal: (client: RpcClient, input: GoalCreateInput) =>
    callAurora<CreateGoalData>(client, 'v1_create_goal', {
      p_workspace_id: input.workspaceId,
      p_title: input.title,
      p_description: input.description ?? null,
      p_kpi: input.kpi ?? null,
      p_baseline: input.baseline,
      p_target: input.target,
      p_unit: input.unit ?? null,
      p_direction: input.direction ?? 'increase',
      p_period_start: input.periodStart ?? null,
      p_period_end: input.periodEnd ?? null,
      p_owner_entity_id: input.ownerEntityId ?? null,
      p_evidence: input.evidence ?? [],
    }),

  recordGoalMeasurement: (
    client: RpcClient,
    input: { goalId: string; value: number; measuredAt?: string | null; evidence?: unknown[]; note?: string | null },
  ) =>
    callAurora<GoalMeasurementData>(client, 'v1_record_goal_measurement', {
      p_goal_id: input.goalId,
      p_value: input.value,
      p_measured_at: input.measuredAt ?? null,
      p_evidence: input.evidence ?? [],
      p_note: input.note ?? null,
    }),

  listAdminTasks: (
    client: RpcClient,
    filter: {
      status?: string | null
      kind?: string | null
      readyOnly?: boolean
      query?: string | null
      threadId?: string | null
      limit?: number
      offset?: number
    } = {},
  ) =>
    callAurora<AdminTaskListData>(client, 'v1_list_tasks', {
      p_status: filter.status ?? null,
      p_kind: filter.kind ?? null,
      p_ready_only: filter.readyOnly ?? false,
      p_query: filter.query ?? null,
      p_thread_id: filter.threadId ?? null,
      p_limit: filter.limit ?? 25,
      p_offset: filter.offset ?? 0,
    }),

  listThreads: (client: RpcClient, query?: string | null, limit = 25, offset = 0) =>
    callAurora<ThreadListData>(client, 'v1_list_threads', {
      p_query: query ?? null,
      p_limit: limit,
      p_offset: offset,
    }),

  getAgentDetail: (client: RpcClient, agentId: string) =>
    callAurora<AgentDetailData>(client, 'v1_get_agent_detail', { p_agent_id: agentId }),

  getSettings: (client: RpcClient) => callAurora<SettingsData>(client, 'v1_get_settings'),

  emergencyStop: (
    client: RpcClient,
    input: { scope?: 'global' | 'binding'; targetId?: string | null; reason?: string | null },
  ) =>
    callAurora<{ stop: { scope: string; targetId: string | null; reason: string | null; version: number; active: boolean } }>(
      client,
      'v1_emergency_stop',
      {
        p_scope: input.scope ?? 'global',
        p_target_id: input.targetId ?? null,
        p_reason: input.reason ?? null,
      },
    ),

  clearEmergencyStop: (client: RpcClient, reason?: string | null) =>
    callAurora<{ clearedVersion: number }>(client, 'v1_clear_emergency_stop', {
      p_reason: reason ?? null,
    }),

  listEvents: (
    client: RpcClient,
    filter: { eventType?: string | null; severity?: string | null; limit?: number } = {},
  ) =>
    callAurora<AuditEventListData>(client, 'v1_list_events', {
      p_event_type: filter.eventType ?? null,
      p_severity: filter.severity ?? null,
      p_limit: filter.limit ?? 50,
    }),

  setNotificationPreferences: (
    client: RpcClient,
    input: {
      quietStart?: string | null
      quietEnd?: string | null
      timezone?: string | null
      criticalBypass?: boolean | null
      channels?: Record<string, boolean> | null
    },
  ) =>
    callAurora<{ notifications: NotificationSettingsData }>(
      client,
      'v1_set_notification_preferences',
      {
        p_quiet_start: input.quietStart ?? null,
        p_quiet_end: input.quietEnd ?? null,
        p_timezone: input.timezone ?? null,
        p_critical_bypass: input.criticalBypass ?? null,
        p_channels: input.channels ?? null,
      },
    ),

  // --- P7 free-quota budget, backups, retention and release gates -----------
  getResourceBudget: (client: RpcClient) =>
    callAurora<ResourceBudgetData>(client, 'v1_get_resource_budget'),

  setProtectMode: (client: RpcClient, input: { active: boolean; reason?: string | null }) =>
    callAurora<{ protectMode: ProtectModeState }>(client, 'v1_set_protect_mode', {
      p_active: input.active,
      p_reason: input.reason ?? null,
    }),

  listBackupManifests: (client: RpcClient, limit = 25) =>
    callAurora<BackupManifestListData>(client, 'v1_list_backup_manifests', { p_limit: limit }),

  recordBackupManifest: (client: RpcClient, input: BackupManifestInput) =>
    callAurora<{ manifest: BackupManifest; backup: BackupStatus; note: string }>(
      client,
      'v1_record_backup_manifest',
      {
        p_file_name: input.fileName,
        p_schema_version: input.schemaVersion,
        p_export_at: input.exportAt,
        p_checksum_sha256: input.checksumSha256,
        p_size_bytes: input.sizeBytes,
        p_backup_kind: input.backupKind ?? 'incremental',
        p_storage: input.storage ?? 'user_pc',
        p_key_reference: input.keyReference ?? null,
        p_table_counts: input.tableCounts ?? {},
        p_note: input.note ?? null,
        p_restore_tested: input.restoreTested ?? false,
      },
    ),

  verifyBackupManifest: (
    client: RpcClient,
    input: {
      manifestId: string
      verified: boolean
      checksumSha256?: string | null
      restoreTested?: boolean
      note?: string | null
    },
  ) =>
    callAurora<{ manifest: BackupManifest; backup: BackupStatus }>(
      client,
      'v1_verify_backup_manifest',
      {
        p_manifest_id: input.manifestId,
        p_verified: input.verified,
        p_checksum_sha256: input.checksumSha256 ?? null,
        p_restore_tested: input.restoreTested ?? false,
        p_note: input.note ?? null,
      },
    ),

  applyRetentionPolicy: (client: RpcClient, input: { apply?: boolean; limit?: number } = {}) =>
    callAurora<RetentionData>(client, 'v1_apply_retention_policy', {
      p_limit: input.limit ?? 100,
      p_apply: input.apply ?? false,
    }),

  recordReleaseGate: (client: RpcClient, input: ReleaseGateInput) =>
    callAurora<{ gate: ReleaseGate }>(client, 'v1_record_release_gate', {
      p_gate_type: input.gateType,
      p_status: input.status,
      p_summary: input.summary,
      p_pr_number: input.prNumber ?? null,
      p_commit_sha: input.commitSha ?? null,
      p_branch: input.branch ?? null,
      p_environment: input.environment ?? null,
      p_evidence: input.evidence ?? [],
      p_note: input.note ?? null,
    }),

  listReleaseGates: (client: RpcClient, input: { limit?: number; gateType?: string | null } = {}) =>
    callAurora<ReleaseGateListData>(client, 'v1_list_release_gates', {
      p_limit: input.limit ?? 25,
      p_gate_type: input.gateType ?? null,
    }),

  // P8 — legacy migration ledger (§14.2, T26). Import and comparison are
  // read-only on the legacy side; the cutover is one unit at a time.
  importLegacyBatch: (client: RpcClient, input: LegacyImportInput) =>
    callAurora<LegacyImportResult>(client, 'v1_import_legacy_batch', {
      p_batch_key: input.batchKey,
      p_source_system: input.sourceSystem ?? 'event-entries',
      p_items: input.items,
      p_label: input.label ?? null,
      p_note: input.note ?? null,
      p_request_id: input.requestId ?? null,
    }),

  recordShadowComparison: (
    client: RpcClient,
    input: {
      itemId: string
      fields: LegacyComparisonField[]
      note?: string | null
      requestId?: string | null
    },
  ) =>
    callAurora<{ comparison: LegacyComparison; item: LegacyMigrationItem; note: string }>(
      client,
      'v1_record_shadow_comparison',
      {
        p_item_id: input.itemId,
        p_fields: input.fields,
        p_note: input.note ?? null,
        p_request_id: input.requestId ?? null,
      },
    ),

  approveCutoverUnit: (
    client: RpcClient,
    input: {
      itemId: string
      reason: string
      legacyStopped: boolean
      activate?: boolean
      expectedVersion?: number | null
      requestId?: string | null
    },
  ) =>
    callAurora<LegacyCutoverResult>(client, 'v1_approve_cutover_unit', {
      p_item_id: input.itemId,
      p_reason: input.reason,
      p_legacy_stopped: input.legacyStopped,
      p_activate: input.activate ?? true,
      p_expected_version: input.expectedVersion ?? null,
      p_request_id: input.requestId ?? null,
    }),

  rollbackCutoverUnit: (
    client: RpcClient,
    input: { itemId: string; reason: string; expectedVersion?: number | null; requestId?: string | null },
  ) =>
    callAurora<LegacyCutoverResult>(client, 'v1_rollback_cutover_unit', {
      p_item_id: input.itemId,
      p_reason: input.reason,
      p_expected_version: input.expectedVersion ?? null,
      p_request_id: input.requestId ?? null,
    }),

  setLegacySourceVerified: (
    client: RpcClient,
    input: { itemId: string; verified: boolean; note?: string | null },
  ) =>
    callAurora<{ item: LegacyMigrationItem; note: string }>(client, 'v1_set_legacy_source_verified', {
      p_item_id: input.itemId,
      p_verified: input.verified,
      p_note: input.note ?? null,
    }),

  listMigrationBatches: (
    client: RpcClient,
    input: { limit?: number; batchId?: string | null; includeItems?: boolean } = {},
  ) =>
    callAurora<LegacyMigrationListData>(client, 'v1_list_migration_batches', {
      p_limit: input.limit ?? 25,
      p_batch_id: input.batchId ?? null,
      p_include_items: input.includeItems ?? true,
    }),
}

// ---------------------------------------------------------------------------
// P6 — admin operations centre, alerts, briefing, workspaces and goals
// ---------------------------------------------------------------------------

export type ReportKind =
  | 'result'
  | 'checkpoint_summary'
  | 'verification'
  | 'rebuttal'
  | 'correction'
  | 'briefing'
  | 'message'
  | 'finding'
  | 'notification'
  | 'evaluation'

export interface ReportSource {
  url: string | null
  title: string | null
  sourceType: string | null
  observedAt: string | null
  status: string | null
}

export interface ReportTaskRef {
  id: string
  title: string
  status: string
  kind: string
  risk: string
  verificationLevel: number
  verificationRound: number
}

export interface ReportSummary {
  id: string
  kind: ReportKind | (string & {})
  status: string
  summary: string
  authorEntityId: string
  authorName: string | null
  taskId: string | null
  threadId: string | null
  revisionOf: string | null
  createdAt: string
  updatedAt: string
  task: ReportTaskRef | null
  evidenceCount: number
  sources: ReportSource[]
  bodyPreview: string
  metadata: Record<string, unknown>
}

export interface ReportListData {
  reports: ReportSummary[]
  count: number
  total: number
  offset: number
  limit: number
  nextOffset: number | null
  filters: Record<string, unknown>
}

export interface ReportDetailData {
  report: ReportSummary & {
    body: Record<string, unknown>
    evidence: unknown
    metadata: Record<string, unknown>
  }
  taskDetail: (ReportTaskRef & {
    objective: string | null
    verificationLevelLabel: string
  }) | null
  revisions: { id: string; kind: string; summary: string; authorName: string | null; createdAt: string }[]
  answers: { id: string; kind: string; summary: string; createdAt: string } | null
}

/** §12.3 severity ladder: urgent, important, normal, trend, auto-recorded. */
export type NotificationSeverity = 'critical' | 'important' | 'normal' | 'trend' | 'auto'

export interface NotificationItem {
  id: string
  fingerprint: string
  severity: NotificationSeverity | (string & {})
  category: string
  title: string
  summary: string
  state: 'unread' | 'acknowledged' | 'dismissed' | (string & {})
  requiresAck: boolean
  taskId: string | null
  taskTitle: string | null
  reportId: string | null
  occurrenceCount: number
  firstSeenAt: string
  lastSeenAt: string
  ackedAt: string | null
  snoozedUntil: string | null
  snoozed: boolean
  reopened: boolean
  stillActive: boolean
  /** A45: when the cause was seen to be gone; null while it still holds. */
  resolvedAt?: string | null
  meta: Record<string, unknown>
}

export interface NotificationSettingsData {
  quietStart: string
  quietEnd: string
  timezone: string
  criticalBypass: boolean
  channels: Record<string, boolean>
  version: number
  updatedAt: string
}

export interface NotificationListData {
  notifications: NotificationItem[]
  count: number
  total: number
  offset: number
  limit: number
  nextOffset: number | null
  counts: {
    total: number
    unread: number
    acknowledged: number
    dismissed: number
    bySeverity: Record<NotificationSeverity, number>
  }
  groups: { category: string; count: number; unread: number }[]
  quiet: {
    start: string
    end: string
    timezone: string
    criticalBypass: boolean
    inQuietHours: boolean
    localTime: string
    suppressedCount: number
    note: string
  }
  settings: NotificationSettingsData
  delivery: Record<string, { state: string; note?: string }>
  syncedAt: string
}

/** A34 — 공지·회신 순환. 대상자별 회신 상태는 발행 시점에 굳는다. */
export type NoticeAckState = 'pending' | 'applied' | 'failed' | 'blocked' | 'not_applicable' | 'informed'

export interface NoticeCounts {
  total: number
  pending: number
  applied: number
  failed: number
  blocked: number
  informed: number
  ackRequired?: number
  notApplicable?: number
  acked?: number
}

export interface NoticeListItem {
  id: string
  title: string
  summary: string
  audience: Record<string, unknown>
  requiresAck: boolean
  ackDeadline: string | null
  parentNoticeId: string | null
  status: string
  createdAt: string
  counts: NoticeCounts
}

export interface NoticeListData {
  notices: NoticeListItem[]
  count: number
}

export interface NoticeRecipientRow {
  handle: string | null
  name: string
  role: string
  state: NoticeAckState
  note: string | null
  attempts: number
  ackedAt: string | null
  updatedAt: string
}

export interface NoticeStatusData {
  notice: {
    id: string
    title: string
    summary: string
    audience: Record<string, unknown>
    requiresAck: boolean
    ackDeadline: string | null
    parentNoticeId: string | null
    status: string
    closedAt: string | null
    closeNote: string | null
    createdAt: string
    createdBy: { handle: string | null; name: string } | null
    chainDepth: number
  }
  counts: NoticeCounts
  recipients: NoticeRecipientRow[]
  unacked: string[]
  overdue: string[]
  followups: { id: string; title: string; status: string; createdAt: string; counts: NoticeCounts }[]
}

export interface NoticeCreateData {
  notice: {
    id: string
    title: string
    summary: string
    audience: Record<string, unknown>
    requiresAck: boolean
    ackDeadline: string | null
    parentNoticeId: string | null
    status: string
  }
  recipients: number
}

export interface NoticeFollowupData extends NoticeCreateData {
  parentNoticeId: string
  handles: string[]
}

export interface NoticeAckData {
  noticeId: string
  state: string
  previousState: string
  note: string | null
  attempts: number
  ackedAt: string
  idempotent: boolean
  remainingPending?: number
}

export interface MyNoticeItem {
  id: string
  title: string
  summary: string
  requiresAck: boolean
  ackDeadline: string | null
  overdue: boolean
  state: NoticeAckState
  parentNoticeId: string | null
  createdAt: string
}

export interface MyNoticesData {
  notices: MyNoticeItem[]
  recent: { id: string; title: string; state: NoticeAckState; note: string | null; ackedAt: string | null }[]
  stats: { pending: number; overdue: number; returned: number; capped: boolean }
}

export interface AckNotificationData {
  action: string
  notification: {
    id: string
    state: string
    ackedAt: string | null
    snoozedUntil: string | null
    occurrenceCount: number
  }
}

export type DbUsageBand =
  | 'normal'
  | 'tidy_review'
  | 'long_term_retention'
  | 'backup_verify'
  | 'protect'
  | 'over_limit'
  | 'unobserved'

export interface OpsIncident {
  type: string
  severity: string
  title: string
  detail: string
  taskId?: string
  bindingId?: string
  at: string | null
}

export interface OpsSummaryData {
  observedAt: string
  window: { days: number; hours24: number }
  tasks: {
    readyBacklog: number
    oldestReadyAgeSeconds: number | null
    queue: {
      open: number
      waitingDependency: number
      waitingApproval: number
      claimed: number
      submitted: number
      blocked: number
      oldestOpenAgeSeconds: number | null
      staleLeases: number
      activeLeases: number
    }
  }
  leasing: { claims7d: number; leaseExpired7d: number; timeoutRate: number | null; note: string }
  completion: { measured: boolean; rate: number | null; done7d: number; failed7d: number; note: string }
  retries: { tasksRetried7d: number; retryCount7d: number }
  approvals: { waiting: number; oldestWaitingSeconds: number | null }
  effects: { effectUnknownTasks: number; preparedEffects: number; note: string }
  connections: { verified: number; totalBindings: number; windowHours: number; note: string }
  events: {
    last24h: number
    errorsLast24h: number
    bySeverity: Record<'debug' | 'info' | 'warning' | 'critical', number>
    lastEventAt: string | null
  }
  freeResources: {
    db: {
      observed: boolean
      observedBytes: number | null
      observedAt: string | null
      limitBytes: number
      limitSource: string
      ratio: number | null
      percent: number | null
      band: DbUsageBand | (string & {})
      thresholds: Record<string, number>
    }
    providerQuota: { state: string; note: string }
    /** P7: present from the P7 migration on; older servers simply omit it. */
    protectMode?: ProtectModeState
    note: string
  }
  incidents: OpsIncident[]
  unobservable: string[]
}

export interface BriefingTaskItem {
  id: string
  title: string
  status?: string
  kind?: string
  failureCode?: string | null
  dueAt?: string | null
  priority?: number
  createdAt?: string
  finishedAt?: string | null
  agentName?: string | null
  oldest?: boolean
  at?: string
}

export interface BriefingData {
  forDate: string
  window: { start: string; end: string; timezone: string }
  facts: {
    counts: {
      completed: number
      failures: number
      newReports: number
      verifiedReports: number
      knowledgeActivated: number
      approvalsWaiting: number
      unreadCritical: number
      unreadImportant: number
    }
    completed: BriefingTaskItem[]
    failures: BriefingTaskItem[]
    unfinished: BriefingTaskItem[]
    todayPlan: BriefingTaskItem[]
    freeResource: {
      observed: boolean
      observedBytes: number | null
      limitBytes: number
      percent: number | null
      band: DbUsageBand | (string & {})
    }
  }
  observation: {
    source: string
    aiGenerated: boolean
    aiSummaryAvailable: boolean
    generatedAt: string
    lastEventAt: string | null
    observationDelaySeconds: number | null
    note: string
  }
}

export interface WorkspaceSummary {
  id: string
  name: string
  handle: string | null
  status: string
  description: string | null
  createdAt: string
  projectCount: number
  goalCount: number
}

export interface ProjectSummary {
  id: string
  name: string
  handle: string | null
  status: string
  workspaceId: string | null
  workspaceName: string | null
  description: string | null
  goalCount: number
  createdAt: string
}

export interface GoalProgress {
  measured: boolean
  percent: number | null
  ratio: number | null
  status: 'achieved' | 'on_track' | 'at_baseline' | 'behind' | 'unmeasured' | (string & {})
  note: string
}

export interface GoalSummary {
  id: string
  name: string
  status: string
  workspaceId: string | null
  workspaceName: string | null
  description: string | null
  kpi: string | null
  baseline: number | null
  target: number | null
  unit: string | null
  direction: 'increase' | 'decrease' | (string & {})
  periodStart: string | null
  periodEnd: string | null
  ownerEntityId: string | null
  ownerName: string | null
  evidence: unknown
  measurementCount: number
  latestMeasurement: {
    id: string
    value: number
    measuredAt: string
    note: string | null
    evidence: unknown
    recordedBy: string
  } | null
  progress: GoalProgress
  createdAt: string
  updatedAt: string
}

export interface WorkspaceGoalListData {
  workspaces: WorkspaceSummary[]
  projects: ProjectSummary[]
  goals: GoalSummary[]
  counts: { workspaces: number; projects: number; goals: number }
  permission: { create: string; change: string; note: string }
}

export interface CreateWorkspaceData {
  workspace: { id: string; name: string; handle: string | null; description: string | null; createdAt: string }
}

export interface CreateProjectData {
  project: {
    id: string
    name: string
    workspaceId: string
    workspaceName: string
    description: string | null
  }
}

export interface CreateGoalData {
  goal: GoalSummary
}

export interface GoalMeasurementData {
  measurement: {
    id: string
    goalId: string
    value: number
    measuredAt: string
    note: string | null
    evidence: unknown
    recordedBy: string
  }
  goal: GoalSummary
}

export interface AdminTaskItem {
  id: string
  title: string
  kind: string
  status: string
  priority: number
  objective: string | null
  risk: string
  verificationLevel: number
  verificationRound: number
  claimedBy: string | null
  assignedTo: string | null
  assignedAgentName: string | null
  claimedAgentName: string | null
  lockedUntil: string | null
  lastHeartbeatAt: string | null
  attemptCount: number
  dueAt: string | null
  finishedAt: string | null
  parentTaskId: string | null
  rootTaskId: string | null
  threadId: string | null
  goalId: string | null
  goalTitle: string | null
  failureCode: string | null
  failureReportedAt: string | null
  approvalRequestedAt: string | null
  approvalExpiresAt: string | null
  approvalDecision: string | null
  payloadPreview: string
  hasCheckpoint: boolean
  dependsOn: { id: string; title: string; status: string }[]
  waitingOn: number
  claimable: boolean
  version: number
  createdAt: string
  updatedAt: string
}

export interface AdminTaskListData {
  tasks: AdminTaskItem[]
  count: number
  total: number
  offset: number
  limit: number
  nextOffset: number | null
}

export interface ThreadListItem {
  id: string
  title: string
  status: string
  workspaceId: string | null
  createdAt: string
  messageCount: number
  lastMessageAt: string | null
  lastMessage: string | null
  openTasks: number
  rootTask: { id: string; title: string; status: string } | null
}

export interface ThreadListData {
  threads: ThreadListItem[]
  count: number
  total: number
  offset: number
  limit: number
  nextOffset: number | null
}

export interface AgentDetailData {
  agent: {
    id: string
    name: string
    handle: string | null
    status: string
    role: string
    meta: Record<string, unknown>
    capabilities: string[]
    primaryTasks: string[]
    secondaryTasks: string[]
    instructions: string | null
    createdAt: string
    /** v1_list_agents와 같은 정의의 최근 접속 시각·출처(관리자 전용). */
    lastSeenAt?: string | null
    lastSeenSource?: 'heartbeat' | 'event' | 'login' | (string & {}) | null
    lastSeenRestricted?: boolean
  }
  bindings: BindingSummary[]
  recentTasks: AdminTaskItem[]
  evaluations: EvaluationSummary[]
  memory: { total: number; active: number; disputed: number }
  lastSeenSources?: Record<string, string>
  permission: Record<string, string>
}

export interface PolicySummary {
  policyKey: string
  kind: string
  state: string
  version: number
  data: Record<string, unknown>
  approvedBy: string | null
  expiresAt: string | null
  createdAt: string
}

export interface SettingsData {
  entity: { id: string; name: string; handle: string | null; role: string; status: string }
  policies: PolicySummary[]
  emergencyStop: {
    scope: string
    targetId: string | null
    reason: string | null
    version: number
    activatedAt: string
  } | null
  notifications: NotificationSettingsData
  delivery: Record<string, { state: string; note?: string }>
  freeResource: {
    observed: boolean
    observedBytes: number | null
    limitBytes: number
    percent: number | null
    band: DbUsageBand | (string & {})
  }
  /** P7: present from the P7 migration on; older servers simply omit it. */
  protectMode?: ProtectModeState
  securityNotes: string[]
}

export interface AuditEvent {
  id: string
  eventType: string
  severity: string
  actorEntityId: string | null
  actorName: string | null
  targetType: string | null
  targetId: string | null
  payload: Record<string, unknown>
  occurredAt: string
}

export interface AuditEventListData {
  events: AuditEvent[]
  count: number
  limit: number
  note: string
}

export interface ReportFilter {
  kind?: string | null
  status?: string | null
  taskId?: string | null
  threadId?: string | null
  from?: string | null
  to?: string | null
  query?: string | null
  limit?: number
  offset?: number
}

export interface GoalCreateInput {
  workspaceId: string
  title: string
  description?: string | null
  kpi?: string | null
  baseline: number
  target: number
  unit?: string | null
  direction?: 'increase' | 'decrease'
  periodStart?: string | null
  periodEnd?: string | null
  ownerEntityId?: string | null
  evidence?: unknown[]
}

// ---------------------------------------------------------------------------
// P7 — free-quota budget, protect mode, encrypted backups and release gates
// (§13.1~§13.3, T19·T20·T25)
// ---------------------------------------------------------------------------

export type ResourceStage =
  | 'normal'
  | 'review_cleanup'
  | 'archive_start'
  | 'backup_cleanup'
  | 'protect_mode'
  | 'over_limit'
  | 'unobserved'

export interface ProtectModeState {
  active: boolean
  source: 'none' | 'manual' | 'auto_db_ratio' | 'auto_and_manual' | (string & {})
  stage: ResourceStage | (string & {})
  observed: boolean
  ratio: number | null
  percent: number | null
  manual: {
    active: boolean
    reason: string | null
    actorName: string | null
    updatedAt: string | null
    version: number
  }
  gated: string[]
  note: string
}

export interface ResourceGate {
  category: string
  label: string
  state: 'open' | 'closed' | (string & {})
  allowed: boolean
  enforcedBy: string
  note: string
}

export interface ProviderQuota {
  name: string
  state: string
  note?: string
  observedBytes?: number | null
  limitBytes?: number
}

export interface BackupStatus {
  total: number
  unverified: number
  failed: number
  restoreTested: number
  latestManifestId: string | null
  latestExportAt: string | null
  latestState: string
  verifiedManifestId: string | null
  verifiedExportAt: string | null
  verifiedAt: string | null
  verifiedRestoreTested: boolean
  nextDailyDueAt: string | null
  state: 'missing' | 'failed_present' | 'unverified_present' | 'verified_present' | (string & {})
  note: string
}

export interface BackupManifest {
  id: string
  backupKind: 'full' | 'incremental' | (string & {})
  storage: string
  fileName: string
  sizeBytes: number
  schemaVersion: string
  exportAt: string
  checksumSha256: string
  encryption: string
  keyReference: string | null
  tableCounts: Record<string, number>
  verificationState: 'unverified' | 'verified' | 'failed' | (string & {})
  verifiedAt: string | null
  verifiedBy: string | null
  restoreTested: boolean
  restoreTestedAt: string | null
  note: string | null
  createdAt: string
}

export interface BackupManifestListData {
  manifests: BackupManifest[]
  count: number
  total: number
  limit: number
  status: BackupStatus
  note: string
}

export interface BackupManifestInput {
  fileName: string
  schemaVersion: string
  exportAt: string
  checksumSha256: string
  sizeBytes: number
  backupKind?: 'full' | 'incremental'
  storage?: 'user_pc' | 'user_drive' | 'local_dev' | 'other'
  keyReference?: string | null
  tableCounts?: Record<string, number>
  note?: string | null
  restoreTested?: boolean
}

export interface ResourceBudgetData {
  observedAt: string
  db: {
    observed: boolean
    observedBytes: number | null
    limitBytes: number
    limitSource: string
    ratio: number | null
    percent: number | null
    stage: ResourceStage | (string & {})
    stages: string[]
    thresholds: Record<string, number>
  }
  protectMode: ProtectModeState
  gates: ResourceGate[]
  providerQuotas: ProviderQuota[]
  backup: BackupStatus
  retention: {
    reportRetentionDays: number
    allowed: boolean
    requiresVerifiedBackup: boolean
    note: string
  }
  nextSteps: string[]
  unobservable: string[]
}

export interface RetentionData {
  mode: 'dry_run' | 'applied' | (string & {})
  retentionDays: number
  cutoff: string
  candidates: { total: number; byKind: Record<string, number>; oldestAt: string | null; ids?: string[] }
  deleted: number
  protected: Record<string, number>
  backup: BackupStatus
  note: string
}

export type ReleaseGateType = 'pr' | 'ci' | 'review' | 'deploy' | 'rollback' | 'smoke'
export type ReleaseGateStatus = 'pending' | 'passed' | 'failed' | 'skipped'

export interface ReleaseGate {
  id: string
  gateType: ReleaseGateType | (string & {})
  status: ReleaseGateStatus | (string & {})
  prNumber: number | null
  commitSha: string | null
  branch: string | null
  environment: string | null
  summary: string
  evidence: unknown[]
  recordedBy: string | null
  recordedAt: string
}

export interface ReleaseGateListData {
  gates: ReleaseGate[]
  count: number
  total: number
  limit: number
  lastPassedDeployAt: string | null
  lastPassedDeployCommit: string | null
  lastPassedRollbackAt: string | null
  rollbackAfterLastDeploy: boolean | null
  note: string
}

export interface ReleaseGateInput {
  gateType: ReleaseGateType
  status: ReleaseGateStatus
  summary: string
  prNumber?: number | null
  commitSha?: string | null
  branch?: string | null
  environment?: 'local' | 'ci' | 'staging' | 'production' | 'preview' | null
  evidence?: unknown[]
  note?: string | null
}

// ---------------------------------------------------------------------------
// P8 — legacy migration ledger (§14.2, T26)
// ---------------------------------------------------------------------------

export type LegacyMigrationStage =
  | 'imported_readonly'
  | 'shadow_compared'
  | 'cutover_approved'
  | 'active_in_aurora'
  | 'rolled_back'

export type LegacyActionKind = 'respond' | 'publish' | 'track' | 'none'

export interface LegacyComparisonField {
  field: string
  legacy: string | number | boolean | null
  aurora: string | number | boolean | null
}

export interface LegacyComparisonDifference {
  field: string
  legacyType: string
  auroraType: string
  legacy: unknown
  aurora: unknown
}

export interface LegacyComparison {
  id: string
  result: 'match' | 'mismatch' | (string & {})
  fieldsCompared: number
  fieldsMatched: number
  differences: LegacyComparisonDifference[]
  note: string | null
  comparedAt: string
}

export interface LegacyMigrationItem {
  id: string
  batchId: string
  sourceSystem: string
  sourceId: string
  sourceHash: string
  sourceVerified: boolean
  stage: LegacyMigrationStage | (string & {})
  actionKind: LegacyActionKind | (string & {})
  effectKey: string | null
  idempotencyKey: string
  taskId: string | null
  taskStatus: TaskStatus | null
  taskTitle: string | null
  taskDueAt: string | null
  knowledgeId: string | null
  title: string | null
  url: string | null
  deadline: string | null
  category: string | null
  legacyStatus: string | null
  latestComparison: LegacyComparison | null
  cutoverApprovedAt: string | null
  activatedAt: string | null
  rolledBackAt: string | null
  rollbackReason: string | null
  version: number
  createdAt: string
  updatedAt: string
  canApprove: boolean
  approveBlockers: string[]
}

export interface LegacyMigrationCounts {
  total: number
  importedReadonly: number
  shadowCompared: number
  cutoverApproved: number
  activeInAurora: number
  rolledBack: number
  sourceVerified: number
  mismatched: number
  readyForCutover: number
}

export interface LegacyMigrationBatch {
  id: string
  batchKey: string
  sourceSystem: string
  label: string | null
  stage: LegacyMigrationStage | (string & {})
  note: string | null
  createdAt: string
  updatedAt: string
  version: number
  counts: LegacyMigrationCounts
  items: LegacyMigrationItem[]
}

export interface LegacyMigrationListData {
  batches: LegacyMigrationBatch[]
  count: number
  totalBatches: number
  totalItems: number
  totals: Partial<LegacyMigrationCounts> & { items?: number }
  limit: number
  note: string
}

export interface LegacyItemInput {
  sourceId: string
  title: string
  sourceHash?: string
  sourceVerified?: boolean
  actionKind?: LegacyActionKind
  effectKey?: string | null
  priority?: number
  dueAt?: string | null
  url?: string | null
  deadline?: string | null
  category?: string | null
  status?: string | null
  result?: string | null
  owner?: string | null
  note?: string | null
  body?: string | null
  legacy?: Record<string, unknown>
}

export interface LegacyImportInput {
  batchKey: string
  sourceSystem?: string
  items: LegacyItemInput[]
  label?: string | null
  note?: string | null
  requestId?: string | null
}

export interface LegacyImportResult {
  batch: {
    id: string
    batchKey: string
    sourceSystem: string
    label: string | null
    stage: string
    version: number
    createdAt: string
  }
  imported: number
  duplicate: number
  sourceChanged: number
  refused: number
  items: {
    sourceId: string | null
    outcome: string
    reason?: string
    itemId?: string
    taskId?: string
    stage?: string
    effectKey?: string | null
  }[]
  readOnly: boolean
  legacyTouched: boolean
  note: string
}

export interface LegacyCutoverResult {
  item: LegacyMigrationItem
  applied: boolean
  alreadyActive?: boolean
  alreadyRolledBack?: boolean
  taskStatus: TaskStatus | null
  taskStateKept?: boolean
  note: string
}
