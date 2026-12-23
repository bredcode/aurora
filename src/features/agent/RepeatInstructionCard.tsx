import { FormDisclosure } from '../admin/ui'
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
    <FormDisclosure title="AI 앱에 붙여 넣을 지침">
      <p className="card-text">
        AI 앱의 예약 실행에 붙여 넣는 문장입니다. 긴 문장을 잘 못 따르는 앱에는 짧은 지침을 쓰세요. 비밀번호나 키는
        들어 있지 않습니다.
      </p>

      <div className="field">
        <div className="card-head">
          <span className="label" id="instruction-standard-label">
            표준 지침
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
            짧은 지침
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
    </FormDisclosure>
  )
}
