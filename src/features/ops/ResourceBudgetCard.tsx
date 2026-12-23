import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type ResourceBudgetData } from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { formatBytes, formatPercent } from '../admin/labels'
import { ApiFailure, Badge, DetailList, Empty, Loading, PermissionNote, Stat } from '../admin/ui'

const STAGE_LABELS: Record<string, string> = {
  normal: '정상 (50% 미만)',
  review_cleanup: '정리 검토 (60%)',
  archive_start: '장기 보관 시작 (70%)',
  backup_cleanup: '백업 검증 후 정리 (80~90%)',
  protect_mode: '보호 모드 (90% 이상)',
  over_limit: '무료 한도 초과',
  unobserved: '미관측',
}

const QUOTA_LABELS: Record<string, string> = {
  database: 'DB 크기',
  egress: '데이터 전송량',
  storage: '파일 저장소',
  edgeFunctionCalls: 'Edge 함수 호출',
  ciMinutes: 'GitHub 검사 시간',
  hostingBuilds: '사이트 빌드 횟수',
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
          무료 용량·보호 모드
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
            <Stat label="단계" value={stageLabel(data.db.stage)} />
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
              hint={data.protectMode.manual.updatedAt ? `직접 바꾼 때 ${formatTime(data.protectMode.manual.updatedAt)}` : undefined}
            />
            <Stat
              label="검증된 백업"
              value={data.backup.verifiedManifestId ? '있음' : '없음'}
              hint={data.backup.verifiedExportAt ? formatTime(data.backup.verifiedExportAt) : data.backup.note}
            />
          </div>

          <div className="progress" role="img" aria-label={`DB 사용률 ${formatPercent(data.db.percent)}`}>
            <span
              className={`progress-bar progress-bar--${data.protectMode.active ? 'protect' : 'normal'}`}
              style={{ width: `${Math.min(100, Math.max(0, data.db.percent ?? 0))}%` }}
            />
          </div>
          <p className="card-text">{data.protectMode.note}</p>

          <ul className="bullet-list">
            {data.nextSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>

          <h3 className="card-title">보호 모드가 막는 일</h3>
          <ul className="list">
            {data.gates.map((gate) => (
              <li key={gate.category} className="history-item">
                <span className="list-row-head">
                  <strong>{gate.label}</strong>
                  <Badge tone={gate.allowed ? 'badge--ok' : 'badge--danger'}>{gate.allowed ? '허용' : '차단'}</Badge>
                </span>
                <span className="todo-meta">{gate.note}</span>
              </li>
            ))}
          </ul>

          <div className="form">
            {data.protectMode.active ? (
              <div className="btn-row">
                <button type="button" className="btn" onClick={() => void setProtect(false)} disabled={busy}>
                  {busy ? '바꾸는 중…' : '보호 모드 끄기'}
                </button>
                <span className="muted">
                  직접 켠 보호 모드만 여기서 끌 수 있습니다. 용량이 90%를 넘어 저절로 켜진 것은 용량을 줄여야 꺼집니다.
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

          <details className="details">
            <summary>기술 정보</summary>
            <DetailList
              items={[
                { label: '한도 근거', value: data.db.limitSource },
                ...data.providerQuotas.map((quota) => ({
                  label: QUOTA_LABELS[quota.name] ?? quota.name,
                  value: quota.state === 'observed' ? '서버가 측정함' : '미확인 — Supabase·GitHub 화면에서 확인',
                })),
                ...data.gates.map((gate) => ({ label: gate.label, value: gate.enforcedBy })),
              ]}
            />
          </details>
        </>
      ) : null}

      {!budget.loading && !data && !budget.error ? <Empty>예산을 불러오지 못했습니다.</Empty> : null}
      <p className="card-meta">{data ? formatTime(data.observedAt) : '—'} 기준. 서버는 DB 크기만 잴 수 있습니다.</p>
    </section>
  )
}
