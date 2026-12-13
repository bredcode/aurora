import { useDetailSelection } from '../admin/useDetailSelection'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { availabilityLabel, formatTime, lifecycleLabel } from '../agent/agentLabels'
import {
  AdminGate,
  ApiFailure,
  Avatar,
  Badge,
  CompactList,
  CompactRow,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
} from '../admin/ui'
import { formatPercent, taskStatusLabel, taskStatusBadge } from '../admin/labels'
import { AgentPasswordForm } from './AgentPasswordForm'

const LAST_SEEN_SOURCE_LABELS: Record<string, string> = {
  heartbeat: '하트비트',
  event: '이벤트',
  login: '로그인',
}

/**
 * 서버가 정한 '최근 접속 시간'을 한 줄로 옮긴다.
 *
 * 정의는 서버(v1_list_agents / v1_get_agent_detail)가 정한다: 실행자 본인이 남긴
 * 실제 하트비트·바인딩 접촉·감사 이벤트 중 가장 최근 기록. 관리자가 대신 남긴
 * 기록(바인딩 last_contact_at 등)은 쓰지 않는다. 외부 AI 앱 내부 실행은
 * 관측할 수 없으므로 이 값은 '지금 접속 중'이 아니라 '마지막으로 확인된 접속'
 * 이다. 기록이 없으면 '없음'을 쓰고 현재 시각으로 채우지 않는다(AGENTS.md §3).
 * 관리자가 아닌 역할에는 값 대신 제한 표시가 온다.
 */
function lastSeenLine(
  lastSeenAt: string | null | undefined,
  lastSeenSource: string | null | undefined,
  restricted: boolean | undefined,
): string {
  if (restricted) return '최근 접속 기록 권한 없음'
  if (!lastSeenAt) return '최근 접속 없음'
  const source = lastSeenSource
    ? (LAST_SEEN_SOURCE_LABELS[lastSeenSource] ?? lastSeenSource)
    : '출처 미확인'
  return `최근 접속 ${formatTime(lastSeenAt)} · ${source}`
}

/**
 * `/agents` — personality, capability, primary/secondary work, bindings,
 * evaluation and history for each AI worker (§12.1).
 *
 * A capability list here is what the entity's `meta` declares. It is not proof of
 * an external action; the binding's last observed availability and the task
 * history are shown next to it so the two are not confused.
 */
export function AgentsPage() {
  const operator = useOperator()
  const detailSelection = useDetailSelection()

  const agents = useEnvelope(
    operator.client,
    'agents',
    () => auroraApi.listAgents(operator.client!, 100),
    { enabled: operator.isAdmin },
  )

  const activeId = detailSelection.selectedId

  const detail = useEnvelope(
    operator.client,
    `agent-detail:${activeId ?? 'none'}`,
    () => auroraApi.getAgentDetail(operator.client!, activeId!),
    { enabled: operator.isAdmin && Boolean(activeId) },
  )

  // A previous agent's detail must not show while the next one is loading.
  const agentDetail = detail.data && detail.data.agent.id === activeId ? detail.data : null

  // Observed availability comes from the execution bindings. The recent-access
  // time comes from the server (v1_list_agents / v1_get_agent_detail), which
  // also names the record it used; when there is none the row says so instead of
  // showing an invented "active" (AGENTS.md §3).
  const bindings = useEnvelope(
    operator.client,
    'agent-bindings',
    () => auroraApi.listBindings(operator.client!, { limit: 100 }),
    { enabled: operator.isAdmin },
  )

  const observed = (agentId: string): { availability: string | null } => {
    const rows = (bindings.data?.bindings ?? []).filter((binding) => binding.agentId === agentId)
    const seen = rows
      .map((binding) => binding.availabilityObservedAt)
      .filter((value): value is string => Boolean(value))
      .sort()
    return {
      availability: seen.length > 0 ? rows.find((binding) => binding.availabilityObservedAt === seen[seen.length - 1])?.availability ?? null : null,
    }
  }

  const sourceDefinition = (source: string | null | undefined): string | null => {
    if (!source) return null
    const definitions = detail.data?.lastSeenSources ?? agents.data?.lastSeenSources
    return definitions?.[source] ?? null
  }

  return (
    <>
      <PageHeader
        eyebrow="연결 · AI 인력"
        title="AI 인력"
        actions={<Link to="/meeting-room" className="btn">회의실 열기</Link>}
        lead="인격과 능력, 주·부업무, 연결 바인딩, 최근 업무와 성과 평가를 한 화면에서 봅니다. 능력 선언은 실제 실행 증거와 구분해 표시합니다."
      />
      <AdminGate operator={operator}>
        <ApiFailure error={agents.error ?? detail.error} />
        {agents.loading && !agents.data ? <Loading /> : null}

        <section className="card" aria-labelledby="agent-list-title">
          <div className="card-head">
            <h2 id="agent-list-title" className="card-title">
              인력 목록
            </h2>
            <Badge tone="badge--muted">{agents.data?.count ?? 0}명</Badge>
          </div>
          {agents.data && agents.data.agents.length === 0 ? (
            <Empty>등록된 AI 인력이 없습니다. /apps에서 앱·바인딩을 등록할 때 에이전트를 지정합니다.</Empty>
          ) : null}
          {agents.data && agents.data.agents.length > 0 ? (
            <CompactList label="AI 인력 목록">
              {(agents.data?.agents ?? []).map((agent) => {
                const last = observed(agent.id)
                return (
                  <CompactRow
                    key={agent.id}
                    title={agent.name}
                    status={{
                      label: agent.status,
                      tone: agent.status === 'active' ? 'badge--ok' : 'badge--muted',
                    }}
                    meta={[
                      agent.handle ? `@${agent.handle}` : '핸들 없음',
                      agent.kind,
                      lastSeenLine(agent.lastSeenAt, agent.lastSeenSource, agent.lastSeenRestricted),
                      bindings.error
                        ? '가용성 확인 불가'
                        : last.availability
                          ? `가용성 ${availabilityLabel(last.availability)}`
                          : '가용성 미확인',
                    ]}
                    open={activeId === agent.id}
                    onOpen={detailSelection.openFrom(agent.id)}
                  />
                )
              })}
            </CompactList>
          ) : null}
        </section>

        {activeId ? (
          <DetailSheet
            eyebrow="AI 인력"
            title={agentDetail?.agent.name ?? (agents.data?.agents.find((agent) => agent.id === activeId)?.name ?? '인력 상세')}
            meta={
              agentDetail
                ? `역할 ${agentDetail.agent.role} · ${lastSeenLine(
                    agentDetail.agent.lastSeenAt,
                    agentDetail.agent.lastSeenSource,
                    agentDetail.agent.lastSeenRestricted,
                  )}`
                : '상세를 불러오는 중…'
            }
            badge={
              agentDetail ? (
                <Badge tone={agentDetail.agent.status === 'active' ? 'badge--ok' : 'badge--muted'}>
                  {agentDetail.agent.status}
                </Badge>
              ) : undefined
            }
            onClose={detailSelection.close}
            returnFocusRef={detailSelection.triggerRef}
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
            {detail.loading && !agentDetail ? (
              <Loading label="상세를 불러오는 중…" />
            ) : agentDetail ? (
              <>
                <div className="person-row">
                  <Avatar name={agentDetail.agent.name} />
                  <span className="person-main">
                    <span className="person-name">{agentDetail.agent.name}</span>
                    <span className="person-meta">
                      {agentDetail.agent.handle ? `@${agentDetail.agent.handle}` : '핸들 없음'} · {agentDetail.agent.role}
                    </span>
                  </span>
                </div>
                <p className="card-text">
                  {agentDetail.agent.instructions ?? '등록된 인격 지침이 없습니다. 지침은 기억·학습 화면에서 버전으로 관리합니다.'}
                </p>

                <div className="grid grid-2">
                  <div>
                    <h3 className="card-title">능력</h3>
                    {agentDetail.agent.capabilities.length === 0 ? (
                      <Empty>선언된 능력이 없습니다.</Empty>
                    ) : (
                      <div className="chips">
                        {agentDetail.agent.capabilities.map((capability) => (
                          <span className="chip" key={capability}>
                            {capability}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <h3 className="card-title">주·부업무</h3>
                    <p className="card-text">
                      주업무: {agentDetail.agent.primaryTasks.join(', ') || '미정'}
                      <br />
                      부업무: {agentDetail.agent.secondaryTasks.join(', ') || '미정'}
                    </p>
                  </div>
                </div>

                <h3 className="card-title">최근 접속</h3>
                <p className="card-text">
                  {agentDetail.agent.lastSeenRestricted
                    ? '이 계정에는 다른 인력의 접속 기록이 표시되지 않습니다.'
                    : agentDetail.agent.lastSeenAt
                      ? `${formatTime(agentDetail.agent.lastSeenAt)} · ${
                          agentDetail.agent.lastSeenSource
                            ? (LAST_SEEN_SOURCE_LABELS[agentDetail.agent.lastSeenSource] ?? agentDetail.agent.lastSeenSource)
                            : '출처 미확인'
                        }`
                      : '없음 — 이 인력의 접속 기록이 아직 없습니다.'}
                </p>
                <p className="card-meta">
                  {sourceDefinition(agentDetail.agent.lastSeenSource) ??
                    '정의: 실행자 본인의 실제 하트비트·바인딩 접촉·감사 이벤트 중 가장 최근 기록. 관리자가 대신 남긴 기록은 제외하며, 외부 앱 내부 실행은 관측할 수 없습니다.'}
                </p>

                <p className="card-meta">
                  기억 {agentDetail.memory.total}건 · 활성 {agentDetail.memory.active}건 · 분쟁{' '}
                  {agentDetail.memory.disputed}건
                </p>

                <h3 className="card-title">연결 바인딩</h3>
                {agentDetail.bindings.length === 0 ? (
                  <Empty>연결된 바인딩이 없습니다.</Empty>
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th scope="col">바인딩</th>
                          <th scope="col">생애주기</th>
                          <th scope="col">가용성</th>
                          <th scope="col">마지막 접촉</th>
                        </tr>
                      </thead>
                      <tbody>
                        {agentDetail.bindings.map((binding) => (
                          <tr key={binding.id}>
                            <td>{binding.name}</td>
                            <td>{lifecycleLabel(binding.lifecycle)}</td>
                            <td>{availabilityLabel(binding.availability)}</td>
                            <td>{formatTime(binding.lastContactAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <h3 className="card-title">최근 업무</h3>
                {agentDetail.recentTasks.length === 0 ? (
                  <Empty>이 인력에 배정·수행된 업무가 없습니다.</Empty>
                ) : (
                  <ul className="list">
                    {agentDetail.recentTasks.map((task) => (
                      <li key={task.id} className="list-row">
                        <span>{task.title}</span>
                        <Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge>
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="card-title">성과 평가</h3>
                {agentDetail.evaluations.length === 0 ? (
                  <Empty>기록된 평가가 없습니다. (측정하지 않은 항목은 0점으로 만들지 않습니다.)</Empty>
                ) : (
                  <ul className="list">
                    {agentDetail.evaluations.map((evaluation) => (
                      <li key={evaluation.id} className="list-row">
                        <div>
                          <strong>
                            {evaluation.totalScore === null ? '총점 미측정' : `총점 ${evaluation.totalScore}`} / 100
                          </strong>
                          <p className="card-meta">
                            측정 비중 {evaluation.measuredWeight}% · coverage {formatPercent(evaluation.coverage * 100)} ·{' '}
                            {formatTime(evaluation.createdAt)}
                          </p>
                        </div>
                        <span className="chips">
                          {evaluation.items.map((item) => (
                            <span className="chip" key={item.key}>
                              {item.label} {item.measurement === 'unmeasured' ? '미측정' : item.score}
                            </span>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {operator.isAdmin ? (
                  <AgentPasswordForm client={operator.client} agent={agentDetail.agent} />
                ) : null}

                <nav className="related-links" aria-label="관련 화면">
                  <Link className="btn" to="/chat">
                    스레드에서 대화
                  </Link>
                  <Link className="btn" to="/apps">
                    바인딩·가용성
                  </Link>
                  <Link className="btn" to="/learning">
                    학습·평가
                  </Link>
                </nav>
              </>
            ) : null}
          </DetailSheet>
        ) : null}
      </AdminGate>
    </>
  )
}
