import { useEffect, useMemo, useState } from 'react'
import { resolveEntriesEnv, ENTRIES_ENV_ISSUE_MESSAGE, type EntriesEnv } from '../../lib/entriesEnv'
import { Empty, FilterChips, Loading, PageHeader, Pager } from '../admin/ui'
import {
  entriesConfigFromEnv,
  fetchEntriesPage,
  fetchEntryCounts,
  type EntriesFailure,
  type EntryCounts,
} from './entriesApi'
import {
  ACCOUNT_CHIPS,
  CHANNEL_CHIPS,
  DEFAULT_QUERY,
  PAGE_SIZE,
  SORT_OPTIONS,
  STATUS_CHIPS,
  SUMMARY_KEYS,
  entryBenefit,
  entryStatusTone,
  formatEntryDate,
  isWin,
  normalizeChannel,
  pageCount,
  safeHttpUrl,
  type EntryQuery,
  type EntryRow,
  type SortKey,
  type StatusFilter,
} from './entriesModel'

const SEARCH_DEBOUNCE_MS = 300

export interface EntriesPageProps {
  /** Tests pass a fixture environment instead of `import.meta.env`. */
  env?: EntriesEnv
  /** Tests pass a fake fetch; the app uses the global fetch. */
  fetchImpl?: typeof fetch
}

/**
 * One entry as a card. The same markup is a single column on a phone and a
 * 2–3 column grid on a wide screen, so the filters, search, sort and page stay
 * exactly where they are when the window grows.
 */
export function EntryCard({ entry }: { entry: EntryRow }) {
  const status = (entry.status ?? '').trim() || '—'
  const account = (entry.account ?? '').trim() || '미지정'
  const benefit = entryBenefit(entry)
  const deadline = formatEntryDate(entry.deadline)
  const resultDate = formatEntryDate(entry.result_date)
  const channel = normalizeChannel(entry.channel, entry.link)
  const link = safeHttpUrl(entry.link)
  const title = (entry.title ?? '').trim() || '(제목 없음)'

  return (
    <li className="entry-card" data-testid="entry-card">
      <div className="entry-card-head">
        <h3 className="entry-title">{title}</h3>
        <div className="entry-badges">
          <span className={`badge ${entryStatusTone(status)}`}>{status}</span>
          {isWin(entry) ? <span className="badge badge--win">당첨</span> : null}
        </div>
      </div>
      <p className="entry-benefit">
        <span className="entry-label">경품</span>
        <span className="entry-benefit-text">{benefit || '—'}</span>
      </p>
      <dl className="entry-facts">
        <div>
          <dt>계정</dt>
          <dd>{account}</dd>
        </div>
        <div>
          <dt>채널</dt>
          <dd>{channel}</dd>
        </div>
        <div>
          <dt>마감</dt>
          <dd>{deadline ?? '—'}</dd>
        </div>
        <div>
          <dt>발표</dt>
          <dd>{resultDate ?? '미정'}</dd>
        </div>
      </dl>
      {link ? (
        <a className="btn btn--primary btn--block entry-link" href={link} target="_blank" rel="noopener noreferrer">
          원문 열기
        </a>
      ) : (
        <button type="button" className="btn btn--block entry-link" disabled>
          링크 없음
        </button>
      )}
    </li>
  )
}

/**
 * `/entries` — the read-only entries book, built phone first.
 *
 * Summary numbers are exact server counts, the list is fetched one page at a
 * time with the filters, search and sort applied on the server, and the rows
 * are cards that become a grid on a wide screen. The external table is only
 * ever read (SELECT).
 */
export function EntriesPage({ env: envProp, fetchImpl = fetch }: EntriesPageProps) {
  const [env] = useState<EntriesEnv>(() => envProp ?? resolveEntriesEnv())
  const config = useMemo(() => entriesConfigFromEnv(env), [env])

  const [query, setQuery] = useState<EntryQuery>(DEFAULT_QUERY)
  const [searchInput, setSearchInput] = useState('')
  const [rows, setRows] = useState<EntryRow[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<EntriesFailure | null>(null)
  const [counts, setCounts] = useState<EntryCounts | null>(null)
  const [countsError, setCountsError] = useState<EntriesFailure | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  // Debounced search: typing stays instant, the server is asked once the pause ends.
  useEffect(() => {
    const handle = setTimeout(() => {
      setQuery((current) =>
        current.search === searchInput ? current : { ...current, search: searchInput, page: 1 },
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(handle)
  }, [searchInput])

  useEffect(() => {
    if (!config) return
    let active = true
    setLoading(true)
    setError(null)
    void fetchEntriesPage(config, query, fetchImpl)
      .then((answer) => {
        if (!active) return
        if (answer.ok) {
          setRows(answer.rows)
          setTotal(answer.total)
        } else {
          setError(answer)
          setRows([])
          setTotal(null)
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [config, query, fetchImpl, reloadNonce])

  useEffect(() => {
    if (!config) return
    let active = true
    setCountsError(null)
    void fetchEntryCounts(config, fetchImpl).then((answer) => {
      if (!active) return
      if (answer.ok) setCounts(answer.counts)
      else setCountsError(answer)
    })
    return () => {
      active = false
    }
  }, [config, fetchImpl, reloadNonce])

  const applyFilter = (patch: Partial<EntryQuery>) => {
    setQuery((current) => ({ ...current, ...patch, page: 1 }))
  }

  const pages = pageCount(total ?? 0, PAGE_SIZE)
  const offset = (query.page - 1) * PAGE_SIZE
  const nextOffset = total !== null && offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null

  if (!config) {
    return (
      <>
        <PageHeader title="응모 리스트" />
        <div className="notice notice--warn" role="alert">
          {ENTRIES_ENV_ISSUE_MESSAGE[env.issue ?? 'missing']}
        </div>
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="응모 리스트"
        lead="응모와 당첨 현황을 한눈에 봅니다. 상태·계정·채널로 좁히고, 최신 내용을 서버에서 바로 읽습니다."
        actions={
          <button type="button" className="btn" onClick={() => setReloadNonce((n) => n + 1)} disabled={loading}>
            {loading ? '불러오는 중…' : '새로고침'}
          </button>
        }
      />

      <section className="entries-summary" aria-label="응모 요약">
        {SUMMARY_KEYS.map((key) => {
          const active = query.status === key
          return (
            <button
              key={key}
              type="button"
              className={`entries-summary-tile${active ? ' entries-summary-tile--on' : ''}`}
              aria-pressed={active}
              aria-label={`${key} ${counts ? counts[key].toLocaleString('ko-KR') : '불러오는 중'}건`}
              onClick={() => applyFilter({ status: key as StatusFilter })}
            >
              <span className="entries-summary-label">{key}</span>
              <span className="entries-summary-value">
                {counts ? counts[key].toLocaleString('ko-KR') : '—'}
              </span>
            </button>
          )
        })}
      </section>
      {countsError ? (
        <div className="notice notice--warn" role="alert">
          {countsError.message}
        </div>
      ) : null}

      <section className="card entries-controls" aria-label="찾기와 필터">
        <div className="field entries-search">
          <label className="label visually-hidden" htmlFor="entries-search">
            응모 검색
          </label>
          <input
            id="entries-search"
            className="input"
            type="search"
            value={searchInput}
            placeholder="제목·경품·계정·채널 검색"
            autoComplete="off"
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </div>

        <div className="field entries-sort">
          <label className="label" htmlFor="entries-sort">
            정렬
          </label>
          <select
            id="entries-sort"
            className="select"
            value={query.sort}
            onChange={(event) => applyFilter({ sort: event.target.value as SortKey })}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="entries-filter">
          <span className="label">상태</span>
          <FilterChips
            label="응모 상태"
            options={STATUS_CHIPS}
            value={query.status}
            onChange={(next) => applyFilter({ status: next as StatusFilter })}
          />
        </div>
        <div className="entries-filter">
          <span className="label">계정</span>
          <FilterChips
            label="응모 계정"
            options={ACCOUNT_CHIPS}
            value={query.account}
            onChange={(next) => applyFilter({ account: next })}
          />
        </div>
        <div className="entries-filter">
          <span className="label">채널</span>
          <FilterChips
            label="응모 채널"
            options={CHANNEL_CHIPS}
            value={query.channel}
            onChange={(next) => applyFilter({ channel: next as EntryQuery['channel'] })}
          />
        </div>

        <p className="muted entries-count" role="status" aria-live="polite">
          {total === null
            ? '응모를 불러오는 중…'
            : `조건에 맞는 응모 ${total.toLocaleString('ko-KR')}건 · ${query.page} / ${pages} 페이지`}
        </p>
      </section>

      {error ? (
        <div className="notice notice--warn" role="alert">
          <p>{error.message}</p>
          <p className="subtle-note">오류 코드 {error.code}</p>
          <button type="button" className="btn" onClick={() => setReloadNonce((n) => n + 1)}>
            다시 시도
          </button>
        </div>
      ) : null}

      {loading && rows.length === 0 ? <Loading label="응모 목록을 불러오는 중…" /> : null}
      {!loading && !error && rows.length === 0 ? <Empty>조건에 맞는 응모가 없습니다.</Empty> : null}

      {rows.length > 0 ? (
        <ul className="entries-grid" aria-label="응모 목록">
          {rows.map((entry) => (
            <EntryCard key={String(entry.id)} entry={entry} />
          ))}
        </ul>
      ) : null}

      {loading && rows.length > 0 ? (
        <p className="muted" role="status">
          불러오는 중…
        </p>
      ) : null}

      {total !== null && rows.length > 0 ? (
        <Pager
          total={total}
          offset={offset}
          limit={PAGE_SIZE}
          nextOffset={nextOffset}
          onOffset={(next) => setQuery((current) => ({ ...current, page: Math.floor(next / PAGE_SIZE) + 1 }))}
        />
      ) : null}
    </>
  )
}
