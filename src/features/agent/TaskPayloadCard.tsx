/**
 * 업무 payload 원본 보기 — D-077
 *
 * 기존 화면은 `JSON.stringify(payload).slice(0, 200)`으로 200자에서 잘라 리뷰 지적의
 * 뒷부분이 화면에서 사라졌다. 이 카드는 ① 리뷰를 풀(뮤즈/큐)별로 펼쳐 본문 전문을
 * 보여 주고 ② payload JSON 전체를 접기/펼치기로 두고 ③ 각 본문과 전체를 복사한다.
 */
import { useState } from 'react'
import { copyText } from '../../lib/clipboard'
import { payloadJson, payloadReviewEntries } from './taskPayload'

export function TaskPayloadCard({ payload }: { payload: Record<string, unknown> | null | undefined }) {
  const [copied, setCopied] = useState<string | null>(null)
  const reviews = payloadReviewEntries(payload)
  const json = payloadJson(payload)
  const keys = Object.keys(payload ?? {})

  async function copy(key: string, text: string) {
    try {
      setCopied((await copyText(text)) === 'copied' ? key : null)
    } catch {
      setCopied(null)
    }
  }

  return (
    <section className="card" aria-labelledby="task-payload-title">
      <h3 className="card-title" id="task-payload-title">
        업무 payload 원본
      </h3>
      <p className="help">
        잘라 보여 주지 않습니다(전체 {json.length.toLocaleString()}자). 리뷰는 풀별로 본문 전문을 확인하고 그대로
        복사할 수 있습니다.
      </p>
      {reviews.length > 0 ? (
        <div className="review-list">
          <h4 className="card-title">리뷰 {reviews.length}건</h4>
          {reviews.map((review, index) => (
            <article className="card" key={index}>
              <p className="card-meta">
                {review.pool}
                {review.verdict ? ' · ' + review.verdict : ''} · {review.text.length.toLocaleString()}자
              </p>
              <pre className="pre-block">{review.text}</pre>
              <button type="button" className="btn" onClick={() => void copy('review-' + index, review.text)}>
                {copied === 'review-' + index ? '리뷰 복사됨' : `리뷰 ${index + 1} 복사`}
              </button>
            </article>
          ))}
        </div>
      ) : null}
      <details className="payload-raw">
        <summary>
          payload JSON 전체 보기 · 키 {keys.length}개 · {json.length.toLocaleString()}자
        </summary>
        <pre className="pre-block">{json}</pre>
      </details>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => void copy('json', json)}>
          {copied === 'json' ? 'payload 복사됨' : 'payload 전체 복사'}
        </button>
      </div>
    </section>
  )
}
