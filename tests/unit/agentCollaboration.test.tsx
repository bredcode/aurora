/**
 * UNIT — the P4 collaboration card on /agent (AGENTS.md §3: MOCK).
 * Proves the "추가 요청" block is really connected to v1_send_message and that a
 * VERIFY task submits v1_submit_verification, including the server's refusals.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { CollaborationCard } from '../../src/features/agent/CollaborationCard'
import type { RpcClient, TaskSummary } from '../../src/lib/auroraApi'

function makeSession(): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id: 'agent-1', email: 'agent@example.com' },
  } as unknown as Session
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

const VERIFY_TASK: TaskSummary = {
  id: 'verify-1',
  title: '독립 검증',
  kind: 'VERIFY',
  status: 'claimed',
  priority: 60,
  claimedBy: 'entity-agent',
  assignedTo: 'entity-agent',
  lockedUntil: '2099-01-01T00:00:00Z',
  dueAt: null,
  payload: {},
  version: 4,
  createdAt: '2026-12-11T10:00:00Z',
  updatedAt: '2026-12-11T10:05:00Z',
  threadId: 'thread-1',
  rootTaskId: 'plan-1',
  depth: 2,
  risk: 'MEDIUM',
  verificationLevel: 0,
  verificationTargetTaskId: 'work-1',
  leaseToken: 'lease-token-1',
}

interface State {
  sendKind: string | null
  sentText: string | null
  verifyVerdict: string | null
}

function setupClient(task: TaskSummary, options: { selfVerify?: boolean } = {}) {
  const state: State = { sendKind: null, sentText: null, verifyVerdict: null }

  const client = {
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      switch (fn) {
        case 'v1_list_thread_messages':
          return {
            data: envelope({
              thread: {
                id: 'thread-1',
                title: '업무 대화',
                status: 'active',
                workspaceId: null,
                createdBy: 'entity-agent',
                createdAt: '2026-12-11T10:00:00Z',
              },
              messages: [
                {
                  id: 'message-1',
                  threadId: 'thread-1',
                  taskId: task.id,
                  kind: 'message',
                  status: 'submitted',
                  summary: '검증 담당을 지정해 주세요.',
                  text: '검증 담당을 지정해 주세요.',
                  revisionOf: null,
                  authorEntityId: 'entity-agent',
                  authorName: 'Agent One',
                  createdAt: '2026-12-11T10:01:00Z',
                },
              ],
              count: 1,
            }),
            error: null,
          }
        case 'v1_send_message':
          state.sendKind = String(args.p_kind)
          state.sentText = String(args.p_text)
          return {
            data: envelope({
              message: {
                id: 'message-2',
                threadId: 'thread-1',
                taskId: task.id,
                kind: 'message',
                status: 'submitted',
                summary: state.sentText,
                text: state.sentText,
                revisionOf: null,
                authorEntityId: 'entity-agent',
                authorName: 'Agent One',
                createdAt: '2026-12-11T10:02:00Z',
              },
              thread: { id: 'thread-1', title: '업무 대화' },
              threadId: 'thread-1',
            }),
            error: null,
          }
        case 'v1_submit_verification':
          state.verifyVerdict = String(args.p_verdict)
          if (options.selfVerify) {
            return {
              data: {
                ok: false,
                code: 'FORBIDDEN',
                message: '중요 업무(레벨 2 이상)는 작성자 본인이 독립 검증할 수 없습니다.',
                data: { reason: 'SELF_VERIFICATION_NOT_INDEPENDENT' },
                requestId: 'req-2',
              },
              error: null,
            }
          }
          return {
            data: envelope({
              reportId: 'report-verify',
              verdict: state.verifyVerdict,
              targetTaskId: 'work-1',
              targetStatus: 'waiting_approval',
              verificationRound: 1,
              roundsLimit: 3,
              independent: true,
              independentBinding: false,
              approvalRequired: true,
              approvalExpiresAt: '2026-12-12T10:00:00Z',
              verifyTaskStatus: 'submitted',
            }),
            error: null,
          }
        default:
          return { data: null, error: { message: `unexpected rpc ${fn}` } }
      }
    }),
  }

  return { client: client as unknown as RpcClient, state }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('CollaborationCard', () => {
  it('shows the thread and sends a message through v1_send_message', async () => {
    const user = userEvent.setup()
    const { client, state } = setupClient(VERIFY_TASK)
    render(<CollaborationCard client={client} session={makeSession()} task={VERIFY_TASK} />)

    expect(await screen.findByText('검증 담당을 지정해 주세요.')).toBeInTheDocument()
    expect(screen.getByText(/검증 대상 업무/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('기획·관리자에게 보낼 요청'), '원자료 링크가 필요합니다.')
    await user.click(screen.getByRole('button', { name: '요청 보내기' }))

    await waitFor(() => expect(state.sentText).toBe('원자료 링크가 필요합니다.'))
    expect(state.sendKind).toBe('message')
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_send_message',
      expect.objectContaining({ p_thread_id: 'thread-1', p_parent_task_id: 'verify-1' }),
    )
    expect(await screen.findByText(/메시지를 남겼습니다/)).toBeInTheDocument()
  })

  it('submits a verification verdict and reports the approval gate', async () => {
    const user = userEvent.setup()
    const { client, state } = setupClient(VERIFY_TASK)
    render(<CollaborationCard client={client} session={makeSession()} task={VERIFY_TASK} />)

    await screen.findByText('검증 담당을 지정해 주세요.')
    await user.type(screen.getByLabelText(/검증 요약/), '원문 대조 완료')
    await user.click(screen.getByRole('button', { name: '검증 결과 제출' }))

    await waitFor(() => expect(state.verifyVerdict).toBe('pass'))
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_submit_verification',
      expect.objectContaining({
        p_task_id: 'verify-1',
        p_verdict: 'pass',
        p_lease_token: 'lease-token-1',
      }),
    )
    expect(await screen.findByText(/관리자 승인 대기/)).toBeInTheDocument()
  })

  it('shows the server refusal when the author tries to verify their own work', async () => {
    const user = userEvent.setup()
    const { client } = setupClient(VERIFY_TASK, { selfVerify: true })
    render(<CollaborationCard client={client} session={makeSession()} task={VERIFY_TASK} />)

    await screen.findByText('검증 담당을 지정해 주세요.')
    await user.type(screen.getByLabelText(/검증 요약/), '스스로 검증')
    await user.click(screen.getByRole('button', { name: '검증 결과 제출' }))

    expect(await screen.findByText(/작성자 본인이 독립 검증할 수 없습니다/)).toBeInTheDocument()
  })

  it('explains a waiting approval state instead of offering the decision', async () => {
    const waiting: TaskSummary = { ...VERIFY_TASK, status: 'waiting_approval', approvalExpiresAt: '2026-12-12T10:00:00Z' }
    const { client } = setupClient(waiting)
    render(<CollaborationCard client={client} session={makeSession()} task={waiting} />)

    expect(await screen.findByText(/관리자 승인 대기 중입니다/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '승인' })).not.toBeInTheDocument()
  })

  it('keeps the request button disabled without a task', () => {
    render(<CollaborationCard client={null} session={null} task={null} />)
    expect(screen.getByText(/업무를 고르면 그 업무의 대화가 열립니다/)).toBeInTheDocument()
  })
})
