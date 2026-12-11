/**
 * UNIT — the legacy `event-entries` mapper (§14.2, T26).
 *
 * The mapper decides keys and the task shape, so these tests are about the two
 * things that must never be wrong: the same row maps to the same keys on every
 * run (otherwise work is imported twice), and no credential is copied along with
 * a row. No database is touched here; the RPC path is INTEGRATION in
 * `tests/integration/migrations.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildBatch,
  canonicalJson,
  compareItem,
  effectKeyFor,
  idempotencyKey,
  inferActionKind,
  looksLikeSecret,
  mapLegacyRow,
  parseDeadline,
  sha256Hex,
} from '../../scripts/lib/legacy-mapper.mjs'
import type { LegacyRow, MappedItem } from '../../scripts/lib/legacy-mapper.mjs'

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), 'tests', 'fixtures', 'legacy-event-entries.sample.json'), 'utf8'),
) as { rows: LegacyRow[] }

/** Maps a row that is expected to be importable, and fails loudly if it is not. */
function mapped(row: LegacyRow): MappedItem {
  const result = mapLegacyRow(row)
  if (!result.item) throw new Error(`expected an importable row, got: ${result.issues.join(', ')}`)
  return result.item
}

describe('legacy mapper — keys are deterministic', () => {
  it('builds the same keys for the same row every time', () => {
    const first = mapped(fixture.rows[0])
    const second = mapped({ ...fixture.rows[0] })
    expect(first.sourceHash).toBe(second.sourceHash)
    expect(first.sourceHash).toMatch(/^[0-9a-f]{64}$/)
    expect(idempotencyKey(first.sourceId)).toBe(`legacy:event-entries:${first.sourceId}`)
    expect(effectKeyFor(first.sourceId, 'respond')).toBe(`event-entries:${first.sourceId}:respond`)
  })

  it('hashes the canonical form, so key order does not change the hash', () => {
    const a = { title: '가', url: 'https://example.org', id: 'x' }
    const b = { id: 'x', url: 'https://example.org', title: '가' }
    expect(canonicalJson(a)).toBe(canonicalJson(b))
    expect(sha256Hex(canonicalJson(a))).toBe(sha256Hex(canonicalJson(b)))
  })

  it('gives a different key to a different action kind and no key to a read-only check', () => {
    expect(effectKeyFor('evt-1', 'publish')).not.toBe(effectKeyFor('evt-1', 'respond'))
    expect(effectKeyFor('evt-1', 'track')).toBeNull()
    expect(effectKeyFor('evt-1', 'none')).toBeNull()
  })
})

describe('legacy mapper — one row becomes one task and one memory body', () => {
  it('maps the legacy fields and prints them in the body', () => {
    const item = mapped(fixture.rows[0])
    expect(item.title).toBe('무료 체험단 신청 (예시)')
    expect(item.url).toBe('https://example.org/campaign/0001')
    expect(item.category).toBe('체험단·응모')
    expect(item.status).toBe('신청완료')
    expect(item.dueAt).toBe('2026-12-20T23:59:59+09:00')
    expect(item.actionKind).toBe('respond')
    expect(item.body).toContain('무료 체험단 신청 (예시)')
    expect(item.body).toContain('출처: event-entries')
    expect(item.priority).toBe(50)
  })

  it('keeps an explicitly verified row unverified when the export says so', () => {
    expect(mapped(fixture.rows[0]).sourceVerified).toBe(true)
    expect(mapped(fixture.rows[2]).sourceVerified).toBe(false)
  })

  it('refuses a row without a title or an id instead of inventing one', () => {
    const noTitle = mapLegacyRow({ id: 'evt-9', category: '응모' })
    expect(noTitle.ok).toBe(false)
    expect(noTitle.issues).toContain('TITLE_REQUIRED')

    const noId = mapLegacyRow({ title: '제목만' })
    expect(noId.ok).toBe(false)
    expect(noId.issues).toContain('SOURCE_ID_REQUIRED')

    const tooLong = mapLegacyRow({ id: 'x'.repeat(161), title: '긴 아이디' })
    expect(tooLong.ok).toBe(false)
    expect(tooLong.issues).toContain('SOURCE_ID_TOO_LONG')

    const longTitle = mapLegacyRow({ id: 'evt-10', title: 'ㄱ'.repeat(201) })
    expect(longTitle.ok).toBe(false)
    expect(longTitle.issues).toContain('TITLE_TOO_LONG')
  })
})

describe('legacy mapper — no credential travels with a row', () => {
  it('recognises key shapes', () => {
    expect(looksLikeSecret('ghp_abcdefghijklmnop')).toBe(true)
    expect(looksLikeSecret('sb_secret_abcdefghijklmnop')).toBe(true)
    expect(looksLikeSecret('평범한 메모')).toBe(false)
  })

  it('redacts a secret-shaped field and reports it', () => {
    const result = mapLegacyRow(fixture.rows[3])
    expect(result.ok).toBe(true)
    expect(result.warnings).toContain('SECRET_SHAPE_REDACTED:note')
    const item = mapped(fixture.rows[3])
    expect(item.legacy.note).toBe('[redacted]')
    expect(item.body).not.toContain('ghp_')
    expect(JSON.stringify(item)).not.toContain('ghp_abcdefghijklmnop')
  })
})

describe('legacy mapper — deadlines and action kinds', () => {
  it('reads a plain date as the end of that day in KST', () => {
    expect(parseDeadline('2026-12-20')).toEqual({ dueAt: '2026-12-20T23:59:59+09:00', parsed: true })
    expect(parseDeadline('2026.12.20')).toEqual({ dueAt: '2026-12-20T23:59:59+09:00', parsed: true })
    expect(parseDeadline('2026-12-20 18:00')).toEqual({ dueAt: '2026-12-20T18:00:00+09:00', parsed: true })
    expect(parseDeadline('')).toEqual({ dueAt: null, parsed: true })
    expect(parseDeadline('날짜 미정')).toEqual({ dueAt: null, parsed: false })
  })

  it('keeps an unparsable deadline as text and warns instead of guessing', () => {
    const result = mapLegacyRow(fixture.rows[3])
    expect(result.item?.dueAt).toBeNull()
    expect(result.warnings).toContain('DEADLINE_UNPARSED')
    expect(result.item?.deadline).toBe('날짜 미정')
  })

  it('infers the action kind from the category and lets an explicit value win', () => {
    expect(inferActionKind({ category: 'SNS·게시' })).toBe('publish')
    expect(inferActionKind({ category: '체험단·응모' })).toBe('respond')
    expect(inferActionKind({ category: '발표 확인' })).toBe('track')
    expect(inferActionKind({ category: '기타' })).toBe('respond')
    expect(inferActionKind({ category: 'SNS·게시', actionKind: 'track' })).toBe('track')
    expect(inferActionKind({ category: '기타', actionKind: 'none' })).toBe('none')
  })
})

describe('legacy mapper — batch report', () => {
  it('counts what can be imported, what is a duplicate and what is refused', () => {
    const rows: LegacyRow[] = [...fixture.rows, { ...fixture.rows[0] }]
    const { payload, report } = buildBatch(rows, { batchKey: 'event-entries-test', sourceSystem: 'event-entries' })

    expect(payload.batchKey).toBe('event-entries-test')
    expect(payload.items).toHaveLength(4)
    expect(report.totalRows).toBe(6)
    expect(report.importable).toBe(4)
    expect(report.duplicateSourceIds).toBe(1)
    expect(report.refused).toBe(1)
    expect(report.refusedRows[0].issues).toContain('TITLE_REQUIRED')
    expect(report.readOnly).toBe(true)
    expect(report.legacyTouched).toBe(false)
    // Every importable unit carries a stable, distinct idempotency key.
    const keys = payload.items.map((item) => idempotencyKey(item.sourceId))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives a unit with an outside effect exactly one effect key', () => {
    const { payload } = buildBatch(fixture.rows, { batchKey: 'b', sourceSystem: 'event-entries' })
    const publish = payload.items.find((item) => item.sourceId === 'evt-0002')
    const track = payload.items.find((item) => item.sourceId === 'evt-0003')
    expect(publish?.effectKey).toBe('event-entries:evt-0002:publish')
    expect(track?.effectKey).toBeNull()
  })
})

describe('legacy mapper — shadow comparison', () => {
  const legacy = {
    sourceId: 'evt-1',
    title: '제목',
    url: 'https://example.org',
    deadline: '2026-12-20',
    category: '응모',
    status: '신청완료',
    owner: null,
    result: null,
  }

  it('reports a full match field by field', () => {
    const compared = compareItem(legacy, { ...legacy })
    expect(compared.result).toBe('match')
    expect(compared.differingFields).toEqual([])
    expect(compared.fields).toHaveLength(7)
  })

  it('names the differing fields instead of a percentage', () => {
    const compared = compareItem(legacy, { ...legacy, status: '예약', deadline: '2026-12-21' })
    expect(compared.result).toBe('mismatch')
    expect(compared.differingFields).toEqual(['deadline', 'status'])
  })

  it('treats an empty string and null as the same empty field', () => {
    const compared = compareItem({ ...legacy, owner: '' }, { ...legacy, owner: null })
    expect(compared.result).toBe('match')
  })
})
