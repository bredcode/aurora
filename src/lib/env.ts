/**
 * Public (browser-visible) environment resolution.
 *
 * Only `VITE_*` values are allowed here. The publishable key is designed to be
 * public, but it is only meaningful together with RLS + explicit RPC grants
 * (MASTER_SPEC.md §11). Anything secret — service_role key, DB password, AI
 * provider keys, user sessions — must never be read by this module.
 */

export type EnvIssue = 'missing' | 'placeholder' | 'invalid-url' | 'insecure-url'

export interface PublicEnv {
  supabaseUrl: string | null
  publishableKey: string | null
  configured: boolean
  issue: EnvIssue | null
}

const PLACEHOLDER_PATTERN = /(<|>|your[-_]|example|placeholder|changeme)/i

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '' || PLACEHOLDER_PATTERN.test(trimmed)) {
    return null
  }
  return trimmed
}

export function resolvePublicEnv(
  source: Record<string, string | undefined> = import.meta.env as unknown as Record<
    string,
    string | undefined
  >,
): PublicEnv {
  const rawUrl = source.VITE_SUPABASE_URL
  const rawKey = source.VITE_SUPABASE_PUBLISHABLE_KEY
  const url = clean(rawUrl)
  const key = clean(rawKey)

  if (!rawUrl?.trim() || !rawKey?.trim()) {
    return { supabaseUrl: url, publishableKey: key, configured: false, issue: 'missing' }
  }

  if (!url || !key) {
    return { supabaseUrl: url, publishableKey: key, configured: false, issue: 'placeholder' }
  }

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { supabaseUrl: null, publishableKey: key, configured: false, issue: 'invalid-url' }
  }

  if (parsed.protocol !== 'https:') {
    return { supabaseUrl: null, publishableKey: key, configured: false, issue: 'insecure-url' }
  }

  return { supabaseUrl: url.replace(/\/+$/, ''), publishableKey: key, configured: true, issue: null }
}

/** Korean copy for the UI. Kept next to the codes so they cannot drift. */
export const ENV_ISSUE_MESSAGE: Record<EnvIssue, string> = {
  missing: 'VITE_SUPABASE_URL · VITE_SUPABASE_PUBLISHABLE_KEY 가 설정되지 않았습니다.',
  placeholder: '아직 자리표시자 값입니다. .env.example을 복사해 실제 공개 값을 넣어 주세요.',
  'invalid-url': 'VITE_SUPABASE_URL 형식이 올바른 URL이 아닙니다.',
  'insecure-url': 'VITE_SUPABASE_URL 은 https 여야 합니다.',
}
