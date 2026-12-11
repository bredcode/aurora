import { Link } from 'react-router-dom'

export function NotFoundPage() {
  return (
    <section className="page-head" aria-labelledby="nf-title">
      <p className="page-eyebrow">404</p>
      <h1 id="nf-title" className="page-title">
        화면을 찾을 수 없습니다
      </h1>
      <p className="page-lead">
        주소가 잘못되었거나 이 메뉴가 없습니다. P8에서 15개 관리자 메뉴와 이관·전환 화면이 열렸습니다.
      </p>
      <div className="btn-row">
        <Link className="btn btn--primary" to="/">
          홈으로
        </Link>
      </div>
    </section>
  )
}
