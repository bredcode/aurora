/**
 * UNIT — browser-local display preferences and the "no dead button" guard.
 *
 * The guard reads the P6 page sources and requires every `<button>` to carry an
 * onClick handler or be a submit button. A button that does nothing is the
 * clearest violation of the §12.1 contract, so it fails the build instead of
 * shipping as decoration.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PREFERENCES,
  applyTheme,
  loadPreferences,
  moveWidget,
  nextTheme,
  orderedVisibleWidgets,
  savePreferences,
  toggleFavorite,
  toggleWidget,
} from '../../src/lib/preferences'

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('preferences', () => {
  it('falls back to defaults when storage is empty or tampered', () => {
    expect(loadPreferences().theme).toBe('system')
    window.localStorage.setItem('aurora.preferences.v1', '{not json')
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES)

    window.localStorage.setItem('aurora.preferences.v1', JSON.stringify({ theme: 'neon', favorites: [1, '/tasks'], widgets: [{ id: 'briefing', hidden: 'yes' }] }))
    const loaded = loadPreferences()
    expect(loaded.theme).toBe('system')
    expect(loaded.favorites).toEqual(['/tasks'])
    expect(loaded.widgets.every((widget) => typeof widget.hidden === 'boolean')).toBe(true)
    expect(loaded.widgets.map((widget) => widget.id)).toEqual(['briefing', 'changes', 'failures', 'approvals', 'free', 'today'])
  })

  it('saves and reloads favourites, widget order and visibility', () => {
    let prefs = loadPreferences()
    prefs = toggleFavorite(prefs, '/goals')
    prefs = moveWidget(prefs, 'today', -1)
    prefs = toggleWidget(prefs, 'changes')
    savePreferences(prefs)

    const reloaded = loadPreferences()
    expect(reloaded.favorites).toContain('/goals')
    expect(reloaded.widgets[reloaded.widgets.length - 2].id).toBe('today')
    expect(orderedVisibleWidgets(reloaded)).not.toContain('changes')
  })

  it('cycles themes system → light → dark → system and writes data-theme', () => {
    expect(nextTheme('system')).toBe('light')
    expect(nextTheme('light')).toBe('dark')
    expect(nextTheme('dark')).toBe('system')

    applyTheme('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    applyTheme('system')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })
})

describe('admin screens have no dead buttons', () => {
  const FILES = [
    ...readdirSync(join(process.cwd(), 'src/features/chat')).map((name) => `src/features/chat/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/workspaces')).map((name) => `src/features/workspaces/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/agents')).map((name) => `src/features/agents/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/tasks')).map((name) => `src/features/tasks/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/goals')).map((name) => `src/features/goals/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/collaboration')).map((name) => `src/features/collaboration/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/reports')).map((name) => `src/features/reports/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/approvals')).map((name) => `src/features/approvals/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/notifications')).map((name) => `src/features/notifications/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/ops')).map((name) => `src/features/ops/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/development')).map((name) => `src/features/development/${name}`),
    ...readdirSync(join(process.cwd(), 'src/features/settings')).map((name) => `src/features/settings/${name}`),
    'src/features/admin/ui.tsx',
    'src/features/admin/QuietHoursForm.tsx',
    'src/features/home/HomePage.tsx',
    'src/app/AppShell.tsx',
  ].filter((file) => file.endsWith('.tsx'))

  it('gives every button an onClick or a submit role', () => {
    expect(FILES.length).toBeGreaterThan(10)
    const offenders: string[] = []
    for (const file of FILES) {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      for (let index = source.indexOf('<button'); index >= 0; index = source.indexOf('<button', index + 1)) {
        const end = source.indexOf('>', index)
        const tag = source.slice(index, end + 1)
        if (!tag.includes('onClick') && !tag.includes('type="submit"')) {
          offenders.push(`${file}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
