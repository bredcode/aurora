import {
  auroraApi,
  type ApiEnvelope,
  type AttentionItem,
  type HomeOverviewData,
  type RpcClient,
} from './auroraApi'

const PROBLEM_CATEGORIES = ['failure', 'blocked', 'effect_unknown', 'system', 'quota']

/**
 * Loads the home overview. The static site can be deployed before the database
 * update that adds `v1_home_overview` (A45); until then the same shape is put
 * together from the older calls so the home never goes blank in between.
 */
export async function loadHomeOverview(client: RpcClient): Promise<ApiEnvelope<HomeOverviewData>> {
  const answer = await auroraApi.getHomeOverview(client)
  if (answer.ok || answer.code !== 'SCHEMA_NOT_DEPLOYED') return answer
  return composeFromOlderCalls(client, answer)
}

async function composeFromOlderCalls(
  client: RpcClient,
  missing: ApiEnvelope<HomeOverviewData>,
): Promise<ApiEnvelope<HomeOverviewData>> {
  const [approvals, alerts, reports, active, waiting, agents] = await Promise.all([
    auroraApi.listApprovals(client, 20),
    auroraApi.listNotifications(client, { state: 'unread', limit: 50 }),
    auroraApi.listReports(client, { kind: 'result', limit: 10 }),
    auroraApi.listAdminTasks(client, { status: 'claimed', limit: 10 }),
    auroraApi.listAdminTasks(client, { status: 'open', limit: 1 }),
    auroraApi.listAgents(client, 50),
  ])
  // Nothing answered: say what the server said instead of showing an empty home.
  if (!approvals.ok && !alerts.ok) return missing

  const now = Date.now()
  const approvalItems: AttentionItem[] = (approvals.data?.approvals ?? []).map((task) => ({
    kind: 'approval',
    id: task.id,
    taskId: task.id,
    title: task.title,
    detail: task.latestSummary,
    severity: task.risk === 'HIGH' ? 'critical' : 'important',
    at: task.approvalRequestedAt ?? null,
    expiresAt: task.approvalExpiresAt ?? null,
    expired: task.approvalExpiresAt ? new Date(task.approvalExpiresAt).getTime() <= now : false,
    agentName: null,
    actionType: null,
    failureCode: null,
  }))
  const problems: AttentionItem[] = (alerts.data?.notifications ?? [])
    .filter((alert) => PROBLEM_CATEGORIES.includes(alert.category) && alert.stillActive && !alert.snoozed)
    .map((alert) => ({
      kind: 'problem',
      id: alert.id,
      taskId: alert.taskId,
      title: alert.taskTitle ?? alert.title,
      detail: alert.summary,
      severity: alert.severity,
      at: alert.lastSeenAt,
      expiresAt: null,
      expired: false,
      agentName: null,
      actionType: alert.category,
      failureCode: null,
    }))
  const attention = [...approvalItems, ...problems]

  return {
    ok: true,
    code: 'OK',
    message: '',
    requestId: null,
    data: {
      attention,
      counts: {
        total: attention.length,
        approvals: approvalItems.length,
        agent_requests: 0,
        checks: 0,
        problems: problems.length,
        active: active.data?.total ?? 0,
        waiting: waiting.data?.total ?? 0,
        resultsToday: 0,
        unreadNotifications: alerts.data?.counts.unread ?? 0,
      },
      results: (reports.data?.reports ?? []).map((report) => ({
        reportId: report.id,
        taskId: report.taskId,
        title: report.task?.title ?? report.summary.slice(0, 80),
        summary: report.summary,
        agentName: report.authorName,
        taskStatus: report.task?.status ?? null,
        verified: report.status === 'verified',
        createdAt: report.createdAt,
      })),
      active: (active.data?.tasks ?? []).map((task) => ({
        taskId: task.id,
        title: task.title,
        kind: task.kind,
        agentName: task.claimedAgentName,
        startedAt: null,
        lastHeartbeatAt: task.lastHeartbeatAt,
        progressNote: null,
      })),
      agents: (agents.data?.agents ?? []).map((agent) => ({
        id: agent.id,
        name: agent.name,
        handle: agent.handle,
        lastSeenAt: agent.lastSeenAt ?? null,
        working: false,
      })),
      emergencyStop: null,
      generatedAt: new Date(now).toISOString(),
    },
  }
}
