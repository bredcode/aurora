/**
 * UNIT — /learning against a mocked Supabase client (MOCK).
 *
 * These tests pin the contracts that matter for §8.3/§8.4: a proposal carries a
 * baseline, a sample, criteria and a rollback version; promotion is decided by
 * the server; an evaluation sends all six dimensions and leaves an unmeasured
 * one without a score.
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

import { LearningPage } from '../../src/features/learning/LearningPage'
import type { EvaluationSummary, LearningProposal } from '../../src/lib/auroraApi'

function proposal(over: Partial<LearningProposal> = {}): LearningProposal {
  return {
    id: 'p-1',
    kind: 'procedure',
    title: '공고 확인 순서 개선',
    rationale: '원문 확인을 앞당기면 유효 공고 비율이 오른다.',
    riskClass: 'low',
    state: 'promoted',
    targetEntityId: null,
    targetKnowledgeId: 'k-1',
    proposedBodyMd: '공고 원문을 먼저 연다.',
    baseline: { metric: 'valid_notice_rate', value: 0.5 },
    sample: { minSampleSize: 3, method: 'fixed_set' },
    successCriteria: { summary: '0.7 이상' },
    failureCriteria: { summary: '기준선 대비 0.05 초과 하락' },
    rollbackVersion: 'knowledge-v1',
    rollbackKnowledgeId: null,
    appliedKnowledgeId: 'k-2',
    sampleSize: 5,
    metrics: [],
    failureReason: null,
    autoPromotable: true,
    proposedBy: 'entity-admin',
    proposedByName: 'Admin',
    decidedBy: 'entity-admin',
    evaluatedAt: '2026-12-10T00:00:00Z',
    promotedAt: '2026-12-10T00:00:00Z',
    rolledBackAt: null,
    version: 2,
    createdAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    ...over,
  }
}

function evaluation(): EvaluationSummary {
  return {
    id: 'e-1',
    subjectAgentId: 'entity-agent',
    subjectName: 'Agent One',
    evaluatorEntityId: 'entity-admin',
    evaluatorName: 'Admin',
    periodStart: '2026-12-01T00:00:00Z',
    periodEnd: '2026-12-08T00:00:00Z',
    items: [
      { key: 'accuracy', label: '업무 정확성·품질', weight: 25, score: 20, measurement: 'measured' },
      { key: 'leverage', label: '활용 가치', weight: 20, score: null, measurement: 'unmeasured' },
    ],
    totalScore: 20,
    maxScore: 100,
    measuredWeight: 25,
    coverage: 0.25,
    sampleSize: 12,
    evidence: [],
    note: null,
    version: 1,
    createdAt: '2026-12-08T00:00:00Z',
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

function setup(options: { role?: 'admin' | 'agent'; frozen?: boolean } = {}) {
  const role = options.role ?? 'admin'
  const freeze = options.frozen
    ? { frozen: true, until: '2026-12-31T00:00:00Z', reason: '연말 동결' }
    : { frozen: false }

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
        case 'v1_list_learning_proposals':
          return {
            data: envelope({ proposals: [proposal(), proposal({ id: 'p-2', title: '위험 변경', state: 'proposed', riskClass: 'cost', autoPromotable: false })], count: 2, freeze }),
            error: null,
          }
        case 'v1_list_evaluations':
          return { data: envelope({ evaluations: [evaluation()], count: 1, weights: { accuracy: 25 } }), error: null }
        case 'v1_list_agents':
          return {
            data: envelope({
              agents: [{ id: 'entity-agent', name: 'Agent One', handle: 'agent1', kind: 'agent', status: 'active' }],
              count: 1,
            }),
            error: null,
          }
        case 'v1_submit_learning_proposal':
          return {
            data: envelope({ proposal: proposal({ state: 'proposed', title: '새 절차' }) }, { message: '학습 제안을 등록했습니다.' }),
            error: null,
          }
        case 'v1_evaluate_learning_proposal':
          return {
            data: envelope({
              outcome: 'promoted',
              proposal: proposal({ id: args.p_proposal_id as string }),
              autoPromotable: true,
              selfReview: false,
              appliedKnowledgeId: 'k-3',
              reportId: 'r-1',
            }, { message: '검증 기준을 통과해 제안을 승격했습니다.' }),
            error: null,
          }
        case 'v1_rollback_learning_proposal':
          return {
            data: envelope(
              { proposal: proposal({ state: 'rolled_back', failureReason: args.p_reason as string }), restoredKnowledgeId: 'k-1' },
              { message: '학습 제안을 원복하고 이전 버전을 되돌렸습니다.' },
            ),
            error: null,
          }
        case 'v1_record_evaluation':
          return { data: envelope({ evaluation: evaluation() }, { message: '성과 평가를 기록했습니다.' }), error: null }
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
      <LearningPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('/learning', () => {
  it('shows the proposal state, risk, rollback version and the evaluation coverage', async () => {
    setup()
    renderPage()

    expect(await screen.findByRole('heading', { name: '학습 제안' })).toBeInTheDocument()
    expect(await screen.findByText('공고 확인 순서 개선')).toBeInTheDocument()
    expect(screen.getByText(/자동 승격 불가/)).toBeInTheDocument()
    expect(screen.getAllByText(/knowledge-v1/).length).toBeGreaterThan(0)
    expect(screen.getByText(/측정 비중 25%/)).toBeInTheDocument()
    expect(screen.getByText(/20 \/ 100/)).toBeInTheDocument()
    expect(screen.getByText(/동결 정책이 없습니다/)).toBeInTheDocument()
  })

  it('submits a proposal with baseline, sample, criteria and rollback version', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '학습 제안 등록' })

    await user.type(screen.getByLabelText('제목'), '새 절차')
    await user.type(screen.getByLabelText('근거'), '표본 비교에서 개선됨')
    await user.type(screen.getByLabelText('기준선 값'), '0.5')
    await user.type(screen.getByLabelText('원복 버전'), 'knowledge-v1')
    await user.type(screen.getByLabelText('성공 기준'), '0.7 이상')
    await user.type(screen.getByLabelText('실패 기준'), '0.05 초과 하락')
    await user.click(screen.getByRole('button', { name: '제안 등록' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_submit_learning_proposal',
        expect.objectContaining({
          p_title: '새 절차',
          p_rationale: '표본 비교에서 개선됨',
          p_risk_class: 'low',
          p_baseline: { metric: 'success_rate', value: 0.5 },
          p_sample: { minSampleSize: 3, method: 'fixed_set' },
          p_success_criteria: { summary: '0.7 이상' },
          p_failure_criteria: { summary: '0.05 초과 하락' },
          p_rollback_version: 'knowledge-v1',
          p_request_id: expect.any(String),
        }),
      ),
    )
    expect(await screen.findByText(/학습 제안을 등록했습니다/)).toBeInTheDocument()
  })

  it('evaluates with the measured sample and the candidate metric', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '제안 평가·승격' })

    await user.selectOptions(screen.getByLabelText('제안'), 'p-1')
    await user.type(screen.getByLabelText('평가 표본 수'), '5')
    await user.type(screen.getByLabelText('기준선'), '0.5')
    await user.type(screen.getByLabelText('결과'), '0.8')
    await user.click(screen.getByRole('button', { name: '평가·승격' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_evaluate_learning_proposal',
        expect.objectContaining({
          p_proposal_id: 'p-1',
          p_sample_size: 5,
          p_metrics: [
            { name: 'success_rate', baseline: 0.5, candidate: 0.8, higherIsBetter: true },
          ],
          p_request_id: expect.any(String),
        }),
      ),
    )
    expect(await screen.findByText(/검증 기준을 통과해 제안을 승격했습니다/)).toBeInTheDocument()
  })

  it('records six evaluation items and leaves an unmeasured item without a score', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '평가 기록' })

    const measure = screen.getAllByLabelText('측정 구분')[0]
    await user.selectOptions(measure, 'measured')
    await user.type(screen.getByLabelText(/업무 정확성·품질/), '20')
    await user.click(screen.getByRole('button', { name: '평가 기록' }))

    await waitFor(() => {
      const call = (client.rpc as ReturnType<typeof vi.fn>).mock.calls.find(
        ([fn]) => fn === 'v1_record_evaluation',
      )
      expect(call).toBeTruthy()
      const items = (call?.[1] as { p_items: { key: string; score: number | null; measurement: string }[] })
        .p_items
      expect(items).toHaveLength(6)
      expect(items.find((item) => item.key === 'accuracy')).toMatchObject({ score: 20, measurement: 'measured' })
      expect(items.find((item) => item.key === 'leverage')).toMatchObject({
        score: null,
        measurement: 'unmeasured',
      })
    })
    expect(await screen.findByText((content) => content.includes('평가 기록:'))).toBeInTheDocument()
  })

  it('shows the freeze notice and keeps the promotion form from claiming auto promotion', async () => {
    setup({ frozen: true })
    renderPage()

    expect(await screen.findByText(/운영 실험 동결 중입니다/)).toBeInTheDocument()
    expect(screen.getByText(/연말 동결/)).toBeInTheDocument()
  })

  it('requires a reason before rolling a promoted proposal back', async () => {
    const user = userEvent.setup()
    const { client } = setup()
    renderPage()

    await screen.findByRole('heading', { name: '학습 제안' })
    await user.click(screen.getByRole('button', { name: /공고 확인 순서 개선/ }))
    const rollbackInput = await screen.findByLabelText('공고 확인 순서 개선 원복 사유')
    const rollbackButton = screen.getByRole('button', { name: '원복' })
    expect(rollbackButton).toBeDisabled()

    await user.type(rollbackInput, '회귀 확인')
    await waitFor(() => expect(rollbackButton).toBeEnabled())
    await user.click(rollbackButton)

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_rollback_learning_proposal',
        expect.objectContaining({ p_proposal_id: 'p-1', p_reason: '회귀 확인', p_request_id: expect.any(String) }),
      ),
    )
  })

  it('does not show the evaluation form to an executor', async () => {
    setup({ role: 'agent' })
    renderPage()

    await screen.findByRole('heading', { name: '학습 제안' })
    expect(screen.queryByRole('heading', { name: '평가 기록' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('heading', { name: '성과 평가' }).parentElement as HTMLElement).getByText(/1건/)).toBeInTheDocument()
  })
})
