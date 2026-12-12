import { useDetailSelection } from '../admin/useDetailSelection'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { formatPercent, goalStatusLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
  PermissionNote,
} from '../admin/ui'

/**
 * `/goals` — goal, KPI, baseline, evidence and measurement (§12.1).
 *
 * A goal without a measurement is shown as unmeasured. It is never drawn at 0%,
 * because a missing observation is not a poor result (T28).
 */
export function GoalsPage() {
  const operator = useOperator()
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState({
    workspaceId: '',
    title: '',
    description: '',
    kpi: '',
    baseline: '',
    target: '',
    unit: '',
    direction: 'increase' as 'increase' | 'decrease',
    periodStart: '',
    periodEnd: '',
  })
  const [measure, setMeasure] = useState({ goalId: '', value: '', note: '' })

  const data = useEnvelope(operator.client, 'goals', () => auroraApi.listWorkspacesGoals(operator.client!, null), {
    enabled: operator.isAdmin,
  })

  const run = async (label: string, action: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(label)
    setNotice(null)
    setError(null)
    try {
      const answer = await action()
      if (answer.ok) {
        setNotice(answer.message)
        data.reload()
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

  const createGoal = async () => {
    if (!form.workspaceId) return setError('워크스페이스를 고르세요.')
    if (!form.title.trim()) return setError('목표 이름을 적어 주세요.')
    if (form.baseline === '' || form.target === '') return setError('기준선과 목표값을 적어 주세요.')
    if (Number(form.baseline) === Number(form.target)) return setError('기준선과 목표값이 같으면 진행률을 정의할 수 없습니다.')
    const created = await run('goal', () =>
      auroraApi.createGoal(operator.client!, {
        workspaceId: form.workspaceId,
        title: form.title.trim(),
        description: form.description.trim() || null,
        kpi: form.kpi.trim() || null,
        baseline: Number(form.baseline),
        target: Number(form.target),
        unit: form.unit.trim() || null,
        direction: form.direction,
        periodStart: form.periodStart || null,
        periodEnd: form.periodEnd || null,
      }),
    )
    if (created) setForm({ ...form, title: '', description: '', kpi: '', baseline: '', target: '', unit: '' })
  }

  const recordMeasurement = async () => {
    if (!measure.goalId) return setError('측정할 목표를 고르세요.')
    if (measure.value === '') return setError('측정값을 적어 주세요.')
    const measured = await run('measure', () =>
      auroraApi.recordGoalMeasurement(operator.client!, {
        goalId: measure.goalId,
        value: Number(measure.value),
        note: measure.note.trim() || null,
      }),
    )
    if (measured) setMeasure({ ...measure, value: '', note: '' })
  }

  const goals = data.data?.goals ?? []
  const detail = useDetailSelection()
  const selected = goals.find((goal) => goal.id === detail.selectedId) ?? null

  return (
    <>
      <PageHeader
        eyebrow="일 · 목표"
        title="목표와 KPI"
        lead="기준선·목표값·근거·측정 기록을 함께 봅니다. 측정값이 없으면 미측정으로 표시하고, 진행률을 지어내지 않습니다."
        actions={
          <Link className="btn btn--ghost" to="/workspaces">
            워크스페이스
          </Link>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={data.error} />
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
        {data.loading && !data.data ? <Loading /> : null}

        {data.data ? (
          <>
            <section className="card" aria-labelledby="goal-list-title">
              <div className="card-head">
                <h2 id="goal-list-title" className="card-title">
                  목표 {goals.length}건
                </h2>
                <Badge tone="badge--muted">누르면 기준선·측정 기록이 열립니다</Badge>
              </div>
              {goals.length === 0 ? (
                <Empty>아직 목표가 없습니다. 아래에서 기준선과 목표값을 정해 만드세요.</Empty>
              ) : (
                <CompactList label="목표 목록">
                  {goals.map((goal) => (
                    <CompactRow
                      key={goal.id}
                      title={goal.name}
                      status={{
                        label: goalStatusLabel(goal.progress.status),
                        tone: goal.progress.measured ? 'badge--wait' : 'badge--muted',
                      }}
                      meta={[
                        goal.workspaceName ?? '워크스페이스 없음',
                        goal.progress.measured ? formatPercent(goal.progress.percent) : '진행률 미측정',
                        `측정 ${goal.measurementCount}회`,
                      ]}
                      open={detail.selectedId === goal.id}
                      onOpen={detail.openFrom(goal.id)}
                    />
                  ))}
                </CompactList>
              )}
            </section>

            {selected ? (
              <DetailSheet
                eyebrow="목표 · KPI"
                title={selected.name}
                meta={`${selected.workspaceName ?? '워크스페이스 없음'} · KPI ${selected.kpi || '미정'} · 담당 ${selected.ownerName ?? '미지정'}`}
                badge={
                  <Badge tone={selected.progress.measured ? 'badge--wait' : 'badge--muted'}>
                    {goalStatusLabel(selected.progress.status)}
                  </Badge>
                }
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
                footer={
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => {
                        setMeasure({ goalId: selected.id, value: '', note: '' })
                        detail.close()
                      }}
                    >
                      이 목표 측정 기록하기
                    </button>
                    <Link className="btn btn--ghost" to="/reports">
                      근거 보고서
                    </Link>
                  </div>
                }
              >
                <p className="card-text">{selected.description || '설명 없음'}</p>
                <div
                  className="progress"
                  role="img"
                  aria-label={
                    selected.progress.measured ? `진행률 ${selected.progress.percent}%` : '진행률 미측정'
                  }
                >
                  <span
                    className="progress-bar"
                    style={{
                      width: `${selected.progress.measured ? Math.min(100, Math.max(0, selected.progress.percent ?? 0)) : 0}%`,
                    }}
                  />
                </div>
                <p className="card-meta">
                  {selected.progress.measured
                    ? `${formatPercent(selected.progress.percent)} · ${selected.progress.note}`
                    : '측정값이 없어 진행률을 표시하지 않습니다.'}
                </p>
                <p className="card-meta">
                  기준선 {selected.baseline ?? '—'}
                  {selected.unit ?? ''} → 목표 {selected.target ?? '—'}
                  {selected.unit ?? ''} ({selected.direction === 'decrease' ? '낮을수록 좋음' : '높을수록 좋음'}) · 측정{' '}
                  {selected.measurementCount}회
                </p>
                {selected.latestMeasurement ? (
                  <p className="card-meta">
                    최근 측정 {selected.latestMeasurement.value}
                    {selected.unit ?? ''} · {formatTime(selected.latestMeasurement.measuredAt)}
                    {selected.latestMeasurement.note ? ` · ${selected.latestMeasurement.note}` : ''}
                  </p>
                ) : (
                  <p className="card-meta">최근 측정 없음</p>
                )}
                {selected.periodStart && selected.periodEnd ? (
                  <p className="card-meta">
                    기간 {selected.periodStart} ~ {selected.periodEnd}
                  </p>
                ) : null}
                <p className="card-meta">
                  근거 {Array.isArray(selected.evidence) ? selected.evidence.length : 0}건 · 담당{' '}
                  {selected.ownerName ?? '미지정'}
                </p>
              </DetailSheet>
            ) : null}

            <div className="grid">
              <article className="card">
                <h2 className="card-title">목표 만들기</h2>
                <div className="form">
                  <div className="field">
                    <label className="label" htmlFor="goal-workspace">
                      워크스페이스 <span className="req">*</span>
                    </label>
                    <select
                      id="goal-workspace"
                      className="select"
                      value={form.workspaceId}
                      onChange={(event) => setForm({ ...form, workspaceId: event.target.value })}
                    >
                      <option value="">선택</option>
                      {data.data.workspaces.map((workspace) => (
                        <option key={workspace.id} value={workspace.id}>
                          {workspace.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="goal-title">
                      목표 이름 <span className="req">*</span>
                    </label>
                    <input
                      id="goal-title"
                      className="input"
                      value={form.title}
                      onChange={(event) => setForm({ ...form, title: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="goal-kpi">
                      KPI
                    </label>
                    <input
                      id="goal-kpi"
                      className="input"
                      value={form.kpi}
                      onChange={(event) => setForm({ ...form, kpi: event.target.value })}
                      placeholder="예: 자동 보고 건수"
                    />
                  </div>
                  <div className="grid grid-2">
                    <div className="field">
                      <label className="label" htmlFor="goal-baseline">
                        기준선 <span className="req">*</span>
                      </label>
                      <input
                        id="goal-baseline"
                        className="input"
                        type="number"
                        value={form.baseline}
                        onChange={(event) => setForm({ ...form, baseline: event.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="goal-target">
                        목표값 <span className="req">*</span>
                      </label>
                      <input
                        id="goal-target"
                        className="input"
                        type="number"
                        value={form.target}
                        onChange={(event) => setForm({ ...form, target: event.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="goal-unit">
                        단위
                      </label>
                      <input
                        id="goal-unit"
                        className="input"
                        value={form.unit}
                        onChange={(event) => setForm({ ...form, unit: event.target.value })}
                        placeholder="건, %, 원"
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="goal-direction">
                        방향
                      </label>
                      <select
                        id="goal-direction"
                        className="select"
                        value={form.direction}
                        onChange={(event) => setForm({ ...form, direction: event.target.value as 'increase' | 'decrease' })}
                      >
                        <option value="increase">높을수록 좋음</option>
                        <option value="decrease">낮을수록 좋음</option>
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="goal-start">
                        기간 시작
                      </label>
                      <input
                        id="goal-start"
                        className="input"
                        type="date"
                        value={form.periodStart}
                        onChange={(event) => setForm({ ...form, periodStart: event.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="goal-end">
                        기간 끝
                      </label>
                      <input
                        id="goal-end"
                        className="input"
                        type="date"
                        value={form.periodEnd}
                        onChange={(event) => setForm({ ...form, periodEnd: event.target.value })}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="goal-desc">
                      설명
                    </label>
                    <input
                      id="goal-desc"
                      className="input"
                      value={form.description}
                      onChange={(event) => setForm({ ...form, description: event.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void createGoal()}
                    disabled={busy !== null}
                  >
                    {busy === 'goal' ? '만드는 중…' : '목표 만들기'}
                  </button>
                </div>
              </article>

              <article className="card">
                <h2 className="card-title">측정 기록</h2>
                <p className="card-text">
                  측정값과 근거를 기록합니다. 기록하지 않으면 진행률은 미측정으로 남습니다.
                </p>
                <div className="form">
                  <div className="field">
                    <label className="label" htmlFor="measure-goal">
                      목표 <span className="req">*</span>
                    </label>
                    <select
                      id="measure-goal"
                      className="select"
                      value={measure.goalId}
                      onChange={(event) => setMeasure({ ...measure, goalId: event.target.value })}
                    >
                      <option value="">선택</option>
                      {goals.map((goal) => (
                        <option key={goal.id} value={goal.id}>
                          {goal.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="measure-value">
                      측정값 <span className="req">*</span>
                    </label>
                    <input
                      id="measure-value"
                      className="input"
                      type="number"
                      value={measure.value}
                      onChange={(event) => setMeasure({ ...measure, value: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="measure-note">
                      메모
                    </label>
                    <input
                      id="measure-note"
                      className="input"
                      value={measure.note}
                      onChange={(event) => setMeasure({ ...measure, note: event.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void recordMeasurement()}
                    disabled={busy !== null || !measure.goalId || measure.value === ''}
                  >
                    {busy === 'measure' ? '기록 중…' : '측정 기록'}
                  </button>
                </div>
                <PermissionNote>{data.data.permission.note}</PermissionNote>
                <div className="btn-row">
                  <Link className="btn btn--ghost" to="/reports">
                    근거 보고서
                  </Link>
                  <Link className="btn btn--ghost" to="/learning">
                    성과 평가
                  </Link>
                </div>
              </article>
            </div>
          </>
        ) : null}
      </AdminGate>
    </>
  )
}
