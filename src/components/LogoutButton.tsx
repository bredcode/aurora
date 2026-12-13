import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { IconLogout } from './icons'
import { useOperator } from '../lib/useOperator'

/**
 * 로그아웃 버튼 — 상단 헤더와 `/settings` '계정·인증' 카드가 같은 동작을 쓴다.
 *
 * 누르면 `useOperator().signOut()` 을 **한 번** 호출하고 `/login` 으로 이동한다.
 * 진행 중에는 버튼을 비활성으로 두고(중복 클릭 1회 호출 보장), 실패하면 세션을
 * 그대로 둔 채 안내 문구를 보여 준다 — 성공한 것처럼 넘어가지 않는다.
 *
 * `aria-label` 은 항상 둔다. 좁은 화면에서 글자를 숨기고 아이콘만 보여도
 * 접근성 이름은 남는다.
 */
export function LogoutButton({ className = 'btn btn--ghost', label = '로그아웃' }: { className?: string; label?: string }) {
  const { signOut } = useOperator()
  const navigate = useNavigate()
  const busy = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleLogout() {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError(null)
    try {
      await signOut()
      navigate('/login', { replace: true })
    } catch {
      setError('로그아웃하지 못했습니다. 연결을 확인하고 다시 시도하세요.')
    } finally {
      busy.current = false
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
