/**
 * Operator UI preferences that belong to this browser, not to the server.
 *
 * Theme, menu favourites and dashboard widget order are display choices. They
 * are not policy: nothing here changes a permission, a schedule or a cost rule,
 * and the server never reads them. Keeping them in localStorage means a second
 * browser has its own view instead of silently changing what everyone sees.
 */

export type ThemeMode = 'light' | 'dark' | 'system'

export interface DashboardWidget {
  id: string
  hidden: boolean
}

export interface Preferences {
  theme: ThemeMode
  favorites: string[]
  widgets: DashboardWidget[]
}

export const DEFAULT_WIDGETS: DashboardWidget[] = [
  { id: 'briefing', hidden: false },
  { id: 'changes', hidden: false },
  { id: 'failures', hidden: false },
  { id: 'approvals', hidden: false },
  { id: 'free', hidden: false },
  { id: 'today', hidden: false },
]

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system',
  favorites: [],
  widgets: DEFAULT_WIDGETS,
}

const STORAGE_KEY = 'aurora.preferences.v1'

/**
 * The favourites every browser started with before A45. They repeated the first four
 * menus, so a list nobody changed is treated as no list at all.
 */
const OLD_DEFAULT_FAVORITES = '/home,/tasks,/approvals,/notifications'

function isTheme(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

function sanitizeWidgets(value: unknown): DashboardWidget[] {
  if (!Array.isArray(value)) return DEFAULT_WIDGETS.map((w) => ({ ...w }))
  const seen = new Set<string>()
  const widgets: DashboardWidget[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const candidate = entry as Record<string, unknown>
    const id = typeof candidate.id === 'string' ? candidate.id : null
    if (!id || !/^[a-z][a-z0-9_-]{1,31}$/.test(id) || seen.has(id)) continue
    seen.add(id)
    widgets.push({ id, hidden: candidate.hidden === true })
  }
  // A widget added by a newer build is appended rather than lost.
  for (const fallback of DEFAULT_WIDGETS) {
    if (!seen.has(fallback.id)) widgets.push({ ...fallback })
  }
  return widgets
}

/** Reads preferences; an unreadable or tampered value falls back to defaults. */
export function loadPreferences(storage: Storage | undefined = safeStorage()): Preferences {
  if (!storage) return { ...DEFAULT_PREFERENCES, favorites: [...DEFAULT_PREFERENCES.favorites], widgets: DEFAULT_WIDGETS.map((w) => ({ ...w })) }

  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) {
      return { ...DEFAULT_PREFERENCES, favorites: [...DEFAULT_PREFERENCES.favorites], widgets: DEFAULT_WIDGETS.map((w) => ({ ...w })) }
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return { ...DEFAULT_PREFERENCES, favorites: [...DEFAULT_PREFERENCES.favorites], widgets: DEFAULT_WIDGETS.map((w) => ({ ...w })) }
    }
    const record = parsed as Record<string, unknown>
    const favorites = Array.isArray(record.favorites)
      ? record.favorites.filter((p): p is string => typeof p === 'string' && p.startsWith('/')).slice(0, 20)
      : [...DEFAULT_PREFERENCES.favorites]
    return {
      theme: isTheme(record.theme) ? record.theme : 'system',
      favorites: favorites.join(',') === OLD_DEFAULT_FAVORITES ? [] : favorites,
      widgets: sanitizeWidgets(record.widgets),
    }
  } catch {
    return { ...DEFAULT_PREFERENCES, favorites: [...DEFAULT_PREFERENCES.favorites], widgets: DEFAULT_WIDGETS.map((w) => ({ ...w })) }
  }
}

export function savePreferences(prefs: Preferences, storage: Storage | undefined = safeStorage()): void {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // A full or blocked storage must not break the page; the choice just does
    // not persist. The UI still reports that it was applied for this session.
  }
}

const SEEN_RESULTS_KEY = 'aurora.home.seen-results.v1'

/** The newest result this browser has already shown; null on the first visit. */
export function loadSeenResultsAt(storage: Storage | undefined = safeStorage()): string | null {
  try {
    return storage?.getItem(SEEN_RESULTS_KEY) ?? null
  } catch {
    return null
  }
}

export function saveSeenResultsAt(at: string, storage: Storage | undefined = safeStorage()): void {
  try {
    storage?.setItem(SEEN_RESULTS_KEY, at)
  } catch {
    // Without storage every result simply looks already seen next time.
  }
}

export function toggleFavorite(prefs: Preferences, path: string): Preferences {
  const has = prefs.favorites.includes(path)
  const favorites = has ? prefs.favorites.filter((p) => p !== path) : [...prefs.favorites, path].slice(0, 20)
  return { ...prefs, favorites }
}

export function moveWidget(prefs: Preferences, id: string, direction: -1 | 1): Preferences {
  const widgets = prefs.widgets.map((w) => ({ ...w }))
  const index = widgets.findIndex((w) => w.id === id)
  const next = index + direction
  if (index < 0 || next < 0 || next >= widgets.length) return prefs
  const [item] = widgets.splice(index, 1)
  widgets.splice(next, 0, item)
  return { ...prefs, widgets }
}

export function toggleWidget(prefs: Preferences, id: string): Preferences {
  return {
    ...prefs,
    widgets: prefs.widgets.map((w) => (w.id === id ? { ...w, hidden: !w.hidden } : w)),
  }
}

export function orderedVisibleWidgets(prefs: Preferences): string[] {
  return prefs.widgets.filter((w) => !w.hidden).map((w) => w.id)
}

/** The page background of each theme (`--bg` in tokens.css), for the browser's own bars. */
const THEME_COLORS = { light: '#f6f8ff', dark: '#0b0e21' } as const

export function applyTheme(theme: ThemeMode, root: HTMLElement | undefined = safeDocument()): void {
  if (!root) return
  if (theme === 'system') {
    root.removeAttribute('data-theme')
  } else {
    root.setAttribute('data-theme', theme)
  }
  // index.html carries one tag per system theme. An explicit choice overrides both, so
  // the bar of an installed app does not stay white around a dark page (A45).
  for (const meta of root.ownerDocument.querySelectorAll('meta[name="theme-color"]')) {
    const system = meta.getAttribute('media')?.includes('dark') ? 'dark' : 'light'
    meta.setAttribute('content', THEME_COLORS[theme === 'system' ? system : theme])
  }
}

export function nextTheme(theme: ThemeMode): ThemeMode {
  if (theme === 'system') return 'light'
  if (theme === 'light') return 'dark'
  return 'system'
}

export const THEME_LABELS: Record<ThemeMode, string> = {
  system: '시스템',
  light: '라이트',
  dark: '다크',
}

function safeStorage(): Storage | undefined {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return undefined
    return window.localStorage
  } catch {
    return undefined
  }
}

function safeDocument(): HTMLElement | undefined {
  if (typeof document === 'undefined') return undefined
  return document.documentElement
}
