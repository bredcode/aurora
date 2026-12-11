import { describe, expect, it } from 'vitest'
import {
  DRAFT_KEY_PREFIX,
  EMPTY_RESULT_DRAFT,
  LEGACY_DRAFT_KEY,
  clearDraft,
  clearDraftsForUser,
  draftKey,
  loadDraft,
  sanitizeDraftRecord,
  saveDraft,
  type ResultDraft,
} from '../draftStorage'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()

  get length(): number {
    return this.map.size
  }

  clear(): void {
    this.map.clear()
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.map.delete(key)
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
}

const DRAFT: ResultDraft = {
  title: '공식 무료 정책 확인 2건',
  body: '확인한 사실과 미확인을 구분해 적음',
  sourceUrl: 'https://example.com/policy',
  observedAt: '2026-12-11T09:00',
  unknowns: '가격 변경 시점',
  completion: 'partial',
}

describe('draft keys', () => {
  it('scopes the key by account and task', () => {
    expect(draftKey({ userId: 'user-a', taskId: 'task-1' })).toBe('aurora:draft:user-a:task-1')
    expect(draftKey({ userId: 'user-b', taskId: 'task-1' })).not.toBe(
      draftKey({ userId: 'user-a', taskId: 'task-1' }),
    )
    expect(draftKey({ userId: 'user-a', taskId: 'task-2' })).not.toBe(
      draftKey({ userId: 'user-a', taskId: 'task-1' }),
    )
  })

  it('neutralises separators and empty identifiers so keys cannot be forged', () => {
    expect(draftKey({ userId: '', taskId: '' })).toBe('aurora:draft:anonymous:unassigned')
    expect(draftKey({ userId: 'user:a', taskId: 'task/1' })).toBe('aurora:draft:user_a:task_1')
    expect(draftKey({ userId: '../..', taskId: 'x'.repeat(200) }).length).toBeLessThanOrEqual(
      DRAFT_KEY_PREFIX.length + 64 + 1 + 64,
    )
  })
})

describe('saveDraft / loadDraft', () => {
  it('keeps drafts of different accounts and tasks apart', () => {
    const store = new MemoryStorage()
    saveDraft({ userId: 'user-a', taskId: 'task-1' }, DRAFT, store)

    const otherUser = loadDraft({ userId: 'user-b', taskId: 'task-1' }, store)
    expect(otherUser.status).toBe('empty')
    expect(otherUser.draft).toEqual(EMPTY_RESULT_DRAFT)

    const otherTask = loadDraft({ userId: 'user-a', taskId: 'task-2' }, store)
    expect(otherTask.status).toBe('empty')

    const same = loadDraft({ userId: 'user-a', taskId: 'task-1' }, store)
    expect(same.status).toBe('loaded')
    expect(same.draft).toEqual(DRAFT)
  })

  it('reports unavailable instead of throwing when storage is missing', () => {
    expect(saveDraft({ userId: 'u', taskId: 't' }, DRAFT, null)).toBe('unavailable')
    expect(loadDraft({ userId: 'u', taskId: 't' }, null).status).toBe('unavailable')
    expect(() => clearDraft({ userId: 'u', taskId: 't' }, null)).not.toThrow()
  })

  it('discards unparseable JSON and removes the broken key', () => {
    const store = new MemoryStorage()
    const key = draftKey({ userId: 'u', taskId: 't' })
    store.setItem(key, '{"title": "half-writ')

    const result = loadDraft({ userId: 'u', taskId: 't' }, store)
    expect(result.status).toBe('corrupted')
    expect(result.draft).toEqual(EMPTY_RESULT_DRAFT)
    expect(store.getItem(key)).toBeNull()
  })

  it('rejects non-object and wrongly typed payloads', () => {
    const store = new MemoryStorage()
    const key = draftKey({ userId: 'u', taskId: 't' })

    for (const payload of ['"just a string"', '[1,2,3]', 'null', '42']) {
      store.setItem(key, payload)
      expect(loadDraft({ userId: 'u', taskId: 't' }, store).status).toBe('corrupted')
      expect(store.getItem(key)).toBeNull()
    }

    store.setItem(key, JSON.stringify({ ...DRAFT, title: 123 }))
    expect(loadDraft({ userId: 'u', taskId: 't' }, store).status).toBe('corrupted')

    store.setItem(key, JSON.stringify({ ...DRAFT, completion: 'invented-status' }))
    expect(loadDraft({ userId: 'u', taskId: 't' }, store).status).toBe('corrupted')
    expect(sanitizeDraftRecord({ ...DRAFT, unknowns: ['array'] })).toBeNull()
  })

  it('truncates over-long fields instead of storing unbounded text', () => {
    const record = sanitizeDraftRecord({ ...DRAFT, title: 'x'.repeat(500) })
    expect(record?.title).toHaveLength(200)
  })

  it('drops the pre-review shared key so no account inherits another draft', () => {
    const store = new MemoryStorage()
    store.setItem(LEGACY_DRAFT_KEY, JSON.stringify(DRAFT))

    const result = loadDraft({ userId: 'user-b', taskId: 'task-9' }, store)
    expect(result.status).toBe('empty')
    expect(store.getItem(LEGACY_DRAFT_KEY)).toBeNull()
    expect(store.getItem('aurora.agent.result-draft.v1')).toBeNull()
  })
})

describe('clearDraft / clearDraftsForUser', () => {
  it('clears only the current task draft', () => {
    const store = new MemoryStorage()
    saveDraft({ userId: 'u', taskId: 'task-1' }, DRAFT, store)
    saveDraft({ userId: 'u', taskId: 'task-2' }, DRAFT, store)

    clearDraft({ userId: 'u', taskId: 'task-1' }, store)
    expect(loadDraft({ userId: 'u', taskId: 'task-1' }, store).status).toBe('empty')
    expect(loadDraft({ userId: 'u', taskId: 'task-2' }, store).status).toBe('loaded')
  })

  it('removes every task draft of one account on sign-out and leaves others alone', () => {
    const store = new MemoryStorage()
    saveDraft({ userId: 'user-a', taskId: 'task-1' }, DRAFT, store)
    saveDraft({ userId: 'user-a', taskId: 'task-2' }, DRAFT, store)
    saveDraft({ userId: 'user-b', taskId: 'task-1' }, DRAFT, store)
    store.setItem(LEGACY_DRAFT_KEY, JSON.stringify(DRAFT))
    store.setItem('unrelated-key', 'keep me')

    expect(clearDraftsForUser('user-a', store)).toBe(2)
    expect(loadDraft({ userId: 'user-a', taskId: 'task-1' }, store).status).toBe('empty')
    expect(loadDraft({ userId: 'user-a', taskId: 'task-2' }, store).status).toBe('empty')
    expect(loadDraft({ userId: 'user-b', taskId: 'task-1' }, store).status).toBe('loaded')
    expect(store.getItem(LEGACY_DRAFT_KEY)).toBeNull()
    expect(store.getItem('unrelated-key')).toBe('keep me')
  })
})
