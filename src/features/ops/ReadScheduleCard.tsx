import { useCallback, useEffect, useState } from 'react'
import { callAurora, type RpcClient } from '../../lib/auroraApi'
type Schedule = { scheduleId: string; title: string; objective: string; intervalMinutes: number; nextRunAt: string; version: number; enabled: boolean }
export function ReadScheduleCard({client}: {client: RpcClient}) {
  const [items,setItems]=useState<Schedule[]>([])
  const [title,setTitle]=useState(''), [objective,setObjective]=useState(''), [interval,setIntervalValue]=useState('1440'), [start,setStart]=useState('')
  const [busy,setBusy]=useState(false), [note,setNote]=useState('')
  const load=useCallback(async()=>{ const r=await callAurora<{schedules:Schedule[]}>(client,'v1_list_read_schedules'); if(r.ok&&r.data)setItems(r.data.schedules); else setNote(r.message) },[client])
  useEffect(()=>{void load()},[load])
  async function save(item?: Schedule) {
    if(busy)return
    let date: string
    try { date=item?.nextRunAt ?? new Date(start).toISOString() } catch {setNote('시작 시각을 확인하세요.');return}
    setBusy(true)
    const r=await callAurora(client,'v1_save_read_schedule',{p_schedule_id:item?.scheduleId??null,p_title:item?.title??title,p_objective:item?.objective??objective,p_interval_minutes:item?.intervalMinutes??Number(interval),p_first_at:date,p_enabled:item?!item.enabled:true,p_expected_version:item?.version??null})
    setNote(r.message);if(r.ok){if(!item){setTitle('');setObjective('')}await load()}setBusy(false)
  }
  async function tick(){if(busy)return;setBusy(true);const r=await callAurora<{created:number}>(client,'v1_read_schedule_tick',{p_limit:20});setNote(r.ok&&r.data?'점검 완료: '+r.data.created+'건 생성':r.message);await load();setBusy(false)}
  return <section className="card" aria-labelledby="read-schedule-title"><h2 id="read-schedule-title" className="card-title">읽기 전용 반복 일정</h2>
  <p className="help">시간 간격으로 업무만 생성합니다. 외부 AI 앱을 실행하지 않습니다. Cron 자동 실행 여부는 별도 운영 확인이 필요합니다.</p>
  <form className="form" onSubmit={e=>{e.preventDefault();void save()}}>
    <div className="field">
      <label className="label" htmlFor="rs-title">업무 제목</label>
      <input id="rs-title" className="input" required maxLength={160} value={title} onChange={e=>setTitle(e.target.value)}/>
    </div>
    <div className="field">
      <label className="label" htmlFor="rs-objective">읽기 전용 목표</label>
      <textarea id="rs-objective" className="textarea" required maxLength={2000} value={objective} onChange={e=>setObjective(e.target.value)}/>
    </div>
    <div className="field">
      <label className="label" htmlFor="rs-interval">반복 간격 (분)</label>
      <input id="rs-interval" className="input" type="number" min={60} max={43200} required value={interval} onChange={e=>setIntervalValue(e.target.value)}/>
    </div>
    <div className="field">
      <label className="label" htmlFor="rs-start">첫 실행 시각 (브라우저 현지)</label>
      <input id="rs-start" className="input" type="datetime-local" required value={start} onChange={e=>setStart(e.target.value)}/>
    </div>
    <button type="submit" className="btn btn--primary" disabled={busy}>반복 일정 등록·활성화</button>
  </form>
  <ul className="list">{items.map(x=>(
    <li key={x.scheduleId} className="list-row">
      <span>{x.title} · {x.enabled?'활성':'중지'} · 다음 {x.nextRunAt} · {x.intervalMinutes}분</span>
      <button type="button" className="btn" disabled={busy} onClick={()=>void save(x)}>{x.enabled?'중지':'재활성화'}</button>
    </li>
  ))}</ul>
  <button type="button" className="btn" disabled={busy} onClick={()=>void tick()}>도래 일정 수동 점검</button>
  {note?<p role="status">{note}</p>:null}</section>
}
