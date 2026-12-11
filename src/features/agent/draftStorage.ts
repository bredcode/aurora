/**
 * Agent result drafts kept in `localStorage`.
 *
 * The browser storage is shared by every account and task that uses the same
 * origin, so a single key would leak one account's draft into another's page.
 * Keys are therefore scoped: `aurora:draft:{userId}:{taskId}`.
 *
 * Nothing here talks to the server, and a draft is never a submission
 * (MASTER_SPEC.md §12.2). Stored JSON is untrusted input: it is re-validated on
 * load, corrupted values are discarded, and every field is type- and
 * length-checked before it reaches the form.
 */

export const COMPLETION_OPTIONS = [
  { value: 'complete', label: '완료 (complete)' },
  { value: 'partial', label: '부분 결과 (partial)' },
  { value: 'no_change', label: '변화 없음 (no_change)' },
  { value: 'failed', label: '실패 (failed)' },
] as const

export type Completion = (typeof COMPLETION_OPTIONS)[number]['value']

const COMPLETION_VALUES: readonly string[] = COMPLETION_OPTIONS.map((option) => option.value)

export interface ResultDraft {
  title: string
  body: string
  sourceUrl: string
  observedAt: string
  unknowns: string
  completion: Completion
}

export interface DraftIdentity {
  userId: string
  taskId: string
}

export const ANONYMOUS_USER_ID = 'anonymous'
export const UNASSIGNED_TASK_ID = 'unassigned'

export const DRAFT_KEY_PREFIX = 'aurora:draft:'
/** Pre-review key: one shared draft for the whole origin. Removed on first load. */
export const LEGACY_DRAFT_KEY = 'aurora.agent.result-draft.v1'

const FIELD_LIMITS = {
  title: 200,
  body: 20_000,
  sourceUrl: 2_048,
  observedAt: 64,
  unknowns: 20_000,
} as const

export const EMPTY_RESULT_DRAFT: ResultDraft = {
  title: '',
  body: '',
  sourceUrl: '',
  observedAt: '',
  unknowns: '',
  completion: 'complete',
}

export type DraftLoadStatus = 'empty' | 'loaded' | 'corrupted' | 'unavailable'
export type DraftSaveResult = 'saved' | 'unavailable'

export interface DraftLoadResult {
  draft: ResultDraft
  status: DraftLoadStatus
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    // Blocked storage (privacy mode, sandboxed iframe) throws on access.
    return null
  }
}

function safeSegment(value: string | null | undefined, fallback: string): string {
  const trimmed = (value ?? '').trim()
  const sanitized = trimmed.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
  return sanitized === '' ? fallback : sanitized
}

export function draftKey(identity: DraftIdentity): string {
  const user = safeSegment(identity.userId, ANONYMOUS_USER_ID)
  const task = safeSegment(identity.taskId, UNASSIGNED_TASK_ID)
  return `${DRAFT_KEY_PREFIX}${user}:${task}`
}

export function draftPrefixForUser(userId: string | null | undefined): string {
  return `${DRAFT_KEY_PREFIX}${safeSegment(userId, ANONYMOUS_USER_ID)}:`
}

function readString(record: Record<string, unknown>, key: keyof typeof FIELD_LIMITS): string | null {
  const value = record[key]
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return null
  return value.length > FIELD_LIMITS[key] ? value.slice(0, FIELD_LIMITS[key]) : value
}

function readCompletion(record: Record<string, unknown>): Completion | null {
  const value = record.completion
  if (value === undefined || value === null) return EMPTY_RESULT_DRAFT.completion
  return typeof value === 'string' && COMPLETION_VALUES.includes(value) ? (value as Completion) : null
}

/**
 * Re-validates an untrusted stored value. Returns null when the record is not a
 * usable draft object at all (so the caller can discard it).
 */
export function sanitizeDraftRecord(value: unknown): ResultDraft | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>

  const title = readString(record, 'title')
  const body = readString(record, 'body')
  const sourceUrl = readString(record, 'sourceUrl')
  const observedAt = readString(record, 'observedAt')
  const unknowns = readString(record, 'unknowns')
  const completion = readCompletion(record)

  if (title === null || body === null || sourceUrl === null || observedAt === null || unknowns === null) {
    return null
  }
  if (completion === null) return null

  return { title, body, sourceUrl, observedAt, unknowns, completion }
}

function removeQuietly(store: Storage, key: string): void {
  try {
    store.removeItem(key)
  } catch {
    // ignore — a failed cleanup must not break the page
  }
}

/** Drops the pre-review shared key so no account inherits another's draft. */
export function removeLegacyDraft(store: Storage | null = defaultStorage()): void {
  if (!store) return
  removeQuietly(store, LEGACY_DRAFT_KEY)
}

export function loadDraft(
  identity: DraftIdentity,
  store: Storage | null = defaultStorage(),
): DraftLoadResult {
  if (!store) return { draft: EMPTY_RESULT_DRAFT, status: 'unavailable' }

  removeLegacyDraft(store)

  const key = draftKey(identity)
  let raw: string | null
  try {
    raw = store.getItem(key)
  } catch {
    return { draft: EMPTY_RESULT_DRAFT, status: 'unavailable' }
  }

  if (raw === null) return { draft: EMPTY_RESULT_DRAFT, status: 'empty' }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    removeQuietly(store, key)
    return { draft: EMPTY_RESULT_DRAFT, status: 'corrupted' }
  }

  const sanitized = sanitizeDraftRecord(parsed)
  if (!sanitized) {
    removeQuietly(store, key)
    return { draft: EMPTY_RESULT_DRAFT, status: 'corrupted' }
  }

  return { draft: sanitized, status: 'loaded' }
}

export function saveDraft(
  identity: DraftIdentity,
  draft: ResultDraft,
  store: Storage | null = defaultStorage(),
): DraftSaveResult {
  if (!store) return 'unavailable'
  try {
    store.setItem(draftKey(identity), JSON.stringify(draft))
    return 'saved'
  } catch {
    return 'unavailable'
  }
}

export function clearDraft(
  identity: DraftIdentity,
  store: Storage | null = defaultStorage(),
): void {
  if (!store) return
  removeQuietly(store, draftKey(identity))
}

/**
 * Removes every draft owned by one account (every task), plus the legacy shared
 * key. Called after a successful sign-out; if storage throws, the count simply
 * reports what was removed.
 */
export function clearDraftsForUser(
  userId: string | null | undefined,
  store: Storage | null = defaultStorage(),
): number {
  if (!store) return 0
  const prefix = draftPrefixForUser(userId)
  const keys: string[] = []
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (key && key.startsWith(prefix)) keys.push(key)
    }
  } catch {
    return 0
  }

  let removed = 0
  for (const key of keys) {
    try {
      store.removeItem(key)
      removed += 1
    } catch {
      // keep going; one broken entry must not stop the cleanup
    }
  }
  removeLegacyDraft(store)
  return removed
}
