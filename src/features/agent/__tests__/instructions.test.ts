import { describe, expect, it } from 'vitest'
import {
  AGENT_REPEAT_INSTRUCTIONS,
  AGENT_SHORT_INSTRUCTIONS,
  buildResultMarkdown,
  buildTaskBriefMarkdown,
  resultPayloadFromDraft,
  taskBriefFields,
} from '../instructions'
import { EMPTY_RESULT_DRAFT, type ResultDraft } from '../draftStorage'
import type { TaskSummary } from '../../../lib/auroraApi'

const DRAFT: ResultDraft = {
  title: '확인 완료',
  body: '공식 페이지에서 확인함',
  sourceUrl: 'https://example.org/policy',
  observedAt: '2026-12-11T10:00',
  unknowns: '예약 실행 미검증',
  completion: 'partial',
}

const TASK: TaskSummary = {
  id: 'task-1',
  title: '무료 정책 조사',
  kind: 'EXECUTE',
  status: 'claimed',
  priority: 60,
  claimedBy: 'entity-1',
  assignedTo: 'entity-1',
  lockedUntil: '2026-12-11T11:00:00Z',
  dueAt: '2026-12-20T09:00:00Z',
  version: 2,
  createdAt: '2026-12-11T08:00:00Z',
  updatedAt: '2026-12-11T08:00:00Z',
  leaseToken: 'secret-lease-token',
  payload: {
    objective: '후보 5개 조사',
    constraints: ['결제 금지', '', 3],
    acceptance: ['서비스명'],
    allowed_actions: ['read_public'],
    unrelated: { nested: true },
  },
}

describe('agent instruction text', () => {
  it('carries the §9.4 nine steps and a short version', () => {
    expect(AGENT_REPEAT_INSTRUCTIONS).toContain('등록된 실행자')
    expect(AGENT_REPEAT_INSTRUCTIONS.split('\n')).toHaveLength(10)
    expect(AGENT_REPEAT_INSTRUCTIONS).toContain('9. 유료 이용')
    expect(AGENT_SHORT_INSTRUCTIONS).toContain('업무 하나 가져오기')
    expect(AGENT_SHORT_INSTRUCTIONS.length).toBeLessThan(AGENT_REPEAT_INSTRUCTIONS.length)
  })
})

describe('task brief fields', () => {
  it('keeps only the documented string fields', () => {
    expect(taskBriefFields(TASK.payload)).toEqual({
      objective: '후보 5개 조사',
      constraints: ['결제 금지'],
      acceptance: ['서비스명'],
      allowedActions: ['read_public'],
    })
  })

  it('tolerates a missing payload', () => {
    expect(taskBriefFields(null)).toEqual({
      objective: null,
      constraints: [],
      acceptance: [],
      allowedActions: [],
    })
  })
})

describe('copyable Markdown', () => {
  it('builds the task brief with the documented fields and the raw payload, never the lease token', () => {
    const markdown = buildTaskBriefMarkdown(TASK)
    expect(markdown).toContain('# 무료 정책 조사')
    expect(markdown).toContain('업무 ID: task-1')
    expect(markdown).toContain('- 결제 금지')
    expect(markdown).toContain('## 원본 payload')
    expect(markdown).toContain('"unrelated"')
    expect(markdown).not.toContain('secret-lease-token')
  })

  it('builds the result body that is sent to v1_submit_task_result', () => {
    expect(resultPayloadFromDraft(DRAFT)).toEqual({
      schema: 'aurora.agent-result.v1',
      body: '공식 페이지에서 확인함',
      sourceUrl: 'https://example.org/policy',
      observedAt: '2026-12-11T10:00',
      unknowns: '예약 실행 미검증',
      completion: 'partial',
    })
    expect(resultPayloadFromDraft(EMPTY_RESULT_DRAFT)).toMatchObject({
      sourceUrl: null,
      observedAt: null,
      unknowns: null,
    })
  })

  it('builds the result Markdown with the answer and its caveats', () => {
    const markdown = buildResultMarkdown(DRAFT)
    expect(markdown).toContain('# 확인 완료')
    expect(markdown).toContain('공식 페이지에서 확인함')
    expect(markdown).toContain('https://example.org/policy')
    expect(markdown).toContain('예약 실행 미검증')
    expect(markdown).toContain('최종 성공 여부는 서버')
  })
})


describe('canonical task objective', () => {
  it('prefers the database column to a legacy payload and includes capability requirements', () => {
    const task = { ...TASK, objective: 'DB 실제 목표', requiredCapabilities: ['research'], verificationLevel: 2 }
    expect(taskBriefFields(task.payload, task.objective).objective).toBe('DB 실제 목표')
    const copy = buildTaskBriefMarkdown(task)
    expect(copy).toContain('DB 실제 목표')
    expect(copy).toContain('research')
    expect(copy).toContain('검증 수준: 2')
    expect(copy).not.toContain('secret-lease-token')
  })
})
