/**
 * UNIT / MOCK — the P6 admin menus against a mocked Supabase client.
 *
 * These tests check the parts a user can see without a database: the briefing
 * says it is SQL facts and not an AI summary, an unmeasured goal is not 0%, a
 * refused rate is not 0%, an alert acknowledgement calls the right RPC, and every
 * screen renders a heading with a real identity gate. They are UNIT (MOCK), not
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

function renderPage(ui: React.ReactElement, path = '/') {
  return render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>)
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


/** Nothing waits and nothing runs: the smallest true answer of `v1_home_overview`. */
const HOME = {
  attention: [],
  counts: { total: 0, approvals: 0, agent_requests: 0, checks: 0, problems: 0, active: 0, waiting: 0, resultsToday: 0, unreadNotifications: 0 },
  results: [],
  active: [],
  agents: [],
  emergencyStop: null,
  generatedAt: '2026-12-11T12:00:00Z',
}

const BUDGET = {
  observedAt: '2026-12-11T12:00:00Z',
  db: {
    observed: true,
    observedBytes: 104857600,
    limitBytes: 524288000,
    limitSource: 'policy limit.db_free_bytes (기본 500MB, Supabase Free 2026-12-11 확인)',
    ratio: 0.2,
    percent: 20,
    stage: 'normal',
    stages: ['normal', 'review_cleanup', 'archive_start', 'backup_cleanup', 'protect_mode', 'over_limit'],
    thresholds: { normal: 0.5, reviewCleanup: 0.6, archiveStart: 0.7, backupCleanup: 0.8, protectMode: 0.9, overLimit: 1.0 },
  },
  protectMode: {
    active: false,
    source: 'none',
    stage: 'normal',
    observed: true,
    ratio: 0.2,
    percent: 20,
    manual: { active: false, reason: null, actorName: null, updatedAt: null, version: 1 },
    gated: ['task.create', 'autonomy'],
    note: '정상 범위입니다. 비율이 90%에 닿으면 자동으로 보호 모드가 켜집니다.',
  },
  gates: [
    { category: 'task.create', label: '신규 업무 생성', state: 'open', allowed: true, enforcedBy: 'v1_create_smoke_task', note: '보호 모드에서는 거절되고 감사 이벤트가 남습니다.' },
    { category: 'autonomy', label: '자율 PLAN 전개', state: 'open', allowed: true, enforcedBy: 'v1_submit_plan', note: '보호 모드에서는 새 하위 업무를 만들지 않습니다.' },
    { category: 'review-and-backup', label: '검수·긴급 정지·백업·정리', state: 'open', allowed: true, enforcedBy: 'none', note: '보호 모드에서도 막지 않습니다.' },
  ],
  providerQuotas: [
    { name: 'database', state: 'observed', observedBytes: 104857600, limitBytes: 524288000 },
    { name: 'egress', state: 'unconfirmed', note: 'Supabase 대시보드 확인 전에는 값을 만들지 않습니다.' },
  ],
  backup: {
    total: 1,
    unverified: 0,
    failed: 0,
    restoreTested: 1,
    latestManifestId: 'backup-1',
    latestExportAt: '2026-12-11T11:00:00Z',
    latestState: 'verified',
    verifiedManifestId: 'backup-1',
    verifiedExportAt: '2026-12-11T11:00:00Z',
    verifiedAt: '2026-12-11T11:10:00Z',
    verifiedRestoreTested: true,
    nextDailyDueAt: '2026-12-12T11:00:00Z',
    state: 'verified_present',
    note: '검증·복원 시험된 백업이 있습니다.',
  },
  retention: {
    reportRetentionDays: 90,
    allowed: true,
    requiresVerifiedBackup: true,
    note: '정리는 기본이 미리보기입니다.',
  },
  nextSteps: ['정상 범위입니다. 주간 전체 백업만 유지하세요.'],
  unobservable: ['Supabase egress·Storage·Edge 호출·CI·호스팅 사용량은 이 서버에서 조회할 수 없습니다.'],
}

const BACKUPS = {
  manifests: [
    {
      id: 'backup-1',
      backupKind: 'incremental',
      storage: 'user_pc',
      fileName: 'aurora-backup-20261211T1100.aur',
      sizeBytes: 2048,
      schemaVersion: '20261211235000_p7_quota_retention_backup',
      exportAt: '2026-12-11T11:00:00Z',
      checksumSha256: 'e'.repeat(64),
      encryption: 'aes-256-gcm',
      keyReference: 'AURORA_BACKUP_PASSPHRASE',
      tableCounts: { 'app_private.tasks': 3 },
      verificationState: 'verified',
      verifiedAt: '2026-12-11T11:10:00Z',
      verifiedBy: 'entity-admin',
      restoreTested: true,
      restoreTestedAt: '2026-12-11T11:20:00Z',
      note: null,
      createdAt: '2026-12-11T11:00:00Z',
    },
  ],
  count: 1,
  total: 1,
  limit: 10,
  status: BUDGET.backup,
  note: '자동 백업 실행 주체가 없으면 이 목록은 수동 기록입니다.',
}

const GATES = {
  gates: [
    {
      id: 'gate-1',
      gateType: 'ci',
      status: 'passed',
      prNumber: 8,
      commitSha: 'abc1234',
      branch: 'feat/p7-quota-backup-release',
      environment: 'ci',
      summary: 'lint·typecheck·test·build 통과',
      evidence: [{ url: 'https://github.com/bredcode/aurora/pull/8' }],
      recordedBy: 'entity-admin',
      recordedAt: '2026-12-11T12:00:00Z',
    },
  ],
  count: 1,
  total: 1,
  limit: 25,
  lastPassedDeployAt: null,
  lastPassedDeployCommit: null,
  lastPassedRollbackAt: null,
  rollbackAfterLastDeploy: null,
  note: 'GitHub Actions 실행 로그가 원본입니다.',
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('P6 /home briefing', () => {
  it('reads the numbers only when opened, says no AI wrote them, and hides a widget on request', async () => {
    const client = setup({
      v1_home_overview: () => envelope(HOME),
      v1_briefing: () => envelope(BRIEFING),
      v1_get_ops_summary: () => envelope(OPS),
    })
    const user = userEvent.setup()
    renderPage(<HomePage />)

    expect(await screen.findByRole('heading', { level: 1, name: '할 일이 없습니다' })).toBeInTheDocument()
    expect(client.rpc.mock.calls.map((call) => call[0])).not.toContain('v1_briefing')

    await user.click(screen.getByText('어제 요약과 숫자'))
    expect(await screen.findByText('어제 실패')).toBeInTheDocument()
    expect(screen.getByText(/AI가 쓴 요약이 아닙니다/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '어제 요약' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '순서·숨김 바꾸기' }))
    await user.click(screen.getByRole('button', { name: '어제 요약 숨기기' }))

    await waitFor(() => {
      expect(screen.queryByRole('region', { name: '어제 요약' })).not.toBeInTheDocument()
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
      v1_submit_user_input: () => envelope({ thread: { id: 'thread-1' }, task: { id: 'followup-1' } }, { message: '새 기획 접수' }),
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
    // A job is a different way to send, chosen before writing; one send button each.
    await user.click(screen.getByRole('button', { name: '일 시키기' }))
    await user.type(screen.getByLabelText('시킬 일'), '새로운 조사 요청')
    await user.click(screen.getByRole('button', { name: '업무로 보내기' }))
    await waitFor(() => expect(client.rpc).toHaveBeenCalledWith('v1_submit_user_input', expect.objectContaining({ p_thread_id: 'thread-1', p_text: '새로운 조사 요청' })))
    expect(await screen.findByText('새 기획 접수')).toBeInTheDocument()
  })
})

describe('P6 /tasks', () => {
  it('names the waiting predecessor and completes a delivered result', async () => {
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
    const delivered = { ...task, id: 'task-2', title: '도착한 업무', status: 'submitted', dependsOn: [], waitingOn: 0 }
    const client = setup({
      v1_list_tasks: () => envelope({ tasks: [task, delivered], count: 2, total: 2, offset: 0, limit: 25, nextOffset: null }),
      v1_review_task: () => envelope({ task: { ...delivered, status: 'done' }, decision: 'done', fromStatus: 'submitted', toStatus: 'done' }, { message: '검수를 반영했습니다.' }),
    })
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    expect(await screen.findByText('의존 업무')).toBeInTheDocument()
    expect(screen.getByText('앞 업무 1건 기다림')).toBeInTheDocument()
    // The list is a summary row; the whole task is one tap in. A task that has not
    // started offers no completion: the server would refuse it.
    await user.click(screen.getByRole('button', { name: /의존 업무/ }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('먼저 끝나야 할 업무')).toBeInTheDocument()
    expect(within(sheet).getByRole('link', { name: '첫 업무' })).toHaveAttribute('href', '/tasks?query=task-0&open=task-0')
    expect(within(sheet).queryByRole('button', { name: '확인했음 · 완료' })).toBeNull()

    await user.click(screen.getByRole('button', { name: /도착한 업무/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '확인했음 · 완료' }))

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_review_task', expect.objectContaining({ p_task_id: 'task-2', p_decision: 'done' })),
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
    // The unmeasured state is stated inside the goal's detail, not faked as 0%.
    await user.click(screen.getByRole('button', { name: /주간 보고 자동화/ }))
    expect(await screen.findByText(/측정값이 없어 진행률을 표시하지 않습니다/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '진행률 미측정' })).toBeInTheDocument()

    // Recording happens in the goal that is open, so there is no goal to pick again.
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
    expect(screen.getByText(/이메일과 휴대폰 푸시는 아직 연결되지 않았습니다/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /승인 대기 · 업무/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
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

    expect(await screen.findByText('지금 문제가 없습니다')).toBeInTheDocument()
    expect(screen.getAllByText('측정값 없음').length).toBeGreaterThan(0)
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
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
      // Far future: an expired fixture would disable the button and this test
      // would fail after that date, whatever the code does.
      approvalExpiresAt: '2099-12-31T00:00:00Z',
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
    await user.click(screen.getByRole('button', { name: /결제 없는 게시/ }))
    expect(await screen.findByText(/abcdef0123456789/)).toBeInTheDocument()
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

    // The row says which task it answers and what came out of it.
    const row = await screen.findByRole('button', { name: /공고 확인/ })
    expect(within(row).getByText('공식 공고 확인')).toBeInTheDocument()
    // There is nothing to export until one report with its full body is open.
    expect(screen.queryByRole('button', { name: 'JSON 내보내기' })).toBeNull()
    await user.click(row)
    expect(await screen.findByRole('button', { name: 'JSON 내보내기' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Markdown 내보내기' })).toBeEnabled()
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

    await user.click(await screen.findByText('운영 규칙 1개'))
    expect(await screen.findByText('limit.task_retry_attempts')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /다크/ }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

    await user.type(screen.getByLabelText(/사유/), '점검')
    await user.click(screen.getByRole('button', { name: '긴급 정지 실행' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_emergency_stop', expect.objectContaining({ p_scope: 'global', p_reason: '점검' })),
    )
  })

  it('shows the server-provided recent access time with its source, or 없음 when there is no record', async () => {
    setup({
      v1_list_agents: () =>
        envelope({
          agents: [
            {
              id: 'agent-1',
              name: 'Agent One',
              handle: 'agent1',
              kind: 'agent',
              status: 'active',
              lastSeenAt: '2026-12-13T02:21:00Z',
              lastSeenSource: 'heartbeat',
              lastSeenRestricted: false,
            },
            {
              id: 'agent-2',
              name: 'Agent Two',
              handle: 'agent2',
              kind: 'agent',
              status: 'active',
              lastSeenAt: null,
              lastSeenSource: null,
              lastSeenRestricted: false,
            },
          ],
          count: 2,
          lastSeenSources: { heartbeat: 'v1_heartbeat로 임대를 연장한 시각 (진행 중인 작업의 증거)' },
        }),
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
            lastSeenAt: '2026-12-13T02:21:00Z',
            lastSeenSource: 'heartbeat',
            lastSeenRestricted: false,
          },
          bindings: [],
          recentTasks: [],
          evaluations: [],
          memory: { total: 0, active: 0, disputed: 0 },
          lastSeenSources: { heartbeat: 'v1_heartbeat로 임대를 연장한 시각 (진행 중인 작업의 증거)' },
          permission: {},
        }),
    })

    renderPage(<AgentsPage />)

    // A record is shown with its source, never as a bare "active".
    expect(await screen.findByText(/^최근 접속 .+ \(작업 중 신호\)$/)).toBeInTheDocument()
    // No record is "없음", not an invented time.
    expect(screen.getByText('접속 기록 없음')).toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('button', { name: /Agent One/ }))
    // The detail view explains which record the time came from.
    expect(
      await screen.findByText('v1_heartbeat로 임대를 연장한 시각 (진행 중인 작업의 증거)'),
    ).toBeInTheDocument()
  })
})

describe('P6 remaining menus', () => {
  it('renders workspaces, agents, collaboration and development with real data', async () => {    setup({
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
    await userEvent.setup().click(screen.getByRole('button', { name: /Agent One/ }))
    expect(await screen.findByText('read_public')).toBeInTheDocument()
    agents.unmount()

    const collaboration = renderPage(<CollaborationPage />)
    expect((await screen.findAllByText('협업 스레드')).length).toBeGreaterThan(0)
    await userEvent.setup().click(screen.getByRole('button', { name: /협업 스레드/ }))
    expect(await screen.findByText('숫자를 정정합니다.')).toBeInTheDocument()
    collaboration.unmount()

    renderPage(<DevelopmentPage />)
    expect(screen.getByRole('heading', { level: 1, name: '개발·배포' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'GitHub PR 목록' })).toHaveAttribute('href', 'https://github.com/bredcode/aurora/pulls')
  })
})

// ---------------------------------------------------------------------------
// P7 — protect mode, backup records and release gates (T19·T20·T25)
// ---------------------------------------------------------------------------
describe('P7 /ops budget and protect mode', () => {
  it('requires a reason before the server may be asked to protect', async () => {
    const client = setup({
      v1_get_ops_summary: () => envelope(OPS),
      v1_get_resource_budget: () => envelope(BUDGET),
      v1_list_backup_manifests: () => envelope(BACKUPS),
      v1_set_protect_mode: () => envelope({ protectMode: { ...BUDGET.protectMode, active: true, source: 'manual' } }),
    })
    const user = userEvent.setup()
    renderPage(<OpsPage />, '/ops?view=capacity')

    expect(await screen.findByText('무료 용량·보호 모드')).toBeInTheDocument()
    // The card title is on screen before the budget arrives; the button is not.
    const on = await screen.findByRole('button', { name: '보호 모드 켜기' })
    expect(on).toBeDisabled()
    expect(screen.getByText(/이유를 적기 전에는 서버가 거절하므로/)).toBeInTheDocument()

    await user.type(screen.getByLabelText(/보호 모드를 켜는 이유/), '무료 500MB의 85% 도달')
    expect(on).toBeEnabled()
    await user.click(on)

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_set_protect_mode',
        expect.objectContaining({ p_active: true, p_reason: '무료 500MB의 85% 도달' }),
      ),
    )
  })

  it('shows the gate table and keeps the verification button closed until a real checksum is typed', async () => {
    setup({
      v1_get_ops_summary: () => envelope(OPS),
      v1_get_resource_budget: () => envelope(BUDGET),
      v1_list_backup_manifests: () => envelope(BACKUPS),
    })
    const user = userEvent.setup()
    renderPage(<OpsPage />, '/ops?view=capacity')

    expect(await screen.findByText('보호 모드가 막는 일')).toBeInTheDocument()
    expect(screen.getByText('신규 업무 생성', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('자율 PLAN 전개', { selector: 'strong' })).toBeInTheDocument()

    // Backups are their own view; the address keeps it, so the phone's back works.
    await user.click(screen.getByRole('button', { name: '백업' }))
    await user.click(await screen.findByRole('button', { name: '검증 기록' }))
    const confirm = screen.getByRole('button', { name: '체크섬 일치 · 검증됨으로 기록' })
    expect(confirm).toBeDisabled()
    await user.type(screen.getByLabelText(/파일에서 다시 계산한 SHA-256/), 'a'.repeat(64))
    expect(confirm).toBeEnabled()
  })

  it('previews retention and only then enables apply, with a verified restore-tested backup present', async () => {
    const client = setup({
      v1_get_ops_summary: () => envelope(OPS),
      v1_get_resource_budget: () => envelope(BUDGET),
      v1_list_backup_manifests: () => envelope(BACKUPS),
      v1_apply_retention_policy: () =>
        envelope({
          mode: 'dry_run',
          retentionDays: 90,
          cutoff: '2026-09-12T00:00:00Z',
          candidates: { total: 2, byKind: { result: 1, message: 1 }, oldestAt: '2026-08-01T00:00:00Z' },
          deleted: 0,
          protected: { auditEvents: 32, verificationReports: 1, citedByMemory: 1, liveWork: 1, waitingApproval: 0 },
          backup: BUDGET.backup,
          note: '미리보기입니다. 아무 행도 지우지 않았습니다.',
        }),
    })
    const user = userEvent.setup()
    renderPage(<OpsPage />, '/ops?view=backup')

    const apply = await screen.findByRole('button', { name: '정리 적용' })
    expect(apply).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '정리 후보 미리보기' }))
    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith('v1_apply_retention_policy', expect.objectContaining({ p_apply: false })),
    )
    await waitFor(() => expect(screen.getAllByText(/후보 2건/).length).toBeGreaterThan(0))
    expect(screen.getByText(/감사 32/)).toBeInTheDocument()
    expect(apply).toBeEnabled()
  })
})

describe('P7 /development release gates', () => {
  it('lists the recorded gates and records a PR gate with its number', async () => {
    const client = setup({
      v1_list_reports: () => envelope({ reports: [], total: 0, count: 0, limit: 20, offset: 0, nextOffset: null }),
      v1_list_tasks: () => envelope({ tasks: [], total: 0, count: 0, limit: 20, offset: 0, nextOffset: null }),
      v1_list_release_gates: () => envelope(GATES),
      v1_record_release_gate: () =>
        envelope({ gate: { ...GATES.gates[0], id: 'gate-2', gateType: 'pr', summary: 'P7 PR 생성' } }),
    })
    const user = userEvent.setup()
    renderPage(<DevelopmentPage />)

    expect(await screen.findByRole('heading', { name: '배포 기록' })).toBeInTheDocument()
    expect(await screen.findByText('lint·typecheck·test·build 통과')).toBeInTheDocument()
    expect(screen.getByText('아직 배포 기록이 없습니다.')).toBeInTheDocument()

    // Nothing is filled in: a stale PR number would be recorded as a fact.
    expect(screen.getByLabelText(/^PR 번호/)).toHaveValue(null)
    const save = screen.getByRole('button', { name: '기록 저장' })
    await user.selectOptions(screen.getByLabelText(/^종류$/), 'pr')
    await user.type(screen.getByLabelText(/^요약/), 'P7 PR 생성')
    await user.type(screen.getByLabelText(/^커밋/), 'abc1234')
    expect(save).toBeDisabled()
    await user.type(screen.getByLabelText(/^PR 번호/), '80')
    await user.click(save)

    await waitFor(() =>
      expect(client.rpc).toHaveBeenCalledWith(
        'v1_record_release_gate',
        expect.objectContaining({ p_gate_type: 'pr', p_pr_number: 80, p_commit_sha: 'abc1234' }),
      ),
    )
  })
})

// ---------------------------------------------------------------------------
// A15 — agent 역할의 읽기 전용 화면 (/tasks · /reports · /chat)
//   목록·원본은 보이고, 검수·취소·답장 같은 쓰기 조작은 화면에 내지 않는다.
//   관리자 전용 화면(/approvals 등)은 agent 에게 계속 닫혀 있다.
// ---------------------------------------------------------------------------
describe('A15 agent read-only screens', () => {
  const TASK = {
    id: 'task-a15',
    title: '인계 업무',
    kind: 'EXECUTE',
    status: 'open',
    priority: 70,
    objective: '인계 내역 확인',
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
    dependsOn: [],
    waitingOn: 0,
    claimable: true,
    version: 1,
    createdAt: '2026-12-11T09:00:00Z',
    updatedAt: '2026-12-11T09:00:00Z',
  }

  it('lets an agent read /tasks and hides review and cancel', async () => {
    setup(
      {
        v1_list_tasks: () => envelope({ tasks: [TASK], count: 1, total: 1, offset: 0, limit: 25, nextOffset: null }),
      },
      'agent',
    )
    const user = userEvent.setup()
    renderPage(<TasksPage />)

    expect(await screen.findByText('인계 업무')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /인계 업무/ }))
    const sheet = await screen.findByRole('dialog')
    // An administrator gets 업무 취소 for the same open task.
    expect(within(sheet).queryByRole('button', { name: /완료|취소|다시 시키기|다시 열기/ })).toBeNull()
    expect(within(sheet).getByText(/읽기 전용입니다/)).toBeInTheDocument()
  })

  it('lets an agent read /reports', async () => {
    setup(
      {
        v1_list_reports: () =>
          envelope({
            reports: [
              {
                id: 'r-a15',
                kind: 'result',
                status: 'submitted',
                summary: '인계 결과 보고서',
                authorEntityId: 'entity-agent',
                authorName: 'Agent One',
                taskId: null,
                threadId: null,
                revisionOf: null,
                createdAt: '2026-12-11T09:00:00Z',
                updatedAt: '2026-12-11T09:00:00Z',
                task: null,
                evidenceCount: 0,
                sources: [],
                bodyPreview: '본문 앞부분',
                metadata: {},
              },
            ],
            count: 1,
            total: 1,
            offset: 0,
            limit: 20,
            nextOffset: null,
            filters: {},
          }),
      },
      'agent',
    )
    renderPage(<ReportsPage />)

    expect(await screen.findByRole('button', { name: /인계 결과 보고서/ })).toBeInTheDocument()
  })

  it('lets an agent read /chat but not the composer', async () => {
    setup(
      {
        v1_list_threads: () =>
          envelope({
            threads: [
              {
                id: 'th-a15',
                title: '인계 스레드',
                status: 'active',
                workspaceId: null,
                createdAt: '2026-12-11T09:00:00Z',
                messageCount: 1,
                lastMessageAt: '2026-12-11T09:00:00Z',
                lastMessage: '인계 내역',
                openTasks: 1,
                rootTask: null,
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
            thread: { id: 'th-a15', title: '인계 스레드', status: 'active', workspaceId: null, createdBy: null, createdAt: '2026-12-11T09:00:00Z' },
            messages: [
              {
                id: 'm-a15',
                threadId: 'th-a15',
                taskId: null,
                kind: 'message',
                status: 'submitted',
                summary: '인계',
                text: '인계 내역입니다.',
                revisionOf: null,
                authorEntityId: 'entity-agent',
                authorName: 'Agent One',
                createdAt: '2026-12-11T09:00:00Z',
              },
            ],
            count: 1,
          }),
      },
      'agent',
    )
    renderPage(<ChatPage />)

    expect((await screen.findAllByText('인계 스레드')).length).toBeGreaterThan(0)
    expect(screen.queryByLabelText(/답장/)).toBeNull()
    expect(screen.getByText(/답장·새 업무 요청은 관리자만/)).toBeInTheDocument()
  })

  it('shows a read-only notice instead of a FORBIDDEN error when an agent opens a thread it cannot read', async () => {
    setup(
      {
        v1_list_threads: () =>
          envelope({
            threads: [
              {
                id: 'th-locked',
                title: '관계 없는 스레드',
                status: 'active',
                workspaceId: null,
                createdAt: '2026-12-11T09:00:00Z',
                messageCount: 1,
                lastMessageAt: '2026-12-11T09:00:00Z',
                lastMessage: '목록에 남은 요약',
                openTasks: 0,
                rootTask: null,
              },
            ],
            count: 1,
            total: 1,
            offset: 0,
            limit: 20,
            nextOffset: null,
          }),
        v1_list_thread_messages: () => ({
          ok: false,
          code: 'FORBIDDEN',
          message: '이 대화를 읽을 권한이 없습니다.',
          data: null,
          requestId: 'req-2',
        }),
      },
      'agent',
    )
    renderPage(<ChatPage />)

    expect(await screen.findByText(/본문은 대화 관계자와 관리자만/)).toBeInTheDocument()
    expect(screen.queryByText('FORBIDDEN')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps an admin-only screen closed to an agent', async () => {
    setup({}, 'agent')
    renderPage(<ApprovalsPage />)

    expect(await screen.findByText(/이 화면은 관리자만 볼 수 있습니다/)).toBeInTheDocument()
  })
})

