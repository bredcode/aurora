// @vitest-environment node
/**
 * INTEGRATION — migrations and v1 RPCs against a real PostgreSQL engine.
 *
 * PGlite runs the same PostgreSQL server code as Supabase in-process, so this
 * test applies the actual files in `supabase/migrations/` and exercises the real
 * RLS, SECURITY DEFINER functions and triggers. It is NOT a Supabase-hosted
 * test: `auth.users` and `auth.uid()` are stubbed here, and the project has not
 * had the SQL applied yet. Labelled INTEGRATION (AGENTS.md §3), never REAL-APP.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')

const ADMIN_UID = '11111111-1111-4111-8111-111111111111'
const AGENT_UID = '22222222-2222-4222-8222-222222222222'
const AGENT2_UID = '33333333-3333-4333-8333-333333333333'
const VIEWER_UID = '44444444-4444-4444-8444-444444444444'
const UNLINKED_UID = '55555555-5555-4555-8555-555555555555'

let db: PGlite

type Row = Record<string, unknown>

async function query<T extends Row = Row>(sql: string): Promise<T[]> {
  const result = await db.query<T>(sql)
  return result.rows
}

/** Runs `fn` as a logged-in Supabase role with a JWT subject. */
async function as<T>(role: 'authenticated' | 'anon', sub: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set request.jwt.claim.sub = '${sub}'; set role ${role};`)
  try {
    return await fn()
  } finally {
    await db.exec('reset role;')
  }
}

async function rpc<T = Row>(fn: string, args = ''): Promise<T> {
  const rows = await query<{ r: T }>(`select ${fn}(${args}) as r`)
  return rows[0].r
}

const asAdmin = <T>(fn: () => Promise<T>) => as('authenticated', ADMIN_UID, fn)
const asAgent = <T>(fn: () => Promise<T>) => as('authenticated', AGENT_UID, fn)
const asAgent2 = <T>(fn: () => Promise<T>) => as('authenticated', AGENT2_UID, fn)

interface Envelope<T = Record<string, unknown>> {
  ok: boolean
  code: string
  message: string
  data: T
  requestId: string
}

beforeAll(async () => {
  db = await PGlite.create()

  // Supabase provides these roles and the auth schema; mirror the minimum here.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text unique);
    create or replace function auth.uid() returns uuid
    language sql stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
  `)

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()

  expect(files.length).toBeGreaterThan(0)

  for (const file of files) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
  }
})

beforeEach(async () => {
  await db.exec(`
    truncate table
      app_private.events,
      app_private.knowledge,
      app_private.reports,
      app_private.tasks,
      app_private.policies,
      app_private.entities,
      auth.users
    cascade;

    insert into auth.users (id, email) values
      ('${ADMIN_UID}', 'admin@example.test'),
      ('${AGENT_UID}', 'agent@example.test'),
      ('${AGENT2_UID}', 'agent2@example.test'),
      ('${VIEWER_UID}', 'viewer@example.test'),
      ('${UNLINKED_UID}', 'unlinked@example.test');

    insert into app_private.entities (auth_user_id, role, kind, name, handle) values
      ('${ADMIN_UID}', 'admin', 'human', 'Admin', 'admin'),
      ('${AGENT_UID}', 'agent', 'agent', 'Agent One', 'agent1'),
      ('${AGENT2_UID}', 'agent', 'agent', 'Agent Two', 'agent2'),
      ('${VIEWER_UID}', 'viewer', 'human', 'Viewer', 'viewer');
  `)
})

afterAll(async () => {
  await db?.close()
})

const TABLES = ['entities', 'events', 'knowledge', 'policies', 'reports', 'tasks']

describe('P1 schema', () => {
  it('enables row level security on all six work tables', async () => {
    const rows = await query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity
         from pg_class
        where relnamespace = 'app_private'::regnamespace
          and relkind = 'r'
        order by relname`,
    )
    expect(rows.map((row) => row.relname)).toEqual(TABLES)
    expect(rows.every((row) => row.relrowsecurity)).toBe(true)
  })

  it('rejects direct table access from authenticated and anon', async () => {
    for (const table of TABLES) {
      await expect(
        as('authenticated', AGENT_UID, () => query(`select * from app_private.${table}`)),
      ).rejects.toMatchObject({ code: '42501' })
      await expect(as('anon', '', () => query(`select * from app_private.${table}`))).rejects.toMatchObject({
        code: '42501',
      })
    }
  })

  it('does not expose the v1 RPCs to anon', async () => {
    await expect(as('anon', '', () => rpc('public.v1_whoami'))).rejects.toMatchObject({ code: '42501' })
    await expect(
      as('anon', '', () => rpc('public.v1_list_agent_tasks')),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('keeps events append-only', async () => {
    await asAdmin(() => rpc('public.v1_create_smoke_task', `'감사 로그 테스트'`))

    await expect(
      query(`update app_private.events set event_type = 'tampered'`),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(query('delete from app_private.events')).rejects.toMatchObject({ code: '42501' })
  })
})

describe('v1_whoami', () => {
  it('returns the linked entity and role', async () => {
    const admin = await asAdmin(() => rpc<Envelope<{ entity: { role: string; name: string } }>>('public.v1_whoami'))
    expect(admin.ok).toBe(true)
    expect(admin.data.entity.role).toBe('admin')
    expect(admin.data.entity.name).toBe('Admin')

    const agent = await asAgent(() => rpc<Envelope<{ entity: { role: string } }>>('public.v1_whoami'))
    expect(agent.ok).toBe(true)
    expect(agent.data.entity.role).toBe('agent')
  })

  it('reports UNAUTHENTICATED without a session and FORBIDDEN without a linked entity', async () => {
    const anonymous = await as('authenticated', '', () => rpc<Envelope>('public.v1_whoami'))
    expect(anonymous.ok).toBe(false)
    expect(anonymous.code).toBe('UNAUTHENTICATED')

    const unlinked = await as('authenticated', UNLINKED_UID, () => rpc<Envelope>('public.v1_whoami'))
    expect(unlinked.ok).toBe(false)
    expect(unlinked.code).toBe('FORBIDDEN')
  })

  it('refuses a paused entity even when the Auth user is linked', async () => {
    await query(`update app_private.entities set status = 'paused' where auth_user_id = '${AGENT_UID}'`)
    const result = await asAgent(() => rpc<Envelope>('public.v1_whoami'))
    expect(result.ok).toBe(false)
    expect(result.code).toBe('FORBIDDEN')
  })
})

describe('v1_create_smoke_task', () => {
  it('lets only an admin create a task and records an event', async () => {
    const denied = await asAgent(() => rpc<Envelope>('public.v1_create_smoke_task', `'agent tries'`))
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('FORBIDDEN')

    const created = await asAdmin(() =>
      rpc<Envelope<{ task: { id: string; status: string; kind: string } }>>(
        'public.v1_create_smoke_task',
        `'P0 smoke 1'`,
      ),
    )
    expect(created.ok).toBe(true)
    expect(created.data.task.status).toBe('open')
    expect(created.data.task.kind).toBe('SMOKE')

    const events = await query<{ event_type: string }>(
      `select event_type from app_private.events where target_id = '${created.data.task.id}'`,
    )
    expect(events.map((event) => event.event_type)).toEqual(['task.created'])
  })

  it('validates the title and refuses an empty one', async () => {
    const empty = await asAdmin(() => rpc<Envelope>('public.v1_create_smoke_task', `'   '`))
    expect(empty.ok).toBe(false)
    expect(empty.code).toBe('VALIDATION_ERROR')
  })
})

describe('v1_list_agent_tasks', () => {
  it('shows open work plus the caller’s claimed work, and everything to an admin', async () => {
    const first = await asAdmin(() =>
      rpc<Envelope<{ task: { id: string } }>>('public.v1_create_smoke_task', `'첫 번째'`),
    )
    await asAdmin(() => rpc('public.v1_create_smoke_task', `'두 번째'`))
    await asAgent(() => rpc('public.v1_claim_task', `'${first.data.task.id}'`))

    const agentList = await asAgent(() => rpc<Envelope<{ tasks: { status: string }[]; count: number }>>('public.v1_list_agent_tasks'))
    expect(agentList.ok).toBe(true)
    expect(agentList.data.count).toBe(2)
    expect(agentList.data.tasks.map((task) => task.status).sort()).toEqual(['claimed', 'open'])

    const adminList = await asAdmin(() => rpc<Envelope<{ count: number }>>('public.v1_list_agent_tasks'))
    expect(adminList.data.count).toBe(2)
  })

  it('refuses a viewer and an unknown status filter', async () => {
    const viewer = await as('authenticated', VIEWER_UID, () => rpc<Envelope>('public.v1_list_agent_tasks'))
    expect(viewer.ok).toBe(false)
    expect(viewer.code).toBe('FORBIDDEN')

    const badStatus = await asAgent(() => rpc<Envelope>(`public.v1_list_agent_tasks`, `'???'`))
    expect(badStatus.ok).toBe(false)
    expect(badStatus.code).toBe('VALIDATION_ERROR')
  })
})

describe('v1_claim_task', () => {
  async function createTask(title = 'P0 smoke'): Promise<string> {
    const created = await asAdmin(() =>
      rpc<Envelope<{ task: { id: string } }>>('public.v1_create_smoke_task', `'${title}'`),
    )
    return created.data.task.id
  }

  it('claims an open task atomically and refuses the second claimant', async () => {
    const taskId = await createTask()

    const first = await asAgent(() =>
      rpc<Envelope<{ task: { status: string; claimedBy: string }; leaseExpiresAt: string }>>(
        'public.v1_claim_task',
        `'${taskId}'`,
      ),
    )
    expect(first.ok).toBe(true)
    expect(first.data.task.status).toBe('claimed')
    expect(first.data.leaseExpiresAt).toBeTruthy()

    const second = await asAgent2(() =>
      rpc<Envelope<{ reason: string }>>('public.v1_claim_task', `'${taskId}'`),
    )
    expect(second.ok).toBe(false)
    expect(second.code).toBe('CONFLICT')
    expect(second.data.reason).toBe('TASK_NOT_OPEN')

    const rows = await query<{ claimed_by: string; status: string }>(
      `select claimed_by, status from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('claimed')

    const claimEvents = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${taskId}' and event_type = 'task.claimed'`,
    )
    expect(claimEvents[0].count).toBe(1)
  })

  it('returns the same lease instead of double-claiming for the same executor', async () => {
    const taskId = await createTask()
    await asAgent(() => rpc('public.v1_claim_task', `'${taskId}'`))

    const again = await asAgent(() =>
      rpc<Envelope<{ reconnected: boolean; task: { id: string } }>>('public.v1_claim_task', `'${taskId}'`),
    )
    expect(again.ok).toBe(true)
    expect(again.data.reconnected).toBe(true)
    expect(again.data.task.id).toBe(taskId)
  })

  it('does not let one executor hold two live leases', async () => {
    const first = await createTask('첫 업무')
    const second = await createTask('둘째 업무')
    await asAgent(() => rpc('public.v1_claim_task', `'${first}'`))

    const blocked = await asAgent(() =>
      rpc<Envelope<{ task: { id: string } }>>('public.v1_claim_task', `'${second}'`),
    )
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('ACTIVE_LEASE_EXISTS')
    expect(blocked.data.task.id).toBe(first)

    const rows = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${second}'`,
    )
    expect(rows[0].status).toBe('open')
  })
})

describe('v1_submit_task_result', () => {
  async function claimedTask(): Promise<string> {
    const created = await asAdmin(() =>
      rpc<Envelope<{ task: { id: string } }>>('public.v1_create_smoke_task', `'제출 테스트'`),
    )
    const taskId = created.data.task.id
    await asAgent(() => rpc('public.v1_claim_task', `'${taskId}'`))
    return taskId
  }

  it('creates exactly one report and moves the task to submitted', async () => {
    const taskId = await claimedTask()

    const submitted = await asAgent(() =>
      rpc<Envelope<{ reportId: string; taskStatus: string }>>(
        'public.v1_submit_task_result',
        `'${taskId}', '확인 완료', '{"schema":"aurora.agent-result.v1"}'::jsonb`,
      ),
    )
    expect(submitted.ok).toBe(true)
    expect(submitted.data.taskStatus).toBe('submitted')

    const reports = await query<{ summary: string; status: string }>(
      `select summary, status from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports).toHaveLength(1)
    expect(reports[0].summary).toBe('확인 완료')
    expect(reports[0].status).toBe('submitted')

    const rows = await query<{ status: string; locked_until: string | null }>(
      `select status, locked_until from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('submitted')
    expect(rows[0].locked_until).toBeNull()

    const events = await query<{ event_type: string }>(
      `select event_type from app_private.events
        where target_id = '${taskId}' and event_type = 'task.submitted'`,
    )
    expect(events).toHaveLength(1)
  })

  it('refuses a second submission and keeps one report', async () => {
    const taskId = await claimedTask()
    await asAgent(() =>
      rpc('public.v1_submit_task_result', `'${taskId}', '첫 제출', '{}'::jsonb`),
    )

    const again = await asAgent(() =>
      rpc<Envelope<{ reason: string }>>(
        'public.v1_submit_task_result',
        `'${taskId}', '두 번째 제출', '{}'::jsonb`,
      ),
    )
    expect(again.ok).toBe(false)
    expect(again.code).toBe('CONFLICT')
    expect(again.data.reason).toBe('ALREADY_SUBMITTED')

    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(1)
  })

  it('refuses a submitter who did not claim the task', async () => {
    const taskId = await claimedTask()

    const other = await asAgent2(() =>
      rpc<Envelope>('public.v1_submit_task_result', `'${taskId}', '남의 업무', '{}'::jsonb`),
    )
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')

    const rows = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('claimed')
  })

  it('blocks an expired lease for the agent and allows an admin override', async () => {
    const taskId = await claimedTask()
    await query(`update app_private.tasks set locked_until = now() - interval '1 minute' where id = '${taskId}'`)

    const expired = await asAgent(() =>
      rpc<Envelope<{ reason: string }>>(
        'public.v1_submit_task_result',
        `'${taskId}', '늦은 제출', '{}'::jsonb`,
      ),
    )
    expect(expired.ok).toBe(false)
    expect(expired.code).toBe('CONFLICT')
    expect(expired.data.reason).toBe('LEASE_EXPIRED')

    const override = await asAdmin(() =>
      rpc<Envelope>('public.v1_submit_task_result', `'${taskId}', '관리자 대리 제출', '{}'::jsonb`),
    )
    expect(override.ok).toBe(true)
  })

  it('validates summary and result shape', async () => {
    const taskId = await claimedTask()

    const blank = await asAgent(() =>
      rpc<Envelope>('public.v1_submit_task_result', `'${taskId}', '  ', '{}'::jsonb`),
    )
    expect(blank.ok).toBe(false)
    expect(blank.code).toBe('VALIDATION_ERROR')

    const notObject = await asAgent(() =>
      rpc<Envelope>('public.v1_submit_task_result', `'${taskId}', '요약', '[1,2,3]'::jsonb`),
    )
    expect(notObject.ok).toBe(false)
    expect(notObject.code).toBe('VALIDATION_ERROR')
  })
})
