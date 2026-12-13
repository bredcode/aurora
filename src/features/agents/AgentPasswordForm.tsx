import { useState, type FormEvent } from 'react'
import { updateAgentPassword, type FunctionsClient } from '../../lib/adminPasswordApi'
import { validateNewPassword } from '../../lib/passwordPolicy'
import { Badge } from '../admin/ui'

/**
 * 관리자 전용 — 에이전트 계정의 비밀번호를 새 값으로 지정한다.
 *
 * 에이전트 이메일은 내부용 주소(@pickle.com·@cue.com·@muse.com 등)라 비밀번호
 * 재설정 메일이 닿지 않는다. 그래서 관리자가 직접 지정하는 경로가 실질적인
 * 복구 수단이다. 실제 변경은 Edge Function(`admin-update-password`)이
 * service_role로 수행하고, 서버 RPC가 호출자의 role='admin'과 대상의
 * kind='agent'를 다시 확인한다(화면 숨김은 권한이 아니다 — AGENTS.md §4).
 *
 * 이 폼은 `/agents` 상세(관리자 화면) 안에서만 렌더한다. agent·viewer 세션에는
 * 대상 선택 UI 자체가 없고, 함수를 직접 호출해도 서버 판정에서 403 이다.
 */
export function AgentPasswordForm({
  client,
  agent,
}: {
  client: FunctionsClient | null
  agent: { id: string; name: string; handle: string | null }
}) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!client) {
      setNotice(null)
      setWarning(null)
      setError('Supabase 클라이언트가 없어 요청을 보낼 수 없습니다. 공개 설정을 확인하세요.')
      return
    }
    const invalid = validateNewPassword(password, confirm)
    if (invalid) {
      setNotice(null)
      setWarning(null)
      setError(invalid)
      return
    }
    setBusy(true)
    setNotice(null)
    setWarning(null)
    setError(null)
    try {
      const result = await updateAgentPassword(client, { entityId: agent.id, password })
      if (result.ok) {
        setPassword('')
        setConfirm('')
        setNotice(`${agent.name} 계정의 비밀번호를 새 값으로 지정했습니다. 그 계정은 다음 로그인부터 새 비밀번호를 씁니다.`)
        // 비밀번호는 바뀌었지만 감사 기록이 남지 않은 경우를 성공 안내만으로 감추지 않는다.
        if (result.audit === 'failed') {
          setWarning(result.warning ?? '비밀번호는 바뀌었지만 감사 기록을 남기지 못했습니다.')
        }
      } else {
        setError(`${result.message} (${result.code})`)
      }
    } catch (cause) {
      setError(
        `비밀번호를 바꾸지 못했습니다: ${cause instanceof Error ? cause.message : '알 수 없는 오류'}`,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="account-password-panel" aria-labelledby="agent-password-title">
      <div className="card-head">
        <h3 id="agent-password-title" className="card-title">계정 비밀번호</h3>
        <Badge tone="badge--muted">관리자</Badge>
      </div>
      <p className="card-meta">
        {agent.name}
        {agent.handle ? ` (@${agent.handle})` : ''} 계정의 새 비밀번호를 지정합니다. 에이전트 주소는 내부용이라 재설정
        메일을 받을 수 없어 이 경로를 씁니다. 새 값은 저장되지 않으며, 변경하면 그 계정의 기존 비밀번호는 즉시 쓸 수
        없게 됩니다.
      </p>

      {notice ? (
        <div className="notice notice--ok" role="status">
          {notice}
        </div>
      ) : null}
      {warning ? (
        <div className="notice notice--warn" role="status">
          {warning}
        </div>
      ) : null}
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}

      <form onSubmit={submit}>
        <div className="field">
          <label className="label" htmlFor="agent-password-new">
            새 비밀번호 <span className="req">*</span>
          </label>
          <input
            id="agent-password-new"
            className="input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="8자 이상"
          />
        </div>
        <div className="field">
          <label className="label" htmlFor="agent-password-confirm">
            새 비밀번호 확인 <span className="req">*</span>
          </label>
          <input
            id="agent-password-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </div>
        <div className="btn-row">
          <button type="submit" className="btn btn--primary" disabled={busy || !password || !confirm}>
            {busy ? '지정 중…' : '이 계정의 비밀번호 지정'}
          </button>
        </div>
      </form>
    </section>
  )
}
