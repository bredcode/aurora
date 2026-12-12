/**
 * UNIT — the collapsed-sidebar preference. It is a per-browser display choice
 * stored in localStorage, so the tests cover the three states that matter: no
 * value (expanded), the two values it writes, and a tampered value.
 */
import { describe, expect, it } from 'vitest'
import { loadSidebarCollapsed, saveSidebarCollapsed } from '../shellLayout'

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, value),
  }
}

describe('collapsed sidebar preference', () => {
  it('starts expanded when nothing was stored', () => {
    expect(loadSidebarCollapsed(memoryStorage())).toBe(false)
  })

  it('round-trips both states', () => {
    const storage = memoryStorage()
    saveSidebarCollapsed(true, storage)
    expect(loadSidebarCollapsed(storage)).toBe(true)
    saveSidebarCollapsed(false, storage)
    expect(loadSidebarCollapsed(storage)).toBe(false)
  })

  it('falls back to expanded when the stored value is not one it wrote', () => {
    const storage = memoryStorage()
    storage.setItem('aurora.shell.sidebar.v1', 'yes-please')
    expect(loadSidebarCollapsed(storage)).toBe(false)
  })

  it('does not throw without storage', () => {
    expect(loadSidebarCollapsed(undefined)).toBe(false)
    expect(() => saveSidebarCollapsed(true, undefined)).not.toThrow()
  })
})
