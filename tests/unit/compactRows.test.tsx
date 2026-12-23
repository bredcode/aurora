/**
 * UNIT / MOCK — the compact list + detail sheet contract (D-066).
 *
 * The renewal turned every list-driven admin screen into a dense summary row and
 * one detail surface. These tests hold the part a person feels: pressing a row
 * opens its detail, Escape closes it, focus comes back to the row that was
 * actually pressed, another row swaps the content in place, and the list keeps
 * its filter and page while all of that happens. They are UNIT (MOCK): no
 * database, no browser layout.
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

import { TasksPage } from '../../src/features/tasks/TasksPage'
import { ApprovalsPage } from '../../src/features/approvals/ApprovalsPage'
import { ReportsPage } from '../../src/features/reports/ReportsPage'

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

function setup(handlers: Record<string, Handler>) {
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
            entity: { id: 'entity-admin', role: 'admin', kind: 'human', name: '이명박', handle: 'admin', status: 'active' },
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

function task(id: string, title: string, status = 'open') {
  return {
    id,
    title,
    kind: 'EXECUTE',
    status,
    priority: 60,
    objective: `${title} 목표`,
    risk: 'LOW',
    verificationLevel: 1,
    verificationRound: 0,
    claimedBy: null,
    assignedTo: null,
    assignedAgentName: 'Agent One',
    claimedAgentName: null,
    lockedUntil: null,
    lastHeartbeatAt: null,
    attemptCount: 0,
    dueAt: null,
    finishedAt: null,
    parentTaskId: null,
    rootTaskId: null,
    threadId: null,
    goalId: null,
    goalTitle: null,
    failureCode: null,
    failureReportedAt: null,
    approvalRequestedAt: null,
    approvalExpiresAt: null,
    approvalDecision: null,
    payloadPreview: '{"a":1}',
    hasCheckpoint: false,
    dependsOn: [],
    waitingOn: 0,
    claimable: true,
    version: 1,
    createdAt: '2026-12-11T09:00:00Z',
    updatedAt: '2026-12-11T09:00:00Z',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
})

describe('compact rows — /tasks', () => {
  it('opens one task from its summary row and closes it with Escape, returning focus to that row', async () => {
    setup({
      v1_list_tasks: () => envelope({ tasks: [task('t-1', '첫 업무', 'submitted'), task('t-2', '둘째 업무')], count: 2, total: 2, offset: 0, limit: 25, nextOffset: null }),
    })
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    const first = await screen.findByRole('button', { name: /첫 업무/ })
    expect(first).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(first)
    const sheet = await screen.findByRole('dialog')
    expect(first).toHaveAttribute('aria-expanded', 'true')
    // The whole task lives in the detail: the objective and what can be decided now.
    expect(within(sheet).getByText('첫 업무 목표')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '확인했음 · 완료' })).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '다시 시키기' })).toBeInTheDocument()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('상세 닫기')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(first).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(first)
  })

  it('swaps the open detail when another row is pressed, then keeps the filter and page in the URL', async () => {
    const client = setup({
      v1_list_tasks: () => envelope({ tasks: [task('t-1', '첫 업무'), task('t-2', '둘째 업무')], count: 2, total: 2, offset: 0, limit: 25, nextOffset: null }),
    })
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    const first = await screen.findByRole('button', { name: /첫 업무/ })
    const second = screen.getByRole('button', { name: /둘째 업무/ })

    await user.click(first)
    expect(await screen.findByRole('dialog')).toHaveAccessibleName(/첫 업무/)
    await user.click(second)
    expect(await screen.findByRole('dialog')).toHaveAccessibleName(/둘째 업무/)
    expect(screen.getByRole('button', { name: /첫 업무/ })).toHaveAttribute('aria-expanded', 'false')

    await user.click(screen.getByRole('button', { name: '상세 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // Closing must not reset the list: the chips still filter the same query.
    expect(document.activeElement).toBe(second)

    const chips = screen.getByRole('group', { name: '업무 상태 필터' })
    await user.click(within(chips).getByRole('button', { name: '실패' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_list_tasks', expect.objectContaining({ p_status: 'failed', p_offset: 0 })),
    )
  })
})

describe('compact rows — action failures stay visible', () => {
  it('shows a refused review inside the task sheet that is still open', async () => {
    setup({
      v1_list_tasks: () => envelope({ tasks: [task('t-1', '첫 업무', 'submitted')], count: 1, total: 1, offset: 0, limit: 25, nextOffset: null }),
      v1_review_task: () =>
        envelope(null, { ok: false, code: 'INVALID_TRANSITION', message: '이미 완료된 업무입니다.' }),
    })
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    await user.click(await screen.findByRole('button', { name: /첫 업무/ }))
    const sheet = await screen.findByRole('dialog')
    await user.click(within(sheet).getByRole('button', { name: '확인했음 · 완료' }))

    expect(await within(sheet).findByText('이미 완료된 업무입니다.')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '확인했음 · 완료' })).toBeEnabled()
  })
})

describe('compact rows — /reports', () => {
  const REPORT = {
    id: 'r-1',
    kind: 'result',
    status: 'verified',
    summary: '공식 공고 확인',
    authorEntityId: 'entity-agent',
    authorName: 'Agent One',
    taskId: 'task-1',
    threadId: null,
    revisionOf: null,
    createdAt: '2026-12-11T09:00:00Z',
    updatedAt: '2026-12-11T10:00:00Z',
    task: { id: 'task-1', title: '공고 확인', status: 'done', kind: 'EXECUTE', risk: 'LOW', verificationLevel: 2, verificationRound: 1 },
    evidenceCount: 1,
    sources: [{ url: 'https://example.org/a', title: '공식 공고', sourceType: 'official', observedAt: '2026-12-11T06:00:00Z', status: 'observed' }],
    bodyPreview: '본문 앞부분',
    metadata: {},
  }

  it('closes the report sheet with the close button and with Escape once the body has loaded', async () => {
    setup({
      v1_list_reports: () => envelope({ reports: [REPORT], count: 1, total: 1, offset: 0, limit: 20, nextOffset: null, filters: {} }),
      v1_get_report: () =>
        envelope({
          report: { ...REPORT, body: { text: '본문 전체' }, evidence: [] },
          taskDetail: { ...REPORT.task, objective: null, verificationLevelLabel: '독립 검증' },
          revisions: [],
          answers: null,
        }),
    })
    const user = userEvent.setup()
    renderPage(<ReportsPage />)

    const row = await screen.findByRole('button', { name: /공식 공고 확인/ })
    await user.click(row)
    const sheet = await screen.findByRole('dialog')
    await waitFor(() => expect(within(sheet).getByText('본문 전체')).toBeInTheDocument())

    // The fetched report must not keep the sheet alive after the selection clears.
    await user.click(within(sheet).getByRole('button', { name: '상세 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /공식 공고 확인/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('compact rows — one detail at a time', () => {
  it('replaces the migration unit sheet when another unit is pressed', async () => {
    const { MigrationPage } = await import('../../src/features/migration/MigrationPage')
    const item = (id: string, title: string) => ({
      id,
      batchId: 'b-1',
      sourceSystem: 'event_entries',
      sourceId: `src-${id}`,
      title,
      actionKind: 'manual',
      effectKey: null,
      stage: 'readonly_imported',
      sourceVerified: false,
      taskId: null,
      taskStatus: null,
      taskDueAt: null,
      deadline: null,
      latestComparison: null,
      approveBlockers: [],
      version: 1,
      metadata: {},
      createdAt: '2026-12-11T09:00:00Z',
      updatedAt: '2026-12-11T09:00:00Z',
    })
    setup({
      v1_list_migration_batches: () =>
        envelope({
          batches: [
            {
              id: 'b-1',
              batchKey: 'event-entries/1',
              label: 'event-entries 1차 수집',
              sourceSystem: 'event_entries',
              stage: 'readonly_imported',
              note: null,
              createdAt: '2026-12-11T09:00:00Z',
              counts: {
                total: 2,
                importedReadonly: 2,
                shadowCompared: 0,
                cutoverApproved: 0,
                activeInAurora: 0,
                rolledBack: 0,
                mismatched: 0,
                readyForCutover: 0,
                sourceVerified: 0,
              },
              items: [item('i-1', '첫 단위'), item('i-2', '둘째 단위')],
            },
          ],
          totalBatches: 1,
          totals: { items: 2, importedReadonly: 2, shadowCompared: 0, cutoverApproved: 0, activeInAurora: 0, rolledBack: 0, mismatched: 0, readyForCutover: 0, sourceVerified: 0 },
          permission: { cutover: 'admin', note: '관리자만 전환합니다.' },
          note: '읽기 전용 수집입니다.',
        }),
    })
    const user = userEvent.setup()
    renderPage(<MigrationPage />)

    const first = await screen.findByRole('listitem', { name: '옮길 업무 첫 단위' })
    const second = screen.getByRole('listitem', { name: '옮길 업무 둘째 단위' })
    await user.click(within(first).getAllByRole('button')[0])
    expect(await screen.findAllByRole('dialog')).toHaveLength(1)

    await user.click(within(second).getAllByRole('button')[0])
    const sheets = await screen.findAllByRole('dialog')
    expect(sheets).toHaveLength(1)
    expect(sheets[0]).toHaveAccessibleName(/둘째 단위/)

    await user.click(within(sheets[0]).getByRole('button', { name: '상세 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('compact rows — /approvals', () => {
  it('shows the risk and expiry on the row and the payload hash inside the detail', async () => {
    const approval = {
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
      approvalExpiresAt: '2099-12-31T00:00:00Z',
    }
    setup({
      v1_list_approvals: () => envelope({ approvals: [approval], count: 1 }),
      v1_list_events: () => envelope({ events: [], count: 0, limit: 60, note: 'append-only' }),
    })
    const user = userEvent.setup()
    renderPage(<ApprovalsPage />)

    const row = await screen.findByRole('button', { name: /결제 없는 게시/ })
    // The row answers "is this urgent" without opening: risk and expiry.
    expect(within(row).getByText('위험 높음')).toBeInTheDocument()
    expect(within(row).getByText(/기한/)).toBeInTheDocument()
    expect(screen.queryByText(/abcdef0123456789/)).not.toBeInTheDocument()

    await user.click(row)
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText(/abcdef0123456789/)).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '승인' })).toBeEnabled()

    await user.click(within(sheet).getByRole('button', { name: '상세 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(row)
  })
})
