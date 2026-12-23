import { useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { IconSearch, IconStar } from '../components/icons'
import { nextTheme, THEME_LABELS, type Preferences, type ThemeMode } from '../lib/preferences'
import { menuIcon } from './menuIcons'
import { ALL_ITEMS, FOLDED_GROUP, NAV_GROUPS, type NavItem } from './navigation'

interface MenuPanelProps {
  /** Keeps the sidebar and the fullscreen menu from sharing DOM ids. */
  idPrefix: string
  /**
   * The fullscreen phone menu: every screen as a large two-column tile, nothing
   * folded, and stars only while favourites are being edited.
   */
  tiles?: boolean
  prefs: Preferences
  query: string
  results: NavItem[]
  favorites: NavItem[]
  onQueryChange: (value: string) => void
  onToggleFavorite: (path: string) => void
  onNavigate: () => void
}

/**
 * Search, favourites and every screen (§12.1). The desktop sidebar and the
 * fullscreen phone menu render this same tree, so a menu can never be reachable in
 * one and missing in the other, and the star writes the same local preference from
 * both.
 *
 * A favourite moves to the top instead of being listed twice (A45).
 */
export function MenuPanel({
  idPrefix,
  tiles = false,
  prefs,
  query,
  results,
  favorites,
  onQueryChange,
  onToggleFavorite,
  onNavigate,
}: MenuPanelProps) {
  const searchId = `${idPrefix}-menu-search`
  const { pathname } = useLocation()
  const [editing, setEditing] = useState(false)
  const showStars = !tiles || editing

  const renderItem = (item: NavItem) => {
    const favorite = prefs.favorites.includes(item.path)
    const Icon = menuIcon(item.path)
    return (
      <div className="nav-item" key={`${idPrefix}-${item.path}`}>
        <NavLink to={item.path} className="nav-link" end={item.path === '/home'} title={item.hint} onClick={onNavigate}>
          <span className="nav-icon" aria-hidden="true">
            <Icon size={20} />
          </span>
          <span className="nav-text">{item.label}</span>
        </NavLink>
        {showStars ? (
          <button
            type="button"
            className={`star ${favorite ? 'star--on' : ''}`}
            aria-label={favorite ? `즐겨찾기 해제: ${item.label}` : `즐겨찾기 추가: ${item.label}`}
            aria-pressed={favorite}
            onClick={() => onToggleFavorite(item.path)}
          >
            <IconStar size={16} filled={favorite} />
          </button>
        ) : null}
      </div>
    )
  }

  const groupItems = (group: string) =>
    ALL_ITEMS.filter((item) => item.group === group && !prefs.favorites.includes(item.path))

  return (
    <>
      <div className="field search-field">
        <label className="label visually-hidden" htmlFor={searchId}>
          메뉴 검색
        </label>
        <div className="search-control">
          <span className="search-icon" aria-hidden="true">
            <IconSearch size={18} />
          </span>
          <input
            id={searchId}
            className="input"
            type="search"
            value={query}
            placeholder="메뉴 찾기"
            autoComplete="off"
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
        {query.trim() ? (
          results.length > 0 ? (
            <ul className="search-results" aria-label="메뉴 검색 결과">
              {results.map((item) => {
                const Icon = menuIcon(item.path)
                return (
                  <li key={`${idPrefix}-result-${item.path}`}>
                    <Link to={item.path} onClick={onNavigate}>
                      <span className="search-result-text">
                        <Icon size={18} />
                        {item.label}
                      </span>
                      <span className="nav-hint">{item.hint}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="help" role="status">
              일치하는 메뉴가 없습니다.
            </p>
          )
        ) : null}
      </div>

      <nav className={`nav${tiles ? ' nav--tiles' : ''}`} aria-label="화면">
        {favorites.length > 0 ? (
          <div className="nav-group">
            <span className="nav-label">즐겨찾기</span>
            {favorites.map(renderItem)}
          </div>
        ) : null}

        {NAV_GROUPS.map((group) => {
          const items = groupItems(group)
          if (items.length === 0) return null
          if (group === FOLDED_GROUP && !tiles) {
            return (
              <details
                className="nav-group nav-fold"
                key={`${idPrefix}-${group}`}
                open={items.some((item) => item.path === pathname) || undefined}
              >
                <summary className="nav-label">{group}</summary>
                {items.map(renderItem)}
              </details>
            )
          }
          return (
            <div className="nav-group" key={`${idPrefix}-${group}`}>
              <span className="nav-label">{group}</span>
              {items.map(renderItem)}
            </div>
          )
        })}
      </nav>

      {tiles ? (
        <button type="button" className="btn btn--ghost" aria-pressed={editing} onClick={() => setEditing(!editing)}>
          {editing ? '즐겨찾기 편집 끝내기' : '즐겨찾기 편집'}
        </button>
      ) : null}
    </>
  )
}

/**
 * Theme switcher. It is a display choice stored in this browser only; the
 * label says what pressing it does instead of leaving a bare icon.
 */
export function ThemeButton({ theme, onChange }: { theme: ThemeMode; onChange: () => void }) {
  const next = nextTheme(theme)
  return (
    <button
      type="button"
      className="btn btn--ghost theme-button"
      onClick={onChange}
      aria-label={`테마: ${THEME_LABELS[theme]}. 누르면 ${THEME_LABELS[next]}로 바뀝니다.`}
    >
      테마 · {THEME_LABELS[theme]}
    </button>
  )
}
