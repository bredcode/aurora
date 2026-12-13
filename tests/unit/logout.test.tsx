/**
 * UNIT — A20 로그아웃 버튼 (상단 헤더 · `/settings` '계정·인증' 카드)
 *
 * 셸과 설정 화면이 **실제** `useOperator` 를 쓰는 경로를 그대로 검증한다. Supabase
 * 클라이언트만 가짜로 두어 네트워크 없이 렌더하고, `client.auth.signOut` 의 응답으로
 * 성공·실패·진행 중을 만든다.
 *
 * 고정하는 성질:
 *  - 두 위치의 버튼이 `signOut()` 을 정확히 1회 부르고 `/login` 으로 이동한다.
 *  - 실패하면 세션을 그대로 둔 채 안내 문구를 보여 주고 이동하지 않는다.
 *  - 진행 중에는 버튼이 비활성이고 중복 클릭이 두 번째 호출을 만들지 않는다.
 *  - `/settings` 의 기존 '로그인 화면' 링크는 그대로 남는다.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const supabaseMock = vi.hoisted(() => ({ getSupabaseClient: vi.fn() }))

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

vi.mock('../../src/lib/supabase', () => ({ getSupabaseClient: supabaseMock.getSupabaseClient }))

import { AppShell } from '../../src/app/AppShell'
import { SettingsPage } from '../../src/features/settings/SettingsPage'

function makeSession(): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id: 'user-1', email: 'admin@example.com' },
  } as unknown as Session
}

function envelope<T>(data: T) {
  return { ok: true, code: 'OK', message: 'OK', data, requestId: 'req-1' }
}

const SETTINGS = {
  entity: { id: 'entity-admin', name: '이명박', handle: 'admin', role: 'admin', status: 'active' },
  policies: [],
  emergencyStop: null,
  notifications: {
    quietStart: '22:00',
    quietEnd: '07:00',
    timezone: 'Asia/Seoul',
    criticalBypass: true,
    channels: { web: true, email: false, push: false },
    version: 1,
    updatedAt: '2026-12-11T00:00:00Z',
  },
  delivery: { webCenter: { state: 'active' }, email: { state: 'not_connected' }, push: { state: 'not_connected' } },
  freeResource: { observed: true, observedBytes: 104857600, limitBytes: 524288000, percent: 20, band: 'normal' },
  securityNotes: [],
}

function setupClient(signOut: () => Promise<{ error: { message: string } | null }>) {
  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: makeSession() }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn(signOut),
    },
    rpc: vi.fn(async (fn: string) => {
      if (fn === 'v1_whoami') {
        return {
          data: envelope({ entity: { id: 'entity-admin', role: 'admin', kind: 'human', name: '이명박', handle: 'admin', status: 'active' } }),
          error: null,
        }
      }
      if (fn === 'v1_get_settings') return { data: envelope(SETTINGS), error: null }
      return { data: null, error: { message: `unexpected rpc ${fn}` } }
    }),
  }
  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return client
}

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/home']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="home" element={<p>홈 본문</p>} />
        </Route>
        <Route path="login" element={<p>로그인 본문</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

function renderSettings() {
  return render(
    <MemoryRouter initialEntries={['/settings']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="settings" element={<SettingsPage />} />
        <Route path="login" element={<p>로그인 본문</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  window.localStorage.clear()
  supabaseMock.getSupabaseClient.mockReset()
})

describe('A20 상단 헤더 로그아웃', () => {
  it('상단 헤더에 로그아웃 버튼이 있고, 누르면 signOut 1회 후 /login 으로 이동한다', async () => {
    const client = setupClient(async () => ({ error: null }))
    const user = userEvent.setup()
    renderShell()

    const button = screen.getByRole('button', { name: '로그아웃' })
    await user.click(button)

    expect(client.auth.signOut).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('로그인 본문')).toBeInTheDocument()
  })

  it('좁은 화면에서도 같은 접근성 이름의 버튼이 남는다', () => {
    setupClient(async () => ({ error: null }))
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(max-width: 900px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
    renderShell()

    const button = screen.getByRole('button', { name: '로그아웃' })
    expect(button).toBeInTheDocument()
    // 글자는 좁은 폭에서 숨기지만(CSS), 접근성 이름은 버튼의 aria-label 이 갖는다.
    expect(button.getAttribute('aria-label')).toBe('로그아웃')
    // @ts-expect-error — jsdom starts without matchMedia; removing ours restores that.
    delete window.matchMedia
  })
})

describe('A20 로그아웃 실패와 진행 중', () => {
  it('실패하면 세션을 그대로 두고 안내 문구를 보여 주며 /login 으로 넘어가지 않는다', async () => {
    const client = setupClient(async () => ({ error: { message: 'Failed to fetch' } }))
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('로그아웃하지 못했습니다')
    expect(client.auth.signOut).toHaveBeenCalledTimes(1)
    expect(screen.getByText('홈 본문')).toBeInTheDocument()
    expect(screen.queryByText('로그인 본문')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '로그아웃' })).not.toBeDisabled()
  })

  it('진행 중에는 비활성이고 중복 클릭이 signOut 을 두 번 부르지 않는다', async () => {
    let finish: (value: { error: null }) => void = () => {}
    const pending = new Promise<{ error: null }>((resolve) => {
      finish = resolve
    })
    const client = setupClient(() => pending)
    const user = userEvent.setup()
    renderShell()

    const button = screen.getByRole('button', { name: '로그아웃' })
    await user.click(button)
    expect(button).toBeDisabled()
    expect(button.getAttribute('aria-busy')).toBe('true')

    await user.click(button)
    expect(client.auth.signOut).toHaveBeenCalledTimes(1)

    finish({ error: null })
    await waitFor(() => expect(screen.getByText('로그인 본문')).toBeInTheDocument())
    expect(client.auth.signOut).toHaveBeenCalledTimes(1)
  })
})

describe('A20 /settings 계정·인증 카드', () => {
  it('로그아웃 버튼이 있고 기존 로그인 화면 링크는 그대로이며, 누르면 signOut 1회 후 /login 으로 이동한다', async () => {
    const client = setupClient(async () => ({ error: null }))
    const user = userEvent.setup()
    renderSettings()

    // 계정·인증 카드가 그려질 때까지 기다린다(설정 RPC 결과).
    const loginLink = await screen.findByRole('link', { name: '로그인 화면' })
    expect(loginLink.getAttribute('href')).toBe('/login')

    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(client.auth.signOut).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('로그인 본문')).toBeInTheDocument()
  })
})

describe('A20 R1 로그아웃 초안 정리와 교차 버튼 중복', () => {
  const draftKey = (userId: string, taskId: string) => `aurora:draft:${userId}:${taskId}`

  it('성공하면 그 계정의 로컬 초안만 지우고 다른 계정의 초안은 남긴다', async () => {
    setupClient(async () => ({ error: null }))
    window.localStorage.setItem(draftKey('user-1', 'task-a'), '{"title":"미제출 초안"}')
    window.localStorage.setItem(draftKey('user-2', 'task-b'), '{"title":"다른 계정 초안"}')
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByText('로그인 본문')).toBeInTheDocument()
    expect(window.localStorage.getItem(draftKey('user-1', 'task-a'))).toBeNull()
    expect(window.localStorage.getItem(draftKey('user-2', 'task-b'))).not.toBeNull()
  })

  it('실패하면 세션과 함께 초안도 그대로 둔다', async () => {
    setupClient(async () => ({ error: { message: 'Failed to fetch' } }))
    window.localStorage.setItem(draftKey('user-1', 'task-a'), '{"title":"미제출 초안"}')
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('로그아웃하지 못했습니다')
    expect(window.localStorage.getItem(draftKey('user-1', 'task-a'))).not.toBeNull()
  })

  it('세션이 아직 채워지지 않은 상태에서 눌러도 저장된 세션의 초안을 지운다', async () => {
    const client = setupClient(async () => ({ error: null }))
    // useOperator 의 첫 getSession 은 아직 세션이 없는 것처럼 두고, 버튼의 확인 호출은
    // 브라우저에 저장된 세션(user-1)을 돌려준다 — 마운트 직후 클릭하는 경합을 재현한다.
    client.auth.getSession = vi
      .fn()
      .mockResolvedValueOnce({ data: { session: null }, error: null })
      .mockResolvedValue({ data: { session: makeSession() }, error: null })
    window.localStorage.setItem(draftKey('user-1', 'task-a'), '{"title":"미제출 초안"}')
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByText('로그인 본문')).toBeInTheDocument()
    expect(client.auth.signOut).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem(draftKey('user-1', 'task-a'))).toBeNull()
  })

  it('헤더와 설정 카드의 버튼이 함께 있어도 signOut 을 한 번만 부른다', async () => {
    let finish: (value: { error: null }) => void = () => {}
    const pending = new Promise<{ error: null }>((resolve) => {
      finish = resolve
    })
    const client = setupClient(() => pending)
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/settings']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="login" element={<p>로그인 본문</p>} />
        </Routes>
      </MemoryRouter>,
    )

    // 설정 카드가 그려져 두 버튼(헤더 + 카드)이 함께 있는 상태를 만든다.
    await screen.findByRole('link', { name: '로그인 화면' })
    const buttons = screen.getAllByRole('button', { name: '로그아웃' })
    expect(buttons).toHaveLength(2)

    await user.click(buttons[0])
    await user.click(buttons[1])
    expect(client.auth.signOut).toHaveBeenCalledTimes(1)

    finish({ error: null })
    await waitFor(() => expect(screen.getByText('로그인 본문')).toBeInTheDocument())
    expect(client.auth.signOut).toHaveBeenCalledTimes(1)
  })
})
