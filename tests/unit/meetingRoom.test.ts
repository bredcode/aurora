import { describe, expect, it, vi } from 'vitest'
import { readRoom, seatAgents, type RoomTask } from '../../src/features/meeting/room'
import type { AgentSummary, RpcClient } from '../../src/lib/auroraApi'

const roster: AgentSummary[] = ['a', 'b'].map((id) => ({ id, name: '동명', handle: id, kind: 'agent', status: 'active' }))
const at = Date.parse('2026-12-13T03:00:00Z')
const task: RoomTask = {
  id: 't', title: '업무', objective: null, kind: 'PLAN', status: 'claimed', claimedBy: 'b', assignedTo: 'a',
  lockedUntil: '2026-12-13T04:00:00Z', updatedAt: '2026-12-13T02:00:00Z',
}
const ok = (data: unknown) => ({ data: { ok: true, code: 'OK', message: 'OK', data }, error: null })

describe('meeting room read contract', () => {
  it('matches duplicate names by the actual claimant, and only shows explicitly assigned open work', () => {
    const seats = seatAgents(roster, [task, { ...task, id: 'next', status: 'open' },
      { ...task, id: 'unassigned', status: 'open', assignedTo: null }, { ...task, id: 'done', status: 'done' }], at)
    expect(seats.map(({ agent, tasks }) => [agent.id, tasks.map(({ activity }) => activity)])).toEqual([
      ['b', ['선점 중']], ['a', ['배정 대기']],
    ])
  })

  it('shows expired and undated leases separately and deduplicates transitions between pages', () => {
    const seats = seatAgents(roster, [
      { ...task, lockedUntil: new Date(at).toISOString() },
      { ...task, id: 'missing', lockedUntil: null },
      { ...task, status: 'open', updatedAt: '2026-12-13T01:59:00Z' },
    ], at)
    expect(seats[0].tasks.map(({ activity }) => activity)).toEqual(['임대 만료', '임대 미확인'])
    expect(seats[1].tasks).toHaveLength(0)
  })

  it('continues a paged queue and excludes completed history from RPC requests', async () => {
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'v1_list_agents') return ok({ agents: roster })
      expect(name).toBe('v1_list_tasks')
      expect(['claimed', 'open']).toContain(args.p_status)
      if (args.p_status === 'open') return ok({ tasks: [], total: 0, nextOffset: null })
      if (args.p_offset === 0) {
        return ok({ tasks: Array.from({ length: 100 }, (_, i) => ({ ...task, id: String(i) })), total: 101, nextOffset: 100 })
      }
      return ok({ tasks: [task], total: 101, nextOffset: null })
    })
    const answer = await readRoom({ rpc } as unknown as RpcClient)
    expect(answer.data?.seats[0].tasks).toHaveLength(101)
    expect(answer.data?.partial).toBe(false)
    expect(rpc).toHaveBeenCalledTimes(4)
  })

  it('propagates denied or unavailable reads instead of reporting idle agents', async () => {
    const rpc = vi.fn(async (name: string) => name === 'v1_list_agents' ? ok({ agents: roster }) :
      { data: { ok: false, code: 'FORBIDDEN', message: '조회 거절', data: null }, error: null })
    expect(await readRoom({ rpc } as unknown as RpcClient)).toMatchObject({ code: 'FORBIDDEN', data: null })
  })
})
