import { useRef, useState, type FormEvent } from 'react'
import { auroraApi, type PlanGraphInput, type PlanNodeInput, type RpcClient, type TaskSummary } from '../../lib/auroraApi'
import { requestIdFor, stablePayload, type PendingRequest } from '../../lib/requestId'
import { draftKey, type DraftIdentity } from './draftStorage'

type NodeDraft = {
  key: string; title: string; kind: PlanNodeInput['kind']; objective: string;
  risk: NonNullable<PlanNodeInput['risk']>; verification: string; depends: string;
  target: string; capabilities: string; priority: string;
  difficulty: NonNullable<PlanNodeInput['difficulty']>; due: string;
  constraints: string; acceptance: string; actions: string
}
type PlanDraft = { goal: string; output: string; nodes: NodeDraft[] }
const MAX_NODES = 12
const emptyNode = (key: string): NodeDraft => ({
  key, title: '', kind: 'EXECUTE', objective: '', risk: 'LOW', verification: '0',
  depends: '', target: '', capabilities: '', priority: '', difficulty: 'MEDIUM', due: '',
  constraints: '', acceptance: '', actions: '',
})
const split = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
const storageKey = (identity: DraftIdentity) => draftKey(identity) + ':plan'
export function clearPlanDraft(identity: DraftIdentity) {
  try { localStorage.removeItem(storageKey(identity)) } catch { /* storage unavailable */ }
}

function load(identity: DraftIdentity, objective: string): { draft: PlanDraft; pending: PendingRequest | null } {
  const fallback = { draft: { goal: objective, output: '', nodes: [emptyNode('task-1')] }, pending: null }
  try {
    const raw = localStorage.getItem(storageKey(identity))
    if (!raw || raw.length > 100_000) return fallback
    const value = JSON.parse(raw) as { draft?: PlanDraft; pending?: PendingRequest }
    const d = value.draft
    if (!d || typeof d.goal !== 'string' || typeof d.output !== 'string' || !Array.isArray(d.nodes)
      || d.nodes.length < 1 || d.nodes.length > MAX_NODES) return fallback
    const keys = Object.keys(emptyNode(''))
    if (d.nodes.some((n) => !n || keys.some((k) => typeof n[k as keyof NodeDraft] !== 'string')
      || !['EXECUTE', 'VERIFY', 'SYNTHESIZE'].includes(n.kind)
      || !['LOW', 'MEDIUM', 'HIGH', 'BLOCKED'].includes(n.risk)
      || !['LOW', 'MEDIUM', 'HIGH'].includes(n.difficulty))) return fallback
    const p = value.pending
    return { draft: d, pending: p && typeof p.key === 'string' && typeof p.id === 'string'
      && /^[0-9a-f-]{36}$/i.test(p.id) ? p : null }
  } catch { return fallback }
}

export function buildPlanGraph(draft: PlanDraft): PlanGraphInput {
  const keys = draft.nodes.map((n) => n.key.trim())
  if (!draft.goal.trim()) throw new Error('상위 목표를 입력하세요.')
  if (keys.some((k) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(k)) || new Set(keys).size !== keys.length)
    throw new Error('업무 키는 영문 소문자·숫자·하이픈·밑줄로 작성하며 중복할 수 없습니다.')
  const nodes = draft.nodes.map((n): PlanNodeInput => {
    const key = n.key.trim(), deps = split(n.depends)
    if (!n.title.trim() || !n.objective.trim()) throw new Error(key + ': 제목과 구체적인 지시가 필요합니다.')
    if (deps.some((d) => !keys.includes(d) || d === key)) throw new Error(key + ': 선행 업무 키가 올바르지 않습니다.')
    if (n.kind === 'VERIFY' && (!deps.includes(n.target.trim()) || n.target.trim() === key))
      throw new Error(key + ': 검증 대상은 선행 업무에 포함되어야 합니다.')
    const priority = n.priority.trim() === '' ? undefined : Number(n.priority)
    if (priority !== undefined && (!Number.isInteger(priority) || priority < 0 || priority > 100))
      throw new Error(key + ': 우선순위는 0~100 정수입니다.')
    const verification = Number(n.verification)
    if (!Number.isInteger(verification) || verification < 0 || verification > 4) throw new Error(key + ': 검증 수준 오류')
    const due = n.due ? new Date(n.due).toISOString() : undefined
    return { key, title: n.title.trim(), kind: n.kind, objective: n.objective.trim(), risk: n.risk,
      verification_level: verification, depends_on: deps, required_capabilities: split(n.capabilities),
      ...(n.kind === 'VERIFY' ? { verify_target: n.target.trim() } : {}),
      ...(priority === undefined ? {} : { priority }), difficulty: n.difficulty,
      ...(due ? { due_at: due } : {}), constraints: lines(n.constraints),
      acceptance: lines(n.acceptance), allowed_actions: lines(n.actions) }
  })
  const visited = new Set<string>(), stack = new Set<string>()
  function visit(key: string) {
    if (stack.has(key)) throw new Error('순환 의존성: ' + key)
    if (visited.has(key)) return
    stack.add(key)
    for (const dep of nodes.find((n) => n.key === key)?.depends_on ?? []) visit(dep)
    stack.delete(key); visited.add(key)
  }
  for (const key of keys) visit(key)
  return { goal: draft.goal.trim(), expected_final_output: draft.output.trim(), nodes }
}

export function PlanSubmitCard({ client, task, identity, enabled, onSubmitted }: {
  client: RpcClient | null; task: TaskSummary; identity: DraftIdentity; enabled: boolean;
  onSubmitted: () => Promise<void>
}) {
  const [initial] = useState(() => load(identity, task.objective ?? ''))
  const [draft, setDraft] = useState(initial.draft)
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const pending = useRef<PendingRequest | null>(initial.pending)
  const inFlight = useRef(false)
  function persist(next: PlanDraft, request = pending.current) {
    try {
      localStorage.setItem(storageKey(identity), JSON.stringify({ draft: next, pending: request }))
      return true
    } catch { return false }
  }
  function change(next: PlanDraft) { setDraft(next); setMessage(''); setError('') }
  function update(index: number, field: keyof NodeDraft, value: string) {
    change({ ...draft, nodes: draft.nodes.map((n, i) => i === index ? { ...n, [field]: value } : n) })
  }
  function add() {
    let i = 1
    while (draft.nodes.some((n) => n.key === 'task-' + i)) i += 1
    change({ ...draft, nodes: [...draft.nodes, emptyNode('task-' + i)] })
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!client || !enabled || inFlight.current || submitted) return
    setError(''); setMessage('')
    let graph: PlanGraphInput
    try { graph = buildPlanGraph(draft) } catch (e) { setError(e instanceof Error ? e.message : '계획 입력 오류'); return }
    const key = stablePayload({ taskId: task.id, graph })
    pending.current = requestIdFor(pending.current, key)
    persist(draft)
    inFlight.current = true; setBusy(true)
    try {
      const result = await auroraApi.submitPlan(client, {
        taskId: task.id, graph, requestId: pending.current.id, expectedVersion: task.version,
      })
      if (result.ok && result.data) {
        pending.current = null
        clearPlanDraft(identity)
        setSubmitted(true)
        setMessage('계획 등록 완료: 하위 업무 ' + result.data.createdCount + '개 · 보고서 ' + result.data.reportId)
        await onSubmitted()
      } else {
        setError(result.message + ' (' + result.code + ')')
        // Only definitive server conflicts/validation errors need a fresh attempt.
        if (['CONFLICT', 'VALIDATION_ERROR', 'FORBIDDEN', 'PROTECT_MODE', 'BLOCKED'].includes(result.code)) {
          pending.current = null; persist(draft)
        }
      }
    } catch { setError('제출 응답을 확인하지 못했습니다. 같은 내용으로 다시 시도하세요.') }
    finally { inFlight.current = false; setBusy(false) }
  }
  const disabled = !enabled || busy || submitted
  return (
    <section className="card" aria-labelledby="plan-submit-title">
      <h2 className="card-title" id="plan-submit-title">기획 업무 제출 (PLAN)</h2>
      <p className="help">업무 키를 사용해 선행 관계를 설정합니다. 허용 행동은 제안일 뿐이며 서버 승인 정책이 우선합니다.</p>
      <form className="form" onSubmit={(e) => void submit(e)}>
        <fieldset disabled={disabled} className="form">
          <div className="field">
            <label className="label" htmlFor="plan-goal">상위 목표</label>
            <textarea id="plan-goal" className="textarea" maxLength={2000} required value={draft.goal} onChange={(e) => change({ ...draft, goal: e.target.value })} />
          </div>
          <div className="field">
            <label className="label" htmlFor="plan-output">최종 보고서 조건</label>
            <textarea id="plan-output" className="textarea" maxLength={2000} value={draft.output} onChange={(e) => change({ ...draft, output: e.target.value })} />
          </div>
          {draft.nodes.map((n, index) => {
            const prefix = 'plan-node-' + index
            const fields: { key: keyof NodeDraft; label: string; max: number }[] = [
              { key: 'key', label: '업무 키', max: 32 }, { key: 'title', label: '업무 제목', max: 200 },
              { key: 'depends', label: '선행 업무 키 (쉼표 구분)', max: 500 },
              { key: 'capabilities', label: '필수 능력 (쉼표 구분)', max: 500 },
            ]
            return (
              <fieldset key={index} className="card form">
                <legend>하위 업무 {index + 1}</legend>
                {fields.map((f) => <div className="field" key={f.key}><label className="label" htmlFor={prefix + '-' + f.key}>{f.label}</label><input className="input" id={prefix + '-' + f.key} value={n[f.key]} maxLength={f.max} required={f.key === 'key' || f.key === 'title'} onChange={(e) => update(index, f.key, e.target.value)} /></div>)}
                <div className="field">
                  <label className="label" htmlFor={prefix + '-kind'}>업무 유형</label>
                  <select className="select" id={prefix + '-kind'} value={n.kind} onChange={(e) => update(index, 'kind', e.target.value)}>
                    <option value="EXECUTE">실행</option><option value="VERIFY">독립 검증</option><option value="SYNTHESIZE">종합보고</option>
                  </select>
                </div>
                {n.kind === 'VERIFY' && (
                  <div className="field">
                    <label className="label" htmlFor={prefix + '-target'}>검증 대상 업무 키</label>
                    <input className="input" id={prefix + '-target'} required maxLength={32} value={n.target} onChange={(e) => update(index, 'target', e.target.value)} />
                  </div>
                )}
                {([{ key: 'objective', label: '구체적인 업무 지시', max: 2000 }, { key: 'constraints', label: '제약 (줄마다 하나)', max: 2000 }, { key: 'acceptance', label: '제출 조건 (줄마다 하나)', max: 2000 }, { key: 'actions', label: '허용 행동 제안 (줄마다 하나)', max: 2000 }] as const).map((f) => <div className="field" key={f.key}><label className="label" htmlFor={prefix + '-' + f.key}>{f.label}</label><textarea className="textarea" id={prefix + '-' + f.key} value={n[f.key]} maxLength={f.max} required={f.key === 'objective'} onChange={(e) => update(index, f.key, e.target.value)} /></div>)}
                <div className="grid grid-2">
                  <div className="field"><label className="label" htmlFor={prefix + '-risk'}>위험도</label><select className="select" id={prefix + '-risk'} value={n.risk} onChange={(e) => update(index, 'risk', e.target.value)}>{['LOW','MEDIUM','HIGH','BLOCKED'].map((v) => <option key={v}>{v}</option>)}</select></div>
                  <div className="field"><label className="label" htmlFor={prefix + '-difficulty'}>난이도</label><select className="select" id={prefix + '-difficulty'} value={n.difficulty} onChange={(e) => update(index, 'difficulty', e.target.value)}>{['LOW','MEDIUM','HIGH'].map((v) => <option key={v}>{v}</option>)}</select></div>
                  <div className="field"><label className="label" htmlFor={prefix + '-verify'}>검증 수준 (0~4)</label><input className="input" type="number" min={0} max={4} step={1} id={prefix + '-verify'} value={n.verification} onChange={(e) => update(index, 'verification', e.target.value)} /></div>
                  <div className="field"><label className="label" htmlFor={prefix + '-priority'}>우선순위 (0~100, 공란은 상속)</label><input className="input" type="number" min={0} max={100} step={1} id={prefix + '-priority'} value={n.priority} onChange={(e) => update(index, 'priority', e.target.value)} /></div>
                  <div className="field"><label className="label" htmlFor={prefix + '-due'}>마감 (브라우저 현지 시각)</label><input className="input" type="datetime-local" id={prefix + '-due'} value={n.due} onChange={(e) => update(index, 'due', e.target.value)} /></div>
                </div>
                <button type="button" className="btn" disabled={draft.nodes.length <= 1} onClick={() => change({ ...draft, nodes: draft.nodes.filter((_, i) => i !== index) })}>하위 업무 {index + 1} 삭제</button>
              </fieldset>
            )
          })}
          <div className="btn-row">
            <button className="btn" type="button" disabled={draft.nodes.length >= MAX_NODES} onClick={add}>하위 업무 추가</button>
            <button className="btn" type="button" onClick={() => setMessage(persist(draft) ? '기획 초안을 이 계정·업무에 임시 저장했습니다.' : '브라우저 저장소를 사용할 수 없습니다.')}>기획 초안 임시 저장</button>
            <button className="btn btn--primary" type="submit">{busy ? '등록 중…' : '계획 등록'}</button>
          </div>
        </fieldset>
      </form>
      {!enabled ? <p className="help">본인이 선점한 유효한 PLAN 업무에서만 등록 가능합니다.</p> : null}
      {message ? <p role="status" className="help">{message}</p> : null}
      {error ? <p role="alert" className="error-text">{error}</p> : null}
    </section>
  )
}
