import { FAILURE_CODES, PARTIAL_COMPLETIONS, failureEntry } from '../../domain/failureCode'
import type { BindingSummary, TaskSummary } from '../../lib/auroraApi'
import type { FailureDraft } from './failureDraft'
import { ObservedAtField } from './ObservedAtField'

export interface FailureReportCardProps {
  task: TaskSummary | null
  draft: FailureDraft
  onChange: <K extends keyof FailureDraft>(key: K, value: FailureDraft[K]) => void
  onSubmit: () => void
  canSubmit: boolean
  disabledReason: string
  busy: boolean
  bindings: BindingSummary[]
  /** The failure report needs the live lease token (admin may omit it). */
  needsToken: boolean
  hasToken: boolean
  message: string | null
  requestId: string | null
}

/**
 * 실패/부분 결과 보고 (§10.2, §12.2).
 *
 * Every field is a plain input so a low-performance app can complete it without
 * JSON. The chosen code decides the server's disposition (blocked / retry) — the
 * card only displays the hint, never promises an outcome.
 */
export function FailureReportCard({
  task,
  draft,
  onChange,
  onSubmit,
  canSubmit,
  disabledReason,
  busy,
  bindings,
  needsToken,
  hasToken,
  message,
  requestId,
}: FailureReportCardProps) {
  const selected = draft.failureCode ? failureEntry(draft.failureCode) : null

  return (
    <section className="card" aria-labelledby="failure-title">
      <div className="card-head">
        <h2 className="card-title" id="failure-title">
          실패 / 부분 결과 보고
        </h2>
        <span className={`badge ${canSubmit ? 'badge--ok' : 'badge--muted'}`}>
          {canSubmit ? '서버 보고 가능' : '대기'}
        </span>
      </div>
      <p className="card-text">
        작업을 끝내지 못했거나 일부만 확인했을 때 씁니다. 고른 실패 코드에 따라 서버가 차단(blocked) 또는
        재시도(open)로 상태를 정하고, 부분 결과는 체크포인트와 보고서에 남겨 다음 실행자가 이어서 씁니다.
        임대 토큰은 화면·복사문에 표시하지 않습니다.
      </p>

      <div className="field">
        <label className="label" htmlFor="failure-code">
          실패 코드<span className="req" aria-hidden="true">*</span>
        </label>
        <select
          id="failure-code"
          name="failureCode"
          className="select"
          value={draft.failureCode}
          onChange={(event) => onChange('failureCode', event.target.value)}
          aria-describedby="failure-code-help"
        >
          <option value="">선택하세요</option>
          {FAILURE_CODES.map((entry) => (
            <option key={entry.code} value={entry.code}>
              {entry.label}
            </option>
          ))}
        </select>
        <p className="help" id="failure-code-help">
          {selected
            ? `${selected.disposition === 'blocked' ? '차단' : '재시도'} 처리 · ${selected.hint}`
            : '§10.2 목록의 코드만 서버가 받습니다. 응답이 없을 뿐이면 한도 소진이 아니라 NO_CONTACT입니다.'}
        </p>
      </div>

      <div className="field">
        <label className="label" htmlFor="failure-reason">
          실패 사유<span className="req" aria-hidden="true">*</span>
        </label>
        <textarea
          id="failure-reason"
          name="failureReason"
          className="textarea"
          maxLength={2000}
          value={draft.reason}
          onChange={(event) => onChange('reason', event.target.value)}
          aria-describedby="failure-reason-help"
        />
        <p className="help" id="failure-reason-help">
          실제로 확인한 증거만 적습니다. 화면에 보인 문구·오류 코드·시각을 포함하면 관리자가 판단할 수
          있습니다.
        </p>
      </div>

      {bindings.length > 0 ? (
        <div className="field">
          <label className="label" htmlFor="failure-binding">
            관측 대상 바인딩
          </label>
          <select
            id="failure-binding"
            name="bindingId"
            className="select"
            value={draft.bindingId}
            onChange={(event) => onChange('bindingId', event.target.value)}
            aria-describedby="failure-binding-help"
          >
            <option value="">지정 안 함</option>
            {bindings.map((binding) => (
              <option key={binding.id} value={binding.id}>
                {binding.name} ({binding.lifecycle ?? '—'} · {binding.availability})
              </option>
            ))}
          </select>
          <p className="help" id="failure-binding-help">
            한도 소진·EOS·정책 차단 같은 코드는 이 바인딩의 가용 상태에도 관측값으로 기록됩니다. 로그인·권한
            코드(AUTH_REQUIRED·BLOCKED_EXTERNAL_AUTH)는 외부 서비스 인증 문제라 바인딩을 잠그지 않습니다. 본인에게
            연결된 바인딩만 고를 수 있습니다.
          </p>
        </div>
      ) : null}

      <fieldset className="field">
        <legend className="label">부분 결과 (선택)</legend>
        <div className="field">
          <label className="label" htmlFor="partial-title">
            부분 산출물 제목
          </label>
          <input
            id="partial-title"
            name="partialTitle"
            className="input"
            type="text"
            maxLength={200}
            value={draft.partialTitle}
            onChange={(event) => onChange('partialTitle', event.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor="partial-body">
            부분 산출물 본문
          </label>
          <textarea
            id="partial-body"
            name="partialBody"
            className="textarea"
            value={draft.partialBody}
            onChange={(event) => onChange('partialBody', event.target.value)}
          />
        </div>
        <div className="grid grid-2">
          <div className="field">
            <label className="label" htmlFor="partial-url">
              부분 산출물 원문 URL
            </label>
            <input
              id="partial-url"
              name="partialSourceUrl"
              className="input"
              type="url"
              inputMode="url"
              placeholder="https://"
              value={draft.partialSourceUrl}
              onChange={(event) => onChange('partialSourceUrl', event.target.value)}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="partial-observed-at">
              부분 산출물 확인 시각
            </label>
            <ObservedAtField
              id="partial-observed-at"
              name="partialObservedAt"
              value={draft.partialObservedAt}
              onChange={(next) => onChange('partialObservedAt', next)}
            />
          </div>
        </div>
        <div className="field">
          <label className="label" htmlFor="partial-unknowns">
            부분 산출물 미확인 항목
          </label>
          <textarea
            id="partial-unknowns"
            name="partialUnknowns"
            className="textarea"
            value={draft.partialUnknowns}
            onChange={(event) => onChange('partialUnknowns', event.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor="partial-completion">
            부분 완료 상태
          </label>
          <select
            id="partial-completion"
            name="partialCompletion"
            className="select"
            value={draft.completion}
            onChange={(event) =>
              onChange('completion', event.target.value as FailureDraft['completion'])
            }
          >
            {PARTIAL_COMPLETIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      <div className="btn-row">
        <button
          type="button"
          className="btn btn--primary"
          onClick={onSubmit}
          disabled={!canSubmit || busy}
          aria-describedby="failure-submit-reason"
        >
          {busy ? '보고하는 중…' : '실패/부분 결과 보고'}
        </button>
      </div>
      <p className="help" id="failure-submit-reason">
        {disabledReason}
        {needsToken && !hasToken
          ? ' 현재 임대 토큰이 없습니다. 작업 가져오기(또는 새로고침 후 임대 복원)로 토큰을 받아야 합니다.'
          : ''}
      </p>
      {task ? (
        <p className="card-meta">
          대상 업무 <span className="code-inline">{task.id}</span> · 현재 상태 {task.status}
          {task.failureCode ? ` · 마지막 실패 ${task.failureCode}` : ''}
        </p>
      ) : null}
      {requestId ? (
        <p className="help">
          같은 내용으로 다시 보고하면 같은 request_id{' '}
          <span className="code-inline">{requestId}</span> 로 재전송되어 보고서가 중복되지 않습니다.
        </p>
      ) : null}
      {message ? (
        <p className="help" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
    </section>
  )
}
