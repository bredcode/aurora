import { useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  AdminGate,
  ApiFailure,
  Badge,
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
                  <ul className="list">
                    {list.data.workspaces.map((workspace) => (
                      <li key={workspace.id} className="list-row">
                        <div>
                          <strong>{workspace.name}</strong>
                          <p className="card-meta">
                            <span className="code-inline">{workspace.handle ?? '식별자 없음'}</span> · 프로젝트{' '}
                            {workspace.projectCount} · 목표 {workspace.goalCount}
                          </p>
                          {workspace.description ? <p className="card-text">{workspace.description}</p> : null}
                        </div>
                        <span className="muted">{formatTime(workspace.createdAt)}</span>
                      </li>
                    ))}
                  </ul>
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
                  <ul className="list">
                    {list.data.projects.map((project) => (
                      <li key={project.id} className="list-row">
                        <div>
                          <strong>{project.name}</strong>
                          <p className="card-meta">
                            {project.workspaceName ?? '워크스페이스 없음'} · 목표 {project.goalCount}
                          </p>
                        </div>
                        <Link className="btn btn--ghost" to="/goals">
                          목표
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            </div>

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
