/**
 * Pure rules for the `/entries` screen.
 *
 * The entries book lives in an external read-only table with ~12k rows, so every
 * filter, sort and page decision is turned into a server query here instead of
 * downloading the rows and filtering in the browser. Keeping it pure lets the
 * unit tests pin the mapping rules (the `당첨` chip, channel grouping, NULL
 * ordering, page ranges) without a network.
 */

/** Columns of `public.entries`. `updated_at` and `prize` do not exist there. */
export const ENTRY_COLUMNS =
  'id,created_at,title,category,deadline,benefit,link,joined,result,note,owner,channel,status,result_date,dedupe_key,locked_until,login_type,review_channel,review_deadline,account,source,prize_value,form_key'

export interface EntryRow {
  id: string | number
  created_at: string | null
  title: string | null
  category: string | null
  deadline: string | null
  benefit: string | null
  link: string | null
  joined: string | null
  result: string | null
  note: string | null
  owner: string | null
  channel: string | null
  status: string | null
  result_date: string | null
  dedupe_key: string | null
  locked_until: string | null
  login_type: string | null
  review_channel: string | null
  review_deadline: string | null
  account: string | null
  source: string | null
  prize_value: string | number | null
  form_key: string | null
}

export type StatusFilter = '' | '대기' | '완료' | '보류' | '제외' | '당첨'
export type ChannelGroup = '인스타' | '유튜브' | '폼' | '웹'
export type SortKey = 'deadline' | 'recent'

export interface EntryQuery {
  status: StatusFilter
  account: string
  channel: '' | ChannelGroup
  search: string
  sort: SortKey
  /** 1-based page number. */
  page: number
  pageSize: number
}

export const PAGE_SIZE = 30

export const DEFAULT_QUERY: EntryQuery = {
  status: '',
  account: '',
  channel: '',
  search: '',
  sort: 'deadline',
  page: 1,
  pageSize: PAGE_SIZE,
}

export interface FilterChipOption {
  value: string
  label: string
}

/**
 * Status chips. The book has four stored `status` values. A win is recorded as
 * `result = '당첨'` (and every one of those rows is `status = '완료'`), so the
 * `당첨` chip asks the server for `result`, not for a status value.
 */
export const STATUS_CHIPS: Array<{ value: StatusFilter; label: string }> = [
  { value: '', label: '전체' },
  { value: '대기', label: '대기' },
  { value: '완료', label: '완료' },
  { value: '보류', label: '보류' },
  { value: '제외', label: '제외' },
  { value: '당첨', label: '당첨' },
]

export const SUMMARY_KEYS = ['전체', '대기', '완료', '보류', '제외', '당첨'] as const
export type SummaryKey = (typeof SUMMARY_KEYS)[number]

/** Account values used by the book. `미지정` stands for NULL or an empty account. */
export const ACCOUNT_VALUES = [
  '고관우',
  '@5d_ganoo',
  '@reamc9466',
  '이세란',
  '@im_tmxlzl',
  '@coco_banhana',
  '@x_____bin_',
  '@vvox_xovv',
  '@lemon__x_x__',
  '@kkw_92',
  '@code_kkw',
] as const

/** Internal chip value for rows whose account is NULL or blank. */
export const NO_ACCOUNT = '__none__'

export const ACCOUNT_CHIPS: FilterChipOption[] = [
  { value: '', label: '전체' },
  ...ACCOUNT_VALUES.map((value) => ({ value, label: value })),
  { value: NO_ACCOUNT, label: '미지정' },
]

export const CHANNEL_CHIPS: FilterChipOption[] = [
  { value: '', label: '전체' },
  { value: '인스타', label: '인스타' },
  { value: '유튜브', label: '유튜브' },
  { value: '폼', label: '폼' },
  { value: '웹', label: '웹' },
]

export const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'deadline', label: '마감 임박순' },
  { value: 'recent', label: '최근 등록순' },
]

/* ---------- Channel grouping ---------- */

interface ChannelCondition {
  column: 'link' | 'channel'
  pattern: string
}

const CHANNEL_CONDITIONS: Record<Exclude<ChannelGroup, '웹'>, ChannelCondition[]> = {
  인스타: [
    { column: 'link', pattern: 'instagram.com' },
    { column: 'link', pattern: 'instagr.am' },
    { column: 'channel', pattern: '인스타' },
  ],
  유튜브: [
    { column: 'link', pattern: 'youtube.com' },
    { column: 'link', pattern: 'youtu.be' },
    { column: 'channel', pattern: '유튜브' },
  ],
  폼: [
    { column: 'link', pattern: 'form.naver.com' },
    { column: 'link', pattern: 'docs.google.com' },
    { column: 'link', pattern: 'forms.gle' },
    { column: 'channel', pattern: '폼' },
  ],
}

const POSITIVE_CONDITIONS: ChannelCondition[] = [
  ...CHANNEL_CONDITIONS.인스타,
  ...CHANNEL_CONDITIONS.유튜브,
  ...CHANNEL_CONDITIONS.폼,
]

export function linkHost(link: string | null | undefined): string {
  const raw = link?.trim() ?? ''
  if (!raw) return ''
  try {
    return new URL(raw).hostname.toLowerCase()
  } catch {
    try {
      return new URL(`https://${raw}`).hostname.toLowerCase()
    } catch {
      return ''
    }
  }
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

/**
 * Collapses the book's ~200 channel names and many link hosts into four groups.
 * The link host wins (`instagram.com` is 인스타 whatever the channel is called);
 * otherwise the channel name decides; everything else is 웹.
 */
export function normalizeChannel(
  channel: string | null | undefined,
  link: string | null | undefined,
): ChannelGroup {
  const host = linkHost(link)
  if (host) {
    for (const group of ['인스타', '유튜브', '폼'] as const) {
      if (CHANNEL_CONDITIONS[group].some((c) => c.column === 'link' && hostMatches(host, c.pattern))) {
        return group
      }
    }
  }
  const name = (channel ?? '').trim().toLowerCase()
  if (name.includes('인스타')) return '인스타'
  if (name.includes('유튜브')) return '유튜브'
  if (name.includes('폼')) return '폼'
  return '웹'
}

/** Server-side filters for a channel group (`웹` excludes every positive pattern). */
export function channelFilterConditions(group: ChannelGroup): ChannelCondition[] {
  if (group === '웹') return POSITIVE_CONDITIONS
  return CHANNEL_CONDITIONS[group]
}

/* ---------- Query plan ---------- */

export interface EntriesPlan {
  status: { column: 'status' | 'result'; value: string } | null
  account: 'none' | string | null
  channel: '' | ChannelGroup
  search: string
  order: { column: 'deadline' | 'created_at'; ascending: boolean; nullsLast: boolean }
  range: { from: number; to: number; offset: number; limit: number }
}

/** Maps the selected status chip to the column the book actually stores it in. */
export function statusFilter(status: StatusFilter): { column: 'status' | 'result'; value: string } | null {
  if (!status) return null
  if (status === '당첨') return { column: 'result', value: '당첨' }
  return { column: 'status', value: status }
}

/** The search text must not be able to add PostgREST syntax of its own. */
export function sanitizeSearchTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()%*\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

export function clampPageSize(size: number): number {
  if (!Number.isFinite(size)) return PAGE_SIZE
  return Math.min(50, Math.max(1, Math.floor(size)))
}

/** Range math for the server-side `.range(from, to)` / limit-offset request. */
export function pageRange(page: number, pageSize: number): { from: number; to: number } {
  const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1
  const size = clampPageSize(pageSize)
  const from = (safePage - 1) * size
  return { from, to: from + size - 1 }
}

export function pageCount(total: number, pageSize: number): number {
  const size = clampPageSize(pageSize)
  return Math.max(1, Math.ceil(Math.max(0, total) / size))
}

export function buildEntriesPlan(query: EntryQuery): EntriesPlan {
  const pageSize = clampPageSize(query.pageSize)
  const safePage = Number.isFinite(query.page) ? Math.max(1, Math.floor(query.page)) : 1
  const { from, to } = pageRange(safePage, pageSize)
  return {
    status: statusFilter(query.status),
    account: query.account === '' ? null : query.account === NO_ACCOUNT ? 'none' : query.account,
    channel: query.channel,
    search: sanitizeSearchTerm(query.search),
    // `public.entries` has no `updated_at`; "recent" is by creation time.
    order:
      query.sort === 'recent'
        ? { column: 'created_at', ascending: false, nullsLast: false }
        : { column: 'deadline', ascending: true, nullsLast: true },
    range: { from, to, offset: from, limit: pageSize },
  }
}

/** Order value in PostgREST syntax: `deadline.asc.nullslast` / `created_at.desc`. */
export function orderParam(order: EntriesPlan['order']): string {
  const direction = order.ascending ? 'asc' : 'desc'
  return `${order.column}.${direction}${order.nullsLast ? '.nullslast' : ''}`
}

/* ---------- Display helpers ---------- */

export function entryStatusTone(status: string | null | undefined): string {
  switch ((status ?? '').trim()) {
    case '완료':
      return 'badge--ok'
    case '대기':
      return 'badge--wait'
    case '보류':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

export function isWin(entry: Pick<EntryRow, 'result'>): boolean {
  return (entry.result ?? '').trim() === '당첨'
}

export function entryBenefit(entry: Pick<EntryRow, 'benefit' | 'prize_value'>): string {
  const benefit = (entry.benefit ?? '').trim()
  if (benefit) return benefit
  const value = entry.prize_value
  if (value === null || value === undefined) return ''
  const text = String(value).trim()
  return text
}

/** `YYYY-MM-DD` (or an ISO timestamp) → `YYYY.MM.DD`; null stays null. */
export function formatEntryDate(value: string | null | undefined): string | null {
  const text = (value ?? '').trim()
  if (!text) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text)
  if (match) return `${match[1]}.${match[2]}.${match[3]}`
  return text
}

/** Only http(s) links become a button; anything else is treated as no link. */
export function safeHttpUrl(link: string | null | undefined): string | null {
  const raw = (link ?? '').trim()
  if (!raw) return null
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.href
  } catch {
    return null
  }
}

/** `Content-Range: 0-29/12167` (or `*\/12167`) → 12167; null when absent. */
export function parseEntriesTotal(header: string | null | undefined): number | null {
  if (!header) return null
  const slash = header.lastIndexOf('/')
  if (slash < 0) return null
  const raw = header.slice(slash + 1).trim()
  if (!/^\d+$/.test(raw)) return null
  const total = Number(raw)
  return Number.isFinite(total) ? total : null
}

export function nextOffsetFor(total: number | null, page: number, pageSize: number): number | null {
  if (total === null) return null
  const { to } = pageRange(page, pageSize)
  return to + 1 < total ? to + 1 : null
}
