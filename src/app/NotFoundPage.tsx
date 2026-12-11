import { Link } from 'react-router-dom'

export function NotFoundPage() {
  return (
    <section className="page-head" aria-labelledby="nf-title">
      <p className="page-eyebrow">404</p>
      <h1 id="nf-title" className="page-title">
        화면을 찾을 수 없습니다
      </h1>
      <p className="page-lead">
        P0에는 홈, 로그인, AI 워커 화면만 있습니다. 나머지 운영센터 메뉴는 P6에서 추가됩니다.
      </p>
      <div className="btn-row">
        <Link className="btn btn--primary" to="/">
          홈으로
        </Link>
      </div>
    </section>
  )
}
