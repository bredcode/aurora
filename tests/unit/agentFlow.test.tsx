/**
 * UNIT — /agent against a mocked Supabase client (AGENTS.md §3: MOCK, not a
 * real round trip). The SQL behaviour is covered separately by
 * tests/integration/migrations.test.ts; this file proves the page calls the
 * right RPCs, shows server refusals, and never fakes a success.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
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
import type { BindingSummary, TaskSummary } from '../../src/lib/auroraApi'

function renderPage() {
  return render(
    <MemoryRouter>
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
  lockedUntil: '2099-01-01T00:00:00Z',
  version: 2,
}

interface ServerState {
  task: TaskSummary
  entityRole: string
  bindings?: BindingSummary[]
}

function setupClient(
  options: {
    session?: Session | null
    state?: ServerState
    whoamiOk?: boolean
    submitFailures?: number
    /** A26: task handed out by pick-next, absent from the list after claiming. */
    claimNextTask?: TaskSummary
    listAfterClaimNext?: TaskSummary[]
    /** A26 R1: claimed-only confirmation list after pick-next (default: the claimed task). */
    claimedListAfterClaimNext?: TaskSummary[]
  } = {},
) {
  const state: ServerState = options.state ?? { task: TASK_OPEN, entityRole: 'agent' }
  const listeners: ((event: string, session: Session | null) => void)[] = []
  const unsubscribe = vi.fn()
  let submitAttempts = 0
  let claimedNext = false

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
        case 'v1_list_agent_tasks': {
          if (args.p_status === 'claimed' && claimedNext) {
            const claimed =
              options.claimedListAfterClaimNext ??
              (options.claimNextTask ? [options.claimNextTask] : [state.task])
            return { data: envelope({ tasks: claimed, count: claimed.length }), error: null }
          }
          const tasks =
            claimedNext && options.listAfterClaimNext ? options.listAfterClaimNext : [state.task]
          return { data: envelope({ tasks, count: tasks.length }), error: null }
        }
        case 'v1_claim_next_task': {
          claimedNext = true
          const task = options.claimNextTask ?? state.task
          return {
            data: envelope(
              { task, leaseExpiresAt: task.lockedUntil, reconnected: false },
              { message: '업무를 가져왔습니다.' },
            ),
            error: null,
          }
        }
        case 'v1_list_my_bindings':
          return {
            data: envelope({
              bindings: state.bindings ?? [],
              count: (state.bindings ?? []).length,
              agentId: 'entity-agent',
              vocabulary: {
                lifecycle: ['candidate', 'probation', 'active', 'reserve', 'disabled', 'eos'],
                availability: ['unknown', 'available_observed'],
                terminalLifecycle: ['eos'],
              },
            }),
            error: null,
          }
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
            lockedUntil: '2099-01-01T00:00:00Z',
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
          submitAttempts += 1
          if (submitAttempts <= (options.submitFailures ?? 0)) {
            return {
              data: {
                ok: false,
                code: 'CONFLICT',
                message: '임대가 만료되었습니다. 다시 가져온 뒤 제출하세요.',
                data: { reason: 'LEASE_EXPIRED' },
                requestId: 'req-fail',
              },
              error: null,
            }
          }
          state.task = { ...state.task, status: 'submitted', lockedUntil: null }
          return {
            data: envelope(
              { reportId: 'report-1', taskStatus: 'submitted' },
              { message: '결과를 제출했습니다.' },
            ),
            error: null,
          }
        case 'v1_heartbeat_lease': {
          const saved = Boolean(args.p_checkpoint)
          const heartbeatCount = (state.task.heartbeatCount ?? 0) + 1
          state.task = {
            ...state.task,
            heartbeatCount,
            lastHeartbeatAt: '2099-01-01T01:00:00Z',
            hasCheckpoint: saved || state.task.hasCheckpoint === true,
            checkpoint: saved
              ? (args.p_checkpoint as Record<string, unknown>)
              : (state.task.checkpoint ?? null),
            lockedUntil: '2099-01-01T02:00:00Z',
          }
          return {
            data: envelope(
              {
                task: state.task,
                leaseExpiresAt: '2099-01-01T02:00:00Z',
                leaseMaxAt: '2099-01-01T04:00:00Z',
                heartbeatCount,
                checkpointSaved: saved,
              },
              {
                message: saved
                  ? '임대를 연장하고 체크포인트를 저장했습니다.'
                  : '임대를 연장했습니다.',
              },
            ),
            error: null,
          }
        }
        case 'v1_review_task': {
          const toStatus =
            args.p_decision === 'done' ? 'done' : args.p_decision === 'blocked' ? 'blocked' : 'open'
          state.task = { ...state.task, status: toStatus }
          return {
            data: envelope(
              { task: state.task, decision: args.p_decision, fromStatus: 'submitted', toStatus },
              { message: '업무를 완료 처리했습니다.' },
            ),
            error: null,
          }
        }
        case 'v1_cancel_task':
          state.task = { ...state.task, status: 'cancelled' }
          return {
            data: envelope(
              { task: state.task, fromStatus: 'claimed', toStatus: 'cancelled' },
              { message: '업무를 취소했습니다.' },
            ),
            error: null,
          }
        case 'v1_reclaim_expired_leases':
          return {
            data: envelope(
              { reclaimed: 1, taskIds: [], batchLimit: 50 },
              { message: '만료된 임대를 회수했습니다.' },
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

/** The card an external AI reads to know what it holds. */
/** The button stays locked until the first load is done; a click before that does nothing. */
async function clickNextTask(user: ReturnType<typeof userEvent.setup>) {
  const next = screen.getByRole('button', { name: '다음 업무' })
  await waitFor(() => expect(next).toBeEnabled())
  await user.click(next)
}

const myState = () => within(screen.getByRole('region', { name: '내 상태' }))

describe('/agent against the mocked v1 RPCs', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.clearAllMocks()
  })

  it('loads whoami and the visible task list from the server', async () => {
    setupClient()
    renderPage()

    expect(await screen.findByText('P0 smoke 1')).toBeInTheDocument()
    expect(screen.getByText('Agent One')).toBeInTheDocument()
    const client = supabaseMock.getSupabaseClient.mock.results[0].value
    expect(client.rpc.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      'v1_whoami',
      'v1_list_agent_tasks',
      'v1_list_my_bindings',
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
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_claim_task',
      expect.objectContaining({ p_task_id: 'task-1' }),
    )

    await myState().findByText('P0 smoke 1 · 진행 중')

    await user.type(screen.getByLabelText(/결과 제목/), '확인 완료')
    await user.type(screen.getByLabelText(/결과 내용/), '공식 페이지에서 확인함')
    await user.type(screen.getByLabelText(/^확인 시각$/), '2026-12-13 09:05')

    const submit = screen.getByRole('button', { name: '결과 제출' })
    await waitFor(() => expect(submit).toBeEnabled())
    await user.click(submit)

    expect(await screen.findByText(/report-1/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_submit_task_result',
      expect.objectContaining({
        p_task_id: 'task-1',
        p_summary: '확인 완료',
        p_result: expect.objectContaining({
          schema: 'aurora.agent-result.v1',
          body: '공식 페이지에서 확인함',
          observedAt: '2026-12-13T09:05',
        }),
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

    expect((await screen.findAllByText(/서버 DB에 이 기능이 아직 없습니다/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '작업 가져오기' })).toBeDisabled()
  })

  it('offers the smoke-task form only to an admin entity', async () => {
    setupClient({ state: { task: TASK_OPEN, entityRole: 'admin' } })
    renderPage()

    expect(await screen.findByText('관리자: 테스트 업무 만들기')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '테스트 업무 만들기' })).toBeInTheDocument()
  })

  it('does not show the smoke-task form to an agent', async () => {
    setupClient()
    renderPage()
    await screen.findByText('P0 smoke 1')
    expect(screen.queryByText('관리자: 테스트 업무 만들기')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '테스트 업무 만들기' })).not.toBeInTheDocument()
  })

  it('renders a claimed task’s lease as its own draft scope', async () => {
    const user = userEvent.setup()
    setupClient({ state: { task: TASK_CLAIMED, entityRole: 'agent' } })
    renderPage()

    const radio = await screen.findByRole('radio', { name: /P0 smoke 1/ })
    await user.click(radio)

    expect(myState().getByText('P0 smoke 1 · 진행 중')).toBeInTheDocument()
    expect(screen.getAllByText(/임대/).length).toBeGreaterThan(0)
  })
})

describe('/agent P2 lease and admin controls', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.clearAllMocks()
  })

  it('extends the lease with a heartbeat and shows the new expiry', async () => {
    const user = userEvent.setup()
    const { client } = setupClient({ state: { task: TASK_CLAIMED, entityRole: 'agent' } })
    renderPage()

    await user.click(await screen.findByRole('radio', { name: /P0 smoke 1/ }))

    const heartbeat = screen.getByRole('button', { name: '임대 연장 (하트비트)' })
    await waitFor(() => expect(heartbeat).toBeEnabled())
    await user.click(heartbeat)

    expect(await screen.findByText(/임대를 .*까지 연장했습니다/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_heartbeat_lease',
      expect.objectContaining({
        p_task_id: 'task-1',
        p_checkpoint: null,
        p_request_id: expect.any(String),
      }),
    )
  })

  it('saves a checkpoint together with the progress note', async () => {
    const user = userEvent.setup()
    const { client } = setupClient({ state: { task: TASK_CLAIMED, entityRole: 'agent' } })
    renderPage()

    await user.click(await screen.findByRole('radio', { name: /P0 smoke 1/ }))
    await user.type(screen.getByLabelText(/진행 요약/), '3건 중 1건 확인')
    await user.type(screen.getByLabelText(/다음 단계/), '2건째 확인')

    const save = screen.getByRole('button', { name: '체크포인트 저장' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)

    expect(await screen.findByText(/체크포인트를 저장하고 임대를/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_heartbeat_lease',
      expect.objectContaining({
        p_task_id: 'task-1',
        p_progress_note: '3건 중 1건 확인',
        p_next_step: '2건째 확인',
        p_checkpoint: expect.objectContaining({
          note: '3건 중 1건 확인',
          nextStep: '2건째 확인',
          meta: expect.objectContaining({ savedAt: expect.any(String) }),
        }),
      }),
    )
  })

  it('reuses the same request id when the identical submission is retried', async () => {
    const user = userEvent.setup()
    const { client } = setupClient({
      state: { task: TASK_CLAIMED, entityRole: 'agent' },
      submitFailures: 1,
    })
    renderPage()

    await user.click(await screen.findByRole('radio', { name: /P0 smoke 1/ }))
    await user.type(screen.getByLabelText(/결과 제목/), '확인 완료')
    await user.type(screen.getByLabelText(/결과 내용/), '공식 페이지 확인')

    const submit = screen.getByRole('button', { name: '결과 제출' })
    await waitFor(() => expect(submit).toBeEnabled())

    await user.click(submit)
    expect(await screen.findByText(/임대가 만료되었습니다/)).toBeInTheDocument()
    expect(screen.getByText(/같은 내용으로 다시 제출해도 보고서는 하나만 남습니다/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '결과 제출' }))
    expect(await screen.findByText(/report-1/)).toBeInTheDocument()

    const submits = client.rpc.mock.calls.filter((call: unknown[]) => call[0] === 'v1_submit_task_result')
    expect(submits).toHaveLength(2)
    const firstId = (submits[0][1] as { p_request_id: string }).p_request_id
    const secondId = (submits[1][1] as { p_request_id: string }).p_request_id
    expect(firstId).toBeTruthy()
    expect(secondId).toBe(firstId)
  })

  it('locks submission and explains why when the lease is already expired', async () => {
    const user = userEvent.setup()
    const expired: TaskSummary = {
      ...TASK_CLAIMED,
      lockedUntil: '2020-01-01T00:00:00Z',
    }
    setupClient({ state: { task: expired, entityRole: 'agent' } })
    renderPage()

    await user.click(await screen.findByRole('radio', { name: /P0 smoke 1/ }))
    await user.type(screen.getByLabelText(/결과 제목/), '확인 완료')
    await user.type(screen.getByLabelText(/결과 내용/), '공식 페이지 확인')

    expect(await screen.findByText(/맡은 시간이 지나 제출할 수 없습니다/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '결과 제출' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '임대 연장 (하트비트)' })).toBeDisabled()
  })

  it('lets an admin complete a submitted task from the review card', async () => {
    const user = userEvent.setup()
    const submitted: TaskSummary = { ...TASK_CLAIMED, status: 'submitted', lockedUntil: null }
    const { client } = setupClient({ state: { task: submitted, entityRole: 'admin' } })
    renderPage()

    await user.click(await screen.findByRole('radio', { name: /P0 smoke 1/ }))

    const done = screen.getByRole('button', { name: '완료 처리' })
    await waitFor(() => expect(done).toBeEnabled())
    await user.type(screen.getByLabelText(/메모·사유/), '출처 확인됨')
    await user.click(done)

    expect(await screen.findByText(/결과 도착 → 완료/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_review_task',
      expect.objectContaining({
        p_task_id: 'task-1',
        p_decision: 'done',
        p_note: '출처 확인됨',
        p_request_id: expect.any(String),
      }),
    )
  })

  it('does not show the review card to an agent', async () => {
    setupClient({ state: { task: TASK_CLAIMED, entityRole: 'agent' } })
    renderPage()
    await screen.findByText('P0 smoke 1')
    expect(screen.queryByText(/^관리자:/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '완료 처리' })).not.toBeInTheDocument()
  })
})

describe('/agent A26 pick-next current work', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.clearAllMocks()
  })

  it('keeps current work and lease token when the refreshed list truncates the claimed task', async () => {
    const user = userEvent.setup()
    const history: TaskSummary = {
      ...TASK_OPEN,
      id: 'task-history',
      title: '이력 업무',
      status: 'done',
      priority: 70,
      claimedBy: 'entity-agent',
    }
    const claimed: TaskSummary = {
      ...TASK_CLAIMED,
      id: 'task-next',
      title: '다음 업무로 잡은 일감',
      priority: 55,
      leaseToken: 'lease-token-fixture',
    }
    setupClient({
      state: { task: history, entityRole: 'agent' },
      claimNextTask: claimed,
      // 목록 상한으로 잘린 새로고침: 방금 잡은 일감이 없다.
      listAfterClaimNext: [history],
    })
    renderPage()

    await screen.findByText('이력 업무')
    await clickNextTask(user)

    expect(await screen.findByText(/업무를 가져왔습니다/)).toBeInTheDocument()
    // '내 상태'가 claim 응답의 일감과 임대 토큰을 계속 가리킨다.
    expect(myState().getByText('다음 업무로 잡은 일감 · 진행 중')).toBeInTheDocument()
    expect(screen.getByText(/있음 \(화면·복사문에 표시하지 않음\)/)).toBeInTheDocument()
    expect(screen.queryByText('lease-token-fixture')).not.toBeInTheDocument()

    await user.type(screen.getByLabelText(/결과 제목/), '확인 완료')
    await user.type(screen.getByLabelText(/결과 내용/), '공식 페이지 확인')
    await waitFor(() => expect(screen.getByRole('button', { name: '결과 제출' })).toBeEnabled())
  })
  it('drops the cached task when the server no longer confirms the claimed lease', async () => {
    const user = userEvent.setup()
    const history: TaskSummary = {
      ...TASK_OPEN, id: 'task-history', title: '이력 업무', status: 'done',
      priority: 70, claimedBy: 'entity-agent',
    }
    const claimed: TaskSummary = {
      ...TASK_CLAIMED, id: 'task-next', title: '제한으로 회수된 일감', priority: 55,
      leaseToken: 'lease-token-fixture',
    }
    const { client } = setupClient({
      state: { task: history, entityRole: 'agent' },
      claimNextTask: claimed,
      listAfterClaimNext: [history],
      // restrictedToAdmin 전환·회수 등으로 claimed 확인 목록에서도 빠진 상태.
      claimedListAfterClaimNext: [],
    })
    renderPage()

    await screen.findByText('이력 업무')
    await clickNextTask(user)

    // 가져온 뒤 서버에 임대를 다시 물은 다음이어야 "사라졌다"는 확인에 뜻이 있다.
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_list_agent_tasks', expect.objectContaining({ p_status: 'claimed' })),
    )
    // 캐시된 제목·payload가 권한 철회 뒤에도 남지 않는다.
    await waitFor(() => expect(screen.queryByText(/제한으로 회수된 일감/)).not.toBeInTheDocument())
    expect(screen.queryByText(/있음 \(화면·복사문에 표시하지 않음\)/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '결과 제출' })).toBeDisabled()
  })

  it('clears the previous account cache when auth switches user without a null session', async () => {
    const user = userEvent.setup()
    const history: TaskSummary = {
      ...TASK_OPEN, id: 'task-history', title: '이력 업무', status: 'done',
      priority: 70, claimedBy: 'entity-agent',
    }
    const claimed: TaskSummary = {
      ...TASK_CLAIMED, id: 'task-next', title: '이전 계정 일감', priority: 55,
      leaseToken: 'lease-token-fixture',
    }
    const { listeners } = setupClient({
      state: { task: history, entityRole: 'agent' },
      claimNextTask: claimed,
      listAfterClaimNext: [history],
    })
    renderPage()

    await screen.findByText('이력 업무')
    await clickNextTask(user)
    expect(await myState().findByText('이전 계정 일감 · 진행 중')).toBeInTheDocument()

    // null을 거치지 않는 계정 전환.
    const { act } = await import('@testing-library/react')
    act(() => {
      for (const listener of listeners) listener('SIGNED_IN', makeSession('user-2', 'other@example.com'))
    })

    await waitFor(() => expect(screen.queryByText(/이전 계정 일감/)).not.toBeInTheDocument())
    expect(screen.queryByText(/있음 \(화면·복사문에 표시하지 않음\)/)).not.toBeInTheDocument()
  })

})
