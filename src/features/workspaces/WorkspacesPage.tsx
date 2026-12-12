import { useDetailSelection } from '../admin/useDetailSelection'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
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
import { bandBadge, formatPercent, goalStatusLabel } from '../admin/labels'

/**
 * `/workspaces` — spaces, projects and their permission boundary (§12.1).
 *
 * A workspace is an entity row. Creating one is an admin act and is audited; an
 * agent cannot create a space or read this list. Goal counts come from real goal
 * entities, not from a placeholder.
 */
export function WorkspacesPage() {
  const operator = useOperator()
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [workspaceForm, setWorkspaceForm] = useState({ name: '', slug: '', description: '' })
  const [projectForm, setProjectForm] = useState({ workspaceId: '', name: '', description: '' })

  const list = useEnvelope(
    operator.client,
    'workspaces',
    () => auroraApi.listWorkspacesGoals(operator.client!),
    { enabled: operator.isAdmin },
  )

  const run = async (label: string, action: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(label)
    setNotice(null)
    setError(null)
    try {
      const answer = await action()
      if (answer.ok) {
        setNotice(answer.message)
        list.reload()
        return true
      }
      setError(answer.message)
      return false
    } catch {
      setError('요청을 보내지 못했습니다.')
      return false
    } finally {
      setBusy(null)
    }
  }

  const createWorkspace = async () => {
    if (!workspaceForm.name.trim()) {
      setError('워크스페이스 이름을 적어 주세요.')
      return
    }
    const created = await run('workspace', () =>
      auroraApi.createWorkspace(operator.client!, {
        name: workspaceForm.name.trim(),
        slug: workspaceForm.slug.trim() || null,
        description: workspaceForm.description.trim() || null,
      }),
    )
    if (created) setWorkspaceForm({ name: '', slug: '', description: '' })
  }

  const createProject = async () => {
    if (!projectForm.workspaceId) {
      setError('프로젝트를 둘 워크스페이스를 고르세요.')
      return
    }
    if (!projectForm.name.trim()) {
      setError('프로젝트 이름을 적어 주세요.')
      return
    }
    const created = await run('project', () =>
      auroraApi.createProject(operator.client!, {
        workspaceId: projectForm.workspaceId,
        name: projectForm.name.trim(),
        description: projectForm.description.trim() || null,
      }),
    )
    if (created) setProjectForm({ workspaceId: projectForm.workspaceId, name: '', description: '' })
  }

  const goals = list.data?.goals ?? []
  const detail = useDetailSelection()
  const [detailKind, detailId] = (detail.selectedId ?? '').split(':')
  const selectedWorkspace = detailKind === 'ws' ? list.data?.workspaces.find((row) => row.id === detailId) ?? null : null
  const selectedProject = detailKind === 'project' ? list.data?.projects.find((row) => row.id === detailId) ?? null : null

  return (
    <>
      <PageHeader
        eyebrow="일 · 워크스페이스"
        title="워크스페이스·프로젝트"
        lead="분야(워크스페이스)와 그 안의 프로젝트를 만들고, 어떤 목표가 어디에 속하는지 확인합니다. 목표 변경은 AI가 아니라 관리자만 합니다."
      />
      <AdminGate operator={operator}>
        <ApiFailure error={list.error} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="notice notice--warn" role="alert">
            {error}
          </div>
        ) : null}
        {list.loading && !list.data ? <Loading /> : null}

        {list.data ? (
          <>
            <div className="grid">
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">워크스페이스</h2>
                  <Badge tone="badge--muted">{list.data.counts.workspaces}개</Badge>
                </div>
                {list.data.workspaces.length === 0 ? (
                  <Empty>아직 워크스페이스가 없습니다. 아래에서 첫 분야를 만드세요.</Empty>
                ) : (
                  <CompactList label="워크스페이스 목록">
                    {list.data.workspaces.map((workspace) => (
                      <CompactRow
                        key={workspace.id}
                        title={workspace.name}
                        meta={[
                          workspace.handle ?? '식별자 없음',
                          `프로젝트 ${workspace.projectCount} · 목표 ${workspace.goalCount}`,
                        ]}
                        open={detail.selectedId === `ws:${workspace.id}`}
                        onOpen={detail.openFrom(`ws:${workspace.id}`)}
                      />
                    ))}
                  </CompactList>
                )}
              </article>

              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">프로젝트</h2>
                  <Badge tone="badge--muted">{list.data.counts.projects}개</Badge>
                </div>
                {list.data.projects.length === 0 ? (
                  <Empty>프로젝트가 없습니다.</Empty>
                ) : (
                  <CompactList label="프로젝트 목록">
                    {list.data.projects.map((project) => (
                      <CompactRow
                        key={project.id}
                        title={project.name}
                        meta={[project.workspaceName ?? '워크스페이스 없음', `목표 ${project.goalCount}`]}
                        open={detail.selectedId === `project:${project.id}`}
                        onOpen={detail.openFrom(`project:${project.id}`)}
                      />
                    ))}
                  </CompactList>
                )}
              </article>
            </div>

            {selectedWorkspace ? (
              <DetailSheet
                eyebrow="워크스페이스"
                title={selectedWorkspace.name}
                meta={`프로젝트 ${selectedWorkspace.projectCount} · 목표 ${selectedWorkspace.goalCount}`}
                badge={<Badge tone="badge--muted">{selectedWorkspace.handle ?? '식별자 없음'}</Badge>}
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                <p className="card-text">{selectedWorkspace.description ?? '설명 없음'}</p>
                <DetailList
                  items={[
                    { label: '식별자', value: selectedWorkspace.handle ?? '없음' },
                    { label: '프로젝트', value: `${selectedWorkspace.projectCount}개` },
                    { label: '목표', value: `${selectedWorkspace.goalCount}개` },
                    { label: '만든 시각', value: formatTime(selectedWorkspace.createdAt) },
                  ]}
                />
                <div className="btn-row">
                  <Link className="btn" to="/goals">
                    이 분야 목표
                  </Link>
                </div>
              </DetailSheet>
            ) : null}

            {selectedProject ? (
              <DetailSheet
                eyebrow="프로젝트"
                title={selectedProject.name}
                meta={selectedProject.workspaceName ?? '워크스페이스 없음'}
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                <p className="card-text">{selectedProject.description ?? '설명 없음'}</p>
                <DetailList
                  items={[
                    { label: '워크스페이스', value: selectedProject.workspaceName ?? '없음' },
                    { label: '목표', value: `${selectedProject.goalCount}개` },
                    { label: '만든 시각', value: formatTime(selectedProject.createdAt) },
                  ]}
                />
                <div className="btn-row">
                  <Link className="btn" to="/goals">
                    목표
                  </Link>
                </div>
              </DetailSheet>
            ) : null}

            <div className="grid">
              <article className="card">
                <h2 className="card-title">워크스페이스 만들기</h2>
                <div className="form">
                  <div className="field">
                    <label className="label" htmlFor="ws-name">
                      이름 <span className="req">*</span>
                    </label>
                    <input
                      id="ws-name"
                      className="input"
                      value={workspaceForm.name}
                      onChange={(event) => setWorkspaceForm({ ...workspaceForm, name: event.target.value })}
                      placeholder="예: 생활 운영"
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="ws-slug">
                      식별자 (선택)
                    </label>
                    <input
                      id="ws-slug"
                      className="input"
                      value={workspaceForm.slug}
                      onChange={(event) => setWorkspaceForm({ ...workspaceForm, slug: event.target.value })}
                      placeholder="영문 소문자·숫자·-·_ (비우면 자동)"
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="ws-desc">
                      설명
                    </label>
                    <input
                      id="ws-desc"
                      className="input"
                      value={workspaceForm.description}
                      onChange={(event) => setWorkspaceForm({ ...workspaceForm, description: event.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void createWorkspace()}
                    disabled={busy !== null || !workspaceForm.name.trim()}
                  >
                    {busy === 'workspace' ? '만드는 중…' : '워크스페이스 만들기'}
                  </button>
                </div>
              </article>

              <article className="card">
                <h2 className="card-title">프로젝트 만들기</h2>
                <div className="form">
                  <div className="field">
                    <label className="label" htmlFor="project-workspace">
                      워크스페이스 <span className="req">*</span>
                    </label>
                    <select
                      id="project-workspace"
                      className="select"
                      value={projectForm.workspaceId}
                      onChange={(event) => setProjectForm({ ...projectForm, workspaceId: event.target.value })}
                    >
                      <option value="">선택</option>
                      {list.data.workspaces.map((workspace) => (
                        <option key={workspace.id} value={workspace.id}>
                          {workspace.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="project-name">
                      이름 <span className="req">*</span>
                    </label>
                    <input
                      id="project-name"
                      className="input"
                      value={projectForm.name}
                      onChange={(event) => setProjectForm({ ...projectForm, name: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="project-desc">
                      설명
                    </label>
                    <input
                      id="project-desc"
                      className="input"
                      value={projectForm.description}
                      onChange={(event) => setProjectForm({ ...projectForm, description: event.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void createProject()}
                    disabled={busy !== null || !projectForm.workspaceId || !projectForm.name.trim()}
                  >
                    {busy === 'project' ? '만드는 중…' : '프로젝트 만들기'}
                  </button>
                </div>
              </article>
            </div>

            <article className="card">
              <div className="card-head">
                <h2 className="card-title">목표 한눈에</h2>
                <Link className="btn btn--ghost" to="/goals">
                  목표 화면
                </Link>
              </div>
              {goals.length === 0 ? (
                <Empty>목표가 없습니다. 목표 화면에서 KPI와 기준선을 정해 만들 수 있습니다.</Empty>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">목표</th>
                        <th scope="col">워크스페이스</th>
                        <th scope="col">KPI</th>
                        <th scope="col">진행률</th>
                      </tr>
                    </thead>
                    <tbody>
                      {goals.map((goal) => (
                        <tr key={goal.id}>
                          <td>{goal.name}</td>
                          <td>{goal.workspaceName ?? '—'}</td>
                          <td>{goal.kpi ?? '미정'}</td>
                          <td>
                            <Badge tone={bandBadge(goal.progress.status === 'achieved' ? 'normal' : 'tidy_review')}>
                              {goal.progress.measured
                                ? `${goalStatusLabel(goal.progress.status)} · ${formatPercent(goal.progress.percent)}`
                                : '미측정'}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <PermissionNote>{list.data.permission.note}</PermissionNote>
            </article>
          </>
        ) : null}
      </AdminGate>
    </>
  )
}
