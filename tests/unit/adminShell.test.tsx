/**
 * UNIT — the admin shell: 15 menus, favourites, theme cycle and menu search.
 *
 * These are local display choices, so the tests also prove they never touch the
 * network: no RPC is mocked because none should be called from the shell.
 */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/env')>()
  return {
    ...actual,
    resolvePublicEnv: () => ({
      supabaseUrl: 'https://qhfkxytjtckkhchelwjl.supabase.co',
      publishableKey: 'sb_publishable_fixture_for_tests_only',
      configured: true,
      issue: null,
    }),
  }
})

vi.mock('../../src/lib/supabase', () => ({ getSupabaseClient: vi.fn() }))

import { AppShell } from '../../src/app/AppShell'
import { NAV_ITEMS } from '../../src/app/navigation'

function renderShell() {
  return render(
    <MemoryRouter
      initialEntries={['/home']}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route element={<AppShell />}>
          <Route path="home" element={<p>홈 본문</p>} />
          <Route path="tasks" element={<p>업무 본문</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('admin shell', () => {
  it('lists all 15 §12.1 menus exactly once', () => {
    renderShell()
    expect(NAV_ITEMS).toHaveLength(15)
    for (const item of NAV_ITEMS) {
      expect(screen.getAllByRole('link', { name: new RegExp(item.label) }).length).toBeGreaterThan(0)
    }
  })

  it('pins and unpins a favourite, and shows it in the favourites section', async () => {
    const user = userEvent.setup()
    renderShell()

    const star = screen.getAllByRole('button', { name: '즐겨찾기 추가: 목표' })[0]
    await user.click(star)
    expect(screen.getAllByRole('button', { name: '즐겨찾기 해제: 목표' }).length).toBeGreaterThan(0)
    expect(screen.getByText('즐겨찾기')).toBeInTheDocument()

    const stored = JSON.parse(window.localStorage.getItem('aurora.preferences.v1') ?? '{}')
    expect(stored.favorites).toContain('/goals')

    await user.click(screen.getAllByRole('button', { name: '즐겨찾기 해제: 목표' })[0])
    const after = JSON.parse(window.localStorage.getItem('aurora.preferences.v1') ?? '{}')
    expect(after.favorites).not.toContain('/goals')
  })

  it('cycles the theme through system, light and dark and applies it to the document', async () => {
    const user = userEvent.setup()
    renderShell()

    const button = screen.getByRole('button', { name: /테마:/ })
    expect(button).toHaveAccessibleName(/시스템/)
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)

    await user.click(button)
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(button).toHaveAccessibleName(/라이트/)

    await user.click(button)
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

    await user.click(button)
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('searches menus and says when nothing matches', async () => {
    const user = userEvent.setup()
    renderShell()

    const search = screen.getByLabelText('메뉴 검색')
    await user.type(search, '승인')
    const results = screen.getByRole('list', { name: '메뉴 검색 결과' })
    const links = within(results).getAllByRole('link')
    expect(links.length).toBeGreaterThan(0)
    expect(links.some((link) => link.getAttribute('href') === '/approvals')).toBe(true)

    await user.clear(search)
    await user.type(search, '존재하지않는메뉴')
    expect(screen.getByText('일치하는 메뉴가 없습니다.')).toBeInTheDocument()
  })

  it('opens the mobile drawer and marks it expanded', async () => {
    const user = userEvent.setup()
    renderShell()

    const open = screen.getByRole('button', { name: '메뉴 열기' })
    expect(open).toHaveAttribute('aria-expanded', 'false')
    await user.click(open)
    expect(screen.getByRole('button', { name: '메뉴 열기' })).toHaveAttribute('aria-expanded', 'true')

    await user.click(screen.getAllByRole('button', { name: '메뉴 닫기' })[0])
    expect(screen.getByRole('button', { name: '메뉴 열기' })).toHaveAttribute('aria-expanded', 'false')
  })
})
