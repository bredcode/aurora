/**
 * Legacy `event-entries` → AURORA mapping (§14.2).
 *
 * The existing work table (`event-entries`, project `wuvjqqthyyprblowumtx`) is
 * read **read-only**. This module is the single place that decides what one of
 * its rows becomes in the central system, and it is pure: no network, no
 * database, no clock of its own. That matters because the same row must map to
 * the same keys on every run — a key that drifts would import the same work
 * twice, and for an 응모/게시 row that means acting twice in the outside world.
 *
 * Keys:
 *   idempotencyKey = legacy:<sourceSystem>:<sourceId>
 *   effectKey      = <sourceSystem>:<sourceId>:<actionKind>   (only when the
 *                    unit has an external side effect)
 *
 * No credential is ever copied into the output. A string that looks like a key or
 * a token is replaced with `[redacted]` and reported as a warning, so the work is
 * still importable without the secret travelling with it (AGENTS.md §1).
 */
import { createHash } from 'node:crypto'

export const DEFAULT_SOURCE_SYSTEM = 'event-entries'

/** Fields copied from the legacy row, in the order the body prints them. */
export const LEGACY_FIELDS = [
  'id',
  'title',
  'url',
  'deadline',
  'status',
  'result',
  'owner',
  'note',
  'category',
]

/** Fields a shadow comparison checks on the central task. */
export const COMPARED_FIELDS = ['title', 'url', 'deadline', 'category', 'status', 'owner', 'result']

const SECRET_PATTERN =
  /(sb_secret_|sbp_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9]{12,}|Bearer[[:space:]]+[A-Za-z0-9._-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)/

export function looksLikeSecret(value) {
  if (typeof value !== 'string') return false
  return (
    SECRET_PATTERN.test(value) ||
    /^[A-Fa-f0-9]{32,}$/.test(value) ||
    /^[A-Za-z0-9+/]{40,}={0,2}$/.test(value)
  )
}

/** Stable JSON: sorted keys, so a hash does not depend on key order. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

/**
 * Node's crypto is used directly: this module runs in the CLI and in Vitest, both
 * on Node. It is never bundled into the browser app.
 */
export function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

export function idempotencyKey(sourceId, sourceSystem = DEFAULT_SOURCE_SYSTEM) {
  return `legacy:${sourceSystem}:${sourceId}`
}

export function effectKeyFor(sourceId, actionKind, sourceSystem = DEFAULT_SOURCE_SYSTEM) {
  if (!actionKind || actionKind === 'track' || actionKind === 'none') return null
  return `${sourceSystem}:${sourceId}:${actionKind}`
}

const PUBLISH_HINTS = /(sns|인스타|인스타그램|스레드|릴스|쇼츠|유튜브|블로그|게시|포스팅|업로드)/i
const RESPOND_HINTS = /(응모|신청|체험단|이벤트|추첨|경품|설문|접수)/i
const TRACK_HINTS = /(발표|당첨|결과|확인|추적|모니터|점검)/i

/**
 * Which kind of outside action one legacy unit performs.
 *
 * An explicit `actionKind` on the row wins. Otherwise the category is read with a
 * fixed keyword order: posting something wins over applying for something, which
 * wins over merely tracking a result. `track` units carry no effect key because a
 * read-only check is not an external action.
 */
export function inferActionKind(row) {
  const explicit = String(row.actionKind ?? '').trim().toLowerCase()
  if (['respond', 'publish', 'track', 'none'].includes(explicit)) return explicit

  const text = `${row.category ?? ''} ${row.kind ?? ''} ${row.title ?? ''}`
  if (PUBLISH_HINTS.test(text)) return 'publish'
  if (RESPOND_HINTS.test(text)) return 'respond'
  if (TRACK_HINTS.test(text)) return 'track'
  return 'respond'
}

/**
 * A deadline as an explicit instant. A plain date means "end of that day, KST",
 * because a legacy deadline is the last moment to act, not its midnight.
 * Anything unparsable stays as text in the snapshot and yields `dueAt: null`
 * rather than a guessed date.
 */
export function parseDeadline(value) {
  if (value === null || value === undefined) return { dueAt: null, parsed: true }
  const text = String(value).trim()
  if (!text) return { dueAt: null, parsed: true }

  const day = text.match(/^(\d{4})[.\-/](\d{2})[.\-/](\d{2})$/)
  if (day) {
    const [, year, month, date] = day
    const iso = `${year}-${month}-${date}T23:59:59+09:00`
    return Number.isNaN(Date.parse(iso)) ? { dueAt: null, parsed: false } : { dueAt: iso, parsed: true }
  }

  const withTime = text.match(/^(\d{4})[.\-/](\d{2})[.\-/](\d{2})[ T](\d{2}):(\d{2})/)
  if (withTime) {
    const [, year, month, date, hour, minute] = withTime
    const iso = `${year}-${month}-${date}T${hour}:${minute}:00+09:00`
    return Number.isNaN(Date.parse(iso)) ? { dueAt: null, parsed: false } : { dueAt: iso, parsed: true }
  }

  const parsed = Date.parse(text)
  if (Number.isNaN(parsed)) return { dueAt: null, parsed: false }
  return { dueAt: new Date(parsed).toISOString(), parsed: true }
}

function text(value, max = 500) {
  if (value === null || value === undefined) return null
  const trimmed = String(value).trim()
  if (!trimmed) return null
  return trimmed.slice(0, max)
}

/**
 * Maps one legacy row.
 *
 * Returns `{ ok, item?, issues: [], warnings: [] }`. A refused row produces
 * nothing to import — it is never imported half-way.
 */
export function mapLegacyRow(row, options = {}) {
  const sourceSystem = options.sourceSystem ?? DEFAULT_SOURCE_SYSTEM
  const issues = []
  const warnings = []

  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return { ok: false, item: null, issues: ['ROW_NOT_OBJECT'], warnings }
  }

  // Length is judged on what the legacy row actually says, before any trimming:
  // silently cutting an id would import a different row's work.
  const rawId = row.id ?? row.sourceId
  const sourceId = rawId === null || rawId === undefined ? '' : String(rawId).trim()
  if (!sourceId) return { ok: false, item: null, issues: ['SOURCE_ID_REQUIRED'], warnings }
  if (sourceId.length > 160) return { ok: false, item: null, issues: ['SOURCE_ID_TOO_LONG'], warnings }
  if (`legacy.${sourceSystem}.${sourceId}`.length > 200) {
    return { ok: false, item: null, issues: ['SOURCE_ID_TOO_LONG'], warnings }
  }

  const rawTitle = row.title === null || row.title === undefined ? '' : String(row.title).trim()
  if (!rawTitle) return { ok: false, item: null, issues: ['TITLE_REQUIRED'], warnings }
  if (rawTitle.length > 200) return { ok: false, item: null, issues: ['TITLE_TOO_LONG'], warnings }
  const title = rawTitle

  const legacy = {}
  for (const field of LEGACY_FIELDS) {
    const value = text(row[field], 2000)
    if (value === null) continue
    if (looksLikeSecret(value)) {
      legacy[field] = '[redacted]'
      warnings.push(`SECRET_SHAPE_REDACTED:${field}`)
    } else {
      legacy[field] = value
    }
  }

  const actionKind = inferActionKind(row)
  const effectKey = effectKeyFor(sourceId, actionKind, sourceSystem)
  const { dueAt, parsed } = parseDeadline(row.deadline)
  if (!parsed) warnings.push('DEADLINE_UNPARSED')

  const priorityRaw = Number(row.priority)
  const priority = Number.isFinite(priorityRaw) ? Math.min(100, Math.max(0, Math.trunc(priorityRaw))) : 50

  const bodyLines = [`# ${title}`]
  if (legacy.url) bodyLines.push(`- URL: ${legacy.url}`)
  if (legacy.deadline) bodyLines.push(`- 기한: ${legacy.deadline}`)
  if (legacy.category) bodyLines.push(`- 분류: ${legacy.category}`)
  if (legacy.owner) bodyLines.push(`- 담당: ${legacy.owner}`)
  if (legacy.status) bodyLines.push(`- 레거시 상태: ${legacy.status}`)
  if (legacy.result) bodyLines.push(`- 결과: ${legacy.result}`)
  if (legacy.note) bodyLines.push(`- 메모: ${legacy.note}`)
  bodyLines.push('- 출처: event-entries (읽기 전용 수집)')

  const body = bodyLines.join('\n')
  if (body.length > 32768) return { ok: false, item: null, issues: ['BODY_TOO_LARGE'], warnings }

  const item = {
    sourceId,
    sourceHash: sha256Hex(canonicalJson(legacy)),
    sourceVerified: row.verified === true || row.sourceVerified === true,
    title,
    url: legacy.url ?? null,
    deadline: legacy.deadline ?? null,
    category: legacy.category ?? null,
    status: legacy.status ?? null,
    owner: legacy.owner ?? null,
    result: legacy.result ?? null,
    actionKind,
    effectKey,
    priority,
    dueAt,
    body,
    legacy,
  }

  return { ok: true, item, issues, warnings }
}

/**
 * Builds one import payload plus the report a person reads before importing.
 * Rows that fail are never silently dropped: they are listed with their reason.
 */
export function buildBatch(rows, options = {}) {
  const sourceSystem = options.sourceSystem ?? DEFAULT_SOURCE_SYSTEM
  const batchKey = options.batchKey ?? `event-entries-${(options.now ?? new Date()).toISOString().slice(0, 10)}`
  const items = []
  const refused = []
  const duplicates = []
  const warnings = []
  const seen = new Set()

  for (const [index, row] of rows.entries()) {
    const result = mapLegacyRow(row, { sourceSystem })
    for (const warning of result.warnings) warnings.push({ index, warning })

    if (!result.ok) {
      refused.push({ index, sourceId: text(row?.id, 160), issues: result.issues })
      continue
    }

    if (seen.has(result.item.sourceId)) {
      duplicates.push({ index, sourceId: result.item.sourceId })
      continue
    }

    seen.add(result.item.sourceId)
    items.push(result.item)
  }

  return {
    payload: {
      batchKey,
      sourceSystem,
      label: options.label ?? null,
      items,
    },
    report: {
      batchKey,
      sourceSystem,
      totalRows: rows.length,
      importable: items.length,
      duplicateSourceIds: duplicates.length,
      refused: refused.length,
      duplicates,
      refusedRows: refused,
      warnings,
      readOnly: true,
      legacyTouched: false,
    },
  }
}

/**
 * Compares what a legacy row says with what the central side says, field by
 * field, exactly the shape `v1_record_shadow_comparison` accepts.
 */
export function compareItem(legacyItem, auroraItem) {
  const fields = COMPARED_FIELDS.map((field) => ({
    field,
    legacy: normalizeComparable(legacyItem?.[field]),
    aurora: normalizeComparable(auroraItem?.[field]),
  }))
  const differingFields = fields
    .filter((entry) => entry.legacy !== entry.aurora)
    .map((entry) => entry.field)
  return {
    sourceId: legacyItem?.sourceId ?? null,
    fields,
    result: differingFields.length === 0 ? 'match' : 'mismatch',
    differingFields,
  }
}

/**
 * Null and '' mean the same thing (the field is empty); everything else is
 * compared as written, so a changed deadline or a changed URL is a mismatch.
 */
export function normalizeComparable(value) {
  if (value === null || value === undefined) return null
  const trimmed = String(value).trim()
  return trimmed === '' ? null : trimmed
}
