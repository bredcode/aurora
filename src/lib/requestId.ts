/**
 * Request ids for the idempotent v1 RPCs (MASTER_SPEC.md §6.1).
 *
 * A state-changing call carries a `request_id`. If the browser retries after a
 * timeout, the server sees the same id and returns the stored answer instead of
 * acting twice. The id must therefore stay attached to *one attempt*, not be
 * regenerated on every render or per keystroke: `requestIdFor` keeps the id
 * while the payload fingerprint is unchanged and issues a new one when the
 * content changes.
 */

let fallbackCounter = 0

/** A RFC 4122 v4 id, using the platform generator when available. */
export function newRequestId(): string {
  const cryptoApi = typeof globalThis === 'object' ? globalThis.crypto : undefined

  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }

  const bytes = new Uint8Array(16)
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }

  // Version 4, variant 10.
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  fallbackCounter += 1
  const tail = fallbackCounter.toString(16).padStart(12, '0').slice(-12)

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${tail}`
}

function stableValue(value: unknown, depth: number): string {
  if (depth > 12) return '"[depth]"'
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableValue(item, depth + 1)).join(',')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    const body = keys
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableValue(record[key], depth + 1)}`)
      .join(',')
    return `{${body}}`
  }
  return 'null'
}

/** Deterministic string for a payload, independent of key insertion order. */
export function stablePayload(value: unknown): string {
  return stableValue(value, 0)
}

/** Short non-cryptographic digest used only to tell payloads apart. */
export function payloadFingerprint(value: unknown): string {
  const text = stablePayload(value)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16).padStart(8, '0')}:${text.length.toString(16)}`
}

export interface PendingRequest {
  /** What the id belongs to (task + action + content fingerprint). */
  key: string
  id: string
}

/**
 * Attempts whose answer has not arrived, by the draft they were sent from. Whoever
 * keeps the draft keeps these too: a form that is closed and opened again must send
 * the same words with the same id.
 */
export type PendingRequests = Map<string, PendingRequest>

/**
 * Returns the pending request for this key, or a new one when the key changed.
 * Call this immediately before a state-changing RPC and clear it on success, so
 * a retry of the *same* content reuses the id while a new attempt gets its own.
 */
export function requestIdFor(
  pending: PendingRequest | null,
  key: string,
  make: () => string = newRequestId,
): PendingRequest {
  if (pending && pending.key === key) return pending
  return { key, id: make() }
}
