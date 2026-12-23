/**
 * UNIT — /agent P3 surface against a mocked Supabase client (MOCK, not a real
 * round trip): bindings, repeat instructions, failure report with the lease
 * token, JSON/Markdown copy, auto-restore and sign-out. The SQL behaviour lives
 * in tests/integration/migrations.test.ts.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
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

const LEASE_TOKEN = '9f2c4c1e-7a51-4a0e-9d61-8f6b2f0a1c33'

const BINDING: BindingSummary = {
  id: 'binding-1',
  name: '바인딩 A',
  lifecycle: 'active',
  availability: 'unknown',
  availabilityObservedAt: null,
  lastContactAt: null,
  agentId: 'entity-agent',
  agentName: 'Agent One',
  appId: 'app-1',
  appName: '앱 A',
  appAccountId: 'account-1',
  accountLabel: '계정 A',
  mode: 'web_pull',
  priority: 10,
  scheduleEvidence: 'verified',
  capabilities: ['read_public'],
  quotaGroup: 'q1',
  userDisabled: false,
  entityStatus: 'active',
  version: 3,
  createdAt: '2026-12-11T08:00:00Z',
  updatedAt: '2026-12-11T08:00:00Z',
}

function makeTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 'task-1',
    title: '무료 정책 조사',
    kind: 'EXECUTE',
    status: 'claimed',
    priority: 60,
    claimedBy: 'entity-agent',
    assignedTo: 'entity-agent',
    lockedUntil: '2099-01-01T00:00:00Z',
    dueAt: '2026-12-20T09:00:00Z',
    payload: {
      objective: '공식 무료 정책이 있는 후보 5개 이하 조사',
      constraints: ['결제 금지', '공식 원문 우선'],
      acceptance: ['서비스명과 공식 URL', '확인 시각'],
      allowed_actions: ['read_public', 'submit_report'],
    },
    version: 4,
    createdAt: '2026-12-11T08:00:00Z',
    updatedAt: '2026-12-11T08:00:00Z',
    leaseToken: LEASE_TOKEN,
    attemptCount: 1,
    ...overrides,
  }
}

function makeSession(): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id: 'user-1', email: 'agent@example.com' },
  } as unknown as Session
}

interface Options {
  role?: 'agent' | 'admin'
  task?: TaskSummary
  bindings?: BindingSummary[]
  reportReconnects?: boolean
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

function setup(options: Options = {}) {
  const role = options.role ?? 'agent'
  let task = options.task ?? makeTask()
  const bindings = options.bindings ?? [BINDING]
  const signOut = vi.fn().mockResolvedValue({ error: null })
  let reportCount = 0

  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut,
    },
    rpc: vi.fn(async (fn: string) => {
      switch (fn) {
        case 'v1_whoami':
          return {
            data: envelope({
              entity: {
                id: 'entity-agent',
                role,
                kind: role === 'agent' ? 'agent' : 'human',
                name: role === 'agent' ? 'Agent One' : 'Admin',
                handle: role === 'agent' ? 'agent1' : 'admin',
                status: 'active',
              },
            }),
            error: null,
          }
        case 'v1_list_agent_tasks':
          return { data: envelope({ tasks: [task], count: 1 }), error: null }
        case 'v1_list_my_bindings':
          return {
            data: envelope({
              bindings,
              count: bindings.length,
              agentId: 'entity-agent',
              vocabulary: {
                lifecycle: ['candidate', 'probation', 'active', 'reserve', 'disabled', 'eos'],
                availability: ['unknown', 'available_observed', 'blocked'],
                terminalLifecycle: ['eos'],
              },
            }),
            error: null,
          }
        case 'v1_claim_task':
          return {
            data: envelope(
              {
                task,
                leaseExpiresAt: task.lockedUntil,
                leaseMaxAt: '2099-01-01T04:00:00Z',
                reconnected: options.reportReconnects ?? true,
              },
              { message: '이미 가져간 작업입니다. 같은 임대를 이어서 씁니다.' },
            ),
            error: null,
          }
        case 'v1_report_task_failure': {
          reportCount += 1
          task = { ...task, status: 'blocked', claimedBy: null, lockedUntil: null, leaseToken: null }
          return {
            data: envelope(
              {
                task,
                reportId: 'report-9',
                failureCode: 'QUOTA_CONFIRMED',
                disposition: 'blocked',
                fromStatus: 'claimed',
                toStatus: 'blocked',
                attemptCount: 1,
                retryLimit: 2,
                partialKept: true,
                binding: null,
              },
              { message: '실패를 보고하고 업무를 차단 상태로 남겼습니다.' },
            ),
            error: null,
          }
        }
        case 'v1_submit_task_result':
          task = { ...task, status: 'submitted', lockedUntil: null, leaseToken: null }
          return {
            data: envelope(
              { reportId: 'report-1', taskStatus: 'submitted', version: 5 },
              { message: '결과를 제출했습니다.' },
            ),
            error: null,
          }
        case 'v1_heartbeat_lease':
          return {
            data: envelope(
              {
                task,
                leaseExpiresAt: '2099-01-01T02:00:00Z',
                leaseMaxAt: '2099-01-01T04:00:00Z',
                heartbeatCount: 1,
                checkpointSaved: false,
              },
              { message: '임대를 연장했습니다.' },
            ),
            error: null,
          }
        default:
          return { data: null, error: { message: `unexpected rpc ${fn}` } }
      }
    }),
  }

  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return {
    client,
    signOut,
    getReportCount: () => reportCount,
    getTask: () => task,
  }
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AgentPage />
    </MemoryRouter>,
  )
}

let writeText: MockInstance<(data: string) => Promise<void>>

/** jsdom exposes a clipboard stub; spy on it so the call is observable. */
function installClipboard(impl: (text: string) => Promise<void> = async () => undefined) {
  if (!navigator.clipboard) {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn() },
    })
  }
  writeText = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(impl)
  return writeText
}

/** user-event stubs the clipboard by default; keep our spy instead. */
function setupUser() {
  const user = userEvent.setup({ writeToClipboard: false })
  installClipboard()
  return user
}

beforeEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
  installClipboard()
})

describe('/agent P3', () => {
  it('restores the reloaded lease, shows bindings and copies the repeat instructions', async () => {
    const user = setupUser()
    const { client } = setup()
    renderPage()

    expect(await screen.findByText(/새로고침 전 임대를 복원했습니다/)).toBeInTheDocument()
    expect(client.rpc).toHaveBeenCalledWith(
      'v1_claim_task',
      expect.objectContaining({ p_task_id: 'task-1', p_request_id: expect.any(String) }),
    )

    // Bindings are the last request of the first load.
    expect((await screen.findAllByText(/바인딩 A/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText('미확인').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/임대 토큰/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/있음 \(화면·복사문에 표시하지 않음\)/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '표준 지침 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('PERSONAL AI OS의 등록된 실행자')
    expect(copied).not.toContain(LEASE_TOKEN)
    expect(await screen.findByRole('button', { name: '복사됨' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '짧은 지침 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
  })

  it('reports a failure with the lease token and never renders the token', async () => {
    const user = setupUser()
    const { client, getReportCount } = setup()
    renderPage()

    await screen.findByText(/새로고침 전 임대를 복원했습니다/)

    const submit = screen.getByRole('button', { name: '실패/부분 결과 보고' })
    expect(submit).toBeDisabled()

    await user.selectOptions(screen.getByLabelText(/실패 코드/), 'QUOTA_CONFIRMED')
    await user.type(screen.getByLabelText(/실패 사유/), '무료 한도 0 표시를 확인함')
    await user.selectOptions(screen.getByLabelText('문제가 생긴 AI 연결'), 'binding-1')
    await user.type(screen.getByLabelText('부분 산출물 제목'), '확인한 2건')
    await user.type(screen.getByLabelText('부분 산출물 본문'), '후보 A·B의 정책 문구만 확인')

    await waitFor(() => expect(submit).toBeEnabled())
    await user.click(submit)

    await waitFor(() => expect(getReportCount()).toBe(1))
    const call = client.rpc.mock.calls.find(
      (entry: unknown[]) => entry[0] === 'v1_report_task_failure',
    ) as unknown as [string, Record<string, unknown>]
    expect(call[1]).toMatchObject({
      p_task_id: 'task-1',
      p_lease_token: LEASE_TOKEN,
      p_failure_code: 'QUOTA_CONFIRMED',
      p_reason: '무료 한도 0 표시를 확인함',
      p_binding_id: 'binding-1',
      p_request_id: expect.any(String),
    })
    expect(call[1].p_partial_outcome).toMatchObject({
      schema: 'aurora.task-failure.v1',
      summary: '확인한 2건',
      body: '후보 A·B의 정책 문구만 확인',
    })

    expect(await screen.findByText(/report-9/)).toBeInTheDocument()
    expect(screen.getByText(/진행 중 → 멈춤/)).toBeInTheDocument()
    // The token stays in memory: it appears nowhere in the document.
    expect(document.body.textContent ?? '').not.toContain(LEASE_TOKEN)
  })

  it('hands the general fields to the JSON preview and the Markdown copy', async () => {
    const user = setupUser()
    setup()
    renderPage()

    await screen.findByText(/새로고침 전 임대를 복원했습니다/)

    await user.type(screen.getByLabelText(/결과 제목/), '확인 완료')
    await user.type(screen.getByLabelText(/결과 내용/), '공식 페이지에서 확인함')
    await user.type(screen.getByLabelText('원문 URL'), 'https://example.org/policy')
    await user.type(screen.getByLabelText('미확인 항목'), '예약 실행 미검증')

    await user.click(screen.getByRole('button', { name: '결과 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const markdown = writeText.mock.calls[0][0] as string
    expect(markdown).toContain('# 확인 완료')
    expect(markdown).toContain('공식 페이지에서 확인함')
    expect(markdown).toContain('https://example.org/policy')
    expect(markdown).not.toContain(LEASE_TOKEN)

    await user.click(screen.getByRole('button', { name: 'JSON 미리보기' }))
    const preview = await screen.findByLabelText('결과 JSON 미리보기')
    expect(preview.textContent).toContain('aurora.agent-result.v1')
    expect(preview.textContent).toContain('공식 페이지에서 확인함')
    expect(screen.queryByLabelText(/결과 제목/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'JSON 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))

    await user.click(screen.getByRole('button', { name: '칸에 입력' }))
    expect(await screen.findByLabelText(/결과 제목/)).toHaveValue('확인 완료')
  })

  it('shows the task objective, constraints and a task Markdown copy', async () => {
    const user = setupUser()
    setup()
    renderPage()

    expect((await screen.findAllByText(/공식 무료 정책이 있는 후보 5개 이하 조사/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/결제 금지 · 공식 원문 우선/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '업무 내용 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const markdown = writeText.mock.calls[0][0] as string
    expect(markdown).toContain('# 무료 정책 조사')
    expect(markdown).toContain('업무 ID: task-1')
    expect(markdown).not.toContain(LEASE_TOKEN)
  })

  it('signs out and clears this account’s local drafts', async () => {
    const user = setupUser()
    const { signOut } = setup()
    renderPage()

    await screen.findByText(/새로고침 전 임대를 복원했습니다/)
    window.localStorage.setItem('aurora:draft:user-1:task-1', '{"title":"임시"}')

    // Locked until the first load is done; a click before that does nothing.
    const leave = screen.getByRole('button', { name: '로그아웃' })
    await waitFor(() => expect(leave).toBeEnabled())
    await user.click(leave)

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/로그아웃했습니다/)).toBeInTheDocument()
    expect(window.localStorage.getItem('aurora:draft:user-1:task-1')).toBeNull()
  })

  it('keeps the failure button locked when the lease token is missing', async () => {
    const user = setupUser()
    // An expired lease cannot be restored, so no token is issued.
    setup({ task: makeTask({ lockedUntil: '2020-01-01T00:00:00Z', leaseToken: null }) })
    renderPage()

    await screen.findByText('무료 정책 조사')
    await user.selectOptions(screen.getByLabelText(/실패 코드/), 'NO_CONTACT')
    await user.type(screen.getByLabelText(/실패 사유/), '응답 없음')

    expect(screen.getByRole('button', { name: '실패/부분 결과 보고' })).toBeDisabled()
    expect(screen.getByText(/이 업무를 맡은 상태가 아닙니다/)).toBeInTheDocument()
  })

  it('shows a copy failure instead of pretending it copied', async () => {
    const user = setupUser()
    setup()
    installClipboard(async () => {
      throw new Error('blocked')
    })
    // The fallback path uses execCommand, which jsdom does not implement.
    const originalExec = document.execCommand
    document.execCommand = vi.fn().mockReturnValue(false)

    renderPage()
    await screen.findByText(/새로고침 전 임대를 복원했습니다/)

    await user.click(screen.getByRole('button', { name: '표준 지침 복사' }))
    expect(await screen.findByText(/복사하지 못했습니다/)).toBeInTheDocument()

    document.execCommand = originalExec
  })
})
