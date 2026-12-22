import { describe, expect, it } from 'vitest'
import {
  FAILURE_CODES,
  FAILURE_CODE_VALUES,
  PARTIAL_COMPLETION_VALUES,
  failureDisposition,
  failureEntry,
  failureLabel,
} from '../failureCode'

/** Kept in sync with `app_private.failure_code_allowed` (MASTER_SPEC.md §10.2 + A44 BLOCKED_EXTERNAL_AUTH). */
const SPEC_CODES = [
  'QUOTA_CONFIRMED',
  'NO_CONTACT',
  'LEASE_TIMEOUT',
  'AUTH_REQUIRED',
  'BLOCKED_EXTERNAL_AUTH',
  'TRANSIENT_NETWORK',
  'CAPABILITY_MISMATCH',
  'INVALID_OUTPUT',
  'MISSING_INPUT',
  'APPROVAL_REQUIRED',
  'POLICY_BLOCK',
  'BLOCKED_COST',
  'EXTERNAL_EFFECT_UNKNOWN',
  'EOS_CONFIRMED',
  'DB_UNAVAILABLE',
]

const BLOCKED = [
  'QUOTA_CONFIRMED',
  'AUTH_REQUIRED',
  'BLOCKED_EXTERNAL_AUTH',
  'APPROVAL_REQUIRED',
  'POLICY_BLOCK',
  'BLOCKED_COST',
  'EXTERNAL_EFFECT_UNKNOWN',
  'EOS_CONFIRMED',
]

describe('failure codes', () => {
  it('mirrors the 14 §10.2 codes plus A44 BLOCKED_EXTERNAL_AUTH, each with a label, hint and disposition', () => {
    expect(FAILURE_CODE_VALUES).toEqual(SPEC_CODES)
    for (const entry of FAILURE_CODES) {
      expect(entry.label.length).toBeGreaterThan(0)
      expect(entry.hint.length).toBeGreaterThan(0)
      expect(['blocked', 'retry']).toContain(entry.disposition)
    }
  })

  it('blocks exactly the constraint failures and retries the rest', () => {
    for (const code of SPEC_CODES) {
      expect(failureDisposition(code)).toBe(BLOCKED.includes(code) ? 'blocked' : 'retry')
    }
  })

  it('returns null/raw text for an unknown code instead of inventing a disposition', () => {
    expect(failureDisposition('ALL_GOOD')).toBeNull()
    expect(failureEntry('ALL_GOOD')).toBeNull()
    expect(failureLabel('ALL_GOOD')).toBe('ALL_GOOD')
  })

  it('offers the three partial completion values (§6.3)', () => {
    expect(PARTIAL_COMPLETION_VALUES).toEqual(['partial', 'failed', 'no_change'])
  })
})
