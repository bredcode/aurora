import { describe, expect, it } from 'vitest'
import {
  EMPTY_FAILURE_DRAFT,
  clampFailureField,
  failureDraftReady,
  isFailureCode,
  isPartialCompletion,
  partialOutcomeFromDraft,
} from '../failureDraft'

describe('failure draft', () => {
  it('is not ready without a known code and a reason', () => {
    expect(failureDraftReady(EMPTY_FAILURE_DRAFT)).toBe(false)
    expect(
      failureDraftReady({ ...EMPTY_FAILURE_DRAFT, failureCode: 'NO_CONTACT', reason: '  ' }),
    ).toBe(false)
    expect(
      failureDraftReady({ ...EMPTY_FAILURE_DRAFT, failureCode: 'NO_CONTACT', reason: '응답 없음' }),
    ).toBe(true)
    expect(
      failureDraftReady({ ...EMPTY_FAILURE_DRAFT, failureCode: 'ALL_GOOD', reason: '이상 없음' }),
    ).toBe(false)
  })

  it('validates the code and completion vocabularies', () => {
    expect(isFailureCode('QUOTA_CONFIRMED')).toBe(true)
    expect(isFailureCode('quota_confirmed')).toBe(false)
    expect(isPartialCompletion('partial')).toBe(true)
    expect(isPartialCompletion('complete')).toBe(false)
  })

  it('turns empty general fields into nulls and keeps what was observed', () => {
    expect(partialOutcomeFromDraft(EMPTY_FAILURE_DRAFT)).toEqual({
      schema: 'aurora.task-failure.v1',
      completion: 'partial',
      summary: null,
      body: null,
      sourceUrl: null,
      observedAt: null,
      unknowns: null,
      hasPartial: false,
    })

    const outcome = partialOutcomeFromDraft({
      ...EMPTY_FAILURE_DRAFT,
      partialTitle: ' 확인 2건 ',
      partialSourceUrl: 'https://example.org/a',
      completion: 'failed',
    })
    expect(outcome).toMatchObject({
      summary: '확인 2건',
      sourceUrl: 'https://example.org/a',
      completion: 'failed',
      hasPartial: true,
    })
    expect(outcome.body).toBeNull()
  })

  it('clips fields to the limits the server accepts', () => {
    expect(clampFailureField('reason', 'x'.repeat(2500))).toHaveLength(2000)
    expect(clampFailureField('partialTitle', 'ok')).toBe('ok')
  })
})
