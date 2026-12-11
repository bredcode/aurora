import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter } from 'react-router-dom'

const supabaseMock = vi.hoisted(() => ({ getSupabaseClient: vi.fn() }))

// Configured public env: this file tests the signed-in branches of /login.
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

import { LoginPage } from '../../src/features/auth/LoginPage'
import { loadDraft, saveDraft, type ResultDraft } from '../../src/features/agent/draftStorage'

type AuthListener = (event: string, session: Session | null) => void

function makeSession(id = 'user-1', email = 'admin@example.com'): Session {
  return {
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    expires_at: 1_900_000_000,
    user: { id, email },
  } as unknown as Session
}

function setupClient(options: {
  session?: Session | null
  signOutError?: { message: string } | null
  signOutThrows?: boolean
}) {
  const listeners: AuthListener[] = []
  const unsubscribe = vi.fn()
  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: options.session ?? null }, error: null }),
      onAuthStateChange: vi.fn((listener: AuthListener) => {
        listeners.push(listener)
        return { data: { subscription: { unsubscribe } } }
      }),
      signOut: vi.fn(async () => {
        if (options.signOutThrows) throw new Error('network down')
        return { error: options.signOutError ?? null }
      }),
      signInWithPassword: vi.fn(),
    },
  }
  supabaseMock.getSupabaseClient.mockReturnValue(client)
  return { client, listeners, unsubscribe }
}

function renderLogin() {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <LoginPage />
    </MemoryRouter>,
  )
}

const DRAFT: ResultDraft = {
  title: '임시 초안',
  body: '로그아웃 시 지워져야 하는 값',
  sourceUrl: '',
  observedAt: '',
  unknowns: '',
  completion: 'complete',
}

describe('LoginPage session handling', () => {
  beforeEach(() => {
    window.localStorage.clear()
    supabaseMock.getSupabaseClient.mockReset()
  })

  it('reflects the current session found on load', async () => {
    setupClient({ session: makeSession() })
    renderLogin()

    expect(await screen.findByRole('heading', { name: '로그인됨' })).toBeInTheDocument()
    expect(screen.getByText('admin@example.com')).toBeInTheDocument()
  })

  it('keeps the session and explains the failure when signOut returns an error', async () => {
    const user = userEvent.setup()
    setupClient({ session: makeSession(), signOutError: { message: 'Failed to fetch' } })
    saveDraft({ userId: 'user-1', taskId: 'task-1' }, DRAFT)
    renderLogin()

    await screen.findByRole('heading', { name: '로그인됨' })
    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('로그아웃하지 못했습니다')
    // The session card must stay: pretending to be signed out would hide a live session.
    expect(screen.getByRole('heading', { name: '로그인됨' })).toBeInTheDocument()
    expect(loadDraft({ userId: 'user-1', taskId: 'task-1' }).status).toBe('loaded')
  })

  it('clears only that account’s drafts after a successful sign-out', async () => {
    const user = userEvent.setup()
    setupClient({ session: makeSession('user-1') })
    saveDraft({ userId: 'user-1', taskId: 'task-1' }, DRAFT)
    saveDraft({ userId: 'user-2', taskId: 'task-1' }, DRAFT)
    renderLogin()

    await screen.findByRole('heading', { name: '로그인됨' })
    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByRole('heading', { name: '운영센터 로그인' })).toBeInTheDocument()
    expect(loadDraft({ userId: 'user-1', taskId: 'task-1' }).status).toBe('empty')
    expect(loadDraft({ userId: 'user-2', taskId: 'task-1' }).status).toBe('loaded')
  })

  it('treats a thrown signOut as a failure and keeps showing the session', async () => {
    const user = userEvent.setup()
    setupClient({ session: makeSession(), signOutThrows: true })
    renderLogin()

    await screen.findByRole('heading', { name: '로그인됨' })
    await user.click(screen.getByRole('button', { name: '로그아웃' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('로그아웃 요청을 보내지 못했습니다')
    expect(screen.getByRole('heading', { name: '로그인됨' })).toBeInTheDocument()
  })

  it('follows session changes pushed by Supabase (expiry, other tab)', async () => {
    const { listeners } = setupClient({ session: makeSession('user-1') })
    renderLogin()
    await screen.findByRole('heading', { name: '로그인됨' })

    await act(async () => {
      listeners[0]('SIGNED_OUT', null)
    })
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '운영센터 로그인' })).toBeInTheDocument()
    })

    await act(async () => {
      listeners[0]('SIGNED_IN', makeSession('user-2', 'second@example.com'))
    })
    expect(await screen.findByText('second@example.com')).toBeInTheDocument()
  })

  it('unsubscribes from auth changes on unmount', async () => {
    const { unsubscribe } = setupClient({ session: makeSession() })
    const view = renderLogin()
    await screen.findByRole('heading', { name: '로그인됨' })

    view.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
