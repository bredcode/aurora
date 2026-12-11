import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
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

  const data = summary.data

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
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">종류</th>
                        <th scope="col">심각도</th>
                        <th scope="col">대상</th>
                        <th scope="col">내용</th>
                        <th scope="col">시각</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.incidents.map((incident, index) => (
                        <tr key={`${incident.type}-${incident.taskId ?? incident.bindingId ?? index}`}>
                          <td>{incident.type}</td>
                          <td>{incident.severity}</td>
                          <td>{incident.title}</td>
                          <td>{incident.detail}</td>
                          <td>{formatTime(incident.at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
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
          </>
        ) : null}
      </AdminGate>
    </>
  )
}
