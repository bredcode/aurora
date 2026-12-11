/**
 * UNIT / MOCK — the P6 admin menus against a mocked Supabase client.
 *
 * These tests check the parts a user can see without a database: the briefing
 * says it is SQL facts and not an AI summary, an unmeasured goal is not 0%, a
 * refused rate is not 0%, an alert acknowledgement calls the right RPC, and every
 * screen renders a heading with a real identity gate. They are UNIT (MOCK), not
 * INTEGRATION and not REAL-APP (AGENTS.md §3).
 */
import { render, screen, waitFor } from '@testing-library/react'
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

import { HomePage } from '../../src/features/home/HomePage'
import { ChatPage } from '../../src/features/chat/ChatPage'
import { WorkspacesPage } from '../../src/features/workspaces/WorkspacesPage'
import { AgentsPage } from '../../src/features/agents/AgentsPage'
import { TasksPage } from '../../src/features/tasks/TasksPage'
import { GoalsPage } from '../../src/features/goals/GoalsPage'
import { CollaborationPage } from '../../src/features/collaboration/CollaborationPage'
import { ReportsPage } from '../../src/features/reports/ReportsPage'
import { ApprovalsPage } from '../../src/features/approvals/ApprovalsPage'
import { NotificationsPage } from '../../src/features/notifications/NotificationsPage'
import { OpsPage } from '../../src/features/ops/OpsPage'
import { DevelopmentPage } from '../../src/features/development/DevelopmentPage'
import { SettingsPage } from '../../src/features/settings/SettingsPage'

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
            entity: {
              id: 'entity-admin',
              role: 'admin',
              kind: 'human',
              name: '이명박',
              handle: 'admin',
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
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>,
  )
}

const BRIEFING = {
  forDate: '2026-12-11',
  window: { start: '2026-12-10T15:00:00Z', end: '2026-12-11T15:00:00Z', timezone: 'Asia/Seoul' },
  facts: {
    counts: {
      completed: 2,
      failures: 1,
      newReports: 3,
      verifiedReports: 1,
      knowledgeActivated: 2,
      approvalsWaiting: 1,
      unreadCritical: 1,
      unreadImportant: 2,
    },
    completed: [],
    failures: [{ id: 't-fail', title: '어제 실패', status: 'failed', failureCode: 'NO_CONTACT' }],
    unfinished: [],
    todayPlan: [],
    freeResource: { observed: true, observedBytes: 104857600, limitBytes: 524288000, percent: 20, band: 'normal' },
  },
  observation: {
    source: 'sql_facts',
    aiGenerated: false,
    aiSummaryAvailable: false,
    generatedAt: '2026-12-11T12:00:00Z',
    lastEventAt: '2026-12-11T11:59:00Z',
    observationDelaySeconds: 60,
    note: '요약 AI가 연결되어 있지 않아 SQL 집계만 표시합니다. 이 화면은 AI가 작성한 요약이 아닙니다.',
  },
}

const OPS = {
  observedAt: '2026-12-11T12:00:00Z',
  window: { days: 7, hours24: 24 },
  tasks: {
    readyBacklog: 3,
    oldestReadyAgeSeconds: 7200,
    queue: {
      open: 3,
      waitingDependency: 0,
      waitingApproval: 1,
      claimed: 1,
      submitted: 0,
      blocked: 0,
      oldestOpenAgeSeconds: 7200,
      staleLeases: 0,
      activeLeases: 1,
    },
  },
  leasing: { claims7d: 0, leaseExpired7d: 0, timeoutRate: null, note: '분모는 최근 7일 task_claimed 이벤트 수입니다.' },
  completion: { measured: false, rate: null, done7d: 0, failed7d: 0, note: '최근 7일에 끝난 업무 중 done 비율입니다.' },
  retries: { tasksRetried7d: 0, retryCount7d: 0 },
  approvals: { waiting: 1, oldestWaitingSeconds: 600 },
  effects: { effectUnknownTasks: 0, preparedEffects: 0, note: '외부 효과가 확인되지 않은 업무는 재실행하지 않습니다.' },
  connections: { verified: 1, totalBindings: 2, windowHours: 168, note: '최근 7일 가용 관측' },
  events: { last24h: 10, errorsLast24h: 1, bySeverity: { debug: 0, info: 9, warning: 1, critical: 0 }, lastEventAt: '2026-12-11T11:59:00Z' },
  freeResources: {
    db: {
      observed: true,
      observedBytes: 104857600,
      observedAt: '2026-12-11T12:00:00Z',
      limitBytes: 524288000,
      limitSource: 'policy limit.db_free_bytes (기본 500MB)',
      ratio: 0.2,
      percent: 20,
      band: 'normal',
      thresholds: { normal: 0.5, tidyReview: 0.6, longTermRetention: 0.7, backupVerify: 0.8, protect: 0.9 },
    },
    providerQuota: { state: 'unconfirmed', note: 'Supabase 대시보드의 실제 사용량은 이 서버에서 조회할 수 없습니다.' },
    note: '용량은 서버가 측정한 DB 크기입니다.',
  },
  incidents: [],
  unobservable: ['AI 앱 내부에서 일어나는 행동은 서버에서 관측할 수 없습니다.'],
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('P6 /home briefing', () => {
  it('labels the briefing as SQL facts and hides a widget on request', async () => {
    setup({ v1_briefing: () => envelope(BRIEFING), v1_get_ops_summary: () => envelope(OPS) })
    const user = userEvent.setup()
    renderPage(<HomePage />)

    expect(screen.getByRole('heading', { level: 1, name: '오늘의 운영 상태' })).toBeInTheDocument()
    expect(await screen.findByText('SQL 집계 · AI 요약 아님')).toBeInTheDocument()
    expect(screen.getByText(/AI가 작성한 요약이 아닙니다/)).toBeInTheDocument()
    expect(screen.getByText('어제 실패')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '순서·숨김 바꾸기' }))
    await user.click(screen.getByRole('button', { name: '브리핑 숨기기' }))

    await waitFor(() => {
      expect(screen.queryByText('SQL 집계 · AI 요약 아님')).not.toBeInTheDocument()
    })
    const stored = JSON.parse(window.localStorage.getItem('aurora.preferences.v1') ?? '{}')
    expect(stored.widgets.find((widget: { id: string }) => widget.id === 'briefing').hidden).toBe(true)
  })
})

describe('P6 /chat', () => {
  it('shows a thread, sends a reply and keeps the button disabled until there is text', async () => {
    const client = setup({
      v1_list_threads: () =>
        envelope({
          threads: [
            {
              id: 'thread-1',
              title: '무료 혜택 조사',
              status: 'active',
              workspaceId: null,
              createdAt: '2026-12-11T09:00:00Z',
              messageCount: 1,
              lastMessageAt: '2026-12-11T09:00:00Z',
              lastMessage: '무료 혜택 조사해줘',
              openTasks: 1,
              rootTask: { id: 'task-1', title: '무료 혜택 조사', status: 'open' },
            },
          ],
          count: 1,
          total: 1,
          offset: 0,
          limit: 20,
          nextOffset: null,
        }),
      v1_list_thread_messages: () =>
        envelope({
          thread: { id: 'thread-1', title: '무료 혜택 조사', status: 'active', workspaceId: null, createdBy: null, createdAt: '2026-12-11T09:00:00Z' },
          messages: [
            {
              id: 'm-1',
              threadId: 'thread-1',
              taskId: 'task-1',
              kind: 'message',
              status: 'submitted',
              summary: '무료 혜택 조사해줘',
              text: '무료 혜택 조사해줘',
              revisionOf: null,
              authorEntityId: 'entity-admin',
              authorName: '이명박',
              createdAt: '2026-12-11T09:00:00Z',
            },
          ],
          count: 1,
        }),
      v1_send_message: () =>
        envelope(
          {
            message: { id: 'm-2' },
            thread: { id: 'thread-1' },
            threadId: 'thread-1',
          },
          { message: '메시지를 보냈습니다.' },
        ),
    })
    const user = userEvent.setup()
    renderPage(<ChatPage />)

    expect((await screen.findAllByText('무료 혜택 조사')).length).toBeGreaterThan(0)
    const send = screen.getByRole('button', { name: '보내기' })
    expect(send).toBeDisabled()

    await user.type(screen.getByLabelText(/답장/), '검증 담당을 지정해 주세요.')
    expect(send).toBeEnabled()
    await user.click(send)

    await waitFor(() => expect(client.rpc).toHaveBeenCalledWith('v1_send_message', expect.objectContaining({ p_text: '검증 담당을 지정해 주세요.' })))
    expect(await screen.findByText('메시지를 보냈습니다.')).toBeInTheDocument()
  })
})

describe('P6 /tasks', () => {
  it('shows a waiting predecessor and sends a review decision', async () => {
    const task = {
      id: 'task-1',
      title: '의존 업무',
      kind: 'EXECUTE',
      status: 'open',
      priority: 80,
      objective: '선행 뒤 실행',
      risk: 'LOW',
      verificationLevel: 1,
      verificationRound: 0,
      claimedBy: null,
      assignedTo: null,
      assignedAgentName: null,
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
      dependsOn: [{ id: 'task-0', title: '첫 업무', status: 'waiting_dependency' }],
      waitingOn: 1,
      claimable: false,
      version: 1,
      createdAt: '2026-12-11T09:00:00Z',
      updatedAt: '2026-12-11T09:00:00Z',
    }
    const client = setup({
      v1_list_tasks: () => envelope({ tasks: [task], count: 1, total: 1, offset: 0, limit: 25, nextOffset: null }),
      v1_review_task: () => envelope({ task: { ...task, status: 'done' }, decision: 'done', fromStatus: 'open', toStatus: 'done' }, { message: '검수를 반영했습니다.' }),
    })
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    expect(await screen.findByText('의존 업무')).toBeInTheDocument()
    expect(screen.getByText('선행 1건 대기')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '검수 적용' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_review_task', expect.objectContaining({ p_task_id: 'task-1', p_decision: 'done' })),
    )
  })
})

describe('P6 /goals', () => {
  it('shows an unmeasured goal as unmeasured and records a measurement', async () => {
    const goal = {
      id: 'goal-1',
      name: '주간 보고 자동화',
      status: 'active',
      workspaceId: 'ws-1',
      workspaceName: '운영',
      description: null,
      kpi: '자동 보고 건수',
      baseline: 2,
      target: 10,
      unit: '건',
      direction: 'increase',
      periodStart: null,
      periodEnd: null,
      ownerEntityId: null,
      ownerName: null,
      evidence: [],
      measurementCount: 0,
      latestMeasurement: null,
      progress: { measured: false, percent: null, ratio: null, status: 'unmeasured', note: '측정값이 없습니다.' },
      createdAt: '2026-12-11T09:00:00Z',
      updatedAt: '2026-12-11T09:00:00Z',
    }
    const client = setup({
      v1_list_workspaces_goals: () =>
        envelope({
          workspaces: [{ id: 'ws-1', name: '운영', handle: 'ops', status: 'active', description: null, createdAt: '2026-12-11T00:00:00Z', projectCount: 0, goalCount: 1 }],
          projects: [],
          goals: [goal],
          counts: { workspaces: 1, projects: 0, goals: 1 },
          permission: { create: 'admin', change: 'admin', note: '목표 변경은 관리자만 합니다.' },
        }),
      v1_record_goal_measurement: () =>
        envelope(
          {
            measurement: { id: 'm-1', goalId: 'goal-1', value: 5, measuredAt: '2026-12-11T12:00:00Z', note: null, evidence: [], recordedBy: 'entity-admin' },
            goal: { ...goal, measurementCount: 1, progress: { measured: true, percent: 37.5, ratio: 0.375, status: 'on_track', note: '기준선 2 → 목표 10' } },
          },
          { message: '측정값을 기록했습니다.' },
        ),
    })
    const user = userEvent.setup()
    renderPage(<GoalsPage />)

    expect((await screen.findAllByText('주간 보고 자동화')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('미측정').length).toBeGreaterThan(0)
    expect(screen.getByText(/측정값이 없어 진행률을 표시하지 않습니다/)).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText(/목표 \*/), 'goal-1')
    await user.type(screen.getByLabelText(/측정값/), '5')
    await user.click(screen.getByRole('button', { name: '측정 기록' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_record_goal_measurement', expect.objectContaining({ p_goal_id: 'goal-1', p_value: 5 })),
    )
  })
})

describe('P6 /notifications', () => {
  const SETTINGS = {
    quietStart: '22:00',
    quietEnd: '07:00',
    timezone: 'Asia/Seoul',
    criticalBypass: true,
    channels: { web: true, email: false, push: false },
    version: 1,
    updatedAt: '2026-12-11T00:00:00Z',
  }

  const NOTIFICATION = {
    id: 'n-1',
    fingerprint: 'approval:task-1',
    severity: 'critical',
    category: 'approval',
    title: '승인 대기 · 업무',
    summary: '승인 만료 2026-12-12 09:00',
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
    stillActive: true,
    meta: {},
  }

  it('acknowledges an alert and shows delivery as not connected', async () => {
    const client = setup({
      v1_list_notifications: () =>
        envelope({
          notifications: [NOTIFICATION],
          count: 1,
          total: 1,
          offset: 0,
          limit: 25,
          nextOffset: null,
          counts: { total: 1, unread: 1, acknowledged: 0, dismissed: 0, bySeverity: { critical: 1, important: 0, normal: 0, trend: 0, auto: 0 } },
          groups: [{ category: 'approval', count: 1, unread: 1 }],
          quiet: {
            start: '22:00',
            end: '07:00',
            timezone: 'Asia/Seoul',
            criticalBypass: true,
            inQuietHours: false,
            localTime: '12:00',
            suppressedCount: 0,
            note: '방해 금지 시간에도 웹 알림 센터에는 표시됩니다. 외부 전송은 연결되어 있지 않습니다.',
          },
          settings: SETTINGS,
          delivery: {
            webCenter: { state: 'active' },
            email: { state: 'not_connected' },
            push: { state: 'not_connected' },
          },
          syncedAt: '2026-12-11T12:00:00Z',
        }),
      v1_ack_notification: () =>
        envelope(
          { action: 'ack', notification: { id: 'n-1', state: 'acknowledged', ackedAt: '2026-12-11T12:00:00Z', snoozedUntil: null, occurrenceCount: 1 } },
          { message: '확인 처리했습니다.' },
        ),
    })
    const user = userEvent.setup()
    renderPage(<NotificationsPage />)

    expect(await screen.findByText('승인 대기 · 업무')).toBeInTheDocument()
    expect(screen.getAllByText('not_connected').length).toBeGreaterThan(0)
    expect(screen.getByText(/외부 전송은 연결되어 있지 않습니다/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_ack_notification', expect.objectContaining({ p_notification_id: 'n-1', p_action: 'ack' })),
    )
  })
})

describe('P6 /ops', () => {
  it('does not turn a missing denominator into 0%', async () => {
    setup({ v1_get_ops_summary: () => envelope(OPS) })
    renderPage(<OpsPage />)

    expect(await screen.findByText('통합 관제')).toBeInTheDocument()
    expect(screen.getAllByText('측정값 없음').length).toBeGreaterThan(0)
    expect(screen.getByText('정상 (50% 미만)')).toBeInTheDocument()
    expect(screen.getByText(/AI 앱 내부에서 일어나는 행동은 서버에서 관측할 수 없습니다/)).toBeInTheDocument()
  })
})

describe('P6 /approvals', () => {
  it('sends the payload hash with an approval decision', async () => {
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
      approvalExpiresAt: '2026-12-12T08:00:00Z',
    }
    const client = setup({
      v1_list_approvals: () => envelope({ approvals: [approval], count: 1 }),
      v1_list_events: () =>
        envelope({
          events: [
            {
              id: 'e-1',
              eventType: 'approval_granted',
              severity: 'info',
              actorEntityId: 'entity-admin',
              actorName: '이명박',
              targetType: 'task',
              targetId: 'task-approve',
              payload: { reason: '확인함' },
              occurredAt: '2026-12-11T09:00:00Z',
            },
          ],
          count: 1,
          limit: 60,
          note: 'append-only',
        }),
      v1_decide_approval: () =>
        envelope({ task: { ...approval, status: 'open' }, decision: 'approve', fromStatus: 'waiting_approval', toStatus: 'open' }, { message: '승인했습니다.' }),
    })
    const user = userEvent.setup()
    renderPage(<ApprovalsPage />)

    expect(await screen.findByText('결제 없는 게시')).toBeInTheDocument()
    expect(screen.getByText(/abcdef0123456789/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '승인' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_decide_approval',
        expect.objectContaining({ p_task_id: 'task-approve', p_decision: 'approve', p_payload_hash: 'abcdef0123456789abcdef0123456789' }),
      ),
    )
  })
})

describe('P6 /reports', () => {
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

  it('opens a report and enables export only with the full body', async () => {
    setup({
      v1_list_reports: () => envelope({ reports: [REPORT], count: 1, total: 1, offset: 0, limit: 20, nextOffset: null, filters: {} }),
      v1_get_report: () =>
        envelope({
          report: { ...REPORT, body: { text: '본문 전체' }, evidence: [{ source_url: 'https://example.org/a' }] },
          taskDetail: {
            ...REPORT.task,
            objective: null,
            verificationLevelLabel: '독립 검증',
          },
          revisions: [],
          answers: null,
        }),
    })
    const user = userEvent.setup()
    renderPage(<ReportsPage />)

    const jsonButton = screen.getByRole('button', { name: 'JSON 내보내기' })
    expect(jsonButton).toBeDisabled()
    await user.click(await screen.findByRole('button', { name: /공식 공고 확인/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'JSON 내보내기' })).toBeEnabled())
    expect(screen.getAllByText(/본문 전체/).length).toBeGreaterThan(0)
    expect(screen.getByText('공식 공고')).toBeInTheDocument()
  })
})

describe('P6 /settings', () => {
  it('applies an explicit theme and stops the system with a reason', async () => {
    const client = setup({
      v1_get_settings: () =>
        envelope({
          entity: { id: 'entity-admin', name: '이명박', handle: 'admin', role: 'admin', status: 'active' },
          policies: [
            { policyKey: 'limit.task_retry_attempts', kind: 'limit', state: 'active', version: 2, data: { max: 3 }, approvedBy: null, expiresAt: null, createdAt: '2026-12-11T00:00:00Z' },
          ],
          emergencyStop: null,
          notifications: {
            quietStart: '22:00',
            quietEnd: '07:00',
            timezone: 'Asia/Seoul',
            criticalBypass: true,
            channels: { web: true, email: false, push: false },
            version: 1,
            updatedAt: '2026-12-11T00:00:00Z',
          },
          delivery: { webCenter: { state: 'active' }, email: { state: 'not_connected' }, push: { state: 'not_connected' } },
          freeResource: { observed: true, observedBytes: 104857600, limitBytes: 524288000, percent: 20, band: 'normal' },
          securityNotes: ['비밀키는 브라우저에 두지 않습니다.'],
        }),
      v1_emergency_stop: () =>
        envelope({ stop: { scope: 'global', targetId: null, reason: '점검', version: 1, active: true } }, { message: '긴급 정지를 켰습니다.' }),
    })
    const user = userEvent.setup()
    renderPage(<SettingsPage />)

    expect(await screen.findByText('limit.task_retry_attempts')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /다크/ }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

    await user.type(screen.getByLabelText(/사유/), '점검')
    await user.click(screen.getByRole('button', { name: '긴급 정지 실행' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_emergency_stop', expect.objectContaining({ p_scope: 'global', p_reason: '점검' })),
    )
  })
})

describe('P6 remaining menus', () => {
  it('renders workspaces, agents, collaboration and development with real data', async () => {
    setup({
      v1_list_workspaces_goals: () =>
        envelope({
          workspaces: [{ id: 'ws-1', name: '운영', handle: 'ops', status: 'active', description: null, createdAt: '2026-12-11T00:00:00Z', projectCount: 1, goalCount: 0 }],
          projects: [{ id: 'p-1', name: '수원', handle: null, status: 'active', workspaceId: 'ws-1', workspaceName: '운영', description: null, goalCount: 0, createdAt: '2026-12-11T00:00:00Z' }],
          goals: [],
          counts: { workspaces: 1, projects: 1, goals: 0 },
          permission: { create: 'admin', change: 'admin', note: '관리자만 변경합니다.' },
        }),
      v1_list_agents: () =>
        envelope({ agents: [{ id: 'agent-1', name: 'Agent One', handle: 'agent1', kind: 'agent', status: 'active' }], count: 1 }),
      v1_get_agent_detail: () =>
        envelope({
          agent: {
            id: 'agent-1',
            name: 'Agent One',
            handle: 'agent1',
            status: 'active',
            role: 'agent',
            meta: {},
            capabilities: ['read_public'],
            primaryTasks: ['조사'],
            secondaryTasks: ['정리'],
            instructions: null,
            createdAt: '2026-12-11T00:00:00Z',
          },
          bindings: [],
          recentTasks: [],
          evaluations: [],
          memory: { total: 0, active: 0, disputed: 0 },
          permission: {},
        }),
      v1_list_threads: () =>
        envelope({ threads: [{ id: 'th-1', title: '협업 스레드', status: 'active', workspaceId: null, createdAt: '2026-12-11T00:00:00Z', messageCount: 1, lastMessageAt: '2026-12-11T09:00:00Z', lastMessage: '확인', openTasks: 0, rootTask: null }], count: 1, total: 1, offset: 0, limit: 50, nextOffset: null }),
      v1_list_thread_messages: () =>
        envelope({
          thread: { id: 'th-1', title: '협업 스레드', status: 'active', workspaceId: null, createdBy: null, createdAt: '2026-12-11T00:00:00Z' },
          messages: [
            { id: 'm-1', threadId: 'th-1', taskId: null, kind: 'correction', status: 'submitted', summary: '정정', text: '숫자를 정정합니다.', revisionOf: null, authorEntityId: 'a', authorName: 'Agent One', createdAt: '2026-12-11T09:00:00Z' },
          ],
          count: 1,
        }),
      v1_list_tasks: () => envelope({ tasks: [], count: 0, total: 0, offset: 0, limit: 50, nextOffset: null }),
      v1_list_reports: () => envelope({ reports: [], count: 0, total: 0, offset: 0, limit: 20, nextOffset: null, filters: {} }),
    })

    const workspaces = renderPage(<WorkspacesPage />)
    expect((await screen.findAllByText('운영')).length).toBeGreaterThan(0)
    expect(screen.getByText('수원')).toBeInTheDocument()
    workspaces.unmount()

    const agents = renderPage(<AgentsPage />)
    expect(await screen.findByText('Agent One')).toBeInTheDocument()
    expect(await screen.findByText('read_public')).toBeInTheDocument()
    agents.unmount()

    const collaboration = renderPage(<CollaborationPage />)
    expect((await screen.findAllByText('협업 스레드')).length).toBeGreaterThan(0)
    expect(await screen.findByText('숫자를 정정합니다.')).toBeInTheDocument()
    collaboration.unmount()

    renderPage(<DevelopmentPage />)
    expect(screen.getByRole('heading', { level: 1, name: '개발·배포' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'GitHub PR 목록' })).toHaveAttribute('href', 'https://github.com/bredcode/aurora/pulls')
  })
})
