import { describe, expect, it, vi } from 'vitest'
import { callAurora, auroraApi, type RpcClient } from '../../src/lib/auroraApi'

function clientReturning(result: unknown): RpcClient {
  return { rpc: vi.fn().mockResolvedValue(result) } as unknown as RpcClient
}

const OK_ENVELOPE = {
  ok: true,
  code: 'OK',
  message: 'OK',
  data: { entity: { id: 'e1', role: 'admin' } },
  requestId: 'req-1',
}

describe('callAurora', () => {
  it('passes the server envelope through unchanged', async () => {
    const result = await callAurora(clientReturning({ data: OK_ENVELOPE, error: null }), 'v1_whoami')
    expect(result).toEqual({ ...OK_ENVELOPE, data: OK_ENVELOPE.data, requestId: 'req-1' })
  })

  it('maps a missing function to SCHEMA_NOT_DEPLOYED instead of a raw PostgREST string', async () => {
    const result = await callAurora(
      clientReturning({
        data: null,
        error: { message: 'Could not find the function public.v1_whoami in the schema cache' },
      }),
      'v1_whoami',
    )
    expect(result.ok).toBe(false)
    expect(result.code).toBe('SCHEMA_NOT_DEPLOYED')
    expect(result.message).toMatch(/마이그레이션/)
  })

  it('maps a network failure to NETWORK_ERROR', async () => {
    const result = await callAurora(
      clientReturning({ data: null, error: { message: 'TypeError: Failed to fetch' } }),
      'v1_list_agent_tasks',
    )
    expect(result.ok).toBe(false)
    expect(result.code).toBe('NETWORK_ERROR')
  })

  it('treats a thrown transport error as a failure, never a success', async () => {
    const client = {
      rpc: vi.fn().mockRejectedValue(new Error('socket closed')),
    } as unknown as RpcClient
    const result = await callAurora(client, 'v1_whoami')
    expect(result.ok).toBe(false)
    expect(result.code).toBe('NETWORK_ERROR')
    expect(result.data).toBeNull()
  })

  it('rejects a response that is not the shared envelope', async () => {
    const result = await callAurora(clientReturning({ data: { hello: 'world' }, error: null }), 'v1_whoami')
    expect(result.ok).toBe(false)
    expect(result.code).toBe('INVALID_RESPONSE')
  })

  it('keeps a server-side refusal as a refusal with its code', async () => {
    const refusal = {
      ok: false,
      code: 'CONFLICT',
      message: '이미 제출된 업무입니다.',
      data: { reason: 'ALREADY_SUBMITTED' },
      requestId: 'req-2',
    }
    const result = await callAurora(
      clientReturning({ data: refusal, error: null }),
      'v1_submit_task_result',
    )
    expect(result.ok).toBe(false)
    expect(result.code).toBe('CONFLICT')
    expect(result.data).toEqual({ reason: 'ALREADY_SUBMITTED' })
  })
})

describe('auroraApi call shapes', () => {
  it('sends the versioned RPC names and argument names the SQL defines', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.listAgentTasks(client)
    await auroraApi.claimTask(client, 'task-1')
    await auroraApi.submitTaskResult(client, {
      taskId: 'task-1',
      summary: '요약',
      result: { schema: 'aurora.agent-result.v1' },
    })
    await auroraApi.createSmokeTask(client, 'P0 smoke')

    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      'v1_list_agent_tasks',
      'v1_claim_task',
      'v1_submit_task_result',
      'v1_create_smoke_task',
    ])
    expect(rpc.mock.calls[0][1]).toEqual({ p_status: null })
    expect(rpc.mock.calls[1][1]).toEqual({ p_task_id: 'task-1' })
    expect(rpc.mock.calls[2][1]).toMatchObject({
      p_task_id: 'task-1',
      p_summary: '요약',
      p_result: { schema: 'aurora.agent-result.v1' },
    })
    expect(rpc.mock.calls[3][1]).toEqual({ p_title: 'P0 smoke', p_payload: {} })
  })
})
