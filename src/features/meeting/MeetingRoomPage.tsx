import { useEffect, useRef, useState, type RefObject } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Link } from 'react-router-dom'
import { AuroraMark } from '../../components/AuroraMark'
import { Avatar, AdminGate, ApiFailure, Empty, Loading, PageHeader } from '../admin/ui'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { readRoom, type Seat } from './room'
import { appLabels } from './appIcons'
import './meeting.css'

const kst = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' })
function timestamp(value?: number | string | null) {
  const date = typeof value === 'string' ? Date.parse(value) : value
  return date != null && Number.isFinite(date) ? `${kst.format(date)} KST` : '미관측'
}

const sourceLabels: Record<string, string> = { heartbeat: '하트비트', event: '감사 이벤트', login: '바인딩 관측' }

function SeatAvatar({ seat, small = false }: { seat: Seat; small?: boolean }) {
  const app = seat.apps[0]
  if (!app) return <Avatar name={seat.agent.name} size={small ? 'sm' : 'md'} />
  const size = small ? 30 : 38
  return <img className="room-app-icon" src={`/app-icons/${app}.jpg`} alt={appLabels[app]} width={size} height={size} />
}

function SeatDetail({ seat, panelRef, returnToSeats }: {
  seat: Seat
  panelRef: RefObject<HTMLElement>
  returnToSeats?: () => void
}) {
  const { agent, tasks } = seat
  return (
    <section className="card room-detail" aria-label="선택한 에이전트" tabIndex={-1} ref={panelRef}>
      <div className="room-person">
        <SeatAvatar seat={seat} />
        <div>
          <h2 className="section-title">{agent.name}</h2>
          {agent.handle && <p className="card-meta">@{agent.handle}</p>}
          {seat.apps.length > 0 && <p className="card-meta">등록 앱 · {seat.apps.map(app => appLabels[app]).join(', ')}</p>}
        </div>
        {returnToSeats && <button type="button" className="btn btn--ghost" onClick={returnToSeats}>좌석으로</button>}
      </div>
      <dl className="room-observation">
        <dt>마지막 활동 기록</dt>
        <dd>{agent.lastSeenRestricted ? '열람 제한' : timestamp(agent.lastSeenAt)}
          {!agent.lastSeenRestricted && agent.lastSeenAt && agent.lastSeenSource
            ? ` · ${sourceLabels[agent.lastSeenSource] ?? '기타 기록'}` : ''}
        </dd>
      </dl>
      <h3 className="card-title">담당 업무 <span>{tasks.length}</span></h3>
      {tasks.length === 0 ? <p className="card-text">조회한 선점·배정 업무가 없습니다.</p> : (
        <ul className="room-tasks">
          {tasks.map(({ task, activity }) => (
            <li key={task.id}>
              <span className="room-tag" data-activity={activity}>{activity}</span>
              <strong>{task.title}</strong>
              {task.objective && task.objective !== task.title && (
                <details className="room-objective">
                  <summary>업무 목표</summary>
                  <p>{task.objective}</p>
                </details>
              )}
              <small>{task.kind}{task.status === 'claimed' ? ` · 임대 만료 시각 ${timestamp(task.lockedUntil)}` : ''}</small>
            </li>
          ))}
        </ul>
      )}
      <Link to="/tasks" className="queue-link">업무 대기열 열기 ›</Link>
    </section>
  )
}

function RoomBoard({ client }: { client: SupabaseClient }) {
  const [automatic, setAutomatic] = useState(false)
  const [generation, setGeneration] = useState(0)
  const room = useEnvelope(client, `meeting-room:${generation}`, () => readRoom(client))
  useEffect(() => {
    if (!automatic || room.loading || room.error) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setGeneration((value) => value + 1)
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [automatic, room.loading, room.error])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const narrow = useMediaQuery('(max-width: 600px)')
  const columns = narrow ? 2 : 3
  const capacity = columns * 2
  const seats = room.data?.seats ?? []
  const selectedIndex = Math.max(0, seats.findIndex(({ agent }) => agent.id === selectedId))
  const selected = seats[selectedIndex]
  const start = Math.floor(selectedIndex / capacity) * capacity
  const pageSeats = seats.slice(start, start + capacity)
  const upperSeats = Math.ceil(pageSeats.length / 2)
  const panel = useRef<HTMLElement>(null)
  const floor = useRef<HTMLElement>(null)

  function selectSeat(id: string) {
    setSelectedId(id)
    if (narrow) requestAnimationFrame(() => {
      panel.current?.focus({ preventScroll: true })
      panel.current?.scrollIntoView({ block: 'start' })
    })
  }

  function renderSeats(row: Seat[]) {
    return (
      <div className="room-seats">
        {row.map((seat) => {
          const { agent, tasks } = seat
          const first = tasks[0]
          return (
            <button
              key={agent.id}
              className="room-seat"
              type="button"
              aria-pressed={selected?.agent.id === agent.id}
              title={agent.handle ? `${agent.name} (@${agent.handle})` : agent.name}
              onClick={() => selectSeat(agent.id)}
            >
              <span className="seat-person"><SeatAvatar seat={seat} small /><strong>{agent.name}</strong></span>
              <span className="room-tag" data-activity={first?.activity}>{first?.activity ?? '조회 업무 없음'}</span>
              {first && <span className="seat-task">{first.task.title}</span>}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <>
      <div className="room-toolbar">
        <span>{room.data && !room.error ? `조회 ${timestamp(room.data.readAt)}` : '등록 인력과 업무 현황'}</span>
        <div className="btn-row">
          <label className="checkbox">
            <input type="checkbox" checked={automatic} onChange={(event) => setAutomatic(event.target.checked)} />
            1분마다 갱신
          </label>
          <button type="button" className="btn" disabled={room.loading} onClick={room.reload}>
            {room.loading ? '조회 중…' : '새로고침'}
          </button>
        </div>
      </div>
      <ApiFailure error={room.error} />
      {automatic && room.error && <p className="card-meta">자동 갱신이 일시 중지됐습니다. 새로고침으로 다시 시도하세요.</p>}
      {!room.error && !room.data && <Loading label="좌석과 담당 업무를 불러오는 중…" />}
      {!room.error && room.data && (selected ? (
        <>
          {(room.data.partial || room.data.appsTruncated || seats.length === 100) && (
            <p className="notice notice--warn">
              {room.data.partial && '조회 도중 대기열이 바뀌었습니다. 최신 목록을 다시 불러올 수 있습니다. '}
              {room.data.appsTruncated && '앱 아이콘은 연결 목록 상위 100건만 반영하므로 일부 좌석에 빠질 수 있습니다. '}
              {seats.length === 100 && '인력 목록은 최대 100명까지 표시합니다.'}
            </p>
          )}
          <div className="room-layout">
            <section className="room-floor" aria-label="회의실 좌석" ref={floor}>
              <div className="room-floor-head">
                <h2>좌석 배치</h2><span>등록 인력 {seats.length}명</span>
              </div>
              {renderSeats(pageSeats.slice(0, upperSeats))}
              <div className="meeting-table">
                <AuroraMark size={32} />
                <span>회의 테이블</span>
                <small>선점 중 {seats.filter((seat) => seat.tasks.some(({ activity }) => activity === '선점 중')).length}명</small>
              </div>
              {renderSeats(pageSeats.slice(upperSeats))}
              {seats.length > capacity && (
                <div className="room-pager" role="group" aria-label="좌석 페이지">
                  <button type="button" disabled={start === 0} onClick={() => setSelectedId(seats[start - capacity].agent.id)}>이전</button>
                  <span>{Math.floor(start / capacity) + 1} / {Math.ceil(seats.length / capacity)}</span>
                  <button type="button" disabled={start + capacity >= seats.length} onClick={() => setSelectedId(seats[start + capacity].agent.id)}>다음</button>
                </div>
              )}
            </section>
            <SeatDetail seat={selected} panelRef={panel} returnToSeats={narrow ? () => {
              floor.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
              floor.current?.scrollIntoView({ block: 'start' })
            } : undefined} />
          </div>
        </>
      ) : <Empty>회의실에 표시할 등록 에이전트가 없습니다.</Empty>)}
    </>
  )
}

export function MeetingRoomPage() {
  const operator = useOperator()
  return (
    <>
      <PageHeader title="에이전트 회의실"
        lead="좌석에서 선점한 업무와 다음 배정 업무를 확인하세요. 좌석을 누르면 업무 목표와 마지막 활동 기록이 열립니다. 선점 중은 조회 시각에 유효한 업무 임대가 있다는 뜻입니다." />
      <AdminGate operator={operator}>
        {operator.client && <RoomBoard key={operator.session?.user.id} client={operator.client} />}
      </AdminGate>
    </>
  )
}
