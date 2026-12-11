import { Link } from 'react-router-dom'
import { resolvePublicEnv } from '../../lib/env'

/**
 * Home status board. Every claim here is either a repository fact or has an
 * evidence line next to it. The PR that adds a feature is not the same thing as
 * a verified external round trip (AGENTS.md §3), so the two are listed apart.
 */
export function HomePage() {
  const env = resolvePublicEnv()

  return (
    <>
      <section className="page-head" aria-labelledby="home-title">
        <p className="page-eyebrow">AURORA · P3 AI 워커 (실패 보고·바인딩 상태)</p>
        <h1 id="home-title" className="page-title">
          사람은 목표만 말하고,
          <br />
          에이전트가 가져가 일합니다.
        </h1>
        <p className="page-lead">
          Personal AI OS의 운영센터입니다. P1에서 6개 업무 테이블·RLS·v1 RPC를, P2에서 임대 하트비트·
          체크포인트·만료 회수·request_id 멱등·동시 실행 한도·상태 전이 강제·관리자 검수를 추가했고,
          이번 P3에서 <strong>실패/부분 결과 보고 RPC, 임대 토큰 소유권 검증, 앱·계정·바인딩의 lifecycle·
          availability 분리와 가용성 게이트, /agent 고도화(반복 지침 복사·일반 필드/JSON 모드·실패 보고·
          임대 자동 복원·로그아웃), /apps 관제 화면</strong>을 올립니다. P1·P2 마이그레이션은 운영
          프로젝트에 적용되었고(사용자 확인), <strong>P3 마이그레이션은 아직 적용 전</strong>이라 P3
          동작은 INTEGRATION 테스트(PGlite)까지만 검증된 상태입니다.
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
              <span className="code-inline">bredcode/aurora</span> (Private). PR #1(P0 부트스트랩), PR
              #2(P1 DB·RPC·화면 실연결), PR #3(P2 실행 코어)이 <code>main</code>에 머지되었고, 이번 PR은{' '}
              <code>feat/p3-agent-worker-ui</code>에서 P3 AI 워커 고도화와 바인딩 상태를 올립니다.
            </p>
            <p className="card-meta">MASTER_SPEC.md 원문 그대로 포함 · CI 해시 검사 통과</p>
          </article>

          <article className="card">
            <div className="card-head">
              <h3 className="card-title">중앙 DB (Supabase)</h3>
              <span className={`badge ${env.configured ? 'badge--ok' : 'badge--wait'}`}>
                {env.configured ? '공개 설정 있음' : '설정 미입력'}
              </span>
            </div>
            <p className="card-text">
              무료 프로젝트 1개(서울, ref <span className="code-inline">qhfkxytjtckkhchelwjl</span>)를
              씁니다. P1·P2 마이그레이션이 적용되어 있습니다(사용자 확인). 이번 P3 마이그레이션은{' '}
              <span className="code-inline">supabase/migrations/20261211190000_p3_worker_failure_bindings.sql</span>
              에 있고, 검토·승인 뒤 사용자가 적용합니다(에이전트는 운영 DB에 적용하지 않습니다).
            </p>
            <p className="card-meta">
              {env.configured
                ? '이 브라우저에서 공개 키를 읽었습니다. 실제 로그인·RPC 결과는 /login·/agent에 그대로 표시됩니다.'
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
              <span className="badge badge--ok">구성됨</span>
            </div>
            <p className="card-text">
              <span className="code-inline">.github/workflows/ci.yml</span>이 <code>main</code>에
              포함되어 PR과 <code>main</code> push에서 lint · typecheck · test · build · 비밀 스캔 ·
              스펙 해시 검사를 실행합니다.
            </p>
            <p className="card-meta">
              증거: <code>main</code> push 실행 48747884471 성공(2026-12-11 08:46Z). 이 PR의 실행
              결과는 PR 화면의 Actions에서 확인합니다.
            </p>
          </article>
        </div>
      </section>

      <section className="grid grid-2" aria-label="되는 것과 안 되는 것">
        <article className="card">
          <div className="card-head">
            <h2 className="card-title">지금 실제로 되는 것</h2>
            <span className="badge badge--ok">코드·테스트</span>
          </div>
          <ul className="list">
            <li>정적 SPA 빌드와 3개 라우트(/, /login, /agent) 렌더</li>
            <li>Supabase Auth 실제 로그인·로그아웃·세션 구독과 v1_whoami 엔티티/역할 표시</li>
            <li>
              <span className="code-inline">/agent</span>에서 v1_list_agent_tasks 목록 · v1_claim_task
              원자적 가져오기 · v1_submit_task_result 제출 호출
            </li>
            <li>
              6개 테이블·RLS·RPC 마이그레이션을 실제 PostgreSQL 엔진(PGlite)에 적용해 권한·상태 전이·
              이벤트를 검증하는 INTEGRATION 테스트(49건, P2 포함)
            </li>
            <li>
              P2: 상태 전이 그래프를 트리거로 강제, 임대 하트비트·체크포인트, 만료 임대 회수(관리자 RPC +
              스케줄러 전용 함수), request_id 멱등, 동시 실행·quota group 한도, 관리자 완료/재작업/차단/
              취소
            </li>
            <li>
              <span className="code-inline">/agent</span>의 임대 연장·체크포인트 저장·중복 제출 방지
              request_id·임대 만료 표시, 관리자 검수 카드
            </li>
            <li>
              P3: 실패/부분 결과 보고(v1_report_task_failure)의 §10.2 코드 분류·차단/재시도/종료 전이,
              임대 토큰 소유권 검증, 부분 결과 체크포인트 보존, 멱등 재전송
            </li>
            <li>
              P3: 앱·계정·바인딩 lifecycle(후보/수습/활성/예비/비활성/EOS)과 availability(관측값) 분리,
              사용자 비활성 보호·EOS 종료, 가용성 게이트가 붙은 작업 가져오기
            </li>
            <li>
              P3: /agent 반복 지침 원클릭 복사, 일반 필드 ↔ JSON 미리보기 전환, Markdown 복사, 새로고침 시
              임대 자동 복원, 세션 종료(로그아웃) · /apps 바인딩 관제
            </li>
            <li>환경변수 미설정·미로그인·마이그레이션 미적용 시 사유를 표시하고 버튼 비활성</li>
            <li>공개 키 자리·비밀키 패턴 차단(런타임 + 빌드 전 검사)</li>
          </ul>
        </article>

        <article className="card">
          <div className="card-head">
            <h2 className="card-title">아직 안 되는 것</h2>
            <span className="badge badge--warn">미검증</span>
          </div>
          <ul className="list">
            <li>
              <strong>P3 마이그레이션 운영 DB 적용</strong>(승인 전 — 적용 전에는 실패 보고·바인딩 RPC가
              실제 서버에 없어 <span className="code-inline">/agent</span>가 SCHEMA_NOT_DEPLOYED를
              표시합니다)
            </li>
            <li>앱·계정·바인딩 실제 등록(관리자 SQL 시드)과 앱별 실측표 채우기 — 아직 어떤 앱도 verified 아님</li>
            <li>만료 임대 회수 Cron 등록(Supabase Cron → <span className="code-inline">v1_reclaim_expired_leases_scheduler</span>)</li>
            <li>실제 외부 AI 앱 1개 이상의 예약 → 접속 → claim → submit 왕복(REAL-APP)</li>
            <li>에이전트 전용 Auth 계정·실행 바인딩 분리(현재는 entity role로 구분)</li>
            <li>EFFECT 키 기반 외부 행동 중복 방지, 긴급 정지(`v1_emergency_stop`), 스케줄 작업 생성</li>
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
            이 PR 검토·머지 후 승인된 사람이 Supabase SQL Editor에서{' '}
            <span className="code-inline">20261211190000_p3_worker_failure_bindings.sql</span>을 실행합니다
            (P2가 적용된 프로젝트 기준, docs/RUNBOOK.md 2-2b).
          </li>
          <li>
            같은 화면에서 실패 보고(차단·재시도·종료)·부분 결과 보존·중복 재전송·바인딩 상태 변경을 실제
            DB로 1회씩 수행해 INTEGRATION을 PRODUCTION 증거로 바꿉니다.
          </li>
          <li>
            Supabase Cron에 만료 임대 회수(5분 간격)를 등록하고, 회수 batch·감사 events를 확인합니다.
          </li>
          <li>
            실제 앱 1개로 예약→접속→claim→submit 왕복과 2회차 연속 실행을 실측하고{' '}
            <span className="code-inline">docs/APP_CAPABILITY_MATRIX.md</span>에 기록합니다. 이어서 P4
            (기획·협업·검증)로 진행합니다.
          </li>
        </ol>
        <p className="card-meta">
          남은 결정과 근거는 <span className="code-inline">docs/DECISIONS.md</span>, 단계별 매핑은{' '}
          <span className="code-inline">docs/TRACEABILITY.md</span>에 있습니다.
        </p>
      </section>
    </>
  )
}
