/**
 * UNIT / MOCK — the P8 migration screen (§14.2, T26).
 *
 * These tests check the promises a person relies on before touching live work:
 * a cutover cannot be sent without a reason **and** the "legacy schedule is
 * stopped" confirmation, a mismatch is shown as a mismatch, an already active
 * unit is not offered again, and a non-admin sees the refusal instead of a button
 * that would fail. They are UNIT (MOCK), not INTEGRATION and not REAL-APP.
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

import { MigrationPage } from '../../src/features/migration/MigrationPage'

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

const ITEM_IMPORTED = {
  id: 'item-1',
  batchId: 'batch-1',
  sourceSystem: 'event-entries',
  sourceId: 'evt-0001',
  sourceHash: 'a'.repeat(64),
  sourceVerified: true,
  stage: 'imported_readonly',
  actionKind: 'respond',
  effectKey: 'event-entries:evt-0001:respond',
  idempotencyKey: 'legacy:event-entries:evt-0001',
  taskId: 'task-1',
  taskStatus: 'blocked',
  taskTitle: '무료 체험단 신청 (예시)',
  taskDueAt: null,
  knowledgeId: 'k-1',
  title: '무료 체험단 신청 (예시)',
  url: null,
  deadline: '2026-12-20',
  category: '체험단·응모',
  legacyStatus: '신청완료',
  latestComparison: null,
  cutoverApprovedAt: null,
  activatedAt: null,
  rolledBackAt: null,
  rollbackReason: null,
  version: 1,
  createdAt: '2026-12-12T01:00:00Z',
  updatedAt: '2026-12-12T01:00:00Z',
  canApprove: false,
  approveBlockers: ['SHADOW_COMPARISON_REQUIRED'],
}

const ITEM_MATCHED = {
  ...ITEM_IMPORTED,
  id: 'item-2',
  sourceId: 'evt-0002',
  title: '인비아 스레드 게시 (예시)',
  taskId: 'task-2',
  actionKind: 'publish',
  effectKey: 'event-entries:evt-0002:publish',
  stage: 'shadow_compared',
  latestComparison: {
    id: 'cmp-2',
    result: 'match',
    fieldsCompared: 7,
    fieldsMatched: 7,
    differences: [],
    note: null,
    comparedAt: '2026-12-12T02:00:00Z',
  },
  canApprove: true,
  approveBlockers: [],
}

const ITEM_MISMATCH = {
  ...ITEM_IMPORTED,
  id: 'item-3',
  sourceId: 'evt-0003',
  title: '기한이 바뀐 업무 (예시)',
  stage: 'shadow_compared',
  latestComparison: {
    id: 'cmp-3',
    result: 'mismatch',
    fieldsCompared: 7,
    fieldsMatched: 6,
    differences: [{ field: 'deadline', legacyType: 'string', auroraType: 'string', legacy: '2026-12-20', aurora: '2026-12-21' }],
    note: null,
    comparedAt: '2026-12-12T02:10:00Z',
  },
  canApprove: false,
  approveBlockers: ['SHADOW_MISMATCH_OPEN'],
}

const ITEM_ACTIVE = {
  ...ITEM_MATCHED,
  id: 'item-4',
  sourceId: 'evt-0004',
  title: '이미 활성인 업무 (예시)',
  stage: 'active_in_aurora',
  taskStatus: 'open',
  activatedAt: '2026-12-12T03:00:00Z',
  canApprove: false,
  approveBlockers: [],
}

const LIST = {
  batches: [
    {
      id: 'batch-1',
      batchKey: 'event-entries-20261212',
      sourceSystem: 'event-entries',
      label: 'event-entries 1차 수집',
      stage: 'imported_readonly',
      note: null,
      createdAt: '2026-12-12T01:00:00Z',
      updatedAt: '2026-12-12T01:00:00Z',
      version: 2,
      counts: {
        total: 4,
        importedReadonly: 1,
        shadowCompared: 1,
        cutoverApproved: 0,
        activeInAurora: 1,
        rolledBack: 0,
        sourceVerified: 3,
        mismatched: 1,
        readyForCutover: 1,
      },
      items: [ITEM_IMPORTED, ITEM_MATCHED, ITEM_MISMATCH, ITEM_ACTIVE],
    },
  ],
  count: 1,
  totalBatches: 1,
  totalItems: 4,
  totals: {
    items: 4,
    importedReadonly: 1,
    shadowCompared: 1,
    cutoverApproved: 0,
    activeInAurora: 1,
    rolledBack: 0,
  },
  limit: 25,
  note: '이관은 읽기 전용 수집과 비교 운전까지입니다.',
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

function renderPage() {
  return render(
    <MemoryRouter>
      <MigrationPage />
    </MemoryRouter>,
  )
}

function unit(title: string): HTMLElement {
  return screen.getByRole('listitem', { name: `옮길 업무 ${title}` })
}

/** A unit is a summary row now; its form and decisions are one tap in. */
async function openUnit(user: ReturnType<typeof userEvent.setup>, title: string): Promise<HTMLElement> {
  const row = unit(title)
  await user.click(within(row).getAllByRole('button')[0])
  return row
}

beforeEach(() => {
  supabaseMock.getSupabaseClient.mockReset()
})

describe('P8 /migration — what the screen says', () => {
  it('lists the batch, the stage counts and every unit with its step', async () => {
    setup({ 'v1_list_migration_batches': () => envelope(LIST) })
    renderPage()

    expect(await screen.findByText('event-entries 1차 수집')).toBeInTheDocument()
    expect(screen.getByText('업무 4건 · 옮길 수 있음 1 · 옮김 1 · 다른 점 있음 1')).toBeInTheDocument()

    expect(within(unit('무료 체험단 신청 (예시)')).getByText('가져옴')).toBeInTheDocument()
    expect(within(unit('인비아 스레드 게시 (예시)')).getByText('비교함')).toBeInTheDocument()
    expect(within(unit('이미 활성인 업무 (예시)')).getByText('AURORA에서 운영')).toBeInTheDocument()
  })

  it('shows a mismatch as a mismatch with the differing field and blocks the cutover', async () => {
    setup({ 'v1_list_migration_batches': () => envelope(LIST) })
    renderPage()

    const user = userEvent.setup()
    await screen.findByRole('listitem', { name: '옮길 업무 기한이 바뀐 업무 (예시)' })
    const row = await openUnit(user, '기한이 바뀐 업무 (예시)')
    expect(within(row).getByText(/다름 \(항목 7개 중 6개 같음\)/)).toBeInTheDocument()
    expect(within(row).getByText(/deadline/)).toBeInTheDocument()
    expect(within(row).getByText(/아직 옮길 수 없는 이유: 마지막 비교에서 다른 점이 있었습니다/)).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'AURORA로 옮기기' })).toBeDisabled()
  })

  it('says it cannot stop the legacy schedule and does not offer a second cutover for an active unit', async () => {
    setup({ 'v1_list_migration_batches': () => envelope(LIST) })
    renderPage()

    expect(await screen.findByText(/예전 시스템의 예약은 직접 멈춰야 합니다/)).toBeInTheDocument()
    const user = userEvent.setup()
    await screen.findByRole('listitem', { name: '옮길 업무 이미 활성인 업무 (예시)' })
    const active = await openUnit(user, '이미 활성인 업무 (예시)')
    expect(within(active).getByRole('button', { name: '상태 다시 확인' })).toBeInTheDocument()
    expect(within(active).getByText(/다시 눌러도 업무가 두 번 만들어지지 않습니다/)).toBeInTheDocument()
  })
})

describe('P8 /migration — cutover needs a reason and a human confirmation', () => {
  it('keeps the approve button disabled until both the reason and the checkbox are there', async () => {
    const user = userEvent.setup()
    const client = setup({ 'v1_list_migration_batches': () => envelope(LIST) })
    renderPage()

    await screen.findByRole('listitem', { name: '옮길 업무 인비아 스레드 게시 (예시)' })
    const row = await openUnit(user, '인비아 스레드 게시 (예시)')
    const approve = within(row).getByRole('button', { name: 'AURORA로 옮기기' })
    expect(approve).toBeDisabled()

    await user.type(within(row).getByLabelText('사유'), '레거시 예약 21:00 중지 확인')
    expect(approve).toBeDisabled()

    await user.click(within(row).getByLabelText('예전 시스템에서 이 업무의 예약을 멈춘 것을 확인했습니다.'))
    expect(approve).toBeEnabled()

    await user.click(approve)
    await waitFor(() => {
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_approve_cutover_unit',
        expect.objectContaining({
          p_item_id: 'item-2',
          p_reason: '레거시 예약 21:00 중지 확인',
          p_legacy_stopped: true,
          p_expected_version: 1,
        }),
      )
    })
  })

  it('shows the server refusal instead of pretending the cutover happened', async () => {
    const user = userEvent.setup()
    setup({
      'v1_list_migration_batches': () => envelope(LIST),
      'v1_approve_cutover_unit': () => ({
        ok: false,
        code: 'LEGACY_STOP_UNCONFIRMED',
        message: '레거시 예약 중지 확인이 없어 전환하지 않았습니다.',
        data: { reason: 'LEGACY_STOP_UNCONFIRMED' },
        requestId: 'req-2',
      }),
    })
    renderPage()

    await screen.findByRole('listitem', { name: '옮길 업무 인비아 스레드 게시 (예시)' })
    const row = await openUnit(user, '인비아 스레드 게시 (예시)')
    await user.type(within(row).getByLabelText('사유'), '확인했다고 생각함')
    await user.click(within(row).getByLabelText('예전 시스템에서 이 업무의 예약을 멈춘 것을 확인했습니다.'))
    await user.click(within(row).getByRole('button', { name: 'AURORA로 옮기기' }))

    expect(await within(row).findByText('레거시 예약 중지 확인이 없어 전환하지 않았습니다.')).toBeInTheDocument()
  })

  it('rolls a unit back with its reason and only needs the reason', async () => {
    const user = userEvent.setup()
    const client = setup({
      'v1_list_migration_batches': () => envelope(LIST),
      'v1_rollback_cutover_unit': () => ({
        ok: true,
        code: 'OK',
        message: '원복했습니다.',
        data: {
          item: ITEM_ACTIVE,
          applied: true,
          alreadyRolledBack: false,
          taskStatus: 'blocked',
          taskStateKept: false,
          note: '대기열에서 뺐습니다.',
        },
        requestId: 'req-3',
      }),
    })
    renderPage()

    await screen.findByRole('listitem', { name: '옮길 업무 이미 활성인 업무 (예시)' })
    const row = await openUnit(user, '이미 활성인 업무 (예시)')
    const rollback = within(row).getByRole('button', { name: '되돌리기' })
    expect(rollback).toBeDisabled()

    await user.type(within(row).getByLabelText('사유'), '게시 문구가 잘못되어 원복')
    expect(rollback).toBeEnabled()
    await user.click(rollback)

    await waitFor(() => {
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_rollback_cutover_unit',
        expect.objectContaining({ p_item_id: 'item-4', p_reason: '게시 문구가 잘못되어 원복' }),
      )
    })
  })

  it('records that a source was confirmed, because an unverified unit cannot be cut over', async () => {
    const user = userEvent.setup()
    const client = setup({
      'v1_list_migration_batches': () =>
        envelope({
          ...LIST,
          batches: [
            {
              ...LIST.batches[0],
              items: [{ ...ITEM_IMPORTED, sourceVerified: false, approveBlockers: ['SOURCE_NOT_VERIFIED'] }],
            },
          ],
        }),
      'v1_set_legacy_source_verified': () => ({
        ok: true,
        code: 'OK',
        message: '기록했습니다.',
        data: { item: { ...ITEM_IMPORTED, sourceVerified: true }, note: '출처를 확인한 것으로 기록했습니다.' },
        requestId: 'req-4',
      }),
    })
    renderPage()

    await screen.findByRole('listitem', { name: '옮길 업무 무료 체험단 신청 (예시)' })
    const row = await openUnit(user, '무료 체험단 신청 (예시)')
    expect(within(row).getByText(/원래 자료를 확인했다는 기록이 없습니다/)).toBeInTheDocument()

    await user.click(within(row).getByRole('button', { name: '원래 자료 확인함' }))
    await waitFor(() => {
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_set_legacy_source_verified',
        expect.objectContaining({ p_item_id: 'item-1', p_verified: true }),
      )
    })
  })
})

describe('P8 /migration — the identity gate', () => {
  it('refuses a non-admin with the role the server returned', async () => {
    const client = setup({}, 'agent')
    renderPage()

    expect(await screen.findByText(/이 화면은 관리자만 볼 수 있습니다/)).toBeInTheDocument()
    expect(screen.getByText('agent')).toBeInTheDocument()
    expect(client.rpc).not.toHaveBeenCalledWith('v1_list_migration_batches', expect.anything())
    expect(screen.queryByRole('button', { name: 'AURORA로 옮기기' })).not.toBeInTheDocument()
  })
})
