import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import {
  auroraApi,
  type AgentSummary,
  type BindingSummary,
  type BindingVocabulary,
  type EntitySummary,
} from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { BindingStatusCard } from '../agent/BindingStatusCard'
import {
  availabilityBadge,
  availabilityLabel,
  formatTime,
  lifecycleBadge,
  lifecycleLabel,
} from '../agent/agentLabels'
import { CAPABILITY_CHECKS, BINDING_REGISTRATION_NOTE } from './capabilityMatrix'
import { CompactList, CompactRow, DetailList, DetailSheet } from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'

const FALLBACK_VOCABULARY: BindingVocabulary = {
  lifecycle: ['candidate', 'probation', 'active', 'reserve', 'disabled', 'eos'],
  availability: [
    'unknown',
    'available_observed',
    'busy',
    'waiting',
    'quota_exhausted_confirmed',
    'connection_error_confirmed',
    'stale',
    'blocked',
  ],
  terminalLifecycle: ['eos'],
}

type Busy = null | 'load' | 'update' | 'register'

interface UpdateForm {
  bindingId: string
  lifecycle: string
  availability: string
  reason: string
  confirmUserReenable: boolean
}

const EMPTY_FORM: UpdateForm = {
  bindingId: '',
  lifecycle: '',
  availability: '',
  reason: '',
  confirmUserReenable: false,
}

interface RegisterForm {
  appName: string
  appHandle: string
  provider: string
  url: string
  freePolicyUrl: string
  freePolicyCheckedAt: string
  accountLabel: string
  quotaGroup: string
  resetRule: string
  agentId: string
  lifecycle: 'candidate' | 'probation'
  mode: 'web_pull' | 'scheduled' | 'manual' | 'api'
  priority: string
  capabilities: string
  scheduleEvidence: string
}

const EMPTY_REGISTER: RegisterForm = {
  appName: '',
  appHandle: '',
  provider: '',
  url: '',
  freePolicyUrl: '',
  freePolicyCheckedAt: '',
  accountLabel: '',
  quotaGroup: '',
  resetRule: '',
  agentId: '',
  lifecycle: 'candidate',
  mode: 'web_pull',
  priority: '50',
  capabilities: '',
  scheduleEvidence: '',
}

/**
 * `/apps` — registered apps, accounts and binding state (§9.2, §9.3, §12.1).
 *
 * The page reads and updates state through the RPCs only: registration is a SQL
 * seed, not a UI insert. Availability is displayed as the last observation, and
 * the capability matrix is shown as what still has to be measured — never as a
 * claim that an app is connected.
 */
export function AppsPage() {
  const [env] = useState(() => resolvePublicEnv())
  const client = useMemo(() => {
    if (!env.configured) return null
    try {
      return getSupabaseClient(env)
    } catch {
      return null
    }
  }, [env])

  const [session, setSession] = useState<Session | null>(null)
  const [entity, setEntity] = useState<EntitySummary | null>(null)
  const [identityNote, setIdentityNote] = useState<string | null>(null)
  const [myBindings, setMyBindings] = useState<BindingSummary[]>([])
  const [myNote, setMyNote] = useState<string | null>(null)
  const [allBindings, setAllBindings] = useState<BindingSummary[]>([])
  const [allNote, setAllNote] = useState<string | null>(null)
  const [vocabulary, setVocabulary] = useState<BindingVocabulary>(FALLBACK_VOCABULARY)
  const [busy, setBusy] = useState<Busy>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<UpdateForm>(EMPTY_FORM)
  const [agents, setAgents] = useState<AgentSummary[]>([])
  const [registerForm, setRegisterForm] = useState<RegisterForm>(EMPTY_REGISTER)

  useEffect(() => {
    if (!client) return
    let active = true

    void client.auth
      .getSession()
      .then(({ data }) => {
        if (active) setSession(data.session)
      })
      .catch(() => {
        if (active) setIdentityNote('세션을 읽지 못했습니다. 새로고침 후 다시 시도하세요.')
      })

    const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (active) setSession(nextSession)
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [client])

  useEffect(() => {
    if (!client || !session) {
      setEntity(null)
      setMyBindings([])
      setAllBindings([])
      return
    }

    let active = true

    async function load() {
      setBusy('load')
      setIdentityNote(null)

      const who = await auroraApi.whoami(client as NonNullable<typeof client>)
      if (!active) return

      if (!who.ok || !who.data?.entity) {
        setEntity(null)
        setIdentityNote(who.message || '연결된 엔티티를 확인하지 못했습니다.')
        setBusy(null)
        return
      }

      setEntity(who.data.entity)

      const mine = await auroraApi.listMyBindings(client as NonNullable<typeof client>)
      if (!active) return

      if (mine.ok) {
        setMyBindings(mine.data?.bindings ?? [])
        setMyNote(null)
        if (mine.data?.vocabulary) setVocabulary(mine.data.vocabulary)
      } else {
        setMyBindings([])
        setMyNote(mine.message)
      }

      if (who.data.entity.role === 'admin') {
        const all = await auroraApi.listBindings(client as NonNullable<typeof client>)
        if (!active) return

        if (all.ok) {
          setAllBindings(all.data?.bindings ?? [])
          setAllNote(null)
          if (all.data?.vocabulary) setVocabulary(all.data.vocabulary)
        } else {
          setAllBindings([])
          setAllNote(all.message)
        }
      } else {
        setAllBindings([])
        setAllNote(null)
      }

      if (who.data.entity.role === 'admin') {
        const agentList = await auroraApi.listAgents(client as NonNullable<typeof client>)
        if (!active) return

        if (agentList.ok) {
          const nextAgents = agentList.data?.agents ?? []
          setAgents(nextAgents)
          setRegisterForm((prev) =>
            prev.agentId && nextAgents.some((agent) => agent.id === prev.agentId)
              ? prev
              : { ...prev, agentId: nextAgents[0]?.id ?? '' },
          )
        } else {
          setAgents([])
        }
      } else {
        setAgents([])
      }

      setBusy(null)
    }

    void load()

    return () => {
      active = false
    }
  }, [client, session])

  // Preselect the first binding so the admin form is usable without a click.
  useEffect(() => {
    if (allBindings.length === 0) return
    setForm((prev) =>
      prev.bindingId && allBindings.some((binding) => binding.id === prev.bindingId)
        ? prev
        : { ...prev, bindingId: allBindings[0].id },
    )
  }, [allBindings])

  function update<K extends keyof UpdateForm>(key: K, value: UpdateForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function updateRegister<K extends keyof RegisterForm>(key: K, value: RegisterForm[K]) {
    setRegisterForm((prev) => ({ ...prev, [key]: value }))
  }

  async function handleRegister() {
    if (!client) return

    setBusy('register')
    setMessage(null)
    setError(null)

    const result = await auroraApi.registerAppBinding(client, {
      app: {
        name: registerForm.appName.trim(),
        handle: registerForm.appHandle.trim(),
        provider: registerForm.provider.trim() || null,
        url: registerForm.url.trim() || null,
        freePolicyUrl: registerForm.freePolicyUrl.trim() || null,
        freePolicyCheckedAt: registerForm.freePolicyCheckedAt.trim() || null,
      },
      account: {
        label: registerForm.accountLabel.trim(),
        quotaGroup: registerForm.quotaGroup.trim() || null,
        resetRule: registerForm.resetRule.trim() || null,
      },
      binding: {
        agentId: registerForm.agentId,
        lifecycle: registerForm.lifecycle,
        mode: registerForm.mode,
        priority: Number(registerForm.priority),
        capabilities: registerForm.capabilities
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        scheduleEvidence: registerForm.scheduleEvidence.trim() || null,
      },
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      setMessage(
        `${result.message} ${result.data.app.name} / ${result.data.account.name} → ${result.data.binding.name} ` +
          `(${result.data.lifecycle})`,
      )
      setRegisterForm((prev) => ({
        ...prev,
        appName: '',
        appHandle: '',
        accountLabel: '',
        capabilities: '',
        scheduleEvidence: '',
      }))
      await reload()
      return
    }

    setError(`${result.message} (${result.code})`)
    await reload()
  }

  async function reload() {
    if (!client) return
    const mine = await auroraApi.listMyBindings(client)
    if (mine.ok) {
      setMyBindings(mine.data?.bindings ?? [])
      setMyNote(null)
    } else {
      setMyNote(mine.message)
    }

    if (entity?.role === 'admin') {
      const all = await auroraApi.listBindings(client)
      if (all.ok) {
        setAllBindings(all.data?.bindings ?? [])
        setAllNote(null)
      } else {
        setAllNote(all.message)
      }
    }
  }

  async function handleUpdate() {
    if (!client || !form.bindingId) return

    const selected = allBindings.find((binding) => binding.id === form.bindingId)
    setBusy('update')
    setMessage(null)
    setError(null)

    const result = await auroraApi.updateBindingState(client, {
      bindingId: form.bindingId,
      lifecycle: form.lifecycle || null,
      availability: form.availability || null,
      reason: form.reason.trim() || null,
      expectedVersion: selected?.version ?? null,
      confirmUserReenable: form.confirmUserReenable,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      setMessage(
        `${result.message} ${result.data.fromLifecycle ?? '—'} → ${result.data.toLifecycle ?? '—'} · ` +
          `${result.data.fromAvailability} → ${result.data.toAvailability} (version ${result.data.binding.version}).`,
      )
      setForm((prev) => ({ ...prev, lifecycle: '', availability: '', reason: '', confirmUserReenable: false }))
      await reload()
      return
    }

    setError(`${result.message} (${result.code})`)
    await reload()
  }

  const envNote = env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing
  const detail = useDetailSelection()
  const selectedAllBinding = allBindings.find((binding) => binding.id === detail.selectedId) ?? null
  const selectedBinding = allBindings.find((binding) => binding.id === form.bindingId) ?? null
  const needsConfirm = selectedBinding?.userDisabled === true && selectedBinding.lifecycle === 'disabled'

  return (
    <>
      <section className="page-head" aria-labelledby="apps-title">
        <p className="page-eyebrow">연결 · 앱·바인딩</p>
        <h1 id="apps-title" className="page-title">
          어떤 앱이 어떤 계정으로 연결되어 있나
        </h1>
        <p className="page-lead">
          앱·계정·바인딩과 가용 상태를 조회합니다. lifecycle은 연결 허용 여부, availability는 최근 관측값이며
          둘은 별개로 저장됩니다. 이 화면은 표를 직접 쓰지 않고 v1 RPC만 호출합니다.
        </p>

        {!env.configured ? (
          <p className="notice notice--warn">{envNote}</p>
        ) : session ? (
          <p className={identityNote ? 'notice notice--warn' : 'notice notice--ok'}>
            {identityNote
              ? identityNote
              : entity
                ? `Supabase Auth 세션 확인 · 엔티티 ${entity.name} (${entity.role})`
                : 'Supabase Auth 세션 확인 · 엔티티 조회 중'}
          </p>
        ) : (
          <p className="notice notice--warn">
            로그인 전입니다. <Link to="/login">/login</Link>에서 로그인하면 연결 상태를 볼 수 있습니다.
          </p>
        )}
      </section>

      {error ? (
        <p className="notice notice--warn" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="notice notice--ok" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}

      <BindingStatusCard
        bindings={myBindings}
        note={myNote}
        emptyText="이 계정에 연결된 바인딩이 없습니다. 관리자 SQL 시드로 앱·계정·바인딩을 등록하면 여기에 나타납니다."
      />

      {entity?.role === 'admin' ? (
        <>
          <section className="card" aria-labelledby="all-bindings-title">
            <div className="card-head">
              <h2 className="card-title" id="all-bindings-title">
                전체 바인딩 관제
              </h2>
              <span className={`badge ${allNote ? 'badge--warn' : 'badge--ok'}`}>
                {allNote ? '조회 오류' : `${allBindings.length}건`}
              </span>
            </div>

            {allNote ? (
              <p className="error-text" role="alert">
                전체 바인딩을 읽지 못했습니다. {allNote}
              </p>
            ) : null}

            {!allNote && allBindings.length === 0 ? (
              <p className="card-text">
                등록된 바인딩이 없습니다. {BINDING_REGISTRATION_NOTE}
              </p>
            ) : null}

            {allBindings.length > 0 ? (
              <CompactList label="전체 바인딩 목록">
                {allBindings.map((binding) => (
                  <CompactRow
                    key={binding.id}
                    title={binding.name}
                    status={{ label: lifecycleLabel(binding.lifecycle), tone: lifecycleBadge(binding.lifecycle) }}
                    meta={[
                      `${binding.agentName ?? '에이전트 미지정'} → ${binding.appName ?? '앱 미지정'} / ${binding.accountLabel ?? '계정 미지정'}`,
                      `가용성 ${availabilityLabel(binding.availability)} · 접속 ${formatTime(binding.lastContactAt)}`,
                    ]}
                    open={detail.selectedId === binding.id}
                    onOpen={detail.openFrom(binding.id)}
                  />
                ))}
              </CompactList>
            ) : null}

            {selectedAllBinding ? (
              <DetailSheet
                eyebrow="앱 바인딩"
                title={selectedAllBinding.name}
                meta={`${selectedAllBinding.agentName ?? '에이전트 미지정'} → ${selectedAllBinding.appName ?? '앱 미지정'} / ${selectedAllBinding.accountLabel ?? '계정 미지정'}`}
                badge={
                  <span className={`badge ${availabilityBadge(selectedAllBinding.availability)}`}>
                    {availabilityLabel(selectedAllBinding.availability)}
                  </span>
                }
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                <DetailList
                  items={[
                    { label: '생애주기', value: lifecycleLabel(selectedAllBinding.lifecycle) },
                    { label: '가용성', value: availabilityLabel(selectedAllBinding.availability) },
                    { label: '실행 방식', value: selectedAllBinding.mode ?? '미확인' },
                    { label: '바인딩 ID', value: <span className="code-inline">{selectedAllBinding.id}</span> },
                    { label: '버전', value: `v${selectedAllBinding.version}` },
                    { label: '마지막 관측', value: formatTime(selectedAllBinding.availabilityObservedAt) },
                    { label: '마지막 접속', value: formatTime(selectedAllBinding.lastContactAt) },
                    {
                      label: '예약 증거',
                      value: selectedAllBinding.scheduleEvidence ?? '기록 없음 — 앱 자체 예약은 이 화면이 알 수 없습니다',
                    },
                    { label: '사용자 상태', value: selectedAllBinding.userDisabled ? '사용자가 끈 상태' : '사용자가 끄지 않음' },
                  ]}
                />
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setForm((prev) => ({ ...prev, bindingId: selectedAllBinding.id }))
                      detail.close()
                    }}
                  >
                    상태 변경에 선택
                  </button>
                </div>
              </DetailSheet>
            ) : null}
          </section>

          <section className="card" aria-labelledby="register-binding-title">
            <div className="card-head">
              <h2 className="card-title" id="register-binding-title">
                새 앱·계정·바인딩 등록
              </h2>
              <span className="badge badge--ok">admin 전용</span>
            </div>
            <p className="card-text">
              새 앱은 후보(candidate)나 수습(probation)으로만 등록합니다. 무료 정책 확인일과 예약 증거를
              함께 남기고, 저위험 업무로 검증한 뒤 active로 올립니다. 인증 정보 본문은 저장하지 않습니다.
            </p>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-app-name">
                  앱 이름
                </label>
                <input
                  id="register-app-name"
                  className="input"
                  value={registerForm.appName}
                  maxLength={120}
                  onChange={(event) => updateRegister('appName', event.target.value)}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="register-app-handle">
                  안정 식별자(handle)
                </label>
                <input
                  id="register-app-handle"
                  className="input"
                  value={registerForm.appHandle}
                  maxLength={32}
                  placeholder="예: new-app"
                  onChange={(event) => updateRegister('appHandle', event.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-provider">
                  제공사
                </label>
                <input
                  id="register-provider"
                  className="input"
                  value={registerForm.provider}
                  onChange={(event) => updateRegister('provider', event.target.value)}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="register-url">
                  공식 URL
                </label>
                <input
                  id="register-url"
                  className="input"
                  value={registerForm.url}
                  onChange={(event) => updateRegister('url', event.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-free-policy">
                  무료 정책 출처
                </label>
                <input
                  id="register-free-policy"
                  className="input"
                  value={registerForm.freePolicyUrl}
                  onChange={(event) => updateRegister('freePolicyUrl', event.target.value)}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="register-free-checked">
                  무료 정책 확인일
                </label>
                <input
                  id="register-free-checked"
                  className="input"
                  type="date"
                  value={registerForm.freePolicyCheckedAt}
                  onChange={(event) => updateRegister('freePolicyCheckedAt', event.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-account">
                  계정 label
                </label>
                <input
                  id="register-account"
                  className="input"
                  value={registerForm.accountLabel}
                  maxLength={120}
                  onChange={(event) => updateRegister('accountLabel', event.target.value)}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="register-quota">
                  quota group
                </label>
                <input
                  id="register-quota"
                  className="input"
                  value={registerForm.quotaGroup}
                  onChange={(event) => updateRegister('quotaGroup', event.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label className="label" htmlFor="register-reset">
                한도 초기화 규칙 (아는 경우만)
              </label>
              <input
                id="register-reset"
                className="input"
                value={registerForm.resetRule}
                onChange={(event) => updateRegister('resetRule', event.target.value)}
              />
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-agent">
                  에이전트
                </label>
                <select
                  id="register-agent"
                  className="select"
                  value={registerForm.agentId}
                  onChange={(event) => updateRegister('agentId', event.target.value)}
                  disabled={agents.length === 0}
                >
                  {agents.length === 0 ? <option value="">등록된 에이전트 없음</option> : null}
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name} ({agent.status})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="register-lifecycle">
                  초기 lifecycle
                </label>
                <select
                  id="register-lifecycle"
                  className="select"
                  value={registerForm.lifecycle}
                  onChange={(event) =>
                    updateRegister('lifecycle', event.target.value as RegisterForm['lifecycle'])
                  }
                >
                  <option value="candidate">후보 (candidate)</option>
                  <option value="probation">수습 (probation)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-mode">
                  연결 방식
                </label>
                <select
                  id="register-mode"
                  className="select"
                  value={registerForm.mode}
                  onChange={(event) => updateRegister('mode', event.target.value as RegisterForm['mode'])}
                >
                  <option value="web_pull">웹 가져오기 (web_pull)</option>
                  <option value="scheduled">예약 (scheduled)</option>
                  <option value="manual">수동 (manual)</option>
                  <option value="api">API</option>
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="register-priority">
                  우선순위
                </label>
                <input
                  id="register-priority"
                  className="input"
                  type="number"
                  min={0}
                  max={100}
                  value={registerForm.priority}
                  onChange={(event) => updateRegister('priority', event.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label className="label" htmlFor="register-capabilities">
                능력 (쉼표 구분)
              </label>
              <input
                id="register-capabilities"
                className="input"
                value={registerForm.capabilities}
                placeholder="예: read_public, submit_form"
                onChange={(event) => updateRegister('capabilities', event.target.value)}
              />
            </div>

            <div className="field">
              <label className="label" htmlFor="register-schedule">
                예약 증거
              </label>
              <input
                id="register-schedule"
                className="input"
                value={registerForm.scheduleEvidence}
                maxLength={200}
                placeholder="예: not_tested"
                onChange={(event) => updateRegister('scheduleEvidence', event.target.value)}
              />
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void handleRegister()}
                disabled={
                  busy !== null ||
                  agents.length === 0 ||
                  !registerForm.appName.trim() ||
                  !registerForm.appHandle.trim() ||
                  !registerForm.accountLabel.trim()
                }
              >
                {busy === 'register' ? '등록 중…' : '등록'}
              </button>
            </div>
          </section>

          <section className="card" aria-labelledby="update-binding-title">
            <div className="card-head">
              <h2 className="card-title" id="update-binding-title">
                바인딩 상태 변경
              </h2>
              <span className="badge badge--ok">admin 전용</span>
            </div>
            <p className="card-text">
              사용자가 끈 바인딩은 명시적인 재활성 확인 없이 켜지지 않고, EOS로 종료된 바인딩은 되살리지
              않습니다(새 바인딩 등록). 모든 변경은 감사 event로 남습니다.
            </p>

            <div className="field">
              <label className="label" htmlFor="binding-select">
                바인딩
              </label>
              <select
                id="binding-select"
                name="bindingId"
                className="select"
                value={form.bindingId}
                onChange={(event) => update('bindingId', event.target.value)}
                disabled={allBindings.length === 0}
              >
                {allBindings.length === 0 ? <option value="">등록된 바인딩 없음</option> : null}
                {allBindings.map((binding) => (
                  <option key={binding.id} value={binding.id}>
                    {binding.name} ({binding.agentName ?? '—'} · {binding.lifecycle ?? '—'})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="binding-lifecycle">
                  lifecycle
                </label>
                <select
                  id="binding-lifecycle"
                  name="lifecycle"
                  className="select"
                  value={form.lifecycle}
                  onChange={(event) => update('lifecycle', event.target.value)}
                >
                  <option value="">변경 안 함</option>
                  {vocabulary.lifecycle.map((value) => (
                    <option key={value} value={value}>
                      {lifecycleLabel(value)} ({value})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="binding-availability">
                  availability
                </label>
                <select
                  id="binding-availability"
                  name="availability"
                  className="select"
                  value={form.availability}
                  onChange={(event) => update('availability', event.target.value)}
                >
                  <option value="">변경 안 함</option>
                  {vocabulary.availability.map((value) => (
                    <option key={value} value={value}>
                      {availabilityLabel(value)} ({value})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label className="label" htmlFor="binding-reason">
                사유
              </label>
              <textarea
                id="binding-reason"
                name="reason"
                className="textarea"
                maxLength={1000}
                value={form.reason}
                onChange={(event) => update('reason', event.target.value)}
                aria-describedby="binding-reason-help"
              />
              <p className="help" id="binding-reason-help">
                확인한 근거를 적습니다. 한도 소진·연결 오류는 명시적 증거가 있을 때만 관측값으로 기록합니다.
              </p>
            </div>

            <div className="field">
              <label className="label" htmlFor="binding-confirm">
                <input
                  id="binding-confirm"
                  name="confirmUserReenable"
                  type="checkbox"
                  checked={form.confirmUserReenable}
                  onChange={(event) => update('confirmUserReenable', event.target.checked)}
                />{' '}
                사용자가 끈 바인딩을 명시적으로 다시 켭니다
              </label>
              <p className="help">
                {needsConfirm
                  ? '선택한 바인딩은 사용자가 비활성화했습니다. 다시 켜려면 이 확인이 필요합니다.'
                  : '사용자 비활성 상태가 아니면 필요 없습니다.'}
              </p>
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void handleUpdate()}
                disabled={
                  !form.bindingId ||
                  busy !== null ||
                  (!form.lifecycle && !form.availability) ||
                  (needsConfirm &&
                    form.lifecycle !== '' &&
                    form.lifecycle !== 'disabled' &&
                    !form.confirmUserReenable)
                }
              >
                {busy === 'update' ? '적용하는 중…' : '상태 적용'}
              </button>
            </div>
          </section>
        </>
      ) : null}

      <section className="card" aria-labelledby="matrix-title">
        <div className="card-head">
          <h2 className="card-title" id="matrix-title">
            앱 실측 체크리스트
          </h2>
          <span className="badge badge--muted">증거 없이는 verified 없음</span>
        </div>
        <p className="card-text">
          앱별 판정은 <span className="code-inline">docs/APP_CAPABILITY_MATRIX.md</span>에 증거(링크·스크린샷
          경로·event ID·관측 시각)와 함께 기록합니다. 판정 값은 verified · failed · unsupported ·
          not_tested 네 가지뿐이고, 이 화면은 아직 어떤 앱도 verified로 만들지 않습니다.
        </p>
        <ul className="list">
          {CAPABILITY_CHECKS.map((check) => (
            <li key={check.code}>
              <span className="code-inline">{check.code}</span> <strong>{check.label}</strong> — {check.meaning}
            </li>
          ))}
        </ul>
        <p className="help">{BINDING_REGISTRATION_NOTE}</p>
        <div className="btn-row">
          <Link className="btn" to="/agent">
            AI 워커 화면 열기
          </Link>
        </div>
      </section>
    </>
  )
}
