/**
 * UNIT — pure rules of the `/entries` screen: the `당첨` chip mapping, channel
 * grouping, NULL ordering, page range math, query-string building and the menu
 * entry. No network and no real entries data (fixtures are synthetic).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NAV_ITEMS, TOOL_ITEMS, menuByPath } from '../../src/app/navigation'
import { menuIcon } from '../../src/app/menuIcons'
import { buildEntriesQueryString } from '../../src/features/entries/entriesApi'
import {
  ACCOUNT_CHIPS,
  CHANNEL_CHIPS,
  DEFAULT_QUERY,
  ENTRY_COLUMNS,
  NO_ACCOUNT,
  PAGE_SIZE,
  SUMMARY_KEYS,
  buildEntriesPlan,
  channelFilterConditions,
  clampPageSize,
  entryBenefit,
  formatEntryDate,
  linkHost,
  normalizeChannel,
  orderParam,
  pageCount,
  pageRange,
  parseEntriesTotal,
  safeHttpUrl,
  sanitizeSearchTerm,
  statusFilter,
  type EntryQuery,
} from '../../src/features/entries/entriesModel'

function query(patch: Partial<EntryQuery> = {}): EntryQuery {
  return { ...DEFAULT_QUERY, ...patch }
}

describe('entries status filter mapping', () => {
  it('keeps the four stored statuses and maps 당첨 to result = 당첨', () => {
    expect(statusFilter('')).toBeNull()
    expect(statusFilter('대기')).toEqual({ column: 'status', value: '대기' })
    expect(statusFilter('완료')).toEqual({ column: 'status', value: '완료' })
    expect(statusFilter('보류')).toEqual({ column: 'status', value: '보류' })
    expect(statusFilter('제외')).toEqual({ column: 'status', value: '제외' })
    expect(statusFilter('당첨')).toEqual({ column: 'result', value: '당첨' })
  })

  it('offers the six summary keys and six status chips in order', () => {
    expect(SUMMARY_KEYS).toEqual(['전체', '대기', '완료', '보류', '제외', '당첨'])
  })

  it('builds a result filter (and no status filter) for the 당첨 chip', () => {
    const url = buildEntriesQueryString(buildEntriesPlan(query({ status: '당첨' })))
    expect(url).toContain(`result=${encodeURIComponent('eq.당첨')}`)
    expect(url).not.toContain('status=')
    const daegi = buildEntriesQueryString(buildEntriesPlan(query({ status: '대기' })))
    expect(daegi).toContain(`status=${encodeURIComponent('eq.대기')}`)
    expect(daegi).not.toContain('result=')
  })
})

describe('entries channel normalization', () => {
  it('groups by link host first', () => {
    expect(normalizeChannel('모아알림', 'https://www.instagram.com/p/abc')).toBe('인스타')
    expect(normalizeChannel('모아알림', 'https://youtube.com/watch?v=x')).toBe('유튜브')
    expect(normalizeChannel('모아알림', 'https://youtu.be/x')).toBe('유튜브')
    expect(normalizeChannel('모아알림', 'https://form.naver.com/response/1')).toBe('폼')
    expect(normalizeChannel('모아알림', 'https://docs.google.com/forms/d/e/x/viewform')).toBe('폼')
    // The link host wins over a conflicting channel name.
    expect(normalizeChannel('인스타', 'https://youtube.com/watch?v=x')).toBe('유튜브')
  })

  it('falls back to the channel name when the host says nothing', () => {
    expect(normalizeChannel('인스타그램', 'https://example.com/event')).toBe('인스타')
    expect(normalizeChannel('인스타', null)).toBe('인스타')
    expect(normalizeChannel('유튜브', null)).toBe('유튜브')
    expect(normalizeChannel('네이버폼', null)).toBe('폼')
    expect(normalizeChannel('구글폼', null)).toBe('폼')
    expect(normalizeChannel('웹폼', null)).toBe('폼')
  })

  it('puts everything else and blank values in 웹', () => {
    expect(normalizeChannel('모아알림', 'https://example.com/event')).toBe('웹')
    expect(normalizeChannel('이벤트모아', null)).toBe('웹')
    expect(normalizeChannel(null, null)).toBe('웹')
    expect(normalizeChannel('  ', '')).toBe('웹')
  })

  it('reads hosts from full links and bare domains', () => {
    expect(linkHost('https://www.instagram.com/p/x')).toBe('www.instagram.com')
    expect(linkHost('www.instagram.com/p/x')).toBe('www.instagram.com')
    expect(linkHost(null)).toBe('')
  })

  it('exposes the four channel chips', () => {
    expect(CHANNEL_CHIPS.map((c) => c.label)).toEqual(['전체', '인스타', '유튜브', '폼', '웹'])
  })

  it('builds server filters for each group and excludes every positive pattern for 웹', () => {
    const insta = channelFilterConditions('인스타')
    expect(insta).toContainEqual({ column: 'link', pattern: 'instagram.com' })
    expect(insta).toContainEqual({ column: 'channel', pattern: '인스타' })
    const web = channelFilterConditions('웹')
    expect(web).toEqual([
      ...channelFilterConditions('인스타'),
      ...channelFilterConditions('유튜브'),
      ...channelFilterConditions('폼'),
    ])
    expect(web.length).toBeGreaterThanOrEqual(9)

    const instaQuery = buildEntriesQueryString(buildEntriesPlan(query({ channel: '인스타' })))
    expect(decodeURIComponent(instaQuery)).toContain('link.ilike.*instagram.com*')
    const webQuery = decodeURIComponent(
      buildEntriesQueryString(buildEntriesPlan(query({ channel: '웹' }))),
    )
    expect(webQuery).toContain('link.is.null,link.not.ilike.*instagram.com*')
    expect(webQuery).toContain('channel.is.null,channel.not.ilike.*')
  })
})

describe('entries account filter', () => {
  it('lists the known account values and 미지정', () => {
    expect(ACCOUNT_CHIPS[0]).toEqual({ value: '', label: '전체' })
    expect(ACCOUNT_CHIPS).toContainEqual({ value: NO_ACCOUNT, label: '미지정' })
    expect(ACCOUNT_CHIPS.length).toBe(13)
  })

  it('turns 미지정 into a NULL-or-empty server filter', () => {
    const plan = buildEntriesPlan(query({ account: NO_ACCOUNT }))
    expect(plan.account).toBe('none')
    const url = decodeURIComponent(buildEntriesQueryString(plan))
    expect(url).toContain('or=(account.is.null,account.eq.)')
    const value = decodeURIComponent(buildEntriesQueryString(buildEntriesPlan(query({ account: '@fixture' }))))
    expect(value).toContain('account=eq.@fixture')
  })
})

describe('entries sorting and NULL handling', () => {
  it('sorts deadline soonest first with NULLs last', () => {
    const plan = buildEntriesPlan(query({ sort: 'deadline' }))
    expect(plan.order).toEqual({ column: 'deadline', ascending: true, nullsLast: true })
    expect(orderParam(plan.order)).toBe('deadline.asc.nullslast')
    expect(buildEntriesQueryString(plan)).toContain('order=deadline.asc.nullslast')
  })

  it('sorts recent by created_at desc (the book has no updated_at)', () => {
    const plan = buildEntriesPlan(query({ sort: 'recent' }))
    expect(plan.order).toEqual({ column: 'created_at', ascending: false, nullsLast: false })
    expect(orderParam(plan.order)).toBe('created_at.desc')
    expect(buildEntriesQueryString(plan)).toContain('order=created_at.desc')
  })
})

describe('entries pagination range math', () => {
  it('returns a 30-item server range for the page', () => {
    expect(PAGE_SIZE).toBeGreaterThanOrEqual(30)
    expect(PAGE_SIZE).toBeLessThanOrEqual(50)
    expect(pageRange(1, 30)).toEqual({ from: 0, to: 29 })
    expect(pageRange(3, 30)).toEqual({ from: 60, to: 89 })
    expect(pageRange(0, 30)).toEqual({ from: 0, to: 29 })
  })

  it('clamps the page size and counts pages', () => {
    expect(clampPageSize(100)).toBe(50)
    expect(clampPageSize(0)).toBe(1)
    expect(pageCount(12167, 30)).toBe(406)
    expect(pageCount(0, 30)).toBe(1)
    expect(pageCount(30, 30)).toBe(1)
    expect(pageCount(31, 30)).toBe(2)
  })

  it('asks the server for only the requested page', () => {
    const plan = buildEntriesPlan(query({ page: 3, pageSize: 30 }))
    expect(plan.range).toEqual({ from: 60, to: 89, offset: 60, limit: 30 })
    const url = buildEntriesQueryString(plan)
    expect(url).toContain('limit=30')
    expect(url).toContain('offset=60')
  })

  it('never asks for columns the table does not have', () => {
    const url = decodeURIComponent(buildEntriesQueryString(buildEntriesPlan(query())))
    const select = url.split('&')[0]
    expect(select).toBe(`select=${ENTRY_COLUMNS}`)
    expect(select).not.toContain('updated_at')
    expect(select.split(',').map((part) => part.replace('select=', ''))).not.toContain('prize')
    expect(select).toContain('prize_value')
    expect(select).toContain('result_date')
  })
})

describe('entries search and display helpers', () => {
  it('debounced search terms become an ilike across title, benefit, account and channel', () => {
    const url = decodeURIComponent(
      buildEntriesQueryString(buildEntriesPlan(query({ search: ' 합성 경품 ' }))),
    )
    expect(url).toContain(
      '(title.ilike.*합성 경품*,benefit.ilike.*합성 경품*,account.ilike.*합성 경품*,channel.ilike.*합성 경품*)',
    )
  })

  it('encodes spaces as %20 and strips characters that would add query syntax', () => {
    expect(sanitizeSearchTerm('  a,b  ')).toBe('a b')
    const plan = buildEntriesPlan(query({ search: ' a,b(c)%*\\d ' }))
    expect(plan.search).toBe('a b c d')
    const raw = buildEntriesQueryString(plan)
    expect(raw).toContain('a%20b%20c%20d')
    expect(raw).not.toContain('+')
  })

  it('formats dates and falls back to — or 미정 for missing values', () => {
    expect(formatEntryDate('2026-12-31T23:59:00+09:00')).toBe('2026.12.31')
    expect(formatEntryDate('2026-01-02')).toBe('2026.01.02')
    expect(formatEntryDate(null)).toBeNull()
    expect(formatEntryDate('  ')).toBeNull()
  })

  it('uses benefit first and prize_value as the fallback', () => {
    expect(entryBenefit({ benefit: ' 합성 경품 ', prize_value: 1000 })).toBe('합성 경품')
    expect(entryBenefit({ benefit: '', prize_value: 5000 })).toBe('5000')
    expect(entryBenefit({ benefit: null, prize_value: null })).toBe('')
  })

  it('only allows http(s) source links', () => {
    expect(safeHttpUrl('https://example.com/event')).toBe('https://example.com/event')
    expect(safeHttpUrl('example.com/event')).toBe('https://example.com/event')
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull()
    expect(safeHttpUrl('ftp://example.com/x')).toBeNull()
    expect(safeHttpUrl('')).toBeNull()
    expect(safeHttpUrl(null)).toBeNull()
  })

  it('reads the total from the Content-Range header', () => {
    expect(parseEntriesTotal('0-29/12167')).toBe(12167)
    expect(parseEntriesTotal('*/12167')).toBe(12167)
    expect(parseEntriesTotal('0-29/*')).toBeNull()
    expect(parseEntriesTotal(null)).toBeNull()
  })
})

describe('entries menu entry (NAV_ITEMS stays 15)', () => {
  it('adds /entries to TOOL_ITEMS with the tool group and keeps the 15 admin menus', () => {
    expect(NAV_ITEMS).toHaveLength(15)
    const item = TOOL_ITEMS.find((entry) => entry.path === '/entries')
    expect(item).toEqual({
      path: '/entries',
      label: '응모 리스트',
      hint: '응모·당첨 현황',
      group: '도구',
      adminMenu: false,
    })
    expect(menuByPath('/entries')?.label).toBe('응모 리스트')
    expect(menuIcon('/entries')).not.toBe(menuIcon('/__missing__'))
  })
})

describe('/entries styles — 320px card, 44px target, wide grid', () => {
  const css = readFileSync(join(process.cwd(), 'src/styles/global.css'), 'utf8')
  const tokens = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf8')

  it('uses a single column card list on a phone and a multi-column grid on a wide screen', () => {
    expect(css).toMatch(/\.entries-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s)
    expect(css).toMatch(/@media \(min-width: 720px\)\s*\{\s*\.entries-grid\s*\{[^}]*repeat\(auto-fill/s)
    expect(css).not.toMatch(/\.entries-grid[^@]*display:\s*table/s)
  })

  it('makes the link button and filter chips at least the 44px touch target', () => {
    expect(tokens).toMatch(/--tap:\s*44px/)
    expect(css).toMatch(/\.entry-link\s*\{[^}]*min-height:\s*var\(--tap\)/s)
    expect(css).toMatch(/\.entries-filter \.filter-chip\s*\{[^}]*min-height:\s*var\(--tap\)/s)
    expect(css).toMatch(/\.entries-summary-tile\s*\{[^}]*min-height:\s*var\(--tap\)/s)
  })

  it('keeps long titles inside the card', () => {
    expect(css).toMatch(/\.entry-title\s*\{[^}]*overflow-wrap:\s*anywhere/s)
    expect(css).toMatch(/\.entry-card\s*\{[^}]*min-width:\s*0/s)
  })
})
