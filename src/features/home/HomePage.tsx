import { Link } from 'react-router-dom'
import { resolvePublicEnv } from '../../lib/env'

/**
 * P0 home: honest status of the bootstrap. Nothing here claims a working
 * external-app round trip or a live database — those are P0 gates that are
 * still open (docs/TRACEABILITY.md).
 */
export function HomePage() {
  const env = resolvePublicEnv()

  return (
    <>
      <section className="page-head" aria-labelledby="home-title">
        <p className="page-eyebrow">AURORA · P0 부트스트랩</p>
        <h1 id="home-title" className="page-title">
          사람은 목표만 말하고,
          <br />
          에이전트가 가져가 일합니다.
        </h1>
        <p className="page-lead">
          Personal AI OS의 운영센터입니다. 이 화면은 저장소·문서·앱이 자리 잡았는지를 보여 주는 P0
          상태판이며, 실제 외부 AI 앱 왕복과 데이터베이스 마이그레이션은 아직 검증 전입니다. 이 PR은
          스캐폴딩 한정이고 CI는 저장소에 포함되지 못해, P0 완료나 제품 동작 완료를 뜻하지 않습니다.
        </p>
        <div className="btn-row">
          <Link className="btn btn--primary" to="/agent">
            AI 워커 화면 열기
          </Link>
          <Link className="btn" to="/login">
            관리자 로그인
          </Link>
        </div>
      </section>

      <section aria-labelledby="infra-title" className="page-head">
        <h2 id="infra-title" className="card-title">
          기반 상태
        </h2>
        <div className="grid">
          <article className="card">
            <div className="card-head">
              <h3 className="card-title">저장소</h3>
              <span className="badge badge--ok">준비됨</span>
            </div>
            <p className="card-text">
              <span className="code-inline">bredcode/aurora</span> (Private). <code>main</code>은 초기
              README만 두고, P0 구조·문서·앱·CI는 이 PR 브랜치에서 검토합니다.
            </p>
            <p className="card-meta">MASTER_SPEC.md 원문 그대로 포함 · sha256 8900b0a8…</p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">중앙 DB (Supabase)</h3>
              <span className={`badge ${env.configured ? 'badge--ok' : 'badge--wait'}`}>
                {env.configured ? '공개 설정 있음' : '설정 미입력'}
              </span>
            </div>
            <p className="card-text">
              무료 프로젝트 1개(서울)를 씁니다. 프론트에는 URL과 publishable key만 두고,
              service_role·DB 비밀번호는 저장소에 넣지 않습니다.
            </p>
            <p className="card-meta">
              {env.configured
                ? '이 브라우저에서 공개 키를 읽었습니다. 로그인·RPC 실동작은 P1~P2에서 검증합니다.'
                : '.env에 VITE_SUPABASE_URL · VITE_SUPABASE_PUBLISHABLE_KEY를 넣으면 로그인이 열립니다.'}
            </p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">호스팅</h3>
              <span className="badge badge--muted">정적 SPA</span>
            </div>
            <p className="card-text">
              Vite 빌드 결과 <span className="code-inline">dist/</span>를 Cloudflare Pages 무료 정적
              호스팅에 올리는 구성입니다. GitHub Pages는 상업 이용 정책을 먼저 확인합니다.
            </p>
            <p className="card-meta">딥링크 새로고침은 public/_redirects로 처리 · 아직 배포 전</p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">CI</h3>
              <span className="badge badge--warn">미구성 (workflows 권한 대기)</span>
            </div>
            <p className="card-text">
              <span className="code-inline">.github/workflows/ci.yml</span>을 작성해 두었지만 Pickle
              GitHub App에 <code>workflows</code> 권한이 없어 이 PR에는 포함되지 못했습니다. 그래서
              Actions 실행은 <strong>0건</strong>입니다.
            </p>
            <p className="card-meta">
              지금까지의 lint·typecheck·test·build 결과는 Node 24.24.0 로컬 실행 증거이며, CI 통과로
              표시하지 않습니다.
            </p>
          </article>
        </div>
      </section>

      <section className="grid grid-2" aria-label="되는 것과 안 되는 것">
        <article className="card">
          <div className="card-head">
            <h2 className="card-title">지금 실제로 되는 것</h2>
            <span className="badge badge--ok">로컬 검증</span>
          </div>
          <ul className="list">
            <li>정적 SPA 빌드와 3개 라우트(/, /login, /agent) 렌더</li>
            <li>환경변수 미설정 시 흰 화면 대신 설정 안내 표시</li>
            <li>업무 상태 머신(§5.1) UI 미러와 단위 테스트</li>
            <li>AI 워커 결과 양식의 계정·업무별 브라우저 임시 저장</li>
            <li>공개 키 자리·비밀키 패턴 차단(런타임 + 빌드 전 검사)</li>
          </ul>
        </article>

        <article className="card">
          <div className="card-head">
            <h2 className="card-title">아직 안 되는 것</h2>
            <span className="badge badge--warn">미검증</span>
          </div>
          <ul className="list">
            <li>실제 외부 AI 앱 1개 이상의 예약 → 접속 → claim → submit 왕복</li>
            <li>6개 업무 테이블 마이그레이션·RLS·RPC (P1·P2)</li>
            <li>에이전트 실행 신원과 임대 발급 (P2)</li>
            <li>운영 배포·백업·복원 (P7)</li>
          </ul>
        </article>
      </section>

      <section className="card" aria-labelledby="next-title">
        <h2 id="next-title" className="card-title">
          다음 단계
        </h2>
        <ol className="steps">
          <li>
            (P0 게이트 선행) 후속 P0 smoke PR에서 최소 Auth와 권한 제한된 테스트 task의 claim·submit·DB
            저장을 먼저 구현하고, 그 다음 실제 앱 1개로 최소 왕복을 확인합니다
            (docs/APP_CAPABILITY_MATRIX.md). 이 PR은 스캐폴딩만 담당합니다.
          </li>
          <li>P1: <span className="code-inline">entities · tasks · knowledge · reports · events ·
            policies</span> 마이그레이션과 RLS·RPC 계약.</li>
          <li>P2: 원자적 선점 <span className="code-inline">v1_claim_task</span>·임대·멱등·복구.</li>
          <li>P3: /agent를 실제 RPC에 연결하고 앱별 예약 실측.</li>
        </ol>
        <p className="card-meta">
          남은 결정과 근거는 <span className="code-inline">docs/DECISIONS.md</span>, 단계별 매핑은{' '}
          <span className="code-inline">docs/TRACEABILITY.md</span>에 있습니다.
        </p>
      </section>
    </>
  )
}
