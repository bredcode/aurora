/**
 * Read-only access to the external entries book (`public.entries`).
 *
 * Only SELECT requests are made: the page never writes, never touches the
 * schema and never sends anything but the browser-visible publishable key in
 * the `apikey` header. The base URL and key come from the environment
 * (`VITE_ENTRIES_SUPABASE_URL` / `VITE_ENTRIES_SUPABASE_PUBLISHABLE_KEY`); no
 * address is hard-coded here.
 */
import type { EntriesEnv } from '../../lib/entriesEnv'
import {
  ENTRY_COLUMNS,
  SUMMARY_KEYS,
  buildEntriesPlan,
  channelFilterConditions,
  orderParam,
  parseEntriesTotal,
  type EntryQuery,
  type EntryRow,
  type EntriesPlan,
  type SummaryKey,
} from './entriesModel'

export interface EntriesConfig {
  supabaseUrl: string
  publishableKey: string
}

export type EntriesErrorCode = `HTTP_${number}` | 'NETWORK' | 'BAD_RESPONSE'

export interface EntriesFailure {
  ok: false
  code: EntriesErrorCode
  message: string
}

export type EntriesPageResult = { ok: true; rows: EntryRow[]; total: number } | EntriesFailure
export type EntryCounts = Record<SummaryKey, number>
export type EntriesCountsResult = { ok: true; counts: EntryCounts } | EntriesFailure

/** Returns the configured endpoint or null when the entries env is not usable. */
export function entriesConfigFromEnv(env: EntriesEnv): EntriesConfig | null {
  if (!env.configured || !env.supabaseUrl || !env.publishableKey) return null
  return { supabaseUrl: env.supabaseUrl, publishableKey: env.publishableKey }
}

function entryFilterPairs(plan: EntriesPlan): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  if (plan.status) pairs.push([plan.status.column, `eq.${plan.status.value}`])
  if (plan.account === 'none') pairs.push(['or', '(account.is.null,account.eq.)'])
  else if (plan.account) pairs.push(['account', `eq.${plan.account}`])

  if (plan.channel) {
    const conditions = channelFilterConditions(plan.channel)
    if (plan.channel === '웹') {
      // 웹 = not one of the positive patterns. NULL is kept on purpose: a row with no
      // link or no channel name is not an Instagram/YouTube/form entry.
      for (const condition of conditions) {
        pairs.push([
          'or',
          `(${condition.column}.is.null,${condition.column}.not.ilike.*${condition.pattern}*)`,
        ])
      }
    } else {
      const or = conditions
        .map((condition) => `${condition.column}.ilike.*${condition.pattern}*`)
        .join(',')
      pairs.push(['or', `(${or})`])
    }
  }

  if (plan.search) {
    const term = plan.search
    pairs.push([
      'or',
      `(title.ilike.*${term}*,benefit.ilike.*${term}*,account.ilike.*${term}*,channel.ilike.*${term}*)`,
    ])
  }
  return pairs
}

/**
 * Query string for one page: exact columns, server-side filters, ordering and
 * the page range. Spaces are `%20` (not `+`), so the search term reaches the
 * server unchanged.
 */
export function buildEntriesQueryString(plan: EntriesPlan): string {
  const pairs: Array<[string, string]> = [
    ['select', ENTRY_COLUMNS],
    ['order', orderParam(plan.order)],
    ['limit', String(plan.range.limit)],
    ['offset', String(plan.range.offset)],
    ...entryFilterPairs(plan),
  ]
  return pairs.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')
}

function entriesUrl(config: EntriesConfig, query: string): string {
  return `${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1/entries?${query}`
}

function failure(code: EntriesErrorCode, message: string): EntriesFailure {
  return { ok: false, code, message }
}

export async function fetchEntriesPage(
  config: EntriesConfig,
  query: EntryQuery,
  fetchImpl: typeof fetch = fetch,
): Promise<EntriesPageResult> {
  const plan = buildEntriesPlan(query)
  const url = entriesUrl(config, buildEntriesQueryString(plan))
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        apikey: config.publishableKey,
        Accept: 'application/json',
        Prefer: 'count=exact',
      },
    })
  } catch {
    return failure('NETWORK', '응모 목록 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.')
  }
  if (!response.ok) {
    return failure(`HTTP_${response.status}`, `응모 목록을 불러오지 못했습니다. (HTTP ${response.status})`)
  }
  let rows: EntryRow[]
  try {
    const body = (await response.json()) as unknown
    if (!Array.isArray(body)) return failure('BAD_RESPONSE', '응모 목록 응답 형식이 예상과 다릅니다.')
    rows = body as EntryRow[]
  } catch {
    return failure('BAD_RESPONSE', '응모 목록 응답을 읽지 못했습니다.')
  }
  const total = parseEntriesTotal(response.headers.get('Content-Range')) ?? rows.length
  return { ok: true, rows, total }
}

async function fetchCount(
  config: EntriesConfig,
  key: SummaryKey,
  fetchImpl: typeof fetch,
): Promise<number> {
  const params = new URLSearchParams({ select: 'id', limit: '1' })
  if (key === '당첨') params.set('result', 'eq.당첨')
  else if (key !== '전체') params.set('status', `eq.${key}`)
  const response = await fetchImpl(entriesUrl(config, params.toString()), {
    method: 'HEAD',
    headers: {
      apikey: config.publishableKey,
      Prefer: 'count=exact',
    },
  })
  if (!response.ok) throw new Error(`HTTP_${response.status}`)
  const total = parseEntriesTotal(response.headers.get('Content-Range'))
  if (total === null) throw new Error('BAD_RESPONSE')
  return total
}

/**
 * Summary counts for 전체·대기·완료·보류·제외·당첨. Each count is a HEAD request
 * with `count=exact`, so the 12k rows are never downloaded to be counted.
 */
export async function fetchEntryCounts(
  config: EntriesConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<EntriesCountsResult> {
  try {
    const values = await Promise.all(SUMMARY_KEYS.map((key) => fetchCount(config, key, fetchImpl)))
    const counts = {} as EntryCounts
    SUMMARY_KEYS.forEach((key, index) => {
      counts[key] = values[index]
    })
    return { ok: true, counts }
  } catch (error) {
    const code = error instanceof Error && /^HTTP_\d+$/.test(error.message) ? (error.message as EntriesErrorCode) : 'BAD_RESPONSE'
    return failure(code, '응모 요약 숫자를 불러오지 못했습니다.')
  }
}
