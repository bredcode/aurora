/**
 * UNIT / MOCK — `/notices`, the A34 notice → ack → follow-up screen.
 *
 * Checks what a person can see without a database: the compose form sends the
 * chosen audience to `v1_notice_create`, the list shows how many are still
 * unacked, the detail shows who answered what, and the follow-up button asks the
 * server for only the unacked/failed recipients. It is UNIT (MOCK), not
 * INTEGRATION and not REAL-APP (AGENTS.md §3).
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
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

import { NoticesPage } from '../../src/features/notices/NoticesPage'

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

const NOTICE = {
  id: 'notice-1',
  title: 'API 키 방식으로 전환해 주세요',
  summary: '웹 로그인 대신 v1_agent_api 로 폴링합니다.',
  audience: { kind: 'all' },
  requiresAck: true,
  ackDeadline: null,
  parentNoticeId: null,
  status: 'active',
  createdAt: '2026-12-15T00:10:00.000Z',
  counts: { total: 3, pending: 1, applied: 1, failed: 1, blocked: 0, informed: 0 },
}

const STATUS = {
  notice: {
    ...NOTICE,
    closedAt: null,
    closeNote: null,
    createdBy: { handle: 'lmb', name: '이명박' },
    chainDepth: 1,
  },
  counts: { total: 3, ackRequired: 3, pending: 1, applied: 1, failed: 1, blocked: 0, notApplicable: 0, informed: 0, acked: 2 },
  recipients: [
    { handle: 'lmb', name: '이명박', role: 'agent', state: 'pending', note: null, attempts: 0, ackedAt: null, updatedAt: '2026-12-15T00:10:00.000Z' },
    { handle: 'js', name: '잡스', role: 'agent', state: 'failed', note: '세션 없음', attempts: 1, ackedAt: '2026-12-15T00:20:00.000Z', updatedAt: '2026-12-15T00:20:00.000Z' },
    { handle: 'kn', name: '코난', role: 'agent', state: 'applied', note: '완료', attempts: 1, ackedAt: '2026-12-15T00:15:00.000Z', updatedAt: '2026-12-15T00:15:00.000Z' },
  ],
  unacked: ['lmb'],
  overdue: [],
  followups: [],
}

type Handler = (args: Record<string, unknown>) => Record<string, unknown>

function setup(handlers: Record<string, Handler>, role: 'admin' | 'agent' = 'admin') {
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
            entity: {
              id: `entity-${role}`,
              role,
              kind: role === 'admin' ? 'human' : 'agent',
              name: role === 'admin' ? '이명박' : '머스크',
              handle: role,
              status: 'active',
            },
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

function renderPage(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>)
}

const LIST = { notices: [NOTICE], count: 1 }

beforeEach(() => {
  supabaseMock.getSupabaseClient.mockReset()
})

describe('/notices — A34 공지·회신', () => {
  it('sends the composed notice with the chosen audience', async () => {
    const client = setup({
      v1_list_notices: () => envelope({ notices: [], count: 0 }),
      v1_notice_create: () => envelope({ notice: NOTICE, recipients: 3 }),
      v1_list_agents: () =>
        envelope({
          agents: [
            { id: 'a1', name: '코난', handle: 'kn', kind: 'agent', status: 'active' },
            { id: 'a2', name: '잡스', handle: 'js', kind: 'agent', status: 'active' },
          ],
          count: 2,
        }),
    })

    renderPage(<NoticesPage />)
    await userEvent.click(await screen.findByText('공지 쓰기'))

    await userEvent.type(screen.getByLabelText('제목'), '키 전환 공지')
    await userEvent.type(screen.getByLabelText('내용 (200자까지)'), 'API 키로 폴링해 주세요')
    await userEvent.selectOptions(screen.getByLabelText('받는 AI'), 'handles')
    await userEvent.click(await screen.findByRole('button', { name: /코난/ }))
    await userEvent.click(screen.getByRole('button', { name: '공지 보내기' }))

    await waitFor(() => {
      expect(client.rpc).toHaveBeenCalledWith('v1_notice_create', {
        p_title: '키 전환 공지',
        p_body: { summary: 'API 키로 폴링해 주세요' },
        p_audience: { kind: 'handles', handles: ['kn'] },
        p_requires_ack: true,
        p_ack_deadline: null,
        p_parent_notice_id: null,
      })
    })
    expect(await screen.findByText('OK')).toBeInTheDocument()
  })

  it('shows the unacked count, the roster and re-broadcasts only to unacked/failed', async () => {
    const client = setup({
      v1_list_notices: () => envelope(LIST),
      v1_notice_status: () => envelope(STATUS),
      v1_notice_followup: () =>
        envelope({ notice: { ...NOTICE, id: 'notice-2' }, recipients: 2, parentNoticeId: 'notice-1', handles: ['lmb', 'js'] }),
    })

    renderPage(<NoticesPage />)
    const row = await screen.findByRole('button', { name: /API 키 방식으로 전환해 주세요/ })
    expect(within(row).getByText('답 없음 1명')).toBeInTheDocument()

    await userEvent.click(row)
    await waitFor(() => expect(client.rpc).toHaveBeenCalledWith('v1_notice_status', { p_notice_id: 'notice-1' }))

    // 회신 명단은 이름과 상태로 보인다.
    expect(await screen.findByText(/세션 없음/)).toBeInTheDocument()
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getAllByText('실패').length).toBeGreaterThan(0)

    await userEvent.click(within(dialog).getByRole('button', { name: '답 없거나 실패한 AI에게 다시 보내기' }))
    await waitFor(() => {
      expect(client.rpc).toHaveBeenCalledWith('v1_notice_followup', {
        p_notice_id: 'notice-1',
        p_only_states: ['pending', 'failed', 'blocked'],
        p_title: null,
        p_body: null,
        p_requires_ack: null,
        p_ack_deadline: null,
      })
    })
  })

  it('keeps the compose disabled until a title and summary exist', async () => {
    setup({ v1_list_notices: () => envelope({ notices: [], count: 0 }) })
    renderPage(<NoticesPage />)
    await userEvent.click(await screen.findByText('공지 쓰기'))
    const send = screen.getByRole('button', { name: '공지 보내기' })
    expect(send).toBeDisabled()
    await userEvent.type(screen.getByLabelText('제목'), '제목만')
    expect(send).toBeDisabled()
    await userEvent.type(screen.getByLabelText('내용 (200자까지)'), '요약 있음')
    expect(send).toBeEnabled()
  })
})
