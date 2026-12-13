/**
 * UNIT — payload.reviews 전문 표시(D-077). 4,000자가 넘는 리뷰 본문이 화면과
 * Markdown 사본에서 200자로 잘리지 않고 끝까지 남는지 확인한다.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { TaskPayloadCard } from '../../src/features/agent/TaskPayloadCard'
import { buildTaskBriefMarkdown } from '../../src/features/agent/instructions'
import { payloadJson, payloadReviewEntries } from '../../src/features/agent/taskPayload'
import type { TaskSummary } from '../../src/lib/auroraApi'

const tail = '마지막 지적: 감사 기록 실패를 숨기지 말 것 (끝)'
const longReview = '판정: 수정 필요 (P1)\n\n' + '가'.repeat(4500) + tail
const payload = {
  spec: { repo: 'bredcode/aurora', base: 'main' },
  reviews: [
    { pool: '큐', text: longReview },
    { pool: '뮤즈', text: '판정: 통과\n\n짧은 리뷰 본문' },
  ],
}

function task(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 'task-1',
    title: 'PR #45 리뷰 지적',
    kind: 'EXECUTE',
    status: 'claimed',
    priority: 60,
    claimedBy: 'entity-agent',
    assignedTo: null,
    lockedUntil: null,
    dueAt: null,
    payload,
    version: 1,
    createdAt: '2026-12-13T04:00:00Z',
    updatedAt: '2026-12-13T04:00:00Z',
    ...overrides,
  } as TaskSummary
}

const writeText = vi.fn().mockResolvedValue(undefined)

beforeEach(() => {
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})

describe('payload.reviews 전문 표시 (D-077)', () => {
  it('renders a review longer than 4,000 characters to its last character', () => {
    render(<TaskPayloadCard payload={payload} />)

    const bodies = Array.from(document.querySelectorAll('pre')).filter((node) => (node.textContent ?? '').includes(tail))
    expect(bodies.length).toBeGreaterThan(0)
    expect(bodies[0].textContent).toContain(tail)
    expect(bodies[0].textContent?.length).toBe(longReview.length)
    expect(screen.getByText(/리뷰 2건/)).toBeInTheDocument()
    expect(screen.getByText(new RegExp(longReview.length.toLocaleString('en-US') + '자'))).toBeInTheDocument()
  })

  it('keeps the whole payload in the JSON view and the copy button', async () => {
    const user = userEvent.setup()
    render(<TaskPayloadCard payload={payload} />)

    const json = payloadJson(payload)
    expect(json).toContain(tail)
    expect(json.length).toBeGreaterThan(4500)

    await user.click(screen.getByRole('button', { name: 'payload 전체 복사' }))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(json))
  })

  it('copies one review body in full', async () => {
    const user = userEvent.setup()
    render(<TaskPayloadCard payload={payload} />)

    await user.click(screen.getByRole('button', { name: '리뷰 1 복사' }))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(longReview))
  })

  it('reads the old shapes and an empty payload without dropping the body', () => {
    expect(payloadReviewEntries({ reviews: ['판정: 재검토\n본문'] })).toEqual([
      { pool: '리뷰', verdict: '재검토', text: '판정: 재검토\n본문' },
    ])
    expect(payloadReviewEntries({ reviews: [{ pool: '큐', summary: '요약', body: '본문' }] })[0].text).toBe('요약\n\n본문')
    expect(payloadReviewEntries({})).toEqual([])

    render(<TaskPayloadCard payload={{}} />)
    expect(screen.getByText(/payload JSON 전체 보기/)).toBeInTheDocument()
    expect(screen.queryByText(/리뷰 \d+건/)).not.toBeInTheDocument()
  })

  it('puts every review body in the task Markdown copy without a 200-character cut', () => {
    const markdown = buildTaskBriefMarkdown(task())

    expect(markdown).toContain('## 리뷰')
    expect(markdown).toContain(tail)
    expect(markdown).toContain('### 리뷰 2 · 뮤즈 · 통과')
    expect(markdown.length).toBeGreaterThan(4500)
  })
})
