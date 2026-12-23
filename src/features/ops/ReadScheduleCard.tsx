import { useCallback, useEffect, useState } from 'react'
import { callAurora, type RpcClient } from '../../lib/auroraApi'
import { formatTime } from '../agent/agentLabels'
import { Badge, Empty, FormDisclosure } from '../admin/ui'

type Schedule = {
  scheduleId: string
  title: string
  objective: string
  intervalMinutes: number
  nextRunAt: string
  version: number
  enabled: boolean
}

const EMPTY_FORM = { title: '', objective: '', interval: '1440', start: '' }

function intervalLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? '매일' : `${minutes / 1440}일마다`
  if (minutes % 60 === 0) return minutes === 60 ? '매시간' : `${minutes / 60}시간마다`
  return `${minutes}분마다`
}

/** Read-only jobs the server creates on a timer. It creates a task; it never runs an app. */
export function ReadScheduleCard({ client }: { client: RpcClient }) {
  const [items, setItems] = useState<Schedule[] | null>(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    const answer = await callAurora<{ schedules: Schedule[] }>(client, 'v1_list_read_schedules')
    if (answer.ok && answer.data) setItems(answer.data.schedules)
    else setNote(answer.message)
  }, [client])
  useEffect(() => {
    void load()
  }, [load])

  async function save(item?: Schedule) {
    if (busy) return
    let firstAt: string
    try {
      firstAt = item?.nextRunAt ?? new Date(form.start).toISOString()
    } catch {
      setNote('시작 시각을 확인하세요.')
      return
    }
    setBusy(true)
    const answer = await callAurora(client, 'v1_save_read_schedule', {
      p_schedule_id: item?.scheduleId ?? null,
      p_title: item?.title ?? form.title,
      p_objective: item?.objective ?? form.objective,
      p_interval_minutes: item?.intervalMinutes ?? Number(form.interval),
      p_first_at: firstAt,
      p_enabled: item ? !item.enabled : true,
      p_expected_version: item?.version ?? null,
    })
    setNote(answer.message)
    if (answer.ok) {
      if (!item) setForm(EMPTY_FORM)
      await load()
    }
    setBusy(false)
  }

  async function tick() {
    if (busy) return
    setBusy(true)
    const answer = await callAurora<{ created: number }>(client, 'v1_read_schedule_tick', { p_limit: 20 })
    setNote(answer.ok && answer.data ? `점검 완료: ${answer.data.created}건 생성` : answer.message)
    await load()
    setBusy(false)
  }

  return (
    <section className="card" aria-labelledby="read-schedule-title">
      <h2 id="read-schedule-title" className="card-title">
        읽기 전용 반복 일정
      </h2>
      <p className="card-text">
        정한 간격마다 조사 업무를 자동으로 만듭니다. AI 앱을 직접 실행하지는 않습니다. 자동으로 돌리려면 서버에 Cron
        등록이 필요합니다.
      </p>
      {note ? (
        <p className="notice" role="status">
          {note}
        </p>
      ) : null}
      {items && items.length === 0 ? <Empty>등록된 일정이 없습니다.</Empty> : null}
      <ul className="list">
        {(items ?? []).map((item) => (
          <li key={item.scheduleId} className="history-item">
            <span className="list-row-head">
              <strong>{item.title}</strong>
              <Badge tone={item.enabled ? 'badge--ok' : 'badge--muted'}>{item.enabled ? '켜짐' : '중지'}</Badge>
            </span>
            <span className="todo-meta">
              {intervalLabel(item.intervalMinutes)}
              {item.enabled ? ` · 다음 ${formatTime(item.nextRunAt)}` : ''}
            </span>
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => void save(item)}>
              {item.enabled ? '중지' : '다시 켜기'}
            </button>
          </li>
        ))}
      </ul>
      <FormDisclosure title="반복 일정 추가">
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <div className="field">
            <label className="label" htmlFor="rs-title">
              업무 제목
            </label>
            <input
              id="rs-title"
              className="input"
              required
              maxLength={160}
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="rs-objective">
              무엇을 조사할까요?
            </label>
            <textarea
              id="rs-objective"
              className="textarea"
              required
              maxLength={2000}
              value={form.objective}
              onChange={(event) => setForm({ ...form, objective: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="rs-interval">
              반복 간격 (분, 1440 = 하루)
            </label>
            <input
              id="rs-interval"
              className="input"
              type="number"
              min={60}
              max={43200}
              required
              value={form.interval}
              onChange={(event) => setForm({ ...form, interval: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="rs-start">
              첫 실행 시각
            </label>
            <input
              id="rs-start"
              className="input"
              type="datetime-local"
              required
              value={form.start}
              onChange={(event) => setForm({ ...form, start: event.target.value })}
            />
          </div>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            일정 등록
          </button>
        </form>
      </FormDisclosure>
      <button type="button" className="btn" disabled={busy} onClick={() => void tick()}>
        지금 만들 업무가 있는지 점검
      </button>
    </section>
  )
}
