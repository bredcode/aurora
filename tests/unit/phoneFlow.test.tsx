/**
 * UNIT / MOCK — the flows the A45 change opened up (D-106).
 *
 * A link has to land on the thing it is about: one approval, one conversation, one
 * view of the operations screen. An agent's question has to be answerable where it is
 * read, and signing in has to end on the screen the account works in.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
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

import { ResultView } from '../../src/features/admin/ResultView'
import { withoutTitle } from '../../src/features/admin/labels'
import { ApprovalsPage } from '../../src/features/approvals/ApprovalsPage'
import { LoginPage } from '../../src/features/auth/LoginPage'
import { ChatPage } from '../../src/features/chat/ChatPage'
import { HomePage } from '../../src/features/home/HomePage'
import { NotificationsPage } from '../../src/features/notifications/NotificationsPage'
import { OpsPage } from '../../src/features/ops/OpsPage'
import { SettingsPage } from '../../src/features/settings/SettingsPage'
import { TasksPage } from '../../src/features/tasks/TasksPage'
import { applyTheme } from '../../src/lib/preferences'

const SESSION = {
  access_token: 'fixture-access-token',
  refresh_token: 'fixture-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  expires_at: 1_900_000_000,
  user: { id: 'user-1', email: 'admin@example.com' },
} as unknown as Session

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

type Handler = (args: Record<string, unknown>) => Record<string, unknown>

function setup(handlers: Record<string, Handler>, options: { role?: 'admin' | 'agent'; session?: Session | null } = {}) {
  const role = options.role ?? 'admin'
  const session = options.session === undefined ? SESSION : options.session
  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signInWithPassword: vi.fn().mockResolvedValue({ data: { session: SESSION }, error: null }),
    },
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'v1_whoami') {
        const entity = { id: `entity-${role}`, role, kind: role === 'admin' ? 'human' : 'agent', name: '이름', handle: role, status: 'active' }
        return { data: envelope({ entity }), error: null }
      }
      const handler = handlers[fn]
      if (!handler) return { data: null, error: { message: `unexpected rpc ${fn}` } }
      return { data: handler(args), error: null }
    }),
  }
  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return client
}

const called = (client: ReturnType<typeof setup>) => client.rpc.mock.calls.map(([fn]) => fn)

function Address() {
  const { pathname, search } = useLocation()
  return <output aria-label="주소">{pathname + search}</output>
}

function renderAt(ui: React.ReactElement, path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      {ui}
      <Address />
    </MemoryRouter>,
  )
}

const address = () => screen.getByLabelText('주소').textContent

function phoneViewport() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 900px)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
}

beforeEach(() => {
  window.localStorage.clear()
  supabaseMock.getSupabaseClient.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

const QUESTION = {
  id: 'req-1',
  status: 'pending',
  title: '어느 계정으로 올릴까요?',
  summary: '개인 계정과 업무 계정이 있습니다.',
  actionType: 'question',
  taskId: 'task-9',
  taskTitle: '블로그 글 게시',
  payload: {},
  requester: { id: 'agent-1', handle: 'ms', name: '머스크' },
  decision: { by: { name: '' }, note: null, at: null },
  createdAt: '2026-12-11T08:00:00Z',
  expiresAt: '2099-12-31T00:00:00Z',
}
const PERMISSION = {
  ...QUESTION,
  id: 'req-2',
  title: '무료 체험단에 신청할까요?',
  summary: '신청서에 이름만 적습니다.',
  actionType: 'external_post',
}

const requestHandlers = (rows: (typeof QUESTION)[], extra: Record<string, Handler> = {}) => ({
  v1_list_approvals: () => envelope({ approvals: [], count: 0 }),
  v1_list_agent_requests: () => envelope({ requests: rows, count: rows.length }),
  ...extra,
})

describe('/approvals — what an agent asked in the middle of its work', () => {
  it('opens the question a link points to and sends the answer back', async () => {
    const rows = [QUESTION, PERMISSION]
    const client = setup(
      requestHandlers(rows, {
        v1_resolve_agent_request: () => {
          rows.shift()
          return envelope({ ...QUESTION, status: 'approved' }, { message: '승인했습니다.' })
        },
      }),
    )
    const user = userEvent.setup()
    renderAt(<ApprovalsPage />, '/approvals?open=req-1')

    const sheet = within(await screen.findByRole('dialog', { name: /어느 계정으로 올릴까요/ }))
    expect(sheet.getByText('개인 계정과 업무 계정이 있습니다.')).toBeInTheDocument()
    // The agent decides its next step from the words, so an empty answer cannot be sent.
    expect(sheet.getByRole('button', { name: '답 보내기' })).toBeDisabled()

    await user.type(sheet.getByLabelText('답'), '업무 계정으로 올려 주세요')
    await user.click(sheet.getByRole('button', { name: '답 보내기' }))

    expect(client.rpc).toHaveBeenCalledWith('v1_resolve_agent_request', {
      p_approval_id: 'req-1',
      p_decision: 'approve',
      p_note: '업무 계정으로 올려 주세요',
    })
    expect(await screen.findByText('답을 보냈습니다.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByRole('heading', { name: '기다리는 것 1건' })).toBeInTheDocument()
  })

  it('needs a reason to turn a request down, but not to allow it', async () => {
    setup(requestHandlers([PERMISSION]))
    const user = userEvent.setup()
    renderAt(<ApprovalsPage />, '/approvals?open=req-2')

    const sheet = within(await screen.findByRole('dialog', { name: /무료 체험단에 신청할까요/ }))
    expect(sheet.getByRole('button', { name: '승인' })).toBeEnabled()
    expect(sheet.getByRole('button', { name: '반려' })).toBeDisabled()
    await user.type(sheet.getByLabelText('메모'), '개인정보를 요구합니다')
    expect(sheet.getByRole('button', { name: '반려' })).toBeEnabled()
  })

  it('keeps an answer that was being written when the sheet is closed and opened again', async () => {
    setup(requestHandlers([QUESTION, PERMISSION]))
    const user = userEvent.setup()
    renderAt(<ApprovalsPage />, '/approvals')

    await user.click(await screen.findByRole('button', { name: /어느 계정으로/ }))
    await user.type(await screen.findByLabelText('답'), '업무 계정')
    await user.click(screen.getByRole('button', { name: /닫기/ }))
    await user.click(screen.getByRole('button', { name: /어느 계정으로/ }))
    expect(await screen.findByLabelText('답')).toHaveValue('업무 계정')
  })

  it('says so when the link is about something already decided', async () => {
    setup(requestHandlers([]))
    renderAt(<ApprovalsPage />, '/approvals?open=req-gone')
    expect(await screen.findByText(/이미 결정했거나 기한이 지난 항목입니다/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

const THREAD = {
  id: 'thread-1',
  title: '무료 혜택 조사',
  status: 'active',
  workspaceId: null,
  createdBy: null,
  createdAt: '2026-12-11T09:00:00Z',
}
const threadRow = (id: string, title: string) => ({
  ...THREAD,
  id,
  title,
  messageCount: 1,
  lastMessageAt: '2026-12-11T09:00:00Z',
  lastMessage: `${title} 마지막 말`,
  openTasks: 0,
  rootTask: null,
})
const RESULT = {
  id: 'm-1',
  threadId: 'thread-1',
  taskId: 'task-1',
  taskTitle: '무료 혜택 조사',
  taskStatus: 'submitted',
  kind: 'result',
  status: 'submitted',
  summary: '후보 3곳',
  text: '후보 3곳을 찾았습니다.',
  revisionOf: null,
  authorEntityId: 'agent-1',
  authorName: '피클',
  createdAt: '2026-12-11T09:00:00Z',
}
const chatHandlers = (extra: Record<string, Handler> = {}): Record<string, Handler> => ({
  v1_list_threads: () =>
    envelope({
      threads: [threadRow('thread-2', '최근 대화'), threadRow('thread-1', '무료 혜택 조사')],
      count: 2,
      total: 2,
      offset: 0,
      limit: 20,
      nextOffset: null,
    }),
  v1_list_thread_messages: ({ p_thread_id }) =>
    envelope({ thread: { ...THREAD, id: p_thread_id }, messages: p_thread_id === 'thread-1' ? [RESULT] : [], count: 1 }),
  ...extra,
})

describe('a decision is about the result on the screen', () => {
  const APPROVAL = {
    id: 'task-1',
    title: '공지 게시',
    kind: 'EXECUTE',
    status: 'waiting_approval',
    priority: 50,
    payload: {},
    version: 3,
    risk: 'HIGH',
    verificationLevel: 2,
    approvalPayloadHash: 'a'.repeat(32),
    approvalReportId: 'report-1',
    latestSummary: null,
    approvalRequestedAt: '2026-12-11T08:00:00Z',
    approvalExpiresAt: '2099-12-31T00:00:00Z',
    createdAt: '2026-12-11T08:00:00Z',
    updatedAt: '2026-12-11T08:00:00Z',
  }
  const reportOf = (id: unknown, text: string) =>
    envelope({ report: { id, kind: 'result', status: 'submitted', summary: text, body: { body: text }, createdAt: '2026-12-11T08:00:00Z' }, sources: [] })
  const down = () => envelope(null, { ok: false, code: 'RETRY_LATER', message: '잠시 뒤 다시 시도하세요.' })

  it('locks approval until the replaced result is loaded and read', async () => {
    let row = APPROVAL
    let reachable = true
    const client = setup(requestHandlers([], {
      v1_list_approvals: () => envelope({ approvals: [row], count: 1 }),
      v1_list_events: () => envelope({ events: [], count: 0, limit: 60, note: '' }),
      v1_get_report: ({ p_report_id: id }) =>
        id === 'report-1' ? reportOf(id, '첫 결과') : reachable ? reportOf(id, '둘째 결과') : down(),
      v1_decide_approval: ({ p_payload_hash: hash }) =>
        hash === row.approvalPayloadHash
          ? envelope({ task: row, decision: 'approve' }, { message: '승인했습니다.' })
          : envelope(null, { ok: false, code: 'CONFLICT', message: '승인 요청 이후 결과가 바뀌었습니다.' }),
    }))
    const user = userEvent.setup()
    renderAt(<ApprovalsPage />, '/approvals?open=task-1')

    const sheet = within(await screen.findByRole('dialog'))
    expect(await sheet.findByText('첫 결과')).toBeInTheDocument()
    const approve = () => sheet.getByRole('button', { name: '승인' })
    expect(approve()).toBeEnabled()

    // Rejected and submitted again on another device while this sheet was open.
    row = { ...APPROVAL, version: 7, approvalReportId: 'report-2', approvalPayloadHash: 'b'.repeat(32) }
    reachable = false
    await user.click(approve())
    await user.click(await sheet.findByRole('button', { name: '최신 상태 새로고침' }))

    // The new result cannot be read yet: neither the old text nor a way to approve is left.
    expect(await sheet.findByText('잠시 뒤 다시 시도하세요.')).toBeInTheDocument()
    expect(sheet.queryByText('첫 결과')).not.toBeInTheDocument()
    expect(approve()).toBeDisabled()
    expect(sheet.getByRole('button', { name: '반려' })).toBeEnabled()

    reachable = true
    await user.click(sheet.getByRole('button', { name: '다시 시도' }))
    expect(await sheet.findByText('둘째 결과')).toBeInTheDocument()
    expect(approve()).toBeDisabled()
    await user.click(sheet.getByRole('button', { name: '새 결과를 읽었습니다' }))
    await user.click(approve())
    expect(await screen.findByText('승인했습니다.')).toBeInTheDocument()
    // One refused, one accepted: nothing was sent while the button was locked.
    const sent = client.rpc.mock.calls.filter(([fn]) => fn === 'v1_decide_approval').map(([, args]) => args.p_payload_hash)
    expect(sent).toEqual(['a'.repeat(32), 'b'.repeat(32)])
  })

  it('does not let an older result be marked as checked on the task screen', async () => {
    const TASK = { ...APPROVAL, status: 'submitted', risk: 'LOW', verificationLevel: 1, approvalReportId: null, dependsOn: [], waitingOn: 0 }
    let row = TASK
    let reachable = true
    const client = setup({
      v1_list_tasks: () => envelope({ tasks: [row], count: 1, total: 1, offset: 0, limit: 25, nextOffset: null }),
      v1_list_reports: () => (reachable ? envelope({ reports: [{ id: `report-v${row.version}` }], total: 1 }) : down()),
      v1_get_report: ({ p_report_id: id }) => reportOf(id, id === 'report-v3' ? '첫 결과' : '둘째 결과'),
    })
    const user = userEvent.setup()
    renderAt(<TasksPage />, '/tasks?open=task-1')

    const sheet = within(await screen.findByRole('dialog'))
    expect(await sheet.findByText('첫 결과')).toBeInTheDocument()
    const done = () => sheet.getByRole('button', { name: '확인했음 · 완료' })
    expect(done()).toBeEnabled()

    // The phone comes back to this tab a minute later; the task was redone meanwhile.
    row = { ...TASK, version: 8 }
    reachable = false
    const later = Date.now() + 60_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    document.dispatchEvent(new Event('visibilitychange'))
    clock.mockRestore()
    // First read, the old row once more on return, then the new row: only the third counts.
    await waitFor(() => expect(called(client).filter((fn) => fn === 'v1_list_reports')).toHaveLength(3))
    expect(await sheet.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(sheet.getByText('첫 결과')).toBeInTheDocument()
    expect(done()).toBeDisabled()

    reachable = true
    await user.click(sheet.getByRole('button', { name: '다시 시도' }))
    expect(await sheet.findByText('둘째 결과')).toBeInTheDocument()
    expect(done()).toBeEnabled()
  })
})

describe('/chat — the open conversation is in the address', () => {
  it('opens the conversation a link names, not the newest one, and goes back to the list', async () => {
    phoneViewport()
    const client = setup(chatHandlers())
    const user = userEvent.setup()
    renderAt(<ChatPage />, '/chat?thread=thread-1')

    expect(await screen.findByRole('heading', { name: '무료 혜택 조사' })).toBeInTheDocument()
    expect(await screen.findByText('후보 3곳을 찾았습니다.')).toBeInTheDocument()
    expect(client.rpc).not.toHaveBeenCalledWith('v1_list_thread_messages', expect.objectContaining({ p_thread_id: 'thread-2' }))

    await user.click(screen.getByRole('button', { name: '대화 목록으로' }))
    expect(address()).toBe('/chat')
    await user.click(screen.getByRole('button', { name: /최근 대화/ }))
    expect(address()).toBe('/chat?thread=thread-2')
  })

  it('fills a new job from the address and lands in the conversation it created', async () => {
    const client = setup(
      chatHandlers({ v1_submit_user_input: () => envelope({ thread: { id: 'thread-1' }, task: { id: 'task-1' } }, { message: '요청을 접수했습니다.' }) }),
    )
    const user = userEvent.setup()
    renderAt(<ChatPage />, `/chat?compose=new&text=${encodeURIComponent('실패한 조사를 다시 해 줘')}`)

    expect(await screen.findByLabelText('요청 내용')).toHaveValue('실패한 조사를 다시 해 줘')
    // Opening the form sends nothing by itself.
    expect(called(client)).not.toContain('v1_submit_user_input')
    await user.click(screen.getByRole('button', { name: '요청 보내기' }))

    expect(client.rpc).toHaveBeenCalledWith('v1_submit_user_input', expect.objectContaining({ p_text: '실패한 조사를 다시 해 줘' }))
    expect(await screen.findByText('요청을 접수했습니다.')).toBeInTheDocument()
    await waitFor(() => expect(address()).toBe('/chat?thread=thread-1'))
  })

  /** The first answer is lost on the way back; the server has the job already. */
  const lossy = (extra: Record<string, Handler> = {}) => {
    let lost = false
    const ids: unknown[] = []
    const client = setup(chatHandlers({
      ...extra,
      v1_submit_user_input: ({ p_request_id: id }) => {
        ids.push(id)
        if (!lost) {
          lost = true
          throw new Error('connection lost')
        }
        return envelope({ thread: { id: 'thread-1' }, task: { id: 'task-1' } }, { message: '요청을 접수했습니다.' })
      },
    }))
    return { client, ids }
  }

  it('sends the same follow-up job once, even when the conversation was left before trying again', async () => {
    const { ids } = lossy()
    const user = userEvent.setup()
    renderAt(<ChatPage />, '/chat?thread=thread-1')

    await user.click(await screen.findByRole('button', { name: '일 시키기' }))
    await user.type(screen.getByLabelText('시킬 일'), '후보를 더 찾아 줘')
    await user.click(screen.getByRole('button', { name: '업무로 보내기' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /최근 대화/ }))
    await waitFor(() => expect(address()).toBe('/chat?thread=thread-2'))
    expect(await screen.findByLabelText('답장 내용')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: /무료 혜택 조사/ }))

    // It comes back as the job it was, not as a reply.
    expect(await screen.findByLabelText('시킬 일')).toHaveValue('후보를 더 찾아 줘')
    await user.click(screen.getByRole('button', { name: '업무로 보내기' }))
    expect(await screen.findByText('요청을 접수했습니다.')).toBeInTheDocument()
    expect(ids).toHaveLength(2)
    expect(ids[1]).toBe(ids[0])

    // The next job is a new one, even with the same words.
    await user.click(screen.getByRole('button', { name: '일 시키기' }))
    await user.type(screen.getByLabelText('시킬 일'), '후보를 더 찾아 줘')
    await user.click(screen.getByRole('button', { name: '업무로 보내기' }))
    await waitFor(() => expect(ids).toHaveLength(3))
    expect(ids[2]).not.toBe(ids[0])
  })

  it('does the same for a new job that was left and opened again', async () => {
    const { ids } = lossy()
    const user = userEvent.setup()
    renderAt(<ChatPage />, `/chat?compose=new&text=${encodeURIComponent('새 조사를 해 줘')}`)

    await user.click(await screen.findByRole('button', { name: '요청 보내기' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /최근 대화/ }))
    await waitFor(() => expect(address()).toBe('/chat?thread=thread-2'))
    await user.click(screen.getByRole('button', { name: '새 일 시키기' }))
    expect(await screen.findByLabelText('요청 내용')).toHaveValue('새 조사를 해 줘')
    await user.click(screen.getByRole('button', { name: '요청 보내기' }))
    expect(await screen.findByText('요청을 접수했습니다.')).toBeInTheDocument()
    expect(ids).toHaveLength(2)
    expect(ids[1]).toBe(ids[0])
  })

  it('asks another AI to check a delivered result through a real verification task', async () => {
    const client = setup(
      chatHandlers({
        v1_request_verification: () =>
          envelope({ verifyTaskId: 'verify-1', status: 'open', created: true }, { message: '검증을 맡겼습니다.' }),
      }),
    )
    const user = userEvent.setup()
    renderAt(<ChatPage />, '/chat?thread=thread-1')

    await user.click(await screen.findByRole('button', { name: '다른 AI에게 검증 맡기기' }))
    expect(client.rpc).toHaveBeenCalledWith('v1_request_verification', expect.objectContaining({ p_task_id: 'task-1', p_request_id: expect.any(String) }))
    expect(called(client)).not.toContain('v1_send_message')
    expect(await screen.findByText('검증을 맡겼습니다.')).toBeInTheDocument()
  })
})

describe('/notifications — a cause that went away', () => {
  it('starts with unread ones and shows resolved ones without asking for anything', async () => {
    const item = {
      id: 'n-1',
      fingerprint: 'stale:task-1',
      severity: 'critical',
      category: 'failure',
      title: '업무가 멈췄습니다',
      summary: '응답이 끊겼습니다.',
      state: 'unread',
      requiresAck: true,
      taskId: 'task-1',
      taskTitle: '업무',
      reportId: null,
      occurrenceCount: 1,
      firstSeenAt: '2026-12-11T08:00:00Z',
      lastSeenAt: '2026-12-11T08:00:00Z',
      ackedAt: null,
      snoozedUntil: null,
      snoozed: false,
      reopened: false,
      stillActive: false,
      resolvedAt: '2026-12-11T09:00:00Z',
      meta: {},
    }
    const client = setup({
      v1_list_notifications: ({ p_state }) => {
        const notifications = p_state === 'resolved' ? [item] : []
        return envelope({
          notifications,
          count: notifications.length,
          total: notifications.length,
          offset: 0,
          limit: 25,
          nextOffset: null,
          counts: { total: 1, unread: 0, acknowledged: 0, dismissed: 0, bySeverity: {} },
          groups: [],
          quiet: { start: '22:00', end: '07:00' },
          syncedAt: '2026-12-11T12:00:00Z',
        })
      },
    })
    const user = userEvent.setup()
    renderAt(<NotificationsPage />, '/notifications')

    expect(await screen.findByText('새로 볼 알림이 없습니다.')).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith('v1_list_notifications', expect.objectContaining({ p_state: 'unread' }))

    await user.click(within(screen.getByRole('group', { name: '알림 상태' })).getByRole('button', { name: '해결됨' }))
    await user.click(await screen.findByRole('button', { name: /업무가 멈췄습니다/ }))
    const sheet = within(await screen.findByRole('dialog'))
    expect(sheet.getByText(/해결됐습니다. 따로 할 일은 없습니다/)).toBeInTheDocument()
    expect(sheet.queryByRole('button', { name: '1시간 뒤에 다시' })).not.toBeInTheDocument()
  })
})

describe('a failure report is something to read', () => {
  const reason = '카페에 로그인되어 있지 않아 공지를 볼 수 없습니다.'
  const summary = `[실패 BLOCKED_EXTERNAL_AUTH] ${reason}`

  it('names the code, says the reason once and leaves the server bookkeeping to the raw copy', () => {
    render(
      <ResultView
        summary={summary}
        body={{
          reason,
          failureCode: 'BLOCKED_EXTERNAL_AUTH',
          disposition: 'blocked',
          completion: 'partial',
          fromStatus: 'claimed',
          toStatus: 'blocked',
          reportedAt: '2026-12-23T02:36:04Z',
          partialOutcome: { completed: '공지 목록까지 확인' },
        }}
      />,
    )
    expect(screen.getByText(`외부 서비스 인증 필요 — ${reason}`)).toBeInTheDocument()
    expect(screen.queryByText(reason)).not.toBeInTheDocument()
    expect(screen.getByText('일부만 했습니다')).toBeInTheDocument()
    expect(screen.getByText('공지 목록까지 확인')).toBeInTheDocument()
    expect(screen.queryByText(/claimed|blocked|BLOCKED|fromStatus|reportedAt/)).not.toBeInTheDocument()
  })

  it('reads a report whose lists hold nulls instead of failing the whole screen', () => {
    render(<ResultView body={{ findings: [null, '남은 재고 3개', { note: null }], links: [null], extra: { a: [null] } }} />)
    expect(screen.getByText('남은 재고 3개')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    // Nothing to read under them, so no heading either.
    expect(screen.queryByText(/links|extra/)).not.toBeInTheDocument()
  })

  it.each([
    ['content blocks', { content: [{ type: 'text', text: '전체 결과' }, { type: 'text', text: '둘째 문단' }] }, ['전체 결과', '둘째 문단']],
    ['a list of objects', { content: [{ text: '전체 결과', source: '공지' }] }, ['전체 결과', '공지']],
    ['a list of lines', { answer: ['첫 줄', '둘째 줄'] }, ['첫 줄', '둘째 줄']],
    ['text inside body', { body: { text: '전체 결과', items: ['재고 3개'] } }, ['전체 결과', '재고 3개']],
    ['body inside body', { body: { content: { markdown: '전체 결과' } } }, ['전체 결과']],
    ['two texts', { body: '본문입니다', answer: '답입니다' }, ['본문입니다', '답입니다']],
    ['the same key inside and outside', { items: ['바깥 항목'], body: { items: ['안쪽 항목'] } }, ['바깥 항목', '안쪽 항목']],
    ['another summary inside', { body: { summary: '안쪽 요약', text: '전체 결과' } }, ['안쪽 요약', '전체 결과']],
    ['a number', { answer: 42 }, ['42']],
  ])('shows everything that was submitted: %s', (_, body, texts) => {
    render(<ResultView body={body} summary="한 줄 요약" />)
    for (const text of texts) expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByText('type')).not.toBeInTheDocument()
  })

  it('does not say the same thing twice', () => {
    render(<ResultView body={{ body: '본문입니다', text: '본문입니다', summary: '한 줄 요약' }} summary="한 줄 요약" />)
    expect(screen.getAllByText('본문입니다')).toHaveLength(1)
    expect(screen.getAllByText('한 줄 요약')).toHaveLength(1)
  })

  it('keeps the same fields when an ordinary result uses them, and reads the same in a list', () => {
    render(<ResultView body={{ reason: '가격이 바뀜', disposition: '보관' }} />)
    expect(screen.getByText('가격이 바뀜')).toBeInTheDocument()
    expect(screen.getByText('보관')).toBeInTheDocument()
    expect(withoutTitle(summary, '네이버 카페 공지 확인')).toBe(`외부 서비스 인증 필요 — ${reason}`)
  })
})

describe('an emergency stop on one connection is not a stop of everything', () => {
  const STOP = { scope: 'binding', targetId: 'binding-7', reason: '계정 확인', version: 1, activatedAt: '2026-12-23T01:00:00Z' }

  it('still offers the full stop in settings, next to releasing the one connection', async () => {
    let stop: Record<string, unknown> = STOP
    const client = setup({
      v1_get_settings: () =>
        envelope({
          entity: { id: 'entity-admin', name: '관리자', handle: 'admin', role: 'admin', status: 'active' },
          policies: [],
          emergencyStop: stop,
          notifications: { quietStart: '22:00', quietEnd: '07:00', timezone: 'Asia/Seoul', criticalBypass: true, channels: {}, version: 1, updatedAt: '2026-12-11T00:00:00Z' },
          delivery: {},
          freeResource: { observed: false, observedBytes: null, limitBytes: 524288000, percent: null, band: 'unknown' },
          securityNotes: [],
        }),
      v1_emergency_stop: ({ p_scope: scope, p_reason: why }) => {
        stop = { ...STOP, scope, targetId: null, reason: why, version: 2 }
        return envelope({ stop }, { message: '긴급 정지를 켰습니다.' })
      },
    })
    const user = userEvent.setup()
    renderAt(<SettingsPage />, '/settings')

    expect(await screen.findByText('연결 하나 정지 중')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '멈춘 연결 보기' })).toHaveAttribute('href', '/apps?open=binding-7')
    expect(screen.getByRole('button', { name: '연결 정지 해제' })).toBeEnabled()

    await user.type(screen.getByLabelText(/사유/), '전부 멈춤')
    await user.click(screen.getByRole('button', { name: '긴급 정지 실행' }))
    expect(client.rpc).toHaveBeenCalledWith('v1_emergency_stop', { p_scope: 'global', p_target_id: null, p_reason: '전부 멈춤' })

    // Everything is stopped now: only releasing it is left.
    expect(await screen.findByRole('button', { name: '정지 해제' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '긴급 정지 실행' })).not.toBeInTheDocument()
    expect(screen.queryByText('연결 하나 정지 중')).not.toBeInTheDocument()
  })

  it.each([
    ['binding', '연결 하나가 긴급 정지 중입니다.', '긴급 정지 중입니다.'],
    ['global', '긴급 정지 중입니다.', '연결 하나가 긴급 정지 중입니다.'],
  ])('says on the home screen how far a %s stop reaches', async (scope, shown, hidden) => {
    setup({
      v1_home_overview: () =>
        envelope({ attention: [], counts: {}, results: [], active: [], agents: [], emergencyStop: { ...STOP, scope }, generatedAt: '2026-12-23T02:00:00Z' }),
    })
    renderAt(<HomePage />, '/home')
    expect(await screen.findByText(shown)).toBeInTheDocument()
    expect(screen.queryByText(hidden)).not.toBeInTheDocument()
  })
})

describe('/ops — one view at a time', () => {
  it('opens the view in the address and loads only that one', async () => {
    const client = setup({
      v1_list_read_schedules: () => envelope({ schedules: [] }),
      v1_get_ops_summary: () => envelope(null, { ok: false, code: 'INTERNAL', message: '집계 오류' }),
      v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
    })
    const user = userEvent.setup()
    renderAt(<OpsPage />, '/ops?view=schedule')

    const views = within(await screen.findByRole('group', { name: '관제 보기' }))
    expect(views.getByRole('button', { name: '예약' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(called(client)).toContain('v1_list_read_schedules'))
    expect(called(client)).not.toContain('v1_get_ops_summary')

    await user.click(views.getByRole('button', { name: '상태' }))
    expect(address()).toBe('/ops')
    // A failed read is not a quiet board.
    expect(await screen.findByText(/집계 오류/)).toBeInTheDocument()
    expect(screen.queryByText('지금 문제가 없습니다')).not.toBeInTheDocument()
  })
})

describe('/login — where signing in ends', () => {
  it.each([
    ['admin', '/'],
    ['agent', '/agent'],
  ] as const)('takes an %s to %s', async (role, target) => {
    setup({}, { role, session: null })
    const user = userEvent.setup()
    renderAt(<LoginPage />, '/login')

    await user.type(await screen.findByLabelText(/이메일/), 'admin@example.com')
    await user.type(screen.getByLabelText(/비밀번호/), 'fixture-password')
    await user.click(screen.getByRole('button', { name: '로그인' }))
    await waitFor(() => expect(address()).toBe(target))
  })

  it('stays on the account card when it was opened while signed in', async () => {
    setup({}, { role: 'agent' })
    renderAt(<LoginPage />, '/login')
    expect(await screen.findByRole('heading', { name: '로그인됨' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: '내 업무로' })).toHaveAttribute('href', '/agent')
    expect(address()).toBe('/login')
  })
})

describe('theme-color follows the chosen theme', () => {
  it('uses one colour for an explicit theme and one per scheme for the system', () => {
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta name="theme-color" content="" media="(prefers-color-scheme: light)"><meta name="theme-color" content="" media="(prefers-color-scheme: dark)">',
    )
    const metas = [...document.querySelectorAll('meta[name="theme-color"]')]
    const colours = () => metas.map((meta) => meta.getAttribute('content'))
    try {
      applyTheme('system')
      const [light, dark] = colours()
      expect(light).not.toBe(dark)
      applyTheme('dark')
      expect(colours()).toEqual([dark, dark])
      applyTheme('light')
      expect(colours()).toEqual([light, light])
    } finally {
      applyTheme('system')
      metas.forEach((meta) => meta.remove())
    }
  })
})
