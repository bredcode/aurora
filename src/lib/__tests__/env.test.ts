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
})
