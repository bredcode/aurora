/**
 * One identity path for every admin screen.
 *
 * The shell and the pages read the session from Supabase Auth and resolve the
 * caller through `v1_whoami`. A page never guesses a role from a hidden button:
 * the server decides, and this hook only mirrors the answer so the screen can
 * explain a refusal instead of offering an action that will fail.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import type { ApiEnvelope, EntitySummary } from './auroraApi'
import { auroraApi } from './auroraApi'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv, type PublicEnv } from './env'
import { OperatorContext } from './operatorContext'
import { getSupabaseClient } from './supabase'

/** A screen that was left alone longer than this reloads when it is looked at again. */
const STALE_AFTER_MS = 30_000

export interface OperatorState {
  env: PublicEnv
  client: SupabaseClient | null
  session: Session | null
  entity: EntitySummary | null
  isAdmin: boolean
  /**
   * A15: 읽기 전용 운영 조회(/tasks·/reports·/chat)를 할 수 있는 역할.
   * agent 는 목록·원본을 읽지만 검수·취소·설정 같은 쓰기는 admin 전용이다.
   */
  canReadOperations: boolean
  loading: boolean
  identityError: string | null
  signOut: () => Promise<void>
  refreshIdentity: () => void
}

interface Identity {
  userId: string
  entity: EntitySummary | null
  error: string | null
}

export function useOperator(): OperatorState {
  const shared = useContext(OperatorContext)
  const own = useOperatorState(shared !== null)
  return shared ?? own
}

/**
 * Resolves the session and the entity behind it. `skip` is for a page that already
 * has the app-wide answer: hooks must run unconditionally, requests must not.
 */
export function useOperatorState(skip = false): OperatorState {
  const [env] = useState(() => resolvePublicEnv())
  const client = useMemo(() => {
    if (skip || !env.configured) return null
    try {
      return getSupabaseClient(env)
    } catch {
      return null
    }
  }, [env, skip])

  const [session, setSession] = useState<Session | null>(null)
  // Until the stored session has been read, "no session" is not an answer. Pages
  // used to flash "로그인이 필요합니다" to a signed-in person because it was treated
  // as one.
  const [sessionRead, setSessionRead] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (!client) return
    let active = true
    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active) setSession(data.session)
      })
      .catch(() => {
        if (active) setSessionError('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })
      .finally(() => {
        if (active) setSessionRead(true)
      })

    const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return
      setSession(nextSession)
      if (nextSession) setSessionRead(true)
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [client])

  // Supabase repeats SIGNED_IN when the tab comes back and rotates the token every
  // hour. Neither changes who is signed in, so only the user id may start a new
  // lookup; otherwise the gate unmounts the page and an open sheet or a half-typed
  // note is gone.
  const userId = session?.user?.id ?? null

  useEffect(() => {
    if (!client || !userId) return
    let current = true
    void auroraApi.whoami(client).then((answer) => {
      if (!current) return
      setIdentity(
        answer.ok && answer.data
          ? { userId, entity: answer.data.entity, error: null }
          : { userId, entity: null, error: answer.message || '이 계정에 연결된 AURORA 사용자가 없습니다.' },
      )
    })
    return () => {
      current = false
    }
  }, [client, userId, nonce])

  const refreshIdentity = useCallback(() => setNonce((n) => n + 1), [])

  const signOut = useCallback(async () => {
    if (!client) return
    // A20: 실패를 조용히 삼키지 않는다. 세션이 남아 있는데 화면만 로그아웃된 것처럼
    // 보이면 사용자는 로그아웃됐다고 믿게 된다. 그래서 auth 가 돌려준 error 를
    // 그대로 던지고, 이 훅을 쓰는 화면이 안내 문구로 보여 준다(세션·엔티티는 그대로).
    const { error } = await client.auth.signOut()
    if (error) throw new Error(error.message)
    setSession(null)
    setIdentity(null)
  }, [client])

  const known = identity !== null && identity.userId === userId ? identity : null
  const entity = known?.entity ?? null

  return {
    env,
    client,
    session,
    entity,
    isAdmin: entity?.role === 'admin',
    canReadOperations: entity?.role === 'admin' || entity?.role === 'agent',
    loading: client !== null && (!sessionRead || (userId !== null && known === null)),
    identityError: client ? (sessionError ?? known?.error ?? null) : ENV_ISSUE_MESSAGE[env.issue ?? 'missing'],
    signOut,
    refreshIdentity,
  }
}

export interface EnvelopeState<T> {
  data: T | null
  error: ApiEnvelope<T> | null
  loading: boolean
  reload: () => void
  setData: (next: T | null) => void
}

/**
 * Runs one RPC whenever `key` changes.
 *
 * Pages build a key from their filters, so a filter change is a new request and
 * an unchanged filter does not re-render into an endless fetch. The answer keeps
 * the server's code and message so a missing migration reads as
 * SCHEMA_NOT_DEPLOYED rather than an empty page.
 *
 * A phone comes back to the same tab hours later, so returning to a stale screen
 * reads again (A45). The previous rows stay until the new ones arrive. `pollMs`
 * keeps a screen current while it is being looked at; nothing runs in a hidden tab.
 */
export function useEnvelope<T>(
  client: SupabaseClient | null,
  key: string,
  loader: () => Promise<ApiEnvelope<T>>,
  options: { enabled?: boolean; pollMs?: number } = {},
): EnvelopeState<T> {
  const enabled = options.enabled ?? true
  const pollMs = options.pollMs ?? 0
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiEnvelope<T> | null>(null)
  const [loading, setLoading] = useState(false)
  const [nonce, setNonce] = useState(0)
  const loaderRef = useRef(loader)
  loaderRef.current = loader
  const settledAt = useRef(0)

  useEffect(() => {
    if (!client || !enabled) {
      setLoading(false)
      return
    }
    let current = true
    setLoading(true)
    setError(null)
    void loaderRef
      .current()
      .then((answer) => {
        if (!current) return
        if (answer.ok) {
          setData(answer.data)
          setError(null)
        } else {
          setError(answer)
        }
      })
      .catch(() => {
        if (current) {
          setError({
            ok: false,
            code: 'NETWORK_ERROR',
            message: '서버에 연결하지 못했습니다.',
            data: null,
            requestId: null,
          })
        }
      })
      .finally(() => {
        if (!current) return
        settledAt.current = Date.now()
        setLoading(false)
      })
    return () => {
      current = false
    }
  }, [client, key, enabled, nonce])

  useEffect(() => {
    if (!client || !enabled) return
    const refresh = (maxAge: number) => {
      if (document.visibilityState !== 'visible' || settledAt.current === 0) return
      if (Date.now() - settledAt.current >= maxAge) setNonce((n) => n + 1)
    }
    const onVisible = () => refresh(STALE_AFTER_MS)
    document.addEventListener('visibilitychange', onVisible)
    const timer = pollMs > 0 ? window.setInterval(() => refresh(pollMs / 2), pollMs) : null
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (timer !== null) window.clearInterval(timer)
    }
  }, [client, enabled, pollMs])

  return {
    data,
    error,
    loading,
    reload: () => setNonce((n) => n + 1),
    setData,
  }
}
