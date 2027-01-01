import { describe, expect, it } from 'vitest'
import { resolveEntriesEnv } from '../../src/lib/entriesEnv'
import { inspectPublicEnv } from '../../src/lib/envPolicy'

const VALID_URL = 'https://entries-project-fixture.supabase.co'
const FIXTURE_KEY = 'sb_publishable_fixture_for_tests_only'

const JWT = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
  'eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoic3VwYWJhc2UifQ',
  'fixture_signature_not_real',
].join('.')

describe('resolveEntriesEnv', () => {
  it('reports missing configuration when nothing is set', () => {
    const env = resolveEntriesEnv({})
    expect(env.configured).toBe(false)
    expect(env.issue).toBe('missing')
  })

  it('rejects the .env.example placeholders', () => {
    const env = resolveEntriesEnv({
      VITE_ENTRIES_SUPABASE_URL: 'https://<entries-project-ref>.supabase.co',
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_<your-entries-publishable-key>',
    })
    expect(env.configured).toBe(false)
    expect(env.issue).toBe('placeholder')
  })

  it('accepts an https url and the sb_publishable_ key and trims a trailing slash', () => {
    const env = resolveEntriesEnv({
      VITE_ENTRIES_SUPABASE_URL: `${VALID_URL}/`,
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: FIXTURE_KEY,
    })
    expect(env.configured).toBe(true)
    expect(env.issue).toBeNull()
    expect(env.supabaseUrl).toBe(VALID_URL)
    expect(env.publishableKey).toBe(FIXTURE_KEY)
  })

  it.each([
    { name: 'Supabase secret key', key: 'sb_secret_fixture_not_a_real_secret' },
    { name: 'a three-part JWT', key: JWT },
    { name: 'a literal service_role value', key: 'service_role_fixture_value' },
    { name: 'a private key block', key: '-----BEGIN PRIVATE KEY-----fixture' },
  ])('blocks $name in the entries publishable variable and never echoes it', ({ key }) => {
    const env = resolveEntriesEnv({
      VITE_ENTRIES_SUPABASE_URL: VALID_URL,
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: key,
    })
    expect(env.configured).toBe(false)
    expect(env.issue).toBe('secret-key')
    expect(env.publishableKey).toBeNull()
    expect(env.secretReason).toBeTruthy()
    expect(JSON.stringify(env)).not.toContain(key)
  })

  it('rejects a non-public key shape and a bad url', () => {
    const invalidKey = resolveEntriesEnv({
      VITE_ENTRIES_SUPABASE_URL: VALID_URL,
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: 'anon-key-1234567890',
    })
    expect(invalidKey.configured).toBe(false)
    expect(invalidKey.issue).toBe('invalid-key')

    const insecure = resolveEntriesEnv({
      VITE_ENTRIES_SUPABASE_URL: 'http://entries-project-fixture.supabase.co',
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: FIXTURE_KEY,
    })
    expect(insecure.configured).toBe(false)
    expect(insecure.issue).toBe('insecure-url')

    const malformed = resolveEntriesEnv({
      VITE_ENTRIES_SUPABASE_URL: 'not-a-url',
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: FIXTURE_KEY,
    })
    expect(malformed.configured).toBe(false)
    expect(malformed.issue).toBe('invalid-url')
  })
})

describe('pre-build guard covers the entries publishable variable', () => {
  it('rejects a secret in VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY without printing it', () => {
    const problems = inspectPublicEnv({
      VITE_ENTRIES_SUPABASE_URL: VALID_URL,
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_fixture_not_a_real_secret',
    })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ key: 'VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY', reason: 'secret' })
    expect(JSON.stringify(problems)).not.toContain('sb_secret_fixture_not_a_real_secret')
  })

  it('rejects a non-publishable shape in VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY', () => {
    const problems = inspectPublicEnv({
      VITE_ENTRIES_SUPABASE_URL: VALID_URL,
      VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: 'anon-key-1234567890',
    })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ key: 'VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY', reason: 'invalid-key' })
  })

  it('accepts the clean entries configuration', () => {
    expect(
      inspectPublicEnv({
        VITE_ENTRIES_SUPABASE_URL: VALID_URL,
        VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY: FIXTURE_KEY,
      }),
    ).toEqual([])
  })
})
