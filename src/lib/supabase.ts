import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { resolvePublicEnv, type PublicEnv } from './env'

/**
 * Single browser client. Built lazily so the app still renders when the
 * environment is not configured (onboarding state instead of a white screen).
 */
let cached: SupabaseClient | null = null

export class SupabaseNotConfiguredError extends Error {
  constructor(message = 'Supabase public configuration is not set') {
    super(message)
    this.name = 'SupabaseNotConfiguredError'
  }
}

export function getSupabaseClient(env: PublicEnv = resolvePublicEnv()): SupabaseClient {
  if (cached) {
    return cached
  }
  if (!env.configured || !env.supabaseUrl || !env.publishableKey) {
    throw new SupabaseNotConfiguredError()
  }
  cached = createClient(env.supabaseUrl, env.publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  })
  return cached
}

/** Test helper — resets the memoized client. */
export function resetSupabaseClientForTests(): void {
  cached = null
}
