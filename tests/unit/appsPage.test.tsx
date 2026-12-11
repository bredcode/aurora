/**
 * UNIT — /apps binding view against a mocked Supabase client (MOCK).
 * Registration is a SQL seed; this page only reads and updates state through the
 * v1 RPCs, so the test checks the calls and the honest empty/observed labels.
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

import { AppsPage } from '../../src/features/apps/AppsPage'
import type { BindingSummary } from '../../src/lib/auroraApi'

function makeBinding(overrides: Partial<BindingSummary> = {}): BindingSummary {
  return {
    id: 'binding-1',
    name: '바인딩 A',
    lifecycle: 'active',
    availability: 'available_observed',
    availabilityObservedAt: '2026-12-11T09:00:00Z',
    lastContactAt: '2026-12-11T09:00:00Z',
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
    updatedAt: '2026-12-11T09:00:00Z',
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
    user: { id: 'user-1', email: 'admin@example.com' },
  } as unknown as Session
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

function setup(options: { role?: 'admin' | 'agent'; bindings?: BindingSummary[] } = {}) {
  const role = options.role ?? 'admin'
  const mine = options.bindings ?? [makeBinding()]
  const all = [
    ...mine,
    makeBinding({
      id: 'binding-2',
      name: '바인딩 B',
      agentName: 'Agent Two',
      lifecycle: 'disabled',
      availability: 'blocked',
      userDisabled: true,
      version: 5,
    }),
  ]

  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      switch (fn) {
        case 'v1_whoami':
          return {
            data: envelope({
              entity: {
                id: role === 'admin' ? 'entity-admin' : 'entity-agent',
                role,
                kind: role === 'admin' ? 'human' : 'agent',
                name: role === 'admin' ? 'Admin' : 'Agent One',
                handle: role === 'admin' ? 'admin' : 'agent1',
                status: 'active',
              },
            }),
            error: null,
          }
        case 'v1_list_my_bindings':
          return {
            data: envelope({
              bindings: mine,
              count: mine.length,
              agentId: 'entity-agent',
              vocabulary: {
                lifecycle: ['candidate', 'probation', 'active', 'reserve', 'disabled', 'eos'],
                availability: ['unknown', 'available_observed', 'blocked'],
                terminalLifecycle: ['eos'],
              },
            }),
            error: null,
          }
        case 'v1_list_bindings':
          return {
            data: envelope({
              bindings: all,
              count: all.length,
              vocabulary: {
                lifecycle: ['candidate', 'probation', 'active', 'reserve', 'disabled', 'eos'],
                availability: ['unknown', 'available_observed', 'blocked'],
                terminalLifecycle: ['eos'],
              },
            }),
            error: null,
          }
        case 'v1_list_agents':
          return {
            data: envelope({
              agents: [
                { id: 'entity-agent', name: 'Agent One', handle: 'agent1', kind: 'agent', status: 'active' },
                { id: 'entity-agent2', name: 'Agent Two', handle: 'agent2', kind: 'agent', status: 'active' },
              ],
              count: 2,
            }),
            error: null,
          }
        case 'v1_register_app_binding':
          return {
            data: envelope(
              {
                app: { id: 'app-new', name: args.p_app && (args.p_app as { name: string }).name, handle: 'new-app', meta: {}, created: true },
                account: { id: 'account-new', name: '계정 1', created: true },
                binding: makeBinding({ id: 'binding-new', name: '새 앱 · 계정 1', lifecycle: 'candidate' }),
                lifecycle: 'candidate',
              },
              { message: '새 앱·계정·바인딩을 등록했습니다.' },
            ),
            error: null,
          }
        case 'v1_update_binding_state': {
          const target = all.find((binding) => binding.id === args.p_binding_id)
          const lifecycle = (args.p_lifecycle as string | null) ?? target?.lifecycle ?? null
          const availability = (args.p_availability as string | null) ?? target?.availability ?? 'unknown'
          const updated = {
            ...(target ?? makeBinding()),
            lifecycle,
            availability,
            userDisabled: lifecycle === 'disabled',
            version: (target?.version ?? 1) + 1,
          }
          const index = all.findIndex((binding) => binding.id === updated.id)
          if (index >= 0) all[index] = updated
          return {
            data: envelope(
              {
                binding: updated,
                fromLifecycle: target?.lifecycle ?? null,
                toLifecycle: lifecycle,
                fromAvailability: target?.availability ?? 'unknown',
                toAvailability: availability,
              },
              { message: '바인딩 상태를 바꿨습니다.' },
            ),
            error: null,
          }
        }
        default:
          return { data: null, error: { message: `unexpected rpc ${fn}` } }
      }
    }),
  }

  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return { client }
}

function renderPage() {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AppsPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
})

describe('/apps', () => {
  it('shows my bindings, the admin list and the capability checklist', async () => {
    setup()
    renderPage()

    expect(await screen.findByRole('heading', { name: '전체 바인딩 관제' })).toBeInTheDocument()
    expect(screen.getAllByText(/바인딩 A/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/바인딩 B/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Agent Two/).length).toBeGreaterThan(0)
    expect(screen.getByText(/증거 없이는 verified 없음/)).toBeInTheDocument()
    expect(screen.getByText('FREE')).toBeInTheDocument()
    expect(screen.getByText('FAIL')).toBeInTheDocument()
    expect(screen.getByText(/docs\/APP_CAPABILITY_MATRIX.md/)).toBeInTheDocument()
  })

  it('applies a lifecycle change with the observed version and a reason', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '전체 바인딩 관제' })

    await user.selectOptions(screen.getByLabelText('lifecycle'), 'disabled')
    await user.type(screen.getByLabelText('사유'), '사용자 요청으로 중지')
    await user.click(screen.getByRole('button', { name: '상태 적용' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_update_binding_state',
        expect.objectContaining({
          p_binding_id: 'binding-1',
          p_lifecycle: 'disabled',
          p_availability: null,
          p_reason: '사용자 요청으로 중지',
          p_expected_version: 3,
          p_confirm_user_reenable: false,
          p_request_id: expect.any(String),
        }),
      ),
    )
    expect(await screen.findByText(/active → disabled/)).toBeInTheDocument()
  })

  it('requires the explicit re-enable confirmation for a user-disabled binding', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '전체 바인딩 관제' })

    await user.selectOptions(screen.getByLabelText('바인딩'), 'binding-2')
    await user.selectOptions(screen.getByLabelText('lifecycle'), 'active')

    const apply = screen.getByRole('button', { name: '상태 적용' })
    expect(apply).toBeDisabled()
    expect(screen.getByText(/사용자가 비활성화했습니다/)).toBeInTheDocument()

    await user.click(screen.getByLabelText(/사용자가 끈 바인딩을 명시적으로 다시 켭니다/))
    await waitFor(() => expect(apply).toBeEnabled())
    await user.click(apply)

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_update_binding_state',
        expect.objectContaining({
          p_binding_id: 'binding-2',
          p_lifecycle: 'active',
          p_confirm_user_reenable: true,
          p_expected_version: 5,
        }),
      ),
    )
  })

  it('registers a new app for an admin as a candidate binding', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '새 앱·계정·바인딩 등록' })

    await user.type(screen.getByLabelText('앱 이름'), '새 앱')
    await user.type(screen.getByLabelText(/안정 식별자/), 'new-app')
    await user.type(screen.getByLabelText('계정 label'), '계정 1')
    await user.type(screen.getByLabelText(/무료 정책 출처/), 'https://example.com/free')
    await user.click(screen.getByRole('button', { name: '등록' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_register_app_binding',
        expect.objectContaining({
          p_app: expect.objectContaining({ name: '새 앱', handle: 'new-app' }),
          p_account: expect.objectContaining({ label: '계정 1' }),
          p_binding: expect.objectContaining({ agentId: 'entity-agent', lifecycle: 'candidate' }),
          p_request_id: expect.any(String),
        }),
      ),
    )
    expect(await screen.findByText(/새 앱 \/ 계정 1/)).toBeInTheDocument()
  })

  it('hides the admin controls from a non-admin executor', async () => {
    setup({ role: 'agent' })
    renderPage()

    expect(await screen.findByRole('heading', { name: '연결된 바인딩' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '전체 바인딩 관제' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '상태 적용' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '새 앱·계정·바인딩 등록' })).not.toBeInTheDocument()
  })
})
