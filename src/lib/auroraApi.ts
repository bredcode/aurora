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
}

export interface EntitySummary {
  id: string
  role: 'admin' | 'agent' | 'viewer' | (string & {})
  kind: string
  name: string
  handle: string | null
  status: string
}

export type TaskStatus = 'open' | 'claimed' | 'submitted' | 'done' | 'blocked' | 'cancelled'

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
}

export interface TaskListData {
  tasks: TaskSummary[]
  count: number
}

export interface ClaimData {
  task: TaskSummary
  leaseExpiresAt: string | null
  reconnected: boolean
}

export interface SubmitData {
  reportId: string
  taskStatus: string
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
  return {
    ok: envelope.ok,
    code: envelope.code,
    message: typeof envelope.message === 'string' ? envelope.message : '',
    data: (envelope.data as T | null) ?? null,
    requestId: typeof envelope.requestId === 'string' ? envelope.requestId : null,
  }
}

export const auroraApi = {
  whoami: (client: RpcClient) => callAurora<WhoamiData>(client, 'v1_whoami'),

  listAgentTasks: (client: RpcClient, status?: TaskStatus | null) =>
    callAurora<TaskListData>(client, 'v1_list_agent_tasks', { p_status: status ?? null }),

  claimTask: (client: RpcClient, taskId: string) =>
    callAurora<ClaimData>(client, 'v1_claim_task', { p_task_id: taskId }),

  submitTaskResult: (client: RpcClient, input: SubmitInput) =>
    callAurora<SubmitData>(client, 'v1_submit_task_result', {
      p_task_id: input.taskId,
      p_summary: input.summary,
      p_result: input.result,
    }),

  createSmokeTask: (client: RpcClient, title: string, payload: Record<string, unknown> = {}) =>
    callAurora<CreateSmokeTaskData>(client, 'v1_create_smoke_task', {
      p_title: title,
      p_payload: payload,
    }),
}

export { SCHEMA_NOT_DEPLOYED_MESSAGE, NETWORK_ERROR_MESSAGE }
