import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  auroraApi,
  type ApiEnvelope,
  type ReleaseGate,
  type ReleaseGateListData,
  type ReleaseGateType,
} from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { ApiFailure, Badge, Empty, FormDisclosure, Loading, PermissionNote } from '../admin/ui'

const GATE_LABELS: Record<string, string> = {
  pr: 'PR',
  ci: '자동 검사',
  review: '검수',
  deploy: '배포',
  rollback: '되돌리기',
  smoke: '화면 점검',
}

const ENVIRONMENT_LABELS: Record<string, string> = {
  local: '내 PC',
  ci: '자동 검사',
  preview: '미리보기',
  staging: '시험 서버',
  production: '운영',
}

const STATUS_LABELS: Record<string, string> = {
  pending: '대기',
  passed: '통과',
  failed: '실패',
  skipped: '건너뜀',
}

/** Evidence is free-form JSON; only a plain https address becomes a link. */
function evidenceLinks(gate: ReleaseGate): string[] {
  return gate.evidence
    .map((item) => (item as { url?: unknown } | null)?.url)
    .filter((url): url is string => typeof url === 'string' && url.startsWith('https://'))
}

function statusBadge(status: string): string {
  if (status === 'passed') return 'badge--ok'
  if (status === 'failed') return 'badge--danger'
  if (status === 'pending') return 'badge--wait'
  return 'badge--muted'
}

/**
 * `/development` — the T25 record of PR·CI·review·deploy·rollback evidence.
 *
 * A static page has no GitHub token, so it does not read CI. What it can do is
 * keep the decision trail: which commit passed which check, who deployed, and
 * whether a rollback followed. Evidence is a URL list; the server refuses a
 * summary or evidence that looks like a credential.
 */
export function ReleaseGateCard({ client }: { client: SupabaseClient }) {
  const list = useEnvelope<ReleaseGateListData>(client, 'release-gates', () =>
    auroraApi.listReleaseGates(client, { limit: 25 }),
  )

  const [form, setForm] = useState({
    gateType: 'pr' as ReleaseGateType,
    status: 'passed',
    prNumber: '',
    commitSha: '',
    branch: '',
    environment: '',
    summary: '',
    evidence: '',
    note: '',
  })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ApiEnvelope<unknown> | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const data = list.data
  const needsPr = form.gateType === 'pr' || form.gateType === 'ci' || form.gateType === 'review'
  const needsDeploy = form.gateType === 'deploy' || form.gateType === 'rollback'
  const commitValid = form.commitSha.trim() === '' || /^[0-9a-f]{7,40}$/i.test(form.commitSha.trim())
  const prValid = !needsPr || Number(form.prNumber) > 0
  const deployValid = !needsDeploy || (/^[0-9a-f]{7,40}$/i.test(form.commitSha.trim()) && form.environment.length > 0)
  const canRecord = form.summary.trim().length > 0 && commitValid && prValid && deployValid

  const save = async () => {
    setBusy(true)
    setFailure(null)
    setMessage(null)
    try {
      const evidence = form.evidence
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => ({ url: line }))
      const answer = await auroraApi.recordReleaseGate(client, {
        gateType: form.gateType,
        status: form.status as 'pending' | 'passed' | 'failed' | 'skipped',
        summary: form.summary.trim(),
        prNumber: form.prNumber.trim() ? Number(form.prNumber) : null,
        commitSha: form.commitSha.trim() ? form.commitSha.trim().toLowerCase() : null,
        branch: form.branch.trim() || null,
        environment: form.environment.trim()
          ? (form.environment.trim() as 'local' | 'ci' | 'staging' | 'production' | 'preview')
          : null,
        evidence,
        note: form.note.trim() || null,
      })
      if (answer.ok) {
        setMessage('배포 기록을 남겼습니다.')
        setForm((current) => ({ ...current, summary: '', evidence: '', note: '' }))
        list.reload()
      } else {
        setFailure(answer)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" aria-labelledby="dev-gates-title">
      <div className="card-head">
        <h2 id="dev-gates-title" className="card-title">
          배포 기록
        </h2>
        <Badge tone={data?.rollbackAfterLastDeploy === true ? 'badge--warn' : 'badge--muted'}>
          {data?.lastPassedDeployAt ? `마지막 배포 ${formatTime(data.lastPassedDeployAt)}` : '배포 기록 없음'}
        </Badge>
      </div>

      <ApiFailure error={list.error ?? failure} />
      {list.loading && !data ? <Loading label="배포 기록을 불러오는 중…" /> : null}
      {message ? (
        <p className="notice" role="status">
          {message}
        </p>
      ) : null}

      {data ? (
        <>
          <p className="card-text">
            {data.rollbackAfterLastDeploy === null ? (
              '아직 배포 기록이 없습니다.'
            ) : (
              <>
                마지막으로 배포한 커밋 <code className="code-inline">{data.lastPassedDeployCommit ?? '—'}</code>.{' '}
                {data.rollbackAfterLastDeploy
                  ? `그 뒤 ${formatTime(data.lastPassedRollbackAt)}에 되돌렸습니다.`
                  : '그 뒤 되돌린 기록은 없습니다.'}
              </>
            )}
          </p>

          {data.gates.length === 0 ? (
            <Empty>기록이 없습니다. 배포하거나 되돌린 뒤 아래에서 남겨 두세요.</Empty>
          ) : (
            <ul className="list" aria-label="배포 기록">
              {data.gates.map((gate: ReleaseGate) => (
                <li key={gate.id} className="history-item">
                  <span className="list-row-head">
                    <strong>{GATE_LABELS[gate.gateType] ?? gate.gateType}</strong>
                    <Badge tone={statusBadge(gate.status)}>{STATUS_LABELS[gate.status] ?? gate.status}</Badge>
                  </span>
                  <span>{gate.summary}</span>
                  <span className="todo-meta">
                    {[
                      formatTime(gate.recordedAt),
                      gate.prNumber ? `PR ${gate.prNumber}번` : null,
                      gate.commitSha ? `커밋 ${gate.commitSha.slice(0, 7)}` : null,
                      gate.environment ? (ENVIRONMENT_LABELS[gate.environment] ?? gate.environment) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {evidenceLinks(gate).map((url, index) => (
                    <a key={url} href={url} target="_blank" rel="noreferrer noopener">
                      증거 {index + 1}
                    </a>
                  ))}
                </li>
              ))}
            </ul>
          )}

          <FormDisclosure title="배포 기록 추가">
            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="gate-type">
                  종류
                </label>
                <select
                  id="gate-type"
                  className="select"
                  value={form.gateType}
                  onChange={(event) => setForm({ ...form, gateType: event.target.value as ReleaseGateType })}
                >
                  {Object.entries(GATE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="gate-status">
                  상태
                </label>
                <select
                  id="gate-status"
                  className="select"
                  value={form.status}
                  onChange={(event) => setForm({ ...form, status: event.target.value })}
                >
                  {Object.entries(STATUS_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="gate-pr">
                  PR 번호{needsPr ? ' (필수)' : ''}
                </label>
                <input
                  id="gate-pr"
                  className="input"
                  type="number"
                  min={1}
                  value={form.prNumber}
                  onChange={(event) => setForm({ ...form, prNumber: event.target.value })}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="gate-commit">
                  커밋{needsDeploy ? ' (배포·되돌리기 필수)' : ''}
                </label>
                <input
                  id="gate-commit"
                  className="input"
                  value={form.commitSha}
                  onChange={(event) => setForm({ ...form, commitSha: event.target.value })}
                  placeholder="7~40자리 hex"
                />
                {!commitValid ? <p className="help">7~40자리 hex가 아닙니다.</p> : null}
              </div>
              <div className="field">
                <label className="label" htmlFor="gate-branch">
                  브랜치
                </label>
                <input
                  id="gate-branch"
                  className="input"
                  value={form.branch}
                  onChange={(event) => setForm({ ...form, branch: event.target.value })}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="gate-env">
                  환경{needsDeploy ? ' (배포·되돌리기 필수)' : ''}
                </label>
                <select
                  id="gate-env"
                  className="select"
                  value={form.environment}
                  onChange={(event) => setForm({ ...form, environment: event.target.value })}
                >
                  <option value="">고르지 않음</option>
                  {Object.entries(ENVIRONMENT_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label className="label" htmlFor="gate-summary">
                요약 (비밀값 금지)
              </label>
              <input
                id="gate-summary"
                className="input"
                value={form.summary}
                maxLength={1000}
                onChange={(event) => setForm({ ...form, summary: event.target.value })}
                placeholder="lint·typecheck·test·build 통과"
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="gate-evidence">
                증거 URL (한 줄에 하나)
              </label>
              <textarea
                id="gate-evidence"
                className="textarea"
                value={form.evidence}
                onChange={(event) => setForm({ ...form, evidence: event.target.value })}
                placeholder="https://github.com/bredcode/aurora/actions/runs/…"
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="gate-note">
                메모
              </label>
              <input
                id="gate-note"
                className="input"
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
              />
            </div>
            <button type="button" className="btn" onClick={() => void save()} disabled={busy || !canRecord}>
              {busy ? '기록하는 중…' : '기록 저장'}
            </button>
            {!canRecord ? (
              <PermissionNote>
                요약과 필수 항목({needsPr ? 'PR 번호' : '커밋'})이 맞아야 서버가 기록합니다.
              </PermissionNote>
            ) : null}
          </FormDisclosure>
        </>
      ) : null}

      {!list.loading && !data && !list.error ? <Empty>배포 기록을 불러오지 못했습니다.</Empty> : null}
      <PermissionNote>확인한 것을 직접 적어 두는 곳입니다. 자동 검사 결과의 원본은 GitHub Actions입니다.</PermissionNote>
    </section>
  )
}
