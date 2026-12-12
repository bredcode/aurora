/**
 * Small building blocks shared by the admin menus.
 *
 * They keep three promises visible on every screen: a failed request shows the
 * server's code and message instead of an empty page, a loading list says it is
 * loading, and a list with no rows says why it is empty. No component invents a
 * number to fill a gap.
 */
import type { CSSProperties, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { ApiEnvelope } from '../../lib/auroraApi'
import type { OperatorState } from '../../lib/useOperator'

export function PageHeader({
  eyebrow,
  title,
  lead,
  actions,
}: {
  /** Group name; omitted when the title already says it (D-064). */
  eyebrow?: string
  title: string
  lead?: ReactNode
  actions?: ReactNode
}) {
  return (
    <section className="page-head" aria-labelledby="page-title">
      {eyebrow ? <p className="page-eyebrow">{eyebrow}</p> : null}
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

export interface FilterChipOption {
  value: string
  label: string
  count?: number
}

/**
 * The status/period filter of a list screen (D-064).
 *
 * A row of chips that scrolls sideways on a phone instead of wrapping into a
 * tall block, so the list itself stays the first thing under the header. Every
 * chip is a real button with `aria-pressed`; the count is only shown when the
 * server gave one.
 */
export function FilterChips({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: FilterChipOption[]
  value: string
  onChange: (next: string) => void
}) {
  return (
    <div className="chip-scroller" role="group" aria-label={label}>
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value || 'all'}
            type="button"
            className={`filter-chip${active ? ' filter-chip--on' : ''}`}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
          >
            {option.label}
            {typeof option.count === 'number' ? <span className="filter-chip-count">{option.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  const words = trimmed.split(/\s+/).filter(Boolean)
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join('')
  return (Array.from(words[0])[0] ?? '') + (Array.from(words[1])[0] ?? '')
}

function hueOf(name: string): number {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) % 360
  return hash
}

/**
 * Initials avatar for an AI worker or a person.
 *
 * There is no uploaded picture anywhere in this system, so the avatar is drawn
 * from the name itself: two letters and a stable hue. It is decoration — the
 * name is always next to it in text, so a missing or square avatar never hides
 * who the row is about.
 */
export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  return (
    <span
      className={`avatar avatar--${size}`}
      style={{ '--avatar-hue': hueOf(name) } as CSSProperties}
      aria-hidden="true"
    >
      {initialsOf(name)}
    </span>
  )
}

/**
 * A label/value list for review details (approval target, cost, expiry …).
 * A value that the server did not send is shown as its own sentence, never as a
 * reassuring default (AGENTS.md §3).
 */
export function DetailList({ items }: { items: { label: string; value: ReactNode; tone?: string }[] }) {
  return (
    <dl className="detail-list">
      {items.map((item) => (
        <div className="detail-row" key={item.label}>
          <dt>{item.label}</dt>
          <dd className={item.tone ?? undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  )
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
