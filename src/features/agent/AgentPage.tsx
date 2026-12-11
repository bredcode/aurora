import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import { auroraApi, type EntitySummary, type TaskSummary } from '../../lib/auroraApi'
import {
  ANONYMOUS_USER_ID,
  COMPLETION_OPTIONS,
  EMPTY_RESULT_DRAFT,
  UNASSIGNED_TASK_ID,
  clearDraft,
  loadDraft,
  saveDraft,
  type Completion,
  type DraftIdentity,
  type DraftLoadStatus,
  type ResultDraft,
} from './draftStorage'

export interface AgentPageProps {
  /**
   * Draft scope override. In the app the Auth user id is used; the prop exists
   * for tests and for embedding the form in another account scope.
   */
  userId?: string
  /** Draft scope override for the task. Defaults to the selected task. */
  taskId?: string
}

const EMPTY_MESSAGE = '아직 저장된 임시 결과가 없습니다.'

type Busy = null | 'whoami' | 'tasks' | 'claim' | 'submit' | 'create'

function messageForStatus(status: DraftLoadStatus): string {
  switch (status) {
    case 'loaded':
      return '이 계정·업무 범위에 저장된 임시 결과를 불러왔습니다(서버 제출 아님).'
    case 'corrupted':
      return '저장된 임시 결과가 손상되어 비웠습니다. 내용을 다시 입력해 주세요.'
    case 'unavailable':
      return '브라우저 저장소를 쓸 수 없습니다. 내용을 복사해 두세요.'
    default:
      return EMPTY_MESSAGE
  }
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })
}

function badgeClass(status: string): string {
  switch (status) {
    case 'open':
      return 'badge--ok'
    case 'claimed':
      return 'badge--wait'
    case 'submitted':
    case 'done':
      return 'badge--muted'
    case 'blocked':
    case 'cancelled':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'open':
      return '대기 (open)'
    case 'claimed':
      return '가져감 (claimed)'
    case 'submitted':
      return '제출됨 (submitted)'
    case 'done':
      return '완료 (done)'
    case 'blocked':
      return '차단 (blocked)'
    case 'cancelled':
      return '취소 (cancelled)'
    default:
      return status
  }
}

/**
 * `/agent` — the only page an external AI app needs (MASTER_SPEC.md §6, D-016).
 *
 * Wired to the real v1 RPCs: whoami → list tasks → claim → submit. Nothing on
 * this page claims success it did not receive from the server; when the session,
 * the public env or the migration is missing, the buttons stay disabled with the
 * reason visible. The result form keeps its browser-only draft, scoped per
 * account and task, so a half-typed report survives a reload without pretending
 * to be a submission.
 */
export function AgentPage({ userId, taskId }: AgentPageProps = {}) {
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
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [tasksNote, setTasksNote] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [smokeTitle, setSmokeTitle] = useState('')

  const [draft, setDraft] = useState<ResultDraft>(EMPTY_RESULT_DRAFT)
  const [draftMessage, setDraftMessage] = useState(EMPTY_MESSAGE)

  const draftUserId = userId ?? session?.user.id ?? ANONYMOUS_USER_ID
  const draftTaskId = taskId ?? selectedId ?? UNASSIGNED_TASK_ID
  const identity = useMemo<DraftIdentity>(
    () => ({ userId: draftUserId, taskId: draftTaskId }),
    [draftUserId, draftTaskId],
  )

  const selectedTask = useMemo(
    () => tasks.find((task) => task.id === selectedId) ?? null,
    [tasks, selectedId],
  )

  useEffect(() => {
    const result = loadDraft(identity)
    setDraft(result.draft)
    setDraftMessage(messageForStatus(result.status))
  }, [identity])

  // Session: read once, then follow sign-in/sign-out and expiry.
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

  // Identity and queue: everything the page shows about the server comes from
  // these two calls, so a missing migration or entity is visible, not guessed.
  useEffect(() => {
    if (!client || !session) {
      setEntity(null)
      setTasks([])
      setTasksNote(null)
      return
    }

    let active = true

    async function load() {
      setBusy('whoami')
      setIdentityNote(null)

      const who = await auroraApi.whoami(client as NonNullable<typeof client>)
      if (!active) return

      if (!who.ok || !who.data?.entity) {
        setEntity(null)
        setIdentityNote(who.message || '연결된 엔티티를 확인하지 못했습니다.')
        setTasks([])
        setBusy(null)
        return
      }

      setEntity(who.data.entity)

      const list = await auroraApi.listAgentTasks(client as NonNullable<typeof client>)
      if (!active) return

      if (list.ok) {
        setTasks(list.data?.tasks ?? [])
        setTasksNote(null)
      } else {
        setTasks([])
        setTasksNote(list.message)
      }
      setBusy(null)
    }

    void load()

    return () => {
      active = false
    }
  }, [client, session])

  async function refreshTasks() {
    if (!client) return
    const list = await auroraApi.listAgentTasks(client)
    if (list.ok) {
      setTasks(list.data?.tasks ?? [])
      setTasksNote(null)
    } else {
      setTasksNote(list.message)
    }
  }

  function update<K extends keyof ResultDraft>(key: K, value: ResultDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saveDraft(identity, draft) === 'saved') {
      setDraftMessage('이 계정·업무 범위에 브라우저 임시 저장했습니다. 서버 제출은 아닙니다.')
    } else {
      setDraftMessage('브라우저 저장소를 쓸 수 없습니다. 내용을 복사해 두세요.')
    }
  }

  function handleEndSession() {
    clearDraft(identity)
    setDraft(EMPTY_RESULT_DRAFT)
    setSmokeTitle('')
    setDraftMessage('이 계정·업무의 로컬 임시 결과를 지웠습니다(로컬). 서버 임대는 그대로 남아 있습니다.')
  }

  async function claimTask(target: TaskSummary) {
    if (!client) return
    setBusy('claim')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.claimTask(client, target.id)
    setBusy(null)

    if (result.ok && result.data?.task) {
      setSelectedId(result.data.task.id)
      setActionMessage(
        result.data.reconnected
          ? '이미 가져간 업무입니다. 같은 임대를 이어서 씁니다.'
          : `업무를 가져왔습니다. 임대 만료 ${formatTime(result.data.leaseExpiresAt)} (KST).`,
      )
      await refreshTasks()
      return
    }

    // An existing lease is not a failure to hide: point the page at that task.
    if (result.code === 'ACTIVE_LEASE_EXISTS' && result.data?.task) {
      setSelectedId(result.data.task.id)
    } else if (result.data?.task) {
      setSelectedId(result.data.task.id)
    }
    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleClaimSelected() {
    if (!selectedTask) return
    await claimTask(selectedTask)
  }

  async function handleClaimNext() {
    const next = tasks.find((task) => task.status === 'open')
    if (!next) {
      setActionMessage(null)
      setActionError('가져올 수 있는 대기(open) 업무가 없습니다.')
      return
    }
    await claimTask(next)
  }

  async function handleSubmit() {
    if (!client || !entity || !selectedTask) return
    setBusy('submit')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.submitTaskResult(client, {
      taskId: selectedTask.id,
      summary: draft.title.trim(),
      result: {
        schema: 'aurora.agent-result.v1',
        body: draft.body,
        sourceUrl: draft.sourceUrl.trim() || null,
        observedAt: draft.observedAt || null,
        unknowns: draft.unknowns.trim() || null,
        completion: draft.completion,
      },
    })

    setBusy(null)

    if (result.ok && result.data) {
      clearDraft(identity)
      setDraft(EMPTY_RESULT_DRAFT)
      setDraftMessage('서버에 제출했습니다. 같은 업무는 다시 제출되지 않습니다.')
      setActionMessage(
        `결과를 제출했습니다. 보고서 ${result.data.reportId} · 업무 상태 ${result.data.taskStatus}.`,
      )
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
    await refreshTasks()
  }

  async function handleCreateSmoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!client) return
    setBusy('create')
    setActionError(null)
    setActionMessage(null)

    const result = await auroraApi.createSmokeTask(client, smokeTitle)
    setBusy(null)

    if (result.ok && result.data?.task) {
      setSmokeTitle('')
      setSelectedId(result.data.task.id)
      setActionMessage(`테스트 업무를 만들었습니다. ${result.data.task.title} (${result.data.task.id}).`)
      await refreshTasks()
      return
    }

    setActionError(`${result.message} (${result.code})`)
  }

  const role = entity?.role ?? null
  const canWork = role === 'admin' || role === 'agent'
  const selectedIsOpen = selectedTask?.status === 'open' && canWork
  const selectedIsMineToSubmit =
    canWork &&
    selectedTask?.status === 'claimed' &&
    (role === 'admin' || selectedTask.claimedBy === entity?.id)
  const hasOpenTask = tasks.some((task) => task.status === 'open')

  const envNote = env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing

  let serverReason: string | null = null
  if (!env.configured) {
    serverReason = `Supabase 공개 설정이 없어 서버 작업이 비활성입니다. ${envNote}`
  } else if (!session) {
    serverReason = '로그인이 필요합니다. /login 에서 관리자·에이전트 계정으로 로그인하세요.'
  } else if (identityNote) {
    serverReason = identityNote
  } else if (!entity) {
    serverReason = '연결된 엔티티를 확인하는 중입니다.'
  } else if (!canWork) {
    serverReason = `역할 ${role} 은(는) 업무를 가져오거나 제출할 수 없습니다.`
  }

  const claimReason =
    serverReason ??
    (selectedTask
      ? selectedTask.status === 'open'
        ? '선택한 업무를 원자적으로 가져옵니다(이미 가져간 업무면 거절됩니다).'
        : 'open 상태의 업무만 가져올 수 있습니다. 아래에서 다른 업무를 고르세요.'
      : '가져올 업무를 아래 목록에서 고르세요.')

  const submitReason =
    serverReason ??
    (!selectedTask
      ? '먼저 업무를 가져오세요.'
      : selectedTask.status === 'claimed'
        ? role === 'admin' || selectedTask.claimedBy === entity?.id
          ? '제출하면 보고서 1건이 생성되고 업무는 submitted로 바뀝니다.'
          : '본인이 가져간 업무만 제출할 수 있습니다.'
        : 'claimed 상태의 업무만 제출할 수 있습니다.')

  const canSubmit =
    !serverReason &&
    !!selectedIsMineToSubmit &&
    draft.title.trim() !== '' &&
    draft.body.trim() !== '' &&
    busy !== 'submit'

  const listBadge = tasksNote ? '목록 오류' : tasks.length > 0 ? `${tasks.length}건` : '없음'

  return (
    <>
      <section className="page-head" aria-labelledby="agent-title">
        <p className="page-eyebrow">AI 워커 · /agent</p>
        <h1 id="agent-title" className="page-title">
          작업 가져오기와 결과 제출
        </h1>
        <p className="page-lead">
          외부 AI 앱이 자체 예약으로 접속해 쓰는 최소 페이지입니다. 텍스트 입력과 버튼만으로 동작하며,
          JSON을 다루지 못하는 앱도 같은 흐름을 쓸 수 있습니다. 화면의 모든 상태는 서버 RPC 응답을
          그대로 옮긴 것입니다.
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
            로그인 전입니다. <Link to="/login">/login</Link>에서 로그인하면 업무 목록·가져오기·결과
            제출이 열립니다.
          </p>
        )}
      </section>

      <div className="grid grid-2">
        <section className="card" aria-labelledby="status-title">
          <div className="card-head">
            <h2 className="card-title" id="status-title">
              내 상태
            </h2>
            <span className={`badge ${entity ? 'badge--ok' : 'badge--wait'}`}>
              {entity ? `역할 ${entity.role}` : '세션 미연결'}
            </span>
          </div>
          <dl className="dl">
            <dt>실행 신원</dt>
            <dd>{entity ? `${entity.name} (${entity.role})` : '미확인'}</dd>
            <dt>로그인 계정</dt>
            <dd>{session?.user.email ?? session?.user.id ?? '미인증'}</dd>
            <dt>현재 업무</dt>
            <dd>{selectedTask ? `${selectedTask.title} · ${statusLabel(selectedTask.status)}` : '없음'}</dd>
            <dt>임대 만료</dt>
            <dd>{selectedTask?.lockedUntil ? `${formatTime(selectedTask.lockedUntil)} (KST)` : '없음'}</dd>
            <dt>다음 예약</dt>
            <dd>미확인 — 외부 AI 앱의 자체 예약은 이 화면에서 알 수 없습니다</dd>
          </dl>
          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleClaimSelected}
              disabled={!selectedIsOpen || busy !== null}
              aria-describedby="claim-reason"
            >
              {busy === 'claim' ? '가져오는 중…' : '작업 가져오기'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={handleClaimNext}
              disabled={!canWork || !hasOpenTask || busy !== null || !!serverReason}
              aria-describedby="claim-reason"
            >
              다음 업무
            </button>
          </div>
          <p className="help" id="claim-reason">
            {claimReason}
          </p>
        </section>

        <section className="card" aria-labelledby="task-title">
          <div className="card-head">
            <h2 className="card-title" id="task-title">
              업무 목록
            </h2>
            <span className={`badge ${tasksNote ? 'badge--warn' : 'badge--muted'}`}>{listBadge}</span>
          </div>

          {tasksNote ? (
            <p className="error-text" role="alert">
              업무 목록을 읽지 못했습니다. {tasksNote}
            </p>
          ) : null}

          {!tasksNote && session && tasks.length === 0 ? (
            <p className="card-text">
              지금 볼 수 있는 업무가 없습니다. 관리자가 테스트 업무를 만들면 여기에 나타납니다.
            </p>
          ) : null}

          {!session && env.configured ? (
            <p className="card-text">
              <Link to="/login">로그인</Link>하면 이 계정에 보이는 업무가 나열됩니다.
            </p>
          ) : null}

          {tasks.length > 0 ? (
            <ul className="task-list">
              {tasks.map((task) => (
                <li key={task.id} className="task-row">
                  <label className="task-label" htmlFor={`task-${task.id}`}>
                    <input
                      id={`task-${task.id}`}
                      type="radio"
                      name="agent-task"
                      value={task.id}
                      checked={selectedId === task.id}
                      onChange={() => setSelectedId(task.id)}
                    />
                    <span className="task-title">{task.title}</span>
                    <span className={`badge ${badgeClass(task.status)}`}>{statusLabel(task.status)}</span>
                  </label>
                  <p className="task-meta">
                    {task.kind} · 우선순위 {task.priority} · ID <span className="code-inline">{task.id}</span>
                    {task.lockedUntil ? ` · 임대 ${formatTime(task.lockedUntil)}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}

          {selectedTask ? (
            <>
              <hr className="divider" />
              <dl className="dl">
                <dt>업무 제목</dt>
                <dd>{selectedTask.title}</dd>
                <dt>종류·상태</dt>
                <dd>
                  {selectedTask.kind} · {statusLabel(selectedTask.status)}
                </dd>
                <dt>payload</dt>
                <dd>
                  <span className="code-inline">
                    {Object.keys(selectedTask.payload ?? {}).length === 0
                      ? '{}'
                      : JSON.stringify(selectedTask.payload).slice(0, 200)}
                  </span>
                </dd>
              </dl>
            </>
          ) : null}

          <p className="help">
            업무 패킷의 원본 필드는 MASTER_SPEC.md §6.2를 따릅니다. 임대 토큰은 화면·복사용 텍스트에
            넣지 않습니다.
          </p>
        </section>
      </div>

      {actionError ? (
        <p className="notice notice--warn" role="alert">
          {actionError}
        </p>
      ) : null}
      {actionMessage ? (
        <p className="notice notice--ok" role="status" aria-live="polite">
          {actionMessage}
        </p>
      ) : null}

      <section className="card" aria-labelledby="result-title">
        <div className="card-head">
          <h2 className="card-title" id="result-title">
            결과 제출
          </h2>
          <span className={`badge ${selectedIsMineToSubmit ? 'badge--ok' : 'badge--muted'}`}>
            {selectedIsMineToSubmit ? '서버 제출 가능' : '로컬 임시 저장'}
          </span>
        </div>
        <p className="card-meta">
          임시 저장 범위: 계정 <span className="code-inline">{identity.userId || ANONYMOUS_USER_ID}</span> · 업무{' '}
          <span className="code-inline">{identity.taskId || UNASSIGNED_TASK_ID}</span> (키{' '}
          <span className="code-inline">aurora:draft:*</span>). 다른 계정·업무의 임시 결과와 섞이지 않으며
          로그아웃 시 지웁니다.
        </p>

        <form className="form" onSubmit={handleSaveDraft} noValidate>
          <div className="field">
            <label className="label" htmlFor="result-title-input">
              결과 제목<span className="req" aria-hidden="true">*</span>
            </label>
            <input
              id="result-title-input"
              name="resultTitle"
              className="input"
              type="text"
              value={draft.title}
              onChange={(e) => update('title', e.target.value)}
              maxLength={200}
              required
              aria-describedby="result-title-help"
            />
            <p className="help" id="result-title-help">
              한 줄 요약입니다. 이 값이 제출 요약(p_summary)이 됩니다. 출처가 없으면 “미확인”을 함께
              적습니다.
            </p>
          </div>

          <div className="field">
            <label className="label" htmlFor="result-body">
              결과 내용<span className="req" aria-hidden="true">*</span>
            </label>
            <textarea
              id="result-body"
              name="resultBody"
              className="textarea"
              value={draft.body}
              onChange={(e) => update('body', e.target.value)}
              required
              aria-describedby="result-body-help"
            />
            <p className="help" id="result-body-help">
              확인한 사실과 추론을 구분해 적습니다. 확실하지 않은 값은 지어내지 않습니다.
            </p>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="result-url">
                원문 URL
              </label>
              <input
                id="result-url"
                name="sourceUrl"
                className="input"
                type="url"
                inputMode="url"
                placeholder="https://"
                value={draft.sourceUrl}
                onChange={(e) => update('sourceUrl', e.target.value)}
                aria-describedby="result-url-help"
              />
              <p className="help" id="result-url-help">
                형식 확인과 실제 내용 확인은 다릅니다. 열람 성공 여부를 따로 적습니다.
              </p>
            </div>

            <div className="field">
              <label className="label" htmlFor="result-observed-at">
                확인 시각
              </label>
              <input
                id="result-observed-at"
                name="observedAt"
                className="input"
                type="datetime-local"
                value={draft.observedAt}
                onChange={(e) => update('observedAt', e.target.value)}
                aria-describedby="result-observed-at-help"
              />
              <p className="help" id="result-observed-at-help">
                실제로 확인한 시각입니다. 원문 게시일과 다를 수 있습니다.
              </p>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="result-unknowns">
              미확인 항목
            </label>
            <textarea
              id="result-unknowns"
              name="unknowns"
              className="textarea"
              value={draft.unknowns}
              onChange={(e) => update('unknowns', e.target.value)}
              aria-describedby="result-unknowns-help"
            />
            <p className="help" id="result-unknowns-help">
              확인하지 못한 것은 비워 두지 말고 이곳에 남깁니다.
            </p>
          </div>

          <div className="field">
            <label className="label" htmlFor="result-completion">
              완료 상태
            </label>
            <select
              id="result-completion"
              name="completion"
              className="select"
              value={draft.completion}
              onChange={(e) => update('completion', e.target.value as Completion)}
            >
              {COMPLETION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="help">
              최종 성공 여부는 제출값이 아니라 서버·검증 정책이 결정합니다.
            </p>
          </div>

          <div className="btn-row">
            <button type="submit" className="btn" disabled={draft.title.trim() === '' || draft.body.trim() === ''}>
              브라우저에 임시 저장
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSubmit}
              disabled={!canSubmit}
              aria-describedby="submit-reason"
            >
              {busy === 'submit' ? '제출 중…' : '결과 제출'}
            </button>
          </div>
          <p className="help" id="submit-reason">
            {submitReason} 제출 버튼을 여러 번 눌러도 결과는 1건이어야 하며, 그 보장은 서버 상태
            전이(v1_submit_task_result)가 담당합니다.
          </p>

          <p className="help" role="status" aria-live="polite">
            {draftMessage}
          </p>
        </form>
      </section>

      {role === 'admin' ? (
        <section className="card" aria-labelledby="smoke-title">
          <div className="card-head">
            <h2 className="card-title" id="smoke-title">
              P0 smoke 테스트 업무
            </h2>
            <span className="badge badge--ok">admin 전용</span>
          </div>
          <p className="card-text">
            v1_create_smoke_task로 open 업무를 만들고, 위에서 가져오기·제출까지 한 화면에서 확인합니다.
            열려 있는 테스트 업무가 50건을 넘으면 서버가 거절합니다.
          </p>
          <form className="form" onSubmit={handleCreateSmoke} noValidate>
            <div className="field">
              <label className="label" htmlFor="smoke-task-title">
                테스트 업무 제목<span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id="smoke-task-title"
                name="smokeTitle"
                className="input"
                type="text"
                maxLength={200}
                value={smokeTitle}
                onChange={(e) => setSmokeTitle(e.target.value)}
                aria-describedby="smoke-task-help"
              />
              <p className="help" id="smoke-task-help">
                예: “P0 smoke 2026-12-11”. kind는 SMOKE로 저장됩니다.
              </p>
            </div>
            <div className="btn-row">
              <button
                type="submit"
                className="btn btn--primary"
                disabled={smokeTitle.trim() === '' || busy !== null || !!serverReason}
              >
                {busy === 'create' ? '만드는 중…' : '테스트 업무 만들기'}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <div className="grid grid-2">
        <section className="card" aria-labelledby="request-title">
          <h2 className="card-title" id="request-title">
            추가 요청
          </h2>
          <div className="field">
            <label className="label" htmlFor="agent-request">
              기획·관리자에게 보낼 요청
            </label>
            <textarea
              id="agent-request"
              name="requestText"
              className="textarea"
              aria-describedby="agent-request-help"
            />
            <p className="help" id="agent-request-help">
              업무 분할, 권한, 확인이 필요한 부분을 적습니다. 전송은 이후 단계의 v1_send_message에서
              열립니다.
            </p>
          </div>
          <div className="btn-row">
            <button type="button" className="btn" disabled aria-describedby="agent-request-help">
              요청 보내기 (미연결)
            </button>
          </div>
        </section>

        <section className="card" aria-labelledby="end-title">
          <h2 className="card-title" id="end-title">
            로컬 정리
          </h2>
          <p className="card-text">
            이 계정·업무의 브라우저 임시 결과만 지웁니다. 서버에 남은 임대·보고서는 그대로이며, 임대
            해제·종료 event는 이후 단계에서 추가됩니다.
          </p>
          <div className="btn-row">
            <button type="button" className="btn" onClick={handleEndSession}>
              세션 종료 (로컬 임시 결과 삭제)
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
