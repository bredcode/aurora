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
  knowledgeStatusLabel,
  scopeLabel,
  sensitivityLabel,
  shortBody,
  truthBadge,
  truthLabel,
} from './memoryLabels'
import { CompactList, CompactRow, DetailSheet, FormDisclosure, PageHeader } from '../admin/ui'
import { RichText } from '../admin/RichText'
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
          ? `처음 ${result.data.count}건만 표시했습니다. 검색어를 더 자세히 적으면 좁혀집니다.`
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
          ? `${result.message} 확인 업무를 함께 만들었습니다.`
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
      setMessage(result.message)
      detail.close()
    } else {
      setError(`${result.message} (${result.code})`)
    }

    await runSearch()
    if (entity?.role === 'admin') {
      const inbox = await auroraApi.listKnowledgeConflicts(client)
      if (inbox.ok) setConflicts(inbox.data?.conflicts ?? [])
    }
  }

  async function handleHistory(input = historyInput) {
    if (!client || !input.key.trim()) return
    setBusy('history')
    setError(null)

    const result = await auroraApi.listKnowledgeVersions(client, {
      scope: input.scope,
      key: input.key.trim(),
      scopeEntityId: input.scopeEntityId.trim() || null,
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

  // One name can exist once per scope and per owner, so a list is shown only where all
  // three match: its buttons change the memory it belongs to.
  const versionList = (memory: { scope: string; key: string; scopeEntityId: string | null }) => {
    const lineage = (item: typeof memory) => [item.scope, item.scopeEntityId?.trim().toLowerCase() ?? '', item.key.trim()].join('\n')
    const own = versions.filter((version) => lineage(version) === lineage(memory))
    if (own.length === 0) return null
    return (
      <ul className="list" aria-label="이전 버전">
        {own.map((version) => (
          <li key={version.id} className="history-item">
            <span className="list-row-head">
              <strong>
                {version.version}번째 버전 · {knowledgeStatusLabel(version.status)}
              </strong>
              <span className={`badge ${truthBadge(version.truthState)}`}>{truthLabel(version.truthState)}</span>
            </span>
            <span className="todo-meta">{formatTime(version.createdAt)}</span>
            <span>{shortBody(version.bodyMd, 200)}</span>
            {isAdmin && version.status !== 'active' && version.truthState !== 'disputed' ? (
              <button
                type="button"
                className="btn btn--small"
                onClick={() => void handleResolve(version, 'restore')}
                disabled={busy !== null}
              >
                이 버전으로 되돌리기
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    )
  }

  return (
    <>
      <PageHeader
        title="기억"
        lead="AI들이 함께 쓰는 지식입니다. AI가 기존 기억과 다른 내용을 올리면 덮어쓰지 않고 여기에서 결정을 기다립니다. 비밀번호 같은 비밀값은 저장되지 않습니다."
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

      {isAdmin && conflicts.length > 0 ? (
        <section className="card" aria-labelledby="memory-conflict-title">
          <div className="card-head">
            <h2 className="card-title" id="memory-conflict-title">
              결정이 필요한 기억
            </h2>
            <span className="badge badge--warn">{conflicts.length}건</span>
          </div>
          <p className="card-text">AI가 지금 기억과 다른 내용을 올렸습니다. 승인하면 새 내용으로 바뀝니다.</p>
          <>
            <CompactList label="결정이 필요한 기억 목록">
              {conflicts.map((item) => (
                <CompactRow
                  key={item.id}
                  title={item.title ?? item.key}
                  status={{ label: truthLabel(item.truthState), tone: truthBadge(item.truthState) }}
                  meta={[
                    item.key,
                    scopeLabel(item.scope),
                    formatTime(item.createdAt),
                  ]}
                  open={detail.selectedId === `conflict:${item.id}`}
                  onOpen={detail.openFrom(`conflict:${item.id}`)}
                />
              ))}
            </CompactList>
            {selectedConflict ? (
              <DetailSheet
                eyebrow="결정이 필요한 기억"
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
                      맞는 내용으로 승인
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
                <RichText text={selectedConflict.bodyMd} />
                <p className="card-meta">제안 시각 {formatTime(selectedConflict.createdAt)}</p>
                <p className="subtle-note">
                  승인하면 새 버전으로 바뀌고 이전 내용은 이력에 남습니다. 반려하면 이 제안만 닫힙니다.
                </p>
              </DetailSheet>
            ) : null}
          </>
        </section>
      ) : null}

      <section className="card" aria-labelledby="memory-search-title">
        <h2 className="card-title" id="memory-search-title">
          기억 {total}건
        </h2>

        <form
          className="search-row"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            void runSearch(0)
          }}
        >
          <label className="visually-hidden" htmlFor="memory-query">
            검색어
          </label>
          <input
            id="memory-query"
            name="query"
            className="input"
            type="search"
            enterKeyHint="search"
            value={query}
            maxLength={100}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="제목·내용에서 찾기"
          />
          <button type="submit" className="btn" disabled={busy !== null}>
            {busy === 'search' ? '찾는 중…' : '찾기'}
          </button>
        </form>

        <FormDisclosure title="조건 더 정하기">
          <fieldset className="field">
            <legend className="label">범위</legend>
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
                  {scopeLabel(scope)}
                </label>
              ))}
            </div>
            <p className="help">고르지 않으면 볼 수 있는 모든 범위를 찾습니다.</p>
          </fieldset>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="memory-truth">
                확실한 정도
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
                    {truthLabel(value)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="memory-budget">
                한 번에 불러올 양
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
              기한이 지난 기억도 보기
            </label>
          </div>
          <button type="button" className="btn" onClick={() => void runSearch(0)} disabled={busy !== null}>
            이 조건으로 찾기
          </button>
        </FormDisclosure>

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
                  scopeLabel(item.scope),
                  item.key,
                  item.expired ? '기한 지남' : null,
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
              meta={`${selectedMemory.key} · ${selectedMemory.version}번째 버전`}
              badge={
                <span className={`badge ${truthBadge(selectedMemory.truthState)}`}>
                  {truthLabel(selectedMemory.truthState)}
                </span>
              }
              onClose={detail.close}
              returnFocusRef={detail.triggerRef}
            >
              <RichText text={selectedMemory.bodyMd} />
              <p className="card-meta">
                {[
                  `공개 범위 ${sensitivityLabel(selectedMemory.sensitivity)}`,
                  knowledgeStatusLabel(selectedMemory.status),
                  selectedMemory.validUntil
                    ? `${formatTime(selectedMemory.validUntil)}${selectedMemory.expired ? '에 기한이 지났습니다' : '까지 유효'}`
                    : '기한 없음',
                ].join(' · ')}
              </p>
              {isAdmin ? (
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => void handleResolve(selectedMemory, 'deprecate')}
                    disabled={busy !== null || selectedMemory.status !== 'active'}
                  >
                    더 이상 쓰지 않기
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() =>
                      void handleHistory({
                        scope: selectedMemory.scope as KnowledgeScope,
                        key: selectedMemory.key,
                        scopeEntityId: selectedMemory.scopeEntityId ?? '',
                      })
                    }
                    disabled={busy !== null}
                  >
                    {busy === 'history' ? '불러오는 중…' : '이전 버전 보기'}
                  </button>
                </div>
              ) : null}
              {versionList(selectedMemory)}
            </DetailSheet>
          ) : null}
          </>
        )}
      </section>

      {canPropose ? (
        <FormDisclosure title="기억 추가하기">
          <p className="card-text">같은 이름의 기억이 이미 있고 내용이 다르면, 바로 바뀌지 않고 관리자의 결정을 기다립니다.</p>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="propose-scope">
                범위
              </label>
              <select
                id="propose-scope"
                className="select"
                value={form.scope}
                onChange={(event) => updateForm('scope', event.target.value as KnowledgeScope)}
              >
                {SCOPES.filter((scope) => isAdmin || !['user', 'global'].includes(scope)).map((scope) => (
                  <option key={scope} value={scope}>
                    {scopeLabel(scope)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="propose-truth">
                확실한 정도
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
                    {truthLabel(value)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="propose-key">
              이름 (영문 키)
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
              내용
            </label>
            <textarea
              id="propose-body"
              className="textarea"
              rows={5}
              maxLength={32768}
              value={form.bodyMd}
              onChange={(event) => updateForm('bodyMd', event.target.value)}
            />
            <p className="help">출처와 확인한 때를 함께 적어 주세요. 비밀번호나 키는 적지 마세요.</p>
          </div>

          <div className="grid grid-2">
            <div className="field">
              <label className="label" htmlFor="propose-sensitivity">
                공개 범위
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
                언제까지 유효한가요? (선택)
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
              바꿀 이전 버전 ID (선택)
            </label>
            <input
              id="propose-supersedes"
              className="input"
              value={form.supersedesId}
              onChange={(event) => updateForm('supersedesId', event.target.value)}
            />
            <p className="help">
              비워 두면 서버가 같은 이름의 기억과 다른지 먼저 확인합니다.
            </p>
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handlePropose()}
              disabled={busy !== null || !form.key.trim() || !form.bodyMd.trim()}
            >
              {busy === 'propose' ? '저장 중…' : '기억 저장'}
            </button>
          </div>
        </FormDisclosure>
      ) : null}

      <FormDisclosure title="이름으로 이전 버전 찾기">

        <div className="grid grid-2">
          <div className="field">
            <label className="label" htmlFor="history-scope">
              찾을 범위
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
                  {scopeLabel(scope)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="history-scope-entity">
              대상 ID (선택)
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
            기억 이름 (영문 키)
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
            {busy === 'history' ? '찾는 중…' : '이전 버전 찾기'}
          </button>
        </div>

        {versionList(historyInput)}
      </FormDisclosure>
    </>
  )
}
