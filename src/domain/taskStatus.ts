/**
 * Task status machine — UI mirror of MASTER_SPEC.md §5.1.
 *
 * This is a convenience/validation aid only. The authoritative transition
 * check lives in the server RPC (P2); the UI must never assume that a
 * transition shown here as allowed will be accepted, and must never write a
 * status itself.
 */

export const TASK_STATUSES = [
  'DRAFT',
  'WAITING_DEPENDENCY',
  'WAITING_APPROVAL',
  'READY',
  'LEASED',
  'RUNNING',
  'VERIFY_PENDING',
  'RETRY_WAIT',
  'EFFECT_UNKNOWN',
  'DISPUTED',
  'SUCCEEDED',
  'FAILED',
  'BLOCKED',
  'CANCELLED',
] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  DRAFT: ['WAITING_DEPENDENCY', 'WAITING_APPROVAL', 'READY', 'CANCELLED'],
  WAITING_DEPENDENCY: ['READY', 'BLOCKED', 'CANCELLED'],
  WAITING_APPROVAL: ['READY', 'CANCELLED', 'BLOCKED'],
  READY: ['LEASED', 'CANCELLED', 'BLOCKED'],
  LEASED: ['RUNNING', 'READY', 'RETRY_WAIT', 'BLOCKED'],
  RUNNING: ['VERIFY_PENDING', 'SUCCEEDED', 'RETRY_WAIT', 'EFFECT_UNKNOWN', 'BLOCKED', 'CANCELLED'],
  VERIFY_PENDING: ['SUCCEEDED', 'RETRY_WAIT', 'DISPUTED', 'BLOCKED'],
  RETRY_WAIT: ['READY', 'BLOCKED', 'FAILED'],
  EFFECT_UNKNOWN: ['SUCCEEDED', 'READY', 'BLOCKED'],
  DISPUTED: ['VERIFY_PENDING', 'SUCCEEDED', 'BLOCKED'],
  SUCCEEDED: [],
  FAILED: [],
  BLOCKED: ['READY', 'CANCELLED', 'FAILED'],
  CANCELLED: [],
}

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['SUCCEEDED', 'FAILED', 'CANCELLED']

export function isTerminalStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status)
}

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to)
}

export const TASK_STATUS_LABEL_KO: Record<TaskStatus, string> = {
  DRAFT: '기획 초안',
  WAITING_DEPENDENCY: '선행 업무 대기',
  WAITING_APPROVAL: '승인 대기',
  READY: '실행 가능',
  LEASED: '선점됨',
  RUNNING: '수행 중',
  VERIFY_PENDING: '검증 대기',
  RETRY_WAIT: '재시도 대기',
  EFFECT_UNKNOWN: '외부 효과 불명확',
  DISPUTED: '검증 이견',
  SUCCEEDED: '완료 확인',
  FAILED: '실패',
  BLOCKED: '차단',
  CANCELLED: '취소',
}

/**
 * Operational status graph — the lowercase statuses the server actually stores
 * and enforces (P2–P4). This is a mirror of `app_private.task_transition_allowed`
 * and of `public.v1_task_state_machine()`; `tests/integration/migrations.test.ts`
 * compares the two so they cannot drift apart silently.
 *
 * The §5.1 list above stays as the specification vocabulary (the server's queue
 * collapses several of those states: READY→open, LEASED→claimed, RUNNING→claimed,
 * VERIFY_PENDING→submitted, SUCCEEDED→done).
 */
export const OPERATIONAL_TASK_STATUSES = [
  'waiting_dependency',
  'waiting_approval',
  'open',
  'claimed',
  'submitted',
  'done',
  'blocked',
  'cancelled',
  'failed',
] as const

export type OperationalTaskStatus = (typeof OPERATIONAL_TASK_STATUSES)[number]

export const OPERATIONAL_TASK_TRANSITIONS: Record<
  OperationalTaskStatus,
  readonly OperationalTaskStatus[]
> = {
  waiting_dependency: ['open', 'blocked', 'cancelled'],
  waiting_approval: ['done', 'open', 'blocked', 'cancelled'],
  open: ['claimed', 'blocked', 'cancelled'],
  claimed: ['submitted', 'open', 'blocked', 'cancelled', 'failed'],
  submitted: ['done', 'open', 'blocked', 'cancelled', 'waiting_approval'],
  done: [],
  blocked: ['open', 'cancelled'],
  cancelled: [],
  failed: [],
}

export const OPERATIONAL_TERMINAL_STATUSES: readonly OperationalTaskStatus[] = [
  'done',
  'cancelled',
  'failed',
]

export const OPERATIONAL_TASK_STATUS_LABEL_KO: Record<OperationalTaskStatus, string> = {
  waiting_dependency: '선행 업무 대기',
  waiting_approval: '승인 대기',
  open: '실행 가능',
  claimed: '선점됨',
  submitted: '검증·검수 대기',
  done: '완료 확인',
  blocked: '차단',
  cancelled: '취소',
  failed: '실패',
}

export function isOperationalStatus(value: string): value is OperationalTaskStatus {
  return (OPERATIONAL_TASK_STATUSES as readonly string[]).includes(value)
}
