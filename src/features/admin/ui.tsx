/**
 * Small building blocks shared by the admin menus.
 *
 * They keep three promises visible on every screen: a failed request shows the
 * server's code and message instead of an empty page, a loading list says it is
 * loading, and a list with no rows says why it is empty. No component invents a
 * number to fill a gap.
 */
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { ApiEnvelope } from '../../lib/auroraApi'
import type { OperatorState } from '../../lib/useOperator'

export function PageHeader({
  eyebrow,
  title,
  lead,
  actions,
}: {
  eyebrow: string
  title: string
  lead?: ReactNode
  actions?: ReactNode
}) {
  return (
    <section className="page-head" aria-labelledby="page-title">
      <p className="page-eyebrow">{eyebrow}</p>
      <h1 id="page-title" className="page-title">
        {title}
      </h1>
      {lead ? <p className="page-lead">{lead}</p> : null}
      {actions ? <div className="btn-row">{actions}</div> : null}
    </section>
  )
}

export function Badge({ tone = 'badge--muted', children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>
}

export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  tone?: string
}) {
  return (
    <article className={`stat ${tone ?? ''}`.trim()}>
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
      {hint ? <p className="stat-hint">{hint}</p> : null}
    </article>
  )
}

/**
 * The one place a failed envelope becomes readable text. `code` is the server's
 * code (for example SCHEMA_NOT_PUBLISHED), kept verbatim.
 */
export function ApiFailure({ error }: { error: ApiEnvelope<unknown> | null }) {
  if (!error) return null
  return (
    <div className="notice notice--warn" role="alert">
      <strong>{error.code}</strong> · {error.message}
    </div>
  )
}

export function Loading({ label = '불러오는 중…' }: { label?: string }) {
  return (
    <p className="muted" role="status">
      {label}
    </p>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty-state">{children}</p>
}

export function Pager({
  total,
  offset,
  limit,
  nextOffset,
  onOffset,
}: {
  total: number
  offset: number
  limit: number
  nextOffset: number | null
  onOffset: (next: number) => void
}) {
  const page = Math.floor(offset / Math.max(1, limit)) + 1
  const pages = Math.max(1, Math.ceil(total / Math.max(1, limit)))
  return (
    <div className="pager" role="group" aria-label="페이지 이동">
      <button type="button" className="btn" onClick={() => onOffset(Math.max(0, offset - limit))} disabled={offset <= 0}>
        이전
      </button>
      <span className="muted">
        {page} / {pages} · {total}건
      </span>
      <button
        type="button"
        className="btn"
        onClick={() => onOffset(offset + limit)}
        disabled={nextOffset === null}
      >
        다음
      </button>
    </div>
  )
}

export function PermissionNote({ children }: { children: ReactNode }) {
  return <p className="help">{children}</p>
}

/**
 * The identity gate every admin menu shares.
 *
 * It explains the state instead of hiding it: missing public config, no session,
 * an Auth user without an entity, or a role the server will refuse. A screen is
 * never shown with an action the API would reject; the refusal text comes with
 * the role the server actually returned.
 */
export function AdminGate({ operator, children }: { operator: OperatorState; children: ReactNode }) {
  if (!operator.env.configured) {
    return (
      <div className="notice notice--warn" role="alert">
        Supabase 공개 설정이 없어 이 화면은 비활성 상태입니다. <code>VITE_SUPABASE_URL</code>과{' '}
        <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>를 설정한 뒤 다시 빌드해야 합니다.
      </div>
    )
  }
  if (operator.loading) return <Loading label="세션과 엔티티를 확인하는 중…" />
  if (!operator.session) {
    return (
      <div className="notice notice--warn" role="alert">
        로그인이 필요합니다. <Link to="/login">관리자 로그인</Link> 뒤에 다시 열어 주세요.
      </div>
    )
  }
  if (operator.identityError) {
    return (
      <div className="notice notice--warn" role="alert">
        {operator.identityError}
      </div>
    )
  }
  if (!operator.entity) return <Loading label="엔티티를 확인하는 중…" />
  if (!operator.isAdmin) {
    return (
      <div className="notice notice--warn" role="alert">
        이 화면은 관리자(owner)만 조회합니다. 현재 역할: <strong>{operator.entity.role}</strong>. 화면 숨김은 권한이
        아니며, 서버 RPC도 같은 요청을 거절합니다.
      </div>
    )
  }
  return <>{children}</>
}
