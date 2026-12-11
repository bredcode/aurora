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
    expect(rpc.mock.calls[1][1]).toEqual({ p_task_id: 'task-1', p_request_id: null })
    expect(rpc.mock.calls[2][1]).toMatchObject({
      p_task_id: 'task-1',
      p_summary: '요약',
      p_result: { schema: 'aurora.agent-result.v1' },
    })
    expect(rpc.mock.calls[3][1]).toEqual({ p_title: 'P0 smoke', p_payload: {} })
  })

  it('sends the P2 worker and admin RPCs with the argument names the SQL defines', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.heartbeatLease(client, {
      taskId: 'task-1',
      progressNote: '2건 확인',
      nextStep: '3건째',
      checkpoint: { next: '3건째' },
      requestId: 'req-1',
      expectedVersion: 4,
    })
    await auroraApi.reviewTask(client, { taskId: 'task-1', decision: 'done', note: '확인' })
    await auroraApi.cancelTask(client, { taskId: 'task-1', reason: '철회' })
    await auroraApi.reclaimExpiredLeases(client, { limit: 10, requestId: 'req-2' })
    await auroraApi.taskStateMachine(client)

    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      'v1_heartbeat_lease',
      'v1_review_task',
      'v1_cancel_task',
      'v1_reclaim_expired_leases',
      'v1_task_state_machine',
    ])
    expect(rpc.mock.calls[0][1]).toEqual({
      p_task_id: 'task-1',
      p_progress_note: '2건 확인',
      p_next_step: '3건째',
      p_checkpoint: { next: '3건째' },
      p_request_id: 'req-1',
      p_expected_version: 4,
    })
    expect(rpc.mock.calls[1][1]).toEqual({
      p_task_id: 'task-1',
      p_decision: 'done',
      p_note: '확인',
      p_request_id: null,
    })
    expect(rpc.mock.calls[2][1]).toEqual({
      p_task_id: 'task-1',
      p_reason: '철회',
      p_request_id: null,
    })
    expect(rpc.mock.calls[3][1]).toEqual({ p_limit: 10, p_request_id: 'req-2' })
    expect(rpc.mock.calls[4][1]).toEqual({})
  })

  it('carries the replayed marker and the request id through', async () => {
    const replayed = {
      ok: true,
      code: 'OK',
      message: '이미 처리된 요청입니다.',
      data: { reportId: 'r1' },
      requestId: 'req-1',
      replayed: true,
    }
    const result = await callAurora(
      clientReturning({ data: replayed, error: null }),
      'v1_submit_task_result',
    )
    expect(result.ok).toBe(true)
    expect(result.replayed).toBe(true)
    expect(result.requestId).toBe('req-1')
  })

  it('submits with a request id and expected version when given', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.submitTaskResult(client, {
      taskId: 'task-1',
      summary: '요약',
      result: {},
      requestId: 'req-9',
      expectedVersion: 3,
    })

    expect(rpc).toHaveBeenCalledWith('v1_submit_task_result', {
      p_task_id: 'task-1',
      p_summary: '요약',
      p_result: {},
      p_request_id: 'req-9',
      p_expected_version: 3,
    })
  })
})

describe('P3 RPC call shapes', () => {
  it('sends the failure report with the lease token and optional binding', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.reportTaskFailure(client, {
      taskId: 'task-1',
      leaseToken: 'lease-1',
      failureCode: 'QUOTA_CONFIRMED',
      reason: '무료 한도 0',
      partialOutcome: { schema: 'aurora.task-failure.v1', summary: '확인 2건' },
      requestId: 'req-3',
      expectedVersion: 7,
      bindingId: 'binding-1',
    })

    expect(rpc).toHaveBeenCalledWith('v1_report_task_failure', {
      p_task_id: 'task-1',
      p_lease_token: 'lease-1',
      p_failure_code: 'QUOTA_CONFIRMED',
      p_reason: '무료 한도 0',
      p_partial_outcome: { schema: 'aurora.task-failure.v1', summary: '확인 2건' },
      p_request_id: 'req-3',
      p_expected_version: 7,
      p_binding_id: 'binding-1',
    })
  })

  it('defaults the failure report arguments the SQL can accept', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.reportTaskFailure(client, {
      taskId: 'task-1',
      leaseToken: null,
      failureCode: 'NO_CONTACT',
      reason: '응답 없음',
    })

    expect(rpc).toHaveBeenCalledWith('v1_report_task_failure', {
      p_task_id: 'task-1',
      p_lease_token: null,
      p_failure_code: 'NO_CONTACT',
      p_reason: '응답 없음',
      p_partial_outcome: {},
      p_request_id: null,
      p_expected_version: null,
      p_binding_id: null,
    })
  })

  it('sends the binding reads and the admin state change with the SQL argument names', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.listMyBindings(client)
    await auroraApi.listBindings(client, { lifecycle: 'disabled', availability: 'blocked', limit: 10 })
    await auroraApi.updateBindingState(client, {
      bindingId: 'binding-1',
      lifecycle: 'disabled',
      reason: '사용자 요청',
      requestId: 'req-4',
      expectedVersion: 3,
      confirmUserReenable: true,
    })
    await auroraApi.observeBindingAvailability(client, {
      bindingId: 'binding-1',
      availability: 'available_observed',
      note: '접속 확인',
    })

    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      'v1_list_my_bindings',
      'v1_list_bindings',
      'v1_update_binding_state',
      'v1_observe_binding_availability',
    ])
    expect(rpc.mock.calls[0][1]).toEqual({ p_lifecycle: null, p_limit: 25 })
    expect(rpc.mock.calls[1][1]).toEqual({
      p_lifecycle: 'disabled',
      p_availability: 'blocked',
      p_limit: 10,
    })
    expect(rpc.mock.calls[2][1]).toEqual({
      p_binding_id: 'binding-1',
      p_lifecycle: 'disabled',
      p_availability: null,
      p_reason: '사용자 요청',
      p_request_id: 'req-4',
      p_expected_version: 3,
      p_confirm_user_reenable: true,
    })
    expect(rpc.mock.calls[3][1]).toEqual({
      p_binding_id: 'binding-1',
      p_availability: 'available_observed',
      p_note: '접속 확인',
      p_request_id: null,
    })
  })
})

describe('auroraApi P4 planning surface', () => {
  it('passes the planning, message, verification and approval arguments through', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: OK_ENVELOPE, error: null })
    const client = { rpc } as unknown as RpcClient

    await auroraApi.submitUserInput(client, { text: '새 주제 조사', title: '새 주제' })
    await auroraApi.sendMessage(client, {
      threadId: 'thread-1',
      text: '확인 부탁합니다',
      parentTaskId: 'task-1',
      kind: 'message',
    })
    await auroraApi.listThreadMessages(client, 'thread-1', 20)
    await auroraApi.submitPlan(client, {
      taskId: 'plan-1',
      graph: {
        intent: '조사',
        goal: '후보 5개',
        nodes: [
          { key: 'a', title: '조사', kind: 'EXECUTE', depends_on: [] },
          { key: 'b', title: '검증', kind: 'VERIFY', depends_on: ['a'], verify_target: 'a' },
        ],
      },
    })
    await auroraApi.submitVerification(client, {
      taskId: 'verify-1',
      verdict: 'pass',
      summary: '원문 확인',
      claims: [{ id: 'C1', verdict: 'pass' }],
      targetTaskId: 'work-1',
      leaseToken: 'token-1',
    })
    await auroraApi.decideApproval(client, { taskId: 'work-1', decision: 'approve', note: '확인' })
    await auroraApi.listPlanTasks(client, 10)
    await auroraApi.getPlanGraph(client, 'plan-1')
    await auroraApi.listApprovals(client, 10)

    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      'v1_submit_user_input',
      'v1_send_message',
      'v1_list_thread_messages',
      'v1_submit_plan',
      'v1_submit_verification',
      'v1_decide_approval',
      'v1_list_plan_tasks',
      'v1_get_plan_graph',
      'v1_list_approvals',
    ])
    expect(rpc.mock.calls[0][1]).toEqual({
      p_text: '새 주제 조사',
      p_thread_id: null,
      p_title: '새 주제',
      p_request_id: null,
    })
    expect(rpc.mock.calls[1][1]).toEqual({
      p_thread_id: 'thread-1',
      p_text: '확인 부탁합니다',
      p_parent_task_id: 'task-1',
      p_kind: 'message',
      p_revision_of: null,
      p_request_id: null,
    })
    expect(rpc.mock.calls[2][1]).toEqual({ p_thread_id: 'thread-1', p_limit: 20 })
    expect(rpc.mock.calls[3][1]).toMatchObject({
      p_task_id: 'plan-1',
      p_request_id: null,
      p_expected_version: null,
    })
    expect((rpc.mock.calls[3][1] as { p_task_graph: { nodes: unknown[] } }).p_task_graph.nodes).toHaveLength(2)
    expect(rpc.mock.calls[4][1]).toEqual({
      p_task_id: 'verify-1',
      p_verdict: 'pass',
      p_summary: '원문 확인',
      p_claims: [{ id: 'C1', verdict: 'pass' }],
      p_evidence: [],
      p_target_task_id: 'work-1',
      p_binding_id: null,
      p_lease_token: 'token-1',
      p_request_id: null,
      p_expected_version: null,
    })
    expect(rpc.mock.calls[5][1]).toEqual({
      p_task_id: 'work-1',
      p_decision: 'approve',
      p_note: '확인',
      p_payload_hash: null,
      p_request_id: null,
    })
    expect(rpc.mock.calls[6][1]).toEqual({ p_limit: 10 })
    expect(rpc.mock.calls[7][1]).toEqual({ p_root_task_id: 'plan-1' })
    expect(rpc.mock.calls[8][1]).toEqual({ p_limit: 10 })
  })
})
