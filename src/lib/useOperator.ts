/**
 * One identity path for every admin screen.
 *
 * The shell and the pages read the session from Supabase Auth and resolve the
 * caller through `v1_whoami`. A page never guesses a role from a hidden button:
 * the server decides, and this hook only mirrors the answer so the screen can
 * explain a refusal instead of offering an action that will fail.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import type { ApiEnvelope, EntitySummary } from './auroraApi'
import { auroraApi } from './auroraApi'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv, type PublicEnv } from './env'
import { getSupabaseClient } from './supabase'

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

export function useOperator(): OperatorState {
  const [env] = useState(() => resolvePublicEnv())
  const client = useMemo(() => {
    if (!env.configured) return null
    try {
      return getSupabaseClient(env)
    } catch {
      return null
    }
  }, [env])

  const [session, setSession] = useState<Session | null>(null)
  const [entity, setEntity] = useState<EntitySummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [identityError, setIdentityError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const active = useRef(true)

  useEffect(() => {
    active.current = true
    if (!client) {
      setLoading(false)
      return () => {
        active.current = false
      }
    }

    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active.current) setSession(data.session)
      })
      .catch(() => {
        if (active.current) setIdentityError('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })

    const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (active.current) setSession(nextSession)
    })

    return () => {
      active.current = false
      subscription.subscription.unsubscribe()
    }
  }, [client])

  useEffect(() => {
    if (!client || !session) {
      setEntity(null)
      setLoading(false)
      return
    }
    let current = true
    setLoading(true)
    void auroraApi
      .whoami(client)
      .then((answer) => {
        if (!current) return
        if (answer.ok && answer.data) {
          setEntity(answer.data.entity)
          setIdentityError(null)
        } else {
          setEntity(null)
          setIdentityError(answer.message || '이 계정에 연결된 AURORA 엔티티가 없습니다.')
        }
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [client, session, nonce])

  const refreshIdentity = useCallback(() => setNonce((n) => n + 1), [])

  const signOut = useCallback(async () => {
    if (!client) return
    // A20: 실패를 조용히 삼키지 않는다. 세션이 남아 있는데 화면만 로그아웃된 것처럼
    // 보이면 사용자는 로그아웃됐다고 믿게 된다. 그래서 auth 가 돌려준 error 를
    // 그대로 던지고, 이 훅을 쓰는 화면이 안내 문구로 보여 준다(세션·엔티티는 그대로).
    const { error } = await client.auth.signOut()
    if (error) throw new Error(error.message)
    setSession(null)
    setEntity(null)
  }, [client])

  return {
    env,
    client,
    session,
    entity,
    isAdmin: entity?.role === 'admin',
    canReadOperations: entity?.role === 'admin' || entity?.role === 'agent',
    loading,
    identityError: client ? identityError : ENV_ISSUE_MESSAGE[env.issue ?? 'missing'],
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
 */
export function useEnvelope<T>(
  client: SupabaseClient | null,
  key: string,
  loader: () => Promise<ApiEnvelope<T>>,
  options: { enabled?: boolean } = {},
): EnvelopeState<T> {
  const enabled = options.enabled ?? true
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiEnvelope<T> | null>(null)
  const [loading, setLoading] = useState(false)
  const [nonce, setNonce] = useState(0)
  const loaderRef = useRef(loader)
  loaderRef.current = loader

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
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [client, key, enabled, nonce])

  return {
    data,
    error,
    loading,
    reload: () => setNonce((n) => n + 1),
    setData,
  }
}
