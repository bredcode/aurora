import { describe, expect, it } from 'vitest'
import { resolvePublicEnv } from '../env'

const VALID_URL = 'https://qhfkxytjtckkhchelwjl.supabase.co'
// Fixture only — a placeholder, not a real key from any environment.
const FIXTURE_KEY = 'sb_publishable_fixture_for_tests_only'

describe('resolvePublicEnv', () => {
  it('reports missing configuration when nothing is set', () => {
    const env = resolvePublicEnv({})
    expect(env.configured).toBe(false)
    expect(env.issue).toBe('missing')
    expect(env.supabaseUrl).toBeNull()
    expect(env.publishableKey).toBeNull()
  })

  it('rejects the .env.example placeholders instead of trying to build a client', () => {
    const env = resolvePublicEnv({
      VITE_SUPABASE_URL: 'https://<project-ref>.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_<your-publishable-key>',
    })
    expect(env.configured).toBe(false)
    expect(env.issue).toBe('placeholder')
  })

  it('accepts a real https project URL and trims a trailing slash', () => {
    const env = resolvePublicEnv({
      VITE_SUPABASE_URL: `${VALID_URL}/`,
      VITE_SUPABASE_PUBLISHABLE_KEY: FIXTURE_KEY,
    })
    expect(env.configured).toBe(true)
    expect(env.issue).toBeNull()
    expect(env.supabaseUrl).toBe(VALID_URL)
  })

  it('refuses an invalid or non-https URL', () => {
    const invalid = resolvePublicEnv({
      VITE_SUPABASE_URL: 'not-a-url',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
    })
    expect(invalid.configured).toBe(false)
    expect(invalid.issue).toBe('invalid-url')

    const insecure = resolvePublicEnv({
      VITE_SUPABASE_URL: 'http://qhfkxytjtckkhchelwjl.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
    })
    expect(insecure.configured).toBe(false)
    expect(insecure.issue).toBe('insecure-url')
  })

  // Negative tests: a secret pasted into the public variable must never look
  // configured, because that value would be inlined into the static bundle.
  const secretFixtures: Array<{ name: string; key: string }> = [
    { name: 'Supabase secret key', key: 'sb_secret_fixture_not_a_real_secret' },
    {
      name: 'a three-part JWT (legacy anon / service_role key)',
      key: [
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
        'eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoic3VwYWJhc2UifQ',
        'fixture_signature_not_real',
      ].join('.'),
    },
    { name: 'a literal service_role value', key: 'service_role_fixture_value' },
    { name: 'a pasted private key block', key: '-----BEGIN PRIVATE KEY-----fixture' },
  ]

  it.each(secretFixtures)('blocks $name in the publishable variable', ({ key }) => {
    const env = resolvePublicEnv({
      VITE_SUPABASE_URL: VALID_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: key,
    })
    expect(env.configured).toBe(false)
    expect(env.issue).toBe('secret-key')
    expect(env.publishableKey).toBeNull()
    expect(env.secretReason).toBeTruthy()
    // The rejected value must never be echoed back into the UI state.
    expect(JSON.stringify(env)).not.toContain(key)
  })

  it('rejects a key that is neither a secret nor a sb_publishable_ value', () => {
    for (const key of ['anon-key-1234567890', 'pk_live_abcdefgh', 'sb_publishable_']) {
      const env = resolvePublicEnv({
        VITE_SUPABASE_URL: VALID_URL,
        VITE_SUPABASE_PUBLISHABLE_KEY: key,
      })
      expect(env.configured).toBe(false)
      expect(env.issue).toBe('invalid-key')
      expect(env.publishableKey).toBeNull()
    }
  })
})
