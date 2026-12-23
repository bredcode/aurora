import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type ReportDetailData } from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'

/**
 * The newest result of one task with its full body. The list row only carries a
 * status; what a person opens a task for is what came out of it (A45). An approval
 * names the exact report it is bound to, so that one is read instead of the newest.
 *
 * The previous answer stays on screen while the next one loads, or when it fails to.
 * `stale` says so: a decision must not be taken from it.
 */
export function useTaskResult(client: SupabaseClient | null, taskId: string, version: number, reportId?: string | null) {
  const key = `task-result:${taskId}:${version}:${reportId ?? ''}`
  const read = async (): Promise<ApiEnvelope<ReportDetailData | null>> => {
    if (reportId) return auroraApi.getReport(client!, reportId)
    const list = await auroraApi.listReports(client!, { taskId, kind: 'result', limit: 1 })
    const newest = list.data?.reports[0]
    if (!list.ok || !newest) return { ...list, data: null } as ApiEnvelope<ReportDetailData | null>
    return auroraApi.getReport(client!, newest.id)
  }
  const state = useEnvelope<(ReportDetailData & { key: string }) | null>(client, key, async () => {
    const answer = await read()
    return { ...answer, data: answer.data && { ...answer.data, key } }
  })
  return { ...state, stale: state.data !== null && state.data.key !== key }
}
