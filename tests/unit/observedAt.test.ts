import { describe, expect, it } from 'vitest'
import { formatObservedAtInput, normalizeObservedAt, toObservedAtValue } from '../../src/features/agent/observedAt'

describe('observedAt normalization (D-076)', () => {
  it('accepts the text form people type and keeps the server format', () => {
    expect(normalizeObservedAt('2026-12-13 09:05')).toBe('2026-12-13T09:05')
    expect(normalizeObservedAt('2026-12-13T09:05')).toBe('2026-12-13T09:05')
    expect(normalizeObservedAt('2026/12/13 9:05')).toBe('2026-12-13T09:05')
    expect(normalizeObservedAt('202612130905')).toBe('2026-12-13T09:05')
    expect(normalizeObservedAt('2026-12-13 09:05:42')).toBe('2026-12-13T09:05')
  })

  it('rejects values that are not a real local date and time', () => {
    expect(normalizeObservedAt('2026-02-30 09:05')).toBe('')
    expect(normalizeObservedAt('2026-13-01 09:05')).toBe('')
    expect(normalizeObservedAt('2026-12-13 24:00')).toBe('')
    expect(normalizeObservedAt('2026-12-13 09:60')).toBe('')
    expect(normalizeObservedAt('내일 오전')).toBe('')
    expect(normalizeObservedAt('')).toBe('')
  })

  it('shows a canonical value in the text form and leaves legacy strings readable', () => {
    expect(formatObservedAtInput('2026-12-13T09:05')).toBe('2026-12-13 09:05')
    expect(formatObservedAtInput('2026-12-13 09:05')).toBe('2026-12-13 09:05')
    expect(formatObservedAtInput('')).toBe('')
  })

  it('builds the current local time in the server format', () => {
    const value = toObservedAtValue(new Date(2026, 11, 13, 13, 7, 42))
    expect(value).toBe('2026-12-13T13:07')
    expect(normalizeObservedAt(value)).toBe(value)
  })
})
