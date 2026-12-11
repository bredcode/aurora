import { AGENT_REPEAT_INSTRUCTIONS, AGENT_SHORT_INSTRUCTIONS } from './instructions'

export interface RepeatInstructionCardProps {
  /** Copy handler: the page owns the clipboard call and the result message. */
  onCopy: (key: 'instructions' | 'short', text: string) => void
  /** Which block was last copied, for the visible confirmation. */
  copiedKey: 'instructions' | 'short' | null
  disabled?: boolean
}

/**
 * §9.4 repeat instructions, one click each.
 *
 * The full block is the standard instruction; the short one exists for an app
 * that cannot hold a long prompt. Both are visible as text as well, so a copy
 * failure is never a dead end.
 */
export function RepeatInstructionCard({ onCopy, copiedKey, disabled }: RepeatInstructionCardProps) {
  return (
    <section className="card" aria-labelledby="instruction-title">
      <div className="card-head">
        <h2 className="card-title" id="instruction-title">
          외부 앱용 기본 반복 지침
        </h2>
        <span className="badge badge--muted">§9.4 표준</span>
      </div>
      <p className="card-text">
        외부 AI 앱의 예약 실행 프롬프트에 붙여 넣습니다. 관리자 계정·비밀키·임대 토큰은 이 문장에 포함하지
        않습니다. 앱이 긴 문장을 유지하지 못하면 아래 짧은 버전을 씁니다.
      </p>

      <div className="field">
        <div className="card-head">
          <span className="label" id="instruction-standard-label">
            표준 반복 지침
          </span>
          <button
            type="button"
            className="btn btn--ghost"
            aria-describedby="instruction-standard-label"
            onClick={() => onCopy('instructions', AGENT_REPEAT_INSTRUCTIONS)}
            disabled={disabled}
          >
            {copiedKey === 'instructions' ? '복사됨' : '표준 지침 복사'}
          </button>
        </div>
        <pre className="pre-block" aria-label="표준 반복 지침 본문">
          {AGENT_REPEAT_INSTRUCTIONS}
        </pre>
      </div>

      <div className="field">
        <div className="card-head">
          <span className="label" id="instruction-short-label">
            저성능 앱용 짧은 지침
          </span>
          <button
            type="button"
            className="btn btn--ghost"
            aria-describedby="instruction-short-label"
            onClick={() => onCopy('short', AGENT_SHORT_INSTRUCTIONS)}
            disabled={disabled}
          >
            {copiedKey === 'short' ? '복사됨' : '짧은 지침 복사'}
          </button>
        </div>
        <pre className="pre-block" aria-label="저성능 앱용 짧은 지침 본문">
          {AGENT_SHORT_INSTRUCTIONS}
        </pre>
      </div>
    </section>
  )
}
