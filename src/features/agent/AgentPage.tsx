import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ANONYMOUS_USER_ID,
  COMPLETION_OPTIONS,
  EMPTY_RESULT_DRAFT,
  UNASSIGNED_TASK_ID,
  clearDraft,
  loadDraft,
  saveDraft,
  type Completion,
  type DraftIdentity,
  type DraftLoadStatus,
  type ResultDraft,
} from './draftStorage'

export interface AgentPageProps {
  /** Account scope for the local draft. P2 passes the agent binding's owner. */
  userId?: string
  /** Task scope for the local draft. P2 passes the claimed task id. */
  taskId?: string
}

const EMPTY_MESSAGE = '아직 저장된 임시 결과가 없습니다.'

function messageForStatus(status: DraftLoadStatus): string {
  switch (status) {
    case 'loaded':
      return '이 계정·업무 범위에 저장된 임시 결과를 불러왔습니다(서버 제출 아님).'
    case 'corrupted':
      return '저장된 임시 결과가 손상되어 비웠습니다. 내용을 다시 입력해 주세요.'
    case 'unavailable':
      return '브라우저 저장소를 쓸 수 없습니다. 내용을 복사해 두세요.'
    default:
      return EMPTY_MESSAGE
  }
}

/**
 * P0 AI worker page (MASTER_SPEC.md §12.2).
 *
 * Everything that needs the server — claim, heartbeat, submit, next task — is
 * rendered but disabled with its reason visible, because the RPC layer lands in
 * P2. The result form itself works locally so a low-capability app can be
 * rehearsed without pretending a submission happened.
 */
export function AgentPage({
  userId = ANONYMOUS_USER_ID,
  taskId = UNASSIGNED_TASK_ID,
}: AgentPageProps = {}) {
  const identity = useMemo<DraftIdentity>(() => ({ userId, taskId }), [userId, taskId])
  const [draft, setDraft] = useState<ResultDraft>(EMPTY_RESULT_DRAFT)
  const [message, setMessage] = useState(EMPTY_MESSAGE)
  const [requestText, setRequestText] = useState('')

  useEffect(() => {
    const result = loadDraft(identity)
    setDraft(result.draft)
    setMessage(messageForStatus(result.status))
  }, [identity])

  function update<K extends keyof ResultDraft>(key: K, value: ResultDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saveDraft(identity, draft) === 'saved') {
      setMessage('이 계정·업무 범위에 브라우저 임시 저장했습니다. 서버 제출은 아닙니다(P2에서 연결).')
    } else {
      setMessage('브라우저 저장소를 쓸 수 없습니다. 내용을 복사해 두세요.')
    }
  }

  function handleEndSession() {
    clearDraft(identity)
    setDraft(EMPTY_RESULT_DRAFT)
    setRequestText('')
    setMessage('이 계정·업무의 로컬 임시 결과를 지웠습니다(로컬). 서버 임대 해제는 P2 RPC에서 처리합니다.')
  }

  const noServer = 'P0에는 서버 RPC가 없어 비활성 상태입니다. v1_claim_task · v1_submit_result는 P2에서 연결합니다.'
  const canSave = draft.title.trim() !== '' && draft.body.trim() !== ''

  return (
    <>
      <section className="page-head" aria-labelledby="agent-title">
        <p className="page-eyebrow">AI 워커 · /agent</p>
        <h1 id="agent-title" className="page-title">
          작업 가져오기와 결과 제출
        </h1>
        <p className="page-lead">
          외부 AI 앱이 자체 예약으로 접속해 쓰는 최소 페이지입니다. 텍스트 입력과 버튼만으로 동작해야
          하며, JSON을 다루지 못하는 앱도 같은 흐름을 쓸 수 있어야 합니다.
        </p>
        <p className="notice notice--warn">
          지금은 P0 셸입니다. 서버에 연결되지 않아 작업을 실제로 가져오거나 제출하지 않습니다. 화면에
          “완료”로 보이는 것은 로컬 임시 저장뿐입니다.
        </p>
      </section>

      <div className="grid grid-2">
        <section className="card" aria-labelledby="status-title">
          <div className="card-head">
            <h2 className="card-title" id="status-title">
              내 상태
            </h2>
            <span className="badge badge--muted">세션 미연결</span>
          </div>
          <dl className="dl">
            <dt>실행 신원</dt>
            <dd>미인증 (P2에서 바인딩 발급)</dd>
            <dt>현재 업무 ID</dt>
            <dd>없음</dd>
            <dt>임대 만료</dt>
            <dd>없음</dd>
            <dt>다음 예약</dt>
            <dd>미확인 — 앱 자체 예약을 이 화면에서 알 수 없습니다</dd>
          </dl>
          <div className="btn-row">
            <button type="button" className="btn btn--primary" disabled aria-describedby="claim-reason">
              작업 가져오기
            </button>
            <button type="button" className="btn" disabled aria-describedby="claim-reason">
              다음 업무
            </button>
          </div>
          <p className="help" id="claim-reason">
            {noServer}
          </p>
        </section>

        <section className="card" aria-labelledby="task-title">
          <div className="card-head">
            <h2 className="card-title" id="task-title">
              받은 업무
            </h2>
            <span className="badge badge--wait">대기</span>
          </div>
          <p className="card-text">아직 가져온 업무가 없습니다.</p>
          <dl className="dl">
            <dt>업무 제목</dt>
            <dd>—</dd>
            <dt>목표</dt>
            <dd>—</dd>
            <dt>제약</dt>
            <dd>결제 금지 · 계정 생성 금지 · 공식 원문 우선</dd>
            <dt>필수 기억</dt>
            <dd>—</dd>
          </dl>
          <p className="help">
            업무 패킷의 원본 필드는 MASTER_SPEC.md §6.2를 따릅니다. 임대 토큰은 복사용 텍스트에 넣지
            않습니다.
          </p>
        </section>
      </div>

      <section className="card" aria-labelledby="result-title">
        <div className="card-head">
          <h2 className="card-title" id="result-title">
            결과 제출
          </h2>
          <span className="badge badge--warn">로컬 전용</span>
        </div>
        <p className="card-meta">
          임시 저장 범위: 계정 <span className="code-inline">{identity.userId || ANONYMOUS_USER_ID}</span> · 업무{' '}
          <span className="code-inline">{identity.taskId || UNASSIGNED_TASK_ID}</span> (키{' '}
          <span className="code-inline">aurora:draft:*</span>). 다른 계정·업무의 임시 결과와 섞이지 않으며
          로그아웃 시 지웁니다.
        </p>

        <form className="form" onSubmit={handleSaveDraft} noValidate>
          <div className="field">
            <label className="label" htmlFor="result-title-input">
              결과 제목<span className="req" aria-hidden="true">*</span>
            </label>
            <input
              id="result-title-input"
              name="resultTitle"
              className="input"
              type="text"
              value={draft.title}
              onChange={(e) => update('title', e.target.value)}
              maxLength={200}
              required
              aria-describedby="result-title-help"
            />
            <p className="help" id="result-title-help">
              한 줄 요약입니다. 출처가 없으면 “미확인”을 함께 적습니다.
            </p>
          </div>

          <div className="field">
            <label className="label" htmlFor="result-body">
              결과 내용<span className="req" aria-hidden="true">*</span>
            </label>
            <textarea
              id="result-body"
              name="resultBody"
              className="textarea"
              value={draft.body}
              onChange={(e) => update('body', e.target.value)}
              required
              aria-describedby="result-body-help"
            />
            <p className="help" id="result-body-help">
              확인한 사실과 추론을 구분해 적습니다. 확실하지 않은 값은 지어내지 않습니다.
            </p>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="result-url">
                원문 URL
              </label>
              <input
                id="result-url"
                name="sourceUrl"
                className="input"
                type="url"
                inputMode="url"
                placeholder="https://"
                value={draft.sourceUrl}
                onChange={(e) => update('sourceUrl', e.target.value)}
                aria-describedby="result-url-help"
              />
              <p className="help" id="result-url-help">
                형식 확인과 실제 내용 확인은 다릅니다. 열람 성공 여부를 따로 적습니다.
              </p>
            </div>

            <div className="field">
              <label className="label" htmlFor="result-observed-at">
                확인 시각
              </label>
              <input
                id="result-observed-at"
                name="observedAt"
                className="input"
                type="datetime-local"
                value={draft.observedAt}
                onChange={(e) => update('observedAt', e.target.value)}
                aria-describedby="result-observed-at-help"
              />
              <p className="help" id="result-observed-at-help">
                실제로 확인한 시각입니다. 원문 게시일과 다를 수 있습니다.
              </p>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="result-unknowns">
              미확인 항목
            </label>
            <textarea
              id="result-unknowns"
              name="unknowns"
              className="textarea"
              value={draft.unknowns}
              onChange={(e) => update('unknowns', e.target.value)}
              aria-describedby="result-unknowns-help"
            />
            <p className="help" id="result-unknowns-help">
              확인하지 못한 것은 비워 두지 말고 이곳에 남깁니다.
            </p>
          </div>

          <div className="field">
            <label className="label" htmlFor="result-completion">
              완료 상태
            </label>
            <select
              id="result-completion"
              name="completion"
              className="select"
              value={draft.completion}
              onChange={(e) => update('completion', e.target.value as Completion)}
            >
              {COMPLETION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="help">
              최종 성공 여부는 제출값이 아니라 서버·검증 정책이 결정합니다.
            </p>
          </div>

          <div className="btn-row">
            <button type="submit" className="btn" disabled={!canSave}>
              브라우저에 임시 저장
            </button>
            <button type="button" className="btn btn--primary" disabled aria-describedby="submit-reason">
              결과 제출
            </button>
            <button type="button" className="btn" disabled aria-describedby="submit-reason">
              실패·부분 결과 제출
            </button>
          </div>
          <p className="help" id="submit-reason">
            {noServer} 제출 버튼을 여러 번 눌러도 결과는 1건이어야 하며, 이 보장은 서버 멱등 키가
            담당합니다.
          </p>

          <p className="help" role="status" aria-live="polite">
            {message}
          </p>
        </form>
      </section>

      <div className="grid grid-2">
        <section className="card" aria-labelledby="request-title">
          <h2 className="card-title" id="request-title">
            추가 요청
          </h2>
          <div className="field">
            <label className="label" htmlFor="agent-request">
              기획·관리자에게 보낼 요청
            </label>
            <textarea
              id="agent-request"
              name="requestText"
              className="textarea"
              value={requestText}
              onChange={(e) => setRequestText(e.target.value)}
              aria-describedby="agent-request-help"
            />
            <p className="help" id="agent-request-help">
              업무 분할, 권한, 확인이 필요한 부분을 적습니다. 전송은 P2의 v1_send_message에서 열립니다.
            </p>
          </div>
          <div className="btn-row">
            <button type="button" className="btn" disabled aria-describedby="agent-request-help">
              요청 보내기
            </button>
          </div>
        </section>

        <section className="card" aria-labelledby="end-title">
          <h2 className="card-title" id="end-title">
            세션 종료
          </h2>
          <p className="card-text">
            이 계정·업무의 로컬 임시 결과를 지우고 화면을 비웁니다. 로그아웃할 때도 같은 범위의 임시 결과를
            정리합니다. 서버 임대 해제와 종료 event 기록은 P2에서 추가됩니다.
          </p>
          <div className="btn-row">
            <button type="button" className="btn" onClick={handleEndSession}>
              세션 종료 (로컬 임시 결과 삭제)
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
