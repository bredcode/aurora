import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { IconLogout } from './icons'
import { useOperator } from '../lib/useOperator'
import { clearDraftsForUser } from '../features/agent/draftStorage'

/**
 * 로그인 화면(계정 교체) 전에, 이 브라우저에 남은 그 계정의 결과 초안을 지운다.
 *
 * 초안 키는 `aurora:draft:{userId}:{taskId}` 로 계정별로 나뉘어 있다. 로그아웃 뒤
 * 다음 사람이 같은 브라우저를 쓰면 자기 계정의 초안만 보이지만, 그 전 사용자의
 * 미제출 초안이 디스크에 남는 것을 막는 것은 로그아웃 경로의 몫이다(LoginPage·
 * AgentPage 도 성공한 로그아웃 뒤 같은 정리를 한다). 실패한 로그아웃에서는 세션이
 * 살아 있으므로 초안도 그대로 둔다.
 */
function clearOwnDrafts(userId: string | null | undefined) {
  clearDraftsForUser(userId ?? null)
}

/**
 * 같은 화면에 이 버튼이 둘 이상 렌더될 수 있다(상단 헤더 + `/settings` '계정·인증' 카드).
 * 인스턴스별 ref/state 만으로는 한쪽이 처리 중일 때 다른 쪽이 별도 signOut 을 시작할 수
 * 있으므로, 실행 중 표시를 모듈 수준에 두어 화면 전체에서 한 번만 실행한다.
 */
let signingOut = false

/**
 * 로그아웃 버튼 — 상단 헤더와 `/settings` '계정·인증' 카드가 같은 동작을 쓴다.
 *
 * 누르면 `useOperator().signOut()` 을 **한 번** 호출하고, 성공하면 이 계정의 로컬
 * 결과 초안을 지운 뒤 `/login` 으로 이동한다. 진행 중에는 버튼을 비활성으로 두고
 * (중복 클릭 1회 호출 보장), 실패하면 세션과 초안을 그대로 둔 채 안내 문구를
 * 보여 준다 — 성공한 것처럼 넘어가지 않는다.
 *
 * `aria-label` 은 항상 둔다. 좁은 화면에서 글자를 숨기고 아이콘만 보여도
 * 접근성 이름은 남는다.
 */
export function LogoutButton({ className = 'btn btn--ghost', label = '로그아웃' }: { className?: string; label?: string }) {
  const { signOut, session, client } = useOperator()
  const navigate = useNavigate()
  const busy = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleLogout() {
    if (busy.current || signingOut) return
    busy.current = true
    signingOut = true
    setPending(true)
    setError(null)
    try {
      // signOut 이 세션을 비우기 전에 계정 id 를 확보한다(초안 키 접두사에 쓴다).
      // useOperator 의 session 은 마운트 직후 null 이고 getSession() 이 비동기로 채우므로,
      // 그 사이에 눌러도 실제 저장된 세션의 계정을 찾아 초안 키 접두사를 얻는다.
      let userId = session?.user.id ?? null
      if (!userId && client) {
        try {
          const { data } = await client.auth.getSession()
          userId = data.session?.user.id ?? null
        } catch {
          // 세션을 읽지 못하면 null 로 두고, 성공한 로그아웃 뒤 익명 키만 정리한다.
        }
      }
      await signOut()
      clearOwnDrafts(userId)
      navigate('/login', { replace: true })
    } catch {
      setError('로그아웃하지 못했습니다. 연결을 확인하고 다시 시도하세요.')
    } finally {
      busy.current = false
      signingOut = false
      setPending(false)
    }
  }

  return (
    <span className="logout-control">
      <button
        type="button"
        className={`${className} logout-button`}
        onClick={handleLogout}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-label={label}
        title={label}
      >
        <IconLogout size={18} />
        <span className="logout-label">{pending ? '로그아웃 중…' : label}</span>
      </button>
      {error ? (
        <span className="logout-error" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  )
}
