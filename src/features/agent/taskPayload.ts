/**
 * 업무 payload(특히 payload.reviews)를 화면·복사문에 온전히 보여 주기 위한 순수 함수 — D-077
 *
 * 저장 형식(`payload.reviews` = {pool, text} 객체 배열 등)은 바꾸지 않는다. 기존 일감이
 * 어떤 모양이어도 읽히도록 문자열 항목·summary/body 분리형까지 받아 준다.
 */

export interface PayloadReview {
  pool: string
  verdict: string | null
  text: string
}

function poolLabel(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '리뷰'
  return value
}

function verdictOf(text: string): string | null {
  const match = /판정\s*:\s*([^\n]+)/.exec(text)
  return match ? match[1].trim() : null
}

/** `payload.reviews`를 풀·판정·본문으로 펼친다. 본문은 자르지 않는다. */
export function payloadReviewEntries(payload: Record<string, unknown> | null | undefined): PayloadReview[] {
  const raw = payload?.reviews
  if (!Array.isArray(raw)) return []
  const entries: PayloadReview[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      if (!item.trim()) continue
      entries.push({ pool: '리뷰', verdict: verdictOf(item), text: item })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const parts = [record.text, record.summary, record.body]
      .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    if (parts.length === 0) continue
    const text = parts.join('\n\n')
    entries.push({ pool: poolLabel(record.pool), verdict: verdictOf(text), text })
  }
  return entries
}

/** payload 전체를 자르지 않은 JSON 문자열로. 화면·복사 버튼이 같은 값을 쓴다. */
export function payloadJson(payload: Record<string, unknown> | null | undefined): string {
  return JSON.stringify(payload ?? {}, null, 2)
}

/** 업무 Markdown 사본에 넣을 리뷰 절. 본문은 원문 그대로 넣는다. */
export function reviewsMarkdown(reviews: PayloadReview[]): string {
  if (reviews.length === 0) return '## 리뷰\n\n- (없음)'
  const blocks = reviews.map((review, index) => {
    const head = `### 리뷰 ${index + 1} · ${review.pool}${review.verdict ? ' · ' + review.verdict : ''}`
    return `${head}\n\n${review.text}`
  })
  return ['## 리뷰', '', ...blocks].join('\n\n')
}
