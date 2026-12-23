import { Link } from 'react-router-dom'
import { resolvePublicEnv } from '../../lib/env'
import { Badge } from '../admin/ui'

/**
 * What this build is connected to, and what it cannot do yet. It used to sit at the
 * bottom of the home screen; it is reference material, so it lives here (A45). The
 * second list stays on the page rather than in a fold: a limit nobody can see is the
 * same as a claim that it works.
 */
export function SystemStatusCard() {
  const env = resolvePublicEnv()
  const rows = [
    {
      name: '서버 연결',
      ok: env.configured,
      state: env.configured ? '공개 설정 있음' : '설정 없음',
      note: env.configured
        ? '이 화면은 서버의 공개 주소와 공개 키만 갖고 있습니다.'
        : 'VITE_SUPABASE_URL과 VITE_SUPABASE_PUBLISHABLE_KEY를 넣고 다시 빌드해야 로그인할 수 있습니다.',
    },
    {
      name: '중앙 DB',
      ok: env.configured,
      state: 'Supabase 무료',
      note: '아직 적용하지 않은 DB 업데이트가 있으면 그 화면은 빈 목록 대신 오류를 표시합니다.',
    },
    { name: '사이트', ok: true, state: 'Cloudflare Pages 무료', note: '정적 파일만 올라가며, 이전 배포로 되돌릴 수 있습니다.' },
    {
      name: '자동 검사 (CI)',
      ok: true,
      state: '구성됨',
      note: 'PR마다 테스트·빌드·비밀값 검사를 돌립니다. 결과는 이 화면이 아니라 GitHub Actions에서 확인합니다.',
    },
  ]
  return (
    <section className="card" aria-labelledby="system-status-title">
      <h2 id="system-status-title" className="card-title">
        시스템 상태
      </h2>
      <ul className="list">
        {rows.map((row) => (
          <li key={row.name} className="history-item">
            <span className="list-row-head">
              <strong>{row.name}</strong>
              <Badge tone={row.ok ? 'badge--ok' : 'badge--wait'}>{row.state}</Badge>
            </span>
            <span className="todo-meta">{row.note}</span>
          </li>
        ))}
      </ul>
      <h3 className="card-title">아직 안 되는 것</h3>
      <ul className="bullet-list">
        <li>실제 외부 AI 앱이 일을 가져가 끝내는 왕복 검증 — 기록된 증거 0건</li>
        <li>이메일·휴대폰 푸시 알림 발송</li>
        <li>AI가 쓴 요약 — 홈의 숫자는 서버가 센 값입니다</li>
        <li>예전 예약 작업을 대신 멈추거나 실행하는 일 — <Link to="/migration">이관 화면</Link>은 비교만 합니다</li>
        <li>GitHub PR·검사 결과를 이 화면에서 바로 읽는 일</li>
        <li>외부 AI 앱 안에서 이미 시작된 행동을 멈추는 일</li>
      </ul>
    </section>
  )
}
