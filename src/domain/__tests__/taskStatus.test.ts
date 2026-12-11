import { describe, expect, it } from 'vitest'
import {
  OPERATIONAL_TASK_STATUSES,
  OPERATIONAL_TASK_TRANSITIONS,
  TASK_STATUSES,
  TASK_TRANSITIONS,
  canTransition,
  isOperationalStatus,
  isTerminalStatus,
  type TaskStatus,
} from '../taskStatus'

describe('task status machine (MASTER_SPEC §5.1)', () => {
  it('defines a transition list for every status', () => {
    for (const status of TASK_STATUSES) {
      expect(Array.isArray(TASK_TRANSITIONS[status])).toBe(true)
    }
    expect(Object.keys(TASK_TRANSITIONS)).toHaveLength(TASK_STATUSES.length)
  })

  it('allows the happy path READY → LEASED → RUNNING → VERIFY_PENDING → SUCCEEDED', () => {
    const path: TaskStatus[] = ['READY', 'LEASED', 'RUNNING', 'VERIFY_PENDING', 'SUCCEEDED']
    for (let i = 0; i < path.length - 1; i += 1) {
      expect(canTransition(path[i], path[i + 1])).toBe(true)
    }
  })

  it('rejects shortcuts that would skip verification', () => {
    expect(canTransition('LEASED', 'SUCCEEDED')).toBe(false)
    expect(canTransition('DRAFT', 'RUNNING')).toBe(false)
    expect(canTransition('SUCCEEDED', 'READY')).toBe(false)
    expect(canTransition('FAILED', 'READY')).toBe(false)
  })

  it('keeps external-effect safety: EFFECT_UNKNOWN never goes straight to FAILED', () => {
    expect(canTransition('EFFECT_UNKNOWN', 'FAILED')).toBe(false)
    expect(canTransition('EFFECT_UNKNOWN', 'READY')).toBe(true)
    expect(canTransition('EFFECT_UNKNOWN', 'SUCCEEDED')).toBe(true)
  })

  it('requires a fresh verification round before DISPUTED can succeed', () => {
    expect(canTransition('DISPUTED', 'VERIFY_PENDING')).toBe(true)
    expect(canTransition('DISPUTED', 'SUCCEEDED')).toBe(true)
    expect(canTransition('DISPUTED', 'RUNNING')).toBe(false)
  })

  it('treats only SUCCEEDED, FAILED and CANCELLED as terminal', () => {
    const terminal = TASK_STATUSES.filter(isTerminalStatus)
    expect(terminal).toEqual(['SUCCEEDED', 'FAILED', 'CANCELLED'])
    for (const status of terminal) {
      expect(TASK_TRANSITIONS[status]).toHaveLength(0)
    }
  })

  it('never lists duplicate target states', () => {
    for (const status of TASK_STATUSES) {
      const targets = TASK_TRANSITIONS[status]
      expect(new Set(targets).size).toBe(targets.length)
    }
  })
})

describe('operational queue statuses (server mirror, P2–P4)', () => {
  it('defines a transition list for every status it declares', () => {
    for (const status of OPERATIONAL_TASK_STATUSES) {
      expect(Array.isArray(OPERATIONAL_TASK_TRANSITIONS[status])).toBe(true)
    }
    expect(Object.keys(OPERATIONAL_TASK_TRANSITIONS)).toHaveLength(OPERATIONAL_TASK_STATUSES.length)
  })

  it('only targets declared statuses and never repeats a target', () => {
    for (const status of OPERATIONAL_TASK_STATUSES) {
      const targets = OPERATIONAL_TASK_TRANSITIONS[status]
      expect(new Set(targets).size).toBe(targets.length)
      for (const target of targets) {
        expect(OPERATIONAL_TASK_STATUSES).toContain(target)
      }
    }
  })

  it('keeps the two wait states non-claimable', () => {
    expect(OPERATIONAL_TASK_TRANSITIONS.waiting_dependency).not.toContain('claimed')
    expect(OPERATIONAL_TASK_TRANSITIONS.waiting_approval).not.toContain('claimed')
    expect(OPERATIONAL_TASK_TRANSITIONS.waiting_dependency).toContain('open')
    expect(OPERATIONAL_TASK_TRANSITIONS.waiting_approval).toContain('done')
  })

  it('recognises only declared operational statuses from a server string', () => {
    expect(isOperationalStatus('waiting_approval')).toBe(true)
    expect(isOperationalStatus('READY')).toBe(false)
    expect(isOperationalStatus('')).toBe(false)
  })
})
