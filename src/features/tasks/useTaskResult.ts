import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type ReportDetailData } from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'

/**
 * The newest result of one task with its full body. The list row only carries a
 * status; what a person opens a task for is what came out of it (A45).
 */
export function useTaskResult(client: SupabaseClient | null, taskId: string, version: number) {
  return useEnvelope<ReportDetailData | null>(client, `task-result:${taskId}:${version}`, async () => {
    const list = await auroraApi.listReports(client!, { taskId, kind: 'result', limit: 1 })
    const newest = list.data?.reports[0]
    if (!list.ok || !newest) return { ...list, data: null } as ApiEnvelope<ReportDetailData | null>
    return auroraApi.getReport(client!, newest.id)
  })
}
