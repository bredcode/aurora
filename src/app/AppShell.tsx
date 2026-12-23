import { Suspense, useContext, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { AuroraMark } from '../components/AuroraMark'
import {
  IconBell,
  IconChat,
  IconChecklist,
  IconClose,
  IconCollapse,
  IconExpand,
  IconHome,
  IconMenu,
  IconShield,
  type IconProps,
} from '../components/icons'
import { resolvePublicEnv } from '../lib/env'
import { LogoutButton } from '../components/LogoutButton'
import {
  applyTheme,
  loadPreferences,
  nextTheme,
  savePreferences,
  toggleFavorite,
  type Preferences,
} from '../lib/preferences'
import { loadSidebarCollapsed, saveSidebarCollapsed } from '../lib/shellLayout'
import { HomeOverviewContext } from '../lib/homeOverviewContext'
import { useMediaQuery } from '../lib/useMediaQuery'
import { MenuPanel, ThemeButton } from './MenuPanel'
import { ErrorBoundary } from './ErrorBoundary'
import { ALL_ITEMS, menuByPath, searchMenus, type NavItem } from './navigation'

/** Phone bottom tabs: the four screens used every day, then the full menu. */
const BOTTOM_TABS: Array<{ path: string; label: string; Icon: ComponentType<IconProps> }> = [
  { path: '/home', label: '홈', Icon: IconHome },
  { path: '/chat', label: '대화', Icon: IconChat },
  { path: '/tasks', label: '업무', Icon: IconChecklist },
  { path: '/approvals', label: '승인', Icon: IconShield },
]

const PHONE_QUERY = '(max-width: 900px)'

/**
 * Responsive admin shell.
 *
 * Desktop (> 900px) keeps a sidebar that can collapse to an icon rail; the
 * choice is remembered in this browser. A phone gets five bottom tabs — 홈,
 * 대화, 업무, 승인, 메뉴 — and the fifth opens the fullscreen menu that carries
 * the menu search, favourites, the 15 admin menus plus tools of §12.1 and the
 * theme switch. The 승인 tab and the bell carry the number of things that wait, so
 * a person can tell from any screen whether they are needed (A45).
 *
 * Two pieces of markup, not one pretending to be both: the phone menu is only
 * mounted while it is open, so it can be a real modal (scroll lock, Escape,
 * focus returned to the button that opened it) and the sidebar is never a
 * hidden copy of it.
 *
 * "서비스 설정 완료" means the public configuration is present, not that a live
 * round trip was verified (AGENTS.md §3). It is only worth header space when it is
 * missing.
 */
export function AppShell() {
  const env = resolvePublicEnv()
  const location = useLocation()
  const navigationType = useNavigationType()
  const isPhone = useMediaQuery(PHONE_QUERY)
  const [prefs, setPrefs] = useState<Preferences>(() => loadPreferences())
  const [menuOpen, setMenuOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => loadSidebarCollapsed())

  const overlayRef = useRef<HTMLDivElement>(null)
  const overlayRootRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    applyTheme(prefs.theme)
  }, [prefs.theme])

  // A route change closes the menu: picking a screen is also closing it.
  useEffect(() => {
    setMenuOpen(false)
    setQuery('')
  }, [location.pathname])

  // A new screen starts at its top. Going back keeps the browser's own position.
  useEffect(() => {
    if (navigationType !== 'POP') document.documentElement.scrollTop = 0
    document.title = `${menuByPath(location.pathname)?.label ?? '운영센터'} · AURORA`
    // Only a path change is a new screen; a filter in the query string is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname])

  // While the phone menu is open the page behind it must not scroll or take
  // focus, Escape must close it, Tab must stay inside it, and focus starts on the
  // close button — focusing the search field raised the keyboard over the very
  // menu that was asked for (A45). `aria-modal` alone does not stop Tab from
  // reaching the page underneath, so the background is made inert and Tab wraps.
  useEffect(() => {
    if (!menuOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const overlayRoot = overlayRootRef.current
    const background = Array.from(overlayRoot?.parentElement?.children ?? []).filter(
      (node): node is HTMLElement => node instanceof HTMLElement && Boolean(overlayRoot) && !node.contains(overlayRoot),
    )
    background.forEach((node) => node.setAttribute('inert', ''))

    const focusable = () =>
      Array.from(
        overlayRootRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      )

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const items = focusable()
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      const inside = active ? overlayRootRef.current?.contains(active) ?? false : false
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', onKey)
    const frame = window.setTimeout(() => {
      overlayRef.current?.querySelector<HTMLElement>('.menu-close')?.focus()
    }, 0)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(frame)
      background.forEach((node) => node.removeAttribute('inert'))
    }
  }, [menuOpen])

  // Closing gives focus back to the control that opened the menu.
  useEffect(() => {
    if (menuOpen) return
    const target = restoreFocusRef.current
    if (!target) return
    restoreFocusRef.current = null
    target.focus()
  }, [menuOpen])

  const updatePrefs = (next: Preferences) => {
    setPrefs(next)
    savePreferences(next)
  }

  const openMenu = () => {
    const active = typeof document !== 'undefined' ? document.activeElement : null
    restoreFocusRef.current = active instanceof HTMLElement ? active : null
    setMenuOpen(true)
  }

  const closeMenu = () => setMenuOpen(false)

  const toggleRail = () => {
    const next = !railCollapsed
    setRailCollapsed(next)
    saveSidebarCollapsed(next)
  }

  const results = useMemo(() => searchMenus(query), [query])
  const favorites = useMemo(
    () =>
      prefs.favorites
        .map((path) => ALL_ITEMS.find((item) => item.path === path))
        .filter((item): item is NavItem => Boolean(item)),
    [prefs.favorites],
  )

  const counts = useContext(HomeOverviewContext)?.data?.counts
  const approvalCount = (counts?.approvals ?? 0) + (counts?.agent_requests ?? 0)
  const unreadCount = counts?.unreadNotifications ?? 0

  const currentItem = menuByPath(location.pathname)
  const pageTitle = currentItem?.label ?? '홈'
  const menuPanelProps = {
    prefs,
    query,
    results,
    favorites,
    onQueryChange: setQuery,
    onToggleFavorite: (path: string) => updatePrefs(toggleFavorite(prefs, path)),
    onNavigate: closeMenu,
  }

  return (
    <div className={`app-shell${railCollapsed ? ' app-shell--rail' : ''}`}>
      <a className="skip-link" href="#main-content">
        본문으로 건너뛰기
      </a>

      {isPhone ? null : (
        <aside id="sidebar" className="sidebar" aria-label="주요 메뉴">
          <div className="brand-row">
            <Link to="/home" className="brand">
              <AuroraMark size={36} />
              <span className="brand-text">
                <span className="brand-word">AURORA</span>
              </span>
            </Link>
            <button
              type="button"
              className="icon-btn rail-toggle"
              aria-label={railCollapsed ? '사이드바 펼치기' : '사이드바 접기'}
              aria-expanded={!railCollapsed}
              aria-controls="sidebar"
              title={railCollapsed ? '사이드바 펼치기' : '사이드바 접기'}
              onClick={toggleRail}
            >
              {railCollapsed ? <IconExpand size={20} /> : <IconCollapse size={20} />}
            </button>
          </div>

          <MenuPanel idPrefix="sidebar" {...menuPanelProps} />

          <div className="sidebar-foot">
            <span className="foot-text">{env.configured ? '서비스 설정 완료' : '초기 설정 필요'}</span>
            <ThemeButton theme={prefs.theme} onChange={() => updatePrefs({ ...prefs, theme: nextTheme(prefs.theme) })} />
          </div>
        </aside>
      )}

      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            {isPhone ? (
              <Link to="/home" className="brand brand--compact" aria-label="AURORA 홈">
                <AuroraMark size={26} />
                <span className="brand-word">AURORA</span>
              </Link>
            ) : (
              <div className="topbar-titles">
                <span className="topbar-page">{pageTitle}</span>
              </div>
            )}
          </div>
          <div className="topbar-right">
            {env.configured ? null : (
              <span className="badge badge--muted" aria-label="서비스 설정 상태: 초기 설정 필요">
                초기 설정 필요
              </span>
            )}
            <Link
              className="topbar-bell"
              to="/notifications"
              aria-label={unreadCount > 0 ? `알림 센터, 안 읽음 ${unreadCount}건` : '알림 센터'}
            >
              <IconBell size={22} />
              <CountBubble count={unreadCount} />
            </Link>
            <LogoutButton className="btn btn--ghost topbar-logout" />
          </div>
        </header>

        <main id="main-content" className="content" tabIndex={-1}>
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<p className="muted" role="status">화면을 여는 중…</p>}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <nav className="bottom-nav" aria-label="빠른 이동">
        {BOTTOM_TABS.map(({ path, label, Icon }) => (
          <NavLink key={path} to={path} className="bottom-nav-link">
            <span className="bottom-nav-icon" aria-hidden="true">
              <Icon size={24} />
              {path === '/approvals' ? <CountBubble count={approvalCount} /> : null}
            </span>
            <span className="bottom-nav-label">{label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`bottom-nav-link bottom-nav-menu${menuOpen ? ' is-open' : ''}`}
          aria-label="메뉴 열기"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'mobile-menu' : undefined}
          onClick={openMenu}
        >
          <span className="bottom-nav-icon" aria-hidden="true">
            <IconMenu size={24} />
          </span>
          <span className="bottom-nav-label">메뉴</span>
        </button>
      </nav>

      {menuOpen ? (
        <div
          className="menu-overlay"
          role="presentation"
          ref={overlayRootRef}
          onClick={(event) => {
            if (event.target === event.currentTarget) closeMenu()
          }}
        >
          <div className="menu-sheet" id="mobile-menu" role="dialog" aria-modal="true" aria-label="전체 메뉴" ref={overlayRef}>
            <div className="menu-sheet-head">
              <Link to="/home" className="brand" onClick={closeMenu}>
                <AuroraMark size={34} />
                <span className="brand-text">
                  <span className="brand-word">AURORA</span>
                </span>
              </Link>
              <button type="button" className="icon-btn menu-close" aria-label="메뉴 닫기" onClick={closeMenu}>
                <IconClose size={20} />
              </button>
            </div>

            <div className="menu-sheet-body">
              <MenuPanel idPrefix="overlay" tiles {...menuPanelProps} />
            </div>

            <div className="menu-sheet-foot">
              <span className="foot-text">{env.configured ? '서비스 설정 완료' : '초기 설정 필요'}</span>
                <ThemeButton theme={prefs.theme} onChange={() => updatePrefs({ ...prefs, theme: nextTheme(prefs.theme) })} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** A count that needs attention. The number is read out by the control that owns it. */
function CountBubble({ count }: { count: number }) {
  if (count <= 0) return null
  return <span className="count-bubble">{count > 99 ? '99+' : count}</span>
}
