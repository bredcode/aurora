import type { ReactNode } from 'react'
import { failureLabel, readableSummary } from './labels'
import { RichText } from './RichText'

/** Where an agent puts the main text; the first one present is shown without a heading. */
const TEXT_KEYS = ['body', 'text', 'markdown', 'answer', 'content']

/** Bookkeeping, not content. It stays in the raw copy below the result. */
const HIDDEN_KEYS = new Set(['schema', 'restrictedToAdmin'])

/** What the server adds to a failure report. The reason is content; these are not. */
const FAILURE_KEYS = new Set(['fromStatus', 'toStatus', 'reportedAt', 'disposition', 'failureCode', 'attemptCount', 'exclusionRecorded'])

const KEY_LABELS: Record<string, string> = {
  body: '본문',
  text: '본문',
  markdown: '본문',
  answer: '답변',
  content: '내용',
  summary: '요약',
  completed: '끝낸 일',
  done: '끝낸 일',
  results: '결과',
  findings: '발견한 것',
  items: '항목',
  sources: '출처',
  sourceUrl: '출처',
  targetUrl: '대상 주소',
  unknowns: '확인하지 못한 것',
  links: '링크',
  url: '링크',
  limitations: '한계',
  risks: '위험',
  blockers: '막힌 것',
  pending: '남은 일',
  remaining: '남은 일',
  nextSteps: '다음 할 일',
  next_steps: '다음 할 일',
  notes: '메모',
  evidence: '근거',
  claims: '확인한 내용',
  claim: '내용',
  verdict: '판정',
  reason: '이유',
  title: '제목',
  status: '상태',
  observedAt: '확인한 시각',
  completion: '진행 정도',
  round: '회차',
  independent: '다른 AI가 확인',
  partialOutcome: '여기까지 한 것',
  partialKept: '일부 결과를 남겼는지',
}

const VALUE_LABELS: Record<string, string> = {
  pass: '통과',
  pass_with_caveat: '조건부 통과',
  needs_revision: '수정 필요',
  disputed: '의견이 엇갈림',
  unverifiable: '확인 불가',
  partial: '일부만 했습니다',
  failed: '하지 못했습니다',
  no_change: '바뀐 것이 없습니다',
  true: '예',
  false: '아니요',
}

/** Internal ids and counters that mean nothing on a phone. */
const isInternal = (key: string) => HIDDEN_KEYS.has(key) || /(Id|_id|Ids|Hash|Version|Limit)$/.test(key)

/** Nothing to read, including a list or an object that only holds such values. */
const isEmpty = (value: unknown): boolean =>
  value === null || value === undefined || value === '' || (typeof value === 'object' && Object.values(value).every(isEmpty))

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `{ body: { text, items } }` reads like `{ text, items }`, unless a name would be lost. */
function unwrap(body: Fields): Fields {
  const key = TEXT_KEYS.find((name) => isFields(body[name]))
  if (!key) return body
  const { [key]: inner, ...rest } = body
  if (Object.keys(inner as Fields).some((name) => name in rest)) return body
  return unwrap({ ...rest, ...(inner as Fields) })
}

/** Text as it is, or the paragraphs of `[{ type: 'text', text }]`. Anything richer is a field. */
function asText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value : null
  if (!Array.isArray(value) || value.length === 0) return null
  const parts = value.map((item) =>
    isFields(item) && typeof item.text === 'string' && Object.keys(item).every((name) => name === 'text' || (name === 'type' && item.type === 'text'))
      ? item.text
      : null,
  )
  return parts.includes(null) ? null : parts.join('\n\n')
}

/**
 * A result as something to read. A report body is whatever JSON the agent sent, so
 * this shows its text first and every other field under a Korean heading. The screens
 * used to print the JSON itself, or only its hash (A45). A field is left out only when
 * it is bookkeeping, empty, or already on the screen.
 */
export function ResultView({ body, summary }: { body: Record<string, unknown> | null | undefined; summary?: string }) {
  const record = unwrap(body ?? {})
  const textKey = TEXT_KEYS.find((key) => asText(record[key]))
  const text = textKey ? asText(record[textKey]) : null
  const failure = typeof record.failureCode === 'string' ? record.failureCode : null
  const heading = summary ? readableSummary(summary) : ''
  const shown = [summary, heading, text].flatMap((part) => (part ? [part.trim()] : []))
  const repeats = (key: string, value: unknown) =>
    key === textKey || ((key === 'summary' || TEXT_KEYS.includes(key)) && shown.includes(asText(value)?.trim() ?? ''))
  const fields = Object.entries(record).filter(
    ([key, value]) =>
      !isInternal(key) &&
      !repeats(key, value) &&
      !isEmpty(value) &&
      // The summary of a failure report already is "code — reason".
      !(failure && (FAILURE_KEYS.has(key) || (key === 'reason' && heading === `${failureLabel(failure)} — ${String(value)}`))),
  )

  return (
    <div className="result-block">
      {heading && heading.trim() !== text?.trim() ? <p className="result-summary">{heading}</p> : null}
      {text ? <RichText text={text} /> : null}
      {fields.map(([key, value]) => (
        <section key={key}>
          <h4 className="result-heading">{KEY_LABELS[key] ?? key}</h4>
          <Value value={value} depth={0} />
        </section>
      ))}
    </div>
  )
}

function Value({ value, depth }: { value: unknown; depth: number }): ReactNode {
  if (typeof value === 'string') return <RichText text={VALUE_LABELS[value] ?? value} />
  if (typeof value === 'number') return <p>{value.toLocaleString('ko-KR')}</p>
  if (typeof value === 'boolean') return <p>{VALUE_LABELS[String(value)]}</p>
  // A few levels cover real reports; anything deeper is data, shown as data.
  if (depth >= 3) return <pre className="pre-block">{JSON.stringify(value, null, 2)}</pre>
  if (Array.isArray(value)) {
    return (
      <ul>
        {value.filter((item) => !isEmpty(item)).map((item, index) => (
          <li key={index}>
            <Value value={item} depth={depth + 1} />
          </li>
        ))}
      </ul>
    )
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => !isEmpty(item))
  return (
    <dl className="result-fields">
      {entries.map(([key, item]) => (
        <div key={key}>
          <dt>{KEY_LABELS[key] ?? key}</dt>
          <dd>
            <Value value={item} depth={depth + 1} />
          </dd>
        </div>
      ))}
    </dl>
  )
}
