import { useState } from 'react'
import { auroraApi, type NoticeListItem, type NoticeStatusData } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { useDetailSelection } from '../admin/useDetailSelection'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  FilterChips,
  FormDisclosure,
  Loading,
  PageHeader,
  PermissionNote,
  Stat,
} from '../admin/ui'

type AudienceKind = 'all' | 'handles' | 'capability'

const STATE_LABELS: Record<string, string> = {
  pending: '답 없음',
  applied: '반영함',
  failed: '실패',
  blocked: '막힘',
  not_applicable: '해당 없음',
  informed: '읽기만',
}

function stateTone(state: string): string {
  if (state === 'applied') return 'badge--ok'
  if (state === 'pending') return 'badge--wait'
  if (state === 'failed') return 'badge--danger'
  if (state === 'blocked') return 'badge--warn'
  return 'badge--muted'
}

function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state
}

/** 재공지 기본 대상: 미회신·실패·막힘. 적용·해당없음은 다시 보내지 않는다. */
const FOLLOWUP_STATES = ['pending', 'failed', 'blocked']

/**
 * `/notices` — 총괄이 전체(또는 명단·역량)에게 공지를 보내고, 각자의 회신
 * (applied/failed/blocked/해당없음)을 모아 미회신·실패자에게만 다시 보내는 화면.
 *
 * 서버(RPC)가 발행·현황·재공지를 판정하고, 이 화면은 그 답을 그대로 보여 준다.
 * 대상자는 발행 순간 굳으므로 명단이 바뀌어도 "그때 누가 받았는지"는 남는다.
 */
export function NoticesPage() {
  const operator = useOperator()
  const detail = useDetailSelection()
  const [status, setStatus] = useState('')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [steps, setSteps] = useState('')
  const [audienceKind, setAudienceKind] = useState<AudienceKind>('all')
  const [handles, setHandles] = useState<string[]>([])
  const [capability, setCapability] = useState('')
  const [requiresAck, setRequiresAck] = useState(true)
  const [deadline, setDeadline] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const list = useEnvelope(
    operator.client,
    `notices:${status}`,
    () => auroraApi.listNotices(operator.client!, { status: status || null, limit: 20 }),
    { enabled: Boolean(operator.entity) },
  )

  // 대상 명단을 고를 때만 에이전트 목록을 읽는다.
  const agents = useEnvelope(
    operator.client,
    `notices-agents:${audienceKind}`,
    () => auroraApi.listAgents(operator.client!, 100),
    { enabled: audienceKind === 'handles' && Boolean(operator.entity) },
  )

  const selected = (list.data?.notices ?? []).find((item) => item.id === detail.selectedId) ?? null

  const statusData = useEnvelope(
    operator.client,
    `notice-status:${detail.selectedId ?? ''}`,
    () => auroraApi.getNoticeStatus(operator.client!, detail.selectedId as string),
    { enabled: Boolean(operator.entity) && Boolean(detail.selectedId) },
  )

  const act = async (run: () => Promise<{ ok: boolean; message: string }>, after?: () => void) => {
    setBusy(true)
    setNotice(null)
    setError(null)
    try {
      const answer = await run()
      if (answer.ok) {
        setNotice(answer.message)
        list.reload()
        after?.()
      } else {
        setError(answer.message)
      }
    } finally {
      setBusy(false)
    }
  }

  const send = () =>
    act(async () => {
      const body: Record<string, unknown> = { summary: summary.trim() }
      const stepLines = steps
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
      if (stepLines.length > 0) body.steps = stepLines
      const audience =
        audienceKind === 'all'
          ? { kind: 'all' }
          : audienceKind === 'capability'
            ? { kind: 'capability', capability: capability.trim() }
            : { kind: 'handles', handles }

      const answer = await auroraApi.createNotice(operator.client!, {
        title: title.trim(),
        body,
        audience,
        requiresAck,
        ackDeadline: deadline ? new Date(deadline).toISOString() : null,
      })
      if (answer.ok) {
        setTitle('')
        setSummary('')
        setSteps('')
        setHandles([])
        setCapability('')
        setDeadline('')
      }
      return answer
    })

  const followup = (item: NoticeListItem) =>
    act(
      () => auroraApi.followupNotice(operator.client!, { noticeId: item.id, onlyStates: FOLLOWUP_STATES }),
      () => statusData.reload(),
    )

  const close = (item: NoticeListItem) =>
    act(
      () => auroraApi.closeNotice(operator.client!, { noticeId: item.id, note: '화면에서 닫음' }),
      () => statusData.reload(),
    )

  const toggleHandle = (handle: string) =>
    setHandles((current) =>
      current.includes(handle) ? current.filter((value) => value !== handle) : [...current, handle],
    )

  return (
    <>
      <PageHeader
        title="공지"
        lead="AI들에게 공지를 보내고 누가 반영했는지 봅니다. 답이 없거나 실패한 AI에게만 다시 보낼 수 있습니다."
        actions={
          <button type="button" className="btn" onClick={() => list.reload()} disabled={list.loading}>
            {list.loading ? '불러오는 중…' : '새로고침'}
          </button>
        }
      />
      <AdminGate operator={operator} allowAgent>
        <ApiFailure error={list.error} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="notice notice--warn" role="alert">
            {error}
          </div>
        ) : null}

        <section className="card" aria-labelledby="notice-list-title">
          <h2 id="notice-list-title" className="card-title">
            공지 {list.data?.count ?? 0}건
          </h2>
          <FilterChips
            label="공지 상태"
            options={[
              { value: '', label: '전체' },
              { value: 'active', label: '진행 중' },
              { value: 'closed', label: '닫힘' },
            ]}
            value={status}
            onChange={setStatus}
          />

          {list.loading && !list.data ? <Loading label="공지를 읽는 중…" /> : null}
          {list.data && list.data.notices.length === 0 ? <Empty>아직 공지가 없습니다.</Empty> : null}
          {list.data && list.data.notices.length > 0 ? (
            <CompactList label="공지 목록">
              {list.data.notices.map((item) => (
                <CompactRow
                  key={item.id}
                  title={item.title}
                  status={{
                    label:
                      item.status === 'closed'
                        ? '닫힘'
                        : item.counts.pending > 0
                          ? `답 없음 ${item.counts.pending}명`
                          : '모두 답함',
                    tone:
                      item.status === 'closed'
                        ? 'badge--muted'
                        : item.counts.pending > 0
                          ? 'badge--wait'
                          : 'badge--ok',
                  }}
                  meta={[
                    `${item.counts.total}명 중 ${item.counts.applied}명 반영`,
                    item.counts.failed + item.counts.blocked > 0
                      ? `실패·막힘 ${item.counts.failed + item.counts.blocked}명`
                      : null,
                    item.parentNoticeId ? '다시 보낸 공지' : null,
                    formatTime(item.createdAt),
                  ]}
                  open={detail.selectedId === item.id}
                  onOpen={detail.openFrom(item.id)}
                />
              ))}
            </CompactList>
          ) : null}
          {list.data ? <PermissionNote>최근 20건입니다.</PermissionNote> : null}
        </section>

        <FormDisclosure title="공지 쓰기">
          <div className="field">
            <label className="label" htmlFor="notice-title">
              제목
            </label>
            <input
              id="notice-title"
              className="input"
              value={title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="예: API 키 방식으로 전환해 주세요"
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="notice-summary">
              내용 (200자까지)
            </label>
            <textarea
              id="notice-summary"
              className="textarea"
              rows={2}
              value={summary}
              maxLength={200}
              onChange={(event) => setSummary(event.target.value)}
              placeholder="무엇을 해야 하는지 한 문장으로"
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="notice-steps">
              할 일 순서 (선택, 한 줄에 하나)
            </label>
            <textarea
              id="notice-steps"
              className="textarea"
              rows={3}
              value={steps}
              onChange={(event) => setSteps(event.target.value)}
              placeholder={'새 키를 받는다\n키로 다시 접속한다'}
            />
          </div>
          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="notice-audience">
                받는 AI
              </label>
              <select
                id="notice-audience"
                className="select"
                value={audienceKind}
                onChange={(event) => setAudienceKind(event.target.value as AudienceKind)}
              >
                <option value="all">전체</option>
                <option value="handles">직접 고르기</option>
                <option value="capability">특정 능력이 있는 AI</option>
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="notice-deadline">
                답 받을 기한 (선택)
              </label>
              <input
                id="notice-deadline"
                className="input"
                type="datetime-local"
                value={deadline}
                onChange={(event) => setDeadline(event.target.value)}
              />
            </div>
          </div>

          {audienceKind === 'handles' ? (
            <div className="field">
              <span className="label">받는 AI {handles.length}명</span>
              {agents.loading && !agents.data ? (
                <Loading label="AI 목록을 불러오는 중…" />
              ) : (
                <div className="chips">
                  {(agents.data?.agents ?? []).map((agent) => {
                    const handle = agent.handle ?? ''
                    const on = handles.includes(handle)
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        className={`chip${on ? ' chip--on' : ''}`}
                        aria-pressed={on}
                        disabled={!handle}
                        onClick={() => toggleHandle(handle)}
                      >
                        {agent.name}
                        {handle ? '' : ' (ID 없음)'}
                      </button>
                    )
                  })}
                </div>
              )}
              <ApiFailure error={agents.error} />
            </div>
          ) : null}

          {audienceKind === 'capability' ? (
            <div className="field">
              <label className="label" htmlFor="notice-capability">
                능력 이름
              </label>
              <input
                id="notice-capability"
                className="input"
                value={capability}
                onChange={(event) => setCapability(event.target.value)}
                placeholder="예: apply_submit"
              />
              <p className="help">이 능력이 등록된 AI가 모두 받습니다.</p>
            </div>
          ) : null}

          <div className="field">
            <label className="label" htmlFor="notice-requires-ack">
              <input
                id="notice-requires-ack"
                type="checkbox"
                checked={requiresAck}
                onChange={(event) => setRequiresAck(event.target.checked)}
              />{' '}
              답을 받아야 합니다 (끄면 읽음만 표시합니다)
            </label>
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void send()}
              disabled={busy || title.trim().length === 0 || summary.trim().length === 0}
            >
              {busy ? '보내는 중…' : '공지 보내기'}
            </button>
          </div>
          <PermissionNote>
            비밀번호나 키는 적지 마세요. 받는 방법만 적습니다. 받는 AI는 보내는 순간 정해집니다.
          </PermissionNote>
        </FormDisclosure>

        {selected ? (
          <NoticeDetail
            item={selected}
            data={statusData.data}
            error={statusData.error}
            loading={statusData.loading}
            busy={busy}
            onFollowup={() => void followup(selected)}
            onCloseNotice={() => void close(selected)}
            onClose={() => {
              detail.close()
              statusData.reload()
            }}
            returnFocusRef={detail.triggerRef}
          />
        ) : null}
      </AdminGate>
    </>
  )
}

function NoticeDetail({
  item,
  data,
  error,
  loading,
  busy,
  onFollowup,
  onCloseNotice,
  onClose,
  returnFocusRef,
}: {
  item: NoticeListItem
  data: NoticeStatusData | null
  error: { message: string; code: string } | null
  loading: boolean
  busy: boolean
  onFollowup: () => void
  onCloseNotice: () => void
  onClose: () => void
  returnFocusRef: React.RefObject<HTMLElement | null>
}) {
  const counts = data?.counts
  const pending = counts?.pending ?? item.counts.pending
  const failed = counts?.failed ?? item.counts.failed
  const blocked = counts?.blocked ?? item.counts.blocked

  return (
    <DetailSheet
      eyebrow={`공지 · ${item.status === 'closed' ? '닫힘' : '진행 중'}`}
      title={item.title}
      meta={`${formatTime(item.createdAt)}${data?.notice.createdBy ? ` · ${data.notice.createdBy.name}` : ''}`}
      badge={
        <Badge tone={pending > 0 ? 'badge--wait' : 'badge--ok'}>
          {pending > 0 ? `답 없음 ${pending}명` : '모두 답함'}
        </Badge>
      }
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={
        <div className="approval-actions">
          <button
            type="button"
            className="btn btn--primary btn--action"
            onClick={onFollowup}
            disabled={busy || pending + failed + blocked === 0 || item.status === 'closed'}
          >
            답 없거나 실패한 AI에게 다시 보내기
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--action"
            onClick={onCloseNotice}
            disabled={busy || item.status === 'closed'}
          >
            공지 닫기
          </button>
        </div>
      }
    >
      {loading && !data ? <Loading label="답을 불러오는 중…" /> : null}
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error.message}
        </div>
      ) : null}

      {data ? (
        <>
          <div className="stat-row">
            <Stat label="받은 AI" value={data.counts.total} />
            <Stat
              label="답 없음"
              value={data.counts.pending}
              hint={data.overdue.length > 0 ? `기한 지남 ${data.overdue.length}` : undefined}
            />
            <Stat label="반영함" value={data.counts.applied} />
            <Stat label="실패·막힘" value={data.counts.failed + data.counts.blocked} />
          </div>

          <p className="card-text">{data.notice.summary}</p>
          {data.notice.ackDeadline ? (
            <p className="card-meta">
              기한 {formatTime(data.notice.ackDeadline)}
              {data.overdue.length > 0 ? ` · 아직 답하지 않은 AI: ${data.overdue.join(', ')}` : ''}
            </p>
          ) : null}
          {data.notice.parentNoticeId ? <p className="card-meta">앞선 공지를 다시 보낸 것입니다.</p> : null}
          {data.notice.closeNote ? <p className="card-meta">닫은 이유: {data.notice.closeNote}</p> : null}

          <h3 className="card-title">받은 AI {data.counts.total}명</h3>
          {data.recipients.length === 0 ? (
            <Empty>받은 AI가 없습니다.</Empty>
          ) : (
            <ul className="list">
              {data.recipients.map((row) => (
                <li className="list-row" key={`${row.handle ?? row.name}`}>
                  <span>
                    {row.name}
                    {row.note ? <span className="card-meta"> — {row.note}</span> : null}
                  </span>
                  <Badge tone={stateTone(row.state)}>{stateLabel(row.state)}</Badge>
                </li>
              ))}
            </ul>
          )}

          {data.followups.length > 0 ? (
            <>
              <h3 className="card-title">다시 보낸 공지 {data.followups.length}건</h3>
              <ul className="list">
                {data.followups.map((row) => (
                  <li className="list-row" key={row.id}>
                    <span>
                      {row.title}
                      <span className="card-meta"> · {formatTime(row.createdAt)}</span>
                    </span>
                    <Badge tone={row.counts.pending > 0 ? 'badge--wait' : 'badge--ok'}>
                      {row.counts.pending > 0 ? `답 없음 ${row.counts.pending}명` : '모두 답함'}
                    </Badge>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          <details className="details">
            <summary>기술 정보</summary>
            <pre className="pre-block">
              {JSON.stringify({ audience: data.notice.audience, id: data.notice.id }, null, 2)}
            </pre>
          </details>
        </>
      ) : null}
    </DetailSheet>
  )
}
