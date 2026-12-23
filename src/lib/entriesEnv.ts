/**
 * Public environment for the external entries book (`public.entries`).
 *
 * The entries project is a different Supabase project from the operations one,
 * so it has its own pair of browser-visible variables. Only the publishable key
 * is accepted: a secret key, a legacy JWT or a `service_role` value must never
 * reach the bundle. The shape checks are the same ones `./envPolicy.ts` applies
 * to the operations project, and `vite.config.ts` checks both before a build.
 */
import {
  detectSecret,
  isPublishableKey,
  PLACEHOLDER_PATTERN,
  SECRET_REASON_LABEL,
} from './envPolicy'
import type { EnvIssue } from './env'

export interface EntriesEnv {
  supabaseUrl: string | null
  publishableKey: string | null
  configured: boolean
  issue: EnvIssue | null
  /** Short label of the rejected secret shape. Never the value. */
  secretReason?: string
}

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '' || PLACEHOLDER_PATTERN.test(trimmed)) return null
  return trimmed
}

export function resolveEntriesEnv(
  source: Record<string, string | undefined> = import.meta.env as unknown as Record<
    string,
    string | undefined
  >,
): EntriesEnv {
  const rawUrl = source.VITE_ENTRIES_SUPABASE_URL
  const rawKey = source.VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY
  const url = clean(rawUrl)
  const key = clean(rawKey)

  if (!rawUrl?.trim() || !rawKey?.trim()) {
    return { supabaseUrl: url, publishableKey: key, configured: false, issue: 'missing' }
  }

  if (!url || !key) {
    return { supabaseUrl: url, publishableKey: key, configured: false, issue: 'placeholder' }
  }

  const secret = detectSecret(key)
  if (secret) {
    return {
      supabaseUrl: url.replace(/\/+$/, ''),
      publishableKey: null,
      configured: false,
      issue: 'secret-key',
      secretReason: SECRET_REASON_LABEL[secret],
    }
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

  if (!isPublishableKey(key)) {
    return { supabaseUrl: url.replace(/\/+$/, ''), publishableKey: null, configured: false, issue: 'invalid-key' }
  }

  return { supabaseUrl: url.replace(/\/+$/, ''), publishableKey: key, configured: true, issue: null }
}

export const ENTRIES_ENV_ISSUE_MESSAGE: Record<EnvIssue, string> = {
  missing:
    'VITE_ENTRIES_SUPABASE_URL · VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY 가 설정되지 않았습니다.',
  placeholder: '아직 자리표시자 값입니다. .env.example을 참고해 실제 공개 값을 넣어 주세요.',
  'secret-key':
    '공개 환경변수에 비밀키(secret key · JWT · service_role)로 보이는 값이 들어 있습니다. 이 값은 폐기·재발급하고, 브라우저에는 sb_publishable_ 공개 키만 넣으세요.',
  'invalid-url': 'VITE_ENTRIES_SUPABASE_URL 형식이 올바른 URL이 아닙니다.',
  'insecure-url': 'VITE_ENTRIES_SUPABASE_URL 은 https 여야 합니다.',
  'invalid-key':
    'VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY 는 sb_publishable_ 로 시작하는 공개 키만 허용합니다.',
}
