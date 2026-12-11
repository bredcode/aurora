/**
 * UNIT — /agent against a mocked Supabase client (AGENTS.md §3: MOCK, not a
 * real round trip). The SQL behaviour is covered separately by
 * tests/integration/migrations.test.ts; this file proves the page calls the
 * right RPCs, shows server refusals, and never fakes a success.
 */
import { render, screen, waitFor } from '@testing-library/react'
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

import { AgentPage } from '../../src/features/agent/AgentPage'
import type { TaskSummary } from '../../src/lib/auroraApi'

function renderPage() {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AgentPage />
    </MemoryRouter>,
  )
}

function makeSession(id = 'user-1', email = 'agent@example.com'): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id, email },
  } as unknown as Session
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

const TASK_OPEN: TaskSummary = {
  id: 'task-1',
  title: 'P0 smoke 1',
  kind: 'SMOKE',
  status: 'open',
  priority: 50,
  claimedBy: null,
  assignedTo: null,
  lockedUntil: null,
  dueAt: null,
  payload: {},
  version: 1,
  createdAt: '2026-12-11T08:00:00Z',
  updatedAt: '2026-12-11T08:00:00Z',
}

const TASK_CLAIMED: TaskSummary = {
  ...TASK_OPEN,
  status: 'claimed',
  claimedBy: 'entity-agent',
  lockedUntil: '2026-12-11T09:00:00Z',
  version: 2,
}

interface ServerState {
  task: TaskSummary
  entityRole: string
}

function setupClient(options: { session?: Session | null; state?: ServerState; whoamiOk?: boolean } = {}) {
  const state: ServerState = options.state ?? { task: TASK_OPEN, entityRole: 'agent' }
  const listeners: ((event: string, session: Session | null) => void)[] = []
  const unsubscribe = vi.fn()

  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: options.session ?? makeSession() }, error: null }),
      onAuthStateChange: vi.fn((listener: (event: string, session: Session | null) => void) => {
        listeners.push(listener)
        return { data: { subscription: { unsubscribe } } }
      }),
    },
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      switch (fn) {
        case 'v1_whoami':
          if (options.whoamiOk === false) {
            return {
              data: {
                ok: false,
                code: 'FORBIDDEN',
                message: '이 계정에 연결된 AURORA 엔티티가 없습니다.',
                data: {},
                requestId: 'req-0',
              },
              error: null,
            }
          }
          return {
            data: envelope({
              entity: {
                id: 'entity-agent',
                role: state.entityRole,
                kind: state.entityRole === 'agent' ? 'agent' : 'human',
                name: state.entityRole === 'agent' ? 'Agent One' : 'Admin',
                handle: state.entityRole === 'agent' ? 'agent1' : 'admin',
                status: 'active',
              },
            }),
            error: null,
          }
        case 'v1_list_agent_tasks':
          return { data: envelope({ tasks: [state.task], count: 1 }), error: null }
        case 'v1_claim_task':
          if (args.p_task_id !== state.task.id) {
            return {
              data: { ok: false, code: 'CONFLICT', message: '없는 업무입니다.', data: {}, requestId: 'req-2' },
              error: null,
            }
          }
          state.task = {
            ...state.task,
            status: 'claimed',
            claimedBy: 'entity-agent',
            lockedUntil: '2026-12-11T09:00:00Z',
          }
          return {
            data: envelope(
              {
                task: state.task,
                leaseExpiresAt: '2026-12-11T09:00:00Z',
                reconnected: false,
              },
              { message: '업무를 가져왔습니다.' },
            ),
            error: null,
          }
        case 'v1_submit_task_result':
          state.task = { ...state.task, status: 'submitted', lockedUntil: null }
          return {
            data: envelope(
              { reportId: 'report-1', taskStatus: 'submitted' },
              { message: '결과를 제출했습니다.' },
            ),
            error: null,
          }
        case 'v1_create_smoke_task':
          return { data: envelope({ task: state.task }), error: null }
        default:
          return { data: null, error: { message: `unexpected rpc ${fn}` } }
      }
    }),
  }

  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return { client, listeners, unsubscribe, state }
}

describe('/agent against the mocked v1 RPCs', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.clearAllMocks()
  })

  it('loads whoami and the visible task list from the server', async () => {
    setupClient()
    renderPage()

    expect(await screen.findByText('P0 smoke 1')).toBeInTheDocument()
    expect(screen.getByText(/Supabase Auth 세션 확인 · 엔티티 Agent One/)).toBeInTheDocument()
    const client = supabaseMock.getSupabaseClient.mock.results[0].value
    expect(client.rpc.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      'v1_whoami',
      'v1_list_agent_tasks',
    ])
  })

  it('claims the selected open task and then submits one result', async () => {
    const user = userEvent.setup()
    const { client } = setupClient()
    renderPage()

    await screen.findByRole('radio', { name: /P0 smoke 1/ })
    await user.click(screen.getByRole('radio', { name: /P0 smoke 1/ }))

    const claim = screen.getByRole('button', { name: '작업 가져오기' })
    await waitFor(() => expect(claim).toBeEnabled())
    await user.click(claim)

    expect(await screen.findByText(/업무를 가져왔습니다/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith('v1_claim_task', { p_task_id: 'task-1' })

    await screen.findAllByText(/가져감 \(claimed\)/)

    await user.type(screen.getByLabelText(/결과 제목/), '확인 완료')
    await user.type(screen.getByLabelText(/결과 내용/), '공식 페이지에서 확인함')

    const submit = screen.getByRole('button', { name: '결과 제출' })
    await waitFor(() => expect(submit).toBeEnabled())
    await user.click(submit)

    expect(await screen.findByText(/report-1/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_submit_task_result',
      expect.objectContaining({
        p_task_id: 'task-1',
        p_summary: '확인 완료',
        p_result: expect.objectContaining({ schema: 'aurora.agent-result.v1', body: '공식 페이지에서 확인함' }),
      }),
    )
    expect(screen.getByRole('button', { name: '결과 제출' })).toBeDisabled()
  })

  it('keeps the server buttons disabled and explains why when no entity is linked', async () => {
    setupClient({ whoamiOk: false })
    renderPage()

    expect((await screen.findAllByText(/연결된 AURORA 엔티티가 없습니다/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '작업 가져오기' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '결과 제출' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '다음 업무' })).toBeDisabled()
  })

  it('shows a migration/transport refusal instead of an empty success', async () => {
    const client = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { message: 'Could not find the function public.v1_whoami in the schema cache' },
      }),
    }
    supabaseMock.getSupabaseClient.mockReturnValue(client)
    renderPage()

    expect((await screen.findAllByText(/마이그레이션을 먼저 적용해야 합니다/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '작업 가져오기' })).toBeDisabled()
  })

  it('offers the smoke-task form only to an admin entity', async () => {
    setupClient({ state: { task: TASK_OPEN, entityRole: 'admin' } })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'P0 smoke 테스트 업무' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '테스트 업무 만들기' })).toBeInTheDocument()
  })

  it('does not show the smoke-task form to an agent', async () => {
    setupClient()
    renderPage()
    await screen.findByText('P0 smoke 1')
    expect(screen.queryByRole('heading', { name: 'P0 smoke 테스트 업무' })).not.toBeInTheDocument()
  })

  it('renders a claimed task’s lease as its own draft scope', async () => {
    const user = userEvent.setup()
    setupClient({ state: { task: TASK_CLAIMED, entityRole: 'agent' } })
    renderPage()

    const radio = await screen.findByRole('radio', { name: /P0 smoke 1/ })
    await user.click(radio)

    expect(screen.getAllByText(/가져감 \(claimed\)/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/임대/).length).toBeGreaterThan(0)
  })
})
