import { useEffect, useMemo, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { AuroraMark } from '../components/AuroraMark'
import { resolvePublicEnv } from '../lib/env'
import {
  applyTheme,
  loadPreferences,
  nextTheme,
  savePreferences,
  THEME_LABELS,
  toggleFavorite,
} from '../lib/preferences'
import { NAV_GROUPS, NAV_ITEMS, TOOL_ITEMS, searchMenus, type NavItem } from './navigation'

const MOBILE_NAV = ['/home', '/chat', '/tasks', '/approvals', '/settings']

function isFavorite(prefs: { favorites: string[] }, path: string): boolean {
  return prefs.favorites.includes(path)
}

/**
 * Responsive admin shell.
 *
 * Desktop keeps the sidebar; a phone gets a drawer from the menu button and a
 * bottom bar for the five most used screens. Favourites and theme are local
 * display choices (§12.1). Every control here does something: the star writes a
 * favourite, the theme button cycles system → light → dark, and the search either
 * lists matching menus or says nothing matched.
 */
export function AppShell() {
  const env = resolvePublicEnv()
  const location = useLocation()
  const [prefs, setPrefs] = useState(() => loadPreferences())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [query, setQuery] = useState('')

  useEffect(() => {
    applyTheme(prefs.theme)
  }, [prefs.theme])

  useEffect(() => {
    setDrawerOpen(false)
    setQuery('')
  }, [location.pathname])

  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen])

  const update = (next: typeof prefs) => {
    setPrefs(next)
    savePreferences(next)
  }

  const results = useMemo(() => searchMenus(query), [query])
  const favorites = useMemo(
    () => prefs.favorites.map((path) => [...NAV_ITEMS, ...TOOL_ITEMS].find((item) => item.path === path)).filter(Boolean) as NavItem[],
    [prefs.favorites],
  )

  const renderItem = (item: NavItem) => {
    const favorite = isFavorite(prefs, item.path)
    return (
      <div className="nav-item" key={item.path}>
        <NavLink to={item.path} className="nav-link" end={item.path === '/home'}>
          <span>{item.label}</span>
          <span className="nav-hint">{item.hint}</span>
        </NavLink>
        <button
          type="button"
          className={`star ${favorite ? 'star--on' : ''}`}
          aria-label={favorite ? `즐겨찾기 해제: ${item.label}` : `즐겨찾기 추가: ${item.label}`}
          aria-pressed={favorite}
          onClick={() => update(toggleFavorite(prefs, item.path))}
        >
          ★
        </button>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        본문으로 건너뛰기
      </a>

      <button
        type="button"
        className={`scrim ${drawerOpen ? 'scrim--on' : ''}`}
        aria-label="메뉴 닫기"
        tabIndex={drawerOpen ? 0 : -1}
        onClick={() => setDrawerOpen(false)}
      />

      <aside id="sidebar" className={`sidebar ${drawerOpen ? 'sidebar--open' : ''}`} aria-label="주요 메뉴">
        <div className="brand-row">
          <Link to="/home" className="brand">
            <AuroraMark size={38} />
            <span className="brand-text">
              <span className="brand-word">AURORA</span>
              <span className="brand-sub">PERSONAL AI OS · P6</span>
            </span>
          </Link>
          <button type="button" className="icon-btn drawer-close" aria-label="메뉴 닫기" onClick={() => setDrawerOpen(false)}>
            ✕
          </button>
        </div>

        <div className="field search-field">
          <label className="label" htmlFor="menu-search">
            메뉴 검색
          </label>
          <input
            id="menu-search"
            className="input"
            type="search"
            value={query}
            placeholder="업무, 승인, 보고서…"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.trim() ? (
            results.length > 0 ? (
              <ul className="search-results" aria-label="메뉴 검색 결과">
                {results.map((item) => (
                  <li key={item.path}>
                    <Link to={item.path} onClick={() => setQuery('')}>
                      {item.label} <span className="nav-hint">{item.hint}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="help" role="status">
                일치하는 메뉴가 없습니다.
              </p>
            )
          ) : null}
        </div>

        <nav className="nav" aria-label="화면">
          {favorites.length > 0 ? (
            <div className="nav-group">
              <span className="nav-label" aria-hidden="true">
                즐겨찾기
              </span>
              {favorites.map(renderItem)}
            </div>
          ) : (
            <p className="help">별표로 자주 쓰는 메뉴를 고정할 수 있습니다.</p>
          )}

          {NAV_GROUPS.map((group) => {
            if (group === '도구') {
              return (
                <div className="nav-group" key={group}>
                  <span className="nav-label" aria-hidden="true">
                    도구
                  </span>
                  {TOOL_ITEMS.map(renderItem)}
                </div>
              )
            }
            return (
              <div className="nav-group" key={group}>
                <span className="nav-label" aria-hidden="true">
                  {group}
                </span>
                {NAV_ITEMS.filter((item) => item.group === group).map(renderItem)}
              </div>
            )
          })}
        </nav>

        <div className="sidebar-foot">
          <span>Intelligence in motion.</span>
          <span>{env.configured ? '공개 설정 감지됨' : 'Supabase 공개 설정 미입력'}</span>
          <span>무료 범위 · 결제 없음</span>
          <button
            type="button"
            className="btn btn--ghost theme-button"
            onClick={() => update({ ...prefs, theme: nextTheme(prefs.theme) })}
            aria-label={`테마: ${THEME_LABELS[prefs.theme]}. 누르면 ${THEME_LABELS[nextTheme(prefs.theme)]}로 바뀝니다.`}
          >
            테마 · {THEME_LABELS[prefs.theme]}
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn menu-button"
              aria-label="메뉴 열기"
              aria-expanded={drawerOpen}
              aria-controls="sidebar"
              onClick={() => setDrawerOpen(true)}
            >
              ☰
            </button>
            <p className="topbar-title">
              운영센터 <span aria-hidden="true">·</span> P6 15개 메뉴 · 통합 관제·알림
            </p>
          </div>
          <div className="topbar-right">
            <Link className="btn btn--ghost topbar-link" to="/notifications">
              알림 센터
            </Link>
            <span
              className={`badge ${env.configured ? 'badge--ok' : 'badge--muted'}`}
              aria-label={`Supabase 설정 상태: ${env.configured ? '설정됨' : '미설정'}`}
            >
              {env.configured ? 'Supabase 설정됨' : 'Supabase 미설정'}
            </span>
          </div>
        </header>

        <main id="main-content" className="content" tabIndex={-1}>
          <Outlet />
        </main>

        <footer className="footer-note">
          AURORA P6 · 실제 앱 왕복 검증 전에는 “연결됨”으로 표시하지 않습니다.
        </footer>
      </div>

      <nav className="bottom-nav" aria-label="빠른 이동">
        {MOBILE_NAV.map((path) => {
          const item = [...NAV_ITEMS, ...TOOL_ITEMS].find((entry) => entry.path === path)
          if (!item) return null
          return (
            <NavLink key={path} to={path} className="bottom-nav-link">
              <span aria-hidden="true">{item.label.slice(0, 1)}</span>
              <span>{item.label}</span>
            </NavLink>
          )
        })}
      </nav>
    </div>
  )
}
