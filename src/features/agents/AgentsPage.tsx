import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { availabilityLabel, formatTime, lifecycleLabel } from '../agent/agentLabels'
import {
  AdminGate,
  ApiFailure,
  Avatar,
  Badge,
  Empty,
  Loading,
  PageHeader,
} from '../admin/ui'
import { formatPercent, taskStatusLabel, taskStatusBadge } from '../admin/labels'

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
  const [selected, setSelected] = useState<string | null>(null)

  const agents = useEnvelope(
    operator.client,
    'agents',
    () => auroraApi.listAgents(operator.client!, 100),
    { enabled: operator.isAdmin },
  )

  const activeId = useMemo(() => {
    const list = agents.data?.agents ?? []
    return list.find((agent) => agent.id === selected)?.id ?? list[0]?.id ?? null
  }, [agents.data, selected])

  const detail = useEnvelope(
    operator.client,
    `agent-detail:${activeId ?? 'none'}`,
    () => auroraApi.getAgentDetail(operator.client!, activeId!),
    { enabled: operator.isAdmin && Boolean(activeId) },
  )

  // The last observed activity of a worker is the newest contact time of its
  // execution bindings. When there is none, the row says so instead of showing an
  // invented "active" (AGENTS.md §3).
  const bindings = useEnvelope(
    operator.client,
    'agent-bindings',
    () => auroraApi.listBindings(operator.client!, { limit: 100 }),
    { enabled: operator.isAdmin },
  )

  const observed = (agentId: string): { lastContactAt: string | null; availability: string | null } => {
    const rows = (bindings.data?.bindings ?? []).filter((binding) => binding.agentId === agentId)
    const contacts = rows
      .map((binding) => binding.lastContactAt)
      .filter((value): value is string => Boolean(value))
      .sort()
    const seen = rows
      .map((binding) => binding.availabilityObservedAt)
      .filter((value): value is string => Boolean(value))
      .sort()
    return {
      lastContactAt: contacts.length > 0 ? contacts[contacts.length - 1] : null,
      availability: seen.length > 0 ? rows.find((binding) => binding.availabilityObservedAt === seen[seen.length - 1])?.availability ?? null : null,
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="연결 · AI 인력"
        title="AI 인력"
        lead="인격과 능력, 주·부업무, 연결 바인딩, 최근 업무와 성과 평가를 한 화면에서 봅니다. 능력 선언은 실제 실행 증거와 구분해 표시합니다."
      />
      <AdminGate operator={operator}>
        <ApiFailure error={agents.error ?? detail.error} />
        {agents.loading && !agents.data ? <Loading /> : null}

        <div className="split">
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
            <ul className="list">
              {(agents.data?.agents ?? []).map((agent) => {
                const last = observed(agent.id)
                return (
                  <li key={agent.id}>
                    <button
                      type="button"
                      className={`thread-button ${activeId === agent.id ? 'thread-button--active' : ''}`}
                      onClick={() => setSelected(agent.id)}
                      aria-pressed={activeId === agent.id}
                    >
                      <span className="person-row">
                        <Avatar name={agent.name} />
                        <span className="person-main">
                          <span className="person-name">{agent.name}</span>
                          <span className="person-meta">
                            {agent.handle ? `@${agent.handle}` : '핸들 없음'} · {agent.kind} · {agent.status}
                          </span>
                        </span>
                      </span>
                      <span className="thread-meta">
                        {bindings.error
                          ? '마지막 관측 확인 불가'
                          : last.lastContactAt
                            ? `마지막 접속 관측 ${formatTime(last.lastContactAt)}`
                            : '관측 기록 없음'}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>

          <section className="card" aria-labelledby="agent-detail-title">
            {!activeId ? (
              <Empty>왼쪽에서 AI 인력을 고르세요.</Empty>
            ) : detail.loading && !detail.data ? (
              <Loading label="상세를 불러오는 중…" />
            ) : detail.data ? (
              <>
                <div className="card-head">
                  <span className="person-row">
                    <Avatar name={detail.data.agent.name} />
                    <h2 id="agent-detail-title" className="card-title">
                      {detail.data.agent.name}
                    </h2>
                  </span>
                  <Badge tone={detail.data.agent.status === 'active' ? 'badge--ok' : 'badge--muted'}>
                    {detail.data.agent.status}
                  </Badge>
                </div>
                <p className="card-meta">역할 {detail.data.agent.role} · 마지막 접속 관측 {formatTime(observed(detail.data.agent.id).lastContactAt)}</p>
                <p className="card-text">
                  {detail.data.agent.instructions ?? '등록된 인격 지침이 없습니다. 지침은 기억·학습 화면에서 버전으로 관리합니다.'}
                </p>

                <div className="grid grid-2">
                  <div>
                    <h3 className="card-title">능력</h3>
                    {detail.data.agent.capabilities.length === 0 ? (
                      <Empty>선언된 능력이 없습니다.</Empty>
                    ) : (
                      <div className="chips">
                        {detail.data.agent.capabilities.map((capability) => (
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
                      주업무: {detail.data.agent.primaryTasks.join(', ') || '미정'}
                      <br />
                      부업무: {detail.data.agent.secondaryTasks.join(', ') || '미정'}
                    </p>
                  </div>
                </div>

                <div className="stat-row">
                  <span>
                    기억 {detail.data.memory.total}건 · 활성 {detail.data.memory.active}건 · 분쟁{' '}
                    {detail.data.memory.disputed}건
                  </span>
                </div>

                <h3 className="card-title">연결 바인딩</h3>
                {detail.data.bindings.length === 0 ? (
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
                        {detail.data.bindings.map((binding) => (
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
                {detail.data.recentTasks.length === 0 ? (
                  <Empty>이 인력에 배정·수행된 업무가 없습니다.</Empty>
                ) : (
                  <ul className="list">
                    {detail.data.recentTasks.map((task) => (
                      <li key={task.id} className="list-row">
                        <span>{task.title}</span>
                        <Badge tone={taskStatusBadge(task.status)}>{taskStatusLabel(task.status)}</Badge>
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="card-title">성과 평가</h3>
                {detail.data.evaluations.length === 0 ? (
                  <Empty>기록된 평가가 없습니다. (측정하지 않은 항목은 0점으로 만들지 않습니다.)</Empty>
                ) : (
                  <ul className="list">
                    {detail.data.evaluations.map((evaluation) => (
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

                <div className="btn-row">
                  <Link className="btn" to="/chat">
                    스레드에서 대화
                  </Link>
                  <Link className="btn btn--ghost" to="/apps">
                    바인딩·가용성
                  </Link>
                  <Link className="btn btn--ghost" to="/learning">
                    학습·평가
                  </Link>
                </div>
              </>
            ) : null}
          </section>
        </div>
      </AdminGate>
    </>
  )
}
