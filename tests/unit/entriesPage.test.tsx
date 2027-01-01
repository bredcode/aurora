/**
 * UNIT / MOCK — the `/entries` screen against a fake read-only endpoint.
 *
 * Every row here is synthetic: no real entry titles, accounts, links or people
 * from the book appear in this file or its fixtures. The fake endpoint records
 * each request so the tests can prove what the page asked the server for
 * (columns, filters, order, range) without a database.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { EntriesEnv } from '../../src/lib/entriesEnv'
import { EntriesPage } from '../../src/features/entries/EntriesPage'
import {
  ENTRY_COLUMNS,
  SUMMARY_KEYS,
  type EntryRow,
  type SummaryKey,
} from '../../src/features/entries/entriesModel'

const FIXTURE_ENV: EntriesEnv = {
  supabaseUrl: 'https://entries-project-fixture.supabase.co',
  publishableKey: 'sb_publishable_fixture_for_tests_only',
  configured: true,
  issue: null,
}

const FIXTURE_ROWS: EntryRow[] = [
  {
    id: 1,
    created_at: '2026-12-01T00:00:00Z',
    title: '합성 응모 하나',
    category: '테스트',
    deadline: '2026-12-31',
    benefit: '합성 경품 A',
    link: 'https://example.com/event/1',
    joined: '예',
    result: '대기',
    note: null,
    owner: '합성담당',
    channel: '합성채널',
    status: '대기',
    result_date: null,
    dedupe_key: 'fixture-key-1',
    locked_until: null,
    login_type: null,
    review_channel: null,
    review_deadline: null,
    account: '테스트계정',
    source: 'fixture',
    prize_value: 1000,
    form_key: null,
  },
  {
    id: 2,
    created_at: '2026-12-02T00:00:00Z',
    title: '합성 응모 둘',
    category: '테스트',
    deadline: null,
    benefit: '',
    link: null,
    joined: null,
    result: '당첨',
    note: null,
    owner: null,
    channel: '인스타',
    status: '완료',
    result_date: '2026-12-20',
    dedupe_key: 'fixture-key-2',
    locked_until: null,
    login_type: null,
    review_channel: null,
    review_deadline: null,
    account: null,
    source: 'fixture',
    prize_value: 5000,
    form_key: null,
  },
]

const FIXTURE_COUNTS: Record<SummaryKey, number> = {
  전체: 12167,
  대기: 4219,
  완료: 871,
  보류: 2599,
  제외: 4478,
  당첨: 19,
}

interface RecordedCall {
  url: URL
  method: string
  headers: Record<string, string>
}

function responseLike(init: {
  ok: boolean
  status: number
  header?: Record<string, string>
  body?: unknown
}): Response {
  const headers = new Headers(init.header ?? {})
  return {
    ok: init.ok,
    status: init.status,
    headers,
    json: async () => init.body,
  } as unknown as Response
}

function setupFetch(options: {
  rows?: EntryRow[]
  total?: number
  counts?: Partial<Record<SummaryKey, number>>
  failGet?: boolean
} = {}) {
  const rows = options.rows ?? FIXTURE_ROWS
  const total = options.total ?? 95
  const counts = { ...FIXTURE_COUNTS, ...(options.counts ?? {}) }
  const calls: RecordedCall[] = []

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = (init?.headers ?? {}) as Record<string, string>
    calls.push({ url, method, headers })

    if (method === 'HEAD') {
      const result = url.searchParams.get('result')
      const status = url.searchParams.get('status')
      let key: SummaryKey = '전체'
      if (result === 'eq.당첨') key = '당첨'
      else if (status?.startsWith('eq.')) key = status.slice(3) as SummaryKey
      return responseLike({
        ok: true,
        status: 200,
        header: { 'Content-Range': `*/${counts[key]}` },
      })
    }

    if (options.failGet) {
      return responseLike({ ok: false, status: 500, body: { message: 'fixture failure' } })
    }
    const last = rows.length > 0 ? rows.length - 1 : 0
    return responseLike({
      ok: true,
      status: 200,
      header: { 'Content-Range': `0-${last}/${total}` },
      body: rows,
    })
  })

  const getCalls = () => calls.filter((call) => call.method === 'GET')
  const headCalls = () => calls.filter((call) => call.method === 'HEAD')
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, getCalls, headCalls }
}

function renderPage(fetchImpl: typeof fetch, env: EntriesEnv = FIXTURE_ENV) {
  return render(<EntriesPage env={env} fetchImpl={fetchImpl} />)
}

describe('/entries page — mobile-first card list', () => {
  it('shows server summary counts and one card per row with every required fact', async () => {
    const { fetchImpl } = setupFetch()
    renderPage(fetchImpl)

    expect(await screen.findByText('합성 응모 하나')).toBeInTheDocument()
    const summary = screen.getByRole('region', { name: '응모 요약' })
    await waitFor(() => {
      expect(within(summary).getByRole('button', { name: '전체 12,167건' })).toBeInTheDocument()
    })
    expect(within(summary).getByRole('button', { name: '대기 4,219건' })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: '완료 871건' })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: '보류 2,599건' })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: '제외 4,478건' })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: '당첨 19건' })).toBeInTheDocument()

    const cards = screen.getAllByTestId('entry-card')
    expect(cards).toHaveLength(2)
    expect(document.querySelector('table')).toBeNull()

    const first = within(cards[0])
    expect(first.getByText('합성 응모 하나')).toBeInTheDocument()
    expect(first.getByText('합성 경품 A')).toBeInTheDocument()
    expect(first.getByText('대기')).toBeInTheDocument()
    expect(first.getByText('테스트계정')).toBeInTheDocument()
    expect(first.getByText('2026.12.31')).toBeInTheDocument()
    expect(first.getByText('미정')).toBeInTheDocument()

    const link = first.getByRole('link', { name: '원문 열기' })
    expect(link).toHaveAttribute('href', 'https://example.com/event/1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveClass('entry-link')

    const second = within(cards[1])
    expect(second.getByText('합성 응모 둘')).toBeInTheDocument()
    expect(second.getByText('완료')).toBeInTheDocument()
    expect(second.getByText('당첨')).toBeInTheDocument()
    expect(second.getByText('미지정')).toBeInTheDocument()
    expect(second.getByText('5000')).toBeInTheDocument()
    expect(second.getByText('—')).toBeInTheDocument()
    expect(second.getByText('2026.12.20')).toBeInTheDocument()
    const disabled = second.getByRole('button', { name: '링크 없음' })
    expect(disabled).toBeDisabled()
    expect(second.queryByRole('link')).toBeNull()
  })

  it('asks the server for one page of exact columns, read-only, with the publishable key only', async () => {
    const { fetchImpl, calls, getCalls, headCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    await waitFor(() => expect(headCalls()).toHaveLength(SUMMARY_KEYS.length))
    expect(getCalls()).toHaveLength(1)
    expect(calls.every((call) => call.method === 'GET' || call.method === 'HEAD')).toBe(true)

    const url = getCalls()[0].url
    expect(url.pathname).toBe('/rest/v1/entries')
    expect(url.searchParams.get('select')).toBe(ENTRY_COLUMNS)
    expect(url.searchParams.get('select')).not.toContain('updated_at')
    expect(url.searchParams.get('order')).toBe('deadline.asc.nullslast')
    expect(url.searchParams.get('limit')).toBe('30')
    expect(url.searchParams.get('offset')).toBe('0')

    for (const call of calls) {
      expect(call.headers.apikey).toBe(FIXTURE_ENV.publishableKey)
      expect(call.headers.Authorization).toBeUndefined()
      expect(call.method).not.toBe('POST')
    }
    expect(getCalls()[0].headers.Prefer).toBe('count=exact')
    expect(headCalls()[0].headers.Prefer).toBe('count=exact')
  })
})

describe('/entries page — filters, search, sort and paging', () => {
  it('maps the 당첨 chip to result=eq.당첨 and back to status for 대기', async () => {
    const user = userEvent.setup()
    const { fetchImpl, getCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    const statusGroup = screen.getByRole('group', { name: '응모 상태' })
    await user.click(within(statusGroup).getByRole('button', { name: '당첨' }))
    await waitFor(() => expect(getCalls()).toHaveLength(2))
    expect(getCalls()[1].url.searchParams.get('result')).toBe('eq.당첨')
    expect(getCalls()[1].url.searchParams.get('status')).toBeNull()
    expect(getCalls()[1].url.searchParams.get('offset')).toBe('0')

    await user.click(within(statusGroup).getByRole('button', { name: '대기' }))
    await waitFor(() => expect(getCalls()).toHaveLength(3))
    expect(getCalls()[2].url.searchParams.get('status')).toBe('eq.대기')
    expect(getCalls()[2].url.searchParams.get('result')).toBeNull()
  })

  it('filters by account, including 미지정 for NULL or blank accounts', async () => {
    const user = userEvent.setup()
    const { fetchImpl, getCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    const accountGroup = screen.getByRole('group', { name: '응모 계정' })
    await user.click(within(accountGroup).getByRole('button', { name: '미지정' }))
    await waitFor(() => expect(getCalls()).toHaveLength(2))
    expect(getCalls()[1].url.searchParams.getAll('or')).toContain('(account.is.null,account.eq.)')

    await user.click(within(accountGroup).getByRole('button', { name: '@code_kkw' }))
    await waitFor(() => expect(getCalls()).toHaveLength(3))
    expect(getCalls()[2].url.searchParams.get('account')).toBe('eq.@code_kkw')
  })

  it('filters by the four normalized channel groups on the server', async () => {
    const user = userEvent.setup()
    const { fetchImpl, getCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    const channelGroup = screen.getByRole('group', { name: '응모 채널' })
    await user.click(within(channelGroup).getByRole('button', { name: '인스타' }))
    await waitFor(() => expect(getCalls()).toHaveLength(2))
    expect(decodeURIComponent(getCalls()[1].url.searchParams.getAll('or').join(' '))).toContain(
      'link.ilike.*instagram.com*',
    )

    await user.click(within(channelGroup).getByRole('button', { name: '웹' }))
    await waitFor(() => expect(getCalls()).toHaveLength(3))
    const webOrs = decodeURIComponent(getCalls()[2].url.searchParams.getAll('or').join(' '))
    expect(webOrs).toContain('link.is.null,link.not.ilike.*instagram.com*')
    expect(webOrs).toContain('channel.is.null,channel.not.ilike.*')
  })

  it('switches the sort to created_at desc and returns to page one', async () => {
    const user = userEvent.setup()
    const { fetchImpl, getCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    await user.click(screen.getByRole('button', { name: '다음' }))
    await waitFor(() => expect(getCalls()).toHaveLength(2))
    expect(getCalls()[1].url.searchParams.get('offset')).toBe('30')

    await user.selectOptions(screen.getByLabelText('정렬'), 'recent')
    await waitFor(() => expect(getCalls()).toHaveLength(3))
    expect(getCalls()[2].url.searchParams.get('order')).toBe('created_at.desc')
    expect(getCalls()[2].url.searchParams.get('offset')).toBe('0')
  })

  it('debounces the search bar and sends one server-side ilike query', async () => {
    const { fetchImpl, getCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    const input = screen.getByLabelText('응모 검색')
    fireEvent.change(input, { target: { value: '경' } })
    fireEvent.change(input, { target: { value: '경품' } })
    expect(getCalls()).toHaveLength(1)

    await waitFor(() => expect(getCalls()).toHaveLength(2), { timeout: 2000 })
    const ors = decodeURIComponent(getCalls()[1].url.searchParams.getAll('or').join(' '))
    expect(ors).toContain('title.ilike.*경품*')
    expect(ors).toContain('benefit.ilike.*경품*')
    expect(ors).toContain('account.ilike.*경품*')
    expect(ors).toContain('channel.ilike.*경품*')
    expect(getCalls()[1].url.searchParams.get('offset')).toBe('0')
  })

  it('pages through the server-side range 30 at a time', async () => {
    const user = userEvent.setup()
    const { fetchImpl, getCalls } = setupFetch()
    renderPage(fetchImpl)
    await screen.findByText('합성 응모 하나')

    expect(screen.getByText(/1 \/ 4 페이지/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다음' }))
    await waitFor(() => expect(getCalls()).toHaveLength(2))
    expect(getCalls()[1].url.searchParams.get('offset')).toBe('30')
    expect(getCalls()[1].url.searchParams.get('limit')).toBe('30')
    expect(await screen.findByText(/2 \/ 4 페이지/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '이전' }))
    await waitFor(() => expect(getCalls()).toHaveLength(3))
    expect(getCalls()[2].url.searchParams.get('offset')).toBe('0')
  })

  it('shows an empty state when the server returns no rows', async () => {
    const { fetchImpl } = setupFetch({ rows: [], total: 0 })
    renderPage(fetchImpl)
    expect(await screen.findByText('조건에 맞는 응모가 없습니다.')).toBeInTheDocument()
    expect(screen.queryByTestId('entry-card')).toBeNull()
  })
})

describe('/entries page — configuration and failures', () => {
  it('explains the missing entries env and makes no request', () => {
    const { fetchImpl, calls } = setupFetch()
    renderPage(fetchImpl, { supabaseUrl: null, publishableKey: null, configured: false, issue: 'missing' })
    expect(screen.getByText(/VITE_ENTRIES_SUPABASE_URL/)).toBeInTheDocument()
    expect(calls).toHaveLength(0)
  })

  it('shows the server error code and retries on request', async () => {
    const user = userEvent.setup()
    const { fetchImpl, getCalls } = setupFetch({ failGet: true })
    renderPage(fetchImpl)

    expect(await screen.findByText(/HTTP 500/)).toBeInTheDocument()
    expect(screen.getByText('오류 코드 HTTP_500')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(getCalls()).toHaveLength(2))
  })
})
