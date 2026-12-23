import { useContext, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type ApprovalSummary } from '../../lib/auroraApi'
import { HomeOverviewContext } from '../../lib/homeOverviewContext'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatAgo, requestActionLabel, riskLabel } from '../admin/labels'
import { AdminGate, ApiFailure, CompactList, CompactRow, Empty, FoldCard, Loading, PageHeader } from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'
import { AgentRequestDetail } from './AgentRequestDetail'
import { ApprovalDetail } from './ApprovalDetail'
import { DecisionHistory } from './DecisionHistory'

/**
 * `/approvals` — everything that waits for the person's decision (§12.1).
 *
 * Two kinds share the list because the person does not care which table they live in:
 * a finished result that needs approval, and a question or request an agent raised in
 * the middle of its work (A43). `?open=<id>` opens either, by task id or request id.
 *
 * The payload hash the server computed goes back with every decision, so an approval
 * cannot silently apply to a changed payload (T06). An expired approval is shown with
 * its two ways out — restart the deadline or send it back — not hidden.
 */
export function ApprovalsPage() {
  const operator = useOperator()
  const overview = useContext(HomeOverviewContext)
  const [notice, setNotice] = useState<string | null>(null)
  // Kept here, not in the sheet: closing it to check something must not lose an answer.
  const [notes, setNotes] = useState<Record<string, string>>({})
  const detail = useDetailSelection()

  const approvals = useEnvelope(operator.client, 'approvals', () => auroraApi.listApprovals(operator.client!, 50), {
    enabled: operator.isAdmin,
  })
  const requests = useEnvelope(
    operator.client,
    'agent-requests',
    () => auroraApi.listAgentRequests(operator.client!, 'pending', 50),
    { enabled: operator.isAdmin },
  )
  // The site can be deployed before the database update that adds this call (A45).
  const requestsMissing = requests.error?.code === 'SCHEMA_NOT_DEPLOYED'

  const approvalRows = approvals.data?.approvals ?? []
  const requestRows = requests.data?.requests ?? []
  const total = approvalRows.length + requestRows.length
  const loaded = Boolean(approvals.data) && Boolean(requests.data || requests.error)
  const loading = approvals.loading || requests.loading

  const approval = approvalRows.find((item) => item.id === detail.selectedId) ?? null
  const request = requestRows.find((item) => item.id === detail.selectedId) ?? null
  const gone = Boolean(detail.selectedId) && loaded && !loading && !approval && !request

  const reload = () => {
    approvals.reload()
    requests.reload()
    overview?.reload()
  }
  const finish = (text: string) => {
    setNotice(text)
    detail.close()
    reload()
  }
  const noteProps = (id: string) => ({
    note: notes[id] ?? '',
    onNote: (text: string) => setNotes((current) => ({ ...current, [id]: text })),
  })

  return (
    <>
      <PageHeader
        title="승인"
        lead="AI가 낸 결과를 승인하고, AI가 물어본 것에 답하는 화면입니다. 결정하면 AI가 이어서 일합니다."
      />
      <AdminGate operator={operator}>
        <ApiFailure error={approvals.error} onRetry={approvals.reload} />
        {requestsMissing ? null : <ApiFailure error={requests.error} onRetry={requests.reload} />}
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}
        {gone ? (
          <div className="notice" role="status">
            <p>이미 결정했거나 기한이 지난 항목입니다. 아래 지난 결정에서 확인할 수 있습니다.</p>
            <button type="button" className="btn btn--small" onClick={() => detail.select(null)}>
              알겠습니다
            </button>
          </div>
        ) : null}
        {loading && !loaded ? <Loading /> : null}

        {loaded ? (
          <section className="card" aria-labelledby="approval-list-title">
            <h2 id="approval-list-title" className="card-title">
              기다리는 것 {total}건
            </h2>
            {total === 0 ? (
              <Empty>승인할 결과도, 답할 질문도 없습니다. 생기면 아래 승인 탭에 숫자가 표시됩니다.</Empty>
            ) : (
              <CompactList label="승인할 것 목록">
                {requestRows.map((item) => (
                  <CompactRow
                    key={item.id}
                    title={item.title}
                    status={{ label: requestActionLabel(item.actionType), tone: 'badge--wait' }}
                    meta={[item.requester?.name ?? 'AI', formatAgo(item.createdAt)]}
                    open={detail.selectedId === item.id}
                    onOpen={detail.openFrom(item.id)}
                  />
                ))}
                {approvalRows.map((item) => (
                  <CompactRow
                    key={item.id}
                    title={item.title}
                    status={isExpired(item) ? { label: '기한 지남', tone: 'badge--danger' } : { label: '결과 승인', tone: 'badge--wait' }}
                    meta={[`위험 ${riskLabel(item.risk)}`, item.approvalExpiresAt ? `기한 ${formatAgo(item.approvalExpiresAt)}` : '기한 없음']}
                    open={detail.selectedId === item.id}
                    onOpen={detail.openFrom(item.id)}
                  />
                ))}
              </CompactList>
            )}
            {requestsMissing ? (
              <p className="subtle-note">AI가 올린 질문과 요청은 DB 업데이트(A45)를 적용하면 여기에 함께 보입니다.</p>
            ) : null}
          </section>
        ) : null}

        {approval ? (
          <ApprovalDetail
            key={approval.id}
            approval={approval}
            expired={isExpired(approval)}
            client={operator.client!}
            {...noteProps(approval.id)}
            reloading={approvals.loading}
            onReload={reload}
            onDone={finish}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
          />
        ) : null}
        {request ? (
          <AgentRequestDetail
            key={request.id}
            request={request}
            client={operator.client!}
            {...noteProps(request.id)}
            onReload={reload}
            onDone={finish}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
          />
        ) : null}

        {loaded ? (
          <>
            <FoldCard title="지난 결정">
              <DecisionHistory client={operator.client!} requestsAvailable={!requestsMissing} />
            </FoldCard>
            <nav className="related-links" aria-label="관련 화면">
              <Link className="btn btn--ghost" to="/tasks?status=waiting_approval">
                업무 목록에서 보기
              </Link>
              <Link className="btn btn--ghost" to="/settings">
                긴급 정지
              </Link>
            </nav>
          </>
        ) : null}
      </AdminGate>
    </>
  )
}

function isExpired(approval: ApprovalSummary): boolean {
  return approval.approvalExpiresAt ? new Date(approval.approvalExpiresAt).getTime() <= Date.now() : false
}
