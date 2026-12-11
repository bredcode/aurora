import { NavLink, Outlet } from 'react-router-dom'
import { AuroraMark } from '../components/AuroraMark'
import { resolvePublicEnv } from '../lib/env'

const NAV_ITEMS = [
  { to: '/', label: '홈', hint: '상태' },
  { to: '/login', label: '로그인', hint: 'Supabase Auth' },
  { to: '/agent', label: 'AI 워커', hint: 'Pull · Claim · Submit' },
  { to: '/apps', label: '앱·바인딩', hint: '연결·가용 상태' },
  { to: '/planning', label: '기획·검증', hint: 'PLAN·승인' },
  { to: '/memory', label: '기억', hint: '스코프·충돌·버전' },
  { to: '/learning', label: '학습·평가', hint: '제안·원복·성과' },
] as const

/**
 * Responsive shell: sidebar on desktop, compact bar on mobile.
 * Only routes that actually exist are listed — no dead navigation.
 */
export function AppShell() {
  const env = resolvePublicEnv()

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        본문으로 건너뛰기
      </a>

      <aside className="sidebar" aria-label="주요 메뉴">
        <NavLink to="/" className="brand">
          <AuroraMark size={38} />
          <span className="brand-text">
            <span className="brand-word">AURORA</span>
            <span className="brand-sub">PERSONAL AI OS</span>
          </span>
        </NavLink>

        <nav className="nav" aria-label="화면">
          <span className="nav-label" aria-hidden="true">
            운영 화면
          </span>
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} className="nav-link" end={item.to === '/'}>
              <span>{item.label}</span>
              <span className="nav-hint">{item.hint}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-foot">
          <span>Intelligence in motion.</span>
          <span>
            {env.configured ? '공개 설정 감지됨' : 'Supabase 공개 설정 미입력'}
          </span>
          <span>무료 범위 · 결제 없음</span>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <p className="topbar-title">
            운영센터 <span aria-hidden="true">·</span> P5 기억·학습·성과
          </p>
          <span
            className={`badge ${env.configured ? 'badge--ok' : 'badge--muted'}`}
            aria-label={`Supabase 설정 상태: ${env.configured ? '설정됨' : '미설정'}`}
          >
            {env.configured ? 'Supabase 설정됨' : 'Supabase 미설정'}
          </span>
        </header>

        <main id="main-content" className="content" tabIndex={-1}>
          <Outlet />
        </main>

        <footer className="footer-note">
          AURORA P5 · 정적 SPA · 실제 앱 왕복 검증 전에는 “연결됨”으로 표시하지 않습니다.
        </footer>
      </div>
    </div>
  )
}
