import { auroraApi, type AdminTaskItem, type AgentSummary, type ApiEnvelope, type RpcClient } from '../../lib/auroraApi'
import { appsByAgent, type RoomApp } from './appIcons'

export type RoomTask = Pick<AdminTaskItem, 'id' | 'title' | 'objective' | 'kind' | 'status' | 'claimedBy' | 'assignedTo' | 'lockedUntil' | 'updatedAt'>
export type Activity = '선점 중' | '임대 만료' | '임대 미확인' | '배정 대기'
export interface Seat {
  agent: AgentSummary
  apps: RoomApp[]
  tasks: { task: RoomTask; activity: Activity }[]
}

interface RoomSnapshot {
  seats: Seat[]
  readAt: number
  partial: boolean
  /** v1_list_bindings는 한 번에 100건만 돌려주므로, 꽉 찬 응답은 잘렸을 수 있다. */
  appsTruncated: boolean
}

const BINDING_LIMIT = 100

const order: Record<Activity, number> = { '선점 중': 0, '임대 만료': 1, '임대 미확인': 2, '배정 대기': 3 }

export function seatAgents(agents: AgentSummary[], tasks: RoomTask[], readAt: number, apps = new Map<string, RoomApp[]>()): Seat[] {
  const seats = agents.map((agent): Seat => ({ agent, apps: apps.get(agent.id) ?? [], tasks: [] }))
  const byId = new Map(seats.map((seat) => [seat.agent.id, seat]))
  // A claim can move between the two reads. Use the newest observation of its ID once.
  const latest = new Map<string, RoomTask>()
  for (const task of tasks) {
    const previous = latest.get(task.id)
    if (!previous || Date.parse(task.updatedAt) > Date.parse(previous.updatedAt)) latest.set(task.id, task)
  }
  for (const task of latest.values()) {
    if (task.status === 'open' && task.assignedTo) {
      byId.get(task.assignedTo)?.tasks.push({ task, activity: '배정 대기' })
    } else if (task.status === 'claimed' && task.claimedBy) {
      const expires = Date.parse(task.lockedUntil ?? '')
      const activity = !Number.isFinite(expires) ? '임대 미확인' : expires <= readAt ? '임대 만료' : '선점 중'
      byId.get(task.claimedBy)?.tasks.push({ task, activity })
    }
  }
  for (const seat of seats) seat.tasks.sort((a, b) => order[a.activity] - order[b.activity])
  return seats.sort((a, b) => (a.tasks.length ? order[a.tasks[0].activity] : 4) - (b.tasks.length ? order[b.tasks[0].activity] : 4))
}

// Never scan completed work. Bound pagination to the size of the first read.
async function readQueue(client: RpcClient, status: 'claimed' | 'open'): Promise<ApiEnvelope<{ tasks: RoomTask[]; partial: boolean }>> {
  const tasks = new Map<string, RoomTask>()
  let initialTotal: number | undefined
  let partial = false
  let offset = 0
  for (;;) {
    const page = await auroraApi.listAdminTasks(client, { status, offset, limit: 100 })
    if (!page.ok || !page.data) return { ...page, data: null }
    const { total, nextOffset } = page.data
    initialTotal ??= total
    if (total !== initialTotal) partial = true
    for (const { id, title, objective, kind, status: rowStatus, claimedBy, assignedTo, lockedUntil, updatedAt } of page.data.tasks) {
      tasks.set(id, { id, title, objective, kind, status: rowStatus, claimedBy, assignedTo, lockedUntil, updatedAt })
    }
    if (typeof nextOffset !== 'number' || !Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset >= initialTotal) {
      return { ...page, data: { tasks: [...tasks.values()], partial: partial || tasks.size !== total || nextOffset !== null } }
    }
    offset = nextOffset
  }
}

export async function readRoom(client: RpcClient): Promise<ApiEnvelope<RoomSnapshot>> {
  const [roster, claims, assignments, bindings] = await Promise.all([
    auroraApi.listAgents(client, 100), readQueue(client, 'claimed'), readQueue(client, 'open'),
    auroraApi.listBindings(client, { limit: BINDING_LIMIT }),
  ])
  if (!roster.ok || !roster.data) return { ...roster, data: null }
  if (!claims.ok || !claims.data) return { ...claims, data: null }
  if (!assignments.ok || !assignments.data) return { ...assignments, data: null }
  const readAt = Date.now()
  const boundApps = bindings.ok ? bindings.data?.bindings ?? [] : []
  return {
    ...roster,
    data: {
      seats: seatAgents(roster.data.agents, [...claims.data.tasks, ...assignments.data.tasks], readAt,
        appsByAgent(boundApps)),
      readAt,
      partial: claims.data.partial || assignments.data.partial,
      // 응답이 한도와 같으면 더 있을 수 있다 — 조용히 빠지지 않게 표시한다.
      appsTruncated: bindings.ok && boundApps.length >= BINDING_LIMIT,
    },
  }
}
