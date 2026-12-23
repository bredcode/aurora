import { useDetailSelection } from '../admin/useDetailSelection'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { reportKindLabel, reportStatusLabel, taskStatusBadge, taskStatusLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
  PermissionNote,
} from '../admin/ui'
import { ReleaseGateCard } from './ReleaseGateCard'

const REPO_URL = 'https://github.com/bredcode/aurora'
const PULLS_URL = `${REPO_URL}/pulls`
const ACTIONS_URL = `${REPO_URL}/actions`

/**
 * `/development` — improvement proposals, PR/CI links and deployment/rollback
 * guidance (§12.1, §14 P7).
 *
 * A static page has no GitHub token, so it does not pretend to read CI. The
 * repository and Actions links are the source of truth; what this screen can show
 * from our own database is proposals and maintenance tasks.
 */
export function DevelopmentPage() {
  const operator = useOperator()
  const detail = useDetailSelection()
  const [detailKind, detailId] = (detail.selectedId ?? '').split(':')

  const proposals = useEnvelope(
    operator.client,
    'dev-findings',
    () => auroraApi.listReports(operator.client!, { kind: 'finding', limit: 20 }),
    { enabled: operator.isAdmin },
  )

  const maintenance = useEnvelope(
    operator.client,
    'dev-maintenance',
    () => auroraApi.listAdminTasks(operator.client!, { kind: 'MAINTENANCE', limit: 20 }),
    { enabled: operator.isAdmin },
  )

  const selectedProposal =
    detailKind === 'report' ? proposals.data?.reports.find((report) => report.id === detailId) ?? null : null
  const selectedMaintenance =
    detailKind === 'task' ? maintenance.data?.tasks.find((task) => task.id === detailId) ?? null : null

  return (
    <>
      <PageHeader
        title="개발·배포"
        lead="AURORA를 고치고 배포한 기록과 개선 제안을 봅니다. PR과 자동 검사 결과의 원본은 GitHub에 있습니다."
        actions={
          <>
            <a className="btn" href={PULLS_URL} target="_blank" rel="noreferrer noopener">
              GitHub PR 목록
            </a>
            <a className="btn btn--ghost" href={ACTIONS_URL} target="_blank" rel="noreferrer noopener">
              자동 검사 결과
            </a>
          </>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={proposals.error ?? maintenance.error} />

        {operator.client ? <ReleaseGateCard client={operator.client} /> : null}

        <section className="card" aria-labelledby="dev-proposals-title">
          <div className="card-head">
            <h2 id="dev-proposals-title" className="card-title">
              개선 제안
            </h2>
            <Badge tone="badge--muted">{proposals.data?.total ?? 0}건</Badge>
          </div>
          {proposals.loading && !proposals.data ? <Loading /> : null}
          {proposals.data && proposals.data.reports.length === 0 ? (
            <Empty>기록된 개선 제안이 없습니다.</Empty>
          ) : (
            <CompactList label="개선 제안 목록">
              {(proposals.data?.reports ?? []).map((report) => (
                <CompactRow
                  key={report.id}
                  title={report.summary}
                  status={{ label: reportStatusLabel(report.status), tone: 'badge--muted' }}
                  meta={[report.authorName ?? '알 수 없음', formatTime(report.createdAt)]}
                  open={detail.selectedId === `report:${report.id}`}
                  onOpen={detail.openFrom(`report:${report.id}`)}
                />
              ))}
            </CompactList>
          )}
          <Link className="btn btn--ghost" to="/learning">
            학습 화면 열기
          </Link>
        </section>

        <section className="card" aria-labelledby="dev-maintenance-title">
          <div className="card-head">
            <h2 id="dev-maintenance-title" className="card-title">
              정비 업무
            </h2>
            <Badge tone="badge--muted">{maintenance.data?.total ?? 0}건</Badge>
          </div>
          {maintenance.loading && !maintenance.data ? <Loading /> : null}
          {maintenance.data && maintenance.data.tasks.length === 0 ? (
            <Empty>정비 업무가 없습니다.</Empty>
          ) : (
            <CompactList label="정비 업무 목록">
              {(maintenance.data?.tasks ?? []).map((task) => (
                <CompactRow
                  key={task.id}
                  title={task.title}
                  status={{ label: taskStatusLabel(task.status), tone: taskStatusBadge(task.status) }}
                  meta={[formatTime(task.createdAt)]}
                  open={detail.selectedId === `task:${task.id}`}
                  onOpen={detail.openFrom(`task:${task.id}`)}
                />
              ))}
            </CompactList>
          )}
          <Link className="btn btn--ghost" to="/tasks?kind=MAINTENANCE">
            업무 화면에서 보기
          </Link>
        </section>

        <section className="card" aria-labelledby="dev-deploy-title">
          <div className="card-head">
            <h2 id="dev-deploy-title" className="card-title">
              배포·원복 절차
            </h2>
            <Badge tone="badge--warn">사용자 승인 필요</Badge>
          </div>
          <ol className="steps">
            <li>PR의 자동 검사가 모두 통과했는지 확인하고 머지합니다.</li>
            <li>
              새 DB 업데이트가 있으면 <code>supabase/migrations</code>에서 아직 적용하지 않은 파일을 파일 이름의 날짜
              순서대로 적용합니다. 화면보다 DB를 먼저 올립니다.
            </li>
            <li>적용 전후의 DB 크기와 화면 하나를 확인하고 <code>docs/RUNBOOK.md</code>에 남깁니다.</li>
            <li>
              DB에 문제가 생기면 고치는 업데이트를 새로 만듭니다. 이미 적용한 파일을 손으로 고치지 않습니다.
            </li>
            <li>
              화면에 문제가 생기면 이전 배포로 되돌리고, 로그인과 홈 화면이 열리는지 다시 확인합니다.
            </li>
          </ol>
          <PermissionNote>
            머지·배포·DB 적용은 사용자가 직접 합니다. 이 화면에서 배포를 실행하지 않습니다.
          </PermissionNote>
          <div className="btn-row">
            <a className="btn btn--ghost" href={`${REPO_URL}/blob/main/docs/RUNBOOK.md`} target="_blank" rel="noreferrer noopener">
              운영 안내서
            </a>
            <a className="btn btn--ghost" href={`${REPO_URL}/blob/main/docs/RELEASE_CHECKLIST.md`} target="_blank" rel="noreferrer noopener">
              출시 체크리스트
            </a>
          </div>
        </section>

        {detailKind === 'report' && selectedProposal ? (
          <DetailSheet
            eyebrow={`개선 제안 · ${reportKindLabel(selectedProposal.kind)}`}
            title={selectedProposal.summary}
            meta={`${selectedProposal.authorName ?? '알 수 없음'} · ${formatTime(selectedProposal.createdAt)}`}
            badge={<Badge tone="badge--muted">{reportStatusLabel(selectedProposal.status)}</Badge>}
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
          >
            <DetailList
              items={[
                { label: '종류', value: reportKindLabel(selectedProposal.kind) },
                { label: '상태', value: reportStatusLabel(selectedProposal.status) },
                { label: '작성', value: selectedProposal.authorName ?? '알 수 없음' },
                { label: '시각', value: formatTime(selectedProposal.createdAt) },
                { label: '출처', value: `${selectedProposal.sources.length}건` },
              ]}
            />
            <div className="btn-row">
              <Link className="btn" to={`/reports?open=${selectedProposal.id}`}>
                보고서 원문
              </Link>
            </div>
          </DetailSheet>
        ) : null}

        {detailKind === 'task' && selectedMaintenance ? (
          <DetailSheet
            eyebrow="정비 업무"
            title={selectedMaintenance.title}
            meta={`만든 때 ${formatTime(selectedMaintenance.createdAt)}`}
            badge={
              <Badge tone={taskStatusBadge(selectedMaintenance.status)}>
                {taskStatusLabel(selectedMaintenance.status)}
              </Badge>
            }
            onClose={detail.close}
            returnFocusRef={detail.triggerRef}
          >
            <DetailList
              items={[
                { label: '상태', value: taskStatusLabel(selectedMaintenance.status) },
                { label: '우선순위', value: String(selectedMaintenance.priority) },
                { label: '담당', value: selectedMaintenance.assignedAgentName ?? '미지정' },
                { label: '생성', value: formatTime(selectedMaintenance.createdAt) },
              ]}
            />
            <div className="btn-row">
              <Link className="btn" to={`/tasks?query=${selectedMaintenance.id}&open=${selectedMaintenance.id}`}>
                업무 열기
              </Link>
            </div>
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}
