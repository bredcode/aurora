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
  modeLabel,
} from '../agent/agentLabels'
import { CAPABILITY_CHECKS } from './capabilityMatrix'
import { formatAgo } from '../admin/labels'
import {
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  FoldCard,
  FormDisclosure,
  PageHeader,
  TechnicalDetails,
} from '../admin/ui'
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
  lifecycle: string
  availability: string
  reason: string
  confirmUserReenable: boolean
}

const EMPTY_FORM: UpdateForm = {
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
 * The page reads, registers and updates through the RPCs only. The state of one
 * connection is changed inside its own sheet, so the change cannot land on another
 * one picked from a list (A45). Availability is the last observation, and the
 * checklist is what still has to be measured — never a claim that an app is connected.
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

  const detail = useDetailSelection()
  const selected = allBindings.find((binding) => binding.id === detail.selectedId) ?? null

  // A half-filled change belongs to the connection it was typed for.
  useEffect(() => setForm(EMPTY_FORM), [detail.selectedId])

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
        `${result.message} ${result.data.app.name} / ${result.data.account.name} (${lifecycleLabel(result.data.lifecycle)})`,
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
    if (!client || !selected) return

    setBusy('update')
    setMessage(null)
    setError(null)

    const result = await auroraApi.updateBindingState(client, {
      bindingId: selected.id,
      lifecycle: form.lifecycle || null,
      availability: form.availability || null,
      reason: form.reason.trim() || null,
      expectedVersion: selected.version,
      confirmUserReenable: form.confirmUserReenable,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      setMessage(
        `${result.message} 단계 ${lifecycleLabel(result.data.fromLifecycle)} → ${lifecycleLabel(result.data.toLifecycle)} · ` +
          `상태 ${availabilityLabel(result.data.fromAvailability)} → ${availabilityLabel(result.data.toAvailability)}`,
      )
      detail.close()
      await reload()
      return
    }

    setError(`${result.message} (${result.code})`)
    await reload()
  }

  const envNote = env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing
  const needsConfirm = selected?.userDisabled === true && selected.lifecycle === 'disabled'

  return (
    <>
      <PageHeader
        title="앱 연결"
        lead="어떤 AI 앱이 어떤 계정으로 연결되어 있는지 보고, 새로 등록하거나 끕니다. ‘단계’는 일을 맡겨도 되는지, ‘상태’는 마지막으로 확인한 모습입니다."
      />
      {!env.configured ? (
        <p className="notice notice--warn">{envNote}</p>
      ) : identityNote ? (
        <p className="notice notice--warn">{identityNote}</p>
      ) : session ? null : (
        <p className="notice notice--warn">
          로그인이 필요합니다. <Link to="/login">로그인</Link>
        </p>
      )}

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

      {/* An administrator does not run tasks: the card is for the AI's own account. */}
      {entity?.role === 'admin' && myBindings.length === 0 && !myNote ? null : (
        <BindingStatusCard bindings={myBindings} note={myNote} />
      )}

      {entity?.role === 'admin' ? (
        <>
          <section className="card" aria-labelledby="all-bindings-title">
            <div className="card-head">
              <h2 className="card-title" id="all-bindings-title">
                연결된 AI 앱
              </h2>
              <span className={`badge ${allNote ? 'badge--warn' : 'badge--ok'}`}>
                {allNote ? '조회 오류' : `${allBindings.length}건`}
              </span>
            </div>

            {allNote ? (
              <p className="error-text" role="alert">
                연결 목록을 읽지 못했습니다. {allNote}
              </p>
            ) : null}

            {!allNote && allBindings.length === 0 ? (
              <p className="card-text">아직 연결된 앱이 없습니다. 아래 ‘새 앱 연결 등록’에서 추가하세요.</p>
            ) : null}

            {allBindings.length > 0 ? (
              <CompactList label="연결된 AI 앱 목록">
                {allBindings.map((binding) => (
                  <CompactRow
                    key={binding.id}
                    title={binding.agentName ?? binding.name}
                    status={{
                      label: lifecycleLabel(binding.lifecycle),
                      tone: lifecycleBadge(binding.lifecycle),
                    }}
                    meta={[
                      [binding.appName ?? '앱 미지정', binding.accountLabel].filter(Boolean).join(' · '),
                      availabilityLabel(binding.availability),
                      `접속 ${formatAgo(binding.lastContactAt)}`,
                    ]}
                    open={detail.selectedId === binding.id}
                    onOpen={detail.openFrom(binding.id)}
                  />
                ))}
              </CompactList>
            ) : null}
          </section>

          {selected ? (
            <DetailSheet
              eyebrow="앱 연결"
              title={selected.agentName ?? selected.name}
              meta={[selected.appName ?? '앱 미지정', selected.accountLabel].filter(Boolean).join(' · ')}
              badge={
                <span className={`badge ${availabilityBadge(selected.availability)}`}>
                  {availabilityLabel(selected.availability)}
                </span>
              }
              onClose={detail.close}
              returnFocusRef={detail.triggerRef}
            >
              {error ? (
                <p className="notice notice--warn" role="alert">
                  {error}
                </p>
              ) : null}
              <DetailList
                items={[
                  { label: '단계', value: lifecycleLabel(selected.lifecycle) },
                  { label: '상태', value: availabilityLabel(selected.availability) },
                  { label: '마지막 접속', value: formatTime(selected.lastContactAt) },
                  { label: '상태 확인', value: formatTime(selected.availabilityObservedAt) },
                  { label: '일하는 방식', value: modeLabel(selected.mode) },
                  ...(selected.userDisabled ? [{ label: '참고', value: '관리자가 직접 끈 연결입니다' }] : []),
                ]}
              />

              <FormDisclosure title="단계·상태 바꾸기">
                <div className="field">
                  <label className="label" htmlFor="binding-lifecycle">
                    단계
                  </label>
                  <select
                    id="binding-lifecycle"
                    className="select"
                    value={form.lifecycle}
                    onChange={(event) => update('lifecycle', event.target.value)}
                  >
                    <option value="">그대로 두기</option>
                    {vocabulary.lifecycle.map((value) => (
                      <option key={value} value={value}>
                        {lifecycleLabel(value)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="binding-availability">
                    확인한 상태
                  </label>
                  <select
                    id="binding-availability"
                    className="select"
                    value={form.availability}
                    onChange={(event) => update('availability', event.target.value)}
                  >
                    <option value="">그대로 두기</option>
                    {vocabulary.availability.map((value) => (
                      <option key={value} value={value}>
                        {availabilityLabel(value)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="binding-reason">
                    사유
                  </label>
                  <textarea
                    id="binding-reason"
                    className="textarea"
                    rows={2}
                    maxLength={1000}
                    value={form.reason}
                    onChange={(event) => update('reason', event.target.value)}
                    aria-describedby="binding-reason-help"
                  />
                  <p className="help" id="binding-reason-help">
                    확인한 근거를 적어 주세요. 바꾼 기록은 모두 남습니다. ‘종료’한 연결은 다시 살릴 수
                    없습니다.
                  </p>
                </div>
                {needsConfirm ? (
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={form.confirmUserReenable}
                      onChange={(event) => update('confirmUserReenable', event.target.checked)}
                    />
                    직접 껐던 연결을 다시 켜는 것이 맞습니다
                  </label>
                ) : null}
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void handleUpdate()}
                  disabled={
                    busy !== null ||
                    (!form.lifecycle && !form.availability) ||
                    (needsConfirm &&
                      form.lifecycle !== '' &&
                      form.lifecycle !== 'disabled' &&
                      !form.confirmUserReenable)
                  }
                >
                  {busy === 'update' ? '적용하는 중…' : '적용'}
                </button>
              </FormDisclosure>

              <TechnicalDetails>
                <DetailList
                  items={[
                    { label: '연결 이름', value: selected.name },
                    { label: '연결 ID', value: <span className="code-inline">{selected.id}</span> },
                    { label: '버전', value: selected.version },
                    { label: '예약 증거', value: selected.scheduleEvidence ?? '기록 없음' },
                    { label: '한도 묶음', value: selected.quotaGroup ?? '없음' },
                  ]}
                />
              </TechnicalDetails>
            </DetailSheet>
          ) : null}

          <FormDisclosure title="새 앱 연결 등록">
            <p className="card-text">
              새 앱은 ‘후보’나 ‘수습’으로 시작합니다. 위험이 낮은 업무로 확인한 뒤 ‘활성’으로 올리세요.
              비밀번호나 키는 적지 마세요.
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
                  앱 ID (영문)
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
                  앱 주소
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
                  무료 정책을 확인한 주소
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
                  계정 별명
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
                  한도 묶음 (선택)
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
                  일할 AI
                </label>
                <select
                  id="register-agent"
                  className="select"
                  value={registerForm.agentId}
                  onChange={(event) => updateRegister('agentId', event.target.value)}
                  disabled={agents.length === 0}
                >
                  {agents.length === 0 ? <option value="">등록된 AI 없음</option> : null}
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="register-lifecycle">
                  시작 단계
                </label>
                <select
                  id="register-lifecycle"
                  className="select"
                  value={registerForm.lifecycle}
                  onChange={(event) =>
                    updateRegister('lifecycle', event.target.value as RegisterForm['lifecycle'])
                  }
                >
                  <option value="candidate">후보</option>
                  <option value="probation">수습</option>
                </select>
              </div>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="register-mode">
                  일하는 방식
                </label>
                <select
                  id="register-mode"
                  className="select"
                  value={registerForm.mode}
                  onChange={(event) => updateRegister('mode', event.target.value as RegisterForm['mode'])}
                >
                  <option value="web_pull">{modeLabel('web_pull')}</option>
                  <option value="scheduled">{modeLabel('scheduled')}</option>
                  <option value="manual">{modeLabel('manual')}</option>
                  <option value="api">{modeLabel('api')}</option>
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="register-priority">
                  우선순위 (0~100)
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
                할 수 있는 일 (쉼표로 구분)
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
                예약 실행을 확인한 기록 (선택)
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
          </FormDisclosure>
        </>
      ) : null}

      <FoldCard title="새 앱을 확인할 때 볼 것">
        <p className="card-text">
          앱마다 직접 해 보고 결과를 증거와 함께{' '}
          <span className="code-inline">docs/APP_CAPABILITY_MATRIX.md</span>에 적습니다. 증거가 없으면 확인된
          앱으로 치지 않습니다.
        </p>
        <ul className="list">
          {CAPABILITY_CHECKS.map((check) => (
            <li key={check.code}>
              <span className="code-inline">{check.code}</span> <strong>{check.label}</strong> —{' '}
              {check.meaning}
            </li>
          ))}
        </ul>
      </FoldCard>
    </>
  )
}
