import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ENV_ISSUE_MESSAGE, resolvePublicEnv } from '../../lib/env'
import { getSupabaseClient } from '../../lib/supabase'
import {
  auroraApi,
  type EntitySummary,
  type KnowledgeItem,
  type KnowledgeScope,
  type KnowledgeSensitivity,
  type KnowledgeTruthState,
} from '../../lib/auroraApi'
import { newRequestId } from '../../lib/requestId'
import { formatTime } from '../agent/agentLabels'
import {
  scopeLabel,
  sensitivityLabel,
  shortBody,
  truthBadge,
  truthLabel,
} from './memoryLabels'
import { CompactList, CompactRow, DetailSheet } from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'

const SCOPES: KnowledgeScope[] = ['user', 'global', 'workspace', 'project', 'agent', 'task']
const TRUTH_STATES: KnowledgeTruthState[] = [
  'user_directive',
  'verified_fact',
  'observed',
  'inference',
  'unverified',
  'disputed',
  'deprecated',
]

const EMPTY_PROPOSAL = {
  scope: 'workspace' as KnowledgeScope,
  key: '',
  title: '',
  bodyMd: '',
  truthState: 'observed' as KnowledgeTruthState,
  sensitivity: 'internal' as KnowledgeSensitivity,
  validUntil: '',
  supersedesId: '',
}

const EMPTY_HISTORY = { scope: 'workspace' as KnowledgeScope, key: '', scopeEntityId: '' }

/**
 * `/memory` — layered memory (§8.1, §8.2).
 *
 * Search, propose, conflict resolution and version history all go through v1
 * RPCs. A `secret` sensitivity is not offered: the vault holds secrets and
 * memory never does. The conflict inbox never lets a proposal become active by
 * itself; an admin has to accept, reject or deprecate it.
 */
export function MemoryPage() {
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

  const [items, setItems] = useState<KnowledgeItem[]>([])
  const [total, setTotal] = useState(0)
  const [searchNote, setSearchNote] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<KnowledgeItem[]>([])
  // One selection for both lists: with two, a search result and a conflict could
  // each keep a sheet mounted and the desktop drawer would stack.
  const detail = useDetailSelection()

  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [scopes, setScopes] = useState<KnowledgeScope[]>([])
  const [truthFilter, setTruthFilter] = useState('')
  const [includeExpired, setIncludeExpired] = useState(false)
  const [budgetBytes, setBudgetBytes] = useState(12288)

  const [form, setForm] = useState(EMPTY_PROPOSAL)
  const [historyInput, setHistoryInput] = useState(EMPTY_HISTORY)
  const [versions, setVersions] = useState<KnowledgeItem[]>([])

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
      setItems([])
      setConflicts([])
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

      const found = await auroraApi.searchKnowledge(client as NonNullable<typeof client>, {
        limit: 12,
        budgetBytes: 12288,
      })
      if (!active) return

      if (found.ok && found.data) {
        setItems(found.data.items)
        setTotal(found.data.total)
        setSearchNote(null)
      } else {
        setItems([])
        setTotal(0)
        setSearchNote(found.message)
      }

      if (who.data.entity.role === 'admin') {
        const inbox = await auroraApi.listKnowledgeConflicts(client as NonNullable<typeof client>)
        if (!active) return
        setConflicts(inbox.ok ? (inbox.data?.conflicts ?? []) : [])
        if (!inbox.ok) setSearchNote(inbox.message)
      } else {
        setConflicts([])
      }

      setBusy(null)
    }

    void load()

    return () => {
      active = false
    }
  }, [client, session])

  function toggleScope(scope: KnowledgeScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((entry) => entry !== scope) : [...prev, scope],
    )
  }

  function updateForm<K extends keyof typeof EMPTY_PROPOSAL>(key: K, value: (typeof EMPTY_PROPOSAL)[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  async function runSearch(offset = 0) {
    if (!client) return
    setBusy('search')
    setError(null)

    const result = await auroraApi.searchKnowledge(client, {
      scopes: scopes.length > 0 ? scopes : null,
      query: query.trim() || null,
      truthStates: truthFilter ? [truthFilter] : null,
      includeExpired,
      limit: 12,
      offset,
      budgetBytes,
    })

    setBusy(null)

    if (result.ok && result.data) {
      setItems(result.data.items)
      setTotal(result.data.total)
      setSearchNote(
        result.data.nextOffset !== null
          ? `예산에 맞춰 ${result.data.count}건만 실었습니다. 다음 페이지 offset ${result.data.nextOffset}.`
          : null,
      )
      return
    }

    setItems([])
    setTotal(0)
    setSearchNote(null)
    setError(`${result.message} (${result.code})`)
  }

  async function handlePropose() {
    if (!client) return
    setBusy('propose')
    setMessage(null)
    setError(null)

    const result = await auroraApi.proposeKnowledge(client, {
      scope: form.scope,
      key: form.key.trim(),
      title: form.title.trim() || null,
      bodyMd: form.bodyMd.trim(),
      truthState: form.truthState,
      sensitivity: form.sensitivity,
      validUntil: form.validUntil ? new Date(form.validUntil).toISOString() : null,
      supersedesId: form.supersedesId.trim() || null,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      setMessage(
        result.data.conflict
          ? `${result.message} 검증 업무 ${result.data.verifyTaskId ?? '—'}`
          : `${result.message} ${result.data.knowledge.key} (v${result.data.knowledge.version})`,
      )
      setForm((prev) => ({ ...prev, key: '', title: '', bodyMd: '', supersedesId: '', validUntil: '' }))
      await runSearch()
      if (entity?.role === 'admin') {
        const inbox = await auroraApi.listKnowledgeConflicts(client)
        if (inbox.ok) setConflicts(inbox.data?.conflicts ?? [])
      }
      return
    }

    setError(`${result.message} (${result.code})`)
  }

  async function handleResolve(item: KnowledgeItem, decision: 'accept' | 'reject' | 'deprecate' | 'restore') {
    if (!client) return
    setBusy(`${decision}:${item.id}`)
    setMessage(null)
    setError(null)

    const result = await auroraApi.resolveKnowledge(client, {
      knowledgeId: item.id,
      decision,
      truthState: decision === 'accept' ? 'verified_fact' : null,
      note: decision === 'reject' ? '충돌 검증 결과 채택하지 않음' : null,
      requestId: newRequestId(),
    })

    setBusy(null)

    if (result.ok && result.data) {
      setMessage(`${result.message} ${result.data.knowledge.key} (${result.data.knowledge.status})`)
    } else {
      setError(`${result.message} (${result.code})`)
    }

    await runSearch()
    if (entity?.role === 'admin') {
      const inbox = await auroraApi.listKnowledgeConflicts(client)
      if (inbox.ok) setConflicts(inbox.data?.conflicts ?? [])
    }
  }

  async function handleHistory() {
    if (!client || !historyInput.key.trim()) return
    setBusy('history')
    setError(null)

    const result = await auroraApi.listKnowledgeVersions(client, {
      scope: historyInput.scope,
      key: historyInput.key.trim(),
      scopeEntityId: historyInput.scopeEntityId.trim() || null,
    })

    setBusy(null)

    if (result.ok && result.data) {
      setVersions(result.data.versions)
      if (result.data.count === 0) setMessage('해당 키의 버전이 없습니다.')
      return
    }

    setVersions([])
    setError(`${result.message} (${result.code})`)
  }

  const envNote = env.issue ? ENV_ISSUE_MESSAGE[env.issue] : ENV_ISSUE_MESSAGE.missing
  const isAdmin = entity?.role === 'admin'
  const canPropose = entity?.role === 'admin' || entity?.role === 'agent'

  const [detailKind, detailId] = (detail.selectedId ?? '').split(':')
  const selectedMemory = detailKind === 'search' ? items.find((item) => item.id === detailId) ?? null : null
  const selectedConflict = detailKind === 'conflict' ? conflicts.find((item) => item.id === detailId) ?? null : null

  return (
    <>
      <section className="page-head" aria-labelledby="memory-title">
        <p className="page-eyebrow">기록 · 기억</p>
        <h1 id="memory-title" className="page-title">
          무엇을 기억하고, 무엇이 아직 사실인가
        </h1>
        <p className="page-lead">
          스코프·민감도·truth_state·유효기간으로 기억을 찾고, 실행자가 올린 학습 제안을 관리자가 승인·반려·
          폐기·원복합니다. 비밀값(secret)은 어떤 경우에도 기억으로 반환하지 않으며 저장도 거부합니다.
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
            로그인 전입니다. <Link to="/login">/login</Link>에서 로그인하면 기억을 조회할 수 있습니다.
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

      <section className="card" aria-labelledby="memory-search-title">
        <div className="card-head">
          <h2 className="card-title" id="memory-search-title">
            기억 검색
          </h2>
          <span className="badge badge--muted">
            {total}건 · {budgetBytes / 1024}KiB 예산
          </span>
        </div>

        <div className="field">
          <label className="label" htmlFor="memory-query">
            검색어
          </label>
          <input
            id="memory-query"
            name="query"
            className="input"
            value={query}
            maxLength={100}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="키·제목·본문"
          />
        </div>

        <fieldset className="field">
          <legend className="label">스코프 필터</legend>
          <div className="grid grid-2">
            {SCOPES.map((scope) => (
              <label className="label" key={scope} htmlFor={`scope-${scope}`}>
                <input
                  id={`scope-${scope}`}
                  name="scope"
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={() => toggleScope(scope)}
                />{' '}
                {scopeLabel(scope)} ({scope})
              </label>
            ))}
          </div>
          <p className="help">아무것도 고르지 않으면 권한이 있는 모든 스코프를 봅니다.</p>
        </fieldset>

        <div className="grid grid-2">
          <div className="field">
            <label className="label" htmlFor="memory-truth">
              truth_state 필터
            </label>
            <select
              id="memory-truth"
              name="truthState"
              className="select"
              value={truthFilter}
              onChange={(event) => setTruthFilter(event.target.value)}
            >
              <option value="">전체</option>
              {TRUTH_STATES.map((value) => (
                <option key={value} value={value}>
                  {truthLabel(value)} ({value})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="memory-budget">
              입력 예산
            </label>
            <select
              id="memory-budget"
              name="budgetBytes"
              className="select"
              value={budgetBytes}
              onChange={(event) => setBudgetBytes(Number(event.target.value))}
            >
              <option value={8192}>8KiB</option>
              <option value={12288}>12KiB</option>
            </select>
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="memory-expired">
            <input
              id="memory-expired"
              name="includeExpired"
              type="checkbox"
              checked={includeExpired}
              onChange={(event) => setIncludeExpired(event.target.checked)}
            />{' '}
            만료·기한 지난 기억도 표시
          </label>
          <p className="help">기본 조회는 유효기간이 지난 기억을 문맥에서 제외합니다.</p>
        </div>

        <div className="btn-row">
          <button type="button" className="btn btn--primary" onClick={() => void runSearch(0)} disabled={busy !== null}>
            {busy === 'search' ? '검색 중…' : '검색'}
          </button>
        </div>

        {searchNote ? <p className="help">{searchNote}</p> : null}

        {items.length === 0 ? (
          <p className="card-text">조건에 맞는 기억이 없습니다.</p>
        ) : (
          <>
          <CompactList label="기억 검색 결과">
            {items.map((item) => (
              <CompactRow
                key={item.id}
                title={item.title ?? item.key}
                status={{ label: truthLabel(item.truthState), tone: truthBadge(item.truthState) }}
                meta={[
                  `${scopeLabel(item.scope)} · ${item.key} v${item.version}`,
                  sensitivityLabel(item.sensitivity),
                  item.expired ? '만료' : null,
                ]}
                open={detail.selectedId === `search:${item.id}`}
                onOpen={detail.openFrom(`search:${item.id}`)}
              />
            ))}
          </CompactList>
          {selectedMemory ? (
            <DetailSheet
              eyebrow={`기억 · ${scopeLabel(selectedMemory.scope)}`}
              title={selectedMemory.title ?? selectedMemory.key}
              meta={`${selectedMemory.key} · v${selectedMemory.version} · ${sensitivityLabel(selectedMemory.sensitivity)}`}
              badge={
                <span className={`badge ${truthBadge(selectedMemory.truthState)}`}>
                  {truthLabel(selectedMemory.truthState)}
                </span>
              }
              onClose={detail.close}
              returnFocusRef={detail.triggerRef}
            >
              <div className="chips">
                <span className="chip">{scopeLabel(selectedMemory.scope)}</span>
                <span className="chip">민감도 {sensitivityLabel(selectedMemory.sensitivity)}</span>
                <span className="chip">
                  유효 {formatTime(selectedMemory.validFrom)} → {formatTime(selectedMemory.validUntil)}
                </span>
                {selectedMemory.expired ? <span className="chip chip--warn">만료</span> : null}
                <span className="chip">상태 {selectedMemory.status}</span>
              </div>
              <p className="card-text">{selectedMemory.bodyMd}</p>
              {isAdmin ? (
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => void handleResolve(selectedMemory, 'deprecate')}
                    disabled={busy !== null || selectedMemory.status !== 'active'}
                  >
                    폐기 표시
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => {
                      setHistoryInput({
                        scope: selectedMemory.scope as KnowledgeScope,
                        key: selectedMemory.key,
                        scopeEntityId: selectedMemory.scopeEntityId ?? '',
                      })
                      setVersions([])
                      detail.close()
                    }}
                  >
                    버전 이력 보기
                  </button>
                </div>
              ) : null}
            </DetailSheet>
          ) : null}
          </>
        )}
      </section>

      {isAdmin ? (
        <section className="card" aria-labelledby="memory-conflict-title">
          <div className="card-head">
            <h2 className="card-title" id="memory-conflict-title">
              기억 충돌 검토
            </h2>
            <span className={`badge ${conflicts.length > 0 ? 'badge--warn' : 'badge--ok'}`}>
              {conflicts.length}건
            </span>
          </div>
          <p className="card-text">
            실행자가 같은 키에 다른 사실을 제안하면 활성 기억을 덮어쓰지 않고 <code>disputed</code> 제안과
            VERIFY 업무를 만듭니다. 승인해야 새 버전이 활성화됩니다.
          </p>

          {conflicts.length === 0 ? (
            <p className="help">검토할 충돌이 없습니다.</p>
          ) : (
            <>
            <CompactList label="기억 충돌 목록">
              {conflicts.map((item) => (
                <CompactRow
                  key={item.id}
                  title={item.title ?? item.key}
                  status={{ label: truthLabel(item.truthState), tone: truthBadge(item.truthState) }}
                  meta={[
                    item.key,
                    `${scopeLabel(item.scope)} · 제안자 ${String(item.metadata.proposedBy ?? '—')}`,
                    formatTime(item.createdAt),
                  ]}
                  open={detail.selectedId === `conflict:${item.id}`}
                  onOpen={detail.openFrom(`conflict:${item.id}`)}
                />
              ))}
            </CompactList>
            {selectedConflict ? (
              <DetailSheet
                eyebrow="기억 충돌 검토"
                title={selectedConflict.title ?? selectedConflict.key}
                meta={`${selectedConflict.key} · ${scopeLabel(selectedConflict.scope)} · 제안자 ${String(
                  selectedConflict.metadata.proposedBy ?? '—',
                )}`}
                badge={
                  <span className={`badge ${truthBadge(selectedConflict.truthState)}`}>
                    {truthLabel(selectedConflict.truthState)}
                  </span>
                }
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
                footer={
                  <div className="approval-actions">
                    <button
                      type="button"
                      className="btn btn--primary btn--action"
                      onClick={() => void handleResolve(selectedConflict, 'accept')}
                      disabled={busy !== null}
                    >
                      검증된 사실로 승인
                    </button>
                    <button
                      type="button"
                      className="btn btn--action"
                      onClick={() => void handleResolve(selectedConflict, 'reject')}
                      disabled={busy !== null}
                    >
                      반려
                    </button>
                  </div>
                }
              >
                {error ? (
                  <div className="notice notice--warn" role="alert">
                    {error}
                  </div>
                ) : null}
                <p className="card-text">{selectedConflict.bodyMd}</p>
                <p className="card-meta">제안 시각 {formatTime(selectedConflict.createdAt)}</p>
                <p className="subtle-note">
                  승인하면 새 버전이 활성화되고, 기존 활성 기억은 superseded로 남습니다. 반려하면 제안만 닫힙니다.
                </p>
              </DetailSheet>
            ) : null}
            </>
          )}
        </section>
      ) : null}

      {canPropose ? (
        <section className="card" aria-labelledby="memory-propose-title">
          <div className="card-head">
            <h2 className="card-title" id="memory-propose-title">
              기억 제안
            </h2>
            <span className="badge badge--muted">같은 키 충돌은 관리자 승인 필요</span>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="propose-scope">
                스코프
              </label>
              <select
                id="propose-scope"
                className="select"
                value={form.scope}
                onChange={(event) => updateForm('scope', event.target.value as KnowledgeScope)}
              >
                {SCOPES.filter((scope) => isAdmin || !['user', 'global'].includes(scope)).map((scope) => (
                  <option key={scope} value={scope}>
                    {scopeLabel(scope)} ({scope})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="propose-truth">
                truth_state
              </label>
              <select
                id="propose-truth"
                className="select"
                value={form.truthState}
                onChange={(event) => updateForm('truthState', event.target.value as KnowledgeTruthState)}
              >
                {TRUTH_STATES.filter(
                  (value) => value !== 'disputed' && value !== 'deprecated' && (isAdmin || value !== 'user_directive'),
                ).map((value) => (
                  <option key={value} value={value}>
                    {truthLabel(value)} ({value})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="propose-key">
              키
            </label>
            <input
              id="propose-key"
              className="input"
              value={form.key}
              maxLength={200}
              onChange={(event) => updateForm('key', event.target.value)}
              placeholder="예: benefit/depot-hours"
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="propose-title">
              제목
            </label>
            <input
              id="propose-title"
              className="input"
              value={form.title}
              maxLength={200}
              onChange={(event) => updateForm('title', event.target.value)}
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="propose-body">
              본문
            </label>
            <textarea
              id="propose-body"
              className="textarea"
              rows={5}
              maxLength={32768}
              value={form.bodyMd}
              onChange={(event) => updateForm('bodyMd', event.target.value)}
            />
            <p className="help">출처와 확인 시각을 함께 적습니다. 비밀번호·키 같은 값은 볼트에 두고 여기에 쓰지 않습니다.</p>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="propose-sensitivity">
                sensitivity
              </label>
              <select
                id="propose-sensitivity"
                className="select"
                value={form.sensitivity}
                onChange={(event) => updateForm('sensitivity', event.target.value as KnowledgeSensitivity)}
              >
                <option value="public">공개</option>
                <option value="internal">내부</option>
                <option value="restricted">제한</option>
                <option value="sensitive">민감</option>
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="propose-until">
                유효 종료(선택)
              </label>
              <input
                id="propose-until"
                className="input"
                type="datetime-local"
                value={form.validUntil}
                onChange={(event) => updateForm('validUntil', event.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="propose-supersedes">
              이전 버전 ID (선택)
            </label>
            <input
              id="propose-supersedes"
              className="input"
              value={form.supersedesId}
              onChange={(event) => updateForm('supersedesId', event.target.value)}
              placeholder="명시적 버전 교체 시 활성 버전 id"
            />
            <p className="help">
              비우면 같은 키의 활성 기억과 충돌하는지 서버가 먼저 검사합니다. 충돌 시 자동으로 덮어쓰지 않습니다.
            </p>
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handlePropose()}
              disabled={busy !== null || !form.key.trim() || !form.bodyMd.trim()}
            >
              {busy === 'propose' ? '제안 중…' : '기억 제안'}
            </button>
          </div>
        </section>
      ) : null}

      <section className="card" aria-labelledby="memory-history-title">
        <div className="card-head">
          <h2 className="card-title" id="memory-history-title">
            버전 이력
          </h2>
          <span className="badge badge--muted">이전 버전은 지워지지 않습니다</span>
        </div>

        <div className="grid grid-2">
          <div className="field">
            <label className="label" htmlFor="history-scope">
              이력 스코프
            </label>
            <select
              id="history-scope"
              className="select"
              value={historyInput.scope}
              onChange={(event) =>
                setHistoryInput((prev) => ({ ...prev, scope: event.target.value as KnowledgeScope }))
              }
            >
              {SCOPES.map((scope) => (
                <option key={scope} value={scope}>
                  {scopeLabel(scope)} ({scope})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="history-scope-entity">
              scope entity id (선택)
            </label>
            <input
              id="history-scope-entity"
              className="input"
              value={historyInput.scopeEntityId}
              onChange={(event) => setHistoryInput((prev) => ({ ...prev, scopeEntityId: event.target.value }))}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="history-key">
            이력 키
          </label>
          <input
            id="history-key"
            className="input"
            value={historyInput.key}
            onChange={(event) => setHistoryInput((prev) => ({ ...prev, key: event.target.value }))}
          />
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn"
            onClick={() => void handleHistory()}
            disabled={busy !== null || !historyInput.key.trim()}
          >
            {busy === 'history' ? '조회 중…' : '이력 조회'}
          </button>
        </div>

        {versions.length > 0 ? (
          <ul className="list">
            {versions.map((version) => (
              <li key={version.id}>
                <strong>v{version.version}</strong> · {version.status}{' '}
                <span className={`badge ${truthBadge(version.truthState)}`}>{truthLabel(version.truthState)}</span>
                <div className="task-meta">
                  {formatTime(version.createdAt)} ·{' '}
                  {version.supersedesId ? `이전 버전 ${version.supersedesId}` : '최초 버전'}
                </div>
                <p className="card-text">{shortBody(version.bodyMd, 200)}</p>
                {isAdmin && version.status !== 'active' && version.truthState !== 'disputed' ? (
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => void handleResolve(version, 'restore')}
                    disabled={busy !== null}
                  >
                    이 버전으로 원복
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="help">키를 입력해 과거 버전을 확인합니다.</p>
        )}
      </section>
    </>
  )
}
