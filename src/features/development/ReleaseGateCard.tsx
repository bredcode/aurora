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
import { ApiFailure, Badge, Empty, Loading, PermissionNote } from '../admin/ui'

const GATE_LABELS: Record<string, string> = {
  pr: 'PR',
  ci: 'CI',
  review: '검수',
  deploy: '배포',
  rollback: '원복',
  smoke: 'Smoke',
}

const STATUS_LABELS: Record<string, string> = {
  pending: '대기',
  passed: '통과',
  failed: '실패',
  skipped: '건너뜀',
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
    prNumber: '8',
    commitSha: '',
    branch: 'feat/p7-quota-backup-release',
    environment: 'ci',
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
        setMessage('게이트 기록을 남겼습니다.')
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
          배포·원복 게이트 기록
        </h2>
        <Badge tone={data?.rollbackAfterLastDeploy === true ? 'badge--warn' : 'badge--muted'}>
          {data?.lastPassedDeployAt ? `마지막 배포 ${formatTime(data.lastPassedDeployAt)}` : '배포 기록 없음'}
        </Badge>
      </div>

      <ApiFailure error={list.error ?? failure} />
      {list.loading && !data ? <Loading label="게이트 이력을 불러오는 중…" /> : null}
      {message ? (
        <p className="notice" role="status">
          {message}
        </p>
      ) : null}

      {data ? (
        <>
          <p className="card-text">
            마지막 통과 배포 커밋 <code className="code-inline">{data.lastPassedDeployCommit ?? '—'}</code> · 마지막 원복{' '}
            {data.lastPassedRollbackAt ? formatTime(data.lastPassedRollbackAt) : '없음'} ·{' '}
            {data.rollbackAfterLastDeploy === null
              ? '배포 기록이 없어 원복 여부를 말하지 않습니다.'
              : data.rollbackAfterLastDeploy
                ? '마지막 배포 뒤에 원복이 기록되었습니다.'
                : '마지막 배포 뒤 원복 기록은 없습니다.'}
          </p>

          {data.gates.length === 0 ? (
            <Empty>기록된 배포·원복·CI 게이트가 없습니다.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">종류</th>
                    <th scope="col">상태</th>
                    <th scope="col">PR</th>
                    <th scope="col">커밋</th>
                    <th scope="col">환경</th>
                    <th scope="col">요약</th>
                    <th scope="col">시각</th>
                  </tr>
                </thead>
                <tbody>
                  {data.gates.map((gate: ReleaseGate) => (
                    <tr key={gate.id}>
                      <td>{GATE_LABELS[gate.gateType] ?? gate.gateType}</td>
                      <td>
                        <Badge tone={statusBadge(gate.status)}>{STATUS_LABELS[gate.status] ?? gate.status}</Badge>
                      </td>
                      <td>{gate.prNumber ?? '—'}</td>
                      <td>
                        <code className="code-inline">{gate.commitSha ?? '—'}</code>
                      </td>
                      <td>{gate.environment ?? '—'}</td>
                      <td>
                        {gate.summary}
                        {gate.evidence.length > 0 ? <span className="card-meta"> · 증거 {gate.evidence.length}건</span> : null}
                      </td>
                      <td>{formatTime(gate.recordedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="form">
            <h3 className="card-title">게이트 기록 추가</h3>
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
                  커밋{needsDeploy ? ' (배포·원복 필수)' : ''}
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
                  환경{needsDeploy ? ' (배포·원복 필수)' : ''}
                </label>
                <select
                  id="gate-env"
                  className="select"
                  value={form.environment}
                  onChange={(event) => setForm({ ...form, environment: event.target.value })}
                >
                  <option value="">—</option>
                  <option value="local">local</option>
                  <option value="ci">ci</option>
                  <option value="preview">preview</option>
                  <option value="staging">staging</option>
                  <option value="production">production</option>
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
              {busy ? '기록하는 중…' : '게이트 기록 저장'}
            </button>
            {!canRecord ? (
              <PermissionNote>
                요약과 필수 항목({needsPr ? 'PR 번호' : '커밋'})이 맞아야 서버가 기록합니다.
              </PermissionNote>
            ) : null}
          </div>
        </>
      ) : null}

      {!list.loading && !data && !list.error ? <Empty>게이트 이력을 불러오지 못했습니다.</Empty> : null}
      <PermissionNote>{data?.note ?? 'GitHub Actions 로그가 원본이며, 이 화면은 배포를 실행하지 않습니다.'}</PermissionNote>
    </section>
  )
}
