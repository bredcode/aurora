import type { BindingSummary } from '../../lib/auroraApi'
import {
  availabilityBadge,
  availabilityLabel,
  formatTime,
  lifecycleBadge,
  lifecycleLabel,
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
          연결된 바인딩
        </h2>
        <span className={`badge ${note ? 'badge--warn' : bindings.length > 0 ? 'badge--ok' : 'badge--muted'}`}>
          {note ? '조회 오류' : `${bindings.length}건`}
        </span>
      </div>

      {note ? (
        <p className="error-text" role="alert">
          바인딩을 읽지 못했습니다. {note}
        </p>
      ) : null}

      {!note && bindings.length === 0 ? (
        <p className="card-text">
          {emptyText ??
            '이 계정에 연결된 바인딩이 없습니다. 앱·계정·바인딩 등록은 관리자가 SQL 시드(supabase/seed/0002_app_bindings.sql.example)로 한 번 수행합니다.'}
        </p>
      ) : null}

      {bindings.length > 0 ? (
        <ul className="list">
          {bindings.map((binding) => (
            <li key={binding.id}>
              <strong>{binding.name}</strong> · {binding.appName ?? '앱 미지정'} /{' '}
              {binding.accountLabel ?? '계정 미지정'}{' '}
              <span className={`badge ${lifecycleBadge(binding.lifecycle)}`}>
                {lifecycleLabel(binding.lifecycle)}
              </span>{' '}
              <span className={`badge ${availabilityBadge(binding.availability)}`}>
                {availabilityLabel(binding.availability)}
              </span>
              <div className="task-meta">
                실행 방식 {binding.mode ?? '미확인'} · 바인딩 ID{' '}
                <span className="code-inline">{binding.id}</span>
                {binding.quotaGroup ? ` · quota group ${binding.quotaGroup}` : ''}
                {binding.userDisabled ? ' · 사용자가 끈 상태' : ''}
              </div>
              <div className="task-meta">
                마지막 관측 {formatTime(binding.availabilityObservedAt)} (KST) · 마지막 접속{' '}
                {formatTime(binding.lastContactAt)} · 다음 예약 미확인(앱 자체 예약)
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      <p className="help">
        lifecycle은 연결 허용 여부, availability는 최근 관측값입니다. 관측이 오래되면 그대로 ‘오래됨’으로
        표시하며, 가용성이 계속 보장된다는 뜻이 아닙니다.
      </p>
    </section>
  )
}
