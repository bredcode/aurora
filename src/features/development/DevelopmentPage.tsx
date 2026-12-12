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
        eyebrow="시스템 · 개발"
        title="개발·배포"
        lead="개선 제안과 정비 업무를 모아 보고, PR·CI·배포·원복은 저장소가 원본임을 분명히 합니다. 정적 앱은 GitHub 토큰을 갖지 않습니다."
        actions={
          <>
            <a className="btn" href={PULLS_URL} target="_blank" rel="noreferrer noopener">
              GitHub PR 목록
            </a>
            <a className="btn btn--ghost" href={ACTIONS_URL} target="_blank" rel="noreferrer noopener">
              Actions(CI) 결과
            </a>
          </>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={proposals.error ?? maintenance.error} />

        <div className="grid">
          <article className="card">
            <div className="card-head">
              <h2 className="card-title">저장소</h2>
              <Badge tone="badge--ok">연결됨</Badge>
            </div>
            <p className="card-text">
              <span className="code-inline">bredcode/aurora</span> (Private). 모든 변경은 <code>feat/</code>·{' '}
              <code>fix/</code> 브랜치와 PR로 들어가고, PR마다 CI가 lint · typecheck · test · build · 실제 Chromium
              스모크를 실행합니다. 검증 상태(PR·CI·배포·원복 기록)는 아래 게이트 표에 남으며 GitHub Actions가
              원본입니다.
            </p>
            <p className="card-meta">머지·배포·운영 DB 적용은 사용자 판단입니다. 이 화면은 그 결정을 대신하지 않습니다.</p>
          </article>

          <article className="card">
            <div className="card-head">
              <h2 className="card-title">CI 게이트</h2>
              <Badge tone="badge--muted">GitHub Actions 원본</Badge>
            </div>
            <p className="card-text">
              lint · typecheck · test · build · 비밀 스캔 · 스펙 해시를 PR마다 실행합니다. 이 화면은 실행 ID를
              조회하지 않으므로 성공을 주장하지 않고 링크만 제공합니다.
            </p>
            <a className="btn btn--ghost" href={ACTIONS_URL} target="_blank" rel="noreferrer noopener">
              실행 기록 열기
            </a>
          </article>
        </div>

        {operator.client ? <ReleaseGateCard client={operator.client} /> : null}

        <section className="card" aria-labelledby="dev-proposals-title">
          <div className="card-head">
            <h2 id="dev-proposals-title" className="card-title">
              개선 제안 (보고서 kind=finding)
            </h2>
            <Badge tone="badge--muted">{proposals.data?.total ?? 0}건</Badge>
          </div>
          {proposals.loading && !proposals.data ? <Loading /> : null}
          {proposals.data && proposals.data.reports.length === 0 ? (
            <Empty>기록된 개선 제안이 없습니다. 학습 제안은 /learning에서 관리합니다.</Empty>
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
            학습 제안·원복
          </Link>
        </section>

        <section className="card" aria-labelledby="dev-maintenance-title">
          <div className="card-head">
            <h2 id="dev-maintenance-title" className="card-title">
              정비 업무 (MAINTENANCE)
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
                  meta={[task.kind, formatTime(task.createdAt)]}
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
            <li>PR의 CI가 모두 통과하고, 통합 테스트에 새 마이그레이션 경로가 포함되었는지 확인합니다.</li>
            <li>
              마이그레이션은 <code>P3 → P4 → P5 → P6</code> 순서로만 적용합니다. P6는 P4의 task 컬럼과 P5의 기억
              테이블 위에서 동작합니다.
            </li>
            <li>적용 전후에 DB 크기·행 수·핵심 RPC 한 건을 기록하고 <code>docs/RUNBOOK.md</code>에 남깁니다.</li>
            <li>
              문제가 생기면 새 마이그레이션으로 앞으로 고치고(forward fix), 이미 적용한 파일을 손으로 되돌리지
              않습니다.
            </li>
            <li>
              정적 배포는 이전 <code>dist/</code> 빌드로 되돌리고, 딥링크·로그인·핵심 RPC를 다시 확인합니다.
            </li>
          </ol>
          <PermissionNote>
            배포·원복 기록은 PR과 RUNBOOK이 원본입니다. 이 화면에서 원격 배포를 실행하지 않습니다.
          </PermissionNote>
          <div className="btn-row">
            <a className="btn btn--ghost" href={`${REPO_URL}/blob/main/docs/RUNBOOK.md`} target="_blank" rel="noreferrer noopener">
              RUNBOOK 보기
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
              <Link className="btn" to="/reports">
                보고서 원문
              </Link>
            </div>
          </DetailSheet>
        ) : null}

        {detailKind === 'task' && selectedMaintenance ? (
          <DetailSheet
            eyebrow="정비 업무"
            title={selectedMaintenance.title}
            meta={`${selectedMaintenance.kind} · 생성 ${formatTime(selectedMaintenance.createdAt)}`}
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
                { label: '종류', value: selectedMaintenance.kind },
                { label: '우선순위', value: String(selectedMaintenance.priority) },
                { label: '담당', value: selectedMaintenance.assignedAgentName ?? '미지정' },
                { label: '생성', value: formatTime(selectedMaintenance.createdAt) },
              ]}
            />
            <div className="btn-row">
              <Link className="btn" to="/tasks?kind=MAINTENANCE">
                업무 화면에서 보기
              </Link>
            </div>
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}
