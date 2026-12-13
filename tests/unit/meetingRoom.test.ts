import { describe, expect, it, vi } from 'vitest'
import { readRoom, seatAgents, type RoomTask } from '../../src/features/meeting/room'
import { appsByAgent } from '../../src/features/meeting/appIcons'
import type { AgentSummary, RpcClient } from '../../src/lib/auroraApi'

const roster: AgentSummary[] = ['a', 'b'].map((id) => ({ id, name: '동명', handle: id, kind: 'agent', status: 'active' }))
const at = Date.parse('2026-12-13T03:00:00Z')
const task: RoomTask = {
  id: 't', title: '업무', objective: null, kind: 'PLAN', status: 'claimed', claimedBy: 'b', assignedTo: 'a',
  lockedUntil: '2026-12-13T04:00:00Z', updatedAt: '2026-12-13T02:00:00Z',
}
const ok = (data: unknown) => ({ data: { ok: true, code: 'OK', message: 'OK', data }, error: null })

describe('meeting room read contract', () => {
  it('matches registered app names and deduplicates eligible bindings per agent in RPC order', () => {
    const binding = { agentId: 'a', userDisabled: false, lifecycle: 'active' }
    const apps = appsByAgent([
      ...['Ｐｉｃｋｌｅ', '피클', '키링 (Keyring)', 'vooy', 'Meta Muse', '큐', 'rescue'].map(appName => ({ ...binding, appName })),
      { ...binding, agentId: 'b', appName: '큐', userDisabled: true },
      { ...binding, agentId: 'b', appName: '키링', lifecycle: 'eos' },
      { ...binding, agentId: 'b', appName: '피클', lifecycle: 'disabled' },
      { ...binding, agentId: 'b', appName: 'rescue' },
    ])
    expect(apps.get('a')).toEqual(['pickle', 'keyring', 'vooy', 'muse', 'cue'])
    expect(apps.has('b')).toBe(false)
  })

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
      if (name === 'v1_list_bindings') return ok({ bindings: [{ agentId: 'b', appName: '피클', lifecycle: 'active' }] })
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
    expect(answer.data?.seats[0].apps).toEqual(['pickle'])
    expect(answer.data?.partial).toBe(false)
    expect(answer.data?.appsTruncated).toBe(false)
    expect(rpc).toHaveBeenCalledTimes(5)
    expect(rpc).toHaveBeenCalledWith('v1_list_bindings', { p_limit: 100, p_lifecycle: null, p_availability: null, p_offset: 0 })
  })

  it('flags a full 100-binding page as possibly truncated instead of dropping icons silently', async () => {
    const bindings = Array.from({ length: 100 }, (_, i) => ({ agentId: i === 99 ? 'a' : 'b', appName: `앱${i}`, lifecycle: 'active' }))
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'v1_list_agents') return ok({ agents: roster })
      if (name === 'v1_list_bindings') return ok({ bindings, count: bindings.length })
      expect(args.p_limit).toBe(100)
      return ok({ tasks: [], total: 0, nextOffset: null })
    })
    const answer = await readRoom({ rpc } as unknown as RpcClient)
    expect(answer.data?.appsTruncated).toBe(true)
    expect(answer.data?.seats.find(seat => seat.agent.id === 'a')?.apps).toEqual([])
  })

  it('does not flag truncation for a page under the binding limit', async () => {
    const bindings = Array.from({ length: 99 }, (_, i) => ({ agentId: 'a', appName: `앱${i}`, lifecycle: 'active' }))
    const rpc = vi.fn(async (name: string) => {
      if (name === 'v1_list_agents') return ok({ agents: roster })
      if (name === 'v1_list_bindings') return ok({ bindings, count: bindings.length })
      return ok({ tasks: [], total: 0, nextOffset: null })
    })
    const answer = await readRoom({ rpc } as unknown as RpcClient)
    expect(answer.data?.appsTruncated).toBe(false)
  })

  it('pages past the first 100 bindings so later seats keep their app icons (A24)', async () => {
    const first = Array.from({ length: 100 }, (_, i) => ({ id: `b${i}`, agentId: 'b', appName: `앱${i}`, lifecycle: 'active' }))
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'v1_list_agents') return ok({ agents: roster })
      if (name === 'v1_list_bindings') {
        return args.p_offset === 0
          ? ok({ bindings: first, count: 100, total: 101, nextOffset: 100 })
          : ok({ bindings: [{ id: 'b100', agentId: 'a', appName: '피클', lifecycle: 'active' }], count: 1, total: 101, nextOffset: null })
      }
      return ok({ tasks: [], total: 0, nextOffset: null })
    })
    const answer = await readRoom({ rpc } as unknown as RpcClient)
    expect(answer.data?.appsTruncated).toBe(false)
    expect(answer.data?.seats.find(seat => seat.agent.id === 'a')?.apps).toEqual(['pickle'])
    expect(rpc).toHaveBeenCalledWith('v1_list_bindings', { p_limit: 100, p_lifecycle: null, p_availability: null, p_offset: 100 })
  })

  it('keeps the room usable when the optional app binding read fails', async () => {
    const rpc = vi.fn(async (name: string) => {
      if (name === 'v1_list_bindings') throw new Error('offline')
      return name === 'v1_list_agents' ? ok({ agents: roster }) : ok({ tasks: [], total: 0, nextOffset: null })
    })
    const answer = await readRoom({ rpc } as unknown as RpcClient)
    expect(answer.ok).toBe(true)
    expect(answer.data?.appsTruncated).toBe(true)
    expect(answer.data?.seats.map(seat => seat.apps)).toEqual([[], []])
  })

  it('propagates denied or unavailable reads instead of reporting idle agents', async () => {
    const rpc = vi.fn(async (name: string) => name === 'v1_list_agents' ? ok({ agents: roster }) :
      { data: { ok: false, code: 'FORBIDDEN', message: '조회 거절', data: null }, error: null })
    expect(await readRoom({ rpc } as unknown as RpcClient)).toMatchObject({ code: 'FORBIDDEN', data: null })
  })
})
