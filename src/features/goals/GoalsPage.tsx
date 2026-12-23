import { useDetailSelection } from '../admin/useDetailSelection'
import { useEffect, useState } from 'react'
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
  DetailList,
  DetailSheet,
  Empty,
  FormDisclosure,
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
  const [measure, setMeasure] = useState({ value: '', note: '' })

  const data = useEnvelope(
    operator.client,
    'goals',
    () => auroraApi.listWorkspacesGoals(operator.client!, null),
    {
      enabled: operator.isAdmin,
    },
  )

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
    if (Number(form.baseline) === Number(form.target))
      return setError('기준선과 목표값이 같으면 진행률을 정의할 수 없습니다.')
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

  const recordMeasurement = async (goalId: string) => {
    if (measure.value === '') return setError('측정값을 적어 주세요.')
    const measured = await run('measure', () =>
      auroraApi.recordGoalMeasurement(operator.client!, {
        goalId,
        value: Number(measure.value),
        note: measure.note.trim() || null,
      }),
    )
    if (measured) setMeasure({ value: '', note: '' })
  }

  const goals = data.data?.goals ?? []
  const detail = useDetailSelection()
  const selected = goals.find((goal) => goal.id === detail.selectedId) ?? null
  // A value typed for one goal must not be saved to the next one that is opened.
  useEffect(() => setMeasure({ value: '', note: '' }), [detail.selectedId])

  return (
    <>
      <PageHeader
        title="목표"
        lead="목표마다 시작값과 목표값을 정하고, 잰 값을 기록해 얼마나 왔는지 봅니다. 잰 값이 없으면 0%가 아니라 ‘미측정’으로 표시합니다."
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
              <h2 id="goal-list-title" className="card-title">
                목표 {goals.length}건
              </h2>
              {goals.length === 0 ? (
                <Empty>아직 목표가 없습니다. 아래 ‘목표 만들기’에서 시작하세요.</Empty>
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
                eyebrow="목표"
                title={selected.name}
                meta={selected.workspaceName ?? '워크스페이스 없음'}
                badge={
                  <Badge tone={selected.progress.measured ? 'badge--wait' : 'badge--muted'}>
                    {goalStatusLabel(selected.progress.status)}
                  </Badge>
                }
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                {selected.description ? <p className="card-text">{selected.description}</p> : null}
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
                <DetailList
                  items={[
                    { label: '무엇을 재나', value: selected.kpi || '정하지 않음' },
                    {
                      label: '시작 → 목표',
                      value: `${selected.baseline ?? '—'}${selected.unit ?? ''} → ${selected.target ?? '—'}${selected.unit ?? ''} (${
                        selected.direction === 'decrease' ? '낮을수록 좋음' : '높을수록 좋음'
                      })`,
                    },
                    {
                      label: '최근 측정',
                      value: selected.latestMeasurement
                        ? [
                            `${selected.latestMeasurement.value}${selected.unit ?? ''}`,
                            formatTime(selected.latestMeasurement.measuredAt),
                            selected.latestMeasurement.note,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : '없음',
                    },
                    { label: '측정 횟수', value: `${selected.measurementCount}회` },
                    ...(selected.periodStart && selected.periodEnd
                      ? [{ label: '기간', value: `${selected.periodStart} ~ ${selected.periodEnd}` }]
                      : []),
                    { label: '담당', value: selected.ownerName ?? '미지정' },
                    {
                      label: '근거',
                      value: `${Array.isArray(selected.evidence) ? selected.evidence.length : 0}건`,
                    },
                  ]}
                />
                <form
                  className="form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void recordMeasurement(selected.id)
                  }}
                >
                  <h3 className="card-title">측정값 기록</h3>
                  {error ? (
                    <div className="notice notice--warn" role="alert">
                      {error}
                    </div>
                  ) : null}
                  {notice ? (
                    <div className="notice notice--ok" role="status">
                      {notice}
                    </div>
                  ) : null}
                  <div className="field">
                    <label className="label" htmlFor="measure-value">
                      측정값{selected.unit ? ` (${selected.unit})` : ''}
                    </label>
                    <input
                      id="measure-value"
                      className="input"
                      type="number"
                      step="any"
                      inputMode="decimal"
                      value={measure.value}
                      onChange={(event) => setMeasure({ ...measure, value: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="measure-note">
                      메모 (선택)
                    </label>
                    <input
                      id="measure-note"
                      className="input"
                      value={measure.note}
                      onChange={(event) => setMeasure({ ...measure, note: event.target.value })}
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={busy !== null || measure.value === ''}
                  >
                    {busy === 'measure' ? '기록 중…' : '측정 기록'}
                  </button>
                </form>
              </DetailSheet>
            ) : null}

            <FormDisclosure title="목표 만들기">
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
                  무엇을 재나요?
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
                    시작값 <span className="req">*</span>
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
                    좋은 방향
                  </label>
                  <select
                    id="goal-direction"
                    className="select"
                    value={form.direction}
                    onChange={(event) =>
                      setForm({ ...form, direction: event.target.value as 'increase' | 'decrease' })
                    }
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
            </FormDisclosure>
            <PermissionNote>{data.data.permission.note}</PermissionNote>
            <nav className="related-links" aria-label="관련 화면">
              <Link className="btn btn--ghost" to="/learning">
                학습·평가
              </Link>
              <Link className="btn btn--ghost" to="/reports">
                보고서
              </Link>
            </nav>
          </>
        ) : null}
      </AdminGate>
    </>
  )
}
