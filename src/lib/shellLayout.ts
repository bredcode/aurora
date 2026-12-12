/**
 * Shell layout preference: whether the desktop sidebar is collapsed to an icon
 * rail. This is a per-browser display choice like the theme — it changes no
 * permission, schedule or cost rule, and the server never reads it — so it
 * lives in localStorage next to the other UI preferences.
 *
 * It is stored under its own key instead of inside `aurora.preferences.v1` so a
 * build that predates the rail does not drop it, and a tampered value falls back
 * to the expanded sidebar rather than a broken grid.
 */
const STORAGE_KEY = 'aurora.shell.sidebar.v1'

function safeStorage(): Storage | undefined {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return undefined
    return window.localStorage
  } catch {
    return undefined
  }
}

export function loadSidebarCollapsed(storage: Storage | undefined = safeStorage()): boolean {
  if (!storage) return false
  try {
    return storage.getItem(STORAGE_KEY) === 'collapsed'
  } catch {
    return false
  }
}

export function saveSidebarCollapsed(collapsed: boolean, storage: Storage | undefined = safeStorage()): void {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, collapsed ? 'collapsed' : 'expanded')
  } catch {
    // A blocked or full storage must not break the shell; the rail simply does
    // not survive a reload.
  }
}
