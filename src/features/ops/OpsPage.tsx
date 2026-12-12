import { useDetailSelection } from '../admin/useDetailSelection'
import { Link } from 'react-router-dom'
import { auroraApi, type BindingSummary } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { availabilityLabel, formatTime, lifecycleLabel } from '../agent/agentLabels'
import {
  bandBadge,
  bandLabel,
  formatAge,
  formatBytes,
  formatPercent,
  formatRate,
  taskStatusLabel,
} from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
  PermissionNote,
  Stat,
} from '../admin/ui'
import { BackupCard } from './BackupCard'
import { ReadScheduleCard } from './ReadScheduleCard'
import { ResourceBudgetCard } from './ResourceBudgetCard'

/**
 * `/ops` — §10.3 metrics, incidents, queue delay and free capacity.
 *
 * Every number carries its observation time. A rate without a denominator is
 * shown as "측정값 없음"; provider-only quotas stay unconfirmed. The screen also
 * says what the server cannot observe (inside an external AI app) so a quiet
 * board is not mistaken for a healthy one.
 */
export function OpsPage() {
  const operator = useOperator()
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
  const detail = useDetailSelection()
  const selectedIncident =
    (data?.incidents ?? []).find(
      (incident, index) => `${incident.type}-${incident.taskId ?? incident.bindingId ?? index}` === detail.selectedId,
    ) ?? null

  return (
    <>
      <PageHeader
        eyebrow="시스템 · 관제"
        title="통합 관제"
        lead="대기열·임대·완료율·승인·외부 효과·연결·이벤트·DB 크기를 실제 행에서 계산합니다. 관측 시각과 계산 불가 항목을 함께 표시합니다."
        actions={
          <>
            <button type="button" className="btn" onClick={() => summary.reload()} disabled={summary.loading}>
              {summary.loading ? '새로고침 중…' : '새로고침'}
            </button>
            <Link className="btn btn--ghost" to="/tasks?ready=1">
              준비 업무
            </Link>
            <Link className="btn btn--ghost" to="/settings">
              긴급 정지
            </Link>
          </>
        }
      />
      <AdminGate operator={operator}>
        <ApiFailure error={summary.error} />
        {summary.loading && !data ? <Loading label="관제 지표를 계산하는 중…" /> : null}

        {data ? (
          <>
            <p className="card-meta">
              관측 {formatTime(data.observedAt)} · 창 {data.window.days}일 / 최근 {data.window.hours24}시간
            </p>

            <div className="stat-row">
              <Stat
                label="준비 대기"
                value={data.tasks.readyBacklog}
                hint={`가장 오래된 준비 ${formatAge(data.tasks.oldestReadyAgeSeconds)}`}
              />
              <Stat
                label="임대 타임아웃"
                value={formatRate(data.leasing.timeoutRate)}
                hint={`${data.leasing.leaseExpired7d} / ${data.leasing.claims7d} (7일)`}
              />
              <Stat
                label="완료율"
                value={formatRate(data.completion.rate)}
                hint={data.completion.measured ? `완료 ${data.completion.done7d} · 실패 ${data.completion.failed7d}` : '끝난 업무 없음'}
              />
              <Stat label="승인 대기" value={data.approvals.waiting} hint={`가장 오래 ${formatAge(data.approvals.oldestWaitingSeconds)}`} />
              <Stat label="효과 미확인" value={data.effects.effectUnknownTasks} hint={`준비된 효과 ${data.effects.preparedEffects}`} />
              <Stat
                label="검증된 연결"
                value={`${data.connections.verified} / ${data.connections.totalBindings}`}
                hint="최근 7일 가용 관측"
              />
            </div>

            <section className="card" aria-labelledby="ops-verification-title">
              <div className="card-head">
                <h2 id="ops-verification-title" className="card-title">
                  연결 검증 상태
                </h2>
                <Badge tone="badge--muted">{bindings.data?.count ?? 0}개 바인딩</Badge>
              </div>
              <p className="card-text">
                단계는 서버가 저장한 값만으로 계산합니다. 외부 앱 안에서의 로그인과 업무 수행은 서버가 볼 수
                없으므로, 확인되지 않은 단계를 “로그인 확인”·“수행 확인”으로 올리지 않습니다.
              </p>
              {bindings.error ? (
                <p className="notice notice--warn" role="alert">
                  <strong>{bindings.error.code}</strong> · {bindings.error.message}
                </p>
              ) : null}
              {bindings.data && bindings.data.bindings.length === 0 ? (
                <Empty>등록된 실행 바인딩이 없습니다. /apps에서 앱·계정·바인딩을 등록한 뒤 이 표가 채워집니다.</Empty>
              ) : null}
              {bindings.data && bindings.data.bindings.length > 0 ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">인력 · 앱</th>
                        <th scope="col">생애주기</th>
                        <th scope="col">검증 단계</th>
                        <th scope="col">마지막 관측</th>
                        <th scope="col">근거</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bindings.data.bindings.map((binding) => {
                        const stage = verificationStage(binding)
                        return (
                          <tr key={binding.id}>
                            <td>
                              {binding.agentName ?? '인력 미지정'}
                              <span className="muted"> · {binding.appName ?? '앱 미등록'}{binding.accountLabel ? ` (${binding.accountLabel})` : ''}</span>
                            </td>
                            <td>{lifecycleLabel(binding.lifecycle)}</td>
                            <td>
                              <Badge tone={stage.tone}>{stage.label}</Badge>
                            </td>
                            <td>{formatTime(binding.lastContactAt ?? binding.availabilityObservedAt)}</td>
                            <td className="muted">{stage.note}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <PermissionNote>
                “로그인 확인”과 “업무 수행 확인”은 이 표에서 만들지 않습니다. 관리자가 부른 가용성 관측도 접속
                시각을 갱신하므로 실행자 로그인 증거가 아니고, 실제 수행 여부는 업무 상태·제출된 보고서·감사
                이벤트에만 남습니다. 그 단계는 /tasks·/reports와 이 화면의 이벤트 지표로 확인합니다. 레거시 이관
                단계는 /migration에 있습니다.
              </PermissionNote>
            </section>

            <div className="grid grid-2">
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">업무 대기열</h2>
                  <Badge tone={data.tasks.queue.staleLeases > 0 ? 'badge--warn' : 'badge--ok'}>
                    만료 임대 {data.tasks.queue.staleLeases}
                  </Badge>
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <tbody>
                      {Object.entries({
                        대기: data.tasks.queue.open,
                        선행대기: data.tasks.queue.waitingDependency,
                        승인대기: data.tasks.queue.waitingApproval,
                        실행중: data.tasks.queue.claimed,
                        제출됨: data.tasks.queue.submitted,
                        차단: data.tasks.queue.blocked,
                      }).map(([label, value]) => (
                        <tr key={label}>
                          <th scope="row">{label}</th>
                          <td>{value}</td>
                        </tr>
                      ))}
                      <tr>
                        <th scope="row">가장 오래된 열린 업무</th>
                        <td>{formatAge(data.tasks.queue.oldestOpenAgeSeconds)}</td>
                      </tr>
                      <tr>
                        <th scope="row">활성 임대</th>
                        <td>{data.tasks.queue.activeLeases}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <PermissionNote>{data.leasing.note}</PermissionNote>
              </article>

              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">무료 용량</h2>
                  <Badge tone={bandBadge(data.freeResources.db.band)}>{bandLabel(data.freeResources.db.band)}</Badge>
                </div>
                <p className="card-text">
                  DB {formatBytes(data.freeResources.db.observedBytes)} / {formatBytes(data.freeResources.db.limitBytes)} (
                  {formatPercent(data.freeResources.db.percent)})
                </p>
                <div className="progress" role="img" aria-label={`DB 사용률 ${formatPercent(data.freeResources.db.percent)}`}>
                  <span
                    className={`progress-bar progress-bar--${data.freeResources.db.band}`}
                    style={{ width: `${Math.min(100, Math.max(0, data.freeResources.db.percent ?? 0))}%` }}
                  />
                </div>
                <p className="card-meta">{data.freeResources.db.limitSource}</p>
                <p className="card-meta">
                  {data.freeResources.db.observed ? '서버가 측정한 크기입니다.' : '서버가 DB 크기를 노출하지 않아 미관측입니다.'}
                </p>
                <p className="card-text">
                  공급자 쿼터: <strong>{data.freeResources.providerQuota.state}</strong> — {data.freeResources.providerQuota.note}
                </p>
                <p className="card-meta">{data.freeResources.note}</p>
                <p className="card-meta">재시도: 업무 {data.retries.tasksRetried7d}건 · 누적 {data.retries.retryCount7d}회</p>
                <p className="card-meta">
                  이벤트 24시간 {data.events.last24h}건 · 경고/심각 {data.events.errorsLast24h}건 · 마지막{' '}
                  {formatTime(data.events.lastEventAt)}
                </p>
              </article>
            </div>

            {operator.client ? (
              <>
                <ResourceBudgetCard client={operator.client} onChanged={() => summary.reload()} />
                <BackupCard client={operator.client} onChanged={() => summary.reload()} />
                <ReadScheduleCard client={operator.client} />
              </>
            ) : null}

            <section className="card" aria-labelledby="ops-incidents-title">
              <div className="card-head">
                <h2 id="ops-incidents-title" className="card-title">
                  장애·지연
                </h2>
                <Badge tone={data.incidents.length > 0 ? 'badge--warn' : 'badge--ok'}>{data.incidents.length}건</Badge>
              </div>
              {data.incidents.length === 0 ? (
                <Empty>현재 실패·차단·임대 만료·한도 소진으로 기록된 항목이 없습니다.</Empty>
              ) : (
                <CompactList label="장애·지연 목록">
                  {data.incidents.map((incident, index) => {
                    const key = `${incident.type}-${incident.taskId ?? incident.bindingId ?? index}`
                    return (
                      <CompactRow
                        key={key}
                        title={incident.title}
                        status={{
                          label: incident.severity,
                          tone:
                            incident.severity === 'critical'
                              ? 'badge--danger'
                              : incident.severity === 'warning'
                                ? 'badge--warn'
                                : 'badge--muted',
                        }}
                        meta={[incident.type, formatTime(incident.at)]}
                        open={detail.selectedId === key}
                        onOpen={detail.openFrom(key)}
                      />
                    )
                  })}
                </CompactList>
              )}
            </section>

            <section className="card" aria-labelledby="ops-unobservable-title">
              <div className="card-head">
                <h2 id="ops-unobservable-title" className="card-title">
                  관측할 수 없는 것
                </h2>
                <Badge tone="badge--muted">한계 명시</Badge>
              </div>
              <ul className="list">
                {data.unobservable.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <PermissionNote>
                조용한 화면은 건강함의 증거가 아닙니다. 마지막 관측 시각이 오래되면 그 사실이 먼저 보여야 합니다.
                업무 상태는 {taskStatusLabel('claimed')}·{taskStatusLabel('blocked')} 등 서버 상태 이름 그대로
                표시합니다.
              </PermissionNote>
            </section>

            {selectedIncident ? (
              <DetailSheet
                eyebrow={`장애·지연 · ${selectedIncident.type}`}
                title={selectedIncident.title}
                meta={formatTime(selectedIncident.at)}
                badge={
                  <Badge
                    tone={
                      selectedIncident.severity === 'critical'
                        ? 'badge--danger'
                        : selectedIncident.severity === 'warning'
                          ? 'badge--warn'
                          : 'badge--muted'
                    }
                  >
                    {selectedIncident.severity}
                  </Badge>
                }
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                <DetailList
                  items={[
                    { label: '종류', value: selectedIncident.type },
                    { label: '심각도', value: selectedIncident.severity },
                    { label: '대상', value: selectedIncident.title },
                    { label: '내용', value: selectedIncident.detail },
                    { label: '시각', value: formatTime(selectedIncident.at) },
                  ]}
                />
                <div className="btn-row">
                  {selectedIncident.taskId ? (
                    <Link className="btn" to={`/tasks?query=${encodeURIComponent(selectedIncident.title)}`}>
                      업무 보기
                    </Link>
                  ) : null}
                  <Link className="btn btn--ghost" to="/tasks?status=failed">
                    실패 업무
                  </Link>
                </div>
              </DetailSheet>
            ) : null}
          </>
        ) : null}
      </AdminGate>
    </>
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
    return { label: '사용자 중지', tone: 'badge--muted', note: '관리자가 중지한 바인딩입니다. 자동으로 다시 켜지 않습니다.' }
  }
  if (binding.lifecycle === 'eos' || binding.lifecycle === 'disabled') {
    return { label: '종료·비활성', tone: 'badge--muted', note: '종료된 연결입니다. 신규 선점 대상이 아닙니다.' }
  }
  if (!binding.appName && !binding.accountLabel) {
    return { label: '초기 설정 필요', tone: 'badge--muted', note: '앱·계정 label이 등록되지 않았습니다.' }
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
      note: '연결 오류가 보고되었습니다. 관측 주체가 실행자인지 관리자인지는 이 표에 없습니다.',
    }
  }
  if (binding.availability === 'quota_exhausted_confirmed') {
    return { label: '확인 필요', tone: 'badge--warn', note: '확인된 한도 소진 기록이 있어 신규 배정이 막힐 수 있습니다.' }
  }
  if (binding.lastContactAt) {
    const age = Date.now() - new Date(binding.lastContactAt).getTime()
    if (Number.isFinite(age) && age <= DAY_MS) {
      return {
        label: '가용 관측 · 접속 시각 기록',
        tone: 'badge--wait',
        note: '마지막 접속 시각이 24시간 안에 갱신되었습니다. 관리자 관측 호출도 이 값을 갱신하므로 로그인 확인은 아닙니다.',
      }
    }
    return {
      label: '확인 필요',
      tone: 'badge--warn',
      note: '마지막 접속 시각이 24시간을 넘었습니다. 지금 가용한지는 미확인입니다.',
    }
  }
  if (binding.availabilityObservedAt) {
    return {
      label: '가용 관측',
      tone: 'badge--wait',
      note: `가용성 ${availabilityLabel(binding.availability)} 관측만 있고 접속 시각 기록은 없습니다.`,
    }
  }
  return { label: '상태 미확인', tone: 'badge--muted', note: '접속·가용 관측 기록이 없습니다. 0으로 채우지 않습니다.' }
}
