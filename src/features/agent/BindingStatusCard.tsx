import { TechnicalDetails } from '../admin/ui'
import type { BindingSummary } from '../../lib/auroraApi'
import {
  availabilityBadge,
  availabilityLabel,
  formatTime,
  lifecycleBadge,
  lifecycleLabel,
  modeLabel,
} from './agentLabels'

export interface BindingStatusCardProps {
  bindings: BindingSummary[]
  note: string | null
  /** Shown when the account has no binding rows yet. */
  emptyText?: string
}

/**
 * "내 상태" — the bindings this executor may work through (§9.3).
 * Lifecycle and availability are shown apart on purpose: `active` says the
 * connection is allowed, `available_observed` only says when it was last seen.
 */
export function BindingStatusCard({ bindings, note, emptyText }: BindingStatusCardProps) {
  return (
    <section className="card" aria-labelledby="binding-title">
      <div className="card-head">
        <h2 className="card-title" id="binding-title">
          내 AI 연결
        </h2>
        <span className={`badge ${note ? 'badge--warn' : bindings.length > 0 ? 'badge--ok' : 'badge--muted'}`}>
          {note ? '조회 오류' : `${bindings.length}건`}
        </span>
      </div>

      {note ? (
        <p className="error-text" role="alert">
          연결을 읽지 못했습니다. {note}
        </p>
      ) : null}

      {!note && bindings.length === 0 ? (
        <p className="card-text">
          {emptyText ??
            '이 계정에 연결된 AI 앱이 없습니다. 관리자가 앱 연결 화면에서 등록하면 여기에 보입니다.'}
        </p>
      ) : null}

      {bindings.length > 0 ? (
        <ul className="list">
          {bindings.map((binding) => (
            <li key={binding.id}>
              <strong>{binding.appName ?? binding.name}</strong> · {binding.accountLabel ?? '계정 미지정'}{' '}
              <span className={`badge ${lifecycleBadge(binding.lifecycle)}`}>
                {lifecycleLabel(binding.lifecycle)}
              </span>{' '}
              <span className={`badge ${availabilityBadge(binding.availability)}`}>
                {availabilityLabel(binding.availability)}
              </span>
              <div className="task-meta">
                마지막 접속 {formatTime(binding.lastContactAt)}
                {binding.userDisabled ? ' · 관리자가 끈 상태' : ''}
              </div>
              <TechnicalDetails>
                <div className="task-meta">
                  {binding.name} · {modeLabel(binding.mode)} · 상태 확인 {formatTime(binding.availabilityObservedAt)}
                  {binding.quotaGroup ? ` · 한도 묶음 ${binding.quotaGroup}` : ''}
                </div>
                <div className="task-meta">
                  연결 ID <span className="code-inline">{binding.id}</span>
                </div>
              </TechnicalDetails>
            </li>
          ))}
        </ul>
      ) : null}

    </section>
  )
}
