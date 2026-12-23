/**
 * UNIT / MOCK — 비밀번호 화면의 권한 경계와 피드백.
 *
 * 확인하는 것:
 *  - agent 세션도 `/settings`의 '내 비밀번호 변경'으로 **자기** 비밀번호는 바꿀 수 있다.
 *  - agent 세션에는 다른 계정을 고르는 비밀번호 UI가 보이지 않는다(`/agents`는 관리자 화면).
 *  - 관리자 세션은 에이전트 상세에서 그 계정의 비밀번호를 Edge Function으로 지정한다
 *    (브라우저가 auth.users를 직접 만지지 않는다는 제약의 실행 경로).
 *  - 실패 응답을 성공으로 표시하지 않는다.
 *
 * 실제 Supabase·Edge Function 왕복은 이 파일이 검증하지 않는다(REAL-APP 아님).
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, SupabaseClient } from '@supabase/supabase-js'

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

import { MyPasswordCard } from '../../src/features/auth/MyPasswordCard'
import { AgentPasswordForm } from '../../src/features/agents/AgentPasswordForm'
import { AgentsPage } from '../../src/features/agents/AgentsPage'
import type { OperatorState } from '../../src/lib/useOperator'

function makeSession(): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id: 'user-1', email: 'agent@example.test' },
  } as unknown as Session
}

function envelope<T>(data: T, overrides: Record<string, unknown> = {}) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1', ...overrides }
}

function operatorWith(overrides: Partial<OperatorState> & { client: SupabaseClient }): OperatorState {
  return {
    env: {
      supabaseUrl: 'https://qhfkxytjtckkhchelwjl.supabase.co',
      publishableKey: 'sb_publishable_fixture_for_tests_only',
      configured: true,
      issue: null,
    },
    session: makeSession(),
    entity: { id: 'entity-agent', role: 'agent', kind: 'agent', name: '머스크', handle: 'msk', status: 'active' },
    isAdmin: false,
    // A15 병합: agent 도 운영 화면을 읽기 전용으로 볼 수 있다(쓰기는 admin 전용).
    canReadOperations: true,
    loading: false,
    identityError: null,
    signOut: async () => undefined,
    refreshIdentity: () => undefined,
    ...overrides,
  }
}

function renderPage(node: React.ReactElement) {
  return render(<MemoryRouter>{node}</MemoryRouter>)
}

describe('내 비밀번호 변경 (agent 세션)', () => {
  it('agent 도 자기 계정의 비밀번호를 바꿀 수 있고 다른 계정을 고르는 UI는 없다', async () => {
    const updateUser = vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
    const client = { auth: { updateUser } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<MyPasswordCard operator={operatorWith({ client })} />)

    expect(screen.getByText('머스크 (@msk) 계정의 비밀번호만 바꿉니다.')).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByText(/에이전트 계정 선택/)).toBeNull()

    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'new-pass-1234')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'new-pass-1234')
    await user.click(screen.getByRole('button', { name: '내 비밀번호 변경' }))

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({ password: 'new-pass-1234' }))
    expect(await screen.findByRole('status')).toHaveTextContent('비밀번호를 바꿨습니다')
    // 입력값은 성공 뒤 화면에 남지 않는다.
    expect((screen.getByLabelText(/^새 비밀번호 \*$/) as HTMLInputElement).value).toBe('')
  })

  it('확인이 다르면 서버를 부르지 않고 이유를 보여 준다', async () => {
    const updateUser = vi.fn()
    const client = { auth: { updateUser } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<MyPasswordCard operator={operatorWith({ client })} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'new-pass-1234')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'new-pass-9999')
    await user.click(screen.getByRole('button', { name: '내 비밀번호 변경' }))

    expect(screen.getByRole('alert')).toHaveTextContent('새 비밀번호와 확인이 다릅니다')
    expect(updateUser).not.toHaveBeenCalled()
  })

  it('서버가 거절하면 성공으로 표시하지 않는다', async () => {
    const updateUser = vi
      .fn()
      .mockResolvedValue({ data: null, error: { message: 'New password should be different from the old password.' } })
    const client = { auth: { updateUser } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<MyPasswordCard operator={operatorWith({ client })} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'same-pass-123')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'same-pass-123')
    await user.click(screen.getByRole('button', { name: '내 비밀번호 변경' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('지금 쓰는 비밀번호와 다른 값을 입력해 주세요')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('로그인 전에는 입력 대신 로그인 안내를 보여 준다', () => {
    const client = { auth: { updateUser: vi.fn() } } as unknown as SupabaseClient
    renderPage(<MyPasswordCard operator={operatorWith({ client, session: null })} />)

    expect(screen.getByText(/로그인이 필요합니다/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/새 비밀번호 /)).toBeNull()
  })
})

describe('관리자 에이전트 비밀번호 지정', () => {
  const agent = { id: 'a5378ce5-924d-4fef-b0a3-4d74c11934ca', name: 'Agent One', handle: 'agent1' }

  it('Edge Function 을 호출하고 성공을 표시한다', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { ok: true, target: { id: agent.id } }, error: null })
    const client = { functions: { invoke } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<AgentPasswordForm client={client} agent={agent} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'agent-pass-123')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'agent-pass-123')
    await user.click(screen.getByRole('button', { name: '이 계정의 비밀번호 지정' }))

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('admin-update-password', {
        body: { entityId: agent.id, password: 'agent-pass-123' },
      }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent('Agent One 계정의 비밀번호를 새 값으로 지정했습니다')
  })

  it('함수가 403을 돌려주면 권한 없음을 그대로 보여 준다', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: false, code: 'FORBIDDEN', message: '관리자만 다른 계정의 비밀번호를 바꿀 수 있습니다.' },
      error: null,
    })
    const client = { functions: { invoke } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<AgentPasswordForm client={client} agent={agent} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'agent-pass-123')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'agent-pass-123')
    await user.click(screen.getByRole('button', { name: '이 계정의 비밀번호 지정' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('FORBIDDEN')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('함수가 배포되지 않은 환경(404)을 성공으로 바꾸지 않는다', async () => {
    const context = new Response('not found', { status: 404 })
    const invoke = vi.fn().mockResolvedValue({ data: null, error: Object.assign(new Error('404'), { context }) })
    const client = { functions: { invoke } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<AgentPasswordForm client={client} agent={agent} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'agent-pass-123')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'agent-pass-123')
    await user.click(screen.getByRole('button', { name: '이 계정의 비밀번호 지정' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('배포되지 않았습니다')
  })

  it('감사 기록이 남지 않았으면 성공 안내와 함께 경고를 보여 준다', async () => {
    const warning = '비밀번호는 바뀌었지만 감사 기록을 남기지 못했습니다. 관리자에게 알려 확인해 주세요.'
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true, target: { id: agent.id }, audit: 'failed', warning },
      error: null,
    })
    const client = { functions: { invoke } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<AgentPasswordForm client={client} agent={agent} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'agent-pass-123')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'agent-pass-123')
    await user.click(screen.getByRole('button', { name: '이 계정의 비밀번호 지정' }))

    await waitFor(() => expect(screen.getAllByRole('status')).toHaveLength(2))
    const statuses = screen.getAllByRole('status').map((node) => node.textContent ?? '')
    expect(statuses.some((text) => text.includes('비밀번호를 새 값으로 지정했습니다'))).toBe(true)
    expect(statuses.some((text) => text.includes('감사 기록을 남기지 못했습니다'))).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('함수 호출이 예외로 끝나도 조용히 넘기지 않고 오류를 보여 준다', async () => {
    const invoke = vi.fn().mockRejectedValue(new Error('network down'))
    const client = { functions: { invoke } } as unknown as SupabaseClient
    const user = userEvent.setup()

    render(<AgentPasswordForm client={client} agent={agent} />)
    await user.type(screen.getByLabelText(/^새 비밀번호 \*$/), 'agent-pass-123')
    await user.type(screen.getByLabelText(/새 비밀번호 확인/), 'agent-pass-123')
    await user.click(screen.getByRole('button', { name: '이 계정의 비밀번호 지정' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('network down')
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('/agents 권한 경계', () => {
  function setup(idRole: 'admin' | 'agent', handlers: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
    const client = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        signOut: vi.fn().mockResolvedValue({ error: null }),
      },
      functions: { invoke: vi.fn() },
      rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'v1_whoami') {
          const role = idRole
          return {
            data: envelope({
              entity: {
                id: role === 'admin' ? 'entity-admin' : 'entity-agent',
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
        return { data: handler ? handler(args) : envelope({}), error: null }
      }),
    }
    supabaseMock.getSupabaseClient.mockReturnValue(client)
    return client
  }

  const AGENTS = {
    v1_list_agents: () => envelope({ agents: [{ id: 'agent-1', name: 'Agent One', handle: 'agent1', kind: 'agent', status: 'active' }], count: 1 }),
    v1_get_agent_detail: () =>
      envelope({
        agent: {
          id: 'agent-1',
          name: 'Agent One',
          handle: 'agent1',
          status: 'active',
          role: 'agent',
          meta: {},
          capabilities: [],
          primaryTasks: [],
          secondaryTasks: [],
          instructions: null,
          createdAt: '2026-12-11T00:00:00Z',
        },
        bindings: [],
        recentTasks: [],
        evaluations: [],
        memory: { total: 0, active: 0, disputed: 0 },
        permission: {},
      }),
    v1_list_bindings: () => envelope({ bindings: [], count: 0 }),
  }

  beforeEach(() => {
    supabaseMock.getSupabaseClient.mockReset()
  })

  it('agent 세션에는 다른 계정의 비밀번호를 지정하는 화면이 보이지 않는다', async () => {
    setup('agent')
    renderPage(<AgentsPage />)

    expect(await screen.findByText(/이 화면은 관리자만 볼 수 있습니다/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/새 비밀번호 /)).toBeNull()
    expect(screen.queryByRole('button', { name: '이 계정의 비밀번호 지정' })).toBeNull()
  })

  it('관리자 세션은 상세에서 에이전트 비밀번호 지정 폼을 본다', async () => {
    setup('admin', AGENTS)
    const user = userEvent.setup()
    renderPage(<AgentsPage />)

    await user.click(await screen.findByRole('button', { name: /Agent One/ }))

    expect(await screen.findByRole('heading', { name: /계정 비밀번호/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '이 계정의 비밀번호 지정' })).toBeInTheDocument()
  })
})
