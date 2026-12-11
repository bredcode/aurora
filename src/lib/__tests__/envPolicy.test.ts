import { describe, expect, it } from 'vitest'
import { classifyPublicKey, detectSecret, inspectPublicEnv, isPublishableKey } from '../envPolicy'

const PUBLISHABLE = 'sb_publishable_fixture_for_tests_only'
const JWT = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
  'eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIn0',
  'fixture_signature_not_real',
].join('.')

describe('public key policy', () => {
  it('accepts only the sb_publishable_ shape', () => {
    expect(isPublishableKey(PUBLISHABLE)).toBe(true)
    expect(classifyPublicKey(PUBLISHABLE)).toBe('ok')
    expect(isPublishableKey('sb_publishable_')).toBe(false)
    expect(isPublishableKey(' sb_publishable_fixture_for_tests_only ')).toBe(false)
  })

  it('classifies secret shapes before format so secrets are never "invalid but close"', () => {
    expect(detectSecret('sb_secret_abc12345')).toBe('supabase-secret-key')
    expect(detectSecret(JWT)).toBe('jwt')
    expect(detectSecret('role=service_role')).toBe('service-role')
    expect(detectSecret('-----BEGIN RSA PRIVATE KEY-----')).toBe('private-key')
    expect(detectSecret(PUBLISHABLE)).toBeNull()
    expect(classifyPublicKey('sb_secret_abc12345')).toBe('secret')
    expect(classifyPublicKey(JWT)).toBe('secret')
    expect(classifyPublicKey('not-a-key')).toBe('invalid')
  })
})

describe('inspectPublicEnv (pre-build guard input)', () => {
  it('finds no problems for a clean public configuration', () => {
    expect(
      inspectPublicEnv({
        VITE_SUPABASE_URL: 'https://qhfkxytjtckkhchelwjl.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
      }),
    ).toEqual([])
    expect(inspectPublicEnv(undefined)).toEqual([])
  })

  it('reports a secret in any VITE_ variable and never returns the value', () => {
    const problems = inspectPublicEnv({
      VITE_SUPABASE_URL: 'https://qhfkxytjtckkhchelwjl.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_fixture_not_a_real_secret',
      VITE_EXTRA_TOKEN: JWT,
    })
    expect(problems).toHaveLength(2)
    expect(problems.map((problem) => problem.key)).toEqual([
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'VITE_EXTRA_TOKEN',
    ])
    expect(problems.every((problem) => problem.reason === 'secret')).toBe(true)
    const serialized = JSON.stringify(problems)
    expect(serialized).not.toContain('sb_secret_fixture_not_a_real_secret')
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9')
  })

  it('rejects a publishable variable with a non-public shape', () => {
    const problems = inspectPublicEnv({ VITE_SUPABASE_PUBLISHABLE_KEY: 'anon-key-1234567890' })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({
      key: 'VITE_SUPABASE_PUBLISHABLE_KEY',
      reason: 'invalid-key',
    })
  })

  it('ignores non-public variables and .env.example placeholders', () => {
    expect(
      inspectPublicEnv({
        SUPABASE_SERVICE_ROLE_KEY: 'service_role_should_not_be_checked_here',
        VITE_SUPABASE_URL: 'https://<project-ref>.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_<your-publishable-key>',
        VITE_BLANK: '   ',
      }),
    ).toEqual([])
  })
})
