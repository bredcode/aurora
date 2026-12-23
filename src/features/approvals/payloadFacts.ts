import type { DetailList } from '../admin/ui'

type Facts = Parameters<typeof DetailList>[0]['items']

/**
 * Target, cost and personal data of a request (§11). They are read from the payload by
 * a few documented key names. A field that is not there says so: a missing cost is not
 * a confirmed 0원.
 */
export function payloadFacts(payload: Record<string, unknown>): Facts {
  const fact = (label: string, keys: string[], missing: string) => {
    const value = scalar(payload, keys)
    return { label, value: value ?? missing, tone: value ? undefined : 'is-missing' }
  }
  return [
    fact('대상', ['target', 'target_url', 'url', 'recipient', 'account', 'accountLabel'], '적혀 있지 않음 — 자세한 정보에서 원본 확인'),
    fact('비용', ['cost', 'costKrw', 'amount', 'price', 'fee'], '비용 정보 없음 — 0원 확인 아님'),
    fact('개인정보', ['pii', 'personalData', 'personal_data', 'sensitivity'], '적혀 있지 않음 — 자세한 정보에서 원본 확인'),
  ]
}

function scalar(payload: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim()) return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'boolean') return value ? '예' : '아니요'
  }
  return null
}
