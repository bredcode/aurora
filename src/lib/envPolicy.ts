/**
 * Public-environment key policy.
 *
 * Shared by the runtime gate (`src/lib/env.ts`) and the pre-build guard in
 * `vite.config.ts`, so both reject exactly the same values. Nothing here reads
 * `import.meta` or the DOM: the Vite config imports this module in Node before
 * any client code is bundled.
 *
 * Rule: the only browser-visible value accepted for any `VITE_*_PUBLISHABLE_KEY`
 * variable (the operations project and the external entries project) is the new
 * `sb_publishable_…` public key.
 * Supabase secret keys (`sb_secret_…`), legacy JWT keys (`eyJ…`, which include
 * the old anon/service_role keys), literal `service_role` strings and private
 * key blocks are always rejected — never logged with their value.
 */

/** Values that only mark a template, not a real configuration. */
export const PLACEHOLDER_PATTERN = /(<|>|your[-_]|example|placeholder|changeme)/i

const PUBLISHABLE_KEY_PATTERN = /^sb_publishable_[A-Za-z0-9_-]{8,}$/
const SECRET_KEY_PATTERN = /sb_secret_/i
const SERVICE_ROLE_PATTERN = /service_role/i
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/
const EMBEDDED_JWT_PATTERN = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./
const BASE64URL_TOKEN = /^[A-Za-z0-9_-]+$/

export type SecretReason =
  | 'supabase-secret-key'
  | 'jwt'
  | 'service-role'
  | 'private-key'

export type PublicKeyVerdict = 'ok' | 'secret' | 'invalid'

export const SECRET_REASON_LABEL: Record<SecretReason, string> = {
  'supabase-secret-key': 'Supabase secret key (sb_secret_…)',
  jwt: 'JWT (eyJ… 형태의 키)',
  'service-role': 'service_role 문자열을 포함한 값',
  'private-key': 'PRIVATE KEY 블록',
}

function looksLikeJwt(value: string): boolean {
  if (EMBEDDED_JWT_PATTERN.test(value)) return true
  const parts = value.split('.')
  return (
    parts.length === 3 && parts[0].startsWith('eyJ') && parts.every((part) => BASE64URL_TOKEN.test(part))
  )
}

/**
 * Returns the kind of secret a value looks like, or null. Values are never
 * echoed back by callers; only this label is safe to print.
 */
export function detectSecret(value: string): SecretReason | null {
  if (SECRET_KEY_PATTERN.test(value)) return 'supabase-secret-key'
  if (looksLikeJwt(value)) return 'jwt'
  if (SERVICE_ROLE_PATTERN.test(value)) return 'service-role'
  if (PRIVATE_KEY_PATTERN.test(value)) return 'private-key'
  return null
}

export function isPublishableKey(value: string): boolean {
  return PUBLISHABLE_KEY_PATTERN.test(value)
}

export function classifyPublicKey(value: string): PublicKeyVerdict {
  if (detectSecret(value)) return 'secret'
  return isPublishableKey(value) ? 'ok' : 'invalid'
}

export interface EnvPolicyProblem {
  key: string
  reason: 'secret' | 'invalid-key'
  detail: string
}

/**
 * Scans the public (`VITE_*`) variables that would be inlined into the bundle.
 * Only key names and a reason label are returned — never the value itself.
 */
export function inspectPublicEnv(
  source: Record<string, string | undefined> | undefined,
): EnvPolicyProblem[] {
  const problems: EnvPolicyProblem[] = []
  if (!source) return problems

  for (const [key, raw] of Object.entries(source)) {
    if (!key.startsWith('VITE_')) continue
    const value = raw?.trim()
    if (!value || PLACEHOLDER_PATTERN.test(value)) continue

    const secret = detectSecret(value)
    if (secret) {
      problems.push({ key, reason: 'secret', detail: SECRET_REASON_LABEL[secret] })
      continue
    }

    if (key.endsWith('_PUBLISHABLE_KEY') && !isPublishableKey(value)) {
      problems.push({
        key,
        reason: 'invalid-key',
        detail: 'sb_publishable_ 로 시작하는 공개 키 형식이 아닙니다',
      })
    }
  }

  return problems
}
