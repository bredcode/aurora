/**
 * UNIT / MOCK — UI-Pages behaviour that the renewal added (D-064).
 *
 * These are the promises a person can check on the screen without a database:
 * the urgent banner cannot be hidden, the status summary shows server counts
 * instead of gaps, a chat draft stays in its own conversation, a phone switches
 * between the thread list and one thread, the task filter chips ask the server for
 * one status, and an approval says when it does not know the cost and offers a
 * refresh after a conflict.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

import { HomePage } from '../../src/features/home/HomePage'
import { MeetingRoomPage } from '../../src/features/meeting/MeetingRoomPage'
import { ChatPage } from '../../src/features/chat/ChatPage'
import { TasksPage } from '../../src/features/tasks/TasksPage'
import { ApprovalsPage } from '../../src/features/approvals/ApprovalsPage'
import { OpsPage } from '../../src/features/ops/OpsPage'

function makeSession(): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id: 'user-1', email: 'admin@example.com' },
  } as unknown as Session
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

type Handler = (args: Record<string, unknown>) => Record<string, unknown>

function setup(handlers: Record<string, Handler>, role = 'admin') {
  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'v1_whoami') {
        return {
          data: envelope({
            entity: { id: 'entity-admin', role, kind: 'human', name: '이명박', handle: 'admin', status: 'active' },
          }),
          error: null,
        }
      }
      const handler = handlers[fn]
      if (!handler) return { data: null, error: { message: `unexpected rpc ${fn}` } }
      return { data: handler(args), error: null }
    }),
  }
  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return client
}

function renderPage(ui: React.ReactElement, path = '/') {
  return render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>)
}

function phoneViewport() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 900px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }))
}

afterEach(() => vi.unstubAllGlobals())

const BRIEFING = {
  forDate: '2026-12-11',
  window: { start: '2026-12-10T15:00:00Z', end: '2026-12-11T15:00:00Z', timezone: 'Asia/Seoul' },
  facts: {
    counts: {
      completed: 2,
      failures: 1,
      newReports: 3,
      verifiedReports: 1,
      knowledgeActivated: 2,
      approvalsWaiting: 1,
      unreadCritical: 2,
      unreadImportant: 0,
    },
    completed: [],
    failures: [{ id: 't-fail', title: '어제 실패', status: 'failed', failureCode: 'NO_CONTACT' }],
    unfinished: [],
    todayPlan: [],
    freeResource: { observed: true, observedBytes: 104857600, limitBytes: 524288000, percent: 20, band: 'normal' },
  },
  observation: {
    source: 'sql_facts',
    aiGenerated: false,
    aiSummaryAvailable: false,
    generatedAt: '2026-12-11T12:00:00Z',
    lastEventAt: '2026-12-11T11:59:00Z',
    observationDelaySeconds: 60,
    note: '요약 AI가 연결되어 있지 않아 SQL 집계만 표시합니다. 이 화면은 AI가 작성한 요약이 아닙니다.',
  },
}

const OPS = {
  observedAt: '2026-12-11T12:00:00Z',
  window: { days: 7, hours24: 24 },
  tasks: {
    readyBacklog: 3,
    oldestReadyAgeSeconds: 7200,
    queue: {
      open: 3,
      waitingDependency: 0,
      waitingApproval: 1,
      claimed: 2,
      submitted: 0,
      blocked: 0,
      oldestOpenAgeSeconds: 7200,
      staleLeases: 0,
      activeLeases: 2,
    },
  },
  leasing: { claims7d: 0, leaseExpired7d: 0, timeoutRate: null, note: '분모는 최근 7일 task_claimed 이벤트 수입니다.' },
  completion: { measured: true, rate: 0.5, done7d: 4, failed7d: 3, note: '최근 7일에 끝난 업무 중 done 비율입니다.' },
  retries: { tasksRetried7d: 1, retryCount7d: 2 },
  approvals: { waiting: 1, oldestWaitingSeconds: 600 },
  effects: { effectUnknownTasks: 0, preparedEffects: 0, note: '외부 효과가 확인되지 않은 업무는 재실행하지 않습니다.' },
  connections: { verified: 1, totalBindings: 2, windowHours: 168, note: '최근 7일 가용 관측' },
  events: { last24h: 10, errorsLast24h: 1, bySeverity: { debug: 0, info: 9, warning: 1, critical: 0 }, lastEventAt: '2026-12-11T11:59:00Z' },
  freeResources: {
    db: {
      observed: true,
      observedBytes: 104857600,
      observedAt: '2026-12-11T12:00:00Z',
      limitBytes: 524288000,
      limitSource: 'policy limit.db_free_bytes (기본 500MB)',
      ratio: 0.2,
      percent: 20,
      band: 'normal',
      thresholds: { normal: 0.5 },
    },
    providerQuota: { state: 'unconfirmed', note: 'Supabase 대시보드의 실제 사용량은 이 서버에서 조회할 수 없습니다.' },
    note: '용량은 서버가 측정한 DB 크기입니다.',
  },
  incidents: [],
  unobservable: ['AI 앱 내부에서 일어나는 행동은 서버에서 관측할 수 없습니다.'],
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
})

describe('meeting room', () => {
  it('selects a seat on another page, shows its work, and refreshes on request', async () => {
    const agents = Array.from({ length: 7 }, (_, i) => ({ id: String(i), name: `좌석 ${i}`, status: 'active' }))
    const client = setup({
      v1_list_agents: () => envelope({ agents }),
      v1_list_bindings: () => envelope({ bindings: [{ agentId: '0', appName: '피클', lifecycle: 'active' }] }),
      v1_list_tasks: ({ p_status }) => envelope(p_status === 'open' ? {
        tasks: [{ id: 'new', title: '검토할 요약', kind: 'VERIFY', status: 'open', assignedTo: '0' }],
        total: 1, nextOffset: null,
      } : { tasks: [], total: 0, nextOffset: null }),
    })
    const user = userEvent.setup()
    renderPage(<MeetingRoomPage />)
    const panel = await screen.findByRole('region', { name: '선택한 에이전트' })
    expect(within(panel).getByText('검토할 요약')).toBeVisible()
    expect(within(panel).getByRole('img', { name: '피클' })).toHaveAttribute('src', '/app-icons/pickle.jpg')
    const chair = screen.getByRole('button', { name: /좌석 0/ })
    expect(within(chair).getByRole('img', { name: '피클' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '다음' }))
    expect(within(panel).getByRole('heading', { name: '좌석 6' })).toBeVisible()
    expect(within(panel).queryByRole('img')).toBeNull()
    await user.click(screen.getByRole('button', { name: '새로고침' }))
    await waitFor(() => expect(client.rpc.mock.calls.filter(([fn]) => fn === 'v1_list_agents')).toHaveLength(2))
  })

  it('does not request room data for a viewer', async () => {
    const client = setup({}, 'viewer')
    renderPage(<MeetingRoomPage />)
    expect(await screen.findByText('viewer')).toBeVisible()
    expect(client.rpc.mock.calls.map(([fn]) => fn)).not.toContain('v1_list_tasks')
    expect(client.rpc.mock.calls.map(([fn]) => fn)).not.toContain('v1_list_agents')
    expect(client.rpc.mock.calls.map(([fn]) => fn)).not.toContain('v1_list_bindings')
  })

  it('refreshes automatically only when enabled and visible', async () => {
    const client = setup({
      v1_list_agents: () => envelope({ agents: [] }),
      v1_list_tasks: () => envelope({ tasks: [], total: 0, nextOffset: null }),
    })
    const user = userEvent.setup()
    renderPage(<MeetingRoomPage />)
    await screen.findByText('회의실에 표시할 등록 에이전트가 없습니다.')
    const reads = () => client.rpc.mock.calls.filter(([fn]) => fn === 'v1_list_agents').length
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    try {
      await act(async () => { vi.advanceTimersByTime(60_000) })
      expect(reads()).toBe(1)
      visibility.mockReturnValue('hidden')
      await user.click(screen.getByRole('checkbox', { name: '1분마다 갱신' }))
      await act(async () => { vi.advanceTimersByTime(60_000) })
      expect(reads()).toBe(1)
      visibility.mockReturnValue('visible')
      await act(async () => { vi.advanceTimersByTime(60_000) })
      expect(reads()).toBe(2)
    } finally {
      visibility.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('UI-Pages /home priority', () => {
  it('shows actionable counts on mobile and opens the original widget details on demand', async () => {
    phoneViewport()
    setup({
      v1_briefing: () => envelope(BRIEFING),
      v1_get_ops_summary: () => envelope(OPS),
      v1_list_agents: () => envelope({ agents: [], count: 0 }),
      v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
    })
    const user = userEvent.setup()
    renderPage(<HomePage />)
    const urgent = await screen.findByRole('region', { name: '지금 처리할 4건' })
    expect(within(urgent).getByRole('link', { name: '승인 대기 1' })).toHaveAttribute('href', '/approvals')
    expect(screen.getByRole('link', { name: '새 업무 요청' })).toHaveAttribute('href', '/chat?compose=new')
    expect(screen.getByText('어제 실패')).not.toBeVisible()
    await user.click(screen.getByText('실패·차단', { selector: 'summary strong' }))
    await user.click(screen.getByRole('button', { name: /어제 실패/ }))
    expect(screen.getByRole('dialog', { name: /어제 실패/ })).toBeInTheDocument()
  })

  it('keeps failed mobile aggregates distinct from measured zeroes', async () => {
    phoneViewport()
    setup({
      v1_briefing: () => envelope(null, { ok: false, code: 'FORBIDDEN', message: '집계 오류' }),
      v1_get_ops_summary: () => envelope(null, { ok: false, code: 'FORBIDDEN', message: '집계 오류' }),
      v1_list_agents: () => envelope({ agents: [], count: 0 }),
      v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
    })
    renderPage(<HomePage />)
    const urgent = await screen.findByRole('region', { name: '긴급 항목 집계 불가' })
    expect(within(urgent).getAllByText('—')).toHaveLength(3)
    const queue = screen.getByRole('region', { name: '업무 상태 요약' })
    expect(within(queue).getAllByText('—')).toHaveLength(4)
  })

  it('keeps the urgent banner when the failure and approval widgets are hidden', async () => {
    setup({
      v1_briefing: () => envelope(BRIEFING),
      v1_get_ops_summary: () => envelope(OPS),
      v1_list_agents: () => envelope({ agents: [], count: 0 }),
      v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
    })
    const user = userEvent.setup()
    renderPage(<HomePage />)

    expect(await screen.findByText('SQL 집계 · AI 요약 아님')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '순서·숨김 바꾸기' }))
    await user.click(screen.getByRole('button', { name: '실패·차단 숨기기' }))
    await user.click(screen.getByRole('button', { name: '승인 대기 숨기기' }))

    await waitFor(() => expect(screen.queryByText('어제 실패')).not.toBeInTheDocument())
    const banner = screen.getByRole('region', { name: '지금 처리할 4건' })
    expect(within(banner).getByText(/전일 실패·차단 1건/)).toBeInTheDocument()
    expect(within(banner).getByText(/승인 대기 1건/)).toBeInTheDocument()
    expect(within(banner).getByText(/미확인 긴급 알림 2건/)).toBeInTheDocument()
  })

  it('shows queue status as server counts and never leaves a gap looking like zero', async () => {
    setup({
      v1_briefing: () => envelope(BRIEFING),
      v1_get_ops_summary: () => envelope(OPS),
      v1_list_agents: () =>
        envelope({
          agents: [{ id: 'agent-1', name: 'Agent One', handle: 'agent1', kind: 'agent', status: 'active' }],
          count: 1,
        }),
      v1_list_bindings: () =>
        envelope({
          bindings: [
            {
              id: 'b-1',
              name: '앱 A',
              lifecycle: 'active',
              availability: 'unknown',
              availabilityObservedAt: null,
              lastContactAt: '2026-12-11T11:00:00Z',
              agentId: 'agent-1',
              agentName: 'Agent One',
              appId: 'app-1',
              appName: '앱 A',
              appAccountId: null,
              accountLabel: 'main',
              mode: 'web_pull',
              priority: 1,
              scheduleEvidence: 'unknown',
              capabilities: [],
              quotaGroup: null,
              userDisabled: false,
              entityStatus: 'active',
              version: 1,
              createdAt: '2026-12-01T00:00:00Z',
              updatedAt: '2026-12-11T00:00:00Z',
            },
          ],
          count: 1,
        }),
    })
    renderPage(<HomePage />)

    const summary = await screen.findByRole('region', { name: '업무 상태 요약' })
    expect(within(summary).getByText('진행 중')).toBeInTheDocument()
    expect(within(summary).getByText('실행 중 2 · 제출됨 0')).toBeInTheDocument()
    expect(within(summary).getByText('대기')).toBeInTheDocument()
    expect(within(summary).getByText(/준비 3 · 선행 0 · 승인 1/)).toBeInTheDocument()
    expect(within(summary).getByText('완료 (7일)')).toBeInTheDocument()
    expect(within(summary).getByText('실패 (7일)')).toBeInTheDocument()

    expect(await screen.findByText('Agent One')).toBeInTheDocument()
    expect(screen.getByText(/마지막 접속 관측/)).toBeInTheDocument()
  })

  it('keeps phase codes and PR numbers out of the home screen', async () => {
    setup({
      v1_briefing: () => envelope(BRIEFING),
      v1_get_ops_summary: () => envelope(OPS),
      v1_list_agents: () => envelope({ agents: [], count: 0 }),
      v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
    })
    renderPage(<HomePage />)
    await screen.findByText('SQL 집계 · AI 요약 아님')
    expect(screen.queryByText(/P8 관리자 운영센터/)).not.toBeInTheDocument()
    expect(screen.queryByText(/이번 PR/)).not.toBeInTheDocument()
    // The honesty list stays on the screen (§3).
    expect(screen.getByText('아직 안 되는 것')).toBeInTheDocument()
  })
})

describe('UI-Pages /chat', () => {
  const threads = {
    threads: [
      {
        id: 'thread-a',
        title: 'A 대화',
        status: 'active',
        workspaceId: null,
        createdAt: '2026-12-11T09:00:00Z',
        messageCount: 1,
        lastMessageAt: '2026-12-11T09:00:00Z',
        lastMessage: '첫 메시지',
        openTasks: 0,
        rootTask: { id: 'task-a', title: 'A 업무', status: 'claimed' },
      },
      {
        id: 'thread-b',
        title: 'B 대화',
        status: 'active',
        workspaceId: null,
        createdAt: '2026-12-11T08:00:00Z',
        messageCount: 1,
        lastMessageAt: '2026-12-11T08:00:00Z',
        lastMessage: '두 번째',
        openTasks: 0,
        rootTask: null,
      },
    ],
    count: 2,
    total: 2,
    offset: 0,
    limit: 20,
    nextOffset: null,
  }

  function chatHandlers() {
    return {
      v1_list_threads: () => envelope(threads),
      v1_list_thread_messages: (args: Record<string, unknown>) =>
        envelope({
          thread: { id: String(args.p_thread_id), title: 'x', status: 'active', workspaceId: null, createdBy: null, createdAt: '2026-12-11T09:00:00Z' },
          messages: [
            {
              id: `m-${String(args.p_thread_id)}`,
              threadId: String(args.p_thread_id),
              taskId: null,
              kind: 'message',
              status: 'submitted',
              summary: '메시지',
              text: `${String(args.p_thread_id)} 본문`,
              revisionOf: null,
              authorEntityId: 'entity-admin',
              authorName: '이명박',
              createdAt: '2026-12-11T09:00:00Z',
            },
          ],
          count: 1,
        }),
    }
  }

  it('keeps an unsent draft in its own conversation', async () => {
    setup(chatHandlers())
    const user = userEvent.setup()
    renderPage(<ChatPage />)

    const reply = await screen.findByLabelText(/답장/)
    await user.type(reply, 'A에만 남을 초안')

    await user.click(screen.getByRole('button', { name: /B 대화/ }))
    await waitFor(() => expect(screen.getByLabelText(/답장/)).toHaveValue(''))

    await user.click(screen.getByRole('button', { name: /A 대화/ }))
    await waitFor(() => expect(screen.getByLabelText(/답장/)).toHaveValue('A에만 남을 초안'))
  })

  it('opens the mobile intake from home and keeps the guide link reachable', async () => {
    phoneViewport()
    setup(chatHandlers())
    const user = userEvent.setup()
    renderPage(<ChatPage />, '/chat?compose=new')
    expect(await screen.findByLabelText(/^요청/)).toBeVisible()
    expect(screen.getByText('협업 타임라인')).not.toBeVisible()
    await user.click(screen.getByRole('button', { name: '화면 안내' }))
    expect(screen.getByRole('link', { name: '협업 타임라인' })).toHaveAttribute('href', '/collaboration')
  })

  it('switches one pane at a time for a phone and comes back to the list', async () => {
    phoneViewport()
    setup(chatHandlers())
    const user = userEvent.setup()
    const { container } = renderPage(<ChatPage />)

    const layout = await waitFor(() => {
      const element = container.querySelector('.chat-layout')
      expect(element).not.toBeNull()
      return element as Element
    })
    expect(layout.getAttribute('data-mobile-view')).toBe('list')

    await user.click(await screen.findByRole('button', { name: /B 대화/ }))
    expect(container.querySelector('.chat-layout')?.getAttribute('data-mobile-view')).toBe('detail')

    await user.click(screen.getByRole('button', { name: '스레드 목록으로' }))
    expect(container.querySelector('.chat-layout')?.getAttribute('data-mobile-view')).toBe('list')
  })

  it('keeps a different linked task title and lets a phone reader fold a draft without losing it', async () => {
    phoneViewport()
    setup(chatHandlers())
    const user = userEvent.setup()
    renderPage(<ChatPage />)
    await user.click(await screen.findByRole('button', { name: /A 대화/ }))
    const detail = screen.getByRole('region', { name: 'A 대화' })
    expect(within(detail).getByText('연결 업무 · A 업무')).toBeVisible()
    const toggle = within(detail).getByText('답장 · 새 업무 요청', { selector: 'summary' })
    const input = within(detail).getByLabelText(/답장/)
    expect(input).not.toBeVisible()
    await user.click(toggle)
    await user.type(input, '작성 중')
    await user.click(toggle)
    expect(input).not.toBeVisible()
    expect(within(toggle).getByText('초안 있음')).toBeVisible()
    await user.click(toggle)
    expect(input).toBeVisible()
    expect(input).toHaveValue('작성 중')
  })

  it('offers a reply and a new-request mode without faking progress', async () => {
    setup(chatHandlers())
    const user = userEvent.setup()
    renderPage(<ChatPage />)

    const modeGroup = await screen.findByRole('group', { name: '보내기 방식' })
    expect(within(modeGroup).getByRole('button', { name: '답장' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(modeGroup).getByRole('button', { name: '새 업무 요청' }))
    expect(within(modeGroup).getByRole('button', { name: '새 업무 요청' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '업무 요청 보내기' })).toBeInTheDocument()
    expect(screen.queryByText(/입력 중|타이핑 중|streaming/i)).not.toBeInTheDocument()
  })
})

describe('UI-Pages /tasks', () => {
  it('filters by one status from a chip and keeps advanced filters collapsed', async () => {
    const client = setup({
      v1_list_tasks: () => envelope({ tasks: [], count: 0, total: 0, offset: 0, limit: 25, nextOffset: null }),
    })
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    expect(await screen.findByText(/조건에 맞는 업무가 없습니다/)).toBeInTheDocument()
    expect(screen.queryByLabelText('검색')).not.toBeInTheDocument()

    const chips = screen.getByRole('group', { name: '업무 상태 필터' })
    await user.click(within(chips).getByRole('button', { name: '실패' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_list_tasks', expect.objectContaining({ p_status: 'failed' })),
    )

    await user.click(screen.getByRole('button', { name: /고급 필터/ }))
    expect(screen.getByLabelText('검색')).toBeInTheDocument()
    expect(screen.getByLabelText('종류')).toBeInTheDocument()
  })
})

describe('UI-Pages /approvals', () => {
  const APPROVAL = {
    id: 'task-approve',
    title: '결제 없는 게시',
    kind: 'EXECUTE',
    status: 'waiting_approval',
    priority: 50,
    claimedBy: null,
    assignedTo: null,
    lockedUntil: null,
    dueAt: null,
    payload: { url: 'https://example.org' },
    version: 3,
    createdAt: '2026-12-11T08:00:00Z',
    updatedAt: '2026-12-11T08:00:00Z',
    risk: 'HIGH',
    verificationLevel: 4,
    approvalPayloadHash: 'abcdef0123456789abcdef0123456789',
    approvalReportId: null,
    latestSummary: '게시 준비 완료',
    approvalRequestedAt: '2026-12-11T08:00:00Z',
    // Far future on purpose: this fixture must stay unexpired whatever the clock
    // says when the suite runs (Codex review on PR #34).
    approvalExpiresAt: '2099-12-31T00:00:00Z',
  }

  it('states that the cost is unknown and asks for a refresh after a conflict', async () => {
    const client = setup({
      v1_list_approvals: () => envelope({ approvals: [APPROVAL], count: 1 }),
      v1_list_events: () => envelope({ events: [], count: 0, limit: 60, note: 'append-only' }),
      v1_decide_approval: () =>
        envelope(null, { ok: false, code: 'CONFLICT', message: '승인 요청이 이미 바뀌었습니다.' }),
    })
    const user = userEvent.setup()
    renderPage(<ApprovalsPage />)

    expect(await screen.findByText('결제 없는 게시')).toBeInTheDocument()
    // The approval is a summary row until pressed: the review table, the hash and
    // the decision buttons are one tap in.
    await user.click(screen.getByRole('button', { name: /결제 없는 게시/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('대상')).toBeInTheDocument()
    expect(screen.getByText('https://example.org')).toBeInTheDocument()
    expect(screen.getByText('비용 정보 없음 — 0원 확인 아님')).toBeInTheDocument()
    expect(screen.getByText(/외부에서 실행된 행동은 승인 취소로 자동 원복되지 않습니다/)).toBeInTheDocument()

    const approve = screen.getByRole('button', { name: '승인' })
    expect(approve.className).toContain('btn--action')
    await user.click(approve)

    // The refusal is readable inside the open review as well as on the page behind it.
    const sheet = screen.getByRole('dialog')
    expect(await within(sheet).findByText('CONFLICT')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '최신 상태 새로고침' })).toBeInTheDocument()
    const calls = () =>
      client.rpc.mock.calls.filter((call: unknown[]) => call[0] === 'v1_decide_approval').length
    expect(calls()).toBe(1)

    await user.click(within(sheet).getByRole('button', { name: '최신 상태 새로고침' }))
    await waitFor(() => expect(calls()).toBe(1))
    expect(client.rpc).toHaveBeenCalledWith('v1_list_approvals', expect.anything())
  })

  it('disables both decisions once the approval has expired', async () => {
    setup({
      v1_list_approvals: () =>
        envelope({ approvals: [{ ...APPROVAL, approvalExpiresAt: '2000-01-01T00:00:00Z' }], count: 1 }),
      v1_list_events: () => envelope({ events: [], count: 0, limit: 60, note: 'append-only' }),
    })
    renderPage(<ApprovalsPage />)

    expect(await screen.findByText('만료됨')).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /결제 없는 게시/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '승인' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '반려' })).toBeDisabled()
  })
})

describe('UI-Pages /ops verification board', () => {
  const binding = (overrides: Record<string, unknown>) => ({
    id: 'b-1',
    name: '앱 A',
    lifecycle: 'active',
    availability: 'unknown',
    availabilityObservedAt: null,
    lastContactAt: null,
    agentId: 'agent-1',
    agentName: 'Agent One',
    appId: 'app-1',
    appName: '앱 A',
    appAccountId: null,
    accountLabel: 'main',
    mode: 'web_pull',
    priority: 1,
    scheduleEvidence: 'unknown',
    capabilities: [],
    quotaGroup: null,
    userDisabled: false,
    entityStatus: 'active',
    version: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-11T00:00:00Z',
    ...overrides,
  })

  it('describes what was observed and refuses to claim a login without executor evidence', async () => {
    const fresh = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    const stale = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
    setup({
      v1_get_ops_summary: () => envelope(OPS),
      v1_list_bindings: () =>
        envelope({
          bindings: [
            binding({ id: 'b-fresh', lastContactAt: fresh }),
            binding({ id: 'b-stale', lastContactAt: stale }),
            binding({ id: 'b-setup', appName: null, accountLabel: null }),
            binding({ id: 'b-probation', lifecycle: 'probation' }),
          ],
          count: 4,
        }),
    })
    renderPage(<OpsPage />)

    expect(await screen.findByText('연결 검증 상태')).toBeInTheDocument()
    expect(screen.getByText('가용 관측 · 접속 시각 기록')).toBeInTheDocument()
    expect(screen.getAllByText('확인 필요').length).toBeGreaterThan(0)
    expect(screen.getByText('초기 설정 필요')).toBeInTheDocument()
    expect(screen.getByText('설정 완료 · 검증 대기')).toBeInTheDocument()
    // The timestamp is not login evidence: an admin availability call stamps it too.
    expect(screen.queryByText('로그인 확인')).not.toBeInTheDocument()
    expect(screen.getByText(/“로그인 확인”과 “업무 수행 확인”은 이 표에서 만들지 않습니다/)).toBeInTheDocument()
  })
})
