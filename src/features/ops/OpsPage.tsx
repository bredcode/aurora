import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { auroraApi, type ApiEnvelope, type BindingSummary, type OpsIncident, type OpsSummaryData } from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { useEnvelope, useOperator, type OperatorState } from '../../lib/useOperator'
import { availabilityLabel, formatTime, lifecycleLabel } from '../agent/agentLabels'
import { failureLabel, formatAge, formatAgo, formatRate, severityBadge, severityLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  Empty,
  FilterChips,
  Loading,
  PageHeader,
  Stat,
} from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'
import { BackupCard } from './BackupCard'
import { ReadScheduleCard } from './ReadScheduleCard'
import { ResourceBudgetCard } from './ResourceBudgetCard'

const VIEWS = [
  { value: 'status', label: '상태' },
  { value: 'capacity', label: '용량' },
  { value: 'backup', label: '백업' },
  { value: 'schedule', label: '예약' },
]

const INCIDENT_LABELS: Record<string, string> = {
  failed_task: '실패한 업무',
  blocked_task: '멈춘 업무',
  effect_unknown: '결과 확인 필요',
  stale_lease: '응답 없는 업무',
  quota_confirmed: 'AI 한도 소진',
}

/**
 * `/ops` — is everything running, and if not, what is wrong (§10.3).
 *
 * The status answers that question first; capacity, backups and schedules are upkeep
 * and each has its own view in the address (`?view=`), so opening the status on a
 * phone does not load or scroll past them (A45).
 *
 * Every number carries its observation time. A rate without a denominator is shown as
 * "측정값 없음". The screen also says what the server cannot observe (inside an
 * external AI app) so a quiet board is not mistaken for a healthy one.
 */
export function OpsPage() {
  const operator = useOperator()
  const [params, setParams] = useSearchParams()
  const asked = params.get('view')
  const view = VIEWS.some((item) => item.value === asked) ? asked! : 'status'

  return (
    <>
      <PageHeader
        title="관제"
        lead="AI와 서버가 잘 돌아가는지 봅니다. 문제가 있으면 상태 맨 위에 나옵니다."
      />
      <AdminGate operator={operator}>
        <FilterChips
          label="관제 보기"
          options={VIEWS}
          value={view}
          onChange={(next) => setParams(next === 'status' ? {} : { view: next }, { replace: true })}
        />
        {view === 'status' ? <StatusView operator={operator} /> : null}
        {operator.client && view === 'capacity' ? <ResourceBudgetCard client={operator.client} /> : null}
        {operator.client && view === 'backup' ? <BackupCard client={operator.client} /> : null}
        {operator.client && view === 'schedule' ? <ReadScheduleCard client={operator.client} /> : null}
      </AdminGate>
    </>
  )
}

function incidentKey(incident: OpsIncident): string {
  return `${incident.type}-${incident.taskId ?? incident.bindingId ?? incident.at}`
}

/** The server words a missed deadline with a UTC clock time; the row already shows when, in local time. */
function incidentNote(incident: OpsIncident): string | null {
  return incident.type === 'stale_lease' ? '정해진 시간 안에 응답하지 않음' : failureLabel(incident.detail)
}

function StatusView({ operator }: { operator: OperatorState }) {
  const detail = useDetailSelection()
  const summary = useEnvelope(operator.client, 'ops', () => auroraApi.getOpsSummary(operator.client!), {
    enabled: operator.isAdmin,
  })
  const bindings = useEnvelope(
    operator.client,
    'ops-bindings',
    () => auroraApi.listBindings(operator.client!, { limit: 100 }),
    { enabled: operator.isAdmin },
  )
  const data = summary.data
  const rows = bindings.data?.bindings ?? []
  const incident = data?.incidents.find((item) => incidentKey(item) === detail.selectedId) ?? null
  const binding = rows.find((item) => item.id === detail.selectedId) ?? null

  const [reclaiming, setReclaiming] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [failure, setFailure] = useState<ApiEnvelope<unknown> | null>(null)
  const stale = data?.tasks.queue.staleLeases ?? 0
  const shown = useRef(detail)
  shown.current = detail

  async function reclaim() {
    if (!operator.client) return
    const openedFrom = detail.selectedId
    setReclaiming(true)
    setNotice(null)
    setFailure(null)
    // The server picks the tasks, so every press is a new look: reusing an id would
    // only repeat the answer of the last one.
    const result = await auroraApi.reclaimExpiredLeases(operator.client, { requestId: newRequestId() })
    setReclaiming(false)
    if (!result.ok || !result.data) {
      setFailure(result)
      return
    }
    setNotice(
      result.data.reclaimed > 0
        ? `응답 없는 업무 ${result.data.reclaimed}건을 회수했습니다. 다시 열리지 않은 업무는 ‘멈춘 업무’로 남습니다.`
        : '회수할 업무가 없습니다. 그 사이 AI가 응답했거나 이미 회수됐습니다.',
    )
    // The sheet may have been closed by the back gesture while the answer was on its way.
    if (openedFrom && shown.current.selectedId === openedFrom) shown.current.close()
    summary.reload()
  }

  const reclaimAction = (place: 'board' | 'sheet') =>
    stale > 0 ? (
      <>
        <p className="help" id={`ops-reclaim-${place}`}>
          맡은 AI가 제때 응답하지 않은 업무를 한꺼번에(최대 50건) 회수해 다른 AI가 이어받게 합니다. 응답이 거듭
          끊겼거나 외부에 이미 실행됐을 수 있는 업무는 다시 열지 않고 ‘멈춘 업무’로 남깁니다.
        </p>
        <ApiFailure error={failure} />
        <div className="btn-row">
          <button
            type="button"
            className="btn btn--primary btn--action"
            onClick={() => void reclaim()}
            disabled={reclaiming || summary.loading}
            aria-describedby={`ops-reclaim-${place}`}
          >
            {reclaiming ? '회수하는 중…' : `응답 없는 업무 ${stale}건 회수하기`}
          </button>
        </div>
      </>
    ) : null

  return (
    <>
      <ApiFailure error={summary.error} onRetry={summary.reload} />
      {summary.loading && !data ? <Loading label="상태를 확인하는 중…" /> : null}

      {data ? (
        <>
          <section className="card" aria-labelledby="ops-incidents-title">
            <div className="card-head">
              <h2 id="ops-incidents-title" className="card-title">
                {data.incidents.length > 0 ? `확인할 문제 ${data.incidents.length}건` : '지금 문제가 없습니다'}
              </h2>
              <button type="button" className="btn btn--ghost btn--small" onClick={summary.reload} disabled={summary.loading}>
                {summary.loading ? '확인 중…' : '새로고침'}
              </button>
            </div>
            {notice ? (
              <div className="notice notice--ok" role="status">
                {notice}
              </div>
            ) : null}
            {reclaimAction('board')}
            {data.incidents.length === 0 ? (
              <p className="card-text">실패하거나 멈춘 업무, 응답 없는 업무, 한도를 다 쓴 AI가 없습니다.</p>
            ) : (
              <CompactList label="확인할 문제 목록">
                {data.incidents.map((item) => (
                  <CompactRow
                    key={incidentKey(item)}
                    title={item.title}
                    status={{ label: INCIDENT_LABELS[item.type] ?? item.type, tone: severityBadge(item.severity) }}
                    meta={[incidentNote(item) ?? '', formatAgo(item.at)].filter(Boolean)}
                    open={detail.selectedId === incidentKey(item)}
                    onOpen={detail.openFrom(incidentKey(item))}
                  />
                ))}
              </CompactList>
            )}
            <p className="card-meta">{formatTime(data.observedAt)} 기준</p>
          </section>

          <QueueCard data={data} />
        </>
      ) : null}

      <section className="card" aria-labelledby="ops-verification-title">
        <h2 id="ops-verification-title" className="card-title">
          AI 연결 {bindings.data ? `${bindings.data.count}개` : ''}
        </h2>
        <ApiFailure error={bindings.error} onRetry={bindings.reload} />
        {bindings.data && rows.length === 0 ? (
          <Empty>
            등록된 AI 연결이 없습니다. <Link to="/apps">앱 연결</Link>에서 등록하면 여기에 보입니다.
          </Empty>
        ) : null}
        {rows.length > 0 ? (
          <CompactList label="AI 연결 목록">
            {rows.map((item) => {
              const stage = verificationStage(item)
              return (
                <CompactRow
                  key={item.id}
                  title={item.agentName ?? '담당 AI 없음'}
                  status={{ label: stage.label, tone: stage.tone }}
                  meta={[item.appName ?? '앱 미등록', `마지막 접속 ${formatAgo(item.lastContactAt)}`]}
                  open={detail.selectedId === item.id}
                  onOpen={detail.openFrom(item.id)}
                />
              )
            })}
          </CompactList>
        ) : null}
        <details className="details">
          <summary>이 상태가 뜻하는 것</summary>
          <p className="subtle-note">
            “로그인 확인”과 “업무 수행 확인”은 이 표에서 만들지 않습니다. 관리자가 상태를 점검해도 접속 시각이 바뀌기
            때문에, 최근 접속은 AI가 직접 로그인했다는 증거가 아닙니다. 실제로 일했는지는 업무와 보고서로 확인합니다.
          </p>
          {data ? (
            <ul className="bullet-list">
              {data.unobservable.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </details>
      </section>

      {incident ? (
        <DetailSheet
          eyebrow={INCIDENT_LABELS[incident.type] ?? incident.type}
          title={incident.title}
          meta={formatTime(incident.at)}
          badge={<Badge tone={severityBadge(incident.severity)}>{severityLabel(incident.severity)}</Badge>}
          onClose={detail.close}
          returnFocusRef={detail.triggerRef}
        >
          <DetailList items={[{ label: '내용', value: incidentNote(incident) ?? '기록 없음' }]} />
          {incident.type === 'stale_lease' ? reclaimAction('sheet') : null}
          <div className="btn-row">
            {incident.taskId ? (
              <Link
                className={incident.type === 'stale_lease' ? 'btn' : 'btn btn--primary'}
                to={`/tasks?query=${incident.taskId}&open=${incident.taskId}`}
              >
                업무 열기
              </Link>
            ) : (
              <Link className="btn btn--primary" to="/apps">
                앱 연결 열기
              </Link>
            )}
          </div>
        </DetailSheet>
      ) : null}

      {binding ? <BindingSheet binding={binding} detail={detail} /> : null}
    </>
  )
}

function QueueCard({ data }: { data: OpsSummaryData }) {
  const queue = data.tasks.queue
  return (
    <section className="card" aria-labelledby="ops-queue-title">
      <div className="card-head">
        <h2 id="ops-queue-title" className="card-title">
          업무 흐름
        </h2>
        <Link to="/tasks">업무 열기</Link>
      </div>
      <div className="stat-row">
        <Stat label="진행 중" value={queue.claimed} />
        <Stat
          label="바로 할 수 있음"
          value={data.tasks.readyBacklog}
          hint={data.tasks.oldestReadyAgeSeconds === null ? undefined : `가장 오래 ${formatAge(data.tasks.oldestReadyAgeSeconds)}`}
        />
        <Stat
          label="승인 대기"
          value={data.approvals.waiting}
          hint={data.approvals.oldestWaitingSeconds === null ? undefined : `가장 오래 ${formatAge(data.approvals.oldestWaitingSeconds)}`}
        />
        <Stat
          label="완료율 (7일)"
          value={formatRate(data.completion.rate)}
          hint={data.completion.measured ? `완료 ${data.completion.done7d} · 실패 ${data.completion.failed7d}` : '끝난 업무 없음'}
        />
      </div>
      <details className="details">
        <summary>자세한 숫자</summary>
        <DetailList
          items={[
            { label: '결과 도착', value: `${queue.submitted}건` },
            { label: '순서 대기', value: `${queue.waitingDependency}건` },
            { label: '멈춤', value: `${queue.blocked}건` },
            { label: '응답 없는 업무', value: `${queue.staleLeases}건` },
            {
              label: '응답 끊김 비율',
              value: `${formatRate(data.leasing.timeoutRate)} (7일, ${data.leasing.leaseExpired7d} / ${data.leasing.claims7d})`,
            },
            { label: '결과 확인 필요', value: `${data.effects.effectUnknownTasks}건` },
            { label: '다시 시도', value: `업무 ${data.retries.tasksRetried7d}건 · 모두 ${data.retries.retryCount7d}번 (7일)` },
            { label: '활동 기록', value: `24시간에 ${data.events.last24h}건 · 경고 ${data.events.errorsLast24h}건` },
            { label: '마지막 활동', value: formatTime(data.events.lastEventAt) },
          ]}
        />
      </details>
    </section>
  )
}

function BindingSheet({ binding, detail }: { binding: BindingSummary; detail: ReturnType<typeof useDetailSelection> }) {
  const stage = verificationStage(binding)
  return (
    <DetailSheet
      eyebrow="AI 연결"
      title={binding.agentName ?? '담당 AI 없음'}
      meta={[binding.appName ?? '앱 미등록', binding.accountLabel].filter(Boolean).join(' · ')}
      badge={<Badge tone={stage.tone}>{stage.label}</Badge>}
      onClose={detail.close}
      returnFocusRef={detail.triggerRef}
    >
      <p className="card-text">{stage.note}</p>
      <DetailList
        items={[
          { label: '단계', value: lifecycleLabel(binding.lifecycle) },
          { label: '지금 상태', value: availabilityLabel(binding.availability) },
          { label: '마지막 접속', value: formatTime(binding.lastContactAt) },
          { label: '상태 확인', value: formatTime(binding.availabilityObservedAt) },
        ]}
      />
      <Link className="btn" to="/apps">
        앱 연결에서 관리
      </Link>
    </DetailSheet>
  )
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The verification stage of one binding, from stored values only.
 *
 * “로그인 확인” and “업무 수행 확인” are deliberately absent: an administrator
 * calling `v1_observe_binding_availability` also stamps `last_contact_at`, so the
 * timestamp is not executor-authenticated evidence. Showing a green login for it
 * would claim a connection nobody checked (AGENTS.md §3, Codex review on PR #34).
 * The row says what was observed instead, and the note under the table says which
 * stages this screen cannot produce.
 */
function verificationStage(binding: BindingSummary): { label: string; tone: string; note: string } {
  if (binding.userDisabled) {
    return { label: '직접 끔', tone: 'badge--muted', note: '관리자가 끈 연결입니다. 저절로 다시 켜지지 않습니다.' }
  }
  if (binding.lifecycle === 'eos' || binding.lifecycle === 'disabled') {
    return { label: '종료·비활성', tone: 'badge--muted', note: '종료된 연결입니다. 새 업무를 받지 않습니다.' }
  }
  if (!binding.appName && !binding.accountLabel) {
    return { label: '초기 설정 필요', tone: 'badge--muted', note: '앱과 계정 이름이 등록되지 않았습니다.' }
  }
  if (binding.lifecycle === 'candidate' || binding.lifecycle === 'probation') {
    return {
      label: '설정 완료 · 검증 대기',
      tone: 'badge--wait',
      note: `${lifecycleLabel(binding.lifecycle)} 단계입니다. 실제 실행 증거는 아직 없습니다.`,
    }
  }
  if (binding.availability === 'connection_error_confirmed') {
    return {
      label: '확인 필요',
      tone: 'badge--warn',
      note: '연결 오류가 보고되었습니다. 앱 연결 화면에서 확인해 주세요.',
    }
  }
  if (binding.availability === 'quota_exhausted_confirmed') {
    return { label: '확인 필요', tone: 'badge--warn', note: 'AI 사용 한도를 다 썼다는 기록이 있어 새 업무를 받지 못할 수 있습니다.' }
  }
  if (binding.lastContactAt) {
    const age = Date.now() - new Date(binding.lastContactAt).getTime()
    if (Number.isFinite(age) && age <= DAY_MS) {
      return {
        label: '최근 접속 있음',
        tone: 'badge--wait',
        note: '24시간 안에 접속 기록이 있습니다. 관리자가 점검해도 남는 기록이라 로그인 확인은 아닙니다.',
      }
    }
    return {
      label: '확인 필요',
      tone: 'badge--warn',
      note: '마지막 접속이 24시간을 넘었습니다. 지금 쓸 수 있는지는 확인되지 않았습니다.',
    }
  }
  if (binding.availabilityObservedAt) {
    return {
      label: '상태만 확인됨',
      tone: 'badge--wait',
      note: `‘${availabilityLabel(binding.availability)}’ 상태만 확인됐고 접속 기록은 없습니다.`,
    }
  }
  return { label: '상태 미확인', tone: 'badge--muted', note: '접속하거나 상태를 확인한 기록이 없습니다.' }
}
