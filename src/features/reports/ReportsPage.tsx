import { useDetailSelection } from '../admin/useDetailSelection'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi, type ReportSummary } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  reportKindLabel,
  reportStatusLabel,
  verificationLevelLabel,
} from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
  Pager,
} from '../admin/ui'
import { downloadText, toMarkdown } from '../admin/export'

const KINDS = [
  'result',
  'checkpoint_summary',
  'verification',
  'rebuttal',
  'correction',
  'briefing',
  'message',
  'finding',
  'notification',
  'evaluation',
]

const STATUSES = ['draft', 'submitted', 'verified', 'disputed', 'superseded', 'archived']

/**
 * `/reports` — original, summary, source, verification level, period filter and
 * export (§12.1).
 *
 * The list is bounded; the full body and evidence only arrive when one report is
 * opened. Export writes exactly what the server returned: a local Markdown or
 * JSON copy, not a re-summary.
 */
export function ReportsPage() {
  const operator = useOperator()
  const [filter, setFilter] = useState({ kind: '', status: '', query: '', from: '', to: '' })
  const [page, setPage] = useState(0)
  const detailSelection = useDetailSelection()
  const selected = detailSelection.selectedId
  const setSelected = detailSelection.select
  const limit = 20

  const key = useMemo(
    () => `reports:${filter.kind}:${filter.status}:${filter.query}:${filter.from}:${filter.to}:${page}`,
    [filter, page],
  )

  const list = useEnvelope(
    operator.client,
    key,
    () =>
      auroraApi.listReports(operator.client!, {
        kind: filter.kind || null,
        status: filter.status || null,
        query: filter.query.trim() || null,
        from: filter.from ? `${filter.from}T00:00:00Z` : null,
        to: filter.to ? `${filter.to}T23:59:59Z` : null,
        limit,
        offset: page * limit,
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
    ? detailData?.report ?? list.data?.reports.find((report) => report.id === selected) ?? null
    : null

  const exportJson = () => {
    if (!detailData) return
    downloadText(`report-${detailData.report.id}.json`, JSON.stringify(detailData, null, 2), 'application/json')
  }

  const exportMarkdown = () => {
    if (!detailData) return
    const report = detailData.report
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
  }

  return (
    <>
      <PageHeader
        eyebrow="기록 · 보고서"
        title="보고서"
        lead="원본·요약·출처·검증 수준을 함께 봅니다. 기간과 종류로 거르고, 원본은 JSON 또는 Markdown으로 내려받을 수 있습니다."
        actions={
          <>
            <button type="button" className="btn" onClick={() => exportJson()} disabled={!detailData}>
              JSON 내보내기
            </button>
            <button type="button" className="btn" onClick={() => exportMarkdown()} disabled={!detailData}>
              Markdown 내보내기
            </button>
          </>
        }
      />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={list.error ?? detail.error} />

        <section className="card" aria-labelledby="report-filter-title">
          <h2 id="report-filter-title" className="card-title">
            필터
          </h2>
          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="report-kind">
                종류
              </label>
              <select
                id="report-kind"
                className="select"
                value={filter.kind}
                onChange={(event) => {
                  setFilter({ ...filter, kind: event.target.value })
                  setPage(0)
                }}
              >
                <option value="">전체</option>
                {KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {reportKindLabel(kind)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="report-status">
                상태
              </label>
              <select
                id="report-status"
                className="select"
                value={filter.status}
                onChange={(event) => {
                  setFilter({ ...filter, status: event.target.value })
                  setPage(0)
                }}
              >
                <option value="">전체</option>
                {STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {reportStatusLabel(status)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="report-from">
                시작일
              </label>
              <input
                id="report-from"
                className="input"
                type="date"
                value={filter.from}
                onChange={(event) => {
                  setFilter({ ...filter, from: event.target.value })
                  setPage(0)
                }}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="report-to">
                종료일
              </label>
              <input
                id="report-to"
                className="input"
                type="date"
                value={filter.to}
                onChange={(event) => {
                  setFilter({ ...filter, to: event.target.value })
                  setPage(0)
                }}
              />
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="report-query">
              검색
            </label>
            <input
              id="report-query"
              className="input"
              value={filter.query}
              onChange={(event) => {
                setFilter({ ...filter, query: event.target.value })
                setPage(0)
              }}
              placeholder="요약·본문 검색"
            />
          </div>
        </section>

        {list.loading && !list.data ? <Loading /> : null}

        <section className="card" aria-labelledby="report-list-title">
          <div className="card-head">
            <h2 id="report-list-title" className="card-title">
              목록 {list.data?.total ?? 0}건
            </h2>
            <Badge tone="badge--muted">누르면 원문이 열립니다</Badge>
          </div>
          {list.data && list.data.reports.length === 0 ? <Empty>조건에 맞는 보고서가 없습니다.</Empty> : null}
          {list.data && list.data.reports.length > 0 ? (
            <CompactList label="보고서 목록">
              {list.data.reports.map((report) => (
                <CompactRow
                  key={report.id}
                  title={`${reportKindLabel(report.kind)} · ${report.summary}`}
                  status={{
                    label: reportStatusLabel(report.status),
                    tone: report.status === 'verified' ? 'badge--ok' : 'badge--muted',
                  }}
                  meta={[
                    report.authorName ?? '작성자 알 수 없음',
                    formatTime(report.createdAt),
                    `출처 ${report.sources.length}건`,
                  ]}
                  open={selected === report.id}
                  onOpen={detailSelection.openFrom(report.id)}
                />
              ))}
            </CompactList>
          ) : null}
          <Pager
            total={list.data?.total ?? 0}
            offset={page * limit}
            limit={limit}
            nextOffset={list.data?.nextOffset ?? null}
            onOffset={(next) => setPage(Math.floor(next / limit))}
          />
        </section>

        {active ? (
          <DetailSheet
            eyebrow={`보고서 · ${reportKindLabel(active.kind)}`}
            title={active.summary}
            meta={`작성 ${active.authorName ?? '알 수 없음'} · ${formatTime(active.createdAt)}`}
            badge={
              <Badge tone={active.status === 'verified' ? 'badge--ok' : 'badge--muted'}>
                {reportStatusLabel(active.status)}
              </Badge>
            }
            onClose={detailSelection.close}
            returnFocusRef={detailSelection.triggerRef}
            footer={
              <div className="btn-row">
                <button type="button" className="btn" onClick={() => exportJson()} disabled={!detailData}>
                  JSON 내보내기
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => exportMarkdown()} disabled={!detailData}>
                  Markdown 내보내기
                </button>
              </div>
            }
          >
            {detail.error ? (
              <>
                <ApiFailure error={detail.error} />
                <div className="btn-row">
                  <button type="button" className="btn" onClick={() => detail.reload()} disabled={detail.loading}>
                    {detail.loading ? '다시 불러오는 중…' : '다시 불러오기'}
                  </button>
                </div>
              </>
            ) : null}
            {detail.loading && !detailData ? (
              <Loading label="원본을 불러오는 중…" />
            ) : (
              <>
                <div className="chips">
                  <span className="chip">{reportKindLabel(active.kind)}</span>
                  <span className="chip">작성 {active.authorName ?? '알 수 없음'}</span>
                  <span className="chip">{formatTime(active.createdAt)}</span>
                  {active.task ? (
                    <Link className="chip" to={`/tasks?query=${encodeURIComponent(active.task.title)}`}>
                      업무 {active.task.title}
                    </Link>
                  ) : null}
                  {detailData?.taskDetail ? (
                    <span className="chip">
                      검증 {verificationLevelLabel(detailData.taskDetail.verificationLevel)}
                    </span>
                  ) : null}
                </div>

                <p className="card-text">{active.bodyPreview}</p>

                {/* The header clamps a very long summary; the whole of it is here. */}
                {active.summary.length > 120 ? (
                  <>
                    <h3 className="card-title">요약 전문</h3>
                    <p className="card-text">{active.summary}</p>
                  </>
                ) : null}

                {detailData ? (
                  <details className="details" open>
                    <summary>본문·증거 원본</summary>
                    <pre className="pre-block">{JSON.stringify(detailData.report.body, null, 2)}</pre>
                    <pre className="pre-block">{JSON.stringify(detailData.report.evidence, null, 2)}</pre>
                  </details>
                ) : null}

                <h3 className="card-title">출처</h3>
                {active.sources.length === 0 ? (
                  <Empty>기록된 출처가 없습니다. URL 문자열만으로 원문 열람을 주장하지 않습니다.</Empty>
                ) : (
                  <ul className="list">
                    {active.sources.map((source, index) => (
                      <li key={`${source.url}-${index}`} className="list-row">
                        <span>{source.title ?? '제목 없음'}</span>
                        <span className="muted">{source.url ?? '주소 없음'}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {detailData?.revisions.length ? (
                  <>
                    <h3 className="card-title">이 보고서를 정정한 기록</h3>
                    <ul className="list">
                      {detailData.revisions.map((revision) => (
                        <li key={revision.id} className="list-row">
                          <button type="button" className="link-button" onClick={() => setSelected(revision.id)}>
                            {reportKindLabel(revision.kind)} · {revision.summary}
                          </button>
                          <span className="muted">{formatTime(revision.createdAt)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}

                {detailData?.answers ? (
                  <p className="card-meta">
                    이 정정이 답한 원본: {detailData.answers.summary} ({formatTime(detailData.answers.createdAt)})
                  </p>
                ) : null}
              </>
            )}
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}
