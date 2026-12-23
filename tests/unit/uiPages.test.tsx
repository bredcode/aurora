/**
 * UNIT / MOCK — UI-Pages behaviour that the renewal added (D-064).
 *
 * These are the promises a person can check on the screen without a database:
 * the to-do list on the home cannot be hidden, a failed read is not an empty list, a chat draft stays in its own conversation, a phone switches
 * between the thread list and one thread, the task filter chips ask the server for
 * one status, and an approval says when it does not know the cost and offers a
 * refresh after a conflict.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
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
  return render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>)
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
    const panel = await screen.findByRole('region', { name: '선택한 AI' })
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
    await screen.findByText('등록된 AI가 없습니다.')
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
  const HOME = {
    attention: [
      {
        kind: 'approval', id: 'task-pay', taskId: 'task-pay', title: '블로그 글 게시', detail: '블로그 글 게시: 초안을 마쳤습니다', severity: 'critical',
        at: '2026-12-11T08:00:00Z', expiresAt: '2099-12-31T00:00:00Z', expired: false, agentName: null, actionType: null, failureCode: null,
      },
      {
        kind: 'agent_request', id: 'req-1', taskId: 'task-9', title: '어느 계정으로 올릴까요?', detail: null, severity: 'important',
        at: '2026-12-11T08:30:00Z', expiresAt: null, expired: false, agentName: '머스크', actionType: 'question', failureCode: null,
      },
      {
        kind: 'problem', id: 'alert-1', taskId: 't-fail', title: '공고 조사', detail: '세 번 시도했습니다', severity: 'critical',
        at: '2026-12-11T09:00:00Z', expiresAt: null, expired: false, agentName: null, actionType: 'failure', failureCode: 'NO_CONTACT',
      },
    ],
    counts: { total: 3, approvals: 1, agent_requests: 1, checks: 0, problems: 1, active: 1, waiting: 4, resultsToday: 2, unreadNotifications: 3 },
    results: [
      {
        reportId: 'r-1', taskId: 'task-1', title: '무료 정책 조사', summary: '무료 정책 조사 결과: 후보 3곳이 무료입니다', agentName: '피클',
        taskStatus: 'done', verified: true, createdAt: '2026-12-11T10:00:00Z',
      },
    ],
    active: [
      {
        taskId: 'task-2', title: '시세 정리', kind: 'EXECUTE', agentName: 'Agent One', startedAt: '2026-12-11T11:00:00Z',
        lastHeartbeatAt: '2026-12-11T11:30:00Z', progressNote: '5건 중 2건 확인',
      },
    ],
    agents: [{ id: 'agent-1', name: 'Agent One', handle: 'agent1', lastSeenAt: '2026-12-11T11:30:00Z', working: true }],
    emergencyStop: null,
    generatedAt: '2026-12-11T12:00:00Z',
  }

  const homeHandlers = (overrides: Partial<typeof HOME> = {}) => ({
    v1_home_overview: () => envelope({ ...HOME, ...overrides }),
    v1_briefing: () => envelope(BRIEFING),
    v1_get_ops_summary: () => envelope(OPS),
  })

  it('puts what waits for the person first and links each item to where it is decided', async () => {
    phoneViewport()
    setup(homeHandlers())
    renderPage(<HomePage />)

    expect(await screen.findByRole('heading', { level: 1, name: '할 일 3건' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '새 일 시키기' })).toHaveAttribute('href', '/chat?compose=new')

    const todo = screen.getByRole('list', { name: '내가 할 일 목록' })
    const links = within(todo).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/approvals?open=task-pay',
      '/approvals?open=req-1',
      '/tasks?query=t-fail&open=t-fail',
    ])
    // The title is not read twice, and a failure says why in words.
    expect(within(links[0]).getByText('초안을 마쳤습니다')).toBeInTheDocument()
    expect(within(links[1]).getByText('질문')).toBeInTheDocument()
    expect(within(links[2]).getByText(/응답 없음.* — 세 번 시도했습니다/)).toBeInTheDocument()
  })

  it('shows new results and running work with server counts', async () => {
    setup(homeHandlers())
    renderPage(<HomePage />)

    const results = await screen.findByRole('list', { name: '새 결과 목록' })
    expect(within(results).getByRole('link')).toHaveAttribute('href', '/reports?open=r-1')
    expect(within(results).getByText('후보 3곳이 무료입니다')).toBeInTheDocument()
    expect(within(results).getByText(/피클 · .* · 검증됨/)).toBeInTheDocument()

    expect(screen.getByRole('link', { name: '진행 중 1' })).toHaveAttribute('href', '/tasks?status=claimed')
    expect(screen.getByRole('link', { name: '대기 4' })).toHaveAttribute('href', '/tasks?status=open')
    expect(screen.getByRole('link', { name: '오늘 결과 2' })).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: '진행 중 업무 목록' })).getByText('5건 중 2건 확인')).toBeInTheDocument()
  })

  it('confirms a problem from the home without opening another screen', async () => {
    let answered = false
    const client = setup({
      ...homeHandlers(),
      v1_home_overview: () =>
        envelope(
          answered
            ? { ...HOME, attention: HOME.attention.slice(0, 2), counts: { ...HOME.counts, total: 2, problems: 0 } }
            : HOME,
        ),
      v1_ack_notification: () => {
        answered = true
        return envelope({ action: 'ack' })
      },
    })
    const user = userEvent.setup()
    renderPage(<HomePage />)

    await user.click(await screen.findByRole('button', { name: '확인했음: 공고 조사' }))
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_ack_notification',
      expect.objectContaining({ p_notification_id: 'alert-1', p_action: 'ack' }),
    )
    expect(await screen.findByRole('heading', { level: 1, name: '할 일 2건' })).toBeInTheDocument()
  })

  it('says a failed read is a failure, never an empty to-do list', async () => {
    phoneViewport()
    setup({
      v1_home_overview: () => envelope(null, { ok: false, code: 'INTERNAL', message: '집계 오류' }),
      v1_briefing: () => envelope(null, { ok: false, code: 'FORBIDDEN', message: '집계 오류' }),
      v1_get_ops_summary: () => envelope(null, { ok: false, code: 'FORBIDDEN', message: '집계 오류' }),
    })
    const user = userEvent.setup()
    renderPage(<HomePage />)

    expect(await screen.findByText(/집계 오류/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '오늘' })).toBeInTheDocument()
    expect(screen.queryByText(/할 일이 없습니다/)).not.toBeInTheDocument()

    await user.click(screen.getByText('어제 요약과 숫자'))
    const week = await screen.findByRole('region', { name: '최근 7일' })
    expect(within(week).getAllByText('—')).toHaveLength(4)
  })

  it('still fills the home when the site is ahead of the database', async () => {
    const task = { id: 'task-old', title: '예전 방식 업무', status: 'claimed', kind: 'EXECUTE', claimedAgentName: 'Agent One', lastHeartbeatAt: null }
    const client = setup({
      v1_list_approvals: () =>
        envelope({
          approvals: [{ id: 'task-pay', title: '블로그 글 게시', latestSummary: '초안', risk: 'HIGH', approvalRequestedAt: null, approvalExpiresAt: null }],
          count: 1,
        }),
      v1_list_notifications: () => envelope({ notifications: [], total: 0, counts: { unread: 0 } }),
      v1_list_reports: () => envelope({ reports: [], total: 0 }),
      v1_list_tasks: ({ p_status }) =>
        envelope(p_status === 'claimed' ? { tasks: [task], total: 1 } : { tasks: [], total: 7 }),
      v1_list_agents: () => envelope({ agents: [], count: 0 }),
    })
    const answer = client.rpc.getMockImplementation()!
    client.rpc.mockImplementation(async (fn, args) =>
      fn === 'v1_home_overview'
        ? { data: null, error: { message: 'Could not find the function public.v1_home_overview in the schema cache' } }
        : answer(fn, args),
    )
    renderPage(<HomePage />)

    expect(await screen.findByRole('heading', { level: 1, name: '할 일 1건' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /블로그 글 게시/ })).toHaveAttribute('href', '/approvals?open=task-pay')
    expect(screen.getByText('예전 방식 업무')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '대기 7' })).toBeInTheDocument()
  })

  it('keeps the to-do list when the failure and approval numbers are hidden', async () => {
    setup(homeHandlers())
    const user = userEvent.setup()
    renderPage(<HomePage />)

    await user.click(await screen.findByText('어제 요약과 숫자'))
    expect(await screen.findByText('어제 실패')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '순서·숨김 바꾸기' }))
    await user.click(screen.getByRole('button', { name: '어제 실패·멈춤 숨기기' }))
    await user.click(screen.getByRole('button', { name: '승인 대기 숨기기' }))

    await waitFor(() => expect(screen.queryByText('어제 실패')).not.toBeInTheDocument())
    expect(within(screen.getByRole('list', { name: '내가 할 일 목록' })).getAllByRole('listitem')).toHaveLength(3)
  })

  it('shows the week as server counts', async () => {
    setup(homeHandlers())
    const user = userEvent.setup()
    renderPage(<HomePage />)

    await user.click(await screen.findByText('어제 요약과 숫자'))
    const week = await screen.findByRole('region', { name: '최근 7일' })
    await waitFor(() => expect(week).toHaveTextContent(/진행 중2대기3완료4실패3/))
    expect(screen.getByText(/서버가 센 숫자입니다. AI가 쓴 요약이 아닙니다/)).toBeInTheDocument()
  })

  it('keeps phase codes and PR numbers out of the home screen', async () => {
    setup(homeHandlers())
    renderPage(<HomePage />)
    await screen.findByRole('heading', { level: 1, name: '할 일 3건' })
    expect(document.body.textContent).not.toMatch(/P\d 관리자|이번 PR|SQL|claimed|submitted/)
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
    await user.click(screen.getByRole('button', { name: '도움말' }))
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

    await user.click(screen.getByRole('button', { name: '대화 목록으로' }))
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
    const toggle = within(detail).getByText('답장 · 일 시키기', { selector: 'summary' })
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

  it('offers a reply and a job mode without faking progress', async () => {
    setup(chatHandlers())
    const user = userEvent.setup()
    renderPage(<ChatPage />)

    const modeGroup = await screen.findByRole('group', { name: '보내기 방식' })
    expect(within(modeGroup).getByRole('button', { name: '답장' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(modeGroup).getByRole('button', { name: '일 시키기' }))
    expect(within(modeGroup).getByRole('button', { name: '일 시키기' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '업무로 보내기' })).toBeInTheDocument()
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
    // Searching is one tap; the rest stays folded.
    expect(screen.getByRole('searchbox', { name: '검색' })).toBeVisible()
    expect(screen.getByLabelText('종류')).not.toBeVisible()

    const chips = screen.getByRole('group', { name: '업무 상태 필터' })
    await user.click(within(chips).getByRole('button', { name: '실패' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_list_tasks', expect.objectContaining({ p_status: 'failed' })),
    )

    await user.click(screen.getByText('자세히 거르기'))
    expect(screen.getByLabelText('종류')).toBeVisible()
    await user.type(screen.getByRole('searchbox', { name: '검색' }), '공고{Enter}')
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_list_tasks', expect.objectContaining({ p_status: 'failed', p_query: '공고' })),
    )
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

  it('cannot approve once expired, but can restart the period and approve then', async () => {
    let expiresAt = '2000-01-01T00:00:00Z'
    const client = setup({
      v1_list_approvals: () => envelope({ approvals: [{ ...APPROVAL, approvalExpiresAt: expiresAt }], count: 1 }),
      v1_list_agent_requests: () => envelope({ requests: [], count: 0 }),
      v1_decide_approval: () => {
        expiresAt = '2099-12-31T00:00:00Z'
        return envelope({ task: APPROVAL, decision: 'renew' }, { message: '승인 기한을 다시 시작했습니다.' })
      },
    })
    const user = userEvent.setup()
    renderPage(<ApprovalsPage />)

    expect(await screen.findByText('기한 지남')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /결제 없는 게시/ }))
    const sheet = within(await screen.findByRole('dialog'))
    expect(sheet.queryByRole('button', { name: '승인' })).toBeNull()
    expect(sheet.getByRole('button', { name: '반려' })).toBeEnabled()

    // An expired approval used to be a dead end. Restarting it is not an approval.
    await user.click(sheet.getByRole('button', { name: '기한 다시 시작' }))
    expect(client.rpc).toHaveBeenCalledWith('v1_decide_approval', expect.objectContaining({ p_decision: 'renew' }))
    expect(await sheet.findByText('승인 기한을 다시 시작했습니다.')).toBeInTheDocument()
    expect(await sheet.findByRole('button', { name: '승인' })).toBeEnabled()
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

    expect(await screen.findByRole('heading', { name: 'AI 연결 4개' })).toBeInTheDocument()
    expect(screen.getByText('최근 접속 있음')).toBeInTheDocument()
    expect(screen.getAllByText('확인 필요').length).toBeGreaterThan(0)
    expect(screen.getByText('초기 설정 필요')).toBeInTheDocument()
    expect(screen.getByText('설정 완료 · 검증 대기')).toBeInTheDocument()
    // The timestamp is not login evidence: an admin availability call stamps it too.
    expect(screen.queryByText('로그인 확인')).not.toBeInTheDocument()
    expect(screen.getByText(/“로그인 확인”과 “업무 수행 확인”은 이 표에서 만들지 않습니다/)).toBeInTheDocument()
  })
})

describe('/ops — tasks whose AI stopped answering', () => {
  const at = '2026-12-11T10:00:00Z'
  const LATE = [
    { type: 'stale_lease', severity: 'important', title: '혜택 조사', detail: '임대 12-11 10:00 만료', taskId: 'late-1', at },
    { type: 'stale_lease', severity: 'important', title: '공지 정리', detail: '임대 12-11 10:00 만료', taskId: 'late-2', at },
  ]
  const board = (incidents: typeof LATE) => ({
    ...OPS,
    tasks: { ...OPS.tasks, queue: { ...OPS.tasks.queue, staleLeases: incidents.length } },
    incidents,
  })
  const taken = (count: number) => envelope({ reclaimed: count, taskIds: [], batchLimit: 50 })
  const reclaims = (client: ReturnType<typeof setup>) => client.rpc.mock.calls.filter(([fn]) => fn === 'v1_reclaim_expired_leases')

  /** The server state: a reclaim empties the board, as the real function does. */
  const world = (answers: (() => unknown)[]) => {
    let late = LATE
    return setup({
      v1_get_ops_summary: () => envelope(board(late)),
      v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
      v1_reclaim_expired_leases: () => {
        const answer = answers.shift()!() as { ok: boolean }
        if (answer.ok) late = []
        return answer
      },
    })
  }

  it('offers nothing to reclaim while every AI is answering', async () => {
    setup({ v1_get_ops_summary: () => envelope(OPS), v1_list_bindings: () => envelope({ bindings: [], count: 0 }) })
    renderPage(<OpsPage />)

    expect(await screen.findByText('지금 문제가 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /회수하기/ })).not.toBeInTheDocument()
  })

  it('reclaims them from the board and shows the new state', async () => {
    const client = world([() => taken(2)])
    const user = userEvent.setup()
    renderPage(<OpsPage />)

    await user.click(await screen.findByRole('button', { name: '응답 없는 업무 2건 회수하기' }))

    expect(await screen.findByText(/응답 없는 업무 2건을 회수했습니다/)).toBeInTheDocument()
    expect(await screen.findByText('지금 문제가 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /회수하기/ })).not.toBeInTheDocument()
    expect(reclaims(client)).toEqual([['v1_reclaim_expired_leases', { p_limit: 50, p_request_id: expect.any(String) }]])
  })

  it('keeps the detail open with the reason when it fails, and closes it once it worked', async () => {
    const client = world([() => envelope(null, { ok: false, code: 'RETRY_LATER', message: '잠시 뒤 다시 시도하세요.' }), () => taken(2)])
    const user = userEvent.setup()
    renderPage(<OpsPage />)

    await user.click(await screen.findByRole('button', { name: /혜택 조사/ }))
    const sheet = within(await screen.findByRole('dialog'))
    // The server's text carries a UTC clock time next to the local one.
    expect(sheet.getByText('정해진 시간 안에 응답하지 않음')).toBeInTheDocument()
    expect(screen.queryByText(/임대 12-11 10:00/)).not.toBeInTheDocument()
    await user.click(sheet.getByRole('button', { name: '응답 없는 업무 2건 회수하기' }))
    expect(await sheet.findByText('잠시 뒤 다시 시도하세요.')).toBeInTheDocument()

    await user.click(sheet.getByRole('button', { name: '응답 없는 업무 2건 회수하기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText(/응답 없는 업무 2건을 회수했습니다/)).toBeInTheDocument()
    expect(await screen.findByText('지금 문제가 없습니다')).toBeInTheDocument()

    // A second press is a new look, not a replay of the refused one.
    const [first, second] = reclaims(client).map(([, args]) => args.p_request_id)
    expect(second).not.toBe(first)
  })

  it('does not leave the page when the sheet was closed by the back gesture meanwhile', async () => {
    let answer: (value: unknown) => void = () => undefined
    const client = world([() => taken(2)])
    const answered = client.rpc.getMockImplementation()!
    client.rpc.mockImplementation(async (fn, args) => {
      if (fn === 'v1_reclaim_expired_leases') await new Promise((resolve) => (answer = resolve))
      return answered(fn, args)
    })
    const Back = () => {
      const navigate = useNavigate()
      return <button onClick={() => navigate(-1)}>기기 뒤로</button>
    }
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/before', '/ops']} initialIndex={1}>
        <Routes>
          <Route path="/before" element={<p>이전 화면</p>} />
          <Route path="/ops" element={<><Back /><OpsPage /></>} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /혜택 조사/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '응답 없는 업무 2건 회수하기' }))
    fireEvent.click(screen.getByText('기기 뒤로'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    answer(null)

    expect(await screen.findByText(/응답 없는 업무 2건을 회수했습니다/)).toBeInTheDocument()
    expect(screen.queryByText('이전 화면')).not.toBeInTheDocument()
  })

  it('says so when they were already reclaimed in the meantime', async () => {
    world([() => taken(0)])
    const user = userEvent.setup()
    renderPage(<OpsPage />)

    await user.click(await screen.findByRole('button', { name: '응답 없는 업무 2건 회수하기' }))
    expect(await screen.findByText(/회수할 업무가 없습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/회수했습니다/)).not.toBeInTheDocument()
  })
})
