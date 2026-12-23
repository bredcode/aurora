/**
 * UNIT — /memory against a mocked Supabase client (MOCK).
 *
 * The page only calls v1 RPCs. These tests check that a secret is never offered,
 * an expired memory is labelled, a conflict needs an explicit admin decision and
 * the version history shows the earlier row instead of hiding it.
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

import { MemoryPage } from '../../src/features/memory/MemoryPage'
import type { KnowledgeItem } from '../../src/lib/auroraApi'

function knowledge(over: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: 'k-1',
    scope: 'workspace',
    scopeEntityId: null,
    key: 'benefit/depot',
    title: '창고 수령',
    bodyMd: '토요일 수령은 공식 공지로 확인되지 않았다.',
    truthState: 'observed',
    sensitivity: 'internal',
    confidence: null,
    status: 'active',
    validFrom: '2026-12-01T00:00:00Z',
    validUntil: null,
    expired: false,
    supersedesId: null,
    sourceReportId: null,
    workspaceId: null,
    projectId: null,
    agentId: null,
    resolvedAt: null,
    resolvedBy: null,
    metadata: { proposedBy: 'entity-agent' },
    version: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...over,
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

function setup(options: { role?: 'admin' | 'agent' } = {}) {
  const role = options.role ?? 'admin'
  const directive = knowledge({
    id: 'k-directive',
    scope: 'user',
    key: 'policy/shipping',
    title: '배송지 제출',
    truthState: 'user_directive',
    bodyMd: '외부 폼 제출은 확인 후에만 한다.',
  })
  const expired = knowledge({ id: 'k-old', key: 'benefit/old', expired: true })
  const proposed = knowledge({
    id: 'k-proposed',
    status: 'proposed',
    truthState: 'disputed',
    key: 'benefit/depot',
    bodyMd: '토요일도 13시까지 운영한다.',
  })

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
        case 'v1_search_knowledge': {
          const includeExpired = args.p_include_expired === true
          // The mock returns the expired row so the label can be checked; the
          // server is what actually filters it out by default.
          const items = [directive, expired]
          return {
            data: envelope({
              items,
              count: items.length,
              total: items.length,
              offset: 0,
              limit: 12,
              nextOffset: null,
              truncated: false,
              budgetBytes: 12288,
              usedBytes: 800,
              scopes: null,
              truthStates: null,
              includeExpired,
              budgetPolicy: { maxItems: 20, maxBytes: 12288 },
            }),
            error: null,
          }
        }
        case 'v1_list_knowledge_conflicts':
          return { data: envelope({ conflicts: [proposed], count: 1 }), error: null }
        case 'v1_propose_knowledge':
          return {
            data: envelope(
              {
                knowledge: proposed,
                conflict: true,
                conflictWith: {
                  knowledgeId: 'k-1',
                  existingTruthState: 'verified_fact',
                  proposedTruthState: 'observed',
                  existingVersion: 2,
                },
                verifyTaskId: 'task-verify',
                supersededId: null,
              },
              { code: 'CONFLICT_RECORDED', message: '같은 키의 활성 기억과 충돌합니다.' },
            ),
            error: null,
          }
        case 'v1_resolve_knowledge':
          return {
            data: envelope(
              {
                decision: args.p_decision,
                knowledge: knowledge({ id: proposed.id, status: 'active', truthState: 'verified_fact' }),
              },
              { message: '기억을 승인해 활성화했습니다.' },
            ),
            error: null,
          }
        case 'v1_list_knowledge_versions':
          return {
            data: envelope({
              scope: 'workspace',
              key: 'benefit/depot',
              versions: [
                knowledge({ id: 'k-new', version: 2, status: 'active' }),
                knowledge({ id: 'k-1', version: 1, status: 'superseded' }),
              ],
              count: 2,
            }),
            error: null,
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
      <MemoryPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('/memory', () => {
  it('shows truth states, scope and an expired mark from the search result', async () => {
    setup()
    renderPage()

    expect(await screen.findByRole('heading', { name: '기억 2건' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: '기억 검색 결과' })
    expect(within(list).getByText('창고 수령')).toBeInTheDocument()
    expect(within(list).getByText('사용자 지시')).toBeInTheDocument()
    expect(within(list).getByText(/워크스페이스/)).toBeInTheDocument()
    expect(within(list).getByText(/기한 지남/)).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '결정이 필요한 기억' })).toBeInTheDocument()
    // The disputed body is one tap in, inside its own detail sheet.
    const user = userEvent.setup()
    await user.click(within(list).getByRole('button', { name: /창고 수령/ }))
    expect(await screen.findByText(/토요일 수령은 공식 공지로 확인되지 않았다/)).toBeInTheDocument()
  })

  it('never offers a secret sensitivity in the proposal form', async () => {
    setup()
    renderPage()

    await userEvent.click(await screen.findByText('기억 추가하기'))
    const sensitivity = screen.getByLabelText('공개 범위')
    expect(sensitivity.querySelectorAll('option')).toHaveLength(4)
    const values = Array.from(sensitivity.querySelectorAll('option')).map((option) => option.getAttribute('value'))
    expect(values).not.toContain('secret')
  })

  it('sends a proposal with its request id and reports the conflict decision', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await user.click(await screen.findByText('기억 추가하기'))
    await user.type(screen.getByLabelText('이름 (영문 키)'), 'benefit/depot')
    await user.type(screen.getByLabelText('내용'), '토요일도 13시까지 운영한다.')
    await user.click(screen.getByRole('button', { name: '기억 저장' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_propose_knowledge',
        expect.objectContaining({
          p_scope: 'workspace',
          p_key: 'benefit/depot',
          p_body_md: '토요일도 13시까지 운영한다.',
          p_truth_state: 'observed',
          p_sensitivity: 'internal',
          p_request_id: expect.any(String),
        }),
      ),
    )
    expect(await screen.findByText(/같은 키의 활성 기억과 충돌합니다/)).toBeInTheDocument()
    expect(screen.getByText(/확인 업무를 함께 만들었습니다/)).toBeInTheDocument()
  })

  it('requires an explicit admin decision for a disputed memory', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    const conflicts = await screen.findByRole('list', { name: '결정이 필요한 기억 목록' })
    await user.click(within(conflicts).getByRole('button', { name: /창고 수령/ }))
    await user.click(await screen.findByRole('button', { name: '맞는 내용으로 승인' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_resolve_knowledge',
        expect.objectContaining({
          p_knowledge_id: 'k-proposed',
          p_decision: 'accept',
          p_truth_state: 'verified_fact',
          p_request_id: expect.any(String),
        }),
      ),
    )
    expect(await screen.findByText(/기억을 승인해 활성화했습니다/)).toBeInTheDocument()
  })

  it('keeps only one memory sheet open when a conflict is opened after a search result', async () => {
    const user = userEvent.setup()
    setup()
    renderPage()

    const results = await screen.findByRole('list', { name: '기억 검색 결과' })
    await user.click(within(results).getByRole('button', { name: /창고 수령/ }))
    expect(await screen.findAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog')).toHaveTextContent(/토요일 수령은 공식 공지로 확인되지 않았다/)

    const conflicts = await screen.findByRole('list', { name: '결정이 필요한 기억 목록' })
    await user.click(within(conflicts).getByRole('button', { name: /창고 수령/ }))
    const sheets = await screen.findAllByRole('dialog')
    expect(sheets).toHaveLength(1)
    expect(sheets[0]).toHaveTextContent(/토요일도 13시까지 운영한다/)
  })

  it('hides the conflict inbox and deprecate action from an executor', async () => {
    const user = userEvent.setup()
    setup({ role: 'agent' })
    renderPage()

    expect(await screen.findByText('기억 추가하기')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '결정이 필요한 기억' })).not.toBeInTheDocument()
    const list = await screen.findByRole('list', { name: '기억 검색 결과' })
    await user.click(within(list).getByRole('button', { name: /창고 수령/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '더 이상 쓰지 않기' })).not.toBeInTheDocument()
  })

  it('never shows, or restores, the versions of another memory that has the same name', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    const home = knowledge({ id: 'k-home', scope: 'workspace', scopeEntityId: 'ws-home', key: 'depot-hours', title: '집 창고 시간' })
    const work = knowledge({ id: 'k-work', scope: 'workspace', scopeEntityId: 'ws-work', key: 'depot-hours', title: '회사 창고 시간' })
    const answer = client.rpc.getMockImplementation()!
    client.rpc.mockImplementation(async (fn, args) => {
      if (fn === 'v1_search_knowledge') {
        const found = await answer(fn, args)
        return { ...found, data: { ...found.data, data: { ...(found.data as { data: object }).data, items: [home, work], count: 2, total: 2 } } } as never
      }
      if (fn === 'v1_list_knowledge_versions') {
        const old = knowledge({ ...(args.p_scope_entity_id === 'ws-home' ? home : work), id: `old-${String(args.p_scope_entity_id)}`, version: 1, status: 'superseded' })
        return { data: envelope({ scope: 'workspace', key: 'depot-hours', versions: [old], count: 1 }), error: null } as never
      }
      return answer(fn, args)
    })
    renderPage()

    const results = await screen.findByRole('list', { name: '기억 검색 결과' })
    await user.click(within(results).getByRole('button', { name: /집 창고 시간/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '이전 버전 보기' }))
    expect(await within(screen.getByRole('dialog')).findByRole('button', { name: '이 버전으로 되돌리기' })).toBeInTheDocument()

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '상세 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(within(results).getByRole('button', { name: /회사 창고 시간/ }))
    const sheet = within(await screen.findByRole('dialog', { name: /회사 창고 시간/ }))
    expect(sheet.queryByRole('list', { name: '이전 버전' })).not.toBeInTheDocument()

    await user.click(sheet.getByRole('button', { name: '이전 버전 보기' }))
    await user.click(await sheet.findByRole('button', { name: '이 버전으로 되돌리기' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_resolve_knowledge', expect.objectContaining({ p_knowledge_id: 'old-ws-work', p_decision: 'restore' })),
    )
    expect(client.rpc).not.toHaveBeenCalledWith('v1_resolve_knowledge', expect.objectContaining({ p_knowledge_id: 'old-ws-home' }))
  })

  it('lists the earlier version in the history and offers a restore for an admin', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await user.click(await screen.findByText('이름으로 이전 버전 찾기'))
    await user.type(screen.getByLabelText('기억 이름 (영문 키)'), 'benefit/depot')
    await user.click(screen.getByRole('button', { name: '이전 버전 찾기' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_list_knowledge_versions', {
        p_scope: 'workspace',
        p_key: 'benefit/depot',
        p_scope_entity_id: null,
        p_limit: 20,
      }),
    )
    expect(await screen.findByText('2번째 버전 · 사용 중')).toBeInTheDocument()
    expect(screen.getByText('1번째 버전 · 이전 버전')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '이 버전으로 되돌리기' })).toBeInTheDocument()
  })
})
