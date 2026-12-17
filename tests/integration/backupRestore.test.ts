// @vitest-environment node
/**
 * INTEGRATION — encrypted export from a real PostgreSQL (PGlite), decrypted and
 * restored into a second, isolated database, then verified (T20).
 *
 * PGlite runs the same PostgreSQL server code as Supabase in-process, so the
 * real schema, foreign keys and CHECK constraints are exercised. This is still
 * not a Supabase-hosted restore and is labelled INTEGRATION, never REAL-APP.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import {
  buildDataset,
  decryptBundle,
  dumpDatabase,
  encryptBundle,
  planRestore,
  restoreDataset,
  sha256Hex,
  verifyDataset,
  verifyRestored,
} from '../../scripts/lib/backup-bundle.mjs'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')
const PASSPHRASE = 'backup test passphrase 2026'
const ADMIN_UID = '11111111-1111-4111-8111-111111111111'
const PASSPHRASE_ENV_BACKUP = process.env.AURORA_BACKUP_PASSPHRASE

async function createMigrated(): Promise<PGlite> {
  const db = await PGlite.create()
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text unique);
    create or replace function auth.uid() returns uuid
    language sql stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
  `)
  for (const file of readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
  }
  return db
}

const open: PGlite[] = []

afterAll(async () => {
  for (const db of open) await db.close()
})

describe('encrypted backup → isolated restore', () => {
  it('round-trips the real schema and restores without resuming work', async () => {
    const source = await createMigrated()
    open.push(source)

    await source.exec(`
      insert into auth.users (id, email) values ('${ADMIN_UID}', 'admin@example.test');
      insert into app_private.entities (auth_user_id, role, kind, name, handle)
      values ('${ADMIN_UID}', 'admin', 'human', 'Admin', 'admin');
    `)

    const entity = (await source.query(`select id from app_private.entities where handle = 'admin'`)).rows[0] as {
      id: string
    }

    await source.query(
      `insert into app_private.tasks (title, status, claimed_by, locked_until, lease_token, payload)
       values ('진행 중 업무', 'claimed', $1, now() + interval '30 minutes', '99999999-9999-4999-8999-999999999999', '{"text":"요청"}'::jsonb)`,
      [entity.id],
    )
    await source.query(`insert into app_private.tasks (title, status) values ('끝난 업무', 'done')`)
    const claimed = (await source.query(`select id from app_private.tasks where status = 'claimed'`)).rows[0] as {
      id: string
    }

    await source.query(
      `insert into app_private.reports (task_id, author_entity_id, kind, status, summary, body, evidence, metadata)
       values ($1, $2, 'result', 'submitted', '진행 중 업무 결과', '{}'::jsonb, '[]'::jsonb, '{}'::jsonb)`,
      [claimed.id, entity.id],
    )
    await source.query(
      `insert into app_private.knowledge (scope, key, body_md, truth_state)
       values ('workspace', 'backup-roundtrip', '복원 뒤에도 남아야 하는 기억', 'observed')`,
    )
    await source.query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('schedule.daily-briefing', 'rule', 'active', 1, '{"cron":"0 8 * * *"}'::jsonb)`,
    )
    await source.query(
      `insert into app_private.effect_keys (effect_key, task_id, action_hash, state, prepared_by)
       values ('post.example.roundtrip', $1, '${'a'.repeat(32)}', 'prepared', $2)`,
      [claimed.id, entity.id],
    )

    // A43 승인 장부 — 결정·답변은 `events` 에 남지 않으므로 백업에 실려야 복원으로 되살아난다.
    await source.query(
      `insert into app_private.agent_approvals
         (requester_agent_id, title, summary, action_type, payload, status, decided_by, decision_note, decided_at)
       values ($1, '백업 왕복 승인', '승인 장부도 복원되어야 한다', 'drive_upload', '{"files":1}'::jsonb,
               'approved', $1, '올려도 됩니다.', now())`,
      [entity.id],
    )

    const dumped = await dumpDatabase(source, {
      schemaVersion: '20261211235000_p7_quota_retention_backup',
      exportAt: new Date().toISOString(),
      databaseName: 'pglite-integration',
    })

    // Credential-shaped columns never enter the payload.
    expect(dumped.manifest.redactedColumns['app_private.tasks']).toEqual(['lease_token'])
    expect(dumped.payload).not.toContain('99999999-9999-4999-8999-999999999999')
    expect(dumped.manifest.tableCounts['app_private.tasks']).toBe(2)
    expect(dumped.manifest.tableCounts['app_private.entities']).toBe(1)
    expect(dumped.manifest.tableCounts['app_private.agent_approvals']).toBe(1)

    // Encrypt, then read it back the way the verify CLI does.
    const bundle = encryptBundle(dumped.payload, PASSPHRASE)
    expect(sha256Hex(bundle)).toMatch(/^[0-9a-f]{64}$/)
    const decrypted = JSON.parse(decryptBundle(bundle, PASSPHRASE))
    const verified = verifyDataset(decrypted, dumped.manifest)
    expect(verified.problems).toEqual([])
    expect(verified.ok).toBe(true)

    const planned = planRestore(decrypted)
    expect(planned.suppressed.claimedTasks).toHaveLength(1)
    expect(planned.suppressed.schedulePolicies).toHaveLength(1)
    expect(planned.suppressed.preparedEffects).toHaveLength(1)
    expect(planned.suppressed.authBindingsCleared).toHaveLength(1)

    const target = await createMigrated()
    open.push(target)
    const restored = await restoreDataset(target, planned.dataset, { constraints: dumped.constraints })
    expect(restored.inserted['app_private.tasks']).toBe(2)
    expect(restored.order.indexOf('app_private.entities')).toBeLessThan(restored.order.indexOf('app_private.tasks'))

    const checked = await verifyRestored(target, planned.dataset, { constraints: dumped.constraints })
    expect(checked.problems).toEqual([])
    expect(checked.ok).toBe(true)
    expect(checked.preparedEffects).toBe(1)

    const tasks = (await target.query(`select title, status, claimed_by, locked_until from app_private.tasks order by title`))
      .rows as { title: string; status: string; claimed_by: string | null; locked_until: string | null }[]
    expect(tasks.map((task) => task.status)).toEqual(['done', 'blocked'])
    const openTask = tasks.find((task) => task.title === '진행 중 업무')
    expect(openTask?.claimed_by).toBeNull()
    expect(openTask?.locked_until).toBeNull()

    const policy = (await target.query(`select state from app_private.policies where policy_key = 'schedule.daily-briefing'`))
      .rows[0] as { state: string }
    expect(policy.state).toBe('draft')

    const knowledge = (await target.query(`select body_md from app_private.knowledge`)).rows[0] as { body_md: string }
    expect(knowledge.body_md).toBe('복원 뒤에도 남아야 하는 기억')

    // A43: 승인 요청·결정·답변이 복원 뒤에도 그대로다.
    const approvals = (
      await target.query(`select title, status, action_type, payload, decision_note from app_private.agent_approvals`)
    ).rows as { title: string; status: string; action_type: string; payload: unknown; decision_note: string | null }[]
    expect(approvals).toHaveLength(1)
    expect(approvals[0].title).toBe('백업 왕복 승인')
    expect(approvals[0].status).toBe('approved')
    expect(approvals[0].action_type).toBe('drive_upload')
    expect(approvals[0].payload).toEqual({ files: 1 })
    expect(approvals[0].decision_note).toBe('올려도 됩니다.')

    // Auth rows are not exported, so the login link is cleared and must be
    // re-linked after re-authentication.
    const restoredEntity = (await target.query(`select auth_user_id from app_private.entities`)).rows[0] as {
      auth_user_id: string | null
    }
    expect(restoredEntity.auth_user_id).toBeNull()
  }, 30000)

  it('reports a row changed after the manifest instead of restoring it as verified', async () => {    const source = await createMigrated()
    open.push(source)
    await source.query(`insert into app_private.policies (policy_key, kind, state, version, data)
                        values ('limit.report_retention_days', 'limit', 'active', 1, '{"max":90}'::jsonb)`)

    const dumped = await dumpDatabase(source, {
      schemaVersion: '20261211235000_p7_quota_retention_backup',
      exportAt: new Date().toISOString(),
    })
    const tampered = JSON.parse(dumped.payload)
    tampered.tables['app_private.policies'].rows[0].data = { max: 1 }

    const result = verifyDataset(tampered, dumped.manifest)
    expect(result.ok).toBe(false)
    expect(result.problems.map((problem) => problem.code)).toContain('PAYLOAD_CHECKSUM')
    expect(result.problems.map((problem) => problem.code)).toContain('TABLE_CHECKSUM')
  }, 30000)

  it('keeps a bundle exported before the approval ledger verifiable', () => {
    // A43 이전에 뜬 백업에는 agent_approvals 가 없다 — 그 백업도 그대로 검증·복원되어야 한다.
    const oldBundle = buildDataset({
      tables: {},
      schemaVersion: '20261211235000_p7_quota_retention_backup',
      exportAt: '2026-12-15T00:00:00.000Z',
    })
    const oldDataset = JSON.parse(JSON.stringify(oldBundle.dataset))
    const oldManifest = JSON.parse(JSON.stringify(oldBundle.manifest))
    delete oldDataset.tables['app_private.agent_approvals']
    delete oldManifest.tables['app_private.agent_approvals']
    delete oldManifest.tableCounts['app_private.agent_approvals']
    delete oldManifest.tableChecksums['app_private.agent_approvals']
    oldManifest.payloadSha256 = sha256Hex(JSON.stringify(oldDataset))

    const verified = verifyDataset(oldDataset, oldManifest)
    expect(verified.problems).toEqual([])
    expect(verified.ok).toBe(true)

    // 같은 모양이라도 schemaVersion 이 A43 이후면 빠진 장부는 결함이다.
    const newBundle = buildDataset({
      tables: {},
      schemaVersion: '20261217090000_a43_agent_approvals',
      exportAt: '2026-12-17T00:00:00.000Z',
    })
    const newDataset = JSON.parse(JSON.stringify(newBundle.dataset))
    const newManifest = JSON.parse(JSON.stringify(newBundle.manifest))
    delete newDataset.tables['app_private.agent_approvals']
    delete newManifest.tables['app_private.agent_approvals']
    newManifest.payloadSha256 = sha256Hex(JSON.stringify(newDataset))

    const missing = verifyDataset(newDataset, newManifest)
    expect(missing.ok).toBe(false)
    expect(missing.problems.map((problem) => problem.code)).toContain('TABLE_MISSING')
  })
})

describe('backup passphrase handling in the environment', () => {
  it('does not leave the test passphrase in the environment', () => {
    // The scripts read the passphrase from an env var; tests pass it directly so
    // CI never needs a secret. This asserts the test itself changed nothing.
    expect(process.env.AURORA_BACKUP_PASSPHRASE).toBe(PASSPHRASE_ENV_BACKUP)
  })
})
