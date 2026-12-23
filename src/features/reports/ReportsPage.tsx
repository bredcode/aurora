import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { auroraApi, type ReportDetailData, type ReportSummary } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { downloadText, toMarkdown } from '../admin/export'
import { formatAgo, readableSummary, reportKindLabel, reportStatusLabel, verificationLevelLabel, withoutTitle } from '../admin/labels'
import { ResultView } from '../admin/ResultView'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  FilterChips,
  Loading,
  PageHeader,
  Pager,
  TechnicalDetails,
} from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'

/** Results first: chat messages are reports too and used to bury them (A45). */
const KIND_CHIPS = [
  { value: 'result', label: '결과' },
  { value: 'verification', label: '검증' },
  { value: 'correction', label: '정정' },
  { value: 'message', label: '메시지' },
  { value: '', label: '전체' },
]

const OTHER_KINDS = ['checkpoint_summary', 'rebuttal', 'briefing', 'finding', 'notification', 'evaluation']
const STATUSES = ['draft', 'submitted', 'verified', 'disputed', 'superseded', 'archived']
const LIMIT = 20

/**
 * `/reports` — original, summary, source, verification level, period filter and
 * export (§12.1).
 *
 * The list is bounded; the full body and evidence only arrive when one report is
 * opened. Export writes exactly what the server returned: a local Markdown or JSON
 * copy, not a re-summary.
 */
export function ReportsPage() {
  const operator = useOperator()
  const [params, setParams] = useSearchParams()
  const kind = params.get('kind') ?? 'result'
  const status = params.get('status') ?? ''
  const query = params.get('q') ?? ''
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const page = Number(params.get('page') ?? '0') || 0
  const [draftQuery, setDraftQuery] = useState(query)
  const selection = useDetailSelection()
  const selected = selection.selectedId

  const patch = (next: Record<string, string>) => {
    const merged = new URLSearchParams(params)
    merged.delete('page')
    for (const [key, value] of Object.entries(next)) {
      if (value === '' && key !== 'kind') merged.delete(key)
      else merged.set(key, value)
    }
    setParams(merged, { replace: true })
  }

  const list = useEnvelope(
    operator.client,
    `reports:${kind}:${status}:${query}:${from}:${to}:${page}`,
    () =>
      auroraApi.listReports(operator.client!, {
        kind: kind || null,
        status: status || null,
        query: query || null,
        from: from ? new Date(`${from}T00:00:00`).toISOString() : null,
        to: to ? new Date(`${to}T23:59:59`).toISOString() : null,
        limit: LIMIT,
        offset: page * LIMIT,
      }),
    { enabled: operator.canReadOperations },
  )

  const detail = useEnvelope(
    operator.client,
    `report:${selected ?? 'none'}`,
    () => auroraApi.getReport(operator.client!, selected!),
    { enabled: operator.canReadOperations && Boolean(selected) },
  )

  // `useEnvelope` keeps the previous answer while the next request runs, so a
  // detail is only usable when it belongs to the report that is selected now.
  const detailData = detail.data && detail.data.report.id === selected ? detail.data : null
  const active: ReportSummary | null = selected
    ? (detailData?.report ?? list.data?.reports.find((report) => report.id === selected) ?? null)
    : null
  const narrowed = Boolean(status || query || from || to || (kind && OTHER_KINDS.includes(kind)))

  return (
    <>
      <PageHeader title="보고서" lead="AI가 낸 결과와 검증 기록의 원문입니다. 누르면 본문·출처를 읽고 내려받을 수 있습니다." />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={list.error} onRetry={list.reload} />

        <FilterChips label="보고서 종류" options={KIND_CHIPS} value={kind} onChange={(next) => patch({ kind: next })} />

        <form
          className="search-row"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            patch({ q: draftQuery.trim() })
          }}
        >
          <label className="visually-hidden" htmlFor="report-query">
            검색
          </label>
          <input
            id="report-query"
            className="input"
            type="search"
            enterKeyHint="search"
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.target.value)}
            placeholder="요약·본문에서 찾기"
          />
          <button type="submit" className="btn">
            찾기
          </button>
        </form>

        <details className="details" open={narrowed || undefined}>
          <summary>기간·상태로 좁히기{narrowed ? ' · 적용 중' : ''}</summary>
          <div className="filter-row">
            <div className="field">
              <label className="label" htmlFor="report-from">
                시작일
              </label>
              <input id="report-from" className="input" type="date" value={from} onChange={(event) => patch({ from: event.target.value })} />
            </div>
            <div className="field">
              <label className="label" htmlFor="report-to">
                종료일
              </label>
              <input id="report-to" className="input" type="date" value={to} onChange={(event) => patch({ to: event.target.value })} />
            </div>
            <div className="field">
              <label className="label" htmlFor="report-status">
                상태
              </label>
              <select id="report-status" className="select" value={status} onChange={(event) => patch({ status: event.target.value })}>
                <option value="">전체</option>
                {STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {reportStatusLabel(value)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="report-kind">
                종류
              </label>
              <select id="report-kind" className="select" value={kind} onChange={(event) => patch({ kind: event.target.value })}>
                {[...KIND_CHIPS.map((chip) => chip.value), ...OTHER_KINDS].map((value) => (
                  <option key={value || 'all'} value={value}>
                    {value ? reportKindLabel(value) : '전체'}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </details>

        {list.loading && !list.data ? <Loading /> : null}

        {list.data ? (
          <section className="card" aria-labelledby="report-list-title">
            <h2 id="report-list-title" className="card-title">
              {list.data.total}건
            </h2>
            {list.data.reports.length === 0 ? (
              <Empty>조건에 맞는 보고서가 없습니다.</Empty>
            ) : (
              <CompactList label="보고서 목록">
                {list.data.reports.map((report) => (
                  <CompactRow
                    key={report.id}
                    title={report.task && report.kind === 'result' ? report.task.title : readableSummary(report.summary)}
                    note={report.task && report.kind === 'result' ? withoutTitle(report.summary, report.task.title) : undefined}
                    status={
                      report.status === 'verified'
                        ? { label: '검증됨', tone: 'badge--ok' }
                        : kind === 'result' && report.status === 'submitted'
                          ? null
                          : { label: kind ? reportStatusLabel(report.status) : reportKindLabel(report.kind), tone: 'badge--muted' }
                    }
                    meta={[report.authorName ?? '작성자 알 수 없음', formatAgo(report.createdAt)]}
                    open={selected === report.id}
                    onOpen={selection.openFrom(report.id)}
                  />
                ))}
              </CompactList>
            )}
            <Pager
              total={list.data.total}
              offset={page * LIMIT}
              limit={LIMIT}
              nextOffset={list.data.nextOffset}
              onOffset={(next) => {
                const merged = new URLSearchParams(params)
                merged.set('page', String(Math.floor(next / LIMIT)))
                setParams(merged)
              }}
            />
          </section>
        ) : null}

        {selected ? (
          <DetailSheet
            eyebrow={active ? reportKindLabel(active.kind) : '보고서'}
            title={active ? (active.task?.title ?? readableSummary(active.summary)) : '보고서'}
            meta={active ? `${active.authorName ?? '작성자 알 수 없음'} · ${formatTime(active.createdAt)}` : undefined}
            badge={
              active ? (
                <Badge tone={active.status === 'verified' ? 'badge--ok' : 'badge--muted'}>{reportStatusLabel(active.status)}</Badge>
              ) : undefined
            }
            onClose={selection.close}
            returnFocusRef={selection.triggerRef}
          >
            <ApiFailure error={detail.error} onRetry={detail.reload} />
            {detail.loading && !detailData ? <Loading label="원문을 불러오는 중…" /> : null}
            {detailData ? <ReportBody data={detailData} onOpen={selection.select} /> : null}
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}

function ReportBody({ data, onOpen }: { data: ReportDetailData; onOpen: (id: string) => void }) {
  const report = data.report
  const exportJson = () => downloadText(`report-${report.id}.json`, JSON.stringify(data, null, 2), 'application/json')
  const exportMarkdown = () =>
    downloadText(
      `report-${report.id}.md`,
      toMarkdown({
        id: report.id,
        kind: report.kind,
        status: report.status,
        summary: report.summary,
        createdAt: report.createdAt,
        authorName: report.authorName,
        sources: report.sources,
        bodyPreview: report.bodyPreview,
        body: report.body,
        evidence: report.evidence,
        task: report.task ? { id: report.task.id, title: report.task.title } : null,
      }),
      'text/markdown;charset=utf-8',
    )

  return (
    <>
      <ResultView body={report.body} summary={report.summary} />

      {report.sources.length > 0 ? (
        <section>
          <h3 className="result-heading">출처</h3>
          <ul className="list">
            {report.sources.map((source, index) => (
              <li key={`${source.url}-${index}`}>
                {source.url && /^https?:\/\//.test(source.url) ? (
                  <a href={source.url} target="_blank" rel="noopener noreferrer">
                    {source.title ?? source.url}
                  </a>
                ) : (
                  (source.title ?? source.url ?? '제목 없음')
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.revisions.length > 0 ? (
        <section>
          <h3 className="result-heading">이 보고서를 고친 기록</h3>
          <ul className="list">
            {data.revisions.map((revision) => (
              <li key={revision.id}>
                <button type="button" className="link-button" onClick={() => onOpen(revision.id)}>
                  {reportKindLabel(revision.kind)} · {revision.summary}
                </button>{' '}
                <span className="muted">{formatTime(revision.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.answers ? <p className="card-meta">고친 대상: {data.answers.summary}</p> : null}

      <div className="btn-row">
        {report.task ? (
          <Link className="btn btn--primary" to={`/tasks?query=${report.task.id}&open=${report.task.id}`}>
            이 업무 열기
          </Link>
        ) : null}
        <button type="button" className="btn" onClick={exportMarkdown}>
          Markdown 내보내기
        </button>
        <button type="button" className="btn" onClick={exportJson}>
          JSON 내보내기
        </button>
      </div>

      <TechnicalDetails title="원본 데이터">
        {data.taskDetail ? <p className="card-meta">검증 수준 {verificationLevelLabel(data.taskDetail.verificationLevel)}</p> : null}
        <pre className="pre-block">{JSON.stringify(report.body, null, 2)}</pre>
        <pre className="pre-block">{JSON.stringify(report.evidence, null, 2)}</pre>
      </TechnicalDetails>
    </>
  )
}
