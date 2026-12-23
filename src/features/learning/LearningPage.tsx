import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import {
  auroraApi,
  type AgentSummary,
  type EntitySummary,
  type EvaluationItem,
  type EvaluationMeasurement,
  type EvaluationSummary,
  type LearningProposal,
  type LearningRiskClass,
} from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { formatTime } from '../agent/agentLabels'
import {
  measurementLabel,
  proposalStateBadge,
  proposalStateLabel,
  riskLabel,
} from '../memory/memoryLabels'
import { CompactList, CompactRow, DetailList, DetailSheet, FormDisclosure, PageHeader } from '../admin/ui'
import { RichText } from '../admin/RichText'
import { useDetailSelection } from '../admin/useDetailSelection'

const PROPOSAL_KIND_LABELS: Record<string, string> = {
  procedure: '일하는 순서',
  research_method: '조사 방법',
  report_format: '보고 형식',
  assignment_weight: '일 나누는 기준',
  directive: '지침',
}

function proposalKindLabel(kind: string): string {
  return PROPOSAL_KIND_LABELS[kind] ?? kind
}

function formatDay(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })
}

const RISK_CLASSES: LearningRiskClass[] = [
  'low',
  'security',
  'cost',
  'user_goal',
  'core_code',
  'approval_policy',
]

/** §8.4 defaults. The server fixes these weights; the screen only displays them. */
const EVALUATION_KEYS: { key: string; label: string; weight: number }[] = [
  { key: 'accuracy', label: '업무 정확성·품질', weight: 25 },
  { key: 'goal_contribution', label: '목표 기여도', weight: 25 },
  { key: 'leverage', label: '활용 가치', weight: 20 },
  { key: 'success_rate', label: '실행 성공률', weight: 10 },
  { key: 'free_resource_efficiency', label: '무료 자원 효율', weight: 10 },
  { key: 'user_time_saved', label: '사용자 시간 절감', weight: 10 },
]

interface EvaluationDraft {
  subjectAgentId: string
  periodStart: string
  periodEnd: string
  sampleSize: string
  evidenceTaskIds: string
  note: string
  items: Record<string, { score: string; measurement: EvaluationMeasurement }>
}

function isoDate(daysAgo: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - daysAgo)
  return date.toISOString().slice(0, 10)
}

const EMPTY_EVALUATION: EvaluationDraft = {
  subjectAgentId: '',
  periodStart: isoDate(7),
  periodEnd: isoDate(0),
  sampleSize: '',
  evidenceTaskIds: '',
  note: '',
  items: Object.fromEntries(
    EVALUATION_KEYS.map((entry) => [entry.key, { score: '', measurement: 'unmeasured' as EvaluationMeasurement }]),
  ),
}

const EMPTY_PROPOSAL_FORM = {
  kind: 'procedure',
  title: '',
  rationale: '',
  riskClass: 'low' as LearningRiskClass,
  metric: 'success_rate',
  baselineValue: '',
  minSample: '3',
  successSummary: '',
  failureSummary: '',
  rollbackVersion: '',
  targetKnowledgeId: '',
  proposedBody: '',
}

const EMPTY_EVALUATE = {
  proposalId: '',
  sampleSize: '',
  metricName: 'success_rate',
  baseline: '',
  candidate: '',
  higherIsBetter: true,
  note: '',
}

/**
 * `/learning` — organisational learning and performance evaluation (§8.3, §8.4).
 *
 * A proposal needs a baseline, a validation sample, success/failure criteria and
 * the version to fall back to. Promotion of a non-low-risk change always needs
 * the human owner; a regression rolls the applied version back and keeps the
 * reason. Evaluations show coverage instead of turning an unmeasured dimension
 * into a score.
 */
export function LearningPage() {
  const [env] = useState(() => resolvePublicEnv())
  const client = useMemo(() => {
    if (!env.configured) return null
    try {
      return getSupabaseClient(env)
    } catch {
      return null
    }
  }, [env])

  const [session, setSession] = useState<Session | null>(null)
  const [entity, setEntity] = useState<EntitySummary | null>(null)
  const [identityNote, setIdentityNote] = useState<string | null>(null)

  const [proposals, setProposals] = useState<LearningProposal[]>([])
  const [freeze, setFreeze] = useState<{ frozen: boolean; until?: string | null; reason?: string | null }>({
    frozen: false,
  })
  const [evaluations, setEvaluations] = useState<EvaluationSummary[]>([])
  // One selection for both lists, so two detail sheets can never stack.
  const detail = useDetailSelection()
  const [agents, setAgents] = useState<AgentSummary[]>([])

  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sectionNote, setSectionNote] = useState<string | null>(null)

  const [proposalForm, setProposalForm] = useState(EMPTY_PROPOSAL_FORM)
  const [evaluateForm, setEvaluateForm] = useState(EMPTY_EVALUATE)
  const [rollbackReason, setRollbackReason] = useState('')
  const [evaluationForm, setEvaluationForm] = useState<EvaluationDraft>(EMPTY_EVALUATION)

  useEffect(() => {
    if (!client) return
    let active = true

    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active) setSession(data.session)
      })
      .catch(() => {
        if (active) setIdentityNote('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })

    const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (active) setSession(nextSession)
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [client])

  useEffect(() => {
    if (!client || !session) {
      setEntity(null)
      setProposals([])
      setEvaluations([])
      setAgents([])
      return
    }

    let active = true

    async function load() {
      setBusy('load')
      setIdentityNote(null)

      const who = await auroraApi.whoami(client as NonNullable<typeof client>)
      if (!active) return

      if (!who.ok || !who.data?.entity) {
        setEntity(null)
        setIdentityNote(who.message || '연결된 엔티티를 확인하지 못했습니다.')
        setBusy(null)
        return
      }

      setEntity(who.data.entity)

      const learning = await auroraApi.listLearningProposals(client as NonNullable<typeof client>)
      if (!active) return
      if (learning.ok && learning.data) {
        setProposals(learning.data.proposals)
        setFreeze(learning.data.freeze)
      } else {
        setProposals([])
        setSectionNote(learning.message)
      }

      const evaluated = await auroraApi.listEvaluations(client as NonNullable<typeof client>)
      if (!active) return
      if (evaluated.ok) setEvaluations(evaluated.data?.evaluations ?? [])

      const listed = await auroraApi.listAgents(client as NonNullable<typeof client>)
      if (!active) return
      if (listed.ok) {
        const nextAgents = listed.data?.agents ?? []
        setAgents(nextAgents)
        setEvaluationForm((prev) => ({
          ...prev,
          subjectAgentId: prev.subjectAgentId || nextAgents[0]?.id || '',
        }))
      }

      setBusy(null)
    }

    void load()

    return () => {
      active = false
    }
  }, [client, session])

  async function refresh() {
    if (!client) return
    const learning = await auroraApi.listLearningProposals(client)
    if (learning.ok && learning.data) {
      setProposals(learning.data.proposals)
      setFreeze(learning.data.freeze)
      setProposalForm((prev) => ({ ...prev, title: '', rationale: '', successSummary: '', failureSummary: '' }))
    }
    const evaluated = await auroraApi.listEvaluations(client)
    if (evaluated.ok) setEvaluations(evaluated.data?.evaluations ?? [])
  }

  async function handleSubmitProposal() {
    if (!client) return
    setBusy('proposal')
    setMessage(null)
    setError(null)

    const baselineValue = Number(proposalForm.baselineValue)
    const result = await auroraApi.submitLearningProposal(client, {
      kind: proposalForm.kind,
      title: proposalForm.title.trim(),
      rationale: proposalForm.rationale.trim(),
      riskClass: proposalForm.riskClass,
      baseline: { metric: proposalForm.metric.trim(), value: baselineValue },
      sample: { minSampleSize: Number(proposalForm.minSample), method: 'fixed_set' },
      successCriteria: { summary: proposalForm.successSummary.trim() },
      failureCriteria: { summary: proposalForm.failureSummary.trim() },
      rollbackVersion: proposalForm.rollbackVersion.trim(),
      targetKnowledgeId: proposalForm.targetKnowledgeId.trim() || null,
      proposedBodyMd: proposalForm.proposedBody.trim() || null,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      setMessage(`${result.message} ${result.data.proposal.title}`)
      setProposalForm((prev) => ({
        ...prev,
        title: '',
        rationale: '',
        successSummary: '',
        failureSummary: '',
        proposedBody: '',
      }))
      await refresh()
      return
    }

    setError(`${result.message} (${result.code})`)
  }

  async function handleEvaluate() {
    if (!client || !evaluateForm.proposalId) return
    setBusy('evaluate')
    setMessage(null)
    setError(null)

    const result = await auroraApi.evaluateLearningProposal(client, {
      proposalId: evaluateForm.proposalId,
      sampleSize: Number(evaluateForm.sampleSize),
      metrics: [
        {
          name: evaluateForm.metricName.trim(),
          baseline: Number(evaluateForm.baseline),
          candidate: Number(evaluateForm.candidate),
          higherIsBetter: evaluateForm.higherIsBetter,
        },
      ],
      note: evaluateForm.note.trim() || null,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok) {
      setMessage(result.message)
    } else {
      setError(`${result.message} (${result.code})`)
    }

    await refresh()
  }

  async function handleRollback(proposal: LearningProposal) {
    if (!client || !rollbackReason.trim()) return
    setBusy(`rollback:${proposal.id}`)
    setMessage(null)
    setError(null)

    const result = await auroraApi.rollbackLearningProposal(client, {
      proposalId: proposal.id,
      reason: rollbackReason.trim(),
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok) {
      setMessage(result.message)
      setRollbackReason('')
    } else {
      setError(`${result.message} (${result.code})`)
    }

    await refresh()
  }

  function updateEvaluationItem(key: string, field: 'score' | 'measurement', value: string) {
    setEvaluationForm((prev) => {
      const current = prev.items[key] ?? { score: '', measurement: 'unmeasured' as EvaluationMeasurement }
      const next =
        field === 'measurement'
          ? { ...current, measurement: value as EvaluationMeasurement, score: value === 'unmeasured' ? '' : current.score }
          : { ...current, score: value }
      return { ...prev, items: { ...prev.items, [key]: next } }
    })
  }

  async function handleRecordEvaluation() {
    if (!client || !evaluationForm.subjectAgentId) return
    setBusy('evaluation')
    setMessage(null)
    setError(null)

    const items = EVALUATION_KEYS.map((entry) => {
      const draft = evaluationForm.items[entry.key] ?? { score: '', measurement: 'unmeasured' }
      return {
        key: entry.key,
        measurement: draft.measurement,
        score:
          draft.measurement === 'unmeasured' || draft.score.trim() === ''
            ? null
            : Number(draft.score),
      }
    })

    const ids = [...new Set(evaluationForm.evidenceTaskIds.split(/[\s,]+/).map(v=>v.trim()).filter(Boolean))]
    if (ids.length > 100 || ids.some(id=>!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
      setError('완료 업무 ID는 UUID 형식으로 최대 100개 입력하세요.'); setBusy(null); return
    }
    const result = await auroraApi.recordEvaluation(client, {
      subjectAgentId: evaluationForm.subjectAgentId,
      periodStart: new Date(`${evaluationForm.periodStart}T00:00:00Z`).toISOString(),
      periodEnd: new Date(`${evaluationForm.periodEnd}T23:59:59Z`).toISOString(),
      items,
      sampleSize: evaluationForm.sampleSize.trim() === '' ? null : Number(evaluationForm.sampleSize),
      evidence: ids.map(taskId=>({taskId})),
      note: evaluationForm.note.trim() || null,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      const evaluation = result.data.evaluation
      setMessage(
        `성과를 기록했습니다. ${evaluation.totalScore === null ? '미측정' : `${evaluation.totalScore} / 100`} · 전체 항목 중 ${Math.round(
          evaluation.coverage * 100,
        )}% 측정`,
      )
      setEvaluationForm((prev) => ({ ...prev, note: '' }))
    } else {
      setError(`${result.message} (${result.code})`)
    }

    await refresh()
  }

  const envNote = env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing
  const isAdmin = entity?.role === 'admin'

  const [detailKind, detailId] = (detail.selectedId ?? '').split(':')
  const selectedProposal = detailKind === 'proposal' ? proposals.find((proposal) => proposal.id === detailId) ?? null : null
  const selectedEvaluation =
    detailKind === 'evaluation' ? evaluations.find((evaluation) => evaluation.id === detailId) ?? null : null

  return (
    <>
      <PageHeader
        title="학습·평가"
        lead="AI의 일하는 방법을 바꾸자는 제안과 AI별 성과 점수를 봅니다. 제안은 시험해 보고 나아졌을 때만 적용하고, 나빠지면 이전으로 되돌립니다. 보안·비용·목표·핵심 코드·승인 규칙은 자동으로 바뀌지 않습니다."
      />
      {!env.configured ? (
        <p className="notice notice--warn">{envNote}</p>
      ) : identityNote ? (
        <p className="notice notice--warn">{identityNote}</p>
      ) : session ? null : (
        <p className="notice notice--warn">
          로그인이 필요합니다. <Link to="/login">로그인</Link>
        </p>
      )}
      {freeze.frozen ? (
        <p className="notice notice--warn">
          {`지금은 변경을 멈춘 기간입니다. ${formatTime(freeze.until ?? null)}까지 · ${freeze.reason ?? '사유가 적혀 있지 않습니다'}`}
        </p>
      ) : null}

      {error ? (
        <p className="notice notice--warn" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="notice notice--ok" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
      {sectionNote ? <p className="help">{sectionNote}</p> : null}

      <section className="card" aria-labelledby="proposal-list-title">
        <div className="card-head">
          <h2 className="card-title" id="proposal-list-title">
            개선 제안
          </h2>
          <span className="badge badge--muted">{proposals.length}건</span>
        </div>

        {proposals.length === 0 ? (
          <p className="card-text">아직 개선 제안이 없습니다.</p>
        ) : (
          <>
          <CompactList label="개선 제안 목록">
            {proposals.map((proposal) => (
              <CompactRow
                key={proposal.id}
                title={proposal.title}
                status={{ label: proposalStateLabel(proposal.state), tone: proposalStateBadge(proposal.state) }}
                meta={[
                  proposalKindLabel(proposal.kind),
                  proposal.riskClass === 'low' ? '위험 낮음' : `${riskLabel(proposal.riskClass)} 관련`,
                  proposal.autoPromotable ? null : '직접 결정 필요',
                ]}
                open={detail.selectedId === `proposal:${proposal.id}`}
                onOpen={detail.openFrom(`proposal:${proposal.id}`)}
              />
            ))}
          </CompactList>
          {selectedProposal ? (
            <DetailSheet
              eyebrow={`개선 제안 · ${proposalKindLabel(selectedProposal.kind)}`}
              title={selectedProposal.title}
              meta={`${selectedProposal.proposedByName ?? '이름 없음'} · ${formatTime(selectedProposal.createdAt)}`}
              badge={
                <span className={`badge ${proposalStateBadge(selectedProposal.state)}`}>
                  {proposalStateLabel(selectedProposal.state)}
                </span>
              }
              onClose={detail.close}
              returnFocusRef={detail.triggerRef}
            >
              {error ? (
                <div className="notice notice--warn" role="alert">
                  {error}
                </div>
              ) : null}
              <RichText text={selectedProposal.rationale} />
              <DetailList
                items={[
                  { label: '영향', value: selectedProposal.riskClass === 'low' ? '위험 낮음' : `${riskLabel(selectedProposal.riskClass)} 관련` },
                  {
                    label: '시험 횟수',
                    value: `${selectedProposal.sampleSize ?? 0}회 / 최소 ${String(selectedProposal.sample.minSampleSize ?? '—')}회`,
                  },
                  { label: '적용 방법', value: selectedProposal.autoPromotable ? '시험을 통과하면 자동 적용' : '관리자가 직접 결정' },
                  { label: '되돌릴 버전', value: selectedProposal.rollbackVersion },
                  ...(selectedProposal.failureReason
                    ? [{ label: '실패·되돌린 이유', value: selectedProposal.failureReason }]
                    : []),
                ]}
              />
              {isAdmin && selectedProposal.state === 'promoted' ? (
                <div className="form">
                  <input
                    className="input"
                    aria-label="되돌리는 이유"
                    placeholder="되돌리는 이유를 적어 주세요"
                    value={rollbackReason}
                    onChange={(event) => setRollbackReason(event.target.value)}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleRollback(selectedProposal)}
                    disabled={busy !== null || !rollbackReason.trim()}
                  >
                    {busy === `rollback:${selectedProposal.id}` ? '되돌리는 중…' : '이전 버전으로 되돌리기'}
                  </button>
                </div>
              ) : null}
            </DetailSheet>
          ) : null}
          </>
        )}
      </section>

      {isAdmin || entity?.role === 'agent' ? (
        <FormDisclosure title="개선 제안 올리기">

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="proposal-kind">
                종류
              </label>
              <select
                id="proposal-kind"
                className="select"
                value={proposalForm.kind}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, kind: event.target.value }))}
              >
                {Object.entries(PROPOSAL_KIND_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="proposal-risk">
                무엇에 영향을 주나요?
              </label>
              <select
                id="proposal-risk"
                className="select"
                value={proposalForm.riskClass}
                onChange={(event) =>
                  setProposalForm((prev) => ({ ...prev, riskClass: event.target.value as LearningRiskClass }))
                }
              >
                {RISK_CLASSES.map((risk) => (
                  <option key={risk} value={risk}>
                    {risk === 'low' ? '위험 낮음' : riskLabel(risk)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="proposal-title">
              제목
            </label>
            <input
              id="proposal-title"
              className="input"
              value={proposalForm.title}
              maxLength={200}
              onChange={(event) => setProposalForm((prev) => ({ ...prev, title: event.target.value }))}
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="proposal-rationale">
              바꾸려는 이유
            </label>
            <textarea
              id="proposal-rationale"
              className="textarea"
              rows={3}
              maxLength={8000}
              value={proposalForm.rationale}
              onChange={(event) => setProposalForm((prev) => ({ ...prev, rationale: event.target.value }))}
            />
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="proposal-metric">
                무엇을 재나요?
              </label>
              <input
                id="proposal-metric"
                className="input"
                value={proposalForm.metric}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, metric: event.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="proposal-baseline">
                지금 값
              </label>
              <input
                id="proposal-baseline"
                className="input"
                type="number"
                step="0.01"
                value={proposalForm.baselineValue}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, baselineValue: event.target.value }))}
              />
            </div>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="proposal-sample">
                최소 시험 횟수
              </label>
              <input
                id="proposal-sample"
                className="input"
                type="number"
                min={1}
                value={proposalForm.minSample}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, minSample: event.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="proposal-rollback">
                되돌릴 버전
              </label>
              <input
                id="proposal-rollback"
                className="input"
                value={proposalForm.rollbackVersion}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, rollbackVersion: event.target.value }))}
                placeholder="예: directive-v3"
              />
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="proposal-success">
              이러면 성공
            </label>
            <input
              id="proposal-success"
              className="input"
              value={proposalForm.successSummary}
              onChange={(event) => setProposalForm((prev) => ({ ...prev, successSummary: event.target.value }))}
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="proposal-failure">
              이러면 실패
            </label>
            <input
              id="proposal-failure"
              className="input"
              value={proposalForm.failureSummary}
              onChange={(event) => setProposalForm((prev) => ({ ...prev, failureSummary: event.target.value }))}
            />
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="proposal-target">
                대상 기억 ID (선택)
              </label>
              <input
                id="proposal-target"
                className="input"
                value={proposalForm.targetKnowledgeId}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, targetKnowledgeId: event.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="proposal-body">
                바꿀 내용 (선택)
              </label>
              <input
                id="proposal-body"
                className="input"
                value={proposalForm.proposedBody}
                maxLength={32768}
                onChange={(event) => setProposalForm((prev) => ({ ...prev, proposedBody: event.target.value }))}
              />
            </div>
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleSubmitProposal()}
              disabled={
                busy !== null ||
                !proposalForm.title.trim() ||
                !proposalForm.rationale.trim() ||
                !proposalForm.rollbackVersion.trim() ||
                proposalForm.baselineValue.trim() === '' ||
                !proposalForm.successSummary.trim() ||
                !proposalForm.failureSummary.trim()
              }
            >
              {busy === 'proposal' ? '올리는 중…' : '제안 올리기'}
            </button>
          </div>
        </FormDisclosure>
      ) : null}

      <FormDisclosure title="제안을 시험한 결과 입력">
        <p className="card-text">
          시험 횟수가 모자라거나 결과가 나빠졌거나 변경을 멈춘 기간이면 적용되지 않습니다. 판단은 서버가 합니다.
        </p>

        <div className="field">
          <label className="label" htmlFor="evaluate-proposal">
            제안
          </label>
          <select
            id="evaluate-proposal"
            className="select"
            value={evaluateForm.proposalId}
            onChange={(event) => setEvaluateForm((prev) => ({ ...prev, proposalId: event.target.value }))}
          >
            <option value="">선택</option>
            {proposals.map((proposal) => (
              <option key={proposal.id} value={proposal.id}>
                {proposal.title} ({proposalStateLabel(proposal.state)})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-2">
          <div className="field">
            <label className="label" htmlFor="evaluate-sample">
              시험 횟수
            </label>
            <input
              id="evaluate-sample"
              className="input"
              type="number"
              min={0}
              value={evaluateForm.sampleSize}
              onChange={(event) => setEvaluateForm((prev) => ({ ...prev, sampleSize: event.target.value }))}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="evaluate-metric">
              잰 것
            </label>
            <input
              id="evaluate-metric"
              className="input"
              value={evaluateForm.metricName}
              onChange={(event) => setEvaluateForm((prev) => ({ ...prev, metricName: event.target.value }))}
            />
          </div>
        </div>

        <div className="grid grid-2">
          <div className="field">
            <label className="label" htmlFor="evaluate-baseline">
              바꾸기 전 값
            </label>
            <input
              id="evaluate-baseline"
              className="input"
              type="number"
              step="0.01"
              value={evaluateForm.baseline}
              onChange={(event) => setEvaluateForm((prev) => ({ ...prev, baseline: event.target.value }))}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="evaluate-candidate">
              바꾼 뒤 값
            </label>
            <input
              id="evaluate-candidate"
              className="input"
              type="number"
              step="0.01"
              value={evaluateForm.candidate}
              onChange={(event) => setEvaluateForm((prev) => ({ ...prev, candidate: event.target.value }))}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="evaluate-higher">
            <input
              id="evaluate-higher"
              type="checkbox"
              checked={evaluateForm.higherIsBetter}
              onChange={(event) => setEvaluateForm((prev) => ({ ...prev, higherIsBetter: event.target.checked }))}
            />{' '}
            높을수록 좋은 값입니다
          </label>
        </div>

        <div className="field">
          <label className="label" htmlFor="evaluate-note">
            메모 (선택)
          </label>
          <input
            id="evaluate-note"
            className="input"
            value={evaluateForm.note}
            onChange={(event) => setEvaluateForm((prev) => ({ ...prev, note: event.target.value }))}
          />
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleEvaluate()}
            disabled={
              busy !== null ||
              !evaluateForm.proposalId ||
              evaluateForm.sampleSize.trim() === '' ||
              evaluateForm.baseline.trim() === '' ||
              evaluateForm.candidate.trim() === ''
            }
          >
            {busy === 'evaluate' ? '확인하는 중…' : '결과 보내기'}
          </button>
        </div>
      </FormDisclosure>

      <section className="card" aria-labelledby="evaluation-list-title">
        <div className="card-head">
          <h2 className="card-title" id="evaluation-list-title">
            AI 성과
          </h2>
          <span className="badge badge--muted">{evaluations.length}건</span>
        </div>

        {evaluations.length === 0 ? (
          <p className="card-text">기록된 평가가 없습니다.</p>
        ) : (
          <>
          <CompactList label="AI 성과 목록">
            {evaluations.map((evaluation) => (
              <CompactRow
                key={evaluation.id}
                title={evaluation.subjectName ?? evaluation.subjectAgentId}
                status={{
                  label: evaluation.totalScore === null ? '미측정' : `${evaluation.totalScore} / 100`,
                  tone: evaluation.totalScore === null ? 'badge--muted' : 'badge--ok',
                }}
                meta={[
                  `항목 ${Math.round(evaluation.coverage * 100)}% 측정`,
                  `${formatDay(evaluation.periodStart)} ~ ${formatDay(evaluation.periodEnd)}`,
                ]}
                open={detail.selectedId === `evaluation:${evaluation.id}`}
                onOpen={detail.openFrom(`evaluation:${evaluation.id}`)}
              />
            ))}
          </CompactList>
          {selectedEvaluation ? (
            <DetailSheet
              eyebrow="AI 성과"
              title={selectedEvaluation.subjectName ?? selectedEvaluation.subjectAgentId}
              meta={`${formatDay(selectedEvaluation.periodStart)} ~ ${formatDay(selectedEvaluation.periodEnd)}`}
              badge={
                <span className={`badge ${selectedEvaluation.totalScore === null ? 'badge--muted' : 'badge--ok'}`}>
                  {selectedEvaluation.totalScore === null ? '미측정' : `${selectedEvaluation.totalScore} / 100`}
                </span>
              }
              onClose={detail.close}
              returnFocusRef={detail.triggerRef}
            >
              <DetailList
                items={selectedEvaluation.items.map((item: EvaluationItem) => ({
                  label: item.label,
                  value:
                    item.score === null
                      ? '미측정'
                      : `${item.score} / ${item.weight}점${item.measurement === 'measured' ? '' : ` (${measurementLabel(item.measurement)})`}`,
                }))}
              />
              <p className="card-meta">
                {[
                  `전체 항목 중 ${Math.round(selectedEvaluation.coverage * 100)}% 측정`,
                  `업무 ${selectedEvaluation.sampleSize ?? '—'}건 기준`,
                  `평가한 사람 ${selectedEvaluation.evaluatorName ?? '—'}`,
                ].join(' · ')}
              </p>
            </DetailSheet>
          ) : null}
          </>
        )}
      </section>

      {isAdmin ? (
        <FormDisclosure title="AI 성과 기록하기">
          <p className="card-text">확인하지 못한 항목은 ‘미확인’으로 두면 점수 없이 남습니다.</p>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="evaluation-subject">
                평가할 AI
              </label>
              <select
                id="evaluation-subject"
                className="select"
                value={evaluationForm.subjectAgentId}
                onChange={(event) =>
                  setEvaluationForm((prev) => ({ ...prev, subjectAgentId: event.target.value }))
                }
              >
                {agents.length === 0 ? <option value="">등록된 AI 없음</option> : null}
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="evaluation-sample">
                살펴본 업무 수
              </label>
              <input
                id="evaluation-sample"
                className="input"
                type="number"
                min={0}
                value={evaluationForm.sampleSize}
                onChange={(event) => setEvaluationForm((prev) => ({ ...prev, sampleSize: event.target.value }))}
              />
            </div>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="evaluation-start">
                기간 시작
              </label>
              <input
                id="evaluation-start"
                className="input"
                type="date"
                value={evaluationForm.periodStart}
                onChange={(event) => setEvaluationForm((prev) => ({ ...prev, periodStart: event.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="evaluation-end">
                기간 종료
              </label>
              <input
                id="evaluation-end"
                className="input"
                type="date"
                value={evaluationForm.periodEnd}
                onChange={(event) => setEvaluationForm((prev) => ({ ...prev, periodEnd: event.target.value }))}
              />
            </div>
          </div>

          {EVALUATION_KEYS.map((entry) => {
            const draft = evaluationForm.items[entry.key] ?? { score: '', measurement: 'unmeasured' }
            return (
              <div className="grid grid-2" key={entry.key}>
                <div className="field">
                  <label className="label" htmlFor={`evaluation-score-${entry.key}`}>
                    {entry.label} ({entry.weight}점)
                  </label>
                  <input
                    id={`evaluation-score-${entry.key}`}
                    className="input"
                    type="number"
                    min={0}
                    max={entry.weight}
                    value={draft.score}
                    disabled={draft.measurement === 'unmeasured'}
                    onChange={(event) => updateEvaluationItem(entry.key, 'score', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor={`evaluation-measure-${entry.key}`}>
                    {entry.label} 확인 방법
                  </label>
                  <select
                    id={`evaluation-measure-${entry.key}`}
                    className="select"
                    value={draft.measurement}
                    onChange={(event) => updateEvaluationItem(entry.key, 'measurement', event.target.value)}
                  >
                    <option value="measured">측정</option>
                    <option value="estimated">추정</option>
                    <option value="unmeasured">미확인</option>
                  </select>
                </div>
              </div>
            )
          })}

          <div className="field">
            <label className="label" htmlFor="evaluation-task-ids">근거가 되는 완료 업무 ID (선택, 쉼표나 줄바꿈으로 구분)</label>
            <textarea id="evaluation-task-ids" className="textarea" value={evaluationForm.evidenceTaskIds} onChange={event=>setEvaluationForm(prev=>({...prev,evidenceTaskIds:event.target.value}))} />
            <p className="help">이 AI가 평가 기간에 실제로 끝낸 업무만 점수에 반영됩니다.</p>
          </div>
          <div className="field">
            <label className="label" htmlFor="evaluation-note">
              메모 (선택)
            </label>
            <input
              id="evaluation-note"
              className="input"
              value={evaluationForm.note}
              onChange={(event) => setEvaluationForm((prev) => ({ ...prev, note: event.target.value }))}
            />
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleRecordEvaluation()}
              disabled={busy !== null || !evaluationForm.subjectAgentId}
            >
              {busy === 'evaluation' ? '기록 중…' : '성과 저장'}
            </button>
          </div>
        </FormDisclosure>
      ) : null}
    </>
  )
}
