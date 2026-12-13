import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { mapPasswordUpdateError, validateNewPassword } from '../../lib/passwordPolicy'
import type { OperatorState } from '../../lib/useOperator'
import { Badge } from '../admin/ui'

/**
 * 내 비밀번호 변경 — 로그인한 계정 **본인**의 비밀번호만 바꾼다.
 *
 * `/settings` 맨 위에 두어 관리자뿐 아니라 agent·viewer 세션도 자기 계정의
 * 비밀번호를 바꿀 수 있게 한다. 다른 계정을 고르는 입력은 이 폼에 없다:
 * 관리자에 의한 타 계정 지정은 `/agents` 의 에이전트 비밀번호 폼과
 * Edge Function(`admin-update-password`) 경계를 지난다(제약: 클라이언트는
 * auth.users를 직접 수정하지 않는다 — `updateUser` 는 본인 세션에만 적용된다).
 */
export function MyPasswordCard({ operator }: { operator: OperatorState }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const client = operator.client
  const signedIn = Boolean(operator.session)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!client) return
    const invalid = validateNewPassword(password, confirm)
    if (invalid) {
      setNotice(null)
      setError(invalid)
      return
    }
    setBusy(true)
    setNotice(null)
    setError(null)
    try {
      const { error: authError } = await client.auth.updateUser({ password })
      if (authError) {
        setError(mapPasswordUpdateError(authError.message))
      } else {
        setPassword('')
        setConfirm('')
        setNotice('비밀번호를 바꿨습니다. 이 세션은 그대로 유지되고, 다음 로그인부터 새 비밀번호를 씁니다.')
      }
    } catch (cause) {
      setError(mapPasswordUpdateError(cause instanceof Error ? cause.message : '알 수 없는 오류'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card" aria-labelledby="my-password-title">
      <div className="card-head">
        <h2 id="my-password-title" className="card-title">
          내 비밀번호 변경
        </h2>
        <Badge tone="badge--muted">본인 계정만</Badge>
      </div>
      <p className="card-text">
        {operator.entity ? `${operator.entity.name}${operator.entity.handle ? ` (@${operator.entity.handle})` : ''} 계정의 비밀번호를 바꿉니다.` : '로그인한 계정의 비밀번호를 바꿉니다.'}
      </p>
      <p className="card-meta">
        여기서는 본인 비밀번호만 바꿀 수 있습니다. 다른 사람·에이전트 계정의 비밀번호는 관리자가 AI 인력 화면에서
        지정합니다. 새 비밀번호는 화면·서버 어디에도 저장되지 않습니다.
      </p>

      {notice ? (
        <div className="notice notice--ok" role="status">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}

      {!signedIn ? (
        <p className="card-text">
          {operator.loading ? (
            '세션을 확인하는 중…'
          ) : (
            <>
              로그인이 필요합니다. <Link to="/login">로그인 화면</Link>에서 먼저 로그인해 주세요.
            </>
          )}
        </p>
      ) : (
        <form onSubmit={submit}>
          <div className="field">
            <label className="label" htmlFor="my-password-new">
              새 비밀번호 <span className="req">*</span>
            </label>
            <input
              id="my-password-new"
              className="input"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="8자 이상"
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="my-password-confirm">
              새 비밀번호 확인 <span className="req">*</span>
            </label>
            <input
              id="my-password-confirm"
              className="input"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" disabled={busy || !password || !confirm}>
              {busy ? '변경 중…' : '내 비밀번호 변경'}
            </button>
          </div>
        </form>
      )}
    </article>
  )
}
