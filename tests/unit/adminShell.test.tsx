/**
 * UNIT — the admin shell: 15 menus, favourites, theme, menu search, the five
 * phone tabs, the fullscreen menu and the collapsible desktop sidebar.
 *
 * These are local display choices, so the tests also prove they never touch the
 * network: no RPC is mocked because none should be called from the shell.
 */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

/**
 * A20: 셸은 이제 상단 헤더에 로그아웃 버튼을 둔다. 그 버튼은 `useOperator` 를
 * 쓰지만, 셸 자체는 여전히 RPC 를 부르지 않아야 한다 — 그래서 훅을 그대로
 * 모킹하고 '셸은 RPC 를 부르지 않는다'는 성질을 지킨다.
 */
const shellSignOut = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../src/lib/useOperator', () => ({ useOperator: () => ({ signOut: shellSignOut }) }))

import { AppShell } from '../../src/app/AppShell'
import { NAV_ITEMS, TOOL_ITEMS } from '../../src/app/navigation'

const SIDEBAR_KEY = 'aurora.shell.sidebar.v1'

function renderShell(initial = '/home') {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="home" element={<p>홈 본문</p>} />
          <Route path="tasks" element={<p>업무 본문</p>} />
          <Route path="approvals" element={<p>승인 본문</p>} />
          <Route path="settings" element={<p>설정 본문</p>} />
        </Route>
        <Route path="login" element={<p>로그인 본문</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

/**
 * jsdom answers `matchMedia` for its own 1024px window, which is the desktop
 * layout, so a phone test has to declare the viewport it wants.
 */
function setPhoneViewport(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query === '(max-width: 900px)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
}

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.body.style.overflow = ''
})

afterEach(() => vi.unstubAllGlobals())

describe('admin shell — desktop sidebar', () => {
  it('lists all 15 §12.1 menus exactly once', () => {
    renderShell()
    expect(NAV_ITEMS).toHaveLength(15)
    for (const item of NAV_ITEMS) {
      expect(screen.getAllByRole('link', { name: new RegExp(item.label) }).length).toBeGreaterThan(0)
    }
  })

  it('renders a line icon next to every menu instead of a single letter', () => {
    renderShell()
    const sidebar = screen.getByRole('complementary', { name: '주요 메뉴' })
    for (const item of [...NAV_ITEMS, ...TOOL_ITEMS]) {
      const link = within(sidebar)
        .getAllByRole('link', { name: new RegExp(item.label) })
        .find((candidate) => candidate.getAttribute('href') === item.path)
      expect(link, `${item.label} link`).toBeTruthy()
      expect(link?.querySelector('.nav-icon svg'), `${item.label} icon`).not.toBeNull()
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

  it('collapses the sidebar to a rail and remembers the choice in this browser', async () => {
    const user = userEvent.setup()
    const { container } = renderShell()

    const collapse = screen.getByRole('button', { name: '사이드바 접기' })
    expect(collapse).toHaveAttribute('aria-expanded', 'true')
    expect(container.querySelector('.app-shell')).not.toHaveClass('app-shell--rail')

    await user.click(collapse)
    expect(container.querySelector('.app-shell')).toHaveClass('app-shell--rail')
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe('collapsed')

    const expand = screen.getByRole('button', { name: '사이드바 펼치기' })
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    await user.click(expand)
    expect(container.querySelector('.app-shell')).not.toHaveClass('app-shell--rail')
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe('expanded')
  })

  it('restores a collapsed sidebar from the previous visit', () => {
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed')
    const { container } = renderShell()
    expect(container.querySelector('.app-shell')).toHaveClass('app-shell--rail')
    expect(screen.getByRole('button', { name: '사이드바 펼치기' })).toBeInTheDocument()
  })

  it('does not claim a verified connection in the header or footer', () => {
    renderShell()
    expect(screen.getAllByText('홈').length).toBeGreaterThan(0)
    expect(screen.getAllByText('서비스 설정 완료').length).toBeGreaterThan(0)
    expect(screen.queryByText(/15개 메뉴/)).not.toBeInTheDocument()
    expect(screen.queryByText(/P8/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Supabase 설정됨/)).not.toBeInTheDocument()
    expect(screen.queryByText(/연결됨/)).not.toBeInTheDocument()
  })
})

describe('admin shell — phone tabs and fullscreen menu', () => {
  it('shows five tabs — 홈, 대화, 업무, 승인, 메뉴 — with icons and no settings tab', () => {
    renderShell()
    const nav = screen.getByRole('navigation', { name: '빠른 이동' })
    const tabs = within(nav).getAllByRole('link')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['홈', '대화', '업무', '승인'])
    for (const tab of tabs) {
      expect(tab.querySelector('.bottom-nav-icon svg')).not.toBeNull()
    }
    const menuTab = within(nav).getByRole('button', { name: '메뉴 열기' })
    expect(menuTab.querySelector('.bottom-nav-icon svg')).not.toBeNull()
    expect(within(nav).queryByRole('link', { name: /설정/ })).toBeNull()
    expect(within(nav).getByRole('link', { name: '홈' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens the fullscreen menu with search, all screens and the theme switch', async () => {
    const user = userEvent.setup()
    renderShell()

    const menuTab = screen.getByRole('button', { name: '메뉴 열기' })
    await user.click(menuTab)

    expect(menuTab).toHaveAttribute('aria-expanded', 'true')
    const dialog = screen.getByRole('dialog', { name: '전체 메뉴' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByLabelText('메뉴 검색')).toBeInTheDocument()
    // No favourites yet, so there is no empty group; pinning is one button away.
    expect(within(dialog).queryByText('즐겨찾기')).toBeNull()
    expect(within(dialog).getByRole('button', { name: '즐겨찾기 편집' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /테마:/ })).toBeInTheDocument()

    for (const item of [...NAV_ITEMS, ...TOOL_ITEMS]) {
      const link = within(dialog)
        .getAllByRole('link', { name: new RegExp(item.label) })
        .find((candidate) => candidate.getAttribute('href') === item.path)
      expect(link, `${item.label} in the menu`).toBeTruthy()
    }
    // /settings is a menu entry, and it is reachable from the phone menu too.
    expect(within(dialog).getAllByRole('link', { name: /설정/ }).some((l) => l.getAttribute('href') === '/settings')).toBe(true)
  })

  it('locks background scrolling while open and hands focus back to the tab that opened it', async () => {
    const user = userEvent.setup()
    renderShell()

    const menuTab = screen.getByRole('button', { name: '메뉴 열기' })
    await user.click(menuTab)
    expect(document.body.style.overflow).toBe('hidden')
    const dialog = screen.getByRole('dialog', { name: '전체 메뉴' })
    // Not the search box: focusing it would open the phone keyboard over the menu.
    expect(within(dialog).getByRole('button', { name: '메뉴 닫기' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: '메뉴 닫기' }))
    expect(document.body.style.overflow).toBe('')
    expect(screen.queryByRole('dialog', { name: '전체 메뉴' })).not.toBeInTheDocument()
    expect(menuTab).toHaveAttribute('aria-expanded', 'false')
    expect(menuTab).toHaveFocus()
  })

  it('keeps Tab inside the menu and makes the page behind it inert', async () => {
    const user = userEvent.setup()
    const { container } = renderShell()

    await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
    const dialog = screen.getByRole('dialog', { name: '전체 메뉴' })
    const themeButton = within(dialog).getByRole('button', { name: /테마:/ })

    // The page underneath cannot be reached by keyboard while the menu is open.
    expect(container.querySelector('.main')?.hasAttribute('inert')).toBe(true)
    expect(container.querySelector('.bottom-nav')?.hasAttribute('inert')).toBe(true)

    // Tab from the last control wraps to the first instead of escaping the dialog.
    const firstControl = within(dialog).getAllByRole('link')[0]
    themeButton.focus()
    await user.tab()
    expect(firstControl).toHaveFocus()
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Shift+Tab from the first control wraps to the last.
    await user.tab({ shift: true })
    expect(themeButton).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(container.querySelector('.main')?.hasAttribute('inert')).toBe(false)
    expect(container.querySelector('.bottom-nav')?.hasAttribute('inert')).toBe(false)
  })

  it('closes on Escape', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
    expect(screen.getByRole('dialog', { name: '전체 메뉴' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '전체 메뉴' })).not.toBeInTheDocument()
  })

  it('closes when the backdrop is pressed', async () => {
    const user = userEvent.setup()
    const { container } = renderShell()

    await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
    const overlay = container.querySelector('.menu-overlay')
    expect(overlay).not.toBeNull()
    await user.click(overlay as Element)
    expect(screen.queryByRole('dialog', { name: '전체 메뉴' })).not.toBeInTheDocument()
  })

  it('closes when a screen is chosen from the menu', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
    const dialog = screen.getByRole('dialog', { name: '전체 메뉴' })
    const approvals = within(dialog)
      .getAllByRole('link', { name: /승인/ })
      .find((link) => link.getAttribute('href') === '/approvals')
    await user.click(approvals as HTMLElement)

    expect(await screen.findByText('승인 본문')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '전체 메뉴' })).not.toBeInTheDocument()
  })

  it('searches and pins favourites from inside the menu', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
    const dialog = screen.getByRole('dialog', { name: '전체 메뉴' })

    await user.type(within(dialog).getByLabelText('메뉴 검색'), '기억')
    const results = within(dialog).getByRole('list', { name: '메뉴 검색 결과' })
    expect(within(results).getAllByRole('link').some((link) => link.getAttribute('href') === '/memory')).toBe(true)

    // Stars appear only while editing, so a tap on a tile never pins by accident.
    expect(within(dialog).queryByRole('button', { name: /즐겨찾기 추가/ })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: '즐겨찾기 편집' }))
    await user.click(within(dialog).getByRole('button', { name: '즐겨찾기 추가: 목표' }))
    const stored = JSON.parse(window.localStorage.getItem('aurora.preferences.v1') ?? '{}')
    expect(stored.favorites).toContain('/goals')
    // A favourite moves to the top instead of being listed twice.
    expect(within(dialog).getByText('즐겨찾기')).toBeInTheDocument()
    expect(within(dialog).getAllByRole('link', { name: '목표' })).toHaveLength(1)
  })

  it('replaces the sidebar with the menu on a phone viewport', async () => {
    setPhoneViewport(true)
    const user = userEvent.setup()
    renderShell()

    expect(screen.queryByRole('complementary', { name: '주요 메뉴' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '사이드바 접기' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
    const dialog = screen.getByRole('dialog', { name: '전체 메뉴' })
    expect(within(dialog).getByRole('button', { name: /테마:/ })).toBeInTheDocument()
    expect(within(dialog).getAllByRole('link', { name: /설정/ }).some((l) => l.getAttribute('href') === '/settings')).toBe(true)
  })
})

describe('admin shell — a browser without matchMedia', () => {
  it('opens the desktop layout instead of failing', () => {
    vi.stubGlobal('matchMedia', undefined)
    renderShell()

    expect(screen.getByRole('complementary', { name: '주요 메뉴' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '사이드바 접기' })).toBeInTheDocument()
  })
})

describe('admin shell — A20 로그아웃 버튼', () => {
  it('데스크톱 상단 헤더의 로그아웃 버튼이 signOut 을 1회 부르고 /login 으로 이동한다', async () => {
    shellSignOut.mockClear()
    const user = userEvent.setup()
    renderShell()

    const button = screen.getByRole('button', { name: '로그아웃' })
    expect(button).toHaveAttribute('type', 'button')
    await user.click(button)

    expect(shellSignOut).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('로그인 본문')).toBeInTheDocument()
  })

  it('휴대폰 상단 헤더에서도 같은 버튼이 보이고 동작한다', async () => {
    shellSignOut.mockClear()
    setPhoneViewport(true)
    const user = userEvent.setup()
    renderShell()

    const button = screen.getByRole('button', { name: '로그아웃' })
    expect(button).toBeInTheDocument()
    await user.click(button)

    expect(shellSignOut).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('로그인 본문')).toBeInTheDocument()
  })
})
