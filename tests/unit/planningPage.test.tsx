/**
 * UNIT — /planning against a mocked Supabase client (AGENTS.md §3: MOCK).
 * The SQL behaviour is covered by tests/integration/migrations.test.ts; this
 * file proves the page calls the planning/approval RPCs, shows the real wait
 * states, and never invents a success.
 */
import { render, screen, within, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const supabaseMock = vi.hoisted(() => ({ getSupabaseClient: vi.fn() }))

vi.mock('../../src/lib/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/env')>()
  return {
    ...actual,
    resolvePublicEnv: () => ({
      supabaseUrl: 'https://qhfkxytjtckkhchelwjl.supabase.co',
      publishableKey: 'sb_publishable_fixture_for_tests_only',
      configured: true,
      issue: null,
    }),
  }
})

vi.mock('../../src/lib/supabase', () => ({ getSupabaseClient: supabaseMock.getSupabaseClient }))

import { PlanningPage } from '../../src/features/planning/PlanningPage'
import type { TaskSummary } from '../../src/lib/auroraApi'

function makeSession(): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id: 'admin-1', email: 'admin@example.com' },
  } as unknown as Session
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

const PLAN_TASK: TaskSummary = {
  id: 'plan-1',
  title: '요청: 무료 웹서비스 수익 기회',
  kind: 'PLAN',
  status: 'submitted',
  priority: 60,
  claimedBy: null,
  assignedTo: null,
  lockedUntil: null,
  dueAt: null,
  payload: {},
  version: 3,
  createdAt: '2026-12-11T10:00:00Z',
  updatedAt: '2026-12-11T10:05:00Z',
  threadId: 'thread-1',
  rootTaskId: 'plan-1',
  childCount: 3,
  openChildCount: 1,
  waitingApprovalCount: 1,
} as TaskSummary

const WORK_TASK: TaskSummary = {
  ...PLAN_TASK,
  id: 'work-1',
  title: '고위험 실행',
  kind: 'EXECUTE',
  status: 'waiting_approval',
  priority: 60,
  threadId: 'thread-1',
  rootTaskId: 'plan-1',
  parentTaskId: 'plan-1',
  depth: 1,
  risk: 'HIGH',
  verificationLevel: 4,
  dependsOn: [],
  approvalExpiresAt: '2026-12-12T10:00:00Z',
}

const SYNTH_TASK: TaskSummary = {
  ...PLAN_TASK,
  id: 'synth-1',
  title: '통합 사업 검토',
  kind: 'SYNTHESIZE',
  status: 'waiting_dependency',
  threadId: 'thread-1',
  rootTaskId: 'plan-1',
  parentTaskId: 'plan-1',
  depth: 2,
  risk: 'LOW',
  verificationLevel: 2,
  dependsOn: ['work-1'],
}

interface ServerState {
  plans: TaskSummary[]
  approvals: TaskSummary[]
  graphTasks: TaskSummary[]
  inputMessage: string | null
  approvalDecision: string | null
  approveFails: boolean
}

function setupClient(overrides: Partial<ServerState> = {}) {
  const state: ServerState = {
    plans: [PLAN_TASK],
    approvals: [WORK_TASK],
    graphTasks: [WORK_TASK, SYNTH_TASK],
    inputMessage: null,
    approvalDecision: null,
    approveFails: overrides.approveFails ?? false,
    ...overrides,
  }

  const unsubscribe = vi.fn()

  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe } } })),
    },
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      switch (fn) {
        case 'v1_whoami':
          return {
            data: envelope({
              entity: {
                id: 'admin-1',
                role: 'admin',
                kind: 'human',
                name: 'Admin',
                handle: 'admin',
                status: 'active',
              },
            }),
            error: null,
          }
        case 'v1_list_plan_tasks':
          return {
            data: envelope({
              plans: state.plans.map((plan) => ({
                ...plan,
                childCount: 3,
                openChildCount: 1,
                waitingApprovalCount: 1,
              })),
              count: state.plans.length,
            }),
            error: null,
          }
        case 'v1_list_approvals':
          return {
            data: envelope({
              approvals: state.approvals.map((task) => ({
                ...task,
                approvalPayloadHash: 'a'.repeat(32),
                approvalReportId: 'report-1',
                latestSummary: '위험 항목 확인',
              })),
              count: state.approvals.length,
            }),
            error: null,
          }
        case 'v1_get_plan_graph':
          return {
            data: envelope({
              root: state.plans[0],
              rootTaskId: 'plan-1',
              tasks: state.graphTasks,
              edges: [{ from: 'work-1', to: 'synth-1' }],
              approvals: state.graphTasks.filter((task) => task.status === 'waiting_approval'),
              counts: { waiting_approval: 1, waiting_dependency: 1 },
            }),
            error: null,
          }
        case 'v1_list_thread_messages':
          return {
            data: envelope({
              thread: {
                id: 'thread-1',
                title: '요청: 무료 웹서비스 수익 기회',
                status: 'active',
                workspaceId: null,
                createdBy: 'admin-1',
                createdAt: '2026-12-11T10:00:00Z',
              },
              messages: [
                {
                  id: 'message-1',
                  threadId: 'thread-1',
                  taskId: 'plan-1',
                  kind: 'message',
                  status: 'submitted',
                  summary: '새로운 무료 웹서비스로 수익 기회를 알아봐',
                  text: '새로운 무료 웹서비스로 수익 기회를 알아봐',
                  revisionOf: null,
                  authorEntityId: 'admin-1',
                  authorName: 'Admin',
                  createdAt: '2026-12-11T10:00:00Z',
                },
              ],
              count: 1,
            }),
            error: null,
          }
        case 'v1_submit_user_input':
          state.inputMessage = String(args.p_text)
          state.plans = [PLAN_TASK, { ...PLAN_TASK, id: 'plan-2', title: '요청: 새 계획' }]
          return {
            data: envelope({
              thread: {
                id: 'thread-2',
                title: '요청: 새 계획',
                status: 'active',
                workspaceId: null,
                createdBy: 'admin-1',
                createdAt: '2026-12-11T11:00:00Z',
              },
              message: {
                id: 'message-2',
                threadId: 'thread-2',
                taskId: 'plan-2',
                kind: 'message',
                status: 'submitted',
                summary: '새 계획',
                text: '새 계획',
                revisionOf: null,
                authorEntityId: 'admin-1',
                authorName: 'Admin',
                createdAt: '2026-12-11T11:00:00Z',
              },
              task: { ...PLAN_TASK, id: 'plan-2', title: '요청: 새 계획' },
              classification: 'PLAN',
              workspaceCandidate: null,
            }),
            error: null,
          }
        case 'v1_decide_approval':
          state.approvalDecision = String(args.p_decision)
          if (state.approveFails) {
            return {
              data: {
                ok: false,
                code: 'CONFLICT',
                message: '승인 요청 이후 payload·결과가 바뀌어 승인할 수 없습니다.',
                data: { reason: 'APPROVAL_PAYLOAD_CHANGED' },
                requestId: 'req-9',
              },
              error: null,
            }
          }
          state.approvals = []
          return {
            data: envelope({
              task: { ...WORK_TASK, status: 'done', approvalDecision: 'approve' },
              decision: 'approve',
              fromStatus: 'waiting_approval',
              toStatus: 'done',
            }),
            error: null,
          }
        default:
          return { data: null, error: { message: `unexpected rpc ${fn}` } }
      }
    }),
  }

  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return { client, state }
}

function renderPage() {
  return render(
    <MemoryRouter>
      <PlanningPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  supabaseMock.getSupabaseClient.mockReset()
})

describe('/planning', () => {
  it('reads the plan, its DAG wait states and the approval queue from the server', async () => {
    setupClient()
    renderPage()

    expect(await screen.findByText('요청: 무료 웹서비스 수익 기회')).toBeInTheDocument()
    expect(await screen.findByText('고위험 실행')).toBeInTheDocument()
    // The graph is a second request, sent once the list has named its first plan.
    expect(await screen.findByText('통합 사업 검토')).toBeInTheDocument()
    expect(screen.getAllByText('승인 대기').length).toBeGreaterThan(0)
    const flow = within(screen.getByRole('region', { name: '전체 흐름' }))
    expect(flow.getByText('순서 대기')).toBeInTheDocument()
    expect(flow.getByText(/위험 높음 · /)).toBeInTheDocument()
    // What a step waits for is named, not given as an id.
    expect(flow.getByText('먼저 끝나야 하는 일: 고위험 실행')).toBeInTheDocument()
  })

  it('submits free text through v1_submit_user_input and shows the created PLAN task', async () => {
    const user = userEvent.setup()
    const { client, state } = setupClient()
    renderPage()

    await user.click(await screen.findByText('새 요청 보내기'))

    await user.type(screen.getByLabelText(/요청 내용/), '새 계획')
    // Locked until the account is known; a click before that does nothing.
    const send = screen.getByRole('button', { name: '요청 보내기' })
    await waitFor(() => expect(send).toBeEnabled())
    await user.click(send)

    await waitFor(() => expect(state.inputMessage).toBe('새 계획'))
    expect(client.rpc).toHaveBeenCalledWith('v1_submit_user_input', expect.objectContaining({ p_text: '새 계획' }))
    expect(await screen.findByText(/기획\(PLAN\) 업무를 만들었습니다/)).toBeInTheDocument()
    expect(await screen.findByText('요청: 새 계획')).toBeInTheDocument()
  })

  it('approves a waiting task through v1_decide_approval', async () => {
    const user = userEvent.setup()
    const { client, state } = setupClient()
    renderPage()

    await user.click(await screen.findByRole('button', { name: /고위험 실행/ }))
    const approve = await screen.findByRole('button', { name: '승인' })
    await user.click(approve)
    await waitFor(() => expect(state.approvalDecision).toBe('approve'))
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_decide_approval',
      expect.objectContaining({ p_task_id: 'work-1', p_decision: 'approve', p_payload_hash: 'a'.repeat(32) }),
    )
    expect(await screen.findByText(/승인했습니다/)).toBeInTheDocument()
  })

  it('shows a changed-payload refusal instead of claiming success', async () => {
    const user = userEvent.setup()
    setupClient({ approveFails: true })
    renderPage()

    await user.click(await screen.findByRole('button', { name: /고위험 실행/ }))
    await user.click(await screen.findByRole('button', { name: '승인' }))

    // The refusal is shown inside the open review as well as on the page behind it.
    const sheet = screen.getByRole('dialog')
    expect(await within(sheet).findByText(/payload·결과가 바뀌어 승인할 수 없습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/승인했습니다/)).not.toBeInTheDocument()
  })

  it('keeps intake disabled without a session', async () => {
    const unsubscribe = vi.fn()
    supabaseMock.getSupabaseClient.mockReturnValue({
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe } } })),
      },
      rpc: vi.fn(),
    })
    renderPage()

    expect(screen.getByRole('button', { name: '요청 보내기' })).toBeDisabled()
  })
})
