/**
 * UNIT — /apps binding view against a mocked Supabase client (MOCK).
 * The page registers, reads and updates state through the v1 RPCs only, so the test checks the calls and the honest empty/observed labels.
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
    <MemoryRouter>
      <AppsPage />
    </MemoryRouter>,
  )
}

async function openConnection(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  const list = await screen.findByRole('list', { name: '연결된 AI 앱 목록' })
  await user.click(within(list).getByRole('button', { name }))
  const sheet = within(await screen.findByRole('dialog', { name }))
  await user.click(sheet.getByText('단계·상태 바꾸기'))
  return sheet
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
})

describe('/apps', () => {
  it('shows my bindings, the admin list and the capability checklist', async () => {
    const user = userEvent.setup()
    setup()
    renderPage()

    expect(await screen.findByRole('heading', { name: '연결된 AI 앱' })).toBeInTheDocument()
    // The heading is there while the lists are still on their way.
    const list = await screen.findByRole('list', { name: '연결된 AI 앱 목록' })
    expect(within(list).getByRole('button', { name: /Agent One/ })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: /Agent Two/ })).toBeInTheDocument()
    expect(await within(await screen.findByRole('region', { name: '내 AI 연결' })).findByText(/바인딩 A/)).toBeInTheDocument()

    await user.click(screen.getByText('새 앱을 확인할 때 볼 것'))
    expect(await screen.findByText(/증거가 없으면 확인된 앱으로 치지 않습니다/)).toBeInTheDocument()
    expect(screen.getByText('FREE')).toBeInTheDocument()
    expect(screen.getByText('FAIL')).toBeInTheDocument()
    expect(screen.getByText(/docs\/APP_CAPABILITY_MATRIX.md/)).toBeInTheDocument()
  })

  it('applies a lifecycle change with the observed version and a reason', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    // The change is made inside the connection it is about.
    const sheet = await openConnection(user, /Agent One/)
    await user.selectOptions(sheet.getByLabelText('단계'), 'disabled')
    await user.type(sheet.getByLabelText('사유'), '사용자 요청으로 중지')
    await user.click(sheet.getByRole('button', { name: '적용' }))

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
    expect(await screen.findByText(/단계 활성 → 직접 끔/)).toBeInTheDocument()
    // The sheet closes through the address, one step after the message.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('requires the explicit re-enable confirmation for a user-disabled binding', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    const sheet = await openConnection(user, /Agent Two/)
    expect(sheet.getByText('관리자가 직접 끈 연결입니다')).toBeInTheDocument()
    await user.selectOptions(sheet.getByLabelText('단계'), 'active')

    const apply = sheet.getByRole('button', { name: '적용' })
    expect(apply).toBeDisabled()

    await user.click(sheet.getByLabelText('직접 껐던 연결을 다시 켜는 것이 맞습니다'))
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

  it('drops a half-made change when another connection is opened', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    const first = await openConnection(user, /Agent One/)
    await user.selectOptions(first.getByLabelText('단계'), 'disabled')
    await user.type(first.getByLabelText('사유'), '첫 연결에 적은 사유')

    const second = await openConnection(user, /Agent Two/)
    await waitFor(() => expect(second.getByLabelText('사유')).toHaveValue(''))
    expect(second.getByLabelText('단계')).toHaveValue('')
    expect(second.getByRole('button', { name: '적용' })).toBeDisabled()
    expect(client.rpc.mock.calls.map((call) => call[0])).not.toContain('v1_update_binding_state')
  })

  it('registers a new app for an admin as a candidate binding', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await user.click(await screen.findByText('새 앱 연결 등록', { selector: 'summary' }))

    await user.type(screen.getByLabelText('앱 이름'), '새 앱')
    await user.type(screen.getByLabelText('앱 ID (영문)'), 'new-app')
    await user.type(screen.getByLabelText('계정 별명'), '계정 1')
    await user.type(screen.getByLabelText('무료 정책을 확인한 주소'), 'https://example.com/free')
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

    expect(await screen.findByRole('heading', { name: '내 AI 연결' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '연결된 AI 앱' })).not.toBeInTheDocument()
    expect(screen.queryByText('단계·상태 바꾸기')).not.toBeInTheDocument()
    expect(screen.queryByText('새 앱 연결 등록')).not.toBeInTheDocument()
  })
})
