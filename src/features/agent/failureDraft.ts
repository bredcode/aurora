/**
 * Failure / partial-result draft for `/agent` (§10.2, §12.2).
 *
 * Same general fields as a normal result (제목·내용·URL·날짜·미확인) so an app
 * that cannot produce JSON can still report what it managed to do. Kept in page
 * memory only: a failure report is short and must be sent with the live lease
 * token, which does not survive a reload.
 */
import { FAILURE_CODE_VALUES, PARTIAL_COMPLETION_VALUES, type PartialCompletion } from '../../domain/failureCode'

export interface FailureDraft {
  failureCode: string
  reason: string
  partialTitle: string
  partialBody: string
  partialSourceUrl: string
  partialObservedAt: string
  partialUnknowns: string
  completion: PartialCompletion
  bindingId: string
}

export const EMPTY_FAILURE_DRAFT: FailureDraft = {
  failureCode: '',
  reason: '',
  partialTitle: '',
  partialBody: '',
  partialSourceUrl: '',
  partialObservedAt: '',
  partialUnknowns: '',
  completion: 'partial',
  bindingId: '',
}

const FIELD_LIMITS = {
  reason: 2000,
  partialTitle: 200,
  partialBody: 20_000,
  partialSourceUrl: 2_048,
  partialObservedAt: 64,
  partialUnknowns: 20_000,
} as const

/** Clips a field to the limit the server (or the form) accepts. */
export function clampFailureField<K extends keyof typeof FIELD_LIMITS>(
  key: K,
  value: string,
): string {
  return value.length > FIELD_LIMITS[key] ? value.slice(0, FIELD_LIMITS[key]) : value
}

export function isFailureCode(value: string): boolean {
  return FAILURE_CODE_VALUES.includes(value)
}

export function isPartialCompletion(value: string): value is PartialCompletion {
  return PARTIAL_COMPLETION_VALUES.includes(value)
}

/**
 * Partial outcome JSON. Empty fields become null so the server never receives a
 * field that looks filled but is not.
 */
export function partialOutcomeFromDraft(draft: FailureDraft): Record<string, unknown> {
  const hasPartial =
    draft.partialTitle.trim() !== '' ||
    draft.partialBody.trim() !== '' ||
    draft.partialSourceUrl.trim() !== '' ||
    draft.partialObservedAt !== '' ||
    draft.partialUnknowns.trim() !== ''

  return {
    schema: 'aurora.task-failure.v1',
    completion: draft.completion,
    summary: draft.partialTitle.trim() || null,
    body: draft.partialBody.trim() || null,
    sourceUrl: draft.partialSourceUrl.trim() || null,
    observedAt: draft.partialObservedAt || null,
    unknowns: draft.partialUnknowns.trim() || null,
    hasPartial,
  }
}

export function failureDraftReady(draft: FailureDraft): boolean {
  return isFailureCode(draft.failureCode) && draft.reason.trim().length > 0
}
