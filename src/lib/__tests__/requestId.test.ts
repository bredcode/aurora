import { describe, expect, it } from 'vitest'
import {
  newRequestId,
  payloadFingerprint,
  requestIdFor,
  stablePayload,
} from '../requestId'

describe('request ids for idempotent v1 RPCs', () => {
  it('creates unique RFC 4122 v4 shaped ids', () => {
    const first = newRequestId()
    const second = newRequestId()

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(first).not.toBe(second)
  })

  it('keeps the same id while the key is unchanged and rotates it when the content changes', () => {
    const base = { taskId: 't1', summary: '요약', result: { body: '본문' } }
    const keyA = `submit:${base.taskId}:${payloadFingerprint(base)}`

    const first = requestIdFor(null, keyA, () => 'id-1')
    const again = requestIdFor(first, keyA, () => 'id-2')
    expect(again.id).toBe('id-1')

    const keyB = `submit:${base.taskId}:${payloadFingerprint({ ...base, summary: '다른 요약' })}`
    const changed = requestIdFor(first, keyB, () => 'id-3')
    expect(changed.id).toBe('id-3')
    expect(changed.key).toBe(keyB)
  })

  it('fingerprints a payload independently of key order', () => {
    const left = { b: 2, a: { d: 4, c: 3 } }
    const right = { a: { c: 3, d: 4 }, b: 2 }

    expect(stablePayload(left)).toBe(stablePayload(right))
    expect(payloadFingerprint(left)).toBe(payloadFingerprint(right))
    expect(payloadFingerprint(left)).not.toBe(payloadFingerprint({ b: 2, a: { c: 3, d: 5 } }))
  })

  it('ignores undefined members so a cleared optional field does not rotate the id', () => {
    expect(payloadFingerprint({ a: 1, b: undefined })).toBe(payloadFingerprint({ a: 1 }))
  })
})
