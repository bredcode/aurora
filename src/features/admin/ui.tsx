/**
 * Small building blocks shared by the admin menus.
 *
 * They keep three promises visible on every screen: a failed request shows the
 * server's code and message instead of an empty page, a loading list says it is
 * loading, and a list with no rows says why it is empty. No component invents a
 * number to fill a gap.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import type { ApiEnvelope } from '../../lib/auroraApi'
import type { OperatorState } from '../../lib/useOperator'
import { useMediaQuery } from '../../lib/useMediaQuery'

/** The single phone breakpoint of the shell (D-063); the detail sheet follows it. */
const PHONE_QUERY = '(max-width: 900px)'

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
  const phone = useMediaQuery(PHONE_QUERY)
  const [showGuide, setShowGuide] = useState(false)
  return (
    <section className="page-head" aria-labelledby="page-title">
      {eyebrow && !phone ? <p className="page-eyebrow">{eyebrow}</p> : null}
      <div className="section-head">
        <h1 id="page-title" className="page-title">{title}</h1>
        {phone && lead ? (
          <button
            type="button"
            className="guide-toggle"
            aria-expanded={showGuide}
            aria-controls="page-guide"
            onClick={() => setShowGuide(!showGuide)}
          >
            도움말
          </button>
        ) : null}
      </div>
      {lead ? <p id="page-guide" className="page-lead" hidden={phone && !showGuide}>{lead}</p> : null}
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
 * The one place a failed envelope becomes readable text. The sentence comes first;
 * the server's code stays next to it, verbatim, for a report.
 */
export function ApiFailure({ error, onRetry }: { error: ApiEnvelope<unknown> | null; onRetry?: () => void }) {
  if (!error) return null
  return (
    <div className="notice notice--warn" role="alert">
      <p>{error.message}</p>
      <p className="subtle-note">오류 코드 {error.code}</p>
      {onRetry ? (
        <button type="button" className="btn" onClick={onRetry}>
          다시 시도
        </button>
      ) : null}
    </div>
  )
}

/**
 * A form that is only needed now and then. It used to be spread open under every
 * list, so a phone scrolled past it each time (A45). Nothing is removed: the form is
 * one tap away and keeps what was typed when it is folded again.
 */
export function FormDisclosure({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="form-disclosure" open={open}>
      <summary>{title}</summary>
      <div className="form-disclosure-body">{children}</div>
    </details>
  )
}

/**
 * A card whose content is only read when it is opened, so a list on mobile data does
 * not also fetch the history or the statistics under it (A45).
 */
export function FoldCard({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="card fold-card" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="card-title">{title}</summary>
      {open ? <div className="fold-card-body">{children}</div> : null}
    </details>
  )
}

/** Values an operator looks up when something is wrong, not when reading. */
export function TechnicalDetails({ title = '기술 정보', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="details">
      <summary>{title}</summary>
      {children}
    </details>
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

/* ---------- Compact list + detail sheet (UI-Renewal, D-066) ----------
 *
 * One shape for every list-driven screen: a dense summary row that a person can
 * scan in a column, and one detail surface that opens on tap. The row carries
 * only what is needed to decide whether to open it — status, title, one or two
 * facts — and the whole of the original content moves into the detail instead of
 * being deleted. Nothing the screen used to say is lost; it is one tap away.
 *
 * The detail is a dialog on a phone (full height, its own scroll, focus moves in
 * and comes back to the row that opened it) and a right-hand drawer on a desktop
 * so the list stays usable while one item is open. Escape and the close button
 * both do the same thing on either size.
 */

export function CompactList({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ul className="compact-list" aria-label={label}>
      {children}
    </ul>
  )
}

/**
 * One summary row. `meta` holds at most two short facts on purpose: a row that
 * needs a third fact is a row whose detail is worth opening.
 */
export function CompactRow({
  title,
  note,
  status,
  meta,
  open = false,
  onOpen,
  testId,
  bare = false,
}: {
  title: ReactNode
  /** One line of the content itself, cut to the row. */
  note?: string
  /** The server's status word, kept verbatim; the tone is its badge class. */
  status?: { label: string; tone: string } | null
  meta?: ReactNode[]
  open?: boolean
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void
  testId?: string
  /** Render without the `<li>` wrapper, for a row that owns its own list item. */
  bare?: boolean
}) {
  const facts = (meta ?? []).filter((item) => item !== null && item !== undefined && item !== '')
  return (
    <CompactRowFrame bare={bare}>
      <button
        type="button"
        className={`compact-row${open ? ' compact-row--open' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={onOpen}
        data-testid={testId}
      >
        {status ? (
          <span className={`badge compact-status ${status.tone}`}>{status.label}</span>
        ) : (
          <span className="compact-status compact-status--empty" aria-hidden="true" />
        )}
        <span className="compact-main">
          <span className="compact-title">{title}</span>
          {note ? <span className="compact-note">{note}</span> : null}
          {facts.length > 0 ? (
            <span className="compact-meta">
              {facts.map((fact, index) => (
                <span className="compact-meta-item" key={index}>
                  {fact}
                </span>
              ))}
            </span>
          ) : null}
        </span>
        <span className="compact-open" aria-hidden="true">
          ›
        </span>
      </button>
    </CompactRowFrame>
  )
}

function CompactRowFrame({ bare, children }: { bare: boolean; children: ReactNode }) {
  if (bare) return <div className="compact-item">{children}</div>
  return <li className="compact-item">{children}</li>
}

/**
 * The one detail surface of the admin menus.
 *
 * Mounted only while an item is open, so it can be a real dialog: the page
 * behind it does not scroll on a phone, Escape closes it, and focus returns to
 * the row that opened it. On a desktop it is a right-hand drawer without a
 * backdrop — the list must stay readable and clickable next to it.
 */
export function DetailSheet({
  title,
  eyebrow,
  meta,
  badge,
  onClose,
  returnFocusRef,
  footer,
  children,
}: {
  title: ReactNode
  eyebrow?: ReactNode
  meta?: ReactNode
  badge?: ReactNode
  onClose: () => void
  returnFocusRef?: RefObject<HTMLElement | null>
  /** Sticky bottom action bar: approve/reject, review, cancel. */
  footer?: ReactNode
  children: ReactNode
}) {
  const isPhone = useMediaQuery(PHONE_QUERY)
  const rootRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const headingId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.documentElement.setAttribute('data-detail-open', '1')
    // A phone sheet covers the whole screen, so the page behind it must not
    // scroll, must not take Tab focus and must not be reached by a screen reader.
    // A desktop drawer leaves the list in place, scrollable and clickable.
    if (isPhone) document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    bodyRef.current?.scrollTo?.({ top: 0 })

    // Everything beside the sheet's own ancestor path is made inert.
    const inerted: HTMLElement[] = []
    if (isPhone && rootRef.current) {
      let node: HTMLElement | null = rootRef.current.parentElement
      while (node && node !== document.body) {
        for (const sibling of Array.from(node.children)) {
          if (!(sibling instanceof HTMLElement)) continue
          if (sibling === rootRef.current || sibling.contains(rootRef.current)) continue
          if (sibling.hasAttribute('inert')) continue
          sibling.setAttribute('inert', '')
          inerted.push(sibling)
        }
        node = node.parentElement
      }
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      // A phone sheet declares aria-modal, so Tab must not reach the list behind
      // it. It wraps inside the sheet the same way the phone menu does (D-063).
      if (event.key !== 'Tab' || !isPhone) return
      const items = Array.from(
        rootRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null || element === document.activeElement)
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      const inside = active ? rootRef.current?.contains(active) ?? false : false
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      for (const element of inerted) element.removeAttribute('inert')
      if (isPhone) document.body.style.overflow = previousOverflow
      document.documentElement.removeAttribute('data-detail-open')
      // Read at close time on purpose: pressing another row while the detail is
      // open moves the return target to that row, not the first one.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const target = returnFocusRef?.current ?? null
      if (target && document.contains(target)) target.focus()
    }
    // Re-run when the phone breakpoint changes: a sheet open across 900px must
    // stop being a modal (release scroll lock and inertness) or start being one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhone])

  return (
    <aside
      ref={rootRef}
      className={`detail-sheet${isPhone ? ' detail-sheet--phone' : ' detail-sheet--drawer'}`}
      role="dialog"
      aria-modal={isPhone ? true : undefined}
      aria-labelledby={headingId}
    >
      <header className="detail-sheet-head">
        <button
          ref={closeRef}
          type="button"
          className="icon-btn detail-sheet-close"
          aria-label="상세 닫기"
          onClick={onClose}
        >
          <span aria-hidden="true">{isPhone ? '←' : '✕'}</span>
        </button>
        <div className="detail-sheet-titles">
          {eyebrow ? <p className="detail-sheet-eyebrow">{eyebrow}</p> : null}
          <h2 id={headingId} className="detail-sheet-title">
            {title}
          </h2>
          {meta ? <p className="detail-sheet-meta">{meta}</p> : null}
        </div>
        {badge ? <div className="detail-sheet-badge">{badge}</div> : null}
      </header>
      <div ref={bodyRef} className="detail-sheet-body">
        {children}
      </div>
      {footer ? <footer className="detail-sheet-foot">{footer}</footer> : null}
    </aside>
  )
}

/**
 * The identity gate every admin menu shares.
 *
 * It explains the state instead of hiding it: missing public config, no session,
 * an Auth user without an entity, or a role the server will refuse. A screen is
 * never shown with an action the API would reject; the refusal text comes with
 * the role the server actually returned.
 */
export function AdminGate({
  operator,
  allowAgent = false,
  children,
}: {
  operator: OperatorState
  children: ReactNode
  /**
   * A15: `agent` 역할에도 이 화면을 연다(읽기 전용). 열어 주는 화면은 /tasks·/reports·/chat
   * 세 곳뿐이고, 그 안의 쓰기 조작은 화면에서 숨기며 서버 RPC가 최종 판정한다.
   */
  allowAgent?: boolean
}) {
  if (!operator.env.configured) {
    return (
      <div className="notice notice--warn" role="alert">
        서버 연결 설정이 없어 이 화면을 열 수 없습니다. <code>VITE_SUPABASE_URL</code>과{' '}
        <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>를 넣고 다시 빌드해야 합니다.
      </div>
    )
  }
  if (operator.loading) return <Loading label="로그인 상태를 확인하는 중…" />
  if (!operator.session) {
    return (
      <div className="notice notice--warn" role="alert">
        <p>로그인이 필요합니다.</p>
        <Link className="btn btn--primary" to="/login">
          로그인
        </Link>
      </div>
    )
  }
  if (operator.identityError) {
    return (
      <div className="notice notice--warn" role="alert">
        <p>{operator.identityError}</p>
        <button type="button" className="btn" onClick={operator.refreshIdentity}>
          다시 시도
        </button>
      </div>
    )
  }
  if (!operator.entity) return <Loading label="계정을 확인하는 중…" />
  if (!operator.isAdmin && !(allowAgent && operator.entity.role === 'agent')) {
    return (
      <div className="notice notice--warn" role="alert">
        이 화면은 {allowAgent ? '관리자와 AI 실행자' : '관리자'}만 볼 수 있습니다. 지금 계정의 역할:{' '}
        <strong>{operator.entity.role}</strong>
      </div>
    )
  }
  return <>{children}</>
}
