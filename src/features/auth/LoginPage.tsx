import { useEffect, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import { auroraApi, type EntitySummary } from '../../lib/auroraApi'
import { ANONYMOUS_USER_ID, clearDraftsForUser } from '../agent/draftStorage'

function mapAuthError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('invalid login credentials')) return '이메일 또는 비밀번호가 올바르지 않습니다.'
  if (m.includes('email not confirmed')) return '이메일 확인이 끝나지 않았습니다. 관리자에게 문의하세요.'
  if (m.includes('too many requests') || m.includes('rate limit')) {
    return '시도가 너무 많습니다. 잠시 후 다시 시도하세요.'
  }
  if (m.includes('failed to fetch') || m.includes('network')) {
    return '네트워크 또는 Supabase 주소를 확인할 수 없습니다.'
  }
  return '로그인하지 못했습니다. 설정과 계정을 확인하세요.'
}

function mapSignOutError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('failed to fetch') || m.includes('network')) {
    return '네트워크 때문에 로그아웃하지 못했습니다. 연결을 확인하고 다시 시도하세요.'
  }
  return '로그아웃하지 못했습니다. 세션이 그대로 남아 있으니 다시 시도하세요.'
}

/**
 * Admin sign-in against Supabase Auth. Sign-up is closed by design
 * (MASTER_SPEC.md §11): accounts are invited, never self-registered here.
 */
export function LoginPage() {
  const [env] = useState(() => resolvePublicEnv())
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [session, setSession] = useState<Session | null>(null)
  const [entity, setEntity] = useState<EntitySummary | null>(null)
  const [entityNote, setEntityNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!env.configured) return
    let active = true
    const client = getSupabaseClient(env)
    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active) setSession(data.session)
      })
      .catch(() => {
        if (active) setError('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })

    // Session expiry and a sign-out in another tab must reach this page too.
    const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return
      setSession(nextSession)
      if (nextSession === null) setPassword('')
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [env])

  // The entity (and its role) exists only on the server. Ask v1_whoami instead
  // of guessing from the Auth user, and show the refusal reason when there is no
  // linked entity yet.
  useEffect(() => {
    if (!env.configured || !session) {
      setEntity(null)
      setEntityNote(null)
      return
    }

    let active = true
    let client
    try {
      client = getSupabaseClient(env)
    } catch {
      setEntityNote('Supabase 클라이언트를 만들지 못했습니다. 공개 설정 값을 확인하세요.')
      return
    }

    void auroraApi
      .whoami(client)
      .then((result) => {
        if (!active) return
        if (result.ok && result.data?.entity) {
          setEntity(result.data.entity)
          setEntityNote(null)
        } else {
          setEntity(null)
          setEntityNote(`${result.message} (${result.code})`)
        }
      })
      .catch(() => {
        if (active) setEntityNote('엔티티를 확인하지 못했습니다. 잠시 후 다시 시도하세요.')
      })

    return () => {
      active = false
    }
  }, [env, session])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!env.configured) return
    setBusy(true)
    setError(null)
    try {
      const client = getSupabaseClient(env)
      const { data, error: authError } = await client.auth.signInWithPassword({ email, password })
      if (authError) {
        setError(mapAuthError(authError.message))
      } else {
        setSession(data.session)
        setPassword('')
      }
    } catch {
      setError('Supabase 클라이언트를 만들지 못했습니다. 공개 설정 값을 확인하세요.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSignOut() {
    if (!env.configured) return
    const userId = session?.user.id ?? ANONYMOUS_USER_ID
    setBusy(true)
    setError(null)
    try {
      const client = getSupabaseClient(env)
      const { error: signOutError } = await client.auth.signOut()
      if (signOutError) {
        // The session may still be alive: keep the card and say so instead of
        // pretending the user is logged out.
        setError(mapSignOutError(signOutError.message))
        return
      }
      // Local drafts belong to the account that just left this browser.
      clearDraftsForUser(userId)
      setSession(null)
      setEntity(null)
      setEntityNote(null)
    } catch {
      setError('로그아웃 요청을 보내지 못했습니다. 네트워크와 Supabase 설정을 확인하세요.')
    } finally {
      setBusy(false)
    }
  }

  if (session) {
    return (
      <section className="page-head" aria-labelledby="login-title">
        <p className="page-eyebrow">관리자 인증</p>
        <h1 id="login-title" className="page-title">
          로그인됨
        </h1>
        <div className="card">
          <div className="card-head">
            <h2 className="card-title">현재 세션</h2>
            <span className="badge badge--ok">Supabase Auth</span>
          </div>
          <dl className="dl">
            <dt>계정</dt>
            <dd>{session.user.email ?? session.user.id}</dd>
            <dt>연결된 엔티티</dt>
            <dd>{entity ? `${entity.name} (${entity.kind})` : '미확인'}</dd>
            <dt>역할</dt>
            <dd>{entity ? entity.role : '미확인'}</dd>
            <dt>세션 만료</dt>
            <dd>{session.expires_at ? new Date(session.expires_at * 1000).toLocaleString('ko-KR') : '미확인'}</dd>
          </dl>
          {entityNote ? (
            <p className="notice notice--warn" role="status">
              {entityNote}
              <br />
              Auth 로그인은 되었지만 AURORA 권한이 아직 없습니다. 관리자가{' '}
              <span className="code-inline">app_private.entities</span>에 이 계정을 연결해야 업무
              목록·가져오기·제출이 열립니다.
            </p>
          ) : (
            <p className="help">
              역할과 엔티티는 서버(v1_whoami)가 정합니다. 화면 표시는 권한이 아니며, 실제 판단은
              각 RPC가 다시 검증합니다.
            </p>
          )}
          <div className="btn-row">
            <button type="button" className="btn" onClick={handleSignOut} disabled={busy}>
              로그아웃
            </button>
          </div>
          {error ? (
            <p className="error-text" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </section>
    )
  }

  const disabled = !env.configured || busy
  const envNoteId = 'login-env-note'

  return (
    <section className="page-head" aria-labelledby="login-title">
      <p className="page-eyebrow">관리자 인증</p>
      <h1 id="login-title" className="page-title">
        운영센터 로그인
      </h1>
      <p className="page-lead">
        관리자 계정은 사용자 본인만 보유합니다. 회원가입은 열지 않고 초대된 계정만 로그인합니다.
      </p>

      {!env.configured ? (
        <p className="notice notice--warn" id={envNoteId}>
          {env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing}
          <br />
          <span className="code-inline">.env.example</span>을 <span className="code-inline">.env</span>로
          복사하고 공개 값만 채우면 로그인이 열립니다. 비밀키(service_role·DB 비밀번호)는 절대 넣지
          않습니다.
        </p>
      ) : null}

      <div className="card">
        <form className="form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label className="label" htmlFor="login-email">
              이메일<span className="req" aria-hidden="true">*</span>
            </label>
            <input
              id="login-email"
              name="email"
              className="input"
              type="email"
              autoComplete="username"
              inputMode="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={disabled}
              aria-describedby={env.configured ? undefined : envNoteId}
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="login-password">
              비밀번호<span className="req" aria-hidden="true">*</span>
            </label>
            <input
              id="login-password"
              name="password"
              className="input"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={disabled}
              aria-describedby={env.configured ? 'login-password-help' : envNoteId}
            />
            <p className="help" id="login-password-help">
              비밀번호는 브라우저에서 Supabase Auth로만 전송되며 저장소·로그에 남기지 않습니다.
            </p>
          </div>

          <div className="btn-row">
            <button type="submit" className="btn btn--primary" disabled={disabled}>
              {busy ? '로그인 중…' : '로그인'}
            </button>
            {!env.configured ? (
              <span className="help" id="login-disabled-reason">
                Supabase 공개 설정이 없어 비활성 상태입니다.
              </span>
            ) : null}
          </div>

          <p className="help" role="status" aria-live="polite">
            {busy ? '인증 요청을 보냈습니다.' : ''}
          </p>

          {error ? (
            <p className="error-text" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </div>
    </section>
  )
}
