// @vitest-environment node
/**
 * UNIT — encrypted backup bundle and restore plan (T20).
 *
 * These tests do not need a database: they exercise the same functions the CLIs
 * use for encryption, manifest checksums and the restore rules, so a change in
 * one place cannot make a backup look verified when it is not.
 */
import { describe, expect, it } from 'vitest'
import {
  BackupError,
  buildDataset,
  decryptBundle,
  encryptBundle,
  foreignKeyOrder,
  planRestore,
  sha256Hex,
  verifyDataset,
} from '../../scripts/lib/backup-bundle.mjs'

const PASSPHRASE = 'correct horse battery staple'
const SCHEMA = '20261211235000_p7_quota_retention_backup'

function sampleTables() {
  return {
    'app_private.tasks': [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: '진행 중 업무',
        status: 'claimed',
        claimed_by: '22222222-2222-4222-8222-222222222222',
        locked_until: '2026-12-11T13:00:00.000Z',
        lease_token: 'raw-lease-token-value',
        payload: { text: '내용' },
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        title: '끝난 업무',
        status: 'done',
        claimed_by: null,
        locked_until: null,
        lease_token: null,
        payload: {},
      },
    ],
    'app_private.policies': [
      { id: '44444444-4444-4444-8444-444444444444', policy_key: 'schedule.daily', kind: 'rule', state: 'active', data: {} },
      { id: '55555555-5555-4555-8555-555555555555', policy_key: 'limit.report_retention_days', kind: 'limit', state: 'active', data: { max: 90 } },
    ],
    'app_private.effect_keys': [
      {
        effect_key: 'post.example.1',
        task_id: '11111111-1111-4111-8111-111111111111',
        action_hash: 'a'.repeat(32),
        state: 'prepared',
      },
    ],
  }
}

describe('backup encryption', () => {
  it('encrypts with AES-256-GCM and decrypts the exact plaintext', () => {
    const plaintext = JSON.stringify({ hello: '세상', n: 1 })
    const first = encryptBundle(plaintext, PASSPHRASE)
    const second = encryptBundle(plaintext, PASSPHRASE)

    // A fresh salt and IV each time: the same data never produces the same file.
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false)
    expect(decryptBundle(first, PASSPHRASE)).toBe(plaintext)
    expect(decryptBundle(second, PASSPHRASE)).toBe(plaintext)
  })

  it('refuses a short passphrase', () => {
    expect(() => encryptBundle('x', 'short')).toThrowError(BackupError)
    try {
      encryptBundle('x', 'short')
    } catch (error) {
      expect((error as BackupError).code).toBe('WEAK_PASSPHRASE')
    }
  })

  it('refuses a wrong passphrase and a changed byte instead of returning partial data', () => {
    const bundle = Buffer.from(encryptBundle('{"a":1}', PASSPHRASE))

    expect(() => decryptBundle(bundle, 'another passphrase entirely')).toThrowError(/복호화에 실패/)
    const tampered = Buffer.from(bundle)
    tampered[tampered.length - 1] ^= 0xff
    expect(() => decryptBundle(tampered, PASSPHRASE)).toThrowError(/복호화에 실패/)

    const truncated = bundle.subarray(0, 20)
    expect(() => decryptBundle(truncated, PASSPHRASE)).toThrowError(BackupError)
  })
})

describe('backup manifest', () => {
  it('removes credential columns and says which ones it removed', () => {
    const { dataset, manifest } = buildDataset({
      tables: sampleTables(),
      schemaVersion: SCHEMA,
      exportAt: '2026-12-11T13:00:00.000Z',
    })

    expect(manifest.redactedColumns['app_private.tasks']).toEqual(['lease_token'])
    expect(dataset.tables['app_private.tasks'].columns).not.toContain('lease_token')
    for (const row of dataset.tables['app_private.tasks'].rows) {
      expect('lease_token' in row).toBe(false)
    }
    expect(manifest.appliedRules).toContain('auth_rows_excluded')
    expect(manifest.tableCounts['app_private.tasks']).toBe(2)
    expect(manifest.tableCounts['app_private.entities']).toBe(0)
    expect(manifest.payloadSha256).toBe(sha256Hex(JSON.stringify(dataset)))
  })

  it('reports a changed row, a missing row and a changed payload', () => {
    const { dataset, manifest } = buildDataset({
      tables: sampleTables(),
      schemaVersion: SCHEMA,
      exportAt: '2026-12-11T13:00:00.000Z',
    })
    expect(verifyDataset(dataset, manifest).ok).toBe(true)

    const edited = structuredClone(dataset)
    edited.tables['app_private.policies'].rows[0].state = 'draft'
    const editedResult = verifyDataset(edited, manifest)
    expect(editedResult.ok).toBe(false)
    expect(editedResult.problems.map((problem) => problem.code)).toContain('PAYLOAD_CHECKSUM')
    expect(editedResult.problems.map((problem) => problem.code)).toContain('TABLE_CHECKSUM')

    const missing = structuredClone(dataset)
    missing.tables['app_private.tasks'].rows.pop()
    const missingResult = verifyDataset(missing, manifest)
    expect(missingResult.problems.map((problem) => problem.code)).toContain('ROW_COUNT')

    const wrongManifest = { ...manifest, format: 'aurora.backup.v0' }
    expect(verifyDataset(dataset, wrongManifest).problems[0].code).toBe('MANIFEST_FORMAT')
  })
})

describe('restore plan', () => {
  it('does not resume claimed work and restores schedules disabled', () => {
    const { dataset } = buildDataset({
      tables: sampleTables(),
      schemaVersion: SCHEMA,
      exportAt: '2026-12-11T13:00:00.000Z',
    })

    const planned = planRestore(dataset)
    const tasks = planned.dataset.tables['app_private.tasks'].rows
    const resumed = tasks.find((task: Record<string, unknown>) => task.title === '진행 중 업무')

    expect(resumed?.status).toBe('blocked')
    expect(resumed?.claimed_by).toBeNull()
    expect(resumed?.locked_until).toBeNull()
    expect(planned.suppressed.claimedTasks).toHaveLength(1)
    expect(planned.suppressed.schedulePolicies[0].policyKey).toBe('schedule.daily')
    expect(planned.suppressed.preparedEffects[0].effectKey).toBe('post.example.1')

    const policies = planned.dataset.tables['app_private.policies'].rows
    const schedule = policies.find((policy: Record<string, unknown>) => policy.policy_key === 'schedule.daily')
    const limit = policies.find((policy: Record<string, unknown>) => policy.policy_key === 'limit.report_retention_days')
    expect(schedule?.state).toBe('draft')
    expect(limit?.state).toBe('active')

    // The source dataset is not mutated by planning.
    expect(dataset.tables['app_private.tasks'].rows[0].status).toBe('claimed')
  })

  it('orders parent tables first and refuses a foreign key cycle', () => {
    const order = foreignKeyOrder(
      [
        { table: 'app_private.reports', column: 'task_id', referencedTable: 'app_private.tasks', referencedColumn: 'id' },
        { table: 'app_private.tasks', column: 'claimed_by', referencedTable: 'app_private.entities', referencedColumn: 'id' },
      ],
      ['app_private.entities', 'app_private.tasks', 'app_private.reports'],
    )
    expect(order.indexOf('app_private.entities')).toBeLessThan(order.indexOf('app_private.tasks'))
    expect(order.indexOf('app_private.tasks')).toBeLessThan(order.indexOf('app_private.reports'))

    expect(() =>
      foreignKeyOrder(
        [
          { table: 'a', column: 'x', referencedTable: 'b', referencedColumn: 'y' },
          { table: 'b', column: 'x', referencedTable: 'a', referencedColumn: 'y' },
        ],
        ['a', 'b'],
      ),
    ).toThrowError(/순환/)
  })
})


describe('A09 backup scope and malformed input',()=>{
 it('includes all three legacy ledgers and rejects an extra table even with a matching payload checksum',()=>{
 const {dataset,manifest}=buildDataset({tables:sampleTables(),schemaVersion:SCHEMA,exportAt:'2026-12-11T13:00:00Z'})
 for(const name of ['batches','items','comparisons'])expect(dataset.tables['app_private.legacy_migration_'+name]).toBeDefined()
 dataset.tables['app_private.unapproved']={columns:[],rows:[]};manifest.payloadSha256=sha256Hex(JSON.stringify(dataset))
 expect(verifyDataset(dataset,manifest).problems.map(p=>p.code)).toContain('TABLE_NOT_ALLOWED')
 })
 it('rejects a mismatched column manifest without throwing',()=>{
 const {dataset,manifest}=buildDataset({tables:sampleTables(),schemaVersion:SCHEMA,exportAt:'2026-12-11T13:00:00Z'})
 dataset.tables['app_private.tasks'].columns.push('secret_token');manifest.payloadSha256=sha256Hex(JSON.stringify(dataset))
 expect(verifyDataset(dataset,manifest).problems.map(p=>p.code)).toContain('TABLE_SHAPE')
 })
})
