import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type ResourceBudgetData } from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { formatBytes, formatPercent } from '../admin/labels'
import { ApiFailure, Badge, Empty, Loading, PermissionNote, Stat } from '../admin/ui'

const STAGE_LABELS: Record<string, string> = {
  normal: '정상 (50% 미만)',
  review_cleanup: '정리 검토 (60%)',
  archive_start: '장기 보관 시작 (70%)',
  backup_cleanup: '백업 검증 후 정리 (80~90%)',
  protect_mode: '보호 모드 (90% 이상)',
  over_limit: '무료 한도 초과',
  unobserved: '미관측',
}

function stageLabel(stage: string | null | undefined): string {
  if (!stage) return '—'
  return STAGE_LABELS[stage] ?? stage
}

/**
 * `/ops` — §13.1 free-quota budget, stage and protect-mode gate (T19).
 *
 * The manual switch is the only control here: turning protection on needs a
 * reason and writes an audit event; turning it off does the same. The automatic
 * 90% stage is computed from the observed database size on every read and
 * cannot be switched off from a screen.
 */
export function ResourceBudgetCard({ client, onChanged }: { client: SupabaseClient; onChanged?: () => void }) {
  const budget = useEnvelope<ResourceBudgetData>(client, 'resource-budget', () =>
    auroraApi.getResourceBudget(client),
  )
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ApiEnvelope<unknown> | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const data = budget.data

  const setProtect = async (active: boolean) => {
    setBusy(true)
    setFailure(null)
    setMessage(null)
    try {
      const answer = await auroraApi.setProtectMode(client, { active, reason: active ? reason.trim() : null })
      if (answer.ok) {
        setMessage(active ? '보호 모드를 켰습니다.' : '보호 모드를 껐습니다.')
        setReason('')
        budget.reload()
        onChanged?.()
      } else {
        setFailure(answer)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" aria-labelledby="ops-budget-title">
      <div className="card-head">
        <h2 id="ops-budget-title" className="card-title">
          무료 한도·보호 모드
        </h2>
        {data ? (
          <Badge tone={data.protectMode.active ? 'badge--danger' : 'badge--ok'}>
            {data.protectMode.active ? '보호 모드 켜짐' : '정상'}
          </Badge>
        ) : null}
      </div>

      <ApiFailure error={budget.error ?? failure} />
      {budget.loading && !data ? <Loading label="자원 예산을 계산하는 중…" /> : null}
      {message ? (
        <p className="notice" role="status">
          {message}
        </p>
      ) : null}

      {data ? (
        <>
          <div className="stat-row">
            <Stat
              label="DB 사용률"
              value={formatPercent(data.db.percent)}
              hint={`${formatBytes(data.db.observedBytes)} / ${formatBytes(data.db.limitBytes)}`}
            />
            <Stat label="단계" value={stageLabel(data.db.stage)} hint="50·60·70·80·90% 기준" />
            <Stat
              label="보호 모드 원인"
              value={
                data.protectMode.source === 'manual'
                  ? '수동'
                  : data.protectMode.source === 'auto_db_ratio'
                    ? '자동 (용량)'
                    : data.protectMode.source === 'auto_and_manual'
                      ? '자동 + 수동'
                      : '없음'
              }
              hint={data.protectMode.manual.updatedAt ? `수동 변경 ${formatTime(data.protectMode.manual.updatedAt)}` : '수동 변경 없음'}
            />
            <Stat
              label="검증된 백업"
              value={data.backup.verifiedManifestId ? '있음' : '없음'}
              hint={data.backup.verifiedExportAt ? `export ${formatTime(data.backup.verifiedExportAt)}` : data.backup.note}
            />
          </div>

          <div className="progress" role="img" aria-label={`DB 사용률 ${formatPercent(data.db.percent)}`}>
            <span
              className={`progress-bar progress-bar--${data.protectMode.active ? 'protect' : 'normal'}`}
              style={{ width: `${Math.min(100, Math.max(0, data.db.percent ?? 0))}%` }}
            />
          </div>
          <p className="card-meta">{data.db.limitSource}</p>
          <p className="card-text">{data.protectMode.note}</p>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">게이트</th>
                  <th scope="col">상태</th>
                  <th scope="col">집행 지점</th>
                  <th scope="col">설명</th>
                </tr>
              </thead>
              <tbody>
                {data.gates.map((gate) => (
                  <tr key={gate.category}>
                    <td>{gate.label}</td>
                    <td>
                      <Badge tone={gate.allowed ? 'badge--ok' : 'badge--danger'}>
                        {gate.allowed ? '허용' : '차단'}
                      </Badge>
                    </td>
                    <td>
                      <code className="code-inline">{gate.enforcedBy}</code>
                    </td>
                    <td>{gate.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="form">
            {data.protectMode.active ? (
              <div className="btn-row">
                <button type="button" className="btn" onClick={() => void setProtect(false)} disabled={busy}>
                  {busy ? '바꾸는 중…' : '보호 모드 끄기'}
                </button>
                <span className="muted">
                  자동 보호 모드(용량 90%)는 용량을 줄이지 않으면 꺼지지 않습니다. 수동 보호 모드만 여기서 끕니다.
                </span>
              </div>
            ) : (
              <>
                <div className="field">
                  <label className="label" htmlFor="protect-reason">
                    보호 모드를 켜는 이유 (필수)
                  </label>
                  <input
                    id="protect-reason"
                    className="input"
                    value={reason}
                    maxLength={500}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="예: 무료 500MB의 85%에 도달해 정리 전까지 신규 업무 중지"
                  />
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void setProtect(true)}
                  disabled={busy || reason.trim().length === 0}
                >
                  {busy ? '켜는 중…' : '보호 모드 켜기'}
                </button>
                {reason.trim().length === 0 ? (
                  <PermissionNote>이유를 적기 전에는 서버가 거절하므로 버튼을 비활성으로 둡니다.</PermissionNote>
                ) : null}
              </>
            )}
          </div>

          <ul className="list">
            {data.nextSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>

          <p className="card-meta">
            공급자 쿼터:{' '}
            {data.providerQuotas
              .map((quota) => `${quota.name}=${quota.state}`)
              .join(' · ')}
          </p>
        </>
      ) : null}

      {!budget.loading && !data && !budget.error ? <Empty>예산을 불러오지 못했습니다.</Empty> : null}
      <PermissionNote>
        관측 시각 {data ? formatTime(data.observedAt) : '—'}. 이 서버는 DB 크기만 측정하며, egress·Storage·Edge·CI·호스팅
        사용량은 대시보드 확인 전까지 미확인으로 둡니다.
      </PermissionNote>
    </section>
  )
}
