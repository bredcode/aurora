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
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { seatAgents } from '../../src/features/meeting/room'
import { appsByAgent } from '../../src/features/meeting/appIcons'
import type { AdminTaskListData, AgentListData, BindingListData } from '../../src/lib/auroraApi'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')

const ADMIN_UID = '11111111-1111-4111-8111-111111111111'
const AGENT_UID = '22222222-2222-4222-8222-222222222222'
const AGENT2_UID = '33333333-3333-4333-8333-333333333333'
const VIEWER_UID = '44444444-4444-4444-8444-444444444444'
const LMB_UID = '66666666-6666-4666-8666-666666666666'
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
  /** Set by the P2 idempotency layer when a stored answer is replayed. */
  replayed?: boolean
}

beforeAll(async () => {
  db = await PGlite.create()

  // Supabase provides these roles and the auth schema; mirror the minimum here.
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
      app_private.agent_approvals,
      app_private.agent_api_keys,
      app_private.events,
      app_private.backup_manifests,
      app_private.release_gates,
      app_private.resource_controls,
      app_private.notice_recipients,
      app_private.notices,
      app_private.notifications,
      app_private.notification_settings,
      app_private.goal_measurements,
      app_private.learning_proposals,
      app_private.legacy_migration_comparisons,
      app_private.legacy_migration_items,
      app_private.legacy_migration_batches,
      app_private.evaluations,
      app_private.knowledge,
      app_private.reports,
      app_private.tasks,
      app_private.policies,
      app_private.idempotency_keys,
      app_private.entities,
      auth.users
    cascade;

    insert into auth.users (id, email) values
      ('${ADMIN_UID}', 'admin@example.test'),
      ('${AGENT_UID}', 'agent@example.test'),
      ('${AGENT2_UID}', 'agent2@example.test'),
      ('${VIEWER_UID}', 'viewer@example.test'),
      ('${UNLINKED_UID}', 'unlinked@example.test'),
      ('${LMB_UID}', 'lmb@example.test');

    insert into app_private.entities (auth_user_id, role, kind, name, handle) values
      ('${ADMIN_UID}', 'admin', 'human', 'Admin', 'admin'),
      ('${AGENT_UID}', 'agent', 'agent', 'Agent One', 'agent1'),
      ('${AGENT2_UID}', 'agent', 'agent', 'Agent Two', 'agent2'),
      ('${VIEWER_UID}', 'viewer', 'human', 'Viewer', 'viewer'),
      -- 기획(PLAN) 담당 총괄. A12 부터 PLAN 업무는 이 에이전트에게만 배정된다.
      ('${LMB_UID}', 'agent', 'agent', '이명박', 'lmb');

    update app_private.entities
       set meta = '{"capabilities":["orchestrate"]}'::jsonb
     where auth_user_id = '${LMB_UID}';

    insert into app_private.resource_controls (id) values (true) on conflict (id) do nothing;
  `)
})

afterAll(async () => {
  await db?.close()
})

const TABLES = [
  'agent_api_keys',
  'agent_approvals',
  'backup_manifests',
  'effect_keys',
  'entities',
  'evaluations',
  'events',
  'goal_measurements',
  'idempotency_keys',
  'knowledge',
  'learning_proposals',
  'legacy_migration_batches',
  'legacy_migration_comparisons',
  'legacy_migration_items',
  'notice_recipients',
  'notices',
  'notification_settings',
  'notifications',
  'policies',
  'release_gates',
  'reports',
  'resource_controls',
  'tasks',
]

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

// ---------------------------------------------------------------------------
// P2 — lease heartbeat, expiry reclaim, idempotency, quota limits, state
// machine and admin review. Same environment as above: real PostgreSQL
// (PGlite), stubbed Supabase auth. INTEGRATION, not REAL-APP.
// ---------------------------------------------------------------------------

const REQ_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const REQ_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const REQ_3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const REQ_4 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

type Actor = 'admin' | 'agent' | 'agent2' | 'lmb' | 'viewer' | 'anon' | 'unlinked' | 'scheduler'

async function call<T = Record<string, unknown>>(
  actor: Actor,
  fn: string,
  args = '',
): Promise<Envelope<T>> {
  switch (actor) {
    case 'admin':
      return asAdmin(() => rpc<Envelope<T>>(fn, args))
    case 'agent':
      return asAgent(() => rpc<Envelope<T>>(fn, args))
    case 'agent2':
      return asAgent2(() => rpc<Envelope<T>>(fn, args))
    case 'lmb':
      return as('authenticated', LMB_UID, () => rpc<Envelope<T>>(fn, args))
    case 'viewer':
      return as('authenticated', VIEWER_UID, () => rpc<Envelope<T>>(fn, args))
    case 'anon':
      return as('anon', '', () => rpc<Envelope<T>>(fn, args))
    case 'unlinked':
      return as('authenticated', UNLINKED_UID, () => rpc<Envelope<T>>(fn, args))
    default:
      // Scheduler/cron: no end-user JWT, so auth.uid() is null. The previous
      // test may have left a subject behind on this session, so clear it.
      await db.exec(`set request.jwt.claim.sub = '';`)
      return rpc<Envelope<T>>(fn, args)
  }
}

async function createTask(title = 'P2 업무'): Promise<string> {
  const created = await call<{ task: { id: string } }>('admin', 'public.v1_create_smoke_task', `'${title}'`)
  expect(created.ok).toBe(true)
  return created.data.task.id
}

async function claimTask(
  taskId: string,
  actor: Actor = 'agent',
  requestId?: string,
): Promise<
  Envelope<{
    task: {
      id: string
      status: string
      version: number
      leaseToken?: string | null
      attemptCount?: number
      checkpoint?: Record<string, unknown> | null
      payload?: Record<string, unknown> | null
    }
    leaseExpiresAt: string
    leaseMaxAt: string
  }>
> {
  const args = requestId ? `'${taskId}', '${requestId}'::uuid` : `'${taskId}'`
  return call(actor, 'public.v1_claim_task', args)
}

async function expireLease(taskId: string, ago = '1 minute'): Promise<void> {
  await query(
    `update app_private.tasks set locked_until = now() - interval '${ago}' where id = '${taskId}'`,
  )
}

async function claimWithRequest(
  taskId: string,
  requestId: string,
  actor: Actor = 'agent',
): Promise<Envelope<{ task: { id: string; status: string; version: number }; leaseExpiresAt: string; replayed?: boolean }>> {
  return call(actor, 'public.v1_claim_task', `'${taskId}', '${requestId}'::uuid`)
}

async function submitWithRequest(
  taskId: string,
  requestId: string | null,
  actor: Actor = 'agent',
  summary = '확인 완료',
): Promise<Envelope<{ reportId: string; taskStatus: string; replayed?: boolean }>> {
  const args = requestId
    ? `'${taskId}', '${summary}', '{"schema":"aurora.agent-result.v1"}'::jsonb, '${requestId}'::uuid`
    : `'${taskId}', '${summary}', '{"schema":"aurora.agent-result.v1"}'::jsonb`
  return call(actor, 'public.v1_submit_task_result', args)
}

async function heartbeat(
  taskId: string,
  actor: Actor = 'agent',
  options: {
    note?: string
    next?: string
    checkpoint?: string
    requestId?: string
    version?: number
  } = {},
): Promise<
  Envelope<{
    task: {
      id: string
      status: string
      version: number
      heartbeatCount: number
      hasCheckpoint: boolean
      checkpoint: unknown
      payload?: Record<string, unknown> | null
    }
    leaseExpiresAt: string
    leaseMaxAt: string
    heartbeatCount: number
    checkpointSaved: boolean
    replayed?: boolean
  }>
> {
  const parts = [`'${taskId}'`]
  parts.push(options.note === undefined ? 'null' : `'${options.note}'`)
  parts.push(options.next === undefined ? 'null' : `'${options.next}'`)
  parts.push(options.checkpoint === undefined ? 'null' : `'${options.checkpoint}'::jsonb`)
  parts.push(options.requestId === undefined ? 'null' : `'${options.requestId}'::uuid`)
  parts.push(options.version === undefined ? 'null' : `${options.version}`)
  return call(actor, 'public.v1_heartbeat_lease', parts.join(', '))
}

async function eventTypesFor(taskId: string): Promise<string[]> {
  const rows = await query<{ event_type: string }>(
    `select event_type from app_private.events where target_id = '${taskId}' order by created_at, id`,
  )
  return rows.map((row) => row.event_type)
}

describe('P2 state machine', () => {
  it('rejects transitions the graph forbids even for a direct SQL update', async () => {
    const taskId = await createTask('상태 전이 검사')

    await expect(
      query(`update app_private.tasks set status = 'done' where id = '${taskId}'`),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      query(`update app_private.tasks set status = 'claimed' where id = '${taskId}'`),
    ).rejects.toMatchObject({ code: '23514' })

    const after = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${taskId}'`,
    )
    expect(after[0].status).toBe('open')
  })

  it('keeps done and cancelled terminal', async () => {
    const taskId = await createTask('종료 상태')
    await claimTask(taskId)
    await submitWithRequest(taskId, null)
    const done = await call('admin', 'public.v1_review_task', `'${taskId}', 'done'`)
    expect(done.ok).toBe(true)

    await expect(
      query(`update app_private.tasks set status = 'open' where id = '${taskId}'`),
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('publishes the enforced graph through v1_task_state_machine', async () => {
    const graph = await call<{
      statuses: string[]
      terminal: string[]
      transitions: { from: string; to: string; actor: string }[]
    }>('agent', 'public.v1_task_state_machine')

    expect(graph.ok).toBe(true)
    expect(graph.data.statuses).toEqual([
      'waiting_dependency',
      'waiting_approval',
      'open',
      'claimed',
      'submitted',
      'done',
      'blocked',
      'cancelled',
      'failed',
    ])
    expect(graph.data.terminal).toEqual(['done', 'cancelled', 'failed'])

    const edges = graph.data.transitions.map((t) => `${t.from}->${t.to}`)
    expect(edges).toContain('open->claimed')
    expect(edges).toContain('claimed->submitted')
    expect(edges).toContain('submitted->done')
    expect(edges).toContain('submitted->open')
    expect(edges).toContain('blocked->open')
    expect(edges).toContain('waiting_dependency->open')
    expect(edges).toContain('submitted->waiting_approval')
    expect(edges).toContain('waiting_approval->done')
    expect(edges).not.toContain('done->open')
    expect(edges).not.toContain('open->done')
    expect(edges).not.toContain('cancelled->open')
    expect(edges).not.toContain('waiting_dependency->claimed')
  })
})

describe('v1_heartbeat_lease', () => {
  it('extends the lease and records a heartbeat event', async () => {
    const taskId = await createTask('하트비트')
    const claimed = await claimTask(taskId)
    const firstExpiry = new Date(claimed.data.leaseExpiresAt).getTime()

    await expireLease(taskId, '1 second')
    await query(
      `update app_private.tasks set locked_until = now() + interval '1 minute' where id = '${taskId}'`,
    )

    const result = await heartbeat(taskId, 'agent', { note: '10건 중 4건 확인', next: '원문 확인' })
    expect(result.ok).toBe(true)
    expect(result.data.heartbeatCount).toBe(1)
    expect(new Date(result.data.leaseExpiresAt).getTime()).toBeGreaterThan(Date.now())
    expect(new Date(result.data.leaseMaxAt).getTime()).toBeGreaterThan(firstExpiry)

    const rows = await query<{ heartbeat_count: number; last_heartbeat_at: string }>(
      `select heartbeat_count, last_heartbeat_at from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].heartbeat_count).toBe(1)
    expect(rows[0].last_heartbeat_at).toBeTruthy()
    expect(await eventTypesFor(taskId)).toEqual(['task.created', 'task.claimed', 'task.heartbeat'])
  })

  it('stores a checkpoint and its event without creating a report', async () => {
    const taskId = await createTask('체크포인트')
    await claimTask(taskId)

    const result = await heartbeat(taskId, 'agent', {
      next: '가격표 확인',
      checkpoint: '{"done":["후보 3개"],"next":"가격표","meta":{"savedAt":"2026-12-11T10:00:00Z"}}',
    })
    expect(result.ok).toBe(true)
    expect(result.data.checkpointSaved).toBe(true)
    expect(result.data.task.hasCheckpoint).toBe(true)
    expect(result.data.task.checkpoint).toMatchObject({ next: '가격표' })

    expect(await eventTypesFor(taskId)).toContain('task.checkpoint_saved')
    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(0)
  })

  it('rejects a non-claimant, a task that is not claimed, and a bad checkpoint', async () => {
    const taskId = await createTask('권한 경계')
    await claimTask(taskId)

    const other = await heartbeat(taskId, 'agent2')
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')

    const notArray = await call('agent', 'public.v1_heartbeat_lease', `'${taskId}', null, null, '[1]'::jsonb`)
    expect(notArray.ok).toBe(false)
    expect(notArray.code).toBe('VALIDATION_ERROR')

    const openTask = await createTask('아직 안 가져감')
    const notClaimed = await heartbeat(openTask)
    expect(notClaimed.ok).toBe(false)
    expect(notClaimed.code).toBe('CONFLICT')
    expect((notClaimed.data as { reason?: string }).reason).toBe('TASK_NOT_CLAIMED')
  })

  it('refuses an expired lease for the agent but lets an admin extend it', async () => {
    const taskId = await createTask('만료 임대')
    await claimTask(taskId)
    await expireLease(taskId)

    const expired = await heartbeat(taskId)
    expect(expired.ok).toBe(false)
    expect(expired.code).toBe('CONFLICT')
    expect((expired.data as { reason?: string }).reason).toBe('LEASE_EXPIRED')

    const admin = await heartbeat(taskId, 'admin')
    expect(admin.ok).toBe(true)
  })

  it('stops extending at the maximum total lease', async () => {
    const taskId = await createTask('최대 임대')
    await claimTask(taskId)
    await query(
      `update app_private.tasks set lease_started_at = now() - interval '3 hours' where id = '${taskId}'`,
    )

    const capped = await heartbeat(taskId)
    expect(capped.ok).toBe(false)
    expect(capped.code).toBe('CONFLICT')
    expect((capped.data as { reason?: string }).reason).toBe('LEASE_MAX_REACHED')
  })

  it('checks the expected version when one is supplied', async () => {
    const taskId = await createTask('버전 검증')
    const claimed = await claimTask(taskId)
    const currentVersion = claimed.data.task.version

    const stale = await heartbeat(taskId, 'agent', { version: currentVersion - 1 })
    expect(stale.ok).toBe(false)
    expect(stale.code).toBe('CONFLICT')
    expect((stale.data as { reason?: string }).reason).toBe('VERSION_MISMATCH')

    const fresh = await heartbeat(taskId, 'agent', { version: currentVersion })
    expect(fresh.ok).toBe(true)
  })
})

describe('v1_reclaim_expired_leases', () => {
  it('returns expired work to open, keeps the checkpoint and audits the reclaim', async () => {
    const taskId = await createTask('회수 대상')
    await claimTask(taskId)
    await heartbeat(taskId, 'agent', { checkpoint: '{"next":"마무리"}' })
    await expireLease(taskId)

    const reclaimed = await call<{ reclaimed: number; taskIds: string[]; batchLimit: number }>(
      'admin',
      'public.v1_reclaim_expired_leases',
      '50',
    )
    expect(reclaimed.ok).toBe(true)
    expect(reclaimed.data.reclaimed).toBe(1)
    expect(reclaimed.data.taskIds).toEqual([taskId])

    const rows = await query<{
      status: string
      claimed_by: string | null
      locked_until: string | null
      attempt_count: number
      checkpoint: Record<string, unknown>
    }>(`select status, claimed_by, locked_until, attempt_count, checkpoint from app_private.tasks where id = '${taskId}'`)
    expect(rows[0].status).toBe('open')
    expect(rows[0].claimed_by).toBeNull()
    expect(rows[0].locked_until).toBeNull()
    expect(rows[0].attempt_count).toBe(1)
    expect(rows[0].checkpoint).toMatchObject({ next: '마무리' })

    expect(await eventTypesFor(taskId)).toContain('task.lease_reclaimed')

    const again = await claimTask(taskId)
    expect(again.ok).toBe(true)
    expect(again.data.task.version).toBeGreaterThan(1)
  })

  it('leaves live leases alone and respects the batch limit', async () => {
    await query(
      `update app_private.entities set meta = '{"limits":{"concurrent_claims":3}}'::jsonb
        where auth_user_id = '${AGENT_UID}'`,
    )
    const live = await createTask('살아 있는 임대')
    const first = await createTask('만료 1')
    const second = await createTask('만료 2')

    await claimTask(live)
    await claimTask(first)
    await claimTask(second)
    await expireLease(first)
    await expireLease(second)

    const one = await call<{ reclaimed: number }>('admin', 'public.v1_reclaim_expired_leases', '1')
    expect(one.ok).toBe(true)
    expect(one.data.reclaimed).toBe(1)

    const statuses = await query<{ id: string; status: string }>(
      `select id, status from app_private.tasks where id in ('${live}', '${first}', '${second}')`,
    )
    const byId = Object.fromEntries(statuses.map((row) => [row.id, row.status]))
    expect(byId[live]).toBe('claimed')
    expect([byId[first], byId[second]].filter((status) => status === 'open')).toHaveLength(1)

    const rest = await call<{ reclaimed: number }>('admin', 'public.v1_reclaim_expired_leases', '50')
    expect(rest.data.reclaimed).toBe(1)
  })

  it('lets only an admin use the RPC and only the scheduler call the cron entry point', async () => {
    const taskId = await createTask('권한 회수')
    await claimTask(taskId)
    await expireLease(taskId)

    const agent = await call('agent', 'public.v1_reclaim_expired_leases', '50')
    expect(agent.ok).toBe(false)
    expect(agent.code).toBe('FORBIDDEN')

    // execute on the cron entry point is limited to service_role.
    await expect(
      asAgent(() => rpc('public.v1_reclaim_expired_leases_scheduler', '50')),
    ).rejects.toMatchObject({ code: '42501' })

    const rows = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('claimed')
  })

  it('runs the scheduler entry point without an end-user JWT', async () => {
    const taskId = await createTask('스케줄러 회수')
    await claimTask(taskId)
    await expireLease(taskId)

    const result = await call<{ reclaimed: number }>('scheduler', 'public.v1_reclaim_expired_leases_scheduler', '50')
    expect(result.ok).toBe(true)
    expect(result.data.reclaimed).toBe(1)
  })
})

describe('P2 idempotency', () => {
  it('replays a claim instead of issuing a second lease or event', async () => {
    const taskId = await createTask('멱등 claim')
    await expireLease(taskId, '1 second')
    await query(`update app_private.tasks set locked_until = null, status = 'open', claimed_by = null where id = '${taskId}'`)

    const first = await claimWithRequest(taskId, REQ_1)
    expect(first.ok).toBe(true)
    expect(first.data.replayed).toBeUndefined()

    const second = await claimWithRequest(taskId, REQ_1)
    expect(second.ok).toBe(true)
    expect(second.replayed).toBe(true)
    expect(second.data.task.id).toBe(first.data.task.id)
    expect(second.data.leaseExpiresAt).toBe(first.data.leaseExpiresAt)

    const claimEvents = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${taskId}' and event_type = 'task.claimed'`,
    )
    expect(claimEvents[0].count).toBe(1)
  })

  it('refuses to reuse one request_id for a different request', async () => {
    const first = await createTask('멱등 1')
    const second = await createTask('멱등 2')

    const claimed = await claimWithRequest(first, REQ_1)
    expect(claimed.ok).toBe(true)

    const reused = await claimWithRequest(second, REQ_1)
    expect(reused.ok).toBe(false)
    expect(reused.code).toBe('CONFLICT')
    expect((reused.data as { reason?: string }).reason).toBe('IDEMPOTENCY_KEY_REUSED')

    const rows = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${second}'`,
    )
    expect(rows[0].status).toBe('open')
  })

  it('keeps exactly one report when a submit is retried with the same request_id', async () => {
    const taskId = await createTask('멱등 제출')
    await claimTask(taskId)

    const first = await submitWithRequest(taskId, REQ_2)
    expect(first.ok).toBe(true)

    const retry = await submitWithRequest(taskId, REQ_2)
    expect(retry.ok).toBe(true)
    expect(retry.replayed).toBe(true)
    expect(retry.data.reportId).toBe(first.data.reportId)

    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(1)

    const submittedEvents = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${taskId}' and event_type = 'task.submitted'`,
    )
    expect(submittedEvents[0].count).toBe(1)
  })

  it('counts a replayed heartbeat once', async () => {
    const taskId = await createTask('멱등 하트비트')
    await claimTask(taskId)

    const first = await heartbeat(taskId, 'agent', { requestId: REQ_3, note: '진행' })
    expect(first.ok).toBe(true)
    expect(first.data.heartbeatCount).toBe(1)

    const retry = await heartbeat(taskId, 'agent', { requestId: REQ_3, note: '진행' })
    expect(retry.ok).toBe(true)
    expect(retry.replayed).toBe(true)
    expect(retry.data.heartbeatCount).toBe(1)

    const rows = await query<{ heartbeat_count: number }>(
      `select heartbeat_count from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].heartbeat_count).toBe(1)

    const heartbeatEvents = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${taskId}' and event_type = 'task.heartbeat'`,
    )
    expect(heartbeatEvents[0].count).toBe(1)
  })

  it('scopes request ids per actor', async () => {
    const first = await createTask('멱등 A')
    const second = await createTask('멱등 B')

    const one = await claimWithRequest(first, REQ_4, 'agent')
    const two = await claimWithRequest(second, REQ_4, 'agent2')

    expect(one.ok).toBe(true)
    expect(two.ok).toBe(true)

    const rows = await query<{ count: number }>(
      `select count(*)::int as count from app_private.idempotency_keys where request_id = '${REQ_4}'`,
    )
    expect(rows[0].count).toBe(2)
  })

  it('replays a stored refusal rather than acting again', async () => {
    const taskId = await createTask('멱등 거절')
    await claimTask(taskId)

    const refusal = await claimWithRequest(taskId, REQ_1, 'agent2')
    expect(refusal.ok).toBe(false)
    expect((refusal.data as { reason?: string }).reason).toBe('TASK_NOT_OPEN')

    const retry = await claimWithRequest(taskId, REQ_1, 'agent2')
    expect(retry.ok).toBe(false)
    expect(retry.data).toMatchObject({ reason: 'TASK_NOT_OPEN' })
    expect(retry.replayed).toBe(true)
  })
})

describe('P2 concurrency limits', () => {
  it('enforces a policy limit above one', async () => {
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.agent_concurrent_claims', 'limit', 'active', 1, '{"max":2}'::jsonb)`,
    )

    const first = await createTask('한도 1')
    const second = await createTask('한도 2')
    const third = await createTask('한도 3')

    expect((await claimTask(first)).ok).toBe(true)
    expect((await claimTask(second)).ok).toBe(true)

    const blocked = await claimTask(third)
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('ACTIVE_LEASE_EXISTS')
    expect((blocked.data as { reason?: string; limit?: number }).reason).toBe('CONCURRENCY_LIMIT')
    expect((blocked.data as { limit?: number }).limit).toBe(2)
  })

  it('lets an entity override the policy limit from its meta', async () => {
    await query(
      `update app_private.entities set meta = '{"limits":{"concurrent_claims":2}}'::jsonb
        where id = (select id from app_private.entities where auth_user_id = '${AGENT_UID}')`,
    )

    const first = await createTask('메타 한도 1')
    const second = await createTask('메타 한도 2')

    expect((await claimTask(first)).ok).toBe(true)
    expect((await claimTask(second)).ok).toBe(true)
  })

  it('enforces the quota group limit shared by several agents', async () => {
    await query(
      `update app_private.entities set meta = '{"quota_group":"shared-provider"}'::jsonb
        where auth_user_id in ('${AGENT_UID}', '${AGENT2_UID}')`,
    )
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.quota_group_concurrent_claims', 'limit', 'active', 1, '{"max":1}'::jsonb)`,
    )

    const first = await createTask('그룹 1')
    const second = await createTask('그룹 2')

    expect((await claimTask(first, 'agent')).ok).toBe(true)

    const blocked = await claimTask(second, 'agent2')
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('QUOTA_EXCEEDED')
    expect((blocked.data as { reason?: string; quotaGroup?: string }).reason).toBe('QUOTA_GROUP_LIMIT')
    expect((blocked.data as { quotaGroup?: string }).quotaGroup).toBe('shared-provider')
  })
})

describe('P2 review and cancel', () => {
  async function submittedTask(title = '검수 대상'): Promise<string> {
    const taskId = await createTask(title)
    await claimTask(taskId)
    const submitted = await submitWithRequest(taskId, null)
    expect(submitted.ok).toBe(true)
    return taskId
  }

  it('lets an admin complete a submitted task', async () => {
    const taskId = await submittedTask()

    const done = await call('admin', 'public.v1_review_task', `'${taskId}', 'done', '확인함'`)
    expect(done.ok).toBe(true)

    const rows = await query<{ status: string; finished_at: string | null }>(
      `select status, finished_at from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('done')
    expect(rows[0].finished_at).toBeTruthy()
    expect(await eventTypesFor(taskId)).toContain('task.reviewed')
  })

  it('refuses non-admins, bad decisions and the wrong source status', async () => {
    const taskId = await submittedTask('검수 권한')

    const agent = await call('agent', 'public.v1_review_task', `'${taskId}', 'done'`)
    expect(agent.ok).toBe(false)
    expect(agent.code).toBe('FORBIDDEN')

    const invalid = await call('admin', 'public.v1_review_task', `'${taskId}', 'maybe'`)
    expect(invalid.ok).toBe(false)
    expect(invalid.code).toBe('VALIDATION_ERROR')

    const claimedTask = await createTask('아직 제출 전')
    await claimTask(claimedTask)
    const wrongStatus = await call('admin', 'public.v1_review_task', `'${claimedTask}', 'done'`)
    expect(wrongStatus.ok).toBe(false)
    expect(wrongStatus.code).toBe('CONFLICT')
    expect((wrongStatus.data as { reason?: string }).reason).toBe('INVALID_TRANSITION')
  })

  it('sends work back for rework and lets another agent claim it', async () => {
    const taskId = await submittedTask('재작업')

    const rework = await call('admin', 'public.v1_review_task', `'${taskId}', 'rework', '출처 부족'`)
    expect(rework.ok).toBe(true)

    const rows = await query<{ status: string; claimed_by: string | null; locked_until: string | null }>(
      `select status, claimed_by, locked_until from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('open')
    expect(rows[0].claimed_by).toBeNull()
    expect(rows[0].locked_until).toBeNull()

    const reclaimed = await claimTask(taskId, 'agent2')
    expect(reclaimed.ok).toBe(true)
  })

  it('blocks a submitted task and reopens it', async () => {
    const taskId = await submittedTask('차단·재개')

    const blocked = await call('admin', 'public.v1_review_task', `'${taskId}', 'blocked', '권한 필요'`)
    expect(blocked.ok).toBe(true)

    const reopen = await call('admin', 'public.v1_review_task', `'${taskId}', 'reopen'`)
    expect(reopen.ok).toBe(true)

    const rows = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('open')
  })

  it('cancels a live task, clears its lease and keeps the terminal state', async () => {
    const taskId = await createTask('취소')
    await claimTask(taskId)

    const agent = await call('agent', 'public.v1_cancel_task', `'${taskId}', '그만'`)
    expect(agent.ok).toBe(false)
    expect(agent.code).toBe('FORBIDDEN')

    const cancelled = await call('admin', 'public.v1_cancel_task', `'${taskId}', '요청 철회'`)
    expect(cancelled.ok).toBe(true)

    const rows = await query<{ status: string; locked_until: string | null; finished_at: string | null }>(
      `select status, locked_until, finished_at from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('cancelled')
    expect(rows[0].locked_until).toBeNull()
    expect(rows[0].finished_at).toBeTruthy()
    expect(await eventTypesFor(taskId)).toContain('task.cancelled')

    const again = await call('admin', 'public.v1_cancel_task', `'${taskId}'`)
    expect(again.ok).toBe(false)
    expect(again.code).toBe('CONFLICT')
    expect((again.data as { reason?: string }).reason).toBe('TASK_TERMINAL')
  })
})

describe('P2 security boundary', () => {
  it('does not expose the new RPCs to anon', async () => {
    const calls: [string, string][] = [
      ['public.v1_heartbeat_lease', `null`],
      ['public.v1_review_task', `null, 'done'`],
      ['public.v1_cancel_task', `null`],
      ['public.v1_reclaim_expired_leases', `50`],
      ['public.v1_task_state_machine', ''],
    ]

    for (const [fn, args] of calls) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('keeps app_private helpers unreachable for authenticated', async () => {
    await expect(
      asAgent(() => query(`select app_private.task_transition_allowed('open', 'claimed')`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query('select * from app_private.idempotency_keys')),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('does not grant the scheduler entry point to authenticated at all', async () => {
    await expect(
      asAgent(() => rpc('public.v1_reclaim_expired_leases_scheduler', '50')),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

// ---------------------------------------------------------------------------
// P3 — failure / partial-result reporting, lease token and app bindings.
// Same environment: real PostgreSQL (PGlite), stubbed Supabase auth.
// INTEGRATION, not REAL-APP.
// ---------------------------------------------------------------------------

const REQ_P3_1 = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

interface BindingIds {
  appId: string
  accountId: string
  bindingId: string
}

/** Registers app → app_account → binding rows the way the seed template does. */
async function createBinding(
  options: {
    agentUid?: string
    appName?: string
    accountName?: string
    name?: string
    lifecycle?: string
    availability?: string
    meta?: string
  } = {},
): Promise<BindingIds> {
  const agentUid = options.agentUid ?? AGENT_UID
  const appName = options.appName ?? '앱 A'
  const accountName = options.accountName ?? '계정 A'
  const name = options.name ?? '바인딩 A'
  const lifecycle = options.lifecycle ?? 'active'
  const availability = options.availability ?? 'unknown'
  const meta = options.meta ?? '{"mode":"web_pull","priority":10,"capabilities":["read_public"],"quota_group":"q1"}'

  const app = await query<{ id: string }>(
    `insert into app_private.entities (kind, name) values ('app', '${appName}') returning id`,
  )
  const account = await query<{ id: string }>(
    `insert into app_private.entities (kind, name, app_id)
     values ('app_account', '${accountName}', '${app[0].id}') returning id`,
  )
  const binding = await query<{ id: string }>(
    `insert into app_private.entities
       (kind, name, lifecycle, availability, agent_id, app_id, app_account_id, meta)
     values (
       'binding', '${name}', '${lifecycle}', '${availability}',
       (select id from app_private.entities where auth_user_id = '${agentUid}'),
       '${app[0].id}', '${account[0].id}', '${meta}'::jsonb
     )
     returning id`,
  )

  return { appId: app[0].id, accountId: account[0].id, bindingId: binding[0].id }
}

interface FailureData {
  task: {
    id: string
    status: string
    failureCode: string | null
    claimedBy: string | null
    lockedUntil: string | null
    attemptCount: number
    hasCheckpoint: boolean
    checkpoint: Record<string, unknown> | null
    leaseToken: string | null
    payload?: Record<string, unknown> | null
  }
  reportId: string
  failureCode: string
  disposition: string
  fromStatus: string
  toStatus: string
  attemptCount: number
  retryLimit: number
  partialKept: boolean
  binding: Record<string, unknown> | null
}

async function reportFailure(
  actor: Actor,
  taskId: string,
  token: string | null,
  code: string,
  reason: string,
  options: {
    partial?: string
    requestId?: string
    version?: number
    bindingId?: string | null
  } = {},
): Promise<Envelope<FailureData>> {
  const parts = [
    `'${taskId}'`,
    token === null ? 'null' : `'${token}'::uuid`,
    `'${code}'`,
    `'${reason}'`,
    options.partial === undefined ? `'{}'::jsonb` : `'${options.partial}'::jsonb`,
    options.requestId === undefined ? 'null' : `'${options.requestId}'::uuid`,
    options.version === undefined ? 'null' : `${options.version}`,
    options.bindingId === undefined || options.bindingId === null ? 'null' : `'${options.bindingId}'::uuid`,
  ]
  return call<FailureData>(actor, 'public.v1_report_task_failure', parts.join(', '))
}

async function claimedTaskWithToken(
  title = 'P3 실패 보고',
  actor: Actor = 'agent',
): Promise<{ taskId: string; token: string }> {
  const taskId = await createTask(title)
  const claimed = await claimTask(taskId, actor)
  expect(claimed.ok).toBe(true)
  const token = claimed.data.task.leaseToken
  expect(token).toBeTruthy()
  return { taskId, token: token as string }
}

async function bindingRow(bindingId: string): Promise<{
  lifecycle: string
  availability: string
  user_disabled: boolean
  version: number
  availability_observed_at: string | null
  last_contact_at: string | null
}> {
  const rows = await query<{
    lifecycle: string
    availability: string
    user_disabled: boolean
    version: number
    availability_observed_at: string | null
    last_contact_at: string | null
  }>(
    `select lifecycle, availability, user_disabled, version, availability_observed_at, last_contact_at
       from app_private.entities where id = '${bindingId}'`,
  )
  return rows[0]
}

describe('P3 lease token', () => {
  it('issues a token on claim, returns it to the claimant and clears it on submit', async () => {
    const { taskId, token } = await claimedTaskWithToken('임대 토큰 발급')

    const rows = await query<{ lease_token: string | null }>(
      `select lease_token from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].lease_token).toBe(token)

    const list = await call<{ tasks: { id: string; leaseToken?: string | null }[] }>(
      'agent',
      'public.v1_list_agent_tasks',
    )
    const listed = list.data.tasks.find((task) => task.id === taskId)
    expect(listed).toBeTruthy()
    expect(listed?.leaseToken).toBeUndefined()

    await submitWithRequest(taskId, null)
    const after = await query<{ lease_token: string | null }>(
      `select lease_token from app_private.tasks where id = '${taskId}'`,
    )
    expect(after[0].lease_token).toBeNull()
  })

  it('returns the same token when the page reconnects to its lease', async () => {
    const { taskId, token } = await claimedTaskWithToken('임대 재접속')
    const again = await claimTask(taskId)
    expect(again.ok).toBe(true)
    expect((again.data.task as { leaseToken?: string | null }).leaseToken).toBe(token)
  })
})

describe('v1_report_task_failure', () => {
  it('blocks a policy failure, records a report and an audit event', async () => {
    const { taskId, token } = await claimedTaskWithToken('약관 위반 업무')

    const result = await reportFailure('agent', taskId, token, 'POLICY_BLOCK', '약관이 자동 수집을 금지함')
    expect(result.ok).toBe(true)
    expect(result.data.disposition).toBe('blocked')
    expect(result.data.fromStatus).toBe('claimed')
    expect(result.data.toStatus).toBe('blocked')
    expect(result.data.task.status).toBe('blocked')
    expect(result.data.task.failureCode).toBe('POLICY_BLOCK')
    expect(result.data.task.claimedBy).toBeNull()
    expect(result.data.task.lockedUntil).toBeNull()
    expect(result.data.task.leaseToken).toBeNull()

    const rows = await query<{
      status: string
      failure_code: string | null
      claimed_by: string | null
      finished_at: string | null
    }>(`select status, failure_code, claimed_by, finished_at from app_private.tasks where id = '${taskId}'`)
    expect(rows[0].status).toBe('blocked')
    expect(rows[0].failure_code).toBe('POLICY_BLOCK')
    expect(rows[0].claimed_by).toBeNull()
    expect(rows[0].finished_at).toBeNull()

    const reports = await query<{ kind: string; summary: string; body: Record<string, unknown> }>(
      `select kind, summary, body from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports).toHaveLength(1)
    expect(reports[0].kind).toBe('result')
    expect(reports[0].summary).toContain('POLICY_BLOCK')
    expect(reports[0].body).toMatchObject({
      schema: 'aurora.task-failure.v1',
      failureCode: 'POLICY_BLOCK',
      fromStatus: 'claimed',
      toStatus: 'blocked',
    })

    expect(await eventTypesFor(taskId)).toContain('task.failure_reported')
  })

  it('reopens retryable work with the partial result kept for the next executor', async () => {
    const { taskId, token } = await claimedTaskWithToken('자료 부족 업무')

    const result = await reportFailure('agent', taskId, token, 'MISSING_INPUT', '입력 링크가 사라짐', {
      partial: '{"checked":["후보 A"],"missing":["가격표"]}',
    })
    expect(result.ok).toBe(true)
    expect(result.data.toStatus).toBe('open')
    expect(result.data.partialKept).toBe(true)
    expect(result.data.task.status).toBe('open')
    expect(result.data.task.checkpoint).toMatchObject({ partialOutcome: { missing: ['가격표'] } })

    const rows = await query<{ checkpoint: Record<string, unknown>; status: string; attempt_count: number }>(
      `select checkpoint, status, attempt_count from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('open')
    expect(rows[0].attempt_count).toBe(1)
    expect(rows[0].checkpoint).toMatchObject({
      partialOutcome: { checked: ['후보 A'] },
      lastFailure: { code: 'MISSING_INPUT', toStatus: 'open' },
    })

    const reports = await query<{ body: Record<string, unknown> }>(
      `select body from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].body).toMatchObject({
      failureCode: 'MISSING_INPUT',
      partialKept: true,
      completion: 'partial',
      toStatus: 'open',
    })

    // A different executor picks it up and can read the partial outcome.
    const reclaimed = await claimTask(taskId, 'agent2')
    expect(reclaimed.ok).toBe(true)
    expect(reclaimed.data.task.checkpoint).toMatchObject({ partialOutcome: { missing: ['가격표'] } })
  })

  it('moves retryable work to failed once the attempt budget is exhausted', async () => {
    const taskId = await createTask('재시도 소진')
    let token = ''

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const claimed = await claimTask(taskId)
      expect(claimed.ok).toBe(true)
      token = claimed.data.task.leaseToken as string
      const reported = await reportFailure('agent', taskId, token, 'TRANSIENT_NETWORK', `일시 오류 ${attempt}`)
      expect(reported.ok).toBe(true)
      expect(reported.data.toStatus).toBe('open')
    }

    const third = await claimTask(taskId)
    expect(third.ok).toBe(true)
    token = third.data.task.leaseToken as string
    expect(third.data.task.attemptCount).toBe(3)

    const exhausted = await reportFailure('agent', taskId, token, 'TRANSIENT_NETWORK', '세 번째 실패')
    expect(exhausted.ok).toBe(true)
    expect(exhausted.data.toStatus).toBe('failed')
    expect(exhausted.data.retryLimit).toBe(2)
    expect(exhausted.data.task.status).toBe('failed')

    const rows = await query<{ status: string; finished_at: string | null }>(
      `select status, finished_at from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('failed')
    expect(rows[0].finished_at).toBeTruthy()

    const again = await claimTask(taskId)
    expect(again.ok).toBe(false)
    expect(again.code).toBe('CONFLICT')
    expect((again.data as { reason?: string }).reason).toBe('TASK_NOT_OPEN')

    const cancelled = await call('admin', 'public.v1_cancel_task', `'${taskId}'`)
    expect(cancelled.ok).toBe(false)
    expect((cancelled.data as { reason?: string }).reason).toBe('TASK_TERMINAL')
  })

  it('checks the lease token, the claimant and the expected version before writing', async () => {
    const { taskId, token } = await claimedTaskWithToken('토큰 검증')

    const missing = await reportFailure('agent', taskId, null, 'NO_CONTACT', '응답 없음')
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect((missing.data as unknown as { reason?: string }).reason).toBe('LEASE_TOKEN_REQUIRED')

    const wrong = await reportFailure(
      'agent',
      taskId,
      '00000000-0000-4000-8000-000000000000',
      'NO_CONTACT',
      '응답 없음',
    )
    expect(wrong.ok).toBe(false)
    expect(wrong.code).toBe('CONFLICT')
    expect((wrong.data as unknown as { reason?: string }).reason).toBe('LEASE_TOKEN_MISMATCH')

    const other = await reportFailure('agent2', taskId, token, 'NO_CONTACT', '남의 업무')
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')

    const stale = await reportFailure('agent', taskId, token, 'NO_CONTACT', '응답 없음', { version: 1 })
    expect(stale.ok).toBe(false)
    expect((stale.data as unknown as { reason?: string }).reason).toBe('VERSION_MISMATCH')

    const unknownCode = await reportFailure('agent', taskId, token, 'NOT_A_CODE', '알 수 없음')
    expect(unknownCode.ok).toBe(false)
    expect(unknownCode.code).toBe('VALIDATION_ERROR')

    const blankReason = await reportFailure('agent', taskId, token, 'NO_CONTACT', '   ')
    expect(blankReason.ok).toBe(false)
    expect(blankReason.code).toBe('VALIDATION_ERROR')

    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(0)
    const rows = await query<{ status: string; failure_code: string | null }>(
      `select status, failure_code from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('claimed')
    expect(rows[0].failure_code).toBeNull()
  })

  it('refuses a late report after the lease was reclaimed and re-claimed', async () => {
    const { taskId, token } = await claimedTaskWithToken('회수된 임대')
    await expireLease(taskId)

    const reclaimed = await call<{ reclaimed: number }>('admin', 'public.v1_reclaim_expired_leases', '50')
    expect(reclaimed.data.reclaimed).toBe(1)

    // After reclaim the old worker is no longer the claimant: nothing is written.
    const late = await reportFailure('agent', taskId, token, 'LEASE_TIMEOUT', '늦은 보고')
    expect(late.ok).toBe(false)
    expect(late.code).toBe('FORBIDDEN')
    expect((late.data as unknown as { reason?: string }).reason).toBe('NOT_THE_CLAIMANT')

    // The same executor re-claims; the old token now belongs to a dead lease.
    const reClaimed = await claimTask(taskId)
    expect(reClaimed.ok).toBe(true)
    const newToken = reClaimed.data.task.leaseToken as string
    expect(newToken).not.toBe(token)

    const staleToken = await reportFailure('agent', taskId, token, 'LEASE_TIMEOUT', '늦은 보고')
    expect(staleToken.ok).toBe(false)
    expect(staleToken.code).toBe('CONFLICT')
    expect((staleToken.data as unknown as { reason?: string }).reason).toBe('LEASE_TOKEN_MISMATCH')

    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(0)

    const good = await reportFailure('agent', taskId, newToken, 'NO_CONTACT', '연결 실패')
    expect(good.ok).toBe(true)
    expect(good.data.toStatus).toBe('open')
  })

  it('refuses a failure report for submitted work and replays the same request id', async () => {
    const { taskId, token } = await claimedTaskWithToken('멱등 실패')
    await heartbeat(taskId, 'agent', { note: '진행' })

    const first = await reportFailure('agent', taskId, token, 'BLOCKED_COST', '유료 전환 필요', {
      requestId: REQ_P3_1,
    })
    expect(first.ok).toBe(true)
    expect(first.data.toStatus).toBe('blocked')

    const retry = await reportFailure('agent', taskId, token, 'BLOCKED_COST', '유료 전환 필요', {
      requestId: REQ_P3_1,
    })
    expect(retry.ok).toBe(true)
    expect(retry.replayed).toBe(true)
    expect(retry.data.reportId).toBe(first.data.reportId)

    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(1)

    const events = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${taskId}' and event_type = 'task.failure_reported'`,
    )
    expect(events[0].count).toBe(1)

    const reused = await reportFailure('agent', taskId, token, 'POLICY_BLOCK', '다른 내용', {
      requestId: REQ_P3_1,
    })
    expect(reused.ok).toBe(false)
    expect(reused.code).toBe('CONFLICT')
    expect((reused.data as unknown as { reason?: string }).reason).toBe('IDEMPOTENCY_KEY_REUSED')

    const submittedTask = await createTask('이미 제출')
    await claimTask(submittedTask)
    await submitWithRequest(submittedTask, null)
    const afterSubmit = await reportFailure('agent', submittedTask, token, 'NO_CONTACT', '늦은 실패')
    expect(afterSubmit.ok).toBe(false)
    expect(afterSubmit.code).toBe('CONFLICT')
  })
})

describe('P3 bindings', () => {
  it('lists only the caller’s bindings with app and account labels', async () => {
    const mine = await createBinding({ agentUid: AGENT_UID, name: '내 바인딩' })
    await createBinding({ agentUid: AGENT2_UID, appName: '앱 B', accountName: '계정 B', name: '남의 바인딩' })

    const list = await call<{
      bindings: {
        id: string
        name: string
        lifecycle: string
        availability: string
        appName: string
        accountLabel: string
        agentName: string
        mode: string
        quotaGroup: string
        userDisabled: boolean
      }[]
      count: number
      vocabulary: { lifecycle: string[]; availability: string[] }
    }>('agent', 'public.v1_list_my_bindings')

    expect(list.ok).toBe(true)
    expect(list.data.count).toBe(1)
    expect(list.data.bindings[0]).toMatchObject({
      id: mine.bindingId,
      name: '내 바인딩',
      lifecycle: 'active',
      availability: 'unknown',
      appName: '앱 A',
      accountLabel: '계정 A',
      agentName: 'Agent One',
      mode: 'web_pull',
      quotaGroup: 'q1',
      userDisabled: false,
    })
    expect(list.data.vocabulary.lifecycle).toContain('eos')

    const adminList = await call<{ count: number; bindings: { id: string }[] }>(
      'admin',
      'public.v1_list_bindings',
    )
    expect(adminList.ok).toBe(true)
    expect(adminList.data.count).toBe(2)

    const agentListAll = await call('agent', 'public.v1_list_bindings')
    expect(agentListAll.ok).toBe(false)
    expect(agentListAll.code).toBe('FORBIDDEN')

    const viewerMine = await as('authenticated', VIEWER_UID, () =>
      rpc<Envelope<{ count: number }>>('public.v1_list_my_bindings'),
    )
    expect(viewerMine.ok).toBe(true)
    expect(viewerMine.data.count).toBe(0)
  })

  it('filters the admin list and validates its arguments', async () => {
    await createBinding({ agentUid: AGENT_UID, lifecycle: 'active' })
    await createBinding({
      agentUid: AGENT2_UID,
      appName: '앱 B',
      accountName: '계정 B',
      name: '비활성 바인딩',
      lifecycle: 'disabled',
      availability: 'blocked',
    })

    const disabled = await call<{ count: number; bindings: { name: string }[] }>(
      'admin',
      'public.v1_list_bindings',
      `'disabled'`,
    )
    expect(disabled.data.count).toBe(1)
    expect(disabled.data.bindings[0].name).toBe('비활성 바인딩')

    const blocked = await call<{ count: number }>('admin', 'public.v1_list_bindings', `null, 'blocked'`)
    expect(blocked.data.count).toBe(1)

    const badLifecycle = await call('admin', 'public.v1_list_bindings', `'retired'`)
    expect(badLifecycle.ok).toBe(false)
    expect(badLifecycle.code).toBe('VALIDATION_ERROR')

    const badAvailability = await call('admin', 'public.v1_list_bindings', `null, 'free'`)
    expect(badAvailability.ok).toBe(false)

    const badLimit = await call('admin', 'public.v1_list_bindings', `null, null, 0`)
    expect(badLimit.ok).toBe(false)
  })

  it('pages the admin binding list with total/nextOffset and validates p_offset (A24)', async () => {
    await createBinding({ agentUid: AGENT_UID, lifecycle: 'active' })
    await createBinding({ agentUid: AGENT2_UID, appName: '앱 B', accountName: '계정 B', name: '두 번째 바인딩', lifecycle: 'active' })

    type Page = { count: number; total: number; nextOffset: number | null; bindings: { id: string }[] }
    const first = await call<Page>('admin', 'public.v1_list_bindings', `null, null, 1, 0`)
    expect(first.ok).toBe(true)
    expect(first.data.count).toBe(1)
    expect(first.data.total).toBeGreaterThanOrEqual(2)
    expect(first.data.nextOffset).toBe(1)

    const second = await call<Page>('admin', 'public.v1_list_bindings', `null, null, 1, 1`)
    expect(second.ok).toBe(true)
    expect(second.data.bindings[0].id).not.toBe(first.data.bindings[0].id)

    const badOffset = await call('admin', 'public.v1_list_bindings', `null, null, 1, -1`)
    expect(badOffset.ok).toBe(false)
    expect(badOffset.code).toBe('VALIDATION_ERROR')
  })

  it('keeps a fixed empty search_path on the A24 v1_list_bindings RPC and still answers', async () => {
    const rows = await query<{ prosecdef: boolean; config: string[] | null }>(
      `select p.prosecdef, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_list_bindings'
          and pg_get_function_identity_arguments(p.oid) = 'p_lifecycle text, p_availability text, p_limit integer, p_offset integer'`,
    )
    expect(rows.length).toBe(1)
    expect(rows[0].prosecdef).toBe(true)
    expect(rows[0].config ?? []).toContain('search_path=""')

    const answer = await call<{ count: number }>('admin', 'public.v1_list_bindings', `null, null, 1, 0`)
    expect(answer.ok).toBe(true)
  })

  it('lets only an admin change binding state and protects a user-disabled binding', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const taskId = await createTask('비활성 바인딩 업무')

    const agentTry = await call('agent', 'public.v1_update_binding_state', `'${bindingId}', 'disabled'`)
    expect(agentTry.ok).toBe(false)
    expect(agentTry.code).toBe('FORBIDDEN')

    const disabled = await call<{
      binding: { lifecycle: string; userDisabled: boolean; availability: string }
      toLifecycle: string
    }>('admin', 'public.v1_update_binding_state', `'${bindingId}', 'disabled', null, '사용자 요청'`)
    expect(disabled.ok).toBe(true)
    expect(disabled.data.binding.lifecycle).toBe('disabled')
    expect(disabled.data.binding.userDisabled).toBe(true)
    expect((await bindingRow(bindingId)).user_disabled).toBe(true)

    const blockedClaim = await claimTask(taskId)
    expect(blockedClaim.ok).toBe(false)
    expect(blockedClaim.code).toBe('APP_UNAVAILABLE')
    expect((blockedClaim.data as { reason?: string }).reason).toBe('NO_USABLE_BINDING')

    const implicitEnable = await call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'active'`)
    expect(implicitEnable.ok).toBe(false)
    expect(implicitEnable.code).toBe('CONFLICT')
    expect((implicitEnable.data as { reason?: string }).reason).toBe('USER_DISABLED_BINDING')

    const enabled = await call<{ binding: { lifecycle: string; userDisabled: boolean } }>(
      'admin',
      'public.v1_update_binding_state',
      `'${bindingId}', 'active', null, '재활성 확인', null, null, true`,
    )
    expect(enabled.ok).toBe(true)
    expect(enabled.data.binding.lifecycle).toBe('active')
    expect(enabled.data.binding.userDisabled).toBe(false)

    const claimAfter = await claimTask(taskId)
    expect(claimAfter.ok).toBe(true)

    const events = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${bindingId}' and event_type = 'binding.state_changed'`,
    )
    expect(events[0].count).toBe(2)
  })

  it('checks the expected version, unknown bindings and unknown states', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const current = (await bindingRow(bindingId)).version

    const stale = await call('admin', 'public.v1_update_binding_state', `'${bindingId}', null, 'busy', null, null, ${current - 1}`)
    expect(stale.ok).toBe(false)
    expect((stale.data as { reason?: string }).reason).toBe('VERSION_MISMATCH')

    const fresh = await call('admin', 'public.v1_update_binding_state', `'${bindingId}', null, 'busy', null, null, ${current}`)
    expect(fresh.ok).toBe(true)

    const unknown = await call(
      'admin',
      'public.v1_update_binding_state',
      `'00000000-0000-4000-8000-000000000000', 'active'`,
    )
    expect(unknown.ok).toBe(false)
    expect(unknown.code).toBe('VALIDATION_ERROR')

    const badLifecycle = await call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'retired'`)
    expect(badLifecycle.ok).toBe(false)

    const nothing = await call('admin', 'public.v1_update_binding_state', `'${bindingId}'`)
    expect(nothing.ok).toBe(false)
  })

  it('marks a confirmed quota failure, blocks the queue and reopens after observation', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('한도 소진 업무')

    const reported = await reportFailure('agent', taskId, token, 'QUOTA_CONFIRMED', '무료 한도 0 표시', {
      bindingId,
    })
    expect(reported.ok).toBe(true)
    expect(reported.data.toStatus).toBe('blocked')
    expect(reported.data.binding).toMatchObject({
      id: bindingId,
      availability: 'quota_exhausted_confirmed',
      lifecycle: 'active',
    })

    const row = await bindingRow(bindingId)
    expect(row.availability).toBe('quota_exhausted_confirmed')
    expect(row.availability_observed_at).toBeTruthy()
    expect(row.last_contact_at).toBeTruthy()
    expect(await eventTypesFor(bindingId)).toContain('binding.availability_observed')

    const next = await createTask('한도 소진 후 새 업무')
    const refused = await claimTask(next)
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('QUOTA_CONFIRMED')
    expect((refused.data as { reason?: string }).reason).toBe('BINDING_QUOTA_CONFIRMED')

    const observed = await call<{ binding: { availability: string } }>(
      'admin',
      'public.v1_observe_binding_availability',
      `'${bindingId}', 'available_observed', '리셋 확인'`,
    )
    expect(observed.ok).toBe(true)
    expect(observed.data.binding.availability).toBe('available_observed')

    const allowed = await claimTask(next)
    expect(allowed.ok).toBe(true)
  })

  it('blocks an AUTH_REQUIRED task without locking the binding (A44)', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('인증 필요 업무')

    const reported = await reportFailure('agent', taskId, token, 'AUTH_REQUIRED', '세션이 만료됨', { bindingId })
    expect(reported.ok).toBe(true)
    expect(reported.data.disposition).toBe('blocked')
    expect(reported.data.toStatus).toBe('blocked')

    const row = await bindingRow(bindingId)
    expect(['quota_exhausted_confirmed', 'connection_error_confirmed', 'blocked']).not.toContain(row.availability)
    expect(row.lifecycle).toBe('active')

    // 같은 실행자의 다음 claim 이 막히지 않고, 다른 실행자도 정상이다.
    const mine = await claimTask(await createTask('인증 오류 후 내 업무'), 'agent')
    expect(mine.ok).toBe(true)
    const other = await claimTask(await createTask('인증 오류 후 다른 실행자 업무'), 'agent2')
    expect(other.ok).toBe(true)
  })

  it('accepts BLOCKED_EXTERNAL_AUTH as a blocked failure without locking the binding (A44)', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('외부 인증 필요 업무')

    const reported = await reportFailure(
      'agent', taskId, token, 'BLOCKED_EXTERNAL_AUTH', '외부 서비스 로그인 세션이 없음', { bindingId },
    )
    expect(reported.ok).toBe(true)
    expect(reported.data.failureCode).toBe('BLOCKED_EXTERNAL_AUTH')
    expect(reported.data.disposition).toBe('blocked')
    expect(reported.data.fromStatus).toBe('claimed')
    expect(reported.data.toStatus).toBe('blocked')
    expect(reported.data.task.status).toBe('blocked')
    expect(reported.data.task.failureCode).toBe('BLOCKED_EXTERNAL_AUTH')

    const row = await bindingRow(bindingId)
    expect(['quota_exhausted_confirmed', 'connection_error_confirmed', 'blocked']).not.toContain(row.availability)
    expect(row.lifecycle).toBe('active')

    // bindingId 없이 보고해도 자동 선택·바인딩 잠금이 일어나지 않는다.
    const second = await claimedTaskWithToken('외부 인증 필요 업무 2')
    const reported2 = await reportFailure('agent', second.taskId, second.token, 'BLOCKED_EXTERNAL_AUTH', '다른 계정 로그아웃 상태')
    expect(reported2.ok).toBe(true)
    expect(reported2.data.binding).toBeNull()
    expect(reported2.data.toStatus).toBe('blocked')
    expect(['quota_exhausted_confirmed', 'connection_error_confirmed', 'blocked']).not.toContain(
      (await bindingRow(bindingId)).availability,
    )

    // 같은 실행자의 다음 claim 이 막히지 않고, 다른 실행자도 정상이다.
    const mine = await claimTask(await createTask('외부 인증 실패 후 내 업무'), 'agent')
    expect(mine.ok).toBe(true)
    const other = await claimTask(await createTask('외부 인증 실패 후 다른 실행자 업무'), 'agent2')
    expect(other.ok).toBe(true)
  })

  it('keeps the 15-code vocabulary aligned across helpers and the tasks CHECK constraint (A44)', async () => {
    const allowed = await query<{
      code: string
      allowed: boolean
      disposition: string | null
      availability: string | null
    }>(
      `select code, app_private.failure_code_allowed(code) as allowed,
              app_private.failure_disposition(code) as disposition,
              app_private.failure_availability(code) as availability
         from unnest(array[
           'QUOTA_CONFIRMED', 'NO_CONTACT', 'LEASE_TIMEOUT', 'AUTH_REQUIRED',
           'BLOCKED_EXTERNAL_AUTH', 'TRANSIENT_NETWORK', 'CAPABILITY_MISMATCH',
           'INVALID_OUTPUT', 'MISSING_INPUT', 'APPROVAL_REQUIRED', 'POLICY_BLOCK',
           'BLOCKED_COST', 'EXTERNAL_EFFECT_UNKNOWN', 'EOS_CONFIRMED', 'DB_UNAVAILABLE'
         ]) as code`,
    )
    expect(allowed).toHaveLength(15)
    for (const row of allowed) expect(row.allowed).toBe(true)

    const byCode = Object.fromEntries(allowed.map((row) => [row.code, row]))
    expect(byCode.BLOCKED_EXTERNAL_AUTH).toMatchObject({
      allowed: true,
      disposition: 'blocked',
      availability: null,
    })
    expect(byCode.AUTH_REQUIRED.disposition).toBe('blocked')
    expect(byCode.AUTH_REQUIRED.availability).toBeNull()
    expect(byCode.AUTH_REQUIRED.availability).not.toBe('connection_error_confirmed')

    // 기존 차단·가용 매핑은 그대로다.
    expect(byCode.QUOTA_CONFIRMED.availability).toBe('quota_exhausted_confirmed')
    expect(byCode.EOS_CONFIRMED).toMatchObject({ disposition: 'blocked', availability: 'blocked' })
    // A48: 정책상 거절은 그 업무만 멈춘다. 연결 상태의 증거가 아니다.
    expect(byCode.POLICY_BLOCK).toMatchObject({ allowed: true, disposition: 'blocked', availability: null })
    expect(byCode.BLOCKED_COST).toMatchObject({ disposition: 'blocked', availability: 'blocked' })
    expect(byCode.APPROVAL_REQUIRED.availability).toBe('waiting')

    const unknown = await query<{ allowed: boolean; disposition: string | null; availability: string | null }>(
      `select app_private.failure_code_allowed('NOT_A_CODE') as allowed,
              app_private.failure_disposition('NOT_A_CODE') as disposition,
              app_private.failure_availability('NOT_A_CODE') as availability`,
    )
    expect(unknown[0]).toEqual({ allowed: false, disposition: null, availability: null })

    // CHECK 제약: 새 코드는 저장되고 모르는 코드는 23514 로 거부된다.
    const { taskId } = await claimedTaskWithToken('제약 확인')
    const updated = await query<{ failure_code: string }>(
      `update app_private.tasks set failure_code = 'BLOCKED_EXTERNAL_AUTH' where id = '${taskId}' returning failure_code`,
    )
    expect(updated[0].failure_code).toBe('BLOCKED_EXTERNAL_AUTH')
    await expect(
      query(`update app_private.tasks set failure_code = 'NOT_A_CODE' where id = '${taskId}'`),
    ).rejects.toMatchObject({ code: '23514' })

    const def = await query<{ def: string }>(
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conname = 'tasks_failure_code_check'
          and conrelid = 'app_private.tasks'::regclass`,
    )
    expect(def[0].def).toContain('BLOCKED_EXTERNAL_AUTH')
    expect(def[0].def).toContain('AUTH_REQUIRED')
  })

  it('stops only the refused task on POLICY_BLOCK and keeps the executor claimable (A48)', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const before = await bindingRow(bindingId)

    // 화면·API 가 바인딩을 알려 주든 말든 결과가 같아야 한다. 두 번째 업무는 첫 거절 뒤에 받은 것이다.
    let current = await claimedTaskWithToken('정책상 거절할 업무')
    for (const options of [{ bindingId }, {}]) {
      const { taskId, token } = current
      const reported = await reportFailure('agent', taskId, token, 'POLICY_BLOCK', '약관이 금지함', options)
      expect(reported.ok).toBe(true)
      expect(reported.data.disposition).toBe('blocked')
      expect(reported.data.toStatus).toBe('blocked')

      // 거절한 업무는 멈춘 채로 남아 아무도 우회해서 가져가지 못한다.
      expect((await claimTask(taskId, 'agent')).ok).toBe(false)
      expect((await claimTask(taskId, 'agent2')).ok).toBe(false)

      // 연결은 보고 전과 같고, 같은 실행자가 다음 업무를 받는다.
      const after = await bindingRow(bindingId)
      expect(after.availability).toBe(before.availability)
      expect(after.lifecycle).toBe('active')
      current = await claimedTaskWithToken('거절 뒤 다음 업무')
    }

    const locks = await query(
      `select 1 from app_private.events
        where event_type = 'binding.availability_observed' and payload ->> 'availability' = 'blocked'`,
    )
    expect(locks).toHaveLength(0)
  })

  it('does not reopen a binding the administrator blocked when a task is refused (A48)', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('관리자 차단 중 거절')
    await query(`update app_private.entities set availability = 'blocked' where id = '${bindingId}'`)

    const reported = await reportFailure('agent', taskId, token, 'POLICY_BLOCK', '약관이 금지함', { bindingId })
    expect(reported.ok).toBe(true)
    expect((await bindingRow(bindingId)).availability).toBe('blocked')
    const next = await claimTask(await createTask('차단 중 다음 업무'), 'agent')
    expect(next.ok).toBe(false)
    expect(next.code).toBe('APP_UNAVAILABLE')
  })

  it('keeps QUOTA_CONFIRMED, EOS_CONFIRMED and BLOCKED_COST blocking unchanged (A44)', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })

    // QUOTA_CONFIRMED → quota_exhausted_confirmed + claim QUOTA_CONFIRMED
    const quota = await claimedTaskWithToken('한도 소진 회귀')
    const quotaReport = await reportFailure('agent', quota.taskId, quota.token, 'QUOTA_CONFIRMED', '한도 소진', { bindingId })
    expect(quotaReport.ok).toBe(true)
    expect(quotaReport.data.toStatus).toBe('blocked')
    expect((await bindingRow(bindingId)).availability).toBe('quota_exhausted_confirmed')
    const quotaClaim = await claimTask(await createTask('한도 소진 후 회귀'), 'agent')
    expect(quotaClaim.ok).toBe(false)
    expect(quotaClaim.code).toBe('QUOTA_CONFIRMED')

    // BLOCKED_COST → blocked (바인딩도 blocked)
    await query(`update app_private.entities set availability = 'unknown' where id = '${bindingId}'`)
    const cost = await claimedTaskWithToken('BLOCKED_COST 회귀')
    const costReport = await reportFailure('agent', cost.taskId, cost.token, 'BLOCKED_COST', 'BLOCKED_COST 사유', { bindingId })
    expect(costReport.ok).toBe(true)
    expect(costReport.data.disposition).toBe('blocked')
    expect(costReport.data.toStatus).toBe('blocked')
    expect((await bindingRow(bindingId)).availability).toBe('blocked')
    const costClaim = await claimTask(await createTask('BLOCKED_COST 후 회귀'), 'agent')
    expect(costClaim.ok).toBe(false)
    expect(costClaim.code).toBe('APP_UNAVAILABLE')

    // EOS_CONFIRMED → lifecycle eos + availability blocked, 성공한 API 호출로도 되살아나지 않는다.
    await query(`update app_private.entities set availability = 'unknown' where id = '${bindingId}'`)
    const eos = await claimedTaskWithToken('EOS 회귀')
    const eosReport = await reportFailure('agent', eos.taskId, eos.token, 'EOS_CONFIRMED', '공식 종료 공지', { bindingId })
    expect(eosReport.ok).toBe(true)
    expect(eosReport.data.toStatus).toBe('blocked')
    expect(eosReport.data.binding).toMatchObject({ id: bindingId, lifecycle: 'eos', availability: 'blocked' })
    const eosClaim = await claimTask(await createTask('EOS 후 회귀'), 'agent')
    expect(eosClaim.ok).toBe(false)
    expect(eosClaim.code).toBe('APP_UNAVAILABLE')

    const agentEntity = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${AGENT_UID}'`,
    )
    const keyRows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentEntity[0].id}', 'a44-eos-check') as key`,
    )
    const who = await as('anon', '', () =>
      rpc<Envelope>('public.v1_agent_api', `'${keyRows[0].key}', 'whoami', '{}'::jsonb`),
    )
    expect(who.ok).toBe(true)
    expect((await bindingRow(bindingId)).lifecycle).toBe('eos')
    expect((await bindingRow(bindingId)).availability).toBe('blocked')
  })

  it('recovers a connection_error_confirmed binding on the next successful agent API call (A44)', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    await query(
      `update app_private.entities
          set availability = 'connection_error_confirmed', availability_observed_at = now() - interval '20 hours'
        where id = '${bindingId}'`,
    )

    const nextTask = await createTask('자동 복구 후 업무')
    const blocked = await claimTask(nextTask, 'agent')
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('APP_UNAVAILABLE')
    expect((blocked.data as { reason?: string }).reason).toBe('NO_USABLE_BINDING')

    const agentEntity = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${AGENT_UID}'`,
    )
    const keyRows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentEntity[0].id}', 'a44-recover') as key`,
    )
    const key = keyRows[0].key
    const api = (apiKey: string, action: string, args: Record<string, unknown> = {}) =>
      as('anon', '', () =>
        rpc<Envelope>('public.v1_agent_api', `'${apiKey}', '${action}', '${JSON.stringify(args)}'::jsonb`),
      )
    const availabilityEvents = () =>
      query<{ payload: Record<string, unknown> }>(
        `select payload from app_private.events
          where target_id = '${bindingId}' and event_type = 'binding.availability_observed'
          order by created_at, id`,
      )

    // 실패한 호출(틀린 키·모르는 action)은 복구하지 않는다.
    const wrongKey = await api(`${key}x`, 'whoami')
    expect(wrongKey.ok).toBe(false)
    expect(wrongKey.code).toBe('UNAUTHENTICATED')
    const badAction = await api(key, 'not_an_action')
    expect(badAction.ok).toBe(false)
    expect(badAction.code).toBe('VALIDATION_ERROR')
    expect((await bindingRow(bindingId)).availability).toBe('connection_error_confirmed')
    expect(await availabilityEvents()).toHaveLength(0)

    // 성공한 호출이 새로운 접촉 관측이 되어 복구한다.
    const who = await api(key, 'whoami')
    expect(who.ok).toBe(true)
    const row = await bindingRow(bindingId)
    expect(row.availability).toBe('available_observed')
    expect(row.lifecycle).toBe('active')
    expect(row.availability_observed_at).toBeTruthy()

    const events = await availabilityEvents()
    expect(events).toHaveLength(1)
    expect(events[0].payload).toMatchObject({
      availability: 'available_observed',
      lifecycle: 'active',
      source: 'v1_agent_api_success',
      action: 'whoami',
      recoveredFrom: 'connection_error_confirmed',
      recoveries24h: 1,
    })
    expect(events[0].payload.previousObservedAt).toBeTruthy()

    // 복구 후 claim 이 성공한다.
    expect((await claimTask(nextTask, 'agent')).ok).toBe(true)

    // 같은 일이 반복되면 이벤트가 또 남고 recoveries24h 가 늘어난다(반복 오류를 숨기지 않는다).
    await query(`update app_private.entities set availability = 'connection_error_confirmed' where id = '${bindingId}'`)
    const feed = await api(key, 'feed', { status: 'open', limit: 5 })
    expect(feed.ok).toBe(true)
    const eventsAgain = await availabilityEvents()
    expect(eventsAgain).toHaveLength(2)
    expect(eventsAgain[1].payload).toMatchObject({
      action: 'feed',
      recoveredFrom: 'connection_error_confirmed',
      recoveries24h: 2,
    })
  })

  it('does not recover quota, blocked, EOS or user-disabled bindings (A44)', async () => {
    const quota = await createBinding({ agentUid: AGENT_UID, availability: 'quota_exhausted_confirmed' })
    const blocked = await createBinding({
      agentUid: AGENT_UID, appName: '앱 B', accountName: '계정 B', name: '차단 바인딩', availability: 'blocked',
    })
    const eos = await createBinding({
      agentUid: AGENT_UID, appName: '앱 C', accountName: '계정 C', name: 'EOS 바인딩',
      lifecycle: 'eos', availability: 'connection_error_confirmed',
    })
    const disabled = await createBinding({
      agentUid: AGENT_UID, appName: '앱 D', accountName: '계정 D', name: '비활성 바인딩',
      lifecycle: 'disabled', availability: 'connection_error_confirmed',
    })
    await query(`update app_private.entities set user_disabled = true where id = '${disabled.bindingId}'`)

    const agentEntity = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${AGENT_UID}'`,
    )
    const keyRows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentEntity[0].id}', 'a44-skip') as key`,
    )
    const who = await as('anon', '', () =>
      rpc<Envelope>('public.v1_agent_api', `'${keyRows[0].key}', 'whoami', '{}'::jsonb`),
    )
    expect(who.ok).toBe(true)

    expect((await bindingRow(quota.bindingId)).availability).toBe('quota_exhausted_confirmed')
    expect((await bindingRow(blocked.bindingId)).availability).toBe('blocked')
    expect((await bindingRow(eos.bindingId)).availability).toBe('connection_error_confirmed')
    expect((await bindingRow(disabled.bindingId)).availability).toBe('connection_error_confirmed')

    const events = await query<{ target_id: string }>(
      `select target_id from app_private.events
        where event_type = 'binding.availability_observed'
          and target_id in ('${quota.bindingId}', '${blocked.bindingId}', '${eos.bindingId}', '${disabled.bindingId}')`,
    )
    expect(events).toHaveLength(0)
  })

  it('stops a binding on an EOS report and never revives it', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('EOS 업무')

    const reported = await reportFailure('agent', taskId, token, 'EOS_CONFIRMED', '공식 종료 공지')
    expect(reported.ok).toBe(true)
    expect(reported.data.binding).toMatchObject({ id: bindingId, lifecycle: 'eos' })

    const row = await bindingRow(bindingId)
    expect(row.lifecycle).toBe('eos')
    expect(row.availability).toBe('blocked')

    const refused = await claimTask(await createTask('EOS 후 업무'))
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('APP_UNAVAILABLE')

    const revive = await call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'active', null, null, null, null, true`)
    expect(revive.ok).toBe(false)
    expect((revive.data as { reason?: string }).reason).toBe('BINDING_EOS_TERMINAL')
  })

  it('refuses to observe another executor’s binding', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })

    const mine = await call<{ binding: { availability: string } }>(
      'agent',
      'public.v1_observe_binding_availability',
      `'${bindingId}', 'available_observed', '접속 확인'`,
    )
    expect(mine.ok).toBe(true)
    expect(mine.data.binding.availability).toBe('available_observed')

    const other = await call('agent2', 'public.v1_observe_binding_availability', `'${bindingId}', 'busy'`)
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')
    expect((other.data as { reason?: string }).reason).toBe('NOT_MY_BINDING')

    const bad = await call('admin', 'public.v1_observe_binding_availability', `'${bindingId}', 'free'`)
    expect(bad.ok).toBe(false)
    expect(bad.code).toBe('VALIDATION_ERROR')

    const byAdmin = await call<{ binding: { availability: string } }>(
      'admin',
      'public.v1_observe_binding_availability',
      `'${bindingId}', 'stale', '관측 오래됨'`,
    )
    expect(byAdmin.ok).toBe(true)
    expect(byAdmin.data.binding.availability).toBe('stale')
  })

  it('rejects an unknown failure code before touching the binding', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('잘못된 코드')

    const result = await reportFailure('agent', taskId, token, 'TOTALLY_FINE', '이상 없음', { bindingId })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('VALIDATION_ERROR')

    expect((await bindingRow(bindingId)).availability).toBe('unknown')
  })

  it('does not let an executor attach a binding that belongs to someone else', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT2_UID })
    const { taskId, token } = await claimedTaskWithToken('남의 바인딩')

    const result = await reportFailure('agent', taskId, token, 'QUOTA_CONFIRMED', '한도 소진', { bindingId })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('FORBIDDEN')
    expect((result.data as unknown as { reason?: string }).reason).toBe('NOT_MY_BINDING')

    const reports = await query<{ count: number }>(
      `select count(*)::int as count from app_private.reports where task_id = '${taskId}'`,
    )
    expect(reports[0].count).toBe(0)
    expect((await bindingRow(bindingId)).availability).toBe('unknown')
  })
})

describe('P3 security boundary', () => {
  it('does not expose the new RPCs to anon', async () => {
    const calls: [string, string][] = [
      [
        'public.v1_report_task_failure',
        `null, null, 'NO_CONTACT', '이유', '{}'::jsonb`,
      ],
      ['public.v1_list_my_bindings', ''],
      ['public.v1_list_bindings', ''],
      ['public.v1_update_binding_state', `null`],
      ['public.v1_observe_binding_availability', `null, 'unknown'`],
    ]

    for (const [fn, args] of calls) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('keeps the binding helpers unreachable for authenticated', async () => {
    await expect(
      asAgent(() => query(`select app_private.binding_claim_guard(e) from app_private.entities e limit 1`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query(`select app_private.failure_code_allowed('NO_CONTACT')`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query(`select * from app_private.entities`)),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('requires a linked entity for every new RPC', async () => {
    const unlinked = await as('authenticated', UNLINKED_UID, () =>
      rpc<Envelope>('public.v1_list_my_bindings'),
    )
    expect(unlinked.ok).toBe(false)
    expect(unlinked.code).toBe('UNAUTHENTICATED')

    const failure = await as('authenticated', UNLINKED_UID, () =>
      rpc<Envelope>('public.v1_report_task_failure', `null, null, 'NO_CONTACT', '이유'`),
    )
    expect(failure.ok).toBe(false)
    expect(failure.code).toBe('UNAUTHENTICATED')
  })
})

// ---------------------------------------------------------------------------
// P4 — free text intake, PLAN DAG, async messages, independent verification,
// approval binding, emergency stop and effect keys.
// Same environment: real PostgreSQL (PGlite), stubbed Supabase auth.
// INTEGRATION, not REAL-APP.
// ---------------------------------------------------------------------------

const REQ_P4_1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'
const REQ_P4_2 = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2'

interface PlanNodeInput {
  key: string
  title: string
  kind: string
  objective?: string
  risk?: string
  verification_level?: number
  depends_on?: string[]
  verify_target?: string
  required_capabilities?: string[]
}

function planNode(key: string, over: Partial<PlanNodeInput> = {}): PlanNodeInput {
  return {
    key,
    title: over.title ?? `업무 ${key}`,
    kind: over.kind ?? 'EXECUTE',
    objective: over.objective ?? `${key} 목표`,
    risk: over.risk ?? 'LOW',
    verification_level: over.verification_level ?? 0,
    depends_on: over.depends_on ?? [],
    ...(over.verify_target ? { verify_target: over.verify_target } : {}),
    ...(over.required_capabilities ? { required_capabilities: over.required_capabilities } : {}),
  }
}

interface IntakeData {
  thread: { id: string; title: string }
  message: { id: string; kind: string; text: string; threadId: string }
  task: { id: string; kind: string; status: string; threadId: string; rootTaskId: string; verificationLevel: number }
  classification: string
}

async function submitUserInput(
  text: string,
  actor: Actor = 'admin',
  requestId?: string,
): Promise<Envelope<IntakeData>> {
  const safe = text.replace(/'/g, "''")
  const args = requestId ? `'${safe}', null, null, '${requestId}'::uuid` : `'${safe}'`
  return call<IntakeData>(actor, 'public.v1_submit_user_input', args)
}

async function newPlanTask(text = '새 주제 조사'): Promise<{ taskId: string; threadId: string }> {
  const intake = await submitUserInput(text)
  expect(intake.ok).toBe(true)
  expect(intake.data.task.kind).toBe('PLAN')
  return { taskId: intake.data.task.id, threadId: intake.data.thread.id }
}

async function submitPlan(
  taskId: string,
  graph: Record<string, unknown>,
  actor: Actor = 'lmb',
  requestId?: string,
): Promise<Envelope<Record<string, unknown>>> {
  const args =
    `'${taskId}', $json$${JSON.stringify(graph)}$json$::jsonb` +
    (requestId ? `, '${requestId}'::uuid` : '')
  return call<Record<string, unknown>>(actor, 'public.v1_submit_plan', args)
}

interface GraphNode {
  id: string
  title: string
  kind: string
  status: string
  depth: number
  verificationLevel: number
  risk: string
  dependsOn: string[]
  verificationTargetTaskId: string | null
  rootTaskId: string
}

async function submitAs(taskId: string, actor: Actor = 'agent'): Promise<void> {
  const claimed = await claimTask(taskId, actor)
  expect(claimed.ok).toBe(true)
  const submitted = await submitWithRequest(taskId, null, actor)
  expect(submitted.ok).toBe(true)
}

async function submitVerification(
  verifyTaskId: string,
  verdict: string,
  actor: Actor = 'agent2',
  options: { summary?: string; claims?: unknown[]; targetId?: string; bindingId?: string } = {},
): Promise<Envelope<Record<string, unknown>>> {
  const parts = [
    `'${verifyTaskId}'`,
    `'${verdict}'`,
    `'${options.summary ?? '검증 요약'}'`,
    `$json$${JSON.stringify(options.claims ?? [])}$json$::jsonb`,
    `'[]'::jsonb`,
    options.targetId ? `'${options.targetId}'::uuid` : 'null',
    options.bindingId ? `'${options.bindingId}'::uuid` : 'null',
  ]
  return call<Record<string, unknown>>(actor, 'public.v1_submit_verification', parts.join(', '))
}

describe('P4 user input and collaboration', () => {
  it('records free text as a thread message and opens a PLAN task', async () => {
    const intake = await submitUserInput('새로운 무료 웹서비스로 수익 기회를 알아봐')

    expect(intake.ok).toBe(true)
    expect(intake.data.classification).toBe('PLAN')
    expect(intake.data.thread.title).toContain('새로운 무료 웹서비스')
    expect(intake.data.message.kind).toBe('message')
    expect(intake.data.message.threadId).toBe(intake.data.thread.id)
    expect(intake.data.task.status).toBe('open')
    expect(intake.data.task.threadId).toBe(intake.data.thread.id)
    expect(intake.data.task.rootTaskId).toBe(intake.data.task.id)
    expect(intake.data.task.verificationLevel).toBe(1)

    const messages = await call<{ messages: { text: string }[]; count: number }>(
      'admin',
      'public.v1_list_thread_messages',
      `'${intake.data.thread.id}'`,
    )
    expect(messages.ok).toBe(true)
    expect(messages.data.count).toBe(1)
    expect(messages.data.messages[0].text).toContain('무료 웹서비스')

    expect(await eventTypesFor(intake.data.task.id)).toContain('user.input_received')
  })

  it('refuses free text from a non-admin and replays the same request id', async () => {
    const agent = await submitUserInput('에이전트가 보낸 요청', 'agent')
    expect(agent.ok).toBe(false)
    expect(agent.code).toBe('FORBIDDEN')

    const first = await submitUserInput('같은 요청', 'admin', REQ_P4_1)
    expect(first.ok).toBe(true)

    const again = await submitUserInput('같은 요청', 'admin', REQ_P4_1)
    expect(again.ok).toBe(true)
    expect(again.replayed).toBe(true)
    expect(again.data!.task.id).toBe(first.data!.task.id)

    const tasks = await query<{ count: number }>(
      `select count(*)::int as count from app_private.tasks where kind = 'PLAN'`,
    )
    expect(tasks[0].count).toBe(1)
  })

  it('delivers an agent message to the plan thread and keeps the original on correction', async () => {
    const { taskId, threadId } = await newPlanTask('협업 메시지 테스트')
    await claimTask(taskId, 'lmb')

    const sent = await call<{ message: { id: string; text: string }; threadId: string }>(
      'lmb',
      'public.v1_send_message',
      `'${threadId}', '업무 분할이 필요합니다. 검증 담당을 지정해 주세요.', '${taskId}'`,
    )
    expect(sent.ok).toBe(true)
    expect(sent.data.threadId).toBe(threadId)

    const original = await call<{ message: { id: string } }>(
      'lmb',
      'public.v1_send_message',
      `'${threadId}', '1차 정리입니다.', '${taskId}'`,
    )
    expect(original.ok).toBe(true)

    const correction = await call<{ message: { revisionOf: string } }>(
      'lmb',
      'public.v1_send_message',
      `'${threadId}', '정정: 2건이 아니라 3건입니다.', '${taskId}', 'correction', '${original.data.message.id}'::uuid`,
    )
    expect(correction.ok).toBe(true)
    expect(correction.data.message.revisionOf).toBe(original.data.message.id)

    const rows = await query<{ summary: string; revision_of: string | null }>(
      `select summary, revision_of from app_private.reports where id = '${original.data.message.id}'`,
    )
    expect(rows[0].summary).toBe('1차 정리입니다.')
    expect(rows[0].revision_of).toBeNull()

    const messages = await call<{ messages: { kind: string }[]; count: number }>(
      'admin',
      'public.v1_list_thread_messages',
      `'${threadId}'`,
    )
    expect(messages.data.count).toBe(4)
    expect(messages.data.messages.map((m) => m.kind)).toContain('correction')
  })

  it('refuses a correction without a target and a revision across threads', async () => {
    const a = await newPlanTask('스레드 A')
    const b = await newPlanTask('스레드 B')
    await claimTask(a.taskId, 'lmb')
    await claimTask(b.taskId, 'lmb')

    const noTarget = await call(
      'lmb',
      'public.v1_send_message',
      `'${a.threadId}', '정정합니다.', '${a.taskId}', 'correction'`,
    )
    expect(noTarget.ok).toBe(false)
    expect(noTarget.code).toBe('VALIDATION_ERROR')

    const foreign = await call<{ message: { id: string } }>(
      'admin',
      'public.v1_send_message',
      `'${a.threadId}', 'A 대화의 원본', '${a.taskId}'`,
    )
    expect(foreign.ok).toBe(true)

    const cross = await call(
      'lmb',
      'public.v1_send_message',
      `'${b.threadId}', '다른 대화 정정', '${b.taskId}', 'correction', '${foreign.data.message.id}'::uuid`,
    )
    expect(cross.ok).toBe(false)
    expect(cross.code).toBe('VALIDATION_ERROR')
  })

  it('hides a thread whose task the agent cannot see', async () => {
    const { taskId, threadId } = await newPlanTask('비공개 대화')
    await claimTask(taskId, 'lmb')

    const hidden = await call('agent2', 'public.v1_list_thread_messages', `'${threadId}'`)
    expect(hidden.ok).toBe(false)
    expect(hidden.code).toBe('FORBIDDEN')

    const visible = await call('lmb', 'public.v1_list_thread_messages', `'${threadId}'`)
    expect(visible.ok).toBe(true)
  })
})

describe('P4 PLAN DAG registration', () => {
  it('registers a DAG atomically and releases the next task when dependencies complete', async () => {
    const { taskId: planTaskId } = await newPlanTask('신규 주제 E2E')
    await claimTask(planTaskId, 'lmb')

    const plan = await submitPlan(
      planTaskId,
      {
        intent: '무료 웹서비스 수익 기회 조사',
        goal: '후보 5개와 무료 정책 확인',
        nodes: [
          planNode('market', { title: '시장 조사' }),
          planNode('tech', { title: '기술 조사' }),
          planNode('synth', { title: '통합 사업 검토', kind: 'SYNTHESIZE', depends_on: ['market', 'tech'] }),
          planNode('check', {
            title: '독립 검증',
            kind: 'VERIFY',
            depends_on: ['synth'],
            verify_target: 'synth',
          }),
        ],
      },
      'lmb',
      REQ_P4_2,
    )

    expect(plan.ok).toBe(true)
    const nodes = plan.data!.nodes as unknown as GraphNode[]
    expect(plan.data!.createdCount).toBe(4)
    expect(plan.data!.rootWorkflowTaskCount).toBe(5)

    const byTitle = new Map(nodes.map((n) => [n.title, n]))
    expect(byTitle.get('시장 조사')!.status).toBe('open')
    expect(byTitle.get('기술 조사')!.status).toBe('open')
    expect(byTitle.get('통합 사업 검토')!.status).toBe('waiting_dependency')
    expect(byTitle.get('통합 사업 검토')!.depth).toBe(2)
    expect(byTitle.get('독립 검증')!.status).toBe('waiting_dependency')
    expect(byTitle.get('독립 검증')!.depth).toBe(3)
    expect(byTitle.get('독립 검증')!.verificationTargetTaskId).toBe(byTitle.get('통합 사업 검토')!.id)
    // An explicit verifier raises the target to independent verification.
    expect(byTitle.get('통합 사업 검토')!.verificationLevel).toBe(2)
    expect(byTitle.get('독립 검증')!.verificationLevel).toBe(0)

    const planRow = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${planTaskId}'`,
    )
    expect(planRow[0].status).toBe('submitted')
    expect(await eventTypesFor(planTaskId)).toContain('task.plan_registered')

    const marketId = byTitle.get('시장 조사')!.id
    const techId = byTitle.get('기술 조사')!.id
    const synthId = byTitle.get('통합 사업 검토')!.id

    // One of two dependencies done: still waiting.
    await submitAs(marketId, 'agent')
    const stillWaiting = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${synthId}'`,
    )
    expect(stillWaiting[0].status).toBe('waiting_dependency')

    await call('admin', 'public.v1_review_task', `'${marketId}', 'done'`)
    await submitAs(techId, 'agent')
    await call('admin', 'public.v1_review_task', `'${techId}', 'done'`)

    const released = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${synthId}'`,
    )
    expect(released[0].status).toBe('open')
    expect(await eventTypesFor(synthId)).toContain('task.dependencies_met')
  })

  it('refuses a cycle, an over-deep chain, too many children and a root budget overrun', async () => {
    const { taskId: planTaskId } = await newPlanTask('잘못된 계획')
    await claimTask(planTaskId, 'lmb')

    const cycle = await submitPlan(
      planTaskId,
      {
        nodes: [
          planNode('a', { depends_on: ['b'] }),
          planNode('b', { depends_on: ['a'] }),
        ],
      },
      'lmb',
    )
    expect(cycle.ok).toBe(false)
    expect(cycle.code).toBe('VALIDATION_ERROR')
    expect((cycle.data as { reason?: string }).reason).toBe('CYCLE')

    const deep = await submitPlan(
      planTaskId,
      {
        nodes: [
          planNode('l1'),
          planNode('l2', { depends_on: ['l1'] }),
          planNode('l3', { depends_on: ['l2'] }),
          planNode('l4', { depends_on: ['l3'] }),
        ],
      },
      'lmb',
    )
    expect(deep.ok).toBe(false)
    expect((deep.data as { reason?: string }).reason).toBe('DEPTH_EXCEEDED')

    const tooMany = await submitPlan(
      planTaskId,
      {
        nodes: Array.from({ length: 13 }, (_, i) => planNode(`n${i}`)),
      },
      'lmb',
    )
    expect(tooMany.ok).toBe(false)
    expect((tooMany.data as { reason?: string }).reason).toBe('CHILD_LIMIT')

    const noChildren = await query<{ count: number }>(
      `select count(*)::int as count from app_private.tasks where parent_task_id = '${planTaskId}'`,
    )
    expect(noChildren[0].count).toBe(0)

    const planRow = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${planTaskId}'`,
    )
    expect(planRow[0].status).toBe('claimed')

    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.root_workflow_tasks', 'limit', 'active', 1, '{"max":5}'::jsonb)`,
    )

    const overBudget = await submitPlan(planTaskId, { nodes: Array.from({ length: 5 }, (_, i) => planNode(`b${i}`)) }, 'lmb')
    expect(overBudget.ok).toBe(false)
    expect((overBudget.data as { reason?: string }).reason).toBe('ROOT_BUDGET')
  })

  it('refuses an unknown dependency, a bad key and a verify target that is not a dependency', async () => {
    const { taskId: planTaskId } = await newPlanTask('그래프 형식 오류')
    await claimTask(planTaskId, 'lmb')

    const unknown = await submitPlan(
      planTaskId,
      { nodes: [planNode('a', { depends_on: ['ghost'] })] },
      'lmb',
    )
    expect(unknown.ok).toBe(false)
    expect((unknown.data as { reason?: string }).reason).toBe('UNKNOWN_DEPENDENCY')

    const badKey = await submitPlan(planTaskId, { nodes: [{ ...planNode('a'), key: 'BAD KEY' }] }, 'lmb')
    expect(badKey.ok).toBe(false)
    expect((badKey.data as { reason?: string }).reason).toBe('BAD_NODE')

    const badVerify = await submitPlan(
      planTaskId,
      {
        nodes: [
          planNode('a'),
          planNode('check', { kind: 'VERIFY', verify_target: 'a' }),
        ],
      },
      'lmb',
    )
    expect(badVerify.ok).toBe(false)
    expect((badVerify.data as { reason?: string }).reason).toBe('VERIFY_TARGET')
  })

  it('lets only the plan owner or an admin register the plan', async () => {
    const { taskId: planTaskId } = await newPlanTask('권한 확인')
    await claimTask(planTaskId, 'lmb')

    const other = await submitPlan(planTaskId, { nodes: [planNode('a')] }, 'agent2')
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')

    const viewer = await submitPlan(planTaskId, { nodes: [planNode('a')] }, 'viewer')
    expect(viewer.ok).toBe(false)
    expect(viewer.code).toBe('FORBIDDEN')

    const admin = await submitPlan(planTaskId, { nodes: [planNode('a')] }, 'admin')
    expect(admin.ok).toBe(true)
  })
})

describe('P4 independent verification', () => {
  async function planWithWork(options: { risk?: string; withVerify?: boolean } = {}) {
    const { taskId: planTaskId, threadId } = await newPlanTask(`검증 계획 ${options.risk ?? 'LOW'}`)
    await claimTask(planTaskId, 'lmb')

    const nodes: PlanNodeInput[] = [
      planNode('work', { title: '조사 수행', risk: options.risk ?? 'LOW' }),
    ]

    if (options.withVerify !== false) {
      nodes.push(planNode('check', { title: '독립 검증', kind: 'VERIFY', depends_on: ['work'], verify_target: 'work' }))
    }

    const plan = await submitPlan(planTaskId, { nodes }, 'lmb')
    expect(plan.ok).toBe(true)
    const created = plan.data!.nodes as unknown as GraphNode[]
    const work = created.find((n) => n.title === '조사 수행')!
    const verify = created.find((n) => n.title === '독립 검증') ?? null

    return { planTaskId, threadId, workId: work.id, work, verifyId: verify?.id ?? null }
  }

  it('refuses self-verification, accepts a different agent and keeps the reported verdict', async () => {
    const { workId, verifyId, threadId } = await planWithWork({ risk: 'MEDIUM' })
    expect(verifyId).toBeTruthy()

    await submitAs(workId, 'agent')

    const verifyRow = await query<{ status: string; verification_target_task_id: string }>(
      `select status, verification_target_task_id from app_private.tasks where id = '${verifyId}'`,
    )
    expect(verifyRow[0].status).toBe('open')
    expect(verifyRow[0].verification_target_task_id).toBe(workId)

    const claimed = await claimTask(verifyId as string, 'agent')
    expect(claimed.ok).toBe(true)

    const self = await submitVerification(verifyId as string, 'pass', 'agent')
    expect(self.ok).toBe(false)
    expect(self.code).toBe('FORBIDDEN')
    expect((self.data as { reason?: string }).reason).toBe('SELF_VERIFICATION_NOT_INDEPENDENT')

    await query(
      `update app_private.tasks
          set status = 'open', claimed_by = null, assigned_to = null, locked_until = null
        where id = '${verifyId}'`,
    )

    const other = await submitVerification(verifyId as string, 'pass', 'agent2', {
      summary: '원문 대조 완료',
      claims: [{ id: 'C1', claim: '무료 정책 확인', verdict: 'pass' }],
    })
    // agent2 has not claimed the verify task yet.
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')

    await claimTask(verifyId as string, 'agent2')
    const passed = await submitVerification(verifyId as string, 'pass', 'agent2', {
      summary: '원문 대조 완료',
      claims: [{ id: 'C1', claim: '무료 정책 확인', verdict: 'pass' }],
    })
    expect(passed.ok).toBe(true)
    expect(passed.data!.independent).toBe(true)
    expect(passed.data!.targetStatus).toBe('done')

    const target = await query<{ status: string; author_agent_id: string }>(
      `select status, author_agent_id from app_private.tasks where id = '${workId}'`,
    )
    expect(target[0].status).toBe('done')
    expect(target[0].author_agent_id).toBeTruthy()

    const reports = await query<{ body: { verdict: string; independent: boolean; round: number } }>(
      `select body from app_private.reports where kind = 'verification' and task_id = '${verifyId}'`,
    )
    expect(reports).toHaveLength(1)
    expect(reports[0].body.verdict).toBe('pass')
    expect(reports[0].body.independent).toBe(true)
    expect(reports[0].body.round).toBe(1)

    const verifyTask = await query<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from app_private.tasks where id = '${verifyId}'`,
    )
    // A45(D-106): a pass finishes the verify task together with its target. It used
    // to stay `submitted`, so a SYNTHESIZE task that depends on it never opened.
    expect(verifyTask[0].status).toBe('done')

    // The verdict is visible in the collaboration thread as well, so an agent
    // does not need the admin graph to see why a task moved.
    const thread = await call<{ messages: { kind: string; text: string }[] }>(
      'admin',
      'public.v1_list_thread_messages',
      `'${threadId}'`,
    )
    const verdictMessage = thread.data.messages.find((message) => message.kind === 'verification')
    expect(verdictMessage?.text).toBe('원문 대조 완료')
  })

  it('requires an independent pass before an admin can complete a level 2 task', async () => {
    const { workId } = await planWithWork({ risk: 'MEDIUM' })
    await submitAs(workId, 'agent')

    const early = await call('admin', 'public.v1_review_task', `'${workId}', 'done'`)
    expect(early.ok).toBe(false)
    expect((early.data as { reason?: string }).reason).toBe('INDEPENDENT_VERIFICATION_REQUIRED')
  })

  it('sends work back and blocks it once the verification round limit is spent', async () => {
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.verification_rounds', 'limit', 'active', 1, '{"max":1}'::jsonb)`,
    )

    const { workId, verifyId } = await planWithWork({ risk: 'MEDIUM' })
    await submitAs(workId, 'agent')
    await claimTask(verifyId as string, 'agent2')

    const first = await submitVerification(verifyId as string, 'needs_revision', 'agent2', {
      summary: '1라운드: 출처 부족',
    })
    expect(first.ok).toBe(true)
    expect(first.data!.targetStatus).toBe('open')

    const reopened = await query<{ status: string; verification_round: number }>(
      `select status, verification_round from app_private.tasks where id = '${workId}'`,
    )
    expect(reopened[0].status).toBe('open')
    expect(reopened[0].verification_round).toBe(1)

    await submitAs(workId, 'agent')

    // The verify task was submitted; the admin returns it for another round.
    await call('admin', 'public.v1_review_task', `'${verifyId}', 'rework'`)
    await claimTask(verifyId as string, 'agent2')

    const second = await submitVerification(verifyId as string, 'needs_revision', 'agent2', {
      summary: '2라운드: 여전히 부족',
    })
    expect(second.ok).toBe(true)
    expect(second.data!.targetStatus).toBe('blocked')

    expect(await eventTypesFor(workId)).toContain('verification.rounds_exhausted')
  })

  it('never turns unverifiable into success', async () => {
    const { workId, verifyId } = await planWithWork({ risk: 'MEDIUM' })
    await submitAs(workId, 'agent')
    await claimTask(verifyId as string, 'agent2')

    const result = await submitVerification(verifyId as string, 'unverifiable', 'agent2', {
      summary: '원문 페이지 접근 불가',
    })
    expect(result.ok).toBe(true)
    expect(result.data!.targetStatus).toBe('blocked')

    const row = await query<{ status: string }>(`select status from app_private.tasks where id = '${workId}'`)
    expect(row[0].status).toBe('blocked')
  })
})

describe('P4 approval and emergency stop', () => {
  async function highRiskWaitingApproval() {
    const { taskId: planTaskId, threadId } = await newPlanTask('고위험 계획')
    await claimTask(planTaskId, 'lmb')
    const plan = await submitPlan(
      planTaskId,
      {
        nodes: [
          planNode('work', { title: '고위험 실행', risk: 'HIGH' }),
          planNode('check', { title: '독립 검증', kind: 'VERIFY', depends_on: ['work'], verify_target: 'work' }),
        ],
      },
      'lmb',
    )
    expect(plan.ok).toBe(true)
    const nodes = plan.data!.nodes as unknown as GraphNode[]
    const work = nodes.find((n) => n.title === '고위험 실행')!
    const verify = nodes.find((n) => n.title === '독립 검증')!

    await submitAs(work.id, 'agent')
    await claimTask(verify.id, 'agent2')
    const verified = await submitVerification(verify.id, 'pass', 'agent2', { summary: '위험 항목 확인' })
    expect(verified.ok).toBe(true)
    expect(verified.data!.targetStatus).toBe('waiting_approval')

    return { planTaskId, threadId, workId: work.id, verifyId: verify.id }
  }

  it('opens the approval gate for HIGH risk and completes on approve', async () => {
    const { workId } = await highRiskWaitingApproval()

    const before = await query<{ approval_payload_hash: string; approval_expires_at: string }>(
      `select approval_payload_hash, approval_expires_at from app_private.tasks where id = '${workId}'`,
    )
    expect(before[0].approval_payload_hash).toMatch(/^[0-9a-f]{32}$/)
    expect(before[0].approval_expires_at).toBeTruthy()

    const reviewDone = await call('admin', 'public.v1_review_task', `'${workId}', 'done'`)
    expect(reviewDone.ok).toBe(false)
    expect(reviewDone.code).toBe('APPROVAL_REQUIRED')

    const approved = await call<{ toStatus: string }>('admin', 'public.v1_decide_approval', `'${workId}', 'approve', '확인함'`)
    expect(approved.ok).toBe(true)
    expect(approved.data!.toStatus).toBe('done')

    const row = await query<{ status: string; approval_decision: string }>(
      `select status, approval_decision from app_private.tasks where id = '${workId}'`,
    )
    expect(row[0].status).toBe('done')
    expect(row[0].approval_decision).toBe('approve')

    const policies = await query<{ count: number }>(
      `select count(*)::int as count from app_private.policies where policy_key = 'approval.${workId}'`,
    )
    expect(policies[0].count).toBe(1)
    expect(await eventTypesFor(workId)).toContain('approval.granted')
  })

  it('refuses approval after the payload changed and records the denial', async () => {
    const { workId } = await highRiskWaitingApproval()

    const result = await query<{ id: string }>(
      `select id from app_private.reports where task_id = '${workId}' and kind = 'result' order by created_at desc limit 1`,
    )
    expect(result[0].id).toBeTruthy()

    const corrected = await call(
      'agent',
      'public.v1_send_message',
      `null, '정정: 수치가 바뀌었습니다.', '${workId}', 'correction', '${result[0].id}'::uuid`,
    )
    expect(corrected.ok).toBe(true)

    const denied = await call<{ reason?: string }>('admin', 'public.v1_decide_approval', `'${workId}', 'approve'`)
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('CONFLICT')
    expect(denied.data!.reason).toBe('APPROVAL_PAYLOAD_CHANGED')
    expect(await eventTypesFor(workId)).toContain('approval.denied')
  })

  it('refuses an expired approval and a non-admin decision', async () => {
    const { workId } = await highRiskWaitingApproval()

    const agentTry = await call('agent', 'public.v1_decide_approval', `'${workId}', 'approve'`)
    expect(agentTry.ok).toBe(false)
    expect(agentTry.code).toBe('FORBIDDEN')

    await query(`update app_private.tasks set approval_expires_at = now() - interval '1 minute' where id = '${workId}'`)
    const expired = await call<{ reason?: string }>('admin', 'public.v1_decide_approval', `'${workId}', 'approve'`)
    expect(expired.ok).toBe(false)
    expect(expired.data!.reason).toBe('APPROVAL_EXPIRED')
  })

  it('rejects an approval back to rework', async () => {
    const { workId } = await highRiskWaitingApproval()

    const rejected = await call<{ toStatus: string }>('admin', 'public.v1_decide_approval', `'${workId}', 'reject', '근거 부족'`)
    expect(rejected.ok).toBe(true)
    expect(rejected.data!.toStatus).toBe('open')

    const row = await query<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from app_private.tasks where id = '${workId}'`,
    )
    expect(row[0].status).toBe('open')
    expect(row[0].claimed_by).toBeNull()
    expect(await eventTypesFor(workId)).toContain('approval.rejected')
  })

  it('blocks claims, approvals and effect preparation while the emergency stop is on', async () => {
    const { workId } = await highRiskWaitingApproval()

    const stop = await call<{ stop: { scope: string } }>('admin', 'public.v1_emergency_stop', `'global', null, '테스트 정지'`)
    expect(stop.ok).toBe(true)
    expect(stop.data!.stop.scope).toBe('global')

    const taskId = await createTask('정지 중 신규 업무')
    const blockedClaim = await call<{ reason?: string }>('agent', 'public.v1_claim_task', `'${taskId}'`)
    expect(blockedClaim.ok).toBe(false)
    expect(blockedClaim.code).toBe('BLOCKED')
    expect(blockedClaim.data!.reason).toBe('EMERGENCY_STOP_ACTIVE')

    const blockedApprove = await call('admin', 'public.v1_decide_approval', `'${workId}', 'approve'`)
    expect(blockedApprove.ok).toBe(false)
    expect(blockedApprove.code).toBe('BLOCKED')

    const claimed = await call<{ task: { leaseToken: string } }>('agent', 'public.v1_claim_task', `'${taskId}'`)
    // Everything new is blocked, including a fresh claim.
    expect(claimed.ok).toBe(false)

    const cleared = await call('admin', 'public.v1_clear_emergency_stop', `'확인 완료'`)
    expect(cleared.ok).toBe(true)

    const after = await call('agent', 'public.v1_claim_task', `'${taskId}'`)
    expect(after.ok).toBe(true)
    expect(await eventTypesFor(taskId)).toContain('task.claimed')
  })

  it('refuses workspace-scoped stop instead of pretending to enforce it', async () => {
    const result = await call('admin', 'public.v1_emergency_stop', `'workspace', null, '범위 미지원'`)
    expect(result.ok).toBe(false)
    expect(result.code).toBe('VALIDATION_ERROR')
  })
})

describe('P4 effect keys', () => {
  async function claimedWork(actor: Actor = 'agent'): Promise<string> {
    const { taskId: planTaskId } = await newPlanTask('외부 효과 계획')
    // PLAN 업무는 총괄(lmb)이 가져와 계획을 등록하고, 하위 실행 업무는 실행자가 가져간다.
    await claimTask(planTaskId, 'lmb')
    const plan = await submitPlan(planTaskId, { nodes: [planNode('work', { title: '게시 실행' })] }, 'lmb')
    expect(plan.ok).toBe(true)
    const work = (plan.data!.nodes as unknown as GraphNode[])[0]
    const claimed = await claimTask(work.id, actor)
    expect(claimed.ok).toBe(true)
    return work.id
  }

  it('deduplicates one external action by effect_key and stores the receipt', async () => {
    const workId = await claimedWork()

    const first = await call<{ state: string; taskId: string }>(
      'agent',
      'public.v1_prepare_effect',
      `'${workId}', 'acct1:post:abc', '{"target":"board","body":"hello"}'::jsonb`,
    )
    expect(first.ok).toBe(true)
    expect(first.data!.state).toBe('prepared')

    const same = await call<{ replayed?: boolean }>(
      'agent',
      'public.v1_prepare_effect',
      `'${workId}', 'acct1:post:abc', '{"target":"board","body":"hello"}'::jsonb`,
    )
    expect(same.ok).toBe(true)
    expect(same.data!.replayed).toBe(true)

    const changed = await call<{ reason?: string }>(
      'agent',
      'public.v1_prepare_effect',
      `'${workId}', 'acct1:post:abc', '{"target":"board","body":"different"}'::jsonb`,
    )
    expect(changed.ok).toBe(false)
    expect(changed.code).toBe('CONFLICT')
    expect(changed.data!.reason).toBe('EFFECT_KEY_CONFLICT')

    const leaseRows = await query<{ lease_token: string }>(`select lease_token from app_private.tasks where id='${workId}'`)
    const token = leaseRows[0].lease_token
    const noToken = await call('agent','public.v1_commit_effect_receipt',`'${workId}', 'acct1:post:abc', '{"url":"https://example.org/p/1"}'::jsonb`)
    expect(noToken.ok).toBe(false)
    const receipt = await call<{ state: string }>(
      'agent',
      'public.v1_commit_effect_receipt',
      `'${workId}', 'acct1:post:abc', '{"url":"https://example.org/p/1","at":"2026-12-11T12:00:00Z"}'::jsonb, null, '${token}'`,
    )
    expect(receipt.ok).toBe(true)
    expect(receipt.data!.state).toBe('committed')

    const rows = await query<{ effect_key: string }>(
      `select effect_key from app_private.tasks where id = '${workId}'`,
    )
    expect(rows[0].effect_key).toBe('acct1:post:abc')

    const stored = await query<{ state: string; receipt: Record<string, unknown> }>(
      `select state, receipt from app_private.effect_keys where effect_key = 'acct1:post:abc'`,
    )
    expect(stored[0].state).toBe('committed')
    expect(stored[0].receipt.url).toBe('https://example.org/p/1')
    const overwrite = await call('agent','public.v1_commit_effect_receipt',`'${workId}', 'acct1:post:abc', '{"url":"https://example.org/p/2"}'::jsonb, null, '${token}'`)
    expect(overwrite.ok).toBe(false)
    expect(overwrite.data).toMatchObject({ reason: 'RECEIPT_IMMUTABLE' })
  })

  it('refuses a key already used by another task and a non-claimant prepare', async () => {
    const workId = await claimedWork()
    expect(
      (
        await call(
          'agent',
          'public.v1_prepare_effect',
          `'${workId}', 'acct1:post:shared', '{"n":1}'::jsonb`,
        )
      ).ok,
    ).toBe(true)

    const other = await claimedWork('agent2')
    const stolen = await call<{ reason?: string }>(
      'agent2',
      'public.v1_prepare_effect',
      `'${other}', 'acct1:post:shared', '{"n":1}'::jsonb`,
    )
    expect(stolen.ok).toBe(false)
    expect(stolen.data!.reason).toBe('EFFECT_KEY_TAKEN')

    const notMine = await call('agent', 'public.v1_prepare_effect', `'${other}', 'acct1:post:x', '{"n":2}'::jsonb`)
    expect(notMine.ok).toBe(false)
    expect(notMine.code).toBe('FORBIDDEN')
  })
})

describe('P4 state machine sync with the UI mirror', () => {
  it('matches src/domain/taskStatus.ts exactly', async () => {
    const { OPERATIONAL_TASK_STATUSES, OPERATIONAL_TASK_TRANSITIONS } = await import(
      '../../src/domain/taskStatus'
    )

    const graph = await call<{
      statuses: string[]
      terminal: string[]
      transitions: { from: string; to: string }[]
    }>('agent', 'public.v1_task_state_machine')

    expect([...graph.data.statuses].sort()).toEqual([...OPERATIONAL_TASK_STATUSES].sort())

    const serverEdges = graph.data.transitions.map((t) => `${t.from}->${t.to}`).sort()
    const mirrorEdges = Object.entries(OPERATIONAL_TASK_TRANSITIONS)
      .flatMap(([from, targets]) => targets.map((to) => `${from}->${to}`))
      .sort()

    expect(mirrorEdges).toEqual(serverEdges)
  })
})

describe('P4 security boundary', () => {
  it('does not expose the new RPCs to anon', async () => {
    const calls: [string, string][] = [
      ['public.v1_submit_user_input', `'hello'`],
      ['public.v1_send_message', `null, 'hi'`],
      ['public.v1_list_thread_messages', `null`],
      ['public.v1_submit_plan', `null, '{}'::jsonb`],
      ['public.v1_submit_verification', `null, 'pass', 'ok'`],
      ['public.v1_decide_approval', `null, 'approve'`],
      ['public.v1_list_plan_tasks', `25`],
      ['public.v1_get_plan_graph', `null`],
      ['public.v1_list_approvals', `25`],
      ['public.v1_emergency_stop', `'global'`],
      ['public.v1_clear_emergency_stop', `null`],
      ['public.v1_prepare_effect', `null, 'k', '{}'::jsonb`],
      ['public.v1_commit_effect_receipt', `null, 'k', '{}'::jsonb`],
    ]

    for (const [fn, args] of calls) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('keeps the P4 helpers unreachable for authenticated', async () => {
    await expect(
      asAgent(() => query(`select app_private.thread_visible(e, null) from app_private.entities e limit 1`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(asAgent(() => query(`select * from app_private.effect_keys`))).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query(`select app_private.effective_verification_level('HIGH', 0, 'EXECUTE')`)),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('requires a linked entity for every new RPC', async () => {
    const unlinked = await as('authenticated', UNLINKED_UID, () =>
      rpc<Envelope>('public.v1_submit_user_input', `'hello'`),
    )
    expect(unlinked.ok).toBe(false)
    expect(unlinked.code).toBe('UNAUTHENTICATED')

    const messages = await as('authenticated', UNLINKED_UID, () =>
      rpc<Envelope>('public.v1_list_thread_messages', `null`),
    )
    expect(messages.ok).toBe(false)
    expect(messages.code).toBe('UNAUTHENTICATED')
  })
})

// ---------------------------------------------------------------------------
// P5 — memory, learning, evaluation and app lifecycle
// ---------------------------------------------------------------------------

async function entityIdFor(uid: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `select id from app_private.entities where auth_user_id = '${uid}'`,
  )
  return rows[0].id
}

const ACTOR_AGENT_ID = () => entityIdFor(AGENT_UID)

interface KnowledgeRow {
  id: string
  scope: string
  key: string
  truthState: string
  sensitivity: string
  status: string
  bodyMd: string
  supersedesId: string | null
  version: number
  expired: boolean
}

async function proposeKnowledge(
  actor: Actor,
  over: {
    scope?: string
    key?: string
    body?: string
    title?: string | null
    truthState?: string
    sensitivity?: string
    scopeEntityId?: string | null
    validFrom?: string | null
    validUntil?: string | null
    sourceReportId?: string | null
    supersedesId?: string | null
    requestId?: string | null
    agentId?: string | null
  } = {},
): Promise<Envelope<{ knowledge: KnowledgeRow; conflict: boolean; verifyTaskId: string | null }>> {
  const scope = over.scope ?? 'workspace'
  const key = over.key ?? 'benefit/depot'
  const body = over.body ?? '창고 토요일 수령은 공식 공지로 확인되지 않았다.'
  const title = over.title ?? null
  const truth = over.truthState ?? 'observed'
  const sensitivity = over.sensitivity ?? 'internal'
  const scopeEntity = over.scopeEntityId ?? null
  const validFrom = over.validFrom ?? null
  const validUntil = over.validUntil ?? null
  const source = over.sourceReportId ?? null
  const supersedes = over.supersedesId ?? null
  const request = over.requestId ?? null
  const agentId = over.agentId ?? null

  return call(
    actor,
    'public.v1_propose_knowledge',
    [
      `'${scope}'`,
      `'${key}'`,
      `'${body.replaceAll("'", "''")}'`,
      title === null ? 'null' : `'${title.replaceAll("'", "''")}'`,
      `'${truth}'`,
      `'${sensitivity}'`,
      'null',
      scopeEntity === null ? 'null' : `'${scopeEntity}'::uuid`,
      'null',
      agentId === null ? 'null' : `'${agentId}'::uuid`,
      validFrom === null ? 'null' : `'${validFrom}'::timestamptz`,
      validUntil === null ? 'null' : `'${validUntil}'::timestamptz`,
      source === null ? 'null' : `'${source}'::uuid`,
      supersedes === null ? 'null' : `'${supersedes}'::uuid`,
      request === null ? 'null' : `'${request}'::uuid`,
    ].join(', '),
  )
}

async function searchKnowledge(
  actor: Actor,
  args = 'null, null, null, false, 12, 0, 12288, null, null',
): Promise<
  Envelope<{
    items: KnowledgeRow[]
    count: number
    total: number
    truncated: boolean
    nextOffset: number | null
    usedBytes: number
    budgetBytes: number
  }>
> {
  return call(actor, 'public.v1_search_knowledge', args)
}

describe('P5 knowledge recall and versioning', () => {
  it('stores a proposal and returns it through the layered search', async () => {
    const created = await proposeKnowledge('agent')
    expect(created.ok).toBe(true)
    expect(created.data.knowledge.status).toBe('active')
    expect(created.data.knowledge.truthState).toBe('observed')

    const searched = await searchKnowledge('agent')
    expect(searched.ok).toBe(true)
    expect(searched.data.count).toBe(1)
    expect(searched.data.items[0].key).toBe('benefit/depot')
    expect(searched.data.items[0].bodyMd).toContain('토요일')
    expect(searched.data.budgetBytes).toBe(12288)
  })

  it('orders an approved user directive before an observation', async () => {
    await proposeKnowledge('agent', { key: 'benefit/observed', truthState: 'observed' })
    const directive = await proposeKnowledge('admin', {
      key: 'policy/shipping',
      truthState: 'user_directive',
      scope: 'user',
      body: '배송지 자동 제출은 확인 후에만 한다.',
    })
    expect(directive.ok).toBe(true)

    const searched = await searchKnowledge('agent')
    expect(searched.data.items.map((item) => item.key)).toEqual(['policy/shipping', 'benefit/observed'])
    expect(searched.data.items[0].truthState).toBe('user_directive')
  })

  it('refuses a user directive, a global policy and a secret from an agent', async () => {
    const directive = await proposeKnowledge('agent', { truthState: 'user_directive' })
    expect(directive.ok).toBe(false)
    expect(directive.code).toBe('POLICY_PROTECTED')

    const global = await proposeKnowledge('agent', { scope: 'global' })
    expect(global.ok).toBe(false)
    expect(global.code).toBe('POLICY_PROTECTED')

    const secret = await proposeKnowledge('agent', { sensitivity: 'secret' })
    expect(secret.ok).toBe(false)
    expect(secret.code).toBe('SECRET_NOT_STORED')

    const rows = await query<{ count: number }>(
      `select count(*)::int as count from app_private.knowledge`,
    )
    expect(rows[0].count).toBe(0)
  })

  it('keeps a restricted memory to its owner and never to another executor', async () => {
    const agentId = await ACTOR_AGENT_ID()
    const created = await proposeKnowledge('agent', {
      scope: 'agent',
      key: 'agent/private-note',
      sensitivity: 'restricted',
      scopeEntityId: agentId,
      agentId,
    })
    expect(created.ok).toBe(true)

    const mine = await searchKnowledge('agent')
    expect(mine.data.count).toBe(1)

    const theirs = await searchKnowledge('agent2')
    expect(theirs.data.count).toBe(0)
  })

  it('excludes an expired memory by default and marks it stale when requested', async () => {
    const created = await proposeKnowledge('agent', {
      key: 'benefit/old-notice',
      validFrom: '2026-11-01T00:00:00Z',
      validUntil: '2026-12-01T00:00:00Z',
    })
    expect(created.ok).toBe(true)

    const fresh = await searchKnowledge('agent')
    expect(fresh.data.count).toBe(0)
    expect(fresh.data.total).toBe(0)

    const stale = await searchKnowledge('agent', 'null, null, null, true, 12, 0, 12288, null, null')
    expect(stale.data.count).toBe(1)
    expect(stale.data.items[0].expired).toBe(true)
  })

  it('stops at the packet budget and offers the next page', async () => {
    // Distinct valid_from values make the page order deterministic. Rows
    // created inside the same timestamp are ordered by key, so relying on
    // insertion order here made this test depend on the clock (seen in CI:
    // valid_from ties turned the second page into bulk/2).
    for (let index = 0; index < 5; index += 1) {
      await proposeKnowledge('agent', {
        key: `bulk/${index}`,
        body: 'x'.repeat(3000),
        validFrom: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(),
      })
    }

    const first = await searchKnowledge('agent', 'null, null, null, false, 20, 0, 4096, null, null')
    expect(first.data.count).toBe(1)
    expect(first.data.total).toBe(5)
    expect(first.data.truncated).toBe(true)
    expect(first.data.nextOffset).toBe(1)
    expect(first.data.usedBytes).toBeLessThanOrEqual(4096)

    const second = await searchKnowledge('agent', 'null, null, null, false, 20, 1, 4096, null, null')
    expect(second.data.count).toBe(1)
    expect(second.data.items[0].key).toBe('bulk/3')
  })

  it('records a conflict as disputed, opens a VERIFY task and never overwrites silently', async () => {
    const first = await proposeKnowledge('admin', {
      key: 'depot/hours',
      body: '평일 09:00-18:00',
      truthState: 'verified_fact',
    })
    expect(first.ok).toBe(true)

    const conflicting = await proposeKnowledge('agent', {
      key: 'depot/hours',
      body: '토요일도 09:00-13:00',
    })
    expect(conflicting.ok).toBe(true)
    expect(conflicting.code).toBe('CONFLICT_RECORDED')
    expect(conflicting.data.conflict).toBe(true)
    expect(conflicting.data.knowledge.status).toBe('proposed')
    expect(conflicting.data.knowledge.truthState).toBe('disputed')

    const active = await query<{ body_md: string; status: string }>(
      `select body_md, status from app_private.knowledge where id = '${first.data.knowledge.id}'`,
    )
    expect(active[0]).toMatchObject({ body_md: '평일 09:00-18:00', status: 'active' })

    const verify = await query<{ count: number }>(
      `select count(*)::int as count from app_private.tasks
        where kind = 'VERIFY' and payload ->> 'source' = 'knowledge_conflict'`,
    )
    expect(verify[0].count).toBe(1)

    const search = await searchKnowledge('agent', `null, null, null, false, 12, 0, 12288, null, null`)
    expect(search.data.count).toBe(1)
    expect(search.data.items[0].truthState).toBe('verified_fact')

    const conflicts = await call<{ count: number }>('admin', 'public.v1_list_knowledge_conflicts')
    expect(conflicts.data.count).toBe(1)

    const approved = await call<{ knowledge: KnowledgeRow; decision: string }>(
      'admin',
      'public.v1_resolve_knowledge',
      `'${conflicting.data.knowledge.id}', 'accept', 'verified_fact', '공식 공지 확인'`,
    )
    expect(approved.ok).toBe(true)
    expect(approved.data.knowledge.status).toBe('active')
    expect(approved.data.knowledge.truthState).toBe('verified_fact')

    const after = await query<{ status: string; version: number }>(
      `select status, version from app_private.knowledge
        where key = 'depot/hours' and status = 'superseded'`,
    )
    expect(after).toHaveLength(1)
    expect(after[0].status).toBe('superseded')

    const versions = await call<{ count: number; versions: KnowledgeRow[] }>(
      'admin',
      'public.v1_list_knowledge_versions',
      `'workspace', 'depot/hours'`,
    )
    expect(versions.data.count).toBe(2)
    expect(versions.data.versions[0].status).toBe('active')
    expect(versions.data.versions[1].status).toBe('superseded')
  })

  it('restores an earlier version without destroying the newer one', async () => {
    const first = await proposeKnowledge('admin', {
      key: 'depot/contact',
      body: '대표번호 02-000-0000',
      truthState: 'verified_fact',
    })
    const second = await proposeKnowledge('admin', {
      key: 'depot/contact',
      body: '대표번호 02-111-1111',
      truthState: 'verified_fact',
      supersedesId: first.data.knowledge.id,
    })
    expect(second.ok).toBe(true)

    const restored = await call<{ knowledge: KnowledgeRow }>(
      'admin',
      'public.v1_resolve_knowledge',
      `'${first.data.knowledge.id}', 'restore', null, '이전 번호가 맞음'`,
    )
    expect(restored.ok).toBe(true)
    expect(restored.data.knowledge.id).toBe(first.data.knowledge.id)
    expect(restored.data.knowledge.status).toBe('active')

    const active = await query<{ body_md: string }>(
      `select body_md from app_private.knowledge
        where key = 'depot/contact' and status = 'active'`,
    )
    expect(active).toHaveLength(1)
    expect(active[0].body_md).toBe('대표번호 02-000-0000')

    const history = await query<{ count: number }>(
      `select count(*)::int as count from app_private.knowledge where key = 'depot/contact'`,
    )
    expect(history[0].count).toBe(2)
  })

  it('protects an active user directive from an executor supersede', async () => {
    const directive = await proposeKnowledge('admin', {
      key: 'policy/never-auto-submit',
      truthState: 'user_directive',
      scope: 'user',
      body: '외부 폼은 확인 없이 제출하지 않는다.',
    })

    const attempt = await proposeKnowledge('agent', {
      key: 'policy/never-auto-submit',
      scope: 'user',
      truthState: 'observed',
      supersedesId: directive.data.knowledge.id,
    })
    expect(attempt.ok).toBe(false)
    expect(attempt.code).toBe('POLICY_PROTECTED')
  })

  it('requires a task id for a task-scope memory', async () => {
    const missing = await proposeKnowledge('agent', { scope: 'task', key: 'task/checkpoint' })
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect(String((missing.data as { field?: string }).field)).toBe('p_scope_entity_id')
  })

  it('requires a source report before an executor claims a verified fact', async () => {
    const noSource = await proposeKnowledge('agent', { truthState: 'verified_fact' })
    expect(noSource.ok).toBe(false)
    expect(noSource.code).toBe('VALIDATION_ERROR')
    expect(String((noSource.data as { field?: string }).field)).toBe('p_source_report_id')
  })
})

describe('P5 learning proposals', () => {
  async function seededKnowledge(): Promise<string> {
    const created = await proposeKnowledge('admin', {
      key: 'procedure/benefit-scan',
      body: '후보 목록을 먼저 확인하고 공고 원문을 연다.',
      truthState: 'verified_fact',
    })
    expect(created.ok).toBe(true)
    return created.data.knowledge.id
  }

  async function submitProposal(
    actor: Actor,
    over: { riskClass?: string; targetKnowledgeId?: string | null; minSample?: number } = {},
  ): Promise<Envelope<{ proposal: { id: string; state: string; autoPromotable: boolean } }>> {
    const target = over.targetKnowledgeId ?? null
    return call(
      actor,
      'public.v1_submit_learning_proposal',
      [
        `'research_method'`,
        `'공고 확인 순서 개선'`,
        `'원문 확인 단계를 앞당기면 유효 공고 비율이 오른다.'`,
        `'${over.riskClass ?? 'low'}'`,
        `'{"metric":"valid_notice_rate","value":0.5}'::jsonb`,
        `'{"minSampleSize":${over.minSample ?? 3},"method":"fixed_set"}'::jsonb`,
        `'{"minCandidate":0.7}'::jsonb`,
        `'{"maxRegression":0.05}'::jsonb`,
        `'knowledge-v1'`,
        target === null ? 'null' : `'${target}'::uuid`,
        target === null ? 'null' : `'공고 원문을 먼저 열고 후보를 정리한다.'`,
        'null',
        'null',
        'null',
      ].join(', '),
    )
  }

  const passMetrics = (candidate = 0.8) =>
    `'[{"name":"valid_notice_rate","baseline":0.5,"candidate":${candidate},"higherIsBetter":true}]'::jsonb`

  it('requires a baseline, a sample, criteria and a rollback version', async () => {
    const missingSample = await call(
      'admin',
      'public.v1_submit_learning_proposal',
      `'procedure', '제목', '근거', 'low', '{"metric":"x","value":1}'::jsonb, '{}'::jsonb,
       '{"min":1}'::jsonb, '{"max":1}'::jsonb, 'v1'`,
    )
    expect(missingSample.ok).toBe(false)
    expect(missingSample.code).toBe('VALIDATION_ERROR')

    const missingRollback = await call(
      'admin',
      'public.v1_submit_learning_proposal',
      `'procedure', '제목', '근거', 'low', '{"metric":"x","value":1}'::jsonb,
       '{"minSampleSize":2}'::jsonb, '{"min":1}'::jsonb, '{"max":1}'::jsonb, ' '`,
    )
    expect(missingRollback.ok).toBe(false)
    expect(missingRollback.code).toBe('VALIDATION_ERROR')
    expect(String(missingRollback.data.field)).toBe('p_rollback_version')
  })

  it('waits for the minimum sample before promoting anything', async () => {
    const target = await seededKnowledge()
    const created = await submitProposal('admin', { targetKnowledgeId: target })

    const tooEarly = await call(
      'admin',
      'public.v1_evaluate_learning_proposal',
      `'${created.data.proposal.id}', 2, ${passMetrics()}, null, null`,
    )
    expect(tooEarly.ok).toBe(false)
    expect(tooEarly.code).toBe('INSUFFICIENT_SAMPLE')
    expect(tooEarly.data).toMatchObject({ requiredSampleSize: 3, actualSampleSize: 2 })

    const row = await query<{ state: string }>(
      `select state from app_private.learning_proposals where id = '${created.data.proposal.id}'`,
    )
    expect(row[0].state).toBe('evaluating')
  })

  it('promotes a low-risk proposal that passes and links the new knowledge version', async () => {
    const target = await seededKnowledge()
    const created = await submitProposal('admin', { targetKnowledgeId: target })

    const evaluated = await call<{
      outcome: string
      appliedKnowledgeId: string | null
      proposal: { state: string; sampleSize: number }
    }>('admin', 'public.v1_evaluate_learning_proposal', `'${created.data.proposal.id}', 5, ${passMetrics()}, '표본 5건', null`)

    expect(evaluated.ok).toBe(true)
    expect(evaluated.data.outcome).toBe('promoted')
    expect(evaluated.data.proposal.state).toBe('promoted')
    expect(evaluated.data.proposal.sampleSize).toBe(5)
    expect(evaluated.data.appliedKnowledgeId).toBeTruthy()

    const active = await query<{ body_md: string }>(
      `select body_md from app_private.knowledge
        where key = 'procedure/benefit-scan' and status = 'active'`,
    )
    expect(active[0].body_md).toContain('먼저')

    const old = await query<{ status: string }>(
      `select status from app_private.knowledge where id = '${target}'`,
    )
    expect(old[0].status).toBe('superseded')
  })

  it('rolls a promoted change back and keeps the failure reason', async () => {
    const target = await seededKnowledge()
    const created = await submitProposal('admin', { targetKnowledgeId: target })
    await call(
      'admin',
      'public.v1_evaluate_learning_proposal',
      `'${created.data.proposal.id}', 5, ${passMetrics()}, null, null`,
    )

    const rolled = await call<{
      proposal: { id: string; state: string; failureReason: string | null }
      restoredKnowledgeId: string | null
    }>('admin', 'public.v1_rollback_learning_proposal', `'${created.data.proposal.id}', '회귀 확인', null`)

    expect(rolled.ok).toBe(true)
    expect(rolled.data.proposal.state).toBe('rolled_back')
    expect(rolled.data.proposal.failureReason).toBe('회귀 확인')
    expect(rolled.data.restoredKnowledgeId).toBe(target)

    const active = await query<{ id: string }>(
      `select id from app_private.knowledge
        where key = 'procedure/benefit-scan' and status = 'active'`,
    )
    expect(active).toEqual([{ id: target }])

    const rows = await query<{ count: number }>(
      `select count(*)::int as count from app_private.knowledge where key = 'procedure/benefit-scan'`,
    )
    expect(rows[0].count).toBe(2)
  })

  it('does not auto-promote a security or a cost change', async () => {
    const created = await submitProposal('admin', { riskClass: 'security' })
    expect(created.data.proposal.autoPromotable).toBe(false)

    const asAgent = await call(
      'admin',
      'public.v1_evaluate_learning_proposal',
      `'${created.data.proposal.id}', 5, ${passMetrics()}, null, null`,
    )
    expect(asAgent.ok).toBe(true)
    expect(asAgent.data.outcome).toBe('promoted_with_approval')

    const byAgent = await submitProposal('agent', { riskClass: 'cost' })
    const agentTry = await call(
      'agent',
      'public.v1_evaluate_learning_proposal',
      `'${byAgent.data.proposal.id}', 5, ${passMetrics()}, null, null`,
    )
    expect(agentTry.ok).toBe(false)
    expect(agentTry.code).toBe('MANUAL_APPROVAL_REQUIRED')
  })

  it('blocks evaluation while the experiment freeze policy is active', async () => {
    const created = await submitProposal('admin')
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data, expires_at)
       values ('policy.learning_experiment_freeze', 'rule', 'active', 1,
               '{"frozen":true,"reason":"연말 동결"}'::jsonb, now() + interval '1 day')`,
    )

    const frozen = await call(
      'admin',
      'public.v1_evaluate_learning_proposal',
      `'${created.data.proposal.id}', 5, ${passMetrics()}, null, null`,
    )
    expect(frozen.ok).toBe(false)
    expect(frozen.code).toBe('EXPERIMENT_FROZEN')
    expect(frozen.data).toMatchObject({ reason: 'EXPERIMENT_FROZEN' })

    const row = await query<{ state: string }>(
      `select state from app_private.learning_proposals where id = '${created.data.proposal.id}'`,
    )
    expect(row[0].state).toBe('proposed')
  })

  it('refuses an executor proposal against an approved user directive', async () => {
    const directive = await proposeKnowledge('admin', {
      key: 'policy/never-auto-submit',
      truthState: 'user_directive',
      scope: 'user',
      body: '외부 폼은 확인 없이 제출하지 않는다.',
    })
    expect(directive.ok).toBe(true)

    const attempt = await call(
      'agent',
      'public.v1_submit_learning_proposal',
      `'directive', '지시 완화', '간단히 처리하자', 'low',
       '{"metric":"time","value":10}'::jsonb, '{"minSampleSize":3}'::jsonb,
       '{"min":1}'::jsonb, '{"max":1}'::jsonb, 'v1',
       '${directive.data.knowledge.id}'::uuid, '확인 없이 제출한다', null, null, null`,
    )
    expect(attempt.ok).toBe(false)
    expect(attempt.code).toBe('POLICY_PROTECTED')

    const adminAttempt = await call(
      'admin',
      'public.v1_submit_learning_proposal',
      `'directive', '지시 갱신', '관리자 승인 갱신', 'low',
       '{"metric":"time","value":10}'::jsonb, '{"minSampleSize":3}'::jsonb,
       '{"min":1}'::jsonb, '{"max":1}'::jsonb, 'v1',
       '${directive.data.knowledge.id}'::uuid, '확인 후 제출한다', null, null, null`,
    )
    expect(adminAttempt.ok).toBe(true)
    expect((adminAttempt.data as { proposal: { autoPromotable: boolean; riskClass: string } }).proposal).toMatchObject({
      autoPromotable: false,
      riskClass: 'user_goal',
    })
  })

  it('refuses self-review as the only promotion evidence', async () => {
    const created = await submitProposal('agent', { riskClass: 'low' })
    const self = await call(
      'agent',
      'public.v1_evaluate_learning_proposal',
      `'${created.data.proposal.id}', 5, ${passMetrics()}, null, null`,
    )
    expect(self.ok).toBe(false)
    expect(self.code).toBe('MANUAL_APPROVAL_REQUIRED')
    expect(self.data.selfReview).toBe(true)
  })

  it('rejects a proposal when the measured result regressed', async () => {
    const target = await seededKnowledge()
    const created = await submitProposal('admin', { targetKnowledgeId: target })

    const regressed = await call<{
      regressions: { name: string }[]
      proposal: { state: string; failureReason: string | null }
      restoredKnowledgeId: string | null
    }>(
      'admin',
      'public.v1_evaluate_learning_proposal',
      `'${created.data.proposal.id}', 5, ${passMetrics(0.2)}, '표본에서 악화', null`,
    )

    expect(regressed.ok).toBe(false)
    expect(regressed.code).toBe('REGRESSION')
    expect(regressed.data.proposal.state).toBe('rejected')
    expect(regressed.data.proposal.failureReason).toBe('표본에서 악화')
    expect(regressed.data.regressions[0].name).toBe('valid_notice_rate')
  })
})

describe('P5 performance evaluations', () => {
  const item = (key: string, score: number | null, measurement = 'measured') =>
    `{"key":"${key}","score":${score === null ? 'null' : score},"measurement":"${measurement}"}`

  function items(overrides: Record<string, string> = {}): string {
    const base: Record<string, string> = {
      accuracy: item('accuracy', 20),
      goal_contribution: item('goal_contribution', 18, 'estimated'),
      leverage: item('leverage', null, 'unmeasured'),
      success_rate: item('success_rate', 8),
      free_resource_efficiency: item('free_resource_efficiency', 9, 'estimated'),
      user_time_saved: item('user_time_saved', null, 'unmeasured'),
    }
    return `'[${Object.entries({ ...base, ...overrides }).map(([, value]) => value).join(',')}]'::jsonb`
  }

  async function record(actor: Actor, itemsJson = items(), subject?: string) {
    const agentId = subject ?? (await ACTOR_AGENT_ID())
    return call(
      actor,
      'public.v1_record_evaluation',
      `'${agentId}', '2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z', ${itemsJson}, 12,
       '["표본 12건"]'::jsonb, '주간 평가', null`,
    )
  }

  it('records six weighted items and excludes an unmeasured item from the total', async () => {
    const recorded = await record('admin')
    expect(recorded.ok).toBe(true)

    const evaluation = (recorded.data as {
      evaluation: {
        totalScore: number
        measuredWeight: number
        coverage: number
        items: { key: string; weight: number; score: number | null; measurement: string }[]
      }
    }).evaluation

    expect(evaluation.totalScore).toBe(55)
    expect(evaluation.measuredWeight).toBe(70)
    expect(evaluation.coverage).toBe(0.7)
    expect(evaluation.items.find((entry) => entry.key === 'leverage')).toMatchObject({
      weight: 20,
      score: null,
      measurement: 'unmeasured',
    })
  })

  it('refuses a score on an unmeasured item, a missing item and an over-weight score', async () => {
    const scored = await record('admin', items({ leverage: item('leverage', 0, 'unmeasured') }))
    expect(scored.ok).toBe(false)
    expect(scored.code).toBe('VALIDATION_ERROR')
    expect(String((scored.data as { reason?: string }).reason)).toBe('UNMEASURED_SCORE')

    const missing = await call(
      'admin',
      'public.v1_record_evaluation',
      `'${await ACTOR_AGENT_ID()}', '2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z',
       '[{"key":"accuracy","score":20,"measurement":"measured"}]'::jsonb, 3, '[]'::jsonb, null, null`,
    )
    expect(missing.ok).toBe(false)

    const over = await record('admin', items({ accuracy: item('accuracy', 30) }))
    expect(over.ok).toBe(false)
    expect(over.code).toBe('VALIDATION_ERROR')
  })

  it('lets only the owner record an evaluation and shows an agent only its own', async () => {
    const refused = await record('agent')
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('FORBIDDEN')

    await record('admin')

    const agentView = await call<{ count: number }>('agent', 'public.v1_list_evaluations')
    expect(agentView.data.count).toBe(1)

    const otherView = await call<{ count: number }>('agent2', 'public.v1_list_evaluations')
    expect(otherView.data.count).toBe(0)

    const adminView = await call<{ count: number; weights: Record<string, number> }>(
      'admin',
      'public.v1_list_evaluations',
    )
    expect(adminView.data.count).toBe(1)
    expect(adminView.data.weights.accuracy).toBe(25)
  })
})

describe('P5 app registration and lifecycle', () => {
  async function register(actor: Actor = 'admin', bindingOver: Record<string, unknown> = {}) {
    const agentId = await ACTOR_AGENT_ID()
    const binding = {
      agentId,
      lifecycle: 'candidate',
      mode: 'web_pull',
      priority: 20,
      capabilities: ['read_public'],
      scheduleEvidence: 'not_tested',
      ...bindingOver,
    }
    return call<{
      app: { id: string; name: string; handle: string; created: boolean }
      account: { id: string; name: string; created: boolean }
      binding: { id: string; lifecycle: string }
    }>(
      actor,
      'public.v1_register_app_binding',
      `'{"name":"새 앱","handle":"new-app","provider":"Example","url":"https://example.com",
          "freePolicyUrl":"https://example.com/free","freePolicyCheckedAt":"2026-12-11"}'::jsonb,
       '{"label":"계정 1","quotaGroup":"q9","resetRule":"daily"}'::jsonb,
       '${JSON.stringify(binding).replaceAll("'", "''")}'::jsonb,
       null`,
    )
  }

  it('registers a new app, account and candidate binding for an admin', async () => {
    const created = await register()
    expect(created.ok).toBe(true)
    expect(created.data.app.created).toBe(true)
    expect(created.data.account.created).toBe(true)
    expect(created.data.binding.lifecycle).toBe('candidate')

    const events = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events where event_type = 'app.registered'`,
    )
    expect(events[0].count).toBe(1)

    const registry = await query<{ count: number }>(
      `select count(*)::int as count from app_private.entities
        where kind in ('app', 'app_account', 'binding')`,
    )
    expect(registry[0].count).toBe(3)
  })

  it('refuses a non-admin, a duplicate binding and a direct active binding', async () => {
    const nonAdmin = await register('agent')
    expect(nonAdmin.ok).toBe(false)
    expect(nonAdmin.code).toBe('FORBIDDEN')

    await register()
    const duplicate = await register()
    expect(duplicate.ok).toBe(false)
    expect(duplicate.code).toBe('CONFLICT')
    expect(String((duplicate.data as { reason?: string }).reason)).toBe('BINDING_EXISTS')

    const active = await register('admin', { lifecycle: 'active' })
    expect(active.ok).toBe(false)
    expect(active.code).toBe('VALIDATION_ERROR')
  })

  it('walks candidate → probation → active and refuses candidate → active', async () => {
    const created = await register()
    const bindingId = created.data.binding.id

    await expect(
      call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'active', null, '건너뛰기'`),
    ).rejects.toMatchObject({ code: '23514' })

    const probation = await call<{ binding: { lifecycle: string } }>(
      'admin',
      'public.v1_update_binding_state',
      `'${bindingId}', 'probation', null, '수습 시작'`,
    )
    expect(probation.ok).toBe(true)
    expect(probation.data.binding.lifecycle).toBe('probation')

    const active = await call<{ binding: { lifecycle: string } }>(
      'admin',
      'public.v1_update_binding_state',
      `'${bindingId}', 'active', null, '수습 통과'`,
    )
    expect(active.ok).toBe(true)
    expect(active.data.binding.lifecycle).toBe('active')
  })

  it('revokes the connection on EOS, blocks claims and keeps the entity history', async () => {
    const created = await register()
    const bindingId = created.data.binding.id

    await call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'probation'`)
    await call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'active'`)

    const eos = await call<{ binding: { lifecycle: string; availability: string } }>(
      'admin',
      'public.v1_update_binding_state',
      `'${bindingId}', 'eos', null, '공식 종료 공지'`,
    )
    expect(eos.ok).toBe(true)
    expect(eos.data.binding.lifecycle).toBe('eos')
    expect(eos.data.binding.availability).toBe('blocked')

    const row = await query<{ meta: Record<string, unknown>; status: string }>(
      `select meta, status from app_private.entities where id = '${bindingId}'`,
    )
    expect(row[0].meta.authRevokedAt).toBeTruthy()
    expect(row[0].meta.eosAt).toBeTruthy()
    expect(row[0].status).toBe('active')

    const taskId = await createTask('EOS 이후 업무')
    const refused = await claimTask(taskId)
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('APP_UNAVAILABLE')

    const revive = await call('admin', 'public.v1_update_binding_state', `'${bindingId}', 'active', null, null, null, null, true`)
    expect(revive.ok).toBe(false)
    expect((revive.data as { reason?: string }).reason).toBe('BINDING_EOS_TERMINAL')
  })

  it('lists agents for the registration form', async () => {
    const listed = await call<{ count: number; agents: { id: string; name: string }[] }>(
      'admin',
      'public.v1_list_agents',
    )
    expect(listed.ok).toBe(true)
    expect(listed.data.count).toBe(3)
    expect(listed.data.agents.map((agent) => agent.name).sort()).toEqual(['Agent One', 'Agent Two', '이명박'])
  })
})

describe('P5 security boundary', () => {
  it('does not expose the P5 RPCs to anon', async () => {
    const calls: [string, string][] = [
      ['public.v1_search_knowledge', `null, null, null, false, 12, 0, 12288, null, null`],
      ['public.v1_propose_knowledge', `'workspace', 'k', 'body'`],
      ['public.v1_resolve_knowledge', `null, 'accept'`],
      ['public.v1_list_knowledge_versions', `'workspace', 'k'`],
      ['public.v1_list_knowledge_conflicts', `25`],
      ['public.v1_submit_learning_proposal', `'procedure', 't', 'r', 'low', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'v1'`],
      ['public.v1_evaluate_learning_proposal', `null, 1, '[]'::jsonb`],
      ['public.v1_rollback_learning_proposal', `null, 'r'`],
      ['public.v1_list_learning_proposals', `null`],
      ['public.v1_record_evaluation', `null, null, null, '[]'::jsonb`],
      ['public.v1_list_evaluations', `null`],
      ['public.v1_register_app_binding', `'{}'::jsonb, '{}'::jsonb, '{}'::jsonb`],
      ['public.v1_list_agents', `50`],
    ]

    for (const [fn, args] of calls) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('keeps the P5 helpers unreachable for authenticated', async () => {
    await expect(
      asAgent(() => query(`select app_private.knowledge_scope_rank('user')`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query(`select * from app_private.learning_proposals`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query(`select * from app_private.evaluations`)),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAgent(() => query(`select app_private.learning_freeze_state()`)),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('requires a linked entity for every P5 RPC', async () => {
    const unlinked = await as('authenticated', UNLINKED_UID, () =>
      rpc<Envelope>('public.v1_search_knowledge'),
    )
    expect(unlinked.ok).toBe(false)
    expect(unlinked.code).toBe('UNAUTHENTICATED')

    const proposed = await as('authenticated', UNLINKED_UID, () =>
      rpc<Envelope>('public.v1_propose_knowledge', `'workspace', 'k', 'body'`),
    )
    expect(proposed.ok).toBe(false)
    expect(proposed.code).toBe('UNAUTHENTICATED')
  })
})

// ---------------------------------------------------------------------------
// P6 — admin operations centre, alerting, briefing, workspaces and goals
// INTEGRATION on the same PGlite engine (never REAL-APP). The fixtures below are
// local to this block so the P1–P5 helpers keep their contracts.
// ---------------------------------------------------------------------------
async function p6Task(options: {
  title: string
  status?: string
  kind?: string
  priority?: number
  createdAt?: string
  finishedAt?: string
  dueAt?: string
  dependsOn?: string[]
  failureCode?: string | null
  verificationLevel?: number
  risk?: string
  claimedByAgent?: boolean
  lockedUntil?: string
  approvalRequestedAt?: string
}): Promise<string> {
  const status = options.status ?? 'open'
  const claimed = status === 'claimed'
  const depends = options.dependsOn?.length
    ? `array[${options.dependsOn.map((id) => `'${id}'::uuid`).join(',')}]`
    : `'{}'::uuid[]`
  const approvalRequested = options.approvalRequestedAt ?? ''

  const rows = await query<{ id: string }>(
    `insert into app_private.tasks
       (title, kind, status, priority, created_at, finished_at, due_at, depends_on,
        failure_code, failure_reported_at, verification_level, risk,
        claimed_by, locked_until, approval_requested_at, approval_expires_at,
        approval_payload_hash)
     values (
       '${options.title}',
       '${options.kind ?? 'EXECUTE'}',
       '${status}',
       ${options.priority ?? 50},
       coalesce(nullif('${options.createdAt ?? ''}', '')::timestamptz, now()),
       nullif('${options.finishedAt ?? ''}', '')::timestamptz,
       nullif('${options.dueAt ?? ''}', '')::timestamptz,
       ${depends},
       ${options.failureCode ? `'${options.failureCode}'` : 'null'},
       case when '${options.failureCode ?? ''}' = '' then null else now() end,
       ${options.verificationLevel ?? 0},
       '${options.risk ?? 'LOW'}',
       ${claimed ? `(select id from app_private.entities where auth_user_id = '${AGENT_UID}')` : 'null'},
       nullif('${options.lockedUntil ?? ''}', '')::timestamptz,
       nullif('${approvalRequested}', '')::timestamptz,
       case when '${approvalRequested}' = '' then null else now() + interval '1 day' end,
       case when '${approvalRequested}' = '' then null else 'abcdef0123456789abcdef0123456789' end
     )
     returning id`,
  )
  return rows[0].id
}

async function p6Binding(options: {
  name: string
  lifecycle?: string
  availability?: string
  observedAt?: string
  agentUid?: string | null
}): Promise<string> {
  const agent = options.agentUid === null
    ? 'null'
    : `(select id from app_private.entities where auth_user_id = '${options.agentUid ?? AGENT_UID}')`
  const app = await query<{ id: string }>(
    `insert into app_private.entities (kind, name) values ('app', '${options.name} 앱') returning id`,
  )
  const account = await query<{ id: string }>(
    `insert into app_private.entities (kind, name, app_id)
     values ('app_account', '${options.name} 계정', '${app[0].id}') returning id`,
  )
  const rows = await query<{ id: string }>(
    `insert into app_private.entities
       (kind, name, lifecycle, availability, availability_observed_at, agent_id, app_id, app_account_id)
     values (
       'binding', '${options.name}', '${options.lifecycle ?? 'active'}',
       '${options.availability ?? 'unknown'}',
       nullif('${options.observedAt ?? ''}', '')::timestamptz,
       ${agent}, '${app[0].id}', '${account[0].id}'
     )
     returning id`,
  )
  return rows[0].id
}

async function p6Workspace(slug = 'ops-room'): Promise<string> {
  const created = await call<{ workspace: { id: string } }>(
    'admin',
    'public.v1_create_workspace',
    `'운영 워크스페이스', '${slug}', '설명'`,
  )
  expect(created.ok).toBe(true)
  return created.data.workspace.id
}

// ---------------------------------------------------------------------------
// Reports (§12.1 /reports)
// ---------------------------------------------------------------------------
describe('P6 reports', () => {
  async function insertReport(options: {
    summary: string
    kind?: string
    status?: string
    created?: string
    taskId?: string | null
  }): Promise<string> {
    const rows = await query<{ id: string }>(
      `insert into app_private.reports
         (task_id, author_entity_id, kind, status, summary, body, evidence, metadata, created_at)
       values (
         ${options.taskId ? `'${options.taskId}'` : 'null'},
         (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
         '${options.kind ?? 'result'}',
         '${options.status ?? 'submitted'}',
         '${options.summary}',
         '{"text":"근거 본문 전체"}'::jsonb,
         '[{"source_url":"https://example.org/a","source_title":"공식 공고","source_type":"official","observed_at":"2026-12-11T06:00:00Z","status":"observed"}]'::jsonb,
         '{"verdict":"pass"}'::jsonb,
         coalesce(nullif('${options.created ?? ''}', '')::timestamptz, now())
       )
       returning id`,
    )
    return rows[0].id
  }

  it('filters by kind, period and task, paginates and returns the full body only on detail', async () => {
    const taskId = await p6Task({ title: '보고 업무' })
    const first = await insertReport({ summary: '어제 결과', taskId, created: '2026-12-09T12:00:00Z' })
    await insertReport({ summary: '오늘 검증', kind: 'verification', created: '2026-12-11T12:00:00Z' })
    await insertReport({ summary: '오늘 결과', created: '2026-12-11T13:00:00Z' })

    const all = await call<{
      reports: { summary: string; bodyPreview: string; sources: { url: string }[]; evidenceCount: number }[]
      total: number
      count: number
      nextOffset: number | null
    }>('admin', 'public.v1_list_reports')
    expect(all.ok).toBe(true)
    expect(all.data.total).toBe(3)
    expect(all.data.count).toBe(3)
    expect(all.data.reports[0].summary).toBe('오늘 결과')
    expect(all.data.reports[0].bodyPreview).toContain('근거 본문')
    expect(all.data.reports[0].sources[0].url).toBe('https://example.org/a')
    expect(all.data.reports[0].evidenceCount).toBe(1)

    const page = await call<{ total: number; count: number; nextOffset: number | null }>(
      'admin',
      'public.v1_list_reports',
      `null, null, null, null, null, null, null, 1, 1`,
    )
    expect(page.data.total).toBe(3)
    expect(page.data.count).toBe(1)
    expect(page.data.nextOffset).toBe(2)

    const period = await call<{ reports: { summary: string }[] }>(
      'admin',
      'public.v1_list_reports',
      `null, null, null, null, '2026-12-09T00:00:00Z', '2026-12-10T00:00:00Z'`,
    )
    expect(period.data.reports.map((r) => r.summary)).toEqual(['어제 결과'])

    const byTask = await call<{ total: number }>('admin', 'public.v1_list_reports', `null, null, '${taskId}'`)
    expect(byTask.data.total).toBe(1)

    const detail = await call<{
      report: { summary: string; body: { text: string }; evidence: unknown[] }
      taskDetail: { verificationLevelLabel: string } | null
      revisions: unknown[]
      answers: unknown
    }>('admin', 'public.v1_get_report', `'${first}'`)
    expect(detail.ok).toBe(true)
    expect(detail.data.report.body.text).toBe('근거 본문 전체')
    expect(detail.data.report.evidence).toHaveLength(1)
    expect(detail.data.taskDetail?.verificationLevelLabel).toBe('형식 검사')

    const missing = await call('admin', 'public.v1_get_report', `gen_random_uuid()`)
    expect(missing.code).toBe('NOT_FOUND')
  })

  it('refuses a non-admin and invalid filters', async () => {
    // A15: agent 역할은 이제 읽을 수 있다. 읽기를 허용하지 않는 역할(viewer)이 거절된다.
    const viewer = await call('viewer', 'public.v1_list_reports')
    expect(viewer.code).toBe('FORBIDDEN')
    const agent = await call('agent', 'public.v1_list_reports')
    expect(agent.ok, JSON.stringify(agent)).toBe(true)

    const badKind = await call('admin', 'public.v1_list_reports', `'unknown'`)
    expect(badKind.code).toBe('VALIDATION_ERROR')

    const badPeriod = await call(
      'admin',
      'public.v1_list_reports',
      `null, null, null, null, '2026-12-11T00:00:00Z', '2026-12-10T00:00:00Z'`,
    )
    expect(badPeriod.code).toBe('VALIDATION_ERROR')

    const longQuery = await call(
      'admin',
      'public.v1_list_reports',
      `null, null, null, null, null, null, '${'a'.repeat(101)}'`,
    )
    expect(longQuery.code).toBe('VALIDATION_ERROR')
  })
})

// ---------------------------------------------------------------------------
// Notifications and quiet hours (§12.3, T27)
// ---------------------------------------------------------------------------
describe('P6 notifications', () => {
  interface NotificationItem {
    id: string
    fingerprint: string
    severity: string
    category: string
    state: string
    occurrenceCount: number
    lastSeenAt: string
    ackedAt: string | null
    reopened: boolean
    stillActive: boolean
    requiresAck: boolean
    snoozed: boolean
  }

  interface NotificationData {
    notifications: NotificationItem[]
    counts: { total: number; unread: number; bySeverity: Record<string, number> }
    groups: { category: string; count: number }[]
    quiet: {
      start: string
      end: string
      timezone: string
      inQuietHours: boolean
      suppressedCount: number
      note: string
    }
    settings: { quietStart: string; quietEnd: string; version: number }
    delivery: { webCenter: { state: string }; email: { state: string }; push: { state: string } }
  }

  it('derives alerts from conditions, classifies importance and suppresses a repeated observation', async () => {
    await p6Task({
      title: '승인할 업무',
      status: 'waiting_approval',
      risk: 'HIGH',
      verificationLevel: 4,
      approvalRequestedAt: '2026-12-11T08:00:00Z',
    })
    await p6Task({
      title: '실패한 업무',
      status: 'failed',
      failureCode: 'TRANSIENT_NETWORK',
      finishedAt: '2026-12-11T09:00:00Z',
    })
    await p6Task({ title: '오래 대기', status: 'open', createdAt: '2026-12-09T00:00:00Z' })
    await p6Binding({ name: '한도 소진 앱', availability: 'quota_exhausted_confirmed', observedAt: '2026-12-11T09:00:00Z' })

    const first = await call<NotificationData>('admin', 'public.v1_list_notifications')
    expect(first.ok).toBe(true)
    const byFingerprint = new Map(first.data.notifications.map((n) => [n.fingerprint, n]))

    const approval = [...byFingerprint.values()].find((n) => n.category === 'approval')!
    expect(approval).toMatchObject({ severity: 'critical', requiresAck: true, state: 'unread' })

    const failure = [...byFingerprint.values()].find((n) => n.category === 'failure')
    expect(failure).toMatchObject({ severity: 'important', requiresAck: true })

    const backlog = [...byFingerprint.values()].find((n) => n.category === 'queue')
    expect(backlog).toMatchObject({ severity: 'trend' })

    const quota = [...byFingerprint.values()].find((n) => n.category === 'quota')
    expect(quota).toMatchObject({ severity: 'important' })

    expect(first.data.counts.bySeverity.critical).toBe(1)
    expect(first.data.counts.bySeverity.important).toBe(2)
    expect(first.data.groups.map((g) => g.category)).toContain('approval')
    expect(first.data.delivery.email.state).toBe('not_connected')
    expect(first.data.delivery.push.state).toBe('not_connected')

    // A second read inside the cooldown is the same occurrence, not a new one.
    const second = await call<NotificationData>('admin', 'public.v1_list_notifications')
    expect(second.data.counts.total).toBe(first.data.counts.total)
    const same = second.data.notifications.find((n) => n.fingerprint === approval.fingerprint)
    expect(same?.id).toBe(approval.id)
    expect(same?.occurrenceCount).toBe(1)
    expect(same?.lastSeenAt).toBe(approval.lastSeenAt)

    // A condition that clears is shown as no longer active, not deleted.
    await query(`delete from app_private.tasks where title = '오래 대기'`)
    const third = await call<NotificationData>('admin', 'public.v1_list_notifications')
    expect(third.data.notifications.find((n) => n.category === 'queue')?.stillActive).toBe(false)
  })

  it('acknowledges an alert, records the audit event and reopens only on a new occurrence', async () => {
    await p6Task({
      title: '승인할 업무',
      status: 'waiting_approval',
      approvalRequestedAt: '2026-12-11T08:00:00Z',
    })
    const listed = await call<NotificationData>('admin', 'public.v1_list_notifications')
    const alert = listed.data.notifications.find((n) => n.category === 'approval')!

    const acked = await call<{ notification: { state: string; ackedAt: string } }>(
      'admin',
      'public.v1_ack_notification',
      `'${alert.id}', 'ack', null, '확인함'`,
    )
    expect(acked.ok).toBe(true)
    expect(acked.data.notification.state).toBe('acknowledged')
    expect(acked.data.notification.ackedAt).not.toBeNull()

    const again = await call<NotificationData>('admin', 'public.v1_list_notifications')
    const afterAck = again.data.notifications.find((n) => n.id === alert.id)!
    expect(afterAck.state).toBe('acknowledged')
    expect(afterAck.reopened).toBe(false)

    const events = await call<{ events: { eventType: string }[] }>(
      'admin',
      'public.v1_list_events',
      `'notification.acknowledged'`,
    )
    expect(events.data.events).toHaveLength(1)

    const unacked = await call<{ notification: { state: string } }>(
      'admin',
      'public.v1_ack_notification',
      `'${alert.id}', 'unack'`,
    )
    expect(unacked.data.notification.state).toBe('unread')

    const snoozed = await call<{ notification: { snoozedUntil: string | null } }>(
      'admin',
      'public.v1_ack_notification',
      `'${alert.id}', 'snooze', 30`,
    )
    expect(snoozed.data.notification.snoozedUntil).not.toBeNull()

    const dismissed = await call<{ notification: { state: string } }>(
      'admin',
      'public.v1_ack_notification',
      `'${alert.id}', 'dismiss'`,
    )
    expect(dismissed.data.notification.state).toBe('dismissed')

    const missing = await call('admin', 'public.v1_ack_notification', `gen_random_uuid(), 'ack'`)
    expect(missing.code).toBe('NOT_FOUND')

    const finalList = await call<NotificationData>('admin', 'public.v1_list_notifications')
    expect(finalList.data.notifications.find((n) => n.id === alert.id)?.state).toBe('dismissed')
  })

  it('stores and validates the quiet window (default 22–07 KST) and refuses an unconnected channel', async () => {
    const initial = await call<NotificationData>('admin', 'public.v1_list_notifications')
    expect(initial.data.quiet.start).toBe('22:00')
    expect(initial.data.quiet.end).toBe('07:00')
    expect(initial.data.quiet.timezone).toBe('Asia/Seoul')
    expect(initial.data.quiet.note).toContain('외부 전송은 연결되어 있지 않습니다')

    const updated = await call<{ notifications: { quietStart: string; quietEnd: string; version: number } }>(
      'admin',
      'public.v1_set_notification_preferences',
      `'23:00', '06:30', 'Asia/Seoul', true, '{"web":true,"email":false,"push":false}'::jsonb`,
    )
    expect(updated.ok).toBe(true)
    expect(updated.data.notifications).toMatchObject({ quietStart: '23:00', quietEnd: '06:30', version: 2 })

    const equal = await call('admin', 'public.v1_set_notification_preferences', `'22:00', '22:00'`)
    expect(equal.code).toBe('VALIDATION_ERROR')

    const badZone = await call('admin', 'public.v1_set_notification_preferences', `null, null, 'Mars/Olympus'`)
    expect(badZone.code).toBe('VALIDATION_ERROR')

    const emailOn = await call(
      'admin',
      'public.v1_set_notification_preferences',
      `null, null, null, null, '{"web":true,"email":true,"push":false}'::jsonb`,
    )
    expect(emailOn.code).toBe('CHANNEL_NOT_CONNECTED')

    const badKey = await call(
      'admin',
      'public.v1_set_notification_preferences',
      `null, null, null, null, '{"sms":true}'::jsonb`,
    )
    expect(badKey.code).toBe('VALIDATION_ERROR')

    const agentAttempt = await call('agent', 'public.v1_set_notification_preferences', `'20:00', '08:00'`)
    expect(agentAttempt.code).toBe('FORBIDDEN')
  })

  it('keeps critical alerts visible and counts quiet-hour suppression only for low severities', async () => {
    await p6Task({
      title: '승인할 업무',
      status: 'waiting_approval',
      risk: 'HIGH',
      approvalRequestedAt: '2026-12-11T08:00:00Z',
    })
    await p6Task({ title: '오래 대기', status: 'open', createdAt: '2026-12-09T00:00:00Z' })

    await call(
      'admin',
      'public.v1_set_notification_preferences',
      `'00:00', '23:59', 'Asia/Seoul', true`,
    )

    const listed = await call<NotificationData>('admin', 'public.v1_list_notifications')
    expect(listed.data.quiet.inQuietHours).toBe(true)
    expect(listed.data.quiet.suppressedCount).toBeGreaterThanOrEqual(1)
    expect(listed.data.counts.bySeverity.critical).toBeGreaterThanOrEqual(1)

    const agentView = await call('agent', 'public.v1_list_notifications')
    expect(agentView.code).toBe('FORBIDDEN')
  })
})

// ---------------------------------------------------------------------------
// Operations summary (§10.3, T27)
// ---------------------------------------------------------------------------
describe('P6 operations summary', () => {
  interface OpsData {
    observedAt: string
    tasks: {
      readyBacklog: number
      oldestReadyAgeSeconds: number | null
      queue: {
        open: number
        waitingDependency: number
        waitingApproval: number
        claimed: number
        blocked: number
        staleLeases: number
        activeLeases: number
      }
    }
    leasing: { claims7d: number; leaseExpired7d: number; timeoutRate: number | null }
    completion: { measured: boolean; rate: number | null; done7d: number; failed7d: number }
    retries: { tasksRetried7d: number; retryCount7d: number }
    approvals: { waiting: number; oldestWaitingSeconds: number | null }
    effects: { effectUnknownTasks: number; preparedEffects: number }
    connections: { verified: number; totalBindings: number }
    events: { last24h: number; errorsLast24h: number; bySeverity: Record<string, number> }
    freeResources: {
      db: {
        observed: boolean
        observedBytes: number | null
        limitBytes: number
        ratio: number | null
        band: string
        thresholds: Record<string, number>
      }
      providerQuota: { state: string; note: string }
    }
    incidents: { type: string; severity: string }[]
    unobservable: string[]
  }

  it('computes the queue, lease, completion, approval, effect and connection metrics from rows', async () => {
    await p6Task({
      title: '완료 업무',
      status: 'done',
      finishedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
    })
    await p6Task({
      title: '실패 업무',
      status: 'failed',
      failureCode: 'TRANSIENT_NETWORK',
      finishedAt: new Date(Date.now() - 86400000).toISOString(),
    })
    await p6Task({ title: '준비 업무', status: 'open' })
    const waiting = await p6Task({ title: '선행 대기', status: 'waiting_dependency' })
    await p6Task({ title: '의존 업무', status: 'open', dependsOn: [waiting] })
    await p6Task({
      title: '승인 업무',
      status: 'waiting_approval',
      approvalRequestedAt: new Date(Date.now() - 3600000).toISOString(),
    })
    await p6Task({
      title: '만료 임대',
      status: 'claimed',
      lockedUntil: new Date(Date.now() - 3600000).toISOString(),
    })
    await p6Task({
      title: '효과 미확인',
      status: 'failed',
      failureCode: 'EXTERNAL_EFFECT_UNKNOWN',
      finishedAt: new Date().toISOString(),
    })
    await p6Binding({
      name: '가용 앱',
      availability: 'available_observed',
      observedAt: new Date().toISOString(),
    })
    await p6Binding({ name: '구 앱', lifecycle: 'eos' })
    await p6Binding({ name: '오래된 관측', availability: 'available_observed', observedAt: '2026-11-01T00:00:00Z' })

    await query(`
      insert into app_private.events (event_type, severity, payload) values
        ('task_claimed', 'info', '{}'::jsonb),
        ('task_claimed', 'info', '{}'::jsonb),
        ('task_claimed', 'info', '{}'::jsonb),
        ('task_claimed', 'info', '{}'::jsonb),
        ('lease_expired', 'warning', '{}'::jsonb),
        ('approval_granted', 'info', '{}'::jsonb)
    `)

    const summary = await call<OpsData>('admin', 'public.v1_get_ops_summary')
    expect(summary.ok).toBe(true)
    expect(summary.data.tasks.readyBacklog).toBe(1)
    expect(summary.data.tasks.oldestReadyAgeSeconds).not.toBeNull()
    expect(summary.data.tasks.queue.open).toBe(2)
    expect(summary.data.tasks.queue.waitingDependency).toBe(1)
    expect(summary.data.tasks.queue.waitingApproval).toBe(1)
    expect(summary.data.tasks.queue.staleLeases).toBe(1)
    expect(summary.data.leasing.claims7d).toBe(4)
    expect(summary.data.leasing.leaseExpired7d).toBe(1)
    expect(summary.data.leasing.timeoutRate).toBeCloseTo(0.25, 4)
    expect(summary.data.completion.measured).toBe(true)
    expect(summary.data.completion.rate).toBeCloseTo(1 / 3, 4)
    expect(summary.data.completion.done7d).toBe(1)
    expect(summary.data.completion.failed7d).toBe(2)
    expect(summary.data.approvals.waiting).toBe(1)
    expect(summary.data.approvals.oldestWaitingSeconds).toBeGreaterThan(0)
    expect(summary.data.effects.effectUnknownTasks).toBe(1)
    expect(summary.data.connections.verified).toBe(1)
    expect(summary.data.connections.totalBindings).toBe(2)
    expect(summary.data.events.last24h).toBe(6)
    expect(summary.data.events.errorsLast24h).toBe(1)
    expect(summary.data.events.bySeverity.warning).toBe(1)
    expect(summary.data.freeResources.db.limitBytes).toBe(524288000)
    expect(summary.data.freeResources.db.thresholds.protect).toBe(0.9)
    expect(summary.data.freeResources.providerQuota.state).toBe('unconfirmed')
    expect(summary.data.freeResources.providerQuota.note).toContain('Supabase 대시보드')
    expect(summary.data.incidents.map((i) => i.type)).toEqual(
      expect.arrayContaining(['effect_unknown', 'stale_lease', 'failed_task']),
    )
    expect(summary.data.unobservable.length).toBeGreaterThan(0)
  })

  it('leaves a rate empty when there is no denominator and refuses a non-admin', async () => {
    await p6Task({ title: '준비만', status: 'open' })

    const summary = await call<OpsData>('admin', 'public.v1_get_ops_summary')
    expect(summary.data.leasing.timeoutRate).toBeNull()
    expect(summary.data.leasing.claims7d).toBe(0)
    expect(summary.data.completion.measured).toBe(false)
    expect(summary.data.completion.rate).toBeNull()
    expect(summary.data.approvals.oldestWaitingSeconds).toBeNull()

    const agent = await call('agent', 'public.v1_get_ops_summary')
    expect(agent.code).toBe('FORBIDDEN')
  })
})

// ---------------------------------------------------------------------------
// Daily briefing (§12.3)
// ---------------------------------------------------------------------------
describe('P6 daily briefing', () => {
  interface BriefingData {
    forDate: string
    window: { start: string; end: string; timezone: string }
    facts: {
      counts: Record<string, number>
      completed: { id: string; title: string }[]
      failures: { id: string; title: string }[]
      unfinished: { id: string; title: string }[]
      todayPlan: { id: string; title: string }[]
      freeResource: { limitBytes: number; band: string }
    }
    observation: {
      source: string
      aiGenerated: boolean
      aiSummaryAvailable: boolean
      observationDelaySeconds: number | null
      note: string
    }
  }

  it('reports yesterday as SQL facts, never as an AI-written summary', async () => {
    const yesterday = await query<{ iso: string }>(
      `select ((((now() at time zone 'Asia/Seoul')::date - 1)::timestamp + time '10:00')
               at time zone 'Asia/Seoul')::text as iso`,
    )
    await p6Task({ title: '어제 완료', status: 'done', finishedAt: yesterday[0].iso })
    await p6Task({
      title: '어제 실패',
      status: 'failed',
      failureCode: 'NO_CONTACT',
      finishedAt: yesterday[0].iso,
    })
    await p6Task({ title: '미완료', status: 'open', createdAt: '2026-12-10T12:00:00Z' })
    const todayDue = await query<{ iso: string }>(
      `select (((now() at time zone 'Asia/Seoul')::date::timestamp + time '18:00')
               at time zone 'Asia/Seoul')::text as iso`,
    )
    await p6Task({ title: '오늘 마감', status: 'open', dueAt: todayDue[0].iso })
    await p6Task({ title: '승인 대기', status: 'waiting_approval', approvalRequestedAt: '2026-12-11T08:00:00Z' })
    await call('admin', 'public.v1_list_notifications')

    const briefing = await call<BriefingData>('admin', 'public.v1_briefing')
    expect(briefing.ok).toBe(true)
    expect(briefing.data.window.timezone).toBe('Asia/Seoul')
    expect(briefing.data.facts.counts.completed).toBe(1)
    expect(briefing.data.facts.counts.failures).toBe(1)
    expect(briefing.data.facts.counts.approvalsWaiting).toBe(1)
    expect(briefing.data.facts.completed[0].title).toBe('어제 완료')
    expect(briefing.data.facts.failures[0].title).toBe('어제 실패')
    expect(briefing.data.facts.unfinished.some((t) => t.title === '미완료')).toBe(true)
    expect(briefing.data.facts.todayPlan.some((t) => t.title === '오늘 마감')).toBe(true)
    expect(briefing.data.facts.freeResource.limitBytes).toBe(524288000)
    expect(briefing.data.observation).toMatchObject({
      source: 'sql_facts',
      aiGenerated: false,
      aiSummaryAvailable: false,
    })
    expect(briefing.data.observation.note).toContain('AI가 작성한 요약이 아닙니다')

    const agent = await call('agent', 'public.v1_briefing')
    expect(agent.code).toBe('FORBIDDEN')
  })
})

// ---------------------------------------------------------------------------
// Workspaces, projects and goals (§12.1 /workspaces · /goals)
// ---------------------------------------------------------------------------
describe('P6 workspaces and goals', () => {
  interface GoalData {
    id: string
    name: string
    workspaceName: string
    baseline: number
    target: number
    direction: string
    measurementCount: number
    latestMeasurement: { value: number } | null
    progress: { measured: boolean; percent: number | null; ratio: number | null; status: string; note: string }
  }

  it('creates a workspace and project, refuses duplicates and invalid input', async () => {
    const created = await call<{ workspace: { id: string; name: string; handle: string } }>(
      'admin',
      'public.v1_create_workspace',
      `'생활 운영', 'life-admin', '생활 업무'`,
    )
    expect(created.ok).toBe(true)
    expect(created.data.workspace).toMatchObject({ name: '생활 운영', handle: 'life-admin' })

    const auto = await call<{ workspace: { handle: string } }>('admin', 'public.v1_create_workspace', `'자동 식별자'`)
    expect(auto.data.workspace.handle).toMatch(/^ws-[a-z0-9]{10}$/)

    const duplicate = await call('admin', 'public.v1_create_workspace', `'중복', 'life-admin'`)
    expect(duplicate.code).toBe('CONFLICT')

    const badSlug = await call('admin', 'public.v1_create_workspace', `'한글 식별자', '한글'`)
    expect(badSlug.code).toBe('VALIDATION_ERROR')

    const empty = await call('admin', 'public.v1_create_workspace', `'   '`)
    expect(empty.code).toBe('VALIDATION_ERROR')

    const agent = await call('agent', 'public.v1_create_workspace', `'에이전트', 'agent-ws'`)
    expect(agent.code).toBe('FORBIDDEN')

    const workspaceId = created.data.workspace.id
    const project = await call<{ project: { id: string; workspaceId: string; workspaceName: string } }>(
      'admin',
      'public.v1_create_project',
      `'${workspaceId}', '수원 생활', '동네 혜택'`,
    )
    expect(project.ok).toBe(true)
    expect(project.data.project.workspaceName).toBe('생활 운영')

    const wrongParent = await call('admin', 'public.v1_create_project', `gen_random_uuid(), '없는 곳'`)
    expect(wrongParent.code).toBe('VALIDATION_ERROR')

    const listed = await call<{
      workspaces: { id: string; projectCount: number; goalCount: number }[]
      projects: { name: string; workspaceName: string }[]
      goals: GoalData[]
      counts: Record<string, number>
    }>('admin', 'public.v1_list_workspaces_goals')
    expect(listed.data.counts.workspaces).toBe(2)
    expect(listed.data.projects[0].workspaceName).toBe('생활 운영')
    expect(listed.data.workspaces.find((w) => w.id === workspaceId)?.projectCount).toBe(1)

    const agentList = await call('agent', 'public.v1_list_workspaces_goals')
    expect(agentList.code).toBe('FORBIDDEN')
  })

  it('creates a goal with a baseline and target and shows it as unmeasured before any measurement', async () => {
    const workspaceId = await p6Workspace()

    const goal = await call<{ goal: GoalData }>(
      'admin',
      'public.v1_create_goal',
      `'${workspaceId}', '주간 보고 자동화', '설명', '자동 보고 건수', 2, 10, '건', 'increase',
       null, null, null, '[{"source":"baseline"}]'::jsonb`,
    )
    expect(goal.ok).toBe(true)
    expect(goal.data.goal).toMatchObject({
      name: '주간 보고 자동화',
      baseline: 2,
      target: 10,
      direction: 'increase',
      measurementCount: 0,
      latestMeasurement: null,
    })
    expect(goal.data.goal.progress.measured).toBe(false)
    expect(goal.data.goal.progress.percent).toBeNull()
    expect(goal.data.goal.progress.status).toBe('unmeasured')

    const sameValue = await call(
      'admin',
      'public.v1_create_goal',
      `'${workspaceId}', '잘못된 목표', null, 'k', 5, 5`,
    )
    expect(sameValue.code).toBe('VALIDATION_ERROR')

    const missingBaseline = await call('admin', 'public.v1_create_goal', `'${workspaceId}', '기준선 없음', null, 'k'`)
    expect(missingBaseline.code).toBe('VALIDATION_ERROR')

    const badDirection = await call(
      'admin',
      'public.v1_create_goal',
      `'${workspaceId}', '방향', null, 'k', 1, 2, null, 'sideways'`,
    )
    expect(badDirection.code).toBe('VALIDATION_ERROR')

    const halfPeriod = await call(
      'admin',
      'public.v1_create_goal',
      `'${workspaceId}', '반쪽 기간', null, 'k', 1, 2, null, 'increase', '2026-12-01'`,
    )
    expect(halfPeriod.code).toBe('VALIDATION_ERROR')

    const agent = await call(
      'agent',
      'public.v1_create_goal',
      `'${workspaceId}', '에이전트 목표', null, 'k', 1, 2`,
    )
    expect(agent.code).toBe('FORBIDDEN')
  })

  it('records a measurement and computes progress for both directions', async () => {
    const workspaceId = await p6Workspace()
    const increase = await call<{ goal: GoalData }>(
      'admin',
      'public.v1_create_goal',
      `'${workspaceId}', '늘리는 목표', null, 'k', 100, 200`,
    )
    const increaseId = increase.data.goal.id

    const measured = await call<{ measurement: { value: number }; goal: GoalData }>(
      'admin',
      'public.v1_record_goal_measurement',
      `'${increaseId}', 150, null, '[{"source":"report-1"}]'::jsonb, '중간 측정'`,
    )
    expect(measured.ok).toBe(true)
    expect(measured.data.measurement.value).toBe(150)
    expect(measured.data.goal.progress).toMatchObject({
      measured: true,
      ratio: 0.5,
      percent: 50,
      status: 'on_track',
    })
    expect(measured.data.goal.measurementCount).toBe(1)

    const decrease = await call<{ goal: GoalData }>(
      'admin',
      'public.v1_create_goal',
      `'${workspaceId}', '줄이는 목표', null, 'k', 100, 0, null, 'decrease'`,
    )
    const reduced = await call<{ goal: GoalData }>(
      'admin',
      'public.v1_record_goal_measurement',
      `'${decrease.data.goal.id}', 25`,
    )
    expect(reduced.data.goal.progress).toMatchObject({ measured: true, ratio: 0.75, percent: 75 })

    const achieved = await call<{ goal: GoalData }>(
      'admin',
      'public.v1_record_goal_measurement',
      `'${increaseId}', 240`,
    )
    expect(achieved.data.goal.progress.percent).toBe(100)
    expect(achieved.data.goal.progress.status).toBe('achieved')
    expect(achieved.data.goal.measurementCount).toBe(2)
    expect(achieved.data.goal.latestMeasurement?.value).toBe(240)

    const future = await call(
      'admin',
      'public.v1_record_goal_measurement',
      `'${increaseId}', 1, now() + interval '3 days'`,
    )
    expect(future.code).toBe('VALIDATION_ERROR')

    const none = await call('admin', 'public.v1_record_goal_measurement', `'${increaseId}', null`)
    expect(none.code).toBe('VALIDATION_ERROR')

    const agent = await call('agent', 'public.v1_record_goal_measurement', `'${increaseId}', 10`)
    expect(agent.code).toBe('FORBIDDEN')

    const notGoal = await call('admin', 'public.v1_record_goal_measurement', `gen_random_uuid(), 10`)
    expect(notGoal.code).toBe('VALIDATION_ERROR')
  })
})

// ---------------------------------------------------------------------------
// Admin lists: tasks, threads, agents, settings, events (§12.1)
// ---------------------------------------------------------------------------
describe('P6 admin lists', () => {
  it('joins meeting seats to claimed and assigned work using the deployed RPC field names', async () => {
    const claimId = await createTask('회의실 선점 업무')
    expect((await claimTask(claimId)).ok).toBe(true)
    const assignedId = await createTask('회의실 다음 업무')
    const nextAgent = await entityIdFor(AGENT2_UID)
    await db.query('update app_private.tasks set assigned_to = $1 where id = $2', [nextAgent, assignedId])
    await createBinding({ agentUid: AGENT2_UID, appName: '키링', lifecycle: 'active' })

    const roster = await call<AgentListData>('admin', 'public.v1_list_agents', '100')
    const claims = await call<AdminTaskListData>('admin', 'public.v1_list_tasks', "'claimed'")
    const assignments = await call<AdminTaskListData>('admin', 'public.v1_list_tasks', "'open'")
    const bindings = await call<BindingListData>('admin', 'public.v1_list_bindings', 'null, null, 100')
    const seats = seatAgents(roster.data.agents, [...claims.data.tasks, ...assignments.data.tasks], Date.now(), appsByAgent(bindings.data.bindings))
    expect(seats.find(({ agent }) => agent.id === nextAgent)?.apps).toEqual(['keyring'])

    expect(seats.find(({ agent }) => agent.handle === 'agent1')?.tasks).toMatchObject([
      { activity: '선점 중', task: { id: claimId, title: '회의실 선점 업무' } },
    ])
    expect(seats.find(({ agent }) => agent.id === nextAgent)?.tasks).toMatchObject([
      { activity: '배정 대기', task: { id: assignedId, title: '회의실 다음 업무' } },
    ])
  })
  interface TaskItem {
    id: string
    title: string
    status: string
    dependsOn: { id: string; title: string; status: string }[]
    waitingOn: number
    claimable: boolean
    goalTitle: string | null
    payloadPreview: string
  }

  it('lists tasks with status/kind filters, readiness, predecessors and pagination', async () => {
    const first = await p6Task({ title: '첫 업무', priority: 90 })
    await p6Task({ title: '둘째 업무', priority: 10 })
    await p6Task({ title: '선행 대기', status: 'waiting_dependency' })
    await p6Task({ title: '의존 업무', status: 'open', dependsOn: [first], priority: 80 })
    await p6Task({ title: '계획 업무', kind: 'PLAN', priority: 70 })

    const all = await call<{ tasks: TaskItem[]; total: number; count: number; nextOffset: number | null }>(
      'admin',
      'public.v1_list_tasks',
    )
    expect(all.ok).toBe(true)
    expect(all.data.total).toBe(5)
    expect(all.data.tasks[0].title).toBe('첫 업무')
    expect(all.data.tasks.find((t) => t.title === '의존 업무')?.dependsOn[0].title).toBe('첫 업무')
    expect(all.data.tasks.find((t) => t.title === '의존 업무')?.waitingOn).toBe(1)
    expect(all.data.tasks.find((t) => t.title === '의존 업무')?.claimable).toBe(false)
    expect(all.data.tasks.find((t) => t.title === '첫 업무')?.claimable).toBe(true)

    const page = await call<{ count: number; total: number; nextOffset: number | null }>(
      'admin',
      'public.v1_list_tasks',
      `null, null, false, null, null, 2, 0`,
    )
    expect(page.data.count).toBe(2)
    expect(page.data.nextOffset).toBe(2)

    const readyOnly = await call<{ tasks: TaskItem[] }>('admin', 'public.v1_list_tasks', `null, null, true`)
    expect(readyOnly.data.tasks.map((t) => t.title)).not.toContain('의존 업무')
    expect(readyOnly.data.tasks.map((t) => t.title)).toContain('첫 업무')

    const kind = await call<{ tasks: TaskItem[]; total: number }>('admin', 'public.v1_list_tasks', `null, 'PLAN'`)
    expect(kind.data.total).toBe(1)

    const search = await call<{ tasks: TaskItem[] }>('admin', 'public.v1_list_tasks', `null, null, false, '의존', null`)
    expect(search.data.tasks).toHaveLength(1)

    const bad = await call('admin', 'public.v1_list_tasks', `'unknown'`)
    expect(bad.code).toBe('VALIDATION_ERROR')

    // A15: agent 역할은 이제 대기열 현황을 읽을 수 있다. viewer 는 계속 거절된다.
    const viewer = await call('viewer', 'public.v1_list_tasks')
    expect(viewer.code).toBe('FORBIDDEN')
    const agent = await call<{ total: number }>('agent', 'public.v1_list_tasks')
    expect(agent.ok, JSON.stringify(agent)).toBe(true)
    expect(agent.data.total).toBe(5)
  })

  it('lists chat threads with their last message, open task count and root task', async () => {
    const intake = await call<{ thread: { id: string }; task: { id: string } }>(
      'admin',
      'public.v1_submit_user_input',
      `'무료 혜택 조사해줘', null, null, null`,
    )
    expect(intake.ok).toBe(true)

    const threads = await call<{
      threads: {
        id: string
        title: string
        messageCount: number
        lastMessage: string | null
        openTasks: number
        rootTask: { id: string; status: string } | null
      }[]
      total: number
    }>('admin', 'public.v1_list_threads')
    expect(threads.ok).toBe(true)
    expect(threads.data.total).toBe(1)
    expect(threads.data.threads[0].id).toBe(intake.data.thread.id)
    expect(threads.data.threads[0].messageCount).toBe(1)
    expect(threads.data.threads[0].lastMessage).toContain('무료 혜택')
    expect(threads.data.threads[0].openTasks).toBe(1)
    expect(threads.data.threads[0].rootTask?.id).toBe(intake.data.task.id)

    const filtered = await call<{ total: number }>('admin', 'public.v1_list_threads', `'없는 검색어'`)
    expect(filtered.data.total).toBe(0)

    // A15: agent 역할은 이제 대화 목록을 읽을 수 있다. viewer 는 계속 거절된다.
    const viewer = await call('viewer', 'public.v1_list_threads')
    expect(viewer.code).toBe('FORBIDDEN')
    const agent = await call<{ total: number; threads: { messageCount: number }[] }>(
      'agent',
      'public.v1_list_threads',
    )
    expect(agent.ok, JSON.stringify(agent)).toBe(true)
    expect(agent.data.total).toBe(1)
    expect(agent.data.threads[0].messageCount).toBe(1)
  })

  it('returns an agent detail with capabilities, bindings, tasks and memory counts', async () => {
    const agentId = (await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${AGENT_UID}'`,
    ))[0].id
    await query(
      `update app_private.entities
          set meta = '{"capabilities":["read_public"],"primaryTasks":["조사"],"secondaryTasks":["정리"]}'::jsonb
        where id = '${agentId}'`,
    )
    await p6Binding({ name: '뉴스 앱', availability: 'available_observed', observedAt: new Date().toISOString() })
    const task = await p6Task({ title: '조사 업무' })
    await query(`update app_private.tasks set assigned_to = '${agentId}' where id = '${task}'`)
    await query(
      `insert into app_private.knowledge (scope, key, body_md, truth_state, agent_id, scope_entity_id)
       values ('agent', 'style/report', '보고 형식', 'observed', '${agentId}', '${agentId}')`,
    )

    const detail = await call<{
      agent: {
        id: string
        name: string
        capabilities: string[]
        primaryTasks: string[]
        instructions: string | null
      }
      bindings: { name: string; availability: string }[]
      recentTasks: { title: string }[]
      evaluations: unknown[]
      memory: { total: number; active: number }
    }>('admin', 'public.v1_get_agent_detail', `'${agentId}'`)
    expect(detail.ok).toBe(true)
    expect(detail.data.agent.name).toBe('Agent One')
    expect(detail.data.agent.capabilities).toContain('read_public')
    expect(detail.data.agent.primaryTasks).toContain('조사')
    expect(detail.data.bindings[0].name).toBe('뉴스 앱')
    expect(detail.data.recentTasks.some((t) => t.title === '조사 업무')).toBe(true)
    expect(detail.data.memory.total).toBe(1)
    expect(detail.data.memory.active).toBe(1)

    const missing = await call('admin', 'public.v1_get_agent_detail', `gen_random_uuid()`)
    expect(missing.code).toBe('NOT_FOUND')

    const agent = await call('agent', 'public.v1_get_agent_detail', `'${agentId}'`)
    expect(agent.code).toBe('FORBIDDEN')
  })

  it('returns settings with policy versions, emergency stop state and the free-resource band', async () => {
    await query(`
      insert into app_private.policies (policy_key, kind, state, version, data) values
        ('limit.task_retry_attempts', 'limit', 'active', 1, '{"max":2}'::jsonb),
        ('limit.task_retry_attempts', 'limit', 'active', 2, '{"max":3}'::jsonb)
    `)

    const settings = await call<{
      entity: { name: string; role: string }
      policies: { policyKey: string; version: number }[]
      emergencyStop: unknown
      notifications: { quietStart: string; channels: Record<string, boolean> }
      delivery: { email: { state: string } }
      freeResource: { limitBytes: number; band: string }
      securityNotes: string[]
    }>('admin', 'public.v1_get_settings')
    expect(settings.ok).toBe(true)
    expect(settings.data.entity.name).toBe('Admin')
    expect(settings.data.policies.filter((p) => p.policyKey === 'limit.task_retry_attempts')).toHaveLength(1)
    expect(settings.data.policies.find((p) => p.policyKey === 'limit.task_retry_attempts')?.version).toBe(2)
    expect(settings.data.emergencyStop).toBeNull()
    expect(settings.data.notifications.quietStart).toBe('22:00')
    expect(settings.data.notifications.channels.email).toBe(false)
    expect(settings.data.delivery.email.state).toBe('not_connected')
    expect(settings.data.freeResource.limitBytes).toBe(524288000)
    expect(settings.data.securityNotes.length).toBeGreaterThan(0)

    const stopped = await call('admin', 'public.v1_emergency_stop', `'global', null, '점검'`)
    expect(stopped.ok).toBe(true)
    const afterStop = await call<{ emergencyStop: { scope: string; version: number } | null }>(
      'admin',
      'public.v1_get_settings',
    )
    expect(afterStop.data.emergencyStop).toMatchObject({ scope: 'global' })

    await call('admin', 'public.v1_clear_emergency_stop', `'점검 완료'`)
    const afterClear = await call<{ emergencyStop: unknown }>('admin', 'public.v1_get_settings')
    expect(afterClear.data.emergencyStop).toBeNull()

    const agent = await call('agent', 'public.v1_get_settings')
    expect(agent.code).toBe('FORBIDDEN')
  })

  it('exposes the append-only audit trail with severity and type filters', async () => {
    await query(`
      insert into app_private.events (event_type, severity, payload) values
        ('system.emergency_stop_activated', 'critical', '{"reason":"점검"}'::jsonb),
        ('task_claimed', 'info', '{}'::jsonb),
        ('approval_denied', 'warning', '{}'::jsonb)
    `)

    const all = await call<{ events: { eventType: string; severity: string; actorName: string | null }[]; count: number }>(
      'admin',
      'public.v1_list_events',
    )
    expect(all.data.count).toBe(3)

    const critical = await call<{ events: { eventType: string }[] }>(
      'admin',
      'public.v1_list_events',
      `null, 'critical'`,
    )
    expect(critical.data.events.map((e) => e.eventType)).toEqual(['system.emergency_stop_activated'])

    const typed = await call<{ events: unknown[] }>('admin', 'public.v1_list_events', `'task_claimed'`)
    expect(typed.data.events).toHaveLength(1)

    const bad = await call('admin', 'public.v1_list_events', `null, 'loud'`)
    expect(bad.code).toBe('VALIDATION_ERROR')

    const agent = await call('agent', 'public.v1_list_events')
    expect(agent.code).toBe('FORBIDDEN')
  })
})

// ---------------------------------------------------------------------------
// Security boundary (§11, T14)
// ---------------------------------------------------------------------------
describe('P6 security boundary', () => {
  const P6_RPCS = [
    ['public.v1_list_reports', ''],
    ['public.v1_get_report', 'gen_random_uuid()'],
    ['public.v1_list_notifications', ''],
    ['public.v1_ack_notification', `gen_random_uuid(), 'ack'`],
    ['public.v1_get_ops_summary', ''],
    ['public.v1_briefing', ''],
    ['public.v1_list_workspaces_goals', ''],
    ['public.v1_create_workspace', `'x', 'x-ws'`],
    ['public.v1_create_project', `gen_random_uuid(), 'x'`],
    ['public.v1_create_goal', `gen_random_uuid(), 'x'`],
    ['public.v1_record_goal_measurement', `gen_random_uuid(), 1`],
    ['public.v1_list_tasks', ''],
    ['public.v1_list_threads', ''],
    ['public.v1_get_agent_detail', 'gen_random_uuid()'],
    ['public.v1_get_settings', ''],
    ['public.v1_list_events', ''],
    ['public.v1_set_notification_preferences', `'22:00', '07:00'`],
  ] as const

  it('does not expose any P6 RPC to anon', async () => {
    for (const [fn, args] of P6_RPCS) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('keeps the P6 helpers unreachable for authenticated', async () => {
    for (const helper of [
      'app_private.notification_candidates()',
      'app_private.notification_cooldown_minutes()',
      'app_private.db_size_bytes()',
      'app_private.db_free_limit_bytes()',
      'app_private.db_usage_band(0.1)',
      `app_private.timezone_valid('Asia/Seoul')`,
      'app_private.ensure_notification_settings(auth.uid())',
      'app_private.sync_notifications(null)',
      `app_private.goal_progress('{}'::jsonb, 1)`,
    ]) {
      await expect(asAgent(() => query(`select ${helper}`))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('requires a linked entity for every P6 read path', async () => {
    for (const [fn, args] of P6_RPCS) {
      const result = await as('authenticated', UNLINKED_UID, () => rpc<Envelope>(fn, args))
      expect(result.ok).toBe(false)
      expect(result.code).toBe('UNAUTHENTICATED')
    }
  })

  it('answers a viewer with FORBIDDEN instead of leaking admin reads', async () => {
    const viewer = await call('viewer', 'public.v1_get_ops_summary')
    expect(viewer.code).toBe('FORBIDDEN')
    const viewerSettings = await call('viewer', 'public.v1_get_settings')
    expect(viewerSettings.code).toBe('FORBIDDEN')
  })
})

// ---------------------------------------------------------------------------
// P7 free-quota budget and protect mode (§13.1, T19)
// ---------------------------------------------------------------------------
describe('P7 resource budget and protect mode', () => {
  interface BudgetData {
    observedAt: string
    db: {
      observed: boolean
      observedBytes: number | null
      limitBytes: number
      ratio: number | null
      percent: number | null
      stage: string
      thresholds: Record<string, number>
    }
    protectMode: {
      active: boolean
      source: string
      stage: string
      observed: boolean
      manual: { active: boolean; reason: string | null; version: number }
      gated: string[]
      note: string
    }
    gates: { category: string; state: string; allowed: boolean; enforcedBy: string }[]
    providerQuotas: { name: string; state: string }[]
    backup: { total: number; state: string; note: string }
    retention: { reportRetentionDays: number; allowed: boolean }
    nextSteps: string[]
    unobservable: string[]
  }

  async function databaseSize(): Promise<number> {
    const rows = await query<{ size: string }>('select pg_database_size(current_database())::text as size')
    return Number(rows[0].size)
  }

  async function setDbLimit(bytes: number): Promise<void> {
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.db_free_bytes', 'limit', 'active', 1, '{"maxBytes":${bytes}}'::jsonb)`,
    )
  }

  it('derives the stage from the observed ratio and keeps the P6 answers compatible', async () => {
    const size = await databaseSize()
    await setDbLimit(size * 4)

    const budget = await call<BudgetData>('admin', 'public.v1_get_resource_budget')
    expect(budget.ok).toBe(true)
    expect(budget.data.db.observed).toBe(true)
    expect(budget.data.db.stage).toBe('normal')
    expect(budget.data.protectMode.active).toBe(false)
    expect(budget.data.protectMode.source).toBe('none')
    expect(budget.data.gates.map((gate) => gate.category)).toEqual([
      'task.create',
      'autonomy',
      'review-and-backup',
    ])
    expect(budget.data.gates.every((gate) => gate.allowed)).toBe(true)
    expect(budget.data.retention.reportRetentionDays).toBe(90)
    // Provider quotas that this server cannot read stay unconfirmed, never 0.
    expect(budget.data.providerQuotas[0].name).toBe('database')
    expect(
      budget.data.providerQuotas
        .filter((quota) => quota.name !== 'database')
        .every((quota) => quota.state === 'unconfirmed'),
    ).toBe(true)

    // The P6 summary and settings keep every field they had and now name the
    // protect mode as well.
    const summary = await call<{
      tasks: { readyBacklog: number }
      freeResources: { db: { band: string; observed: boolean }; protectMode: { active: boolean; stage: string } }
    }>('admin', 'public.v1_get_ops_summary')
    expect(summary.ok).toBe(true)
    expect(typeof summary.data.tasks.readyBacklog).toBe('number')
    expect(summary.data.freeResources.db.observed).toBe(true)
    expect(summary.data.freeResources.protectMode.active).toBe(false)

    const settings = await call<{ protectMode: { active: boolean }; policies: unknown[] }>(
      'admin',
      'public.v1_get_settings',
    )
    expect(settings.ok).toBe(true)
    expect(settings.data.protectMode.active).toBe(false)
    expect(Array.isArray(settings.data.policies)).toBe(true)
  })

  it('turns protect mode on by itself at the free ceiling and refuses non-core work', async () => {
    const size = await databaseSize()
    await setDbLimit(Math.max(1048576, Math.floor(size / 2)))

    const budget = await call<BudgetData>('admin', 'public.v1_get_resource_budget')
    expect(budget.data.db.stage).toBe('over_limit')
    expect(budget.data.protectMode.active).toBe(true)
    expect(budget.data.protectMode.source).toBe('auto_db_ratio')
    expect(budget.data.gates.find((gate) => gate.category === 'task.create')?.state).toBe('closed')

    const blocked = await call<{ code: string; category: string; stage: string }>(
      'admin',
      'public.v1_create_smoke_task',
      `'한도 초과 업무'`,
    )
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('PROTECT_MODE')
    expect(blocked.data.category).toBe('task.create')
    expect(blocked.data.stage).toBe('over_limit')

    // The refusal is audited, and reading the board still works.
    const events = await query<{ event_type: string }>(
      `select event_type from app_private.events where event_type = 'protect_mode_blocked'`,
    )
    expect(events).toHaveLength(1)
    expect((await call('admin', 'public.v1_get_ops_summary')).ok).toBe(true)

    // The P6 band is unchanged for existing screens.
    const summary = await call<{ freeResources: { db: { band: string } } }>('admin', 'public.v1_get_ops_summary')
    expect(summary.data.freeResources.db.band).toBe('over_limit')
  })

  it('lets an admin turn protect mode on and off by hand, with a reason and an audit row', async () => {
    const missingReason = await call('admin', 'public.v1_set_protect_mode', 'true')
    expect(missingReason.code).toBe('VALIDATION_ERROR')

    const on = await call<{ protectMode: { active: boolean; source: string; manual: { reason: string } } }>(
      'admin',
      'public.v1_set_protect_mode',
      `true, '디스크 사용량 확인'`,
    )
    expect(on.ok).toBe(true)
    expect(on.data.protectMode.active).toBe(true)
    expect(on.data.protectMode.source).toBe('manual')
    expect(on.data.protectMode.manual.reason).toBe('디스크 사용량 확인')

    const blocked = await call('admin', 'public.v1_create_smoke_task', `'수동 보호 모드 업무'`)
    expect(blocked.code).toBe('PROTECT_MODE')

    // Autonomy is gated before any PLAN validation, so nothing is written.
    const plan = await call('admin', 'public.v1_submit_plan', `gen_random_uuid(), '{"nodes":[]}'::jsonb`)
    expect(plan.code).toBe('PROTECT_MODE')
    expect(plan.data.category).toBe('autonomy')

    // Review, cancel, audit and backup stay open while protected.
    expect((await call('admin', 'public.v1_list_events')).ok).toBe(true)
    expect((await call('admin', 'public.v1_list_backup_manifests')).ok).toBe(true)

    const off = await call<{ protectMode: { active: boolean } }>(
      'admin',
      'public.v1_set_protect_mode',
      'false, null',
    )
    expect(off.data.protectMode.active).toBe(false)

    const created = await call<{ task: { id: string } }>('admin', 'public.v1_create_smoke_task', `'보호 해제 후 업무'`)
    expect(created.ok).toBe(true)

    const changes = await query<{ payload: { active: boolean } }>(
      `select payload from app_private.events where event_type = 'protect_mode_changed' order by created_at`,
    )
    expect(changes.map((row) => row.payload.active)).toEqual([true, false])
  })
})

// ---------------------------------------------------------------------------
// P7 encrypted backup manifests (§13.3, T20)
// ---------------------------------------------------------------------------
describe('P7 backup manifests', () => {
  const GOOD_SHA = 'e7c1a5f2d9b04318a6c2e8f04b7d9136af52c0e18d34b7692c5fa1e0d8b74693'
  const SCHEMA = '20261211235000_p7_quota_retention_backup'

  interface ManifestData {
    manifest: {
      id: string
      backupKind: string
      fileName: string
      checksumSha256: string
      verificationState: string
      verifiedAt: string | null
      restoreTested: boolean
      keyReference: string | null
      tableCounts: Record<string, number>
    }
    backup: { total: number; state: string; verifiedManifestId: string | null; note: string }
    note?: string
  }

  async function recordManifest(options: {
    file?: string
    schema?: string
    exportAt?: string
    checksum?: string
    size?: number
    keyReference?: string | null
    counts?: string
    restoreTested?: boolean
  } = {}): Promise<Envelope<ManifestData>> {
    const file = options.file ?? 'aurora-backup-20261211T2200.aur'
    const schema = options.schema ?? SCHEMA
    const exportAt = options.exportAt ?? `now() - interval '1 hour'`
    const checksum = options.checksum ?? GOOD_SHA
    const size = options.size ?? 1048576
    const keyReference =
      options.keyReference === undefined
        ? `'AURORA_BACKUP_PASSPHRASE'`
        : options.keyReference === null
          ? 'null'
          : `'${options.keyReference}'`
    const counts = options.counts ?? `'{"app_private.tasks":3,"app_private.reports":5}'`
    const restore = options.restoreTested ?? false

    return call<ManifestData>(
      'admin',
      'public.v1_record_backup_manifest',
      `'${file}', '${schema}', ${exportAt}, '${checksum}', ${size}, 'incremental', 'user_pc', ${keyReference}, ${counts}::jsonb, null, ${restore}`,
    )
  }

  it('validates what a manifest may claim before storing it', async () => {
    const badChecksum = await recordManifest({ checksum: 'not-a-checksum' })
    expect(badChecksum.code).toBe('VALIDATION_ERROR')

    const badFile = await recordManifest({ file: '../etc/passwd' })
    expect(badFile.code).toBe('VALIDATION_ERROR')

    const futureExport = await recordManifest({ exportAt: `now() + interval '2 days'` })
    expect(futureExport.code).toBe('VALIDATION_ERROR')

    const badSize = await recordManifest({ size: 0 })
    expect(badSize.code).toBe('VALIDATION_ERROR')

    const keyAsSecret = await recordManifest({ keyReference: 'f'.repeat(40) })
    expect(keyAsSecret.code).toBe('VALIDATION_ERROR')

    const badCounts = await recordManifest({ counts: `'{"app_private.tasks":-1}'` })
    expect(badCounts.code).toBe('VALIDATION_ERROR')

    const ok = await recordManifest()
    expect(ok.ok).toBe(true)
    expect(ok.data.manifest.verificationState).toBe('unverified')
    expect(ok.data.manifest.checksumSha256).toBe(GOOD_SHA)
    expect(ok.data.manifest.tableCounts['app_private.tasks']).toBe(3)
    // A record is not a verification.
    expect(ok.data.backup.state).toBe('unverified_present')
    expect(ok.data.backup.verifiedManifestId).toBeNull()

    const event = await query<{ severity: string }>(
      `select severity from app_private.events where event_type = 'backup_manifest_recorded'`,
    )
    expect(event).toHaveLength(1)
    expect(event[0].severity).toBe('info')
  })

  it('compares a re-computed checksum and marks the restore test separately', async () => {
    const recorded = await recordManifest()
    const id = recorded.data.manifest.id

    const mismatch = await call(
      'admin',
      'public.v1_verify_backup_manifest',
      `'${id}', true, '${'a'.repeat(64)}', true, null`,
    )
    expect(mismatch.code).toBe('CHECKSUM_MISMATCH')

    const listAfterMismatch = await call<{ manifests: { verificationState: string }[] }>(
      'admin',
      'public.v1_list_backup_manifests',
    )
    expect(listAfterMismatch.data.manifests[0].verificationState).toBe('unverified')

    const verified = await call<ManifestData>(
      'admin',
      'public.v1_verify_backup_manifest',
      `'${id}', true, '${GOOD_SHA}', false, null`,
    )
    expect(verified.ok).toBe(true)
    expect(verified.data.manifest.verificationState).toBe('verified')
    expect(verified.data.manifest.restoreTested).toBe(false)
    expect(verified.data.backup.state).toBe('verified_present')

    const restored = await call<ManifestData>(
      'admin',
      'public.v1_verify_backup_manifest',
      `'${id}', true, null, true, '격리 복원 통과'`,
    )
    expect(restored.data.manifest.restoreTested).toBe(true)
    expect(restored.data.backup.verifiedManifestId).toBe(id)
    expect(restored.data.backup.note).toContain('복원 시험')

    const missing = await call('admin', 'public.v1_verify_backup_manifest', `gen_random_uuid(), true`)
    expect(missing.code).toBe('NOT_FOUND')
  })

  it('lists manifests newest first and clamps the page size', async () => {
    const older = await recordManifest({ file: 'aurora-old.aur', exportAt: `now() - interval '3 days'` })
    expect(older.ok).toBe(true)
    await recordManifest({ file: 'aurora-new.aur', exportAt: `now() - interval '1 hour'` })

    const list = await call<{ manifests: { fileName: string }[]; total: number; limit: number; count: number }>(
      'admin',
      'public.v1_list_backup_manifests',
      '0',
    )
    expect(list.data.limit).toBe(1)
    expect(list.data.count).toBe(1)
    expect(list.data.total).toBe(2)
    expect(list.data.manifests[0].fileName).toBe('aurora-new.aur')
  })
})

// ---------------------------------------------------------------------------
// P7 retention policy — never delete without a verified, restore-tested backup
// (§13.2, §13.3, T20)
// ---------------------------------------------------------------------------
describe('P7 retention policy', () => {
  const GOOD_SHA = 'b1d6c0f4a8e2375c9d04b6e1f8a3c5270d9e4b6172c8a3f5e0d9b7c4a1f62835'
  const SCHEMA = '20261211235000_p7_quota_retention_backup'

  interface RetentionData {
    mode: string
    retentionDays: number
    candidates: { total: number; byKind: Record<string, number>; oldestAt: string | null; ids?: string[] }
    deleted: number
    protected: Record<string, number>
    backup: { total: number; state: string }
    note: string
  }

  async function insertReport(options: {
    summary: string
    kind?: string
    status?: string
    created: string
    taskId?: string | null
    cited?: boolean
  }): Promise<string> {
    const rows = await query<{ id: string }>(
      `insert into app_private.reports
         (task_id, author_entity_id, kind, status, summary, body, evidence, metadata, created_at)
       values (
         ${options.taskId ? `'${options.taskId}'` : 'null'},
         (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
         '${options.kind ?? 'result'}',
         '${options.status ?? 'superseded'}',
         '${options.summary}',
         '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
         '${options.created}'::timestamptz
       )
       returning id`,
    )
    const id = rows[0].id
    if (options.cited) {
      await query(
        `insert into app_private.knowledge (scope, key, body_md, truth_state, source_report_id)
         values ('workspace', 'k-${id.slice(0, 8)}', '근거', 'observed', '${id}')`,
      )
    }
    return id
  }

  async function seedOldRows(): Promise<void> {
    await insertReport({ summary: '오래된 결과', created: '2026-08-01T00:00:00Z' })
    await insertReport({ summary: '오래된 메시지', kind: 'message', status: 'archived', created: '2026-08-02T00:00:00Z' })
    await insertReport({ summary: '검증 기록', kind: 'verification', status: 'archived', created: '2026-08-03T00:00:00Z' })
    await insertReport({ summary: '기억 근거', created: '2026-08-04T00:00:00Z', cited: true })
    await insertReport({
      summary: '활성 업무 결과',
      status: 'archived',
      created: '2026-08-05T00:00:00Z',
      taskId: await p6Task({ title: '진행 중 업무', status: 'open' }),
    })
    await insertReport({ summary: '아직 제출 상태', status: 'submitted', created: '2026-08-06T00:00:00Z' })
    await insertReport({ summary: '최근 결과', created: '2026-12-01T00:00:00Z' })
  }

  async function recordVerifiedManifest(options: { exportAt: string; restoreTested: boolean }): Promise<string> {
    const recorded = await call<{ manifest: { id: string } }>(
      'admin',
      'public.v1_record_backup_manifest',
      `'aurora-backup.aur', '${SCHEMA}', ${options.exportAt}, '${GOOD_SHA}', 2048, 'full', 'user_drive', 'AURORA_BACKUP_PASSPHRASE', '{"app_private.reports":7}'::jsonb, null, false`,
    )
    expect(recorded.ok).toBe(true)
    const id = recorded.data.manifest.id
    const verified = await call(
      'admin',
      'public.v1_verify_backup_manifest',
      `'${id}', true, '${GOOD_SHA}', ${options.restoreTested}, null`,
    )
    expect(verified.ok).toBe(true)
    return id
  }

  it('previews the candidates without deleting anything', async () => {
    await seedOldRows()

    const preview = await call<RetentionData>('admin', 'public.v1_apply_retention_policy')
    expect(preview.ok).toBe(true)
    expect(preview.data.mode).toBe('dry_run')
    expect(preview.data.retentionDays).toBe(90)
    expect(preview.data.candidates.total).toBe(2)
    expect(preview.data.candidates.byKind).toEqual({ result: 1, message: 1 })
    expect(preview.data.deleted).toBe(0)
    // Protected work is counted, not guessed.
    expect(preview.data.protected.verificationReports).toBe(1)
    expect(preview.data.protected.citedByMemory).toBe(1)
    expect(preview.data.protected.liveWork).toBe(1)

    const remaining = await query<{ n: number }>('select count(*)::integer as n from app_private.reports')
    expect(remaining[0].n).toBe(7)
  })

  it('refuses to delete without a backup, an unverified backup, or an untested restore', async () => {
    await seedOldRows()

    const required = await call('admin', 'public.v1_apply_retention_policy', '100, true')
    expect(required.ok).toBe(false)
    expect(required.code).toBe('BACKUP_REQUIRED')

    const recorded = await call<{ manifest: { id: string } }>(
      'admin',
      'public.v1_record_backup_manifest',
      `'aurora-backup.aur', '${SCHEMA}', now() - interval '1 hour', '${GOOD_SHA}', 2048, 'full', 'user_drive', null, '{}'::jsonb, null, false`,
    )
    expect(recorded.ok).toBe(true)

    const unverified = await call('admin', 'public.v1_apply_retention_policy', '100, true')
    expect(unverified.code).toBe('UNVERIFIED_BACKUP')

    await call(
      'admin',
      'public.v1_verify_backup_manifest',
      `'${recorded.data.manifest.id}', true, '${GOOD_SHA}', false, null`,
    )
    const untested = await call('admin', 'public.v1_apply_retention_policy', '100, true')
    expect(untested.code).toBe('RESTORE_NOT_TESTED')

    const remaining = await query<{ n: number }>('select count(*)::integer as n from app_private.reports')
    expect(remaining[0].n).toBe(7)
  })

  it('refuses a verified backup that is older than the rows it would delete', async () => {
    await seedOldRows()
    await recordVerifiedManifest({ exportAt: `timestamptz '2026-07-01T00:00:00Z'`, restoreTested: true })

    const stale = await call('admin', 'public.v1_apply_retention_policy', '100, true')
    expect(stale.ok).toBe(false)
    expect(stale.code).toBe('BACKUP_STALE')
    expect(stale.data.oldestCandidateAt).toBe('2026-08-01T00:00:00+00:00')

    const remaining = await query<{ n: number }>('select count(*)::integer as n from app_private.reports')
    expect(remaining[0].n).toBe(7)
  })

  it('deletes only safe old outputs and keeps audit, verification, memory and live work', async () => {
    await seedOldRows()
    await query(
      `insert into app_private.events (event_type, severity, payload, created_at)
       values ('old_audit', 'info', '{}'::jsonb, '2026-07-01T00:00:00Z')`,
    )
    const oldEventsBefore = await query<{ n: number }>(
      `select count(*)::integer as n from app_private.events where created_at < '2026-09-01T00:00:00Z'`,
    )
    const manifestId = await recordVerifiedManifest({ exportAt: `now() - interval '1 hour'`, restoreTested: true })

    const applied = await call<RetentionData>('admin', 'public.v1_apply_retention_policy', '100, true')
    expect(applied.ok).toBe(true)
    expect(applied.data.mode).toBe('applied')
    expect(applied.data.candidates.total).toBe(2)
    expect(applied.data.deleted).toBe(2)

    const left = await query<{ summary: string; kind: string }>(
      'select summary, kind from app_private.reports order by created_at',
    )
    expect(left.map((row) => row.summary)).toEqual([
      '검증 기록',
      '기억 근거',
      '활성 업무 결과',
      '아직 제출 상태',
      '최근 결과',
    ])
    expect(left.some((row) => row.kind === 'verification')).toBe(true)

    // Audit rows are append-only and were never candidates.
    const oldEventsAfter = await query<{ n: number }>(
      `select count(*)::integer as n from app_private.events where created_at < '2026-09-01T00:00:00Z'`,
    )
    expect(oldEventsAfter[0].n).toBe(oldEventsBefore[0].n)

    const audit = await query<{ payload: { deleted: number; backupManifestId: string } }>(
      `select payload from app_private.events where event_type = 'retention_applied'`,
    )
    expect(audit).toHaveLength(1)
    expect(audit[0].payload.deleted).toBe(2)
    expect(audit[0].payload.backupManifestId).toBe(manifestId)
  })
})

// ---------------------------------------------------------------------------
// P7 release and rollback gates (§14 P7, T25)
// ---------------------------------------------------------------------------
describe('P7 release gates', () => {
  interface GateData {
    gate: {
      id: string
      gateType: string
      status: string
      prNumber: number | null
      commitSha: string | null
      environment: string | null
      summary: string
      evidence: unknown[]
    }
  }

  interface GateListData {
    gates: GateData['gate'][]
    count: number
    total: number
    lastPassedDeployAt: string | null
    lastPassedDeployCommit: string | null
    rollbackAfterLastDeploy: boolean | null
  }

  it('records PR, CI, deploy and rollback evidence with the commit', async () => {
    const pr = await call<GateData>(
      'admin',
      'public.v1_record_release_gate',
      `'pr', 'passed', 'P7 PR 생성', 8, 'abc1234', 'feat/p7-quota-backup-release', 'production', '[{"url":"https://github.com/bredcode/aurora/pull/8"}]'::jsonb, null`,
    )
    expect(pr.ok).toBe(true)
    expect(pr.data.gate.prNumber).toBe(8)
    expect(pr.data.gate.evidence).toHaveLength(1)

    await call(
      'admin',
      'public.v1_record_release_gate',
      `'ci', 'passed', 'lint·typecheck·test·build 통과', 8, 'abc1234', 'feat/p7-quota-backup-release', 'ci', '[]'::jsonb, null`,
    )

    const beforeDeploy = await call<GateListData>('admin', 'public.v1_list_release_gates')
    expect(beforeDeploy.data.count).toBe(2)
    expect(beforeDeploy.data.lastPassedDeployAt).toBeNull()
    expect(beforeDeploy.data.rollbackAfterLastDeploy).toBeNull()

    await call(
      'admin',
      'public.v1_record_release_gate',
      `'deploy', 'passed', 'Cloudflare Pages 배포', 8, 'abc1234', 'main', 'production', '[]'::jsonb, null`,
    )
    const afterDeploy = await call<GateListData>('admin', 'public.v1_list_release_gates', 'null, null')
    expect(afterDeploy.data.lastPassedDeployCommit).toBe('abc1234')
    expect(afterDeploy.data.rollbackAfterLastDeploy).toBe(false)

    await call(
      'admin',
      'public.v1_record_release_gate',
      `'rollback', 'passed', '직전 배포로 원복', 8, 'def5678', 'main', 'production', '[]'::jsonb, '원복 후 핵심 RPC 확인'`,
    )
    const afterRollback = await call<GateListData>('admin', 'public.v1_list_release_gates')
    expect(afterRollback.data.rollbackAfterLastDeploy).toBe(true)

    const filtered = await call<GateListData>('admin', 'public.v1_list_release_gates', `25, 'deploy'`)
    expect(filtered.data.total).toBe(1)
    expect(filtered.data.gates[0].gateType).toBe('deploy')
  })

  it('requires a PR number for PR gates and a commit and environment for deploys', async () => {
    const noPr = await call('admin', 'public.v1_record_release_gate', `'ci', 'passed', 'CI 실행', null, null, null, 'ci'`)
    expect(noPr.code).toBe('VALIDATION_ERROR')

    const noCommit = await call('admin', 'public.v1_record_release_gate', `'deploy', 'passed', '배포', 8, null, 'main', 'production'`)
    expect(noCommit.code).toBe('VALIDATION_ERROR')

    const noEnv = await call('admin', 'public.v1_record_release_gate', `'rollback', 'passed', '원복', 8, 'abc1234', 'main', null`)
    expect(noEnv.code).toBe('VALIDATION_ERROR')

    const badStatus = await call('admin', 'public.v1_record_release_gate', `'pr', 'success', 'PR', 8`)
    expect(badStatus.code).toBe('VALIDATION_ERROR')

    const badType = await call('admin', 'public.v1_list_release_gates', `25, 'build'`)
    expect(badType.code).toBe('VALIDATION_ERROR')
  })

  it('refuses a summary or evidence that carries a secret shape', async () => {
    const secretSummary = await call(
      'admin',
      'public.v1_record_release_gate',
      `'pr', 'passed', 'ghp_abcdefghijklmnop', 8`,
    )
    expect(secretSummary.code).toBe('VALIDATION_ERROR')

    const tokenKey = await call(
      'admin',
      'public.v1_record_release_gate',
      `'ci', 'passed', 'CI', 8, null, null, 'ci', '[{"token":"abc"}]'::jsonb`,
    )
    expect(tokenKey.code).toBe('VALIDATION_ERROR')

    const secretValue = await call(
      'admin',
      'public.v1_record_release_gate',
      `'ci', 'passed', 'CI', 8, null, null, 'ci', '["sb_secret_abcdefghijklmnop"]'::jsonb`,
    )
    expect(secretValue.code).toBe('VALIDATION_ERROR')

    const tooMany = await call(
      'admin',
      'public.v1_record_release_gate',
      `'ci', 'passed', 'CI', 8, null, null, 'ci', '${JSON.stringify(Array.from({ length: 21 }, () => 'a'))}'::jsonb`,
    )
    expect(tooMany.code).toBe('VALIDATION_ERROR')
  })
})

// ---------------------------------------------------------------------------
// P7 security boundary (§11, T14)
// ---------------------------------------------------------------------------
describe('P7 security boundary', () => {
  const P7_RPCS = [
    ['public.v1_get_resource_budget', ''],
    ['public.v1_set_protect_mode', `true, 'x'`],
    ['public.v1_record_backup_manifest', `'a.aur', '20261211235000_p7', now(), '${'a'.repeat(64)}', 10`],
    ['public.v1_verify_backup_manifest', `gen_random_uuid(), true`],
    ['public.v1_list_backup_manifests', ''],
    ['public.v1_apply_retention_policy', ''],
    ['public.v1_record_release_gate', `'pr', 'passed', 'x', 1`],
    ['public.v1_list_release_gates', ''],
  ] as const

  it('does not expose any P7 RPC to anon', async () => {
    for (const [fn, args] of P7_RPCS) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('requires a linked entity for every P7 path', async () => {
    for (const [fn, args] of P7_RPCS) {
      const result = await as('authenticated', UNLINKED_UID, () => rpc<Envelope>(fn, args))
      expect(result.ok).toBe(false)
      expect(result.code).toBe('UNAUTHENTICATED')
    }
  })

  it('answers a viewer with FORBIDDEN and lets an agent read nothing', async () => {
    for (const [fn, args] of P7_RPCS) {
      const viewer = await call('viewer', fn, args)
      expect(viewer.code).toBe('FORBIDDEN')
      const agent = await call('agent', fn, args)
      expect(agent.code).toBe('FORBIDDEN')
    }
  })

  it('keeps the P7 helpers and the moved P6 bodies unreachable', async () => {
    for (const helper of [
      'app_private.db_usage_stage(0.95)',
      `app_private.looks_like_secret('ghp_abcdefghijklmnop')`,
      `app_private.key_reference_valid('AURORA_BACKUP_PASSPHRASE')`,
      'app_private.protect_mode_state()',
      `app_private.write_gate('task.create')`,
      'app_private.backup_status()',
      `app_private.evidence_is_safe('[]'::jsonb)`,
      'app_private.report_retention_days()',
      'app_private.v1_get_ops_summary()',
      'app_private.v1_get_settings()',
      `app_private.v1_create_smoke_task('x', '{}'::jsonb)`,
      `app_private.v1_submit_plan(gen_random_uuid(), '{}'::jsonb)`,
    ]) {
      await expect(asAgent(() => query(`select ${helper}`))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('keeps the new tables closed to authenticated and anon', async () => {
    for (const table of ['backup_manifests', 'release_gates', 'resource_controls']) {
      await expect(asAgent(() => query(`select * from app_private.${table}`))).rejects.toMatchObject({
        code: '42501',
      })
      await expect(as('anon', '', () => query(`select * from app_private.${table}`))).rejects.toMatchObject({
        code: '42501',
      })
    }
  })
})

// ---------------------------------------------------------------------------
// P8 — legacy `event-entries` migration (§14.2, T26)
//
// The path under test: read-only import (tasks parked in `blocked`) → field-level
// shadow comparison → per-unit cutover that needs a human "legacy stopped"
// confirmation → rollback. The legacy side is never written from here; these
// tests assert that a re-import creates no second task and a second approval
// creates no second external action.
// ---------------------------------------------------------------------------

interface LegacyImportData {
  batch: { id: string; batchKey: string; stage: string; version: number }
  imported: number
  duplicate: number
  sourceChanged: number
  refused: number
  items: { sourceId: string; outcome: string; reason?: string; itemId?: string; taskId?: string }[]
  readOnly: boolean
  legacyTouched: boolean
  note: string
}

interface LegacyItemData {
  id: string
  sourceId: string
  stage: string
  sourceVerified: boolean
  sourceHash: string
  effectKey: string | null
  taskId: string | null
  taskStatus: string | null
  version: number
  canApprove: boolean
  approveBlockers: string[]
  latestComparison: { result: string; fieldsCompared: number; fieldsMatched: number; differences: { field: string }[] } | null
}

interface LegacyListData {
  batches: {
    id: string
    batchKey: string
    stage: string
    counts: Record<string, number>
    items: LegacyItemData[]
  }[]
  count: number
  totalBatches: number
  totalItems: number
  totals: Record<string, number>
  note: string
}

function legacyRow(overrides: Record<string, unknown> = {}) {
  const sourceId = String(overrides.sourceId ?? 'evt-0001')
  return {
    sourceId,
    title: `레거시 업무 ${sourceId}`,
    sourceVerified: true,
    actionKind: 'respond',
    effectKey: `event-entries:${sourceId}:respond`,
    dueAt: '2026-12-20',
    url: `https://example.org/campaign/${sourceId}`,
    category: '체험단·응모',
    status: '신청완료',
    legacy: {
      id: sourceId,
      title: `레거시 업무 ${sourceId}`,
      url: `https://example.org/campaign/${sourceId}`,
      deadline: '2026-12-20',
      status: '신청완료',
      category: '체험단·응모',
    },
    ...overrides,
  }
}

async function importLegacy(
  items: Record<string, unknown>[],
  options: { batchKey?: string; sourceSystem?: string; note?: string | null; requestId?: string } = {},
) {
  const batchKey = options.batchKey ?? 'event-entries-20261212'
  const sourceSystem = options.sourceSystem ?? 'event-entries'
  const note = options.note === undefined ? 'null' : options.note === null ? 'null' : `'${options.note}'`
  const requestId = options.requestId ? `'${options.requestId}'::uuid` : 'null'
  return call<LegacyImportData>(
    'admin',
    'public.v1_import_legacy_batch',
    `'${batchKey}', '${sourceSystem}', '${JSON.stringify(items)}'::jsonb, null, ${note}, ${requestId}`,
  )
}

const MATCH_FIELDS = (overrides: Partial<Record<'title' | 'url' | 'deadline' | 'category' | 'status', string>> = {}) => [
  { field: 'title', legacy: overrides.title ?? '레거시 업무 evt-0001', aurora: overrides.title ?? '레거시 업무 evt-0001' },
  { field: 'url', legacy: overrides.url ?? 'https://example.org/campaign/evt-0001', aurora: overrides.url ?? 'https://example.org/campaign/evt-0001' },
  { field: 'deadline', legacy: overrides.deadline ?? '2026-12-20', aurora: overrides.deadline ?? '2026-12-20' },
  { field: 'category', legacy: overrides.category ?? '체험단·응모', aurora: overrides.category ?? '체험단·응모' },
  { field: 'status', legacy: overrides.status ?? '신청완료', aurora: overrides.status ?? '신청완료' },
  { field: 'owner', legacy: '', aurora: '' },
  { field: 'result', legacy: '', aurora: '' },
]

async function firstItemId(batchKey = 'event-entries-20261212'): Promise<string> {
  const rows = await query<{ id: string }>(
    `select i.id
       from app_private.legacy_migration_items i
       join app_private.legacy_migration_batches b on b.id = i.batch_id
      where b.batch_key = '${batchKey}'
      order by i.source_id
      limit 1`,
  )
  return rows[0].id
}

async function compareFirstItem(fields = MATCH_FIELDS()) {
  const itemId = await firstItemId()
  return call<{ comparison: { result: string; fieldsCompared: number; fieldsMatched: number; differences: { field: string }[] }; item: LegacyItemData }>(
    'admin',
    'public.v1_record_shadow_comparison',
    `'${itemId}', '${JSON.stringify(fields)}'::jsonb, null, null`,
  )
}

interface LegacyCutoverData {
  item: LegacyItemData
  applied: boolean
  alreadyActive?: boolean
  alreadyRolledBack?: boolean
  taskStatus: string | null
  taskStateKept?: boolean
  note: string
  reason?: string
  blockers?: string[]
  latestComparison?: { result: string; fieldsMatched: number; fieldsCompared: number } | null
}

async function approveFirstItem(options: { legacyStopped?: boolean; reason?: string; activate?: boolean } = {}) {
  const itemId = await firstItemId()
  const stopped = options.legacyStopped === false ? 'false' : 'true'
  const reason = options.reason ?? '레거시 예약 22:00 중지 확인'
  const activate = options.activate === false ? 'false' : 'true'
  return call<LegacyCutoverData>(
    'admin',
    'public.v1_approve_cutover_unit',
    `'${itemId}', '${reason}', ${stopped}, ${activate}, null, null`,
  )
}

describe('P8 legacy import is read-only', () => {
  it('imports a batch into parked tasks and observed memory', async () => {
    const result = await importLegacy([
      legacyRow({ sourceId: 'evt-0001' }),
      legacyRow({ sourceId: 'evt-0002', sourceVerified: false }),
    ])

    expect(result.ok).toBe(true)
    expect(result.data.imported).toBe(2)
    expect(result.data.duplicate).toBe(0)
    expect(result.data.refused).toBe(0)
    expect(result.data.readOnly).toBe(true)
    expect(result.data.legacyTouched).toBe(false)
    expect(result.data.batch.stage).toBe('imported_readonly')

    const tasks = await query<{ status: string; title: string; due_at: string | null }>(
      `select status, title, due_at from app_private.tasks order by title`,
    )
    expect(tasks).toHaveLength(2)
    // Parked, not claimable: the pull queue only looks at `open`.
    expect(tasks.every((task) => task.status === 'blocked')).toBe(true)
    expect(tasks[0].due_at).not.toBeNull()

    const knowledge = await query<{ scope: string; truth_state: string; meta: { legacy: { sourceId: string } } }>(
      `select scope, truth_state, meta from app_private.knowledge order by key`,
    )
    expect(knowledge).toHaveLength(2)
    expect(knowledge.every((row) => row.scope === 'workspace')).toBe(true)
    expect(knowledge.every((row) => row.truth_state === 'observed')).toBe(true)

    const event = await query<{ severity: string; payload: { imported: number } }>(
      `select severity, payload from app_private.events where event_type = 'migration.batch_imported'`,
    )
    expect(event).toHaveLength(1)
    expect(event[0].severity).toBe('info')
    expect(event[0].payload.imported).toBe(2)
  })

  it('does not create a second task on a re-import and never overwrites a changed row', async () => {
    await importLegacy([legacyRow({ sourceId: 'evt-0001' })])

    const again = await importLegacy([legacyRow({ sourceId: 'evt-0001' })])
    expect(again.data.imported).toBe(0)
    expect(again.data.duplicate).toBe(1)
    expect(again.data.note).toContain('이미 수집된 항목')

    const tasksAfterDuplicate = await query<{ n: number }>('select count(*)::integer as n from app_private.tasks')
    const knowledgeAfterDuplicate = await query<{ n: number }>('select count(*)::integer as n from app_private.knowledge')
    expect(tasksAfterDuplicate[0].n).toBe(1)
    expect(knowledgeAfterDuplicate[0].n).toBe(1)

    // The legacy row changed: the first import is kept and the change is reported.
    const changed = await importLegacy([
      legacyRow({ sourceId: 'evt-0001', title: '레거시 업무가 바뀜', legacy: { id: 'evt-0001', title: '바뀐 제목' } }),
    ])
    expect(changed.data.imported).toBe(0)
    expect(changed.data.sourceChanged).toBe(1)
    expect(changed.data.items[0].outcome).toBe('source_changed')

    const stored = await query<{ title: string; source_hash: string; legacy_snapshot: { title: string }; stage: string }>(
      `select t.title, i.source_hash, i.legacy_snapshot, i.stage
         from app_private.legacy_migration_items i
         join app_private.tasks t on t.id = i.task_id`,
    )
    expect(stored).toHaveLength(1)
    expect(stored[0].title).toBe('레거시 업무 evt-0001')
    expect(stored[0].legacy_snapshot.title).toBe('레거시 업무 evt-0001')
  })

  it('appends new rows to the same batch instead of opening a second one', async () => {
    const first = await importLegacy([legacyRow({ sourceId: 'evt-0001' })])
    const second = await importLegacy([legacyRow({ sourceId: 'evt-0002' })])

    expect(second.data.batch.id).toBe(first.data.batch.id)
    const batches = await query<{ n: number }>('select count(*)::integer as n from app_private.legacy_migration_batches')
    const items = await query<{ n: number }>('select count(*)::integer as n from app_private.legacy_migration_items')
    expect(batches[0].n).toBe(1)
    expect(items[0].n).toBe(2)
  })

  it('refuses a unit that would duplicate an outside action or break the shape', async () => {
    await importLegacy([legacyRow({ sourceId: 'evt-0001' })])

    const result = await importLegacy([
      // Same external action key as evt-0001, different legacy row.
      legacyRow({ sourceId: 'evt-0009', effectKey: 'event-entries:evt-0001:respond', legacy: { id: 'evt-0009' } }),
      legacyRow({ sourceId: 'evt-0010', effectKey: null }),
      legacyRow({ sourceId: 'evt-0011', title: '' }),
      legacyRow({ sourceId: 'evt-0012', actionKind: 'publish', effectKey: null }),
      legacyRow({ sourceId: 'evt-0013', dueAt: '날짜 미정' }),
      legacyRow({ sourceId: 'evt-0014', legacy: { id: 'evt-0014', note: 'ghp_abcdefghijklmnop' } }),
    ])

    expect(result.ok).toBe(true)
    expect(result.data.imported).toBe(0)
    expect(result.data.refused).toBe(6)
    expect(result.data.items.map((row) => row.reason)).toEqual([
      'EFFECT_KEY_TAKEN',
      'EFFECT_KEY_REQUIRED',
      'TITLE_REQUIRED',
      'EFFECT_KEY_REQUIRED',
      'DUE_AT_INVALID',
      'SOURCE_LOOKS_LIKE_SECRET',
    ])

    const tasks = await query<{ n: number }>('select count(*)::integer as n from app_private.tasks')
    expect(tasks[0].n).toBe(1)
  })

  it('validates the batch shape and keeps secrets out of the note', async () => {
    expect((await importLegacy([], { batchKey: 'empty' })).code).toBe('VALIDATION_ERROR')
    expect((await importLegacy([legacyRow()], { batchKey: 'bad key!' })).code).toBe('VALIDATION_ERROR')
    expect((await importLegacy([legacyRow()], { sourceSystem: 'Event Entries' })).code).toBe('VALIDATION_ERROR')
    expect((await importLegacy([legacyRow()], { note: 'ghp_abcdefghijklmnop' })).code).toBe('VALIDATION_ERROR')

    const tooMany = Array.from({ length: 201 }, (_, index) => legacyRow({ sourceId: `evt-${index}` }))
    expect((await importLegacy(tooMany)).code).toBe('VALIDATION_ERROR')
  })
})

describe('P8 shadow comparison', () => {
  it('records a match and moves the unit to compared', async () => {
    await importLegacy([legacyRow()])

    const result = await compareFirstItem()
    expect(result.ok).toBe(true)
    expect(result.data.comparison.result).toBe('match')
    expect(result.data.comparison.fieldsCompared).toBe(7)
    expect(result.data.comparison.fieldsMatched).toBe(7)
    expect(result.data.item.stage).toBe('shadow_compared')
    expect(result.data.item.canApprove).toBe(true)

    const batch = await query<{ stage: string }>('select stage from app_private.legacy_migration_batches')
    expect(batch[0].stage).toBe('shadow_compared')

    const event = await query<{ event_type: string }>(`select event_type from app_private.events where event_type = 'migration.shadow_compared'`)
    expect(event).toHaveLength(1)
  })

  it('counts mismatches itself and names the differing fields', async () => {
    await importLegacy([legacyRow()])

    const result = await compareFirstItem([
      ...MATCH_FIELDS().filter(f => !['deadline','status'].includes(f.field)),
      { field: 'deadline', legacy: '2026-12-20', aurora: '2026-12-21' },
      { field: 'status', legacy: '신청완료', aurora: '예약' },
    ])

    expect(result.data.comparison.result).toBe('mismatch')
    expect(result.data.comparison.fieldsCompared).toBe(7)
    expect(result.data.comparison.fieldsMatched).toBe(5)
    expect(result.data.comparison.differences.map((entry) => entry.field).sort()).toEqual(['deadline', 'status'])
    // A mismatch does not promote the unit.
    expect(result.data.item.stage).toBe('imported_readonly')
    expect(result.data.item.canApprove).toBe(false)
    expect(result.data.item.approveBlockers).toContain('SHADOW_MISMATCH_OPEN')
  })

  it('uses the latest comparison as the gate', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()
    await compareFirstItem([{ field: 'status', legacy: '신청완료', aurora: '취소' }])

    const itemId = await firstItemId()
    const list = await call<LegacyListData>('admin', 'public.v1_list_migration_batches', '25, null, true')
    const item = list.data.batches[0].items[0]
    expect(item.id).toBe(itemId)
    expect(item.latestComparison?.result).toBe('mismatch')
    expect(item.canApprove).toBe(false)

    const refused = await approveFirstItem()
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('SHADOW_MISMATCH_OPEN')
  })

  it('validates comparison fields and refuses a secret value', async () => {
    await importLegacy([legacyRow()])
    const itemId = await firstItemId()

    const empty = await call('admin', 'public.v1_record_shadow_comparison', `'${itemId}', '[]'::jsonb`)
    expect(empty.code).toBe('VALIDATION_ERROR')

    const badName = await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${itemId}', '[{"field":"제목","legacy":"a","aurora":"a"}]'::jsonb`,
    )
    expect(badName.code).toBe('VALIDATION_ERROR')

    const objectValue = await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${itemId}', '[{"field":"title","legacy":{"a":1},"aurora":"a"}]'::jsonb`,
    )
    expect(objectValue.code).toBe('VALIDATION_ERROR')

    const secret = await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${itemId}', '[{"field":"title","legacy":"ghp_abcdefghijklmnop","aurora":"a"}]'::jsonb`,
    )
    expect(secret.code).toBe('VALIDATION_ERROR')

    const tooMany = Array.from({ length: 41 }, () => ({ field: 'title', legacy: 'a', aurora: 'a' }))
    const overLimit = await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${itemId}', '${JSON.stringify(tooMany)}'::jsonb`,
    )
    expect(overLimit.code).toBe('VALIDATION_ERROR')

    const missingItem = await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `gen_random_uuid(), '[{"field":"title","legacy":"a","aurora":"a"}]'::jsonb`,
    )
    expect(missingItem.code).toBe('NOT_FOUND')
  })
})

describe('A10 complete comparison gate', () => {
  it('refuses matching partial fields, duplicate fields, and missing values', async () => {
    await importLegacy([legacyRow()])
    expect((await compareFirstItem(MATCH_FIELDS().slice(0,1))).ok).toBe(false)
    expect((await compareFirstItem([...MATCH_FIELDS(),MATCH_FIELDS()[0]])).ok).toBe(false)
    const id=await firstItemId()
    expect((await call('admin','public.v1_record_shadow_comparison',`'${id}', '[{"field":"title","legacy":"x"}]'::jsonb`)).ok).toBe(false)
    expect((await approveFirstItem()).ok).toBe(false)
  })
})

describe('P8 per-unit cutover', () => {
  it('refuses without the legacy stop confirmation and changes nothing', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()

    const refused = await approveFirstItem({ legacyStopped: false })
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('LEGACY_STOP_UNCONFIRMED')
    expect(refused.data.reason).toBe('LEGACY_STOP_UNCONFIRMED')

    const task = await query<{ status: string }>('select status from app_private.tasks')
    const item = await query<{ stage: string; cutover_approved_at: string | null }>(
      'select stage, cutover_approved_at from app_private.legacy_migration_items',
    )
    expect(task[0].status).toBe('blocked')
    expect(item[0].stage).toBe('shadow_compared')
    expect(item[0].cutover_approved_at).toBeNull()

    const approved = await query<{ n: number }>(
      `select count(*)::integer as n from app_private.events where event_type = 'migration.cutover_approved'`,
    )
    expect(approved[0].n).toBe(0)
  })

  it('refuses a unit with no comparison and a unit whose source was not verified', async () => {
    await importLegacy([legacyRow({ sourceId: 'evt-0001' }), legacyRow({ sourceId: 'evt-0002', sourceVerified: false })])

    const uncompared = await approveFirstItem()
    expect(uncompared.ok).toBe(false)
    expect(uncompared.code).toBe('SHADOW_COMPARISON_REQUIRED')

    // Compare the unverified unit: a match alone is not enough.
    const rows = await query<{ id: string }>(
      `select id from app_private.legacy_migration_items order by source_id`,
    )
    const secondId = rows[1].id
    await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${secondId}', '${JSON.stringify(MATCH_FIELDS())}'::jsonb`,
    )
    const unverified = await call(
      'admin',
      'public.v1_approve_cutover_unit',
      `'${secondId}', '레거시 중지 확인', true, true, null`,
    )
    expect(unverified.code).toBe('SOURCE_NOT_VERIFIED')

    // The same unit can be confirmed, and only then does it pass the gate.
    const verified = await call<{ item: LegacyItemData }>(
      'admin',
      'public.v1_set_legacy_source_verified',
      `'${secondId}', true, '원본 표에서 확인'`,
    )
    expect(verified.ok).toBe(true)
    expect(verified.data.item.sourceVerified).toBe(true)
    expect(verified.data.item.approveBlockers).toEqual([])
  })

  it('activates exactly one unit, and a second approval creates no second action', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()

    const first = await approveFirstItem()
    expect(first.ok).toBe(true)
    expect(first.data.applied).toBe(true)
    expect(first.data.item.stage).toBe('active_in_aurora')
    expect(first.data.taskStatus).toBe('open')

    const event = await query<{ severity: string; payload: { legacyStopped: boolean; reason: string; effectKey: string } }>(
      `select severity, payload from app_private.events where event_type = 'migration.cutover_approved'`,
    )
    expect(event).toHaveLength(1)
    expect(event[0].severity).toBe('warning')
    expect(event[0].payload.legacyStopped).toBe(true)
    expect(event[0].payload.reason).toBe('레거시 예약 22:00 중지 확인')
    expect(event[0].payload.effectKey).toBe('event-entries:evt-0001:respond')

    const tasksBefore = await query<{ n: number }>('select count(*)::integer as n from app_private.tasks')
    const versionBefore = await query<{ version: number }>('select version from app_private.legacy_migration_items')

    const second = await approveFirstItem()
    expect(second.ok).toBe(true)
    expect(second.data.applied).toBe(false)
    expect(second.data.alreadyActive).toBe(true)

    const tasksAfter = await query<{ n: number }>('select count(*)::integer as n from app_private.tasks')
    const versionAfter = await query<{ version: number }>('select version from app_private.legacy_migration_items')
    const approvals = await query<{ n: number }>(
      `select count(*)::integer as n from app_private.events where event_type = 'migration.cutover_approved'`,
    )
    expect(tasksAfter[0].n).toBe(tasksBefore[0].n)
    expect(versionAfter[0].version).toBe(versionBefore[0].version)
    expect(approvals[0].n).toBe(1)

    const replays = await query<{ n: number }>(
      `select count(*)::integer as n from app_private.events where event_type = 'migration.cutover_replayed'`,
    )
    expect(replays[0].n).toBe(1)
  })

  it('approves without activating, then activates in a second call', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()

    const approvedOnly = await approveFirstItem({ activate: false })
    expect(approvedOnly.data.applied).toBe(true)
    expect(approvedOnly.data.item.stage).toBe('cutover_approved')
    expect(approvedOnly.data.taskStatus).toBe('blocked')

    const activated = await approveFirstItem()
    expect(activated.data.item.stage).toBe('active_in_aurora')
    expect(activated.data.taskStatus).toBe('open')
  })

  it('refuses when another task already holds the outside-action key', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()

    const otherTask = await p6Task({ title: '다른 업무' })
    await query(
      `insert into app_private.effect_keys (effect_key, task_id, action_hash, prepared_by)
       values ('event-entries:evt-0001:respond', '${otherTask}', '${'a'.repeat(32)}',
               (select id from app_private.entities where auth_user_id = '${ADMIN_UID}'))`,
    )

    const list = await call<LegacyListData>('admin', 'public.v1_list_migration_batches')
    expect(list.data.batches[0].items[0].approveBlockers).toContain('EFFECT_KEY_TAKEN')

    const refused = await approveFirstItem()
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('CONFLICT')
    expect(refused.data.blockers).toContain('EFFECT_KEY_TAKEN')
    expect(refused.data.latestComparison?.result).toBe('match')

    const task = await query<{ status: string }>(
      `select status from app_private.tasks where id = (select task_id from app_private.legacy_migration_items)`,
    )
    expect(task[0].status).toBe('blocked')
  })

  it('refuses a stale expected version and a reason that carries a secret', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()
    const itemId = await firstItemId()

    const stale = await call(
      'admin',
      'public.v1_approve_cutover_unit',
      `'${itemId}', '레거시 중지 확인', true, true, 99`,
    )
    expect(stale.code).toBe('CONFLICT')
    expect(stale.data.reason).toBe('VERSION_MISMATCH')

    const noReason = await call('admin', 'public.v1_approve_cutover_unit', `'${itemId}', '', true, true`)
    expect(noReason.code).toBe('VALIDATION_ERROR')

    const secretReason = await call(
      'admin',
      'public.v1_approve_cutover_unit',
      `'${itemId}', 'ghp_abcdefghijklmnop', true, true`,
    )
    expect(secretReason.code).toBe('VALIDATION_ERROR')

    const missing = await call('admin', 'public.v1_approve_cutover_unit', `gen_random_uuid(), '이유', true, true`)
    expect(missing.code).toBe('NOT_FOUND')
  })
})

describe('P8 rollback', () => {
  it('parks the central task again and marks the unit rolled back', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()
    await approveFirstItem()

    const itemId = await firstItemId()
    const rolled = await call<LegacyCutoverData>(
      'admin',
      'public.v1_rollback_cutover_unit',
      `'${itemId}', '게시 문구 오류', null, null`,
    )

    expect(rolled.ok).toBe(true)
    expect(rolled.data.applied).toBe(true)
    expect(rolled.data.item.stage).toBe('rolled_back')
    expect(rolled.data.taskStatus).toBe('blocked')

    const task = await query<{ status: string }>('select status from app_private.tasks')
    expect(task[0].status).toBe('blocked')

    const event = await query<{ severity: string; payload: { reason: string; taskStatusAfter: string } }>(
      `select severity, payload from app_private.events where event_type = 'migration.cutover_rolled_back'`,
    )
    expect(event).toHaveLength(1)
    expect(event[0].severity).toBe('warning')
    expect(event[0].payload.reason).toBe('게시 문구 오류')
    expect(event[0].payload.taskStatusAfter).toBe('blocked')

    const again = await call('admin', 'public.v1_rollback_cutover_unit', `'${itemId}', '다시 원복'`)
    expect(again.ok).toBe(true)
    expect(again.data.applied).toBe(false)
    expect(again.data.alreadyRolledBack).toBe(true)
  })

  it('cancels a claimed task so a late result cannot be accepted', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()
    await approveFirstItem()

    await query(
      `update app_private.tasks
          set status = 'claimed',
              claimed_by = (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
              locked_until = now() + interval '20 minutes'`,
    )

    const itemId = await firstItemId()
    const rolled = await call<LegacyCutoverData>(
      'admin',
      'public.v1_rollback_cutover_unit',
      `'${itemId}', '레거시로 되돌림'`,
    )
    expect(rolled.data.taskStatus).toBe('cancelled')

    const task = await query<{ status: string; lease_token: string | null }>(
      'select status, lease_token from app_private.tasks',
    )
    expect(task[0].status).toBe('cancelled')
    expect(task[0].lease_token).toBeNull()
  })

  it('does not pretend an ended task was undone', async () => {
    await importLegacy([legacyRow()])
    await compareFirstItem()
    await approveFirstItem()

    await query(
      `update app_private.tasks
          set status = 'claimed',
              claimed_by = (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
              locked_until = now() + interval '20 minutes'`,
    )
    await query(`update app_private.tasks set status = 'submitted'`)
    await query(`update app_private.tasks set status = 'done', finished_at = now()`)

    const itemId = await firstItemId()
    const rolled = await call<LegacyCutoverData>(
      'admin',
      'public.v1_rollback_cutover_unit',
      `'${itemId}', '결과가 잘못됨'`,
    )
    expect(rolled.ok).toBe(true)
    expect(rolled.data.taskStatus).toBe('done')
    expect(rolled.data.taskStateKept).toBe(true)
    expect(rolled.data.note).toContain('이미 실행된 외부 행동')

    const item = await query<{ stage: string }>('select stage from app_private.legacy_migration_items')
    expect(item[0].stage).toBe('rolled_back')
  })

  it('requires a reason and refuses a rolled-back unit for new comparisons', async () => {
    await importLegacy([legacyRow()])
    const itemId = await firstItemId()

    const noReason = await call('admin', 'public.v1_rollback_cutover_unit', `'${itemId}', ''`)
    expect(noReason.code).toBe('VALIDATION_ERROR')

    await call('admin', 'public.v1_rollback_cutover_unit', `'${itemId}', '레거시로 되돌림'`)
    const compareAfter = await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${itemId}', '${JSON.stringify(MATCH_FIELDS())}'::jsonb`,
    )
    expect(compareAfter.code).toBe('CONFLICT')

    const verifyAfter = await call('admin', 'public.v1_set_legacy_source_verified', `'${itemId}', true`)
    expect(verifyAfter.code).toBe('CONFLICT')
  })
})

describe('P8 migration list', () => {
  it('reports per-stage counts, the latest comparison and the exact blockers', async () => {
    await importLegacy([
      legacyRow({ sourceId: 'evt-0001' }),
      legacyRow({ sourceId: 'evt-0002' }),
      legacyRow({ sourceId: 'evt-0003', sourceVerified: false }),
    ])

    await compareFirstItem()
    const rows = await query<{ id: string }>(`select id from app_private.legacy_migration_items order by source_id`)
    await call(
      'admin',
      'public.v1_record_shadow_comparison',
      `'${rows[1].id}', '${JSON.stringify([{ field: 'status', legacy: '신청완료', aurora: '취소' }])}'::jsonb`,
    )
    await approveFirstItem()

    const list = await call<LegacyListData>('admin', 'public.v1_list_migration_batches', '25, null, true')
    expect(list.ok).toBe(true)
    expect(list.data.totalBatches).toBe(1)
    expect(list.data.totalItems).toBe(3)
    expect(list.data.totals.items).toBe(3)
    expect(list.data.note).toContain('레거시 예약')

    const batch = list.data.batches[0]
    expect(batch.counts.total).toBe(3)
    expect(batch.counts.activeInAurora).toBe(1)
    expect(batch.counts.mismatched).toBe(1)
    expect(batch.counts.sourceVerified).toBe(2)
    expect(batch.counts.readyForCutover).toBe(0)

    const bySource = new Map(batch.items.map((item) => [item.sourceId ?? '', item]))
    const unverified = [...batch.items].find((item) => item.approveBlockers.includes('SOURCE_NOT_VERIFIED'))!
    expect(unverified).toBeDefined()
    expect([...bySource.keys()]).toHaveLength(3)

    // Without items the answer stays small but counts are the same.
    const countsOnly = await call<LegacyListData>('admin', 'public.v1_list_migration_batches', '25, null, false')
    expect(countsOnly.data.batches[0].items).toHaveLength(0)
    expect(countsOnly.data.batches[0].counts.total).toBe(3)

    const unknown = await call('admin', 'public.v1_list_migration_batches', `25, gen_random_uuid(), true`)
    expect(unknown.data.count).toBe(0)
    expect(unknown.data.totalBatches).toBe(0)
  })
})

describe('P8 security boundary and protect mode', () => {
  const P8_RPCS = [
    ['public.v1_import_legacy_batch', `'b', 'event-entries', '[]'::jsonb`],
    ['public.v1_record_shadow_comparison', `gen_random_uuid(), '[]'::jsonb`],
    ['public.v1_approve_cutover_unit', `gen_random_uuid(), 'x', true`],
    ['public.v1_rollback_cutover_unit', `gen_random_uuid(), 'x'`],
    ['public.v1_set_legacy_source_verified', `gen_random_uuid(), true`],
    ['public.v1_list_migration_batches', ''],
  ] as const

  it('does not expose any P8 RPC to anon', async () => {
    for (const [fn, args] of P8_RPCS) {
      await expect(as('anon', '', () => rpc(fn, args))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('requires a linked entity and refuses viewer and agent roles', async () => {
    for (const [fn, args] of P8_RPCS) {
      const unlinked = await as('authenticated', UNLINKED_UID, () => rpc<Envelope>(fn, args))
      expect(unlinked.code).toBe('UNAUTHENTICATED')

      const viewer = await call('viewer', fn, args)
      expect(viewer.code).toBe('FORBIDDEN')

      const agent = await call('agent', fn, args)
      expect(agent.code).toBe('FORBIDDEN')
    }
  })

  it('keeps the P8 tables and helpers closed', async () => {
    for (const table of ['legacy_migration_batches', 'legacy_migration_items', 'legacy_migration_comparisons']) {
      await expect(asAgent(() => query(`select * from app_private.${table}`))).rejects.toMatchObject({ code: '42501' })
      await expect(as('anon', '', () => query(`select * from app_private.${table}`))).rejects.toMatchObject({
        code: '42501',
      })
    }

    for (const helper of [
      `app_private.legacy_item_idempotency_key('event-entries', 'evt-1')`,
      `app_private.legacy_timestamp('2026-12-20')`,
      'app_private.legacy_batch_stage(gen_random_uuid())',
      'app_private.legacy_latest_comparison(gen_random_uuid())',
    ]) {
      await expect(asAdmin(() => query(`select ${helper}`))).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('blocks a read-only import while protect mode is on', async () => {
    const on = await call('admin', 'public.v1_set_protect_mode', `true, '용량 확인'`)
    expect(on.ok).toBe(true)

    const blocked = await importLegacy([legacyRow()])
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('PROTECT_MODE')

    const tasks = await query<{ n: number }>('select count(*)::integer as n from app_private.tasks')
    expect(tasks[0].n).toBe(0)

    const event = await query<{ n: number }>(
      `select count(*)::integer as n from app_private.events where event_type = 'protect_mode_blocked'`,
    )
    expect(event[0].n).toBe(1)

    await call('admin', 'public.v1_set_protect_mode', `false, null`)
    const allowed = await importLegacy([legacyRow()])
    expect(allowed.ok).toBe(true)
    expect(allowed.data.imported).toBe(1)
  })

  it('answers the same request_id once and replays the stored answer', async () => {
    const requestId = '99999999-9999-4999-8999-999999999999'
    const first = await importLegacy([legacyRow()], { requestId })
    expect(first.ok).toBe(true)
    expect(first.replayed).toBeUndefined()

    const replay = await importLegacy([legacyRow()], { requestId })
    expect(replay.ok).toBe(true)
    expect(replay.replayed).toBe(true)
    expect(replay.data.imported).toBe(1)

    const tasks = await query<{ n: number }>('select count(*)::integer as n from app_private.tasks')
    expect(tasks[0].n).toBe(1)
  })
})


describe('A01 typed web planning contract', () => {
  it('preserves optional plan node metadata and refuses generic PLAN submission', async () => {
    const { taskId } = await newPlanTask('typed web plan')
    expect((await claimTask(taskId, 'lmb')).ok).toBe(true)
    expect((await submitWithRequest(taskId, null, 'lmb')).ok).toBe(false)
    const result = await submitPlan(taskId, { goal: 'test', nodes: [
      { ...planNode('a'), priority: 77, difficulty: 'HIGH', due_at: '2099-01-01T00:00:00Z',
        constraints: ['no cost'], acceptance: ['source'], allowed_actions: ['read only'] },
    ] })
    expect(result.ok).toBe(true)
    const nodes = result.data.nodes as Array<{ priority: number; dueAt: string; payload: Record<string, unknown> }>
    expect(nodes[0].priority).toBe(77)
    expect(nodes[0].dueAt).toContain('2099-01-01')
    expect(nodes[0].payload).toMatchObject({ difficulty: 'HIGH', constraints: ['no cost'], acceptance: ['source'], allowed_actions: ['read only'] })
  })
  it('rejects invalid node metadata atomically', async () => {
    const { taskId } = await newPlanTask('invalid metadata')
    expect((await claimTask(taskId, 'lmb')).ok).toBe(true)
    const result = await submitPlan(taskId, { nodes: [planNode('a'), { ...planNode('b'), priority: 101 }] })
    expect(result.ok).toBe(false)
    expect(await query(`select id from app_private.tasks where parent_task_id = '${taskId}'`)).toHaveLength(0)
  })
})


describe('A03 lease context access', () => {
  it('denies another executor and exposes only bounded current lease context', async () => {
    const { taskId } = await newPlanTask('context test')
    expect((await claimTask(taskId, 'lmb')).ok).toBe(true)
    const rows = await query<{ lease_token: string }>(`select lease_token from app_private.tasks where id = '${taskId}'`)
    const token = rows[0].lease_token
    expect(token).toBeTruthy()
    const rejected = await call('agent2', 'public.v1_get_task_context', `'${taskId}', '${token}'`)
    expect(rejected.ok).toBe(false)
    const allowed = await call('lmb', 'public.v1_get_task_context', `'${taskId}', '${token}'`)
    expect(allowed.ok).toBe(true)
    expect(allowed.data).toMatchObject({ taskId, memory: [], predecessors: [], budgetBytes: 12288 })
    const missing = await call('lmb', 'public.v1_get_task_context', `'${taskId}', null`)
    expect(missing.ok).toBe(false)
  })
})


describe('A02 server-side claim selection', () => {
  it('filters required capabilities for explicit and next claim and resumes an existing lease', async () => {
    const complex = await createTask('complex')
    const easy = await createTask('easy')
    await query(`update app_private.tasks set priority=100, required_capabilities=array['deep_analysis'] where id='${complex}'`)
    const denied = await claimTask(complex,'agent')
    expect(denied.ok).toBe(false)
    const next = await call('agent','public.v1_claim_next_task')
    expect(next.ok).toBe(true)
    expect(next.data).toMatchObject({ task: { id: easy } })
    const again = await call('agent','public.v1_claim_next_task')
    expect(again.data).toMatchObject({ task: { id: easy }, reconnected: true })
    await query(`update app_private.entities set meta=meta || '{"capabilities":["deep_analysis"]}'::jsonb where auth_user_id='${AGENT2_UID}'`)
    const skilled = await call('agent2','public.v1_claim_next_task')
    expect(skilled.ok).toBe(true)
    expect(skilled.data).toMatchObject({ task: { id: complex } })
  })
  it('rejects an unskilled candidate when no other task exists', async () => {
    const task = await createTask('skill only')
    await query(`update app_private.tasks set required_capabilities=array['deep_analysis'] where id='${task}'`)
    const next = await call('agent','public.v1_claim_next_task')
    expect(next.ok).toBe(false)
    expect(next.code).toBe('NO_ELIGIBLE_TASK')
  })
})

// ---------------------------------------------------------------------------
// A12 — 웹 자유 입력(PLAN) 업무의 총괄(lmb) 고정 배정 (EXECUTE 2ae4ea71)
//   assigned_to = lmb, required_capabilities = {orchestrate}.
//   다른 에이전트의 v1_list_agent_tasks 에는 나오지 않고, lmb·관리자는 수령 가능.
// ---------------------------------------------------------------------------
describe('A12 plan owner routing', () => {
  async function lmbId(): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where kind = 'agent' and handle = 'lmb'`,
    )
    return rows[0].id
  }

  it('assigns a new PLAN task to lmb with the orchestrate capability', async () => {
    const plannerId = await lmbId()

    const created = await call<{
      thread: { id: string; title: string }
      message: { id: string; kind: string; summary: string }
      task: { id: string; kind: string; status: string }
      classification: string
      workspaceCandidate: unknown
      planOwner: { agentId: string; handle: string; name: string }
    }>('admin', 'public.v1_submit_user_input', `'새 프로젝트 계획을 세워 줘'`)

    expect(created.ok).toBe(true)
    // 기존 응답 키는 그대로 있고 planOwner 만 추가된다.
    expect(Object.keys(created.data).sort()).toEqual(
      ['classification', 'message', 'planOwner', 'task', 'thread', 'workspaceCandidate'].sort(),
    )
    expect(created.data.thread.id).toBeTruthy()
    expect(created.data.message.kind).toBe('message')
    expect(created.data.task.kind).toBe('PLAN')
    expect(created.data.planOwner).toMatchObject({ agentId: plannerId, handle: 'lmb', name: '이명박' })

    const rows = await query<{
      assigned_to: string
      required_capabilities: string[]
      kind: string
      status: string
      root_task_id: string
      id: string
      thread_id: string
      payload: Record<string, unknown>
    }>(`select id, kind, status, assigned_to, required_capabilities, root_task_id, thread_id, payload
          from app_private.tasks where id = '${created.data.task.id}'`)

    expect(rows).toHaveLength(1)
    expect(rows[0].assigned_to).toBe(plannerId)
    expect(rows[0].required_capabilities).toEqual(['orchestrate'])
    expect(rows[0].kind).toBe('PLAN')
    expect(rows[0].status).toBe('open')
    expect(rows[0].root_task_id).toBe(rows[0].id)
    expect(rows[0].thread_id).toBe(created.data.thread.id)
    expect(rows[0].payload.planOwnerHandle).toBe('lmb')
  })

  it('refuses to create an unassigned PLAN task when lmb is missing', async () => {
    // 총괄이 등록되지 않은 상태를 명시적으로 만든다.
    await query(`delete from app_private.entities where kind = 'agent' and handle = 'lmb'`)

    const created = await call('admin', 'public.v1_submit_user_input', `'총괄이 없는 상태의 요청'`)

    expect(created.ok).toBe(false)
    expect(created.code).toBe('PLAN_OWNER_MISSING')
    expect((created.data as { agentHandle?: string }).agentHandle).toBe('lmb')

    const tasks = await query<{ count: string }>(`select count(*)::text as count from app_private.tasks`)
    const threads = await query<{ count: string }>(
      `select count(*)::text as count from app_private.entities where kind = 'thread'`,
    )
    const reports = await query<{ count: string }>(`select count(*)::text as count from app_private.reports`)
    expect(tasks[0].count).toBe('0')
    expect(threads[0].count).toBe('0')
    expect(reports[0].count).toBe('0')
  })

  it('keeps the PLAN task out of other agents lists and lets lmb and the admin claim it', async () => {
    const plannerId = await lmbId()

    const first = await call<{ task: { id: string } }>(
      'admin',
      'public.v1_submit_user_input',
      `'시장 조사 계획을 세워 줘'`,
    )
    expect(first.ok).toBe(true)
    const taskId = first.data.task.id

    // msk(agent1)·jhd 대역(agent2)의 목록에는 보이지 않는다.
    for (const actor of ['agent', 'agent2'] as const) {
      const listed = await call<{ tasks: { id: string }[] }>(actor, 'public.v1_list_agent_tasks')
      expect(listed.ok).toBe(true)
      expect(listed.data.tasks.map((task) => task.id)).not.toContain(taskId)
    }

    // 관리자 목록에는 보인다.
    const adminList = await call<{ tasks: { id: string }[] }>('admin', 'public.v1_list_agent_tasks')
    expect(adminList.data.tasks.map((task) => task.id)).toContain(taskId)

    // lmb 계정은 수령할 수 있다(능력·배정 모두 충족).
    const lmbClaim = await call<{ task: { id: string; status: string } }>(
      'lmb',
      'public.v1_claim_task',
      `'${taskId}'`,
    )
    expect(lmbClaim.ok).toBe(true)
    expect(lmbClaim.data.task).toMatchObject({ id: taskId, status: 'claimed' })

    // 관리자 예외는 그대로다: 관리자는 다른 PLAN 업무도 가져올 수 있다.
    const second = await call<{ task: { id: string } }>(
      'admin',
      'public.v1_submit_user_input',
      `'두 번째 계획 요청'`,
    )
    const adminClaim = await call('admin', 'public.v1_claim_task', `'${second.data.task.id}'`)
    expect(adminClaim.ok).toBe(true)
    expect(plannerId).toBeTruthy()
  })

  it('restores the total owner when an expired lease is reclaimed (Codex P1)', async () => {
    const plannerId = await lmbId()

    const created = await call<{ task: { id: string } }>(
      'admin',
      'public.v1_submit_user_input',
      `'임대가 만료되어도 총괄이 다시 맡아야 하는 계획'`,
    )
    expect(created.ok).toBe(true)
    const taskId = created.data.task.id

    const claimed = await call<{ task: { id: string; status: string } }>(
      'lmb',
      'public.v1_claim_task',
      `'${taskId}'`,
    )
    expect(claimed.ok).toBe(true)

    await expireLease(taskId)
    const reclaimed = await call<{ reclaimed: number; taskIds: string[] }>(
      'admin',
      'public.v1_reclaim_expired_leases',
      '50',
    )
    expect(reclaimed.ok).toBe(true)
    expect(reclaimed.data.taskIds).toContain(taskId)

    // 회수 뒤에도 배정은 총괄에게 남는다(다른 에이전트에게 열리지 않는다).
    const rows = await query<{ status: string; assigned_to: string | null; claimed_by: string | null }>(
      `select status, assigned_to, claimed_by from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('open')
    expect(rows[0].claimed_by).toBeNull()
    expect(rows[0].assigned_to).toBe(plannerId)

    for (const actor of ['agent', 'agent2'] as const) {
      const listed = await call<{ tasks: { id: string }[] }>(actor, 'public.v1_list_agent_tasks')
      expect(listed.data.tasks.map((task) => task.id)).not.toContain(taskId)
    }

    const again = await call('lmb', 'public.v1_claim_task', `'${taskId}'`)
    expect(again.ok).toBe(true)
  })

  it('keeps the total owner when a retryable failure reopens the PLAN task (Codex P1)', async () => {
    const plannerId = await lmbId()

    const created = await call<{ task: { id: string } }>(
      'admin',
      'public.v1_submit_user_input',
      `'자료가 없어 일시 실패한 계획'`,
    )
    const taskId = created.data.task.id

    const claimed = await call<{ task: { leaseToken: string } }>(
      'lmb',
      'public.v1_claim_task',
      `'${taskId}'`,
    )
    expect(claimed.ok).toBe(true)

    const failed = await reportFailure(
      'lmb',
      taskId,
      claimed.data.task.leaseToken,
      'MISSING_INPUT',
      '입력 자료가 아직 없다',
    )
    expect(failed.ok).toBe(true)
    expect(failed.data.toStatus).toBe('open')

    const rows = await query<{ status: string; assigned_to: string | null; claimed_by: string | null }>(
      `select status, assigned_to, claimed_by from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].status).toBe('open')
    expect(rows[0].claimed_by).toBeNull()
    expect(rows[0].assigned_to).toBe(plannerId)

    const listed = await call<{ tasks: { id: string }[] }>('agent', 'public.v1_list_agent_tasks')
    expect(listed.data.tasks.map((task) => task.id)).not.toContain(taskId)
  })

  it('leaves non-A12 tasks unassigned after a reclaim', async () => {
    // A12 배정(payload.planOwnerHandle)이 없는 PLAN 업무는 기존 동작(null)을 유지한다.
    const taskId = await createTask('A12 밖에서 만든 계획 업무')
    const claimed = await claimTask(taskId)
    expect(claimed.ok).toBe(true)
    await query(`update app_private.tasks set kind = 'PLAN' where id = '${taskId}'`)

    await expireLease(taskId)
    await call('admin', 'public.v1_reclaim_expired_leases', '50')

    const rows = await query<{ assigned_to: string | null }>(
      `select assigned_to from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].assigned_to).toBeNull()
  })
})

// A11 — /agents 최근 접속 시간 (EXECUTE 34f943fc)
//   정의: 하트비트·실행자 감사 이벤트·바인딩 마지막 접촉 중 가장 최근 기록.
//   기록이 없으면 null, 에이전트 계정에는 값 대신 제한 표시.
// ---------------------------------------------------------------------------
describe('A11 agent last seen', () => {
  async function agentId(handle: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where kind = 'agent' and handle = '${handle}'`,
    )
    return rows[0].id
  }

  it('reports a worker with no record as null instead of inventing a time', async () => {
    const listed = await call<{
      agents: { name: string; lastSeenAt: string | null; lastSeenSource: string | null; lastSeenRestricted: boolean }[]
      lastSeenSources: Record<string, string>
    }>('admin', 'public.v1_list_agents')

    expect(listed.ok).toBe(true)
    const one = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(one).toBeDefined()
    expect(one?.lastSeenAt).toBeNull()
    expect(one?.lastSeenSource).toBeNull()
    expect(one?.lastSeenRestricted).toBe(false)
    expect(Object.keys(listed.data.lastSeenSources).sort()).toEqual(['event', 'heartbeat', 'login'])
  })

  it('takes the heartbeat record and names it as the source', async () => {
    const taskId = await createTask('최근 접속 하트비트')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok).toBe(true)

    const beat = await call('agent', 'public.v1_heartbeat_lease', `'${taskId}', '진행 중'`)
    expect(beat.ok).toBe(true)

    const stored = await query<{ last_heartbeat_at: string }>(
      `select last_heartbeat_at from app_private.tasks where id = '${taskId}'`,
    )

    const listed = await call<{
      agents: { name: string; lastSeenAt: string | null; lastSeenSource: string | null }[]
    }>('admin', 'public.v1_list_agents')
    const one = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(one?.lastSeenSource).toBe('heartbeat')
    expect(new Date(one?.lastSeenAt ?? '').toISOString()).toBe(
      new Date(stored[0].last_heartbeat_at).toISOString(),
    )

    // The detail view uses the same definition.
    const detail = await call<{ agent: { id: string; lastSeenAt: string | null; lastSeenSource: string | null } }>(
      'admin',
      'public.v1_get_agent_detail',
      `'${await agentId('agent1')}'`,
    )
    expect(detail.ok).toBe(true)
    expect(detail.data.agent.lastSeenSource).toBe('heartbeat')
    expect(detail.data.agent.lastSeenAt).toBe(one?.lastSeenAt)
  })

  it('does not read a claim-initialized timestamp or an administrator proxy claim as the agent\'s access', async () => {
    const one = await agentId('agent1')

    // A02 initializes last_heartbeat_at at claim time and keeps heartbeat_count = 0.
    // That value is the claim, not a heartbeat.
    const claimedTask = await createTask('최근 접속 선점만')
    const claimed = await claimTask(claimedTask, 'agent')
    expect(claimed.ok).toBe(true)

    const stored = await query<{ last_heartbeat_at: string | null; heartbeat_count: number }>(
      `select last_heartbeat_at, heartbeat_count from app_private.tasks where id = '${claimedTask}'`,
    )
    expect(stored[0].heartbeat_count).toBe(0)
    expect(stored[0].last_heartbeat_at).not.toBeNull()

    let listed = await call<{
      agents: { name: string; lastSeenAt: string | null; lastSeenSource: string | null }[]
    }>('admin', 'public.v1_list_agents')
    let row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenSource).toBe('event')
    expect(new Date(row?.lastSeenAt ?? '').toISOString()).toBe(
      new Date(stored[0].last_heartbeat_at ?? '').toISOString(),
    )

    // An administrator claims a task assigned to the agent and heartbeats it.
    // claim_task_impl keeps assigned_to = the agent, so assigned_to must not be used
    // as the agent's access evidence.
    const assignedTask = await createTask('최근 접속 관리자 대신 선점')
    await query(`update app_private.tasks set assigned_to = '${one}' where id = '${assignedTask}'`)
    const proxy = await claimTask(assignedTask, 'admin')
    expect(proxy.ok).toBe(true)
    const proxyBeat = await call('admin', 'public.v1_heartbeat_lease', `'${assignedTask}', '대신 진행'`)
    expect(proxyBeat.ok).toBe(true)

    const proxied = await query<{ assigned_to: string; claimed_by: string; heartbeat_count: number }>(
      `select assigned_to, claimed_by, heartbeat_count from app_private.tasks where id = '${assignedTask}'`,
    )
    expect(proxied[0].assigned_to).toBe(one)
    expect(proxied[0].claimed_by).not.toBe(one)
    expect(proxied[0].heartbeat_count).toBe(1)

    listed = await call('admin', 'public.v1_list_agents')
    row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    // The agent's last record is still its own claim, unchanged by the proxy activity.
    expect(row?.lastSeenSource).toBe('event')
    expect(new Date(row?.lastSeenAt ?? '').toISOString()).toBe(
      new Date(stored[0].last_heartbeat_at ?? '').toISOString(),
    )
  })

  it('does not credit a heartbeat an administrator sent on the agent lease', async () => {
    const one = await agentId('agent1')

    const taskId = await createTask('최근 접속 관리자 대리 하트비트')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok).toBe(true)

    // The agent's own claim is its last record (event).
    let listed = await call<{
      agents: { name: string; lastSeenAt: string | null; lastSeenSource: string | null }[]
    }>('admin', 'public.v1_list_agents')
    let row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenSource).toBe('event')
    const claimedAt = row?.lastSeenAt

    // An administrator extends the agent's lease. claimed_by stays the agent, but the
    // heartbeat event's actor is the administrator, so it is not the agent's access.
    const proxyBeat = await call('admin', 'public.v1_heartbeat_lease', `'${taskId}', '대신 연장'`)
    expect(proxyBeat.ok).toBe(true)
    const stored = await query<{ claimed_by: string; heartbeat_count: number }>(
      `select claimed_by, heartbeat_count from app_private.tasks where id = '${taskId}'`,
    )
    expect(stored[0].claimed_by).toBe(one)
    expect(stored[0].heartbeat_count).toBe(1)
    const beatActors = await query<{ actor_entity_id: string }>(
      `select actor_entity_id from app_private.events
        where event_type = 'task.heartbeat' and target_id = '${taskId}'`,
    )
    expect(beatActors).toHaveLength(1)
    expect(beatActors[0].actor_entity_id).not.toBe(one)

    listed = await call('admin', 'public.v1_list_agents')
    row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenSource).toBe('event')
    expect(row?.lastSeenAt).toBe(claimedAt)

    // The agent's own heartbeat is its own record.
    const ownBeat = await call('agent', 'public.v1_heartbeat_lease', `'${taskId}', '내가 연장'`)
    expect(ownBeat.ok).toBe(true)
    listed = await call('admin', 'public.v1_list_agents')
    row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenSource).toBe('heartbeat')
  })

  it("takes only the executor's own binding contact as login, not an administrator observation", async () => {
    const one = await agentId('agent1')

    const app = await query<{ id: string }>(
      `insert into app_private.entities (kind, name) values ('app', 'A11 앱') returning id`,
    )
    const account = await query<{ id: string }>(
      `insert into app_private.entities (kind, name, app_id) values ('app_account', 'A11 계정', '${app[0].id}') returning id`,
    )
    const binding = await query<{ id: string }>(
      `insert into app_private.entities
         (kind, name, lifecycle, availability, agent_id, app_id, app_account_id, meta)
       values ('binding', 'A11 바인딩', 'active', 'unknown', '${one}', '${app[0].id}', '${account[0].id}',
               '{"mode":"web_pull"}'::jsonb)
       returning id`,
    )

    // An administrator observing the agent's binding stamps last_contact_at, but that
    // is the administrator's contact, not the agent's (P3, OpsPage.verificationStage).
    const observed = await call(
      'admin',
      'public.v1_observe_binding_availability',
      `'${binding[0].id}', 'available_observed'`,
    )
    expect(observed.ok).toBe(true)
    const contact = await query<{ last_contact_at: string | null }>(
      `select last_contact_at from app_private.entities where id = '${binding[0].id}'`,
    )
    expect(contact[0].last_contact_at).not.toBeNull()

    let listed = await call<{
      agents: { name: string; lastSeenAt: string | null; lastSeenSource: string | null }[]
    }>('admin', 'public.v1_list_agents')
    let row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenAt).toBeNull()
    expect(row?.lastSeenSource).toBeNull()

    // The agent itself observing its binding is a contact record through that binding.
    const own = await call(
      'agent',
      'public.v1_observe_binding_availability',
      `'${binding[0].id}', 'available_observed'`,
    )
    expect(own.ok).toBe(true)
    const ownEvent = await query<{ created_at: string }>(
      `select max(created_at) as created_at from app_private.events
        where actor_entity_id = '${one}' and event_type = 'binding.availability_observed'`,
    )

    listed = await call('admin', 'public.v1_list_agents')
    row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenSource).toBe('login')
    expect(new Date(row?.lastSeenAt ?? '').toISOString()).toBe(
      new Date(ownEvent[0].created_at).toISOString(),
    )

    // A newer executor event wins again: the source always names the record used.
    await query(
      `insert into app_private.events (actor_entity_id, event_type, created_at)
       values ('${one}', 'task.submitted', now() + interval '1 hour')`,
    )
    listed = await call('admin', 'public.v1_list_agents')
    row = listed.data.agents.find((agent) => agent.name === 'Agent One')
    expect(row?.lastSeenSource).toBe('event')
  })

  it('keeps both admin RPCs on an empty search_path and still answers', async () => {
    const settings = await query<{ proname: string; proconfig: string[] | null }>(
      `select p.proname, p.proconfig
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('v1_list_agents', 'v1_get_agent_detail')
        order by p.proname`,
    )
    expect(settings).toHaveLength(2)
    for (const row of settings) {
      expect(row.proconfig ?? []).toContain('search_path=""')
    }

    // Every name in the bodies is schema-qualified, so both calls still answer with
    // nothing but pg_catalog implicitly on the path.
    const one = await agentId('agent1')
    const listed = await call<{ agents: { name: string }[] }>('admin', 'public.v1_list_agents')
    expect(listed.ok).toBe(true)
    expect(listed.data.agents.some((agent) => agent.name === 'Agent One')).toBe(true)

    const detail = await call<{ agent: { id: string } }>('admin', 'public.v1_get_agent_detail', `'${one}'`)
    expect(detail.ok).toBe(true)
    expect(detail.data.agent.id).toBe(one)
  })

  it("does not expose another worker's access record to an agent account", async () => {
    const one = await agentId('agent1')
    await query(
      `insert into app_private.events (actor_entity_id, event_type, created_at)
       values ('${one}', 'task.claimed', '2026-12-02T00:00:00Z')`,
    )

    const adminView = await call<{ agents: { name: string; lastSeenAt: string | null }[] }>(
      'admin',
      'public.v1_list_agents',
    )
    expect(adminView.data.agents.find((agent) => agent.name === 'Agent One')?.lastSeenAt).toBe(
      '2026-12-02T00:00:00+00:00',
    )

    const agentView = await call<{
      agents: { name: string; lastSeenAt: string | null; lastSeenSource: string | null; lastSeenRestricted: boolean }[]
    }>('agent2', 'public.v1_list_agents')
    expect(agentView.ok).toBe(true)
    expect(agentView.data.agents.length).toBeGreaterThan(0)
    for (const agent of agentView.data.agents) {
      expect(agent.lastSeenAt).toBeNull()
      expect(agent.lastSeenSource).toBeNull()
      expect(agent.lastSeenRestricted).toBe(true)
    }

    const detail = await call('agent2', 'public.v1_get_agent_detail', `'${one}'`)
    expect(detail.ok).toBe(false)
    expect(detail.code).toBe('FORBIDDEN')

    // The reader helper stays private.
    await expect(
      asAgent(() => query(`select app_private.agent_last_seen('${one}')`)),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

// ---------------------------------------------------------------------------
// A15 — agent 역할의 읽기 전용 조회 (EXECUTE 1500ccb0)
//   보고서·스레드·일감 현황은 agent 도 읽는다. 관리자 전용 쓰기·설정은 그대로 막힌다.
//   restrictedToAdmin 표식이 있는 보고서·일감은 agent 응답에서 빠진다.
// ---------------------------------------------------------------------------
describe('A15 agent read-only reads', () => {
  async function insertReportA15(options: {
    summary: string
    restricted?: boolean
    taskId?: string | null
    threadId?: string | null
    kind?: string
    revisionOf?: string | null
  }): Promise<string> {
    const body = options.restricted
      ? `'{"text":"관리자 전용 본문","restrictedToAdmin":true}'::jsonb`
      : `'{"text":"근거 본문 전체"}'::jsonb`
    const rows = await query<{ id: string }>(
      `insert into app_private.reports
         (task_id, thread_id, author_entity_id, kind, status, summary, body, evidence, metadata, revision_of)
       values (
         ${options.taskId ? `'${options.taskId}'` : 'null'},
         ${options.threadId ? `'${options.threadId}'` : 'null'},
         (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
         '${options.kind ?? 'result'}',
         'submitted',
         '${options.summary}',
         ${body},
         '[]'::jsonb,
         '{}'::jsonb,
         ${options.revisionOf ? `'${options.revisionOf}'` : 'null'}
       )
       returning id`,
    )
    return rows[0].id
  }

  async function insertTaskA15(options: {
    title: string
    payload?: string
    threadId?: string | null
    dependsOn?: string[]
  }): Promise<string> {
    const depends = options.dependsOn?.length
      ? `array[${options.dependsOn.map((id) => `'${id}'::uuid`).join(', ')}]::uuid[]`
      : `'{}'::uuid[]`
    const rows = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, payload, thread_id, depends_on, created_at, updated_at)
       values (
         '${options.title}',
         'EXECUTE',
         'open',
         50,
         ${options.payload ?? `'{}'::jsonb`},
         ${options.threadId ? `'${options.threadId}'` : 'null'},
         ${depends},
         now(),
         now()
       )
       returning id`,
    )
    return rows[0].id
  }

  it('lets an agent read reports, tasks and threads with the same shape as the admin', async () => {
    const taskId = await insertTaskA15({ title: '읽기 업무' })
    const reportId = await insertReportA15({ summary: '팀 공개 결과', taskId })

    const agentReports = await call<{ reports: { id: string }[]; total: number; count: number }>(
      'agent',
      'public.v1_list_reports',
    )
    expect(agentReports.ok, JSON.stringify(agentReports)).toBe(true)
    expect(agentReports.data.total).toBe(1)
    expect(agentReports.data.reports[0].id).toBe(reportId)

    const agentDetail = await call<{ report: { id: string; body: { text: string } }; taskDetail: { id: string } | null }>(
      'agent',
      'public.v1_get_report',
      `'${reportId}'`,
    )
    expect(agentDetail.ok, JSON.stringify(agentDetail)).toBe(true)
    expect(agentDetail.data.report.body.text).toBe('근거 본문 전체')
    expect(agentDetail.data.taskDetail?.id).toBe(taskId)

    const agentTasks = await call<{ tasks: { id: string; title: string }[]; total: number }>(
      'agent',
      'public.v1_list_tasks',
    )
    expect(agentTasks.ok, JSON.stringify(agentTasks)).toBe(true)
    expect(agentTasks.data.total).toBe(1)
    expect(agentTasks.data.tasks[0].title).toBe('읽기 업무')

    const adminTasks = await call<{ tasks: { id: string; title: string }[]; total: number }>(
      'admin',
      'public.v1_list_tasks',
    )
    expect(adminTasks.ok).toBe(true)
    expect(adminTasks.data.total).toBe(1)

    const badFilter = await call('agent', 'public.v1_list_reports', `'unknown'`)
    expect(badFilter.code).toBe('VALIDATION_ERROR')
  })

  it('keeps the admin-only write, settings and binding RPCs closed to an agent', async () => {
    const denied = [
      ['public.v1_get_settings', ''],
      ['public.v1_cancel_task', `gen_random_uuid(), 'agent tries'`],
      ['public.v1_list_bindings', ''],
      ['public.v1_get_ops_summary', ''],
      ['public.v1_decide_approval', `gen_random_uuid(), 'approved', null`],
    ] as const

    for (const [fn, args] of denied) {
      const answer = await call('agent', fn, args)
      expect(answer.ok, `${fn}: ${JSON.stringify(answer)}`).toBe(false)
      expect(answer.code, fn).toBe('FORBIDDEN')
    }
  })

  it('hides restrictedToAdmin reports from an agent but not from the admin', async () => {
    const openId = await insertReportA15({ summary: '팀 공개 보고서' })
    const secretId = await insertReportA15({ summary: '관리자 전용 보고서', restricted: true })

    const agentList = await call<{ reports: { id: string; summary: string }[]; total: number }>(
      'agent',
      'public.v1_list_reports',
    )
    expect(agentList.ok).toBe(true)
    expect(agentList.data.total).toBe(1)
    expect(agentList.data.reports.map((r) => r.id)).toEqual([openId])

    const adminList = await call<{ reports: { id: string }[]; total: number }>('admin', 'public.v1_list_reports')
    expect(adminList.data.total).toBe(2)
    expect(adminList.data.reports.map((r) => r.id).sort()).toEqual([openId, secretId].sort())

    const agentDetail = await call('agent', 'public.v1_get_report', `'${secretId}'`)
    expect(agentDetail.ok).toBe(false)
    expect(agentDetail.code).toBe('NOT_FOUND')

    const adminDetail = await call<{ report: { body: { text: string } } }>(
      'admin',
      'public.v1_get_report',
      `'${secretId}'`,
    )
    expect(adminDetail.ok, JSON.stringify(adminDetail)).toBe(true)
    expect(adminDetail.data.report.body.text).toBe('관리자 전용 본문')
  })

  it('hides restrictedToAdmin tasks and their thread previews from an agent', async () => {
    const thread = await query<{ id: string }>(
      `insert into app_private.entities (kind, role, status, name)
       values ('thread', 'agent', 'active', '인계 스레드')
       returning id`,
    )
    const threadId = thread[0].id
    await insertTaskA15({ title: '공개 업무', threadId })
    await insertTaskA15({ title: '관리자 전용 업무', payload: `'{"restrictedToAdmin":true}'::jsonb`, threadId })
    await insertReportA15({ summary: '공개 스레드 메시지', threadId, kind: 'message' })
    await insertReportA15({ summary: '관리자 전용 메시지', threadId, kind: 'message', restricted: true })

    const agentTasks = await call<{ tasks: { title: string }[]; total: number }>('agent', 'public.v1_list_tasks')
    expect(agentTasks.ok).toBe(true)
    expect(agentTasks.data.total).toBe(1)
    expect(agentTasks.data.tasks.map((t) => t.title)).toEqual(['공개 업무'])

    const adminTasks = await call<{ total: number }>('admin', 'public.v1_list_tasks')
    expect(adminTasks.data.total).toBe(2)

    const agentThreads = await call<{ threads: { messageCount: number; lastMessage: string | null }[] }>(
      'agent',
      'public.v1_list_threads',
    )
    expect(agentThreads.ok).toBe(true)
    expect(agentThreads.data.threads[0].messageCount).toBe(1)
    expect(agentThreads.data.threads[0].lastMessage).toBe('공개 스레드 메시지')

    const adminThreads = await call<{ threads: { messageCount: number }[] }>('admin', 'public.v1_list_threads')
    expect(adminThreads.data.threads[0].messageCount).toBe(2)
  })

  // R1 리뷰 지적 — restrictedToAdmin 의 **중첩 노출**. 직접 항목만 거르면 연결된
  // restricted 수정본·원본·일감이 제목·요약·시각으로 다시 보인다(큐 P1·뮤즈).
  it('R1: keeps restricted revisions, answers and linked tasks out of an agent report detail', async () => {
    const restrictedTask = await insertTaskA15({
      title: '관리자 전용 연결 업무',
      payload: `'{"restrictedToAdmin":true}'::jsonb`,
    })
    const openTask = await insertTaskA15({ title: '공개 연결 업무' })
    const baseId = await insertReportA15({ summary: '공개 보고서', taskId: openTask })
    const restrictedRevision = await insertReportA15({
      summary: '관리자 전용 수정본',
      restricted: true,
      revisionOf: baseId,
    })
    const restrictedParent = await insertReportA15({ summary: '관리자 전용 원본', restricted: true })
    const answerId = await insertReportA15({ summary: '공개 반론', revisionOf: restrictedParent })
    const publicOnRestrictedTask = await insertReportA15({
      summary: '공개 보고서(제한 일감 연결)',
      taskId: restrictedTask,
    })

    type Detail = {
      revisions: { id: string; summary: string }[]
      answers: { id: string; summary: string } | null
      taskDetail: { id: string; title: string } | null
      report: { task: { title: string } | null }
    }

    const agentBase = await call<Detail>('agent', 'public.v1_get_report', `'${baseId}'`)
    expect(agentBase.ok, JSON.stringify(agentBase)).toBe(true)
    expect(agentBase.data.revisions).toEqual([])
    expect(agentBase.data.taskDetail?.id).toBe(openTask)
    expect(agentBase.data.report.task?.title).toBe('공개 연결 업무')

    const adminBase = await call<Detail>('admin', 'public.v1_get_report', `'${baseId}'`)
    expect(adminBase.data.revisions.map((r) => r.id)).toEqual([restrictedRevision])

    const agentAnswer = await call<Detail>('agent', 'public.v1_get_report', `'${answerId}'`)
    expect(agentAnswer.ok, JSON.stringify(agentAnswer)).toBe(true)
    expect(agentAnswer.data.answers).toBeNull()

    const adminAnswer = await call<Detail>('admin', 'public.v1_get_report', `'${answerId}'`)
    expect(adminAnswer.data.answers?.summary).toBe('관리자 전용 원본')

    const agentRelated = await call<Detail>('agent', 'public.v1_get_report', `'${publicOnRestrictedTask}'`)
    expect(agentRelated.ok, JSON.stringify(agentRelated)).toBe(true)
    expect(agentRelated.data.taskDetail).toBeNull()
    expect(agentRelated.data.report.task).toBeNull()

    const adminRelated = await call<Detail>('admin', 'public.v1_get_report', `'${publicOnRestrictedTask}'`)
    expect(adminRelated.data.taskDetail?.id).toBe(restrictedTask)

    const agentList = await call<{ reports: { id: string; task: { title: string } | null }[] }>(
      'agent',
      'public.v1_list_reports',
    )
    expect(agentList.ok, JSON.stringify(agentList)).toBe(true)
    expect(agentList.data.reports.find((r) => r.id === publicOnRestrictedTask)?.task).toBeNull()
  })

  it('R1: hides restricted message bodies in a thread the agent may read', async () => {
    const thread = await query<{ id: string }>(
      `insert into app_private.entities (kind, role, status, name)
       values ('thread', 'agent', 'active', '메시지 스레드')
       returning id`,
    )
    const threadId = thread[0].id
    const openMessage = await insertReportA15({ summary: '공개 메시지', threadId, kind: 'message' })
    const secretMessage = await insertReportA15({
      summary: '관리자 전용 메시지',
      threadId,
      kind: 'message',
      restricted: true,
    })

    const agentMessages = await call<{ messages: { id: string; text: string }[] }>(
      'agent',
      'public.v1_list_thread_messages',
      `'${threadId}'`,
    )
    expect(agentMessages.ok, JSON.stringify(agentMessages)).toBe(true)
    expect(agentMessages.data.messages.map((m) => m.id)).toEqual([openMessage])

    const adminMessages = await call<{ messages: { id: string }[] }>(
      'admin',
      'public.v1_list_thread_messages',
      `'${threadId}'`,
    )
    expect(adminMessages.data.messages.map((m) => m.id).sort()).toEqual([openMessage, secretMessage].sort())
  })

  it('R1: hides restricted tasks and their timestamps in thread summaries for an agent', async () => {
    const thread = await query<{ id: string }>(
      `insert into app_private.entities (kind, role, status, name)
       values ('thread', 'agent', 'active', '요약 스레드')
       returning id`,
    )
    const threadId = thread[0].id
    await insertTaskA15({
      title: '관리자 전용 업무',
      payload: `'{"restrictedToAdmin":true}'::jsonb`,
      threadId,
    })
    await insertReportA15({ summary: '공개 메시지', threadId, kind: 'message' })
    const secretMessage = await insertReportA15({
      summary: '나중에 쓴 관리자 전용 메시지',
      threadId,
      kind: 'message',
      restricted: true,
    })
    await query(`update app_private.reports set created_at = now() + interval '1 hour' where id = '${secretMessage}'`)

    type Threads = { threads: { openTasks: number; rootTask: unknown; lastMessageAt: string | null }[] }
    const agentThreads = await call<Threads>('agent', 'public.v1_list_threads')
    expect(agentThreads.ok, JSON.stringify(agentThreads)).toBe(true)
    expect(agentThreads.data.threads[0].openTasks).toBe(0)
    expect(agentThreads.data.threads[0].rootTask).toBeNull()

    const adminThreads = await call<Threads>('admin', 'public.v1_list_threads')
    expect(adminThreads.data.threads[0].openTasks).toBe(1)
    expect(adminThreads.data.threads[0].rootTask).not.toBeNull()
    expect(new Date(agentThreads.data.threads[0].lastMessageAt!).getTime()).toBeLessThan(
      new Date(adminThreads.data.threads[0].lastMessageAt!).getTime(),
    )
  })

  it('R1: hides restricted dependencies from an agent task list', async () => {
    const secretDep = await insertTaskA15({
      title: '관리자 전용 선행',
      payload: `'{"restrictedToAdmin":true}'::jsonb`,
    })
    const openDep = await insertTaskA15({ title: '공개 선행' })
    const followUp = await insertTaskA15({ title: '후속 업무', dependsOn: [secretDep, openDep] })

    type Tasks = { tasks: { id: string; dependsOn: { id: string }[]; waitingOn: number }[] }
    const agentTasks = await call<Tasks>('agent', 'public.v1_list_tasks')
    expect(agentTasks.ok, JSON.stringify(agentTasks)).toBe(true)
    const agentFollowUp = agentTasks.data.tasks.find((t) => t.id === followUp)
    expect(agentFollowUp?.dependsOn.map((d) => d.id)).toEqual([openDep])
    expect(agentFollowUp?.waitingOn).toBe(1)

    const adminTasks = await call<Tasks>('admin', 'public.v1_list_tasks')
    const adminFollowUp = adminTasks.data.tasks.find((t) => t.id === followUp)
    expect(adminFollowUp?.dependsOn.map((d) => d.id).sort()).toEqual([secretDep, openDep].sort())
    expect(adminFollowUp?.waitingOn).toBe(2)
  })

  it('R1: keeps a restricted task out of the agent task feed', async () => {
    const secret = await insertTaskA15({
      title: '관리자 전용 피드 업무',
      payload: `'{"restrictedToAdmin":true}'::jsonb`,
    })
    const open = await insertTaskA15({ title: '공개 피드 업무' })

    const agentFeed = await call<{ tasks: { id: string }[] }>('agent', 'public.v1_list_agent_tasks')
    expect(agentFeed.ok, JSON.stringify(agentFeed)).toBe(true)
    expect(agentFeed.data.tasks.map((t) => t.id)).toEqual([open])

    const adminFeed = await call<{ tasks: { id: string }[] }>('admin', 'public.v1_list_agent_tasks')
    expect(adminFeed.data.tasks.map((t) => t.id).sort()).toEqual([secret, open].sort())
  })

  it('R2: keeps a restricted predecessor result out of the agent lease context', async () => {
    const thread = await query<{ id: string }>(
      `insert into app_private.entities (kind, role, status, name)
       values ('thread', 'agent', 'active', '문맥 스레드')
       returning id`,
    )
    const threadId = thread[0].id
    const restricted = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, payload, thread_id, depends_on, created_at, updated_at)
       values ('관리자 전용 선행', 'EXECUTE', 'done', 50, '{"restrictedToAdmin":true}'::jsonb,
               '${threadId}', '{}'::uuid[], now(), now())
       returning id`,
    )
    const restrictedTaskId = restricted[0].id
    await query(`update app_private.tasks set root_task_id = '${restrictedTaskId}' where id = '${restrictedTaskId}'`)
    const secretResult = await insertReportA15({
      summary: '관리자 전용 선행 결과',
      restricted: true,
      taskId: restrictedTaskId,
    })
    const follow = await query<{ id: string; lease_token: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, payload, thread_id, root_task_id, depends_on,
          claimed_by, lease_token, locked_until, created_at, updated_at)
       values ('후속 업무', 'EXECUTE', 'claimed', 50, '{}'::jsonb, '${threadId}', '${restrictedTaskId}',
               array['${restrictedTaskId}'::uuid],
               (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
               gen_random_uuid(), now() + interval '10 minutes', now(), now())
       returning id, lease_token`,
    )
    const followUpId = follow[0].id
    const leaseToken = follow[0].lease_token

    type Ctx = { predecessors: { sourceReportId: string; text: string }[] }
    const agentCtx = await call<Ctx>('agent', 'public.v1_get_task_context', `'${followUpId}', '${leaseToken}'`)
    expect(agentCtx.ok, JSON.stringify(agentCtx)).toBe(true)
    expect(agentCtx.data.predecessors).toEqual([])

    const adminCtx = await call<Ctx>('admin', 'public.v1_get_task_context', `'${followUpId}', '${leaseToken}'`)
    expect(adminCtx.ok, JSON.stringify(adminCtx)).toBe(true)
    expect(adminCtx.data.predecessors.map((p) => p.sourceReportId)).toContain(secretResult)
  })
  it('R2b: keeps a restricted report body out of the agent lease context for an open task', async () => {
    const thread = await query<{ id: string }>(
      `insert into app_private.entities (kind, role, status, name)
       values ('thread', 'agent', 'active', '본문 제한 스레드')
       returning id`,
    )
    const threadId = thread[0].id
    const openTask = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, payload, thread_id, depends_on, created_at, updated_at)
       values ('제한 없는 선행', 'EXECUTE', 'done', 50, '{}'::jsonb,
               '${threadId}', '{}'::uuid[], now(), now())
       returning id`,
    )
    const openTaskId = openTask[0].id
    await query(`update app_private.tasks set root_task_id = '${openTaskId}' where id = '${openTaskId}'`)
    const secretBody = await insertReportA15({
      summary: '일감은 공개지만 보고서 본문은 관리자 전용',
      restricted: true,
      taskId: openTaskId,
    })
    const follow = await query<{ id: string; lease_token: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, payload, thread_id, root_task_id, depends_on,
          claimed_by, lease_token, locked_until, created_at, updated_at)
       values ('후속 업무', 'EXECUTE', 'claimed', 50, '{}'::jsonb, '${threadId}', '${openTaskId}',
               array['${openTaskId}'::uuid],
               (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
               gen_random_uuid(), now() + interval '10 minutes', now(), now())
       returning id, lease_token`,
    )
    const followUpId = follow[0].id
    const leaseToken = follow[0].lease_token

    type Ctx = { predecessors: { sourceReportId: string; text: string }[] }
    const agentCtx = await call<Ctx>('agent', 'public.v1_get_task_context', `'${followUpId}', '${leaseToken}'`)
    expect(agentCtx.ok, JSON.stringify(agentCtx)).toBe(true)
    expect(agentCtx.data.predecessors).toEqual([])

    const adminCtx = await call<Ctx>('admin', 'public.v1_get_task_context', `'${followUpId}', '${leaseToken}'`)
    expect(adminCtx.ok, JSON.stringify(adminCtx)).toBe(true)
    expect(adminCtx.data.predecessors.map((p) => p.sourceReportId)).toContain(secretBody)
    expect(adminCtx.data.predecessors.map((p) => p.text).join('\n')).toContain('보고서 본문은 관리자 전용')
  })
})

// A13 — 기본 임대 간격 60분 (EXECUTE 222bb013)
//   claim 직후 leaseExpiresAt ≈ +60분, 연장도 60분씩, 임대 시작 +상한(기본 설정 실효 100분 — policy_limit clamp)은 그대로.
// ---------------------------------------------------------------------------
describe('A13 default lease interval', () => {
  it('claims with a 60-minute lease', async () => {
    const taskId = await createTask('임대 60분')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok).toBe(true)

    const minutes =
      (new Date(claimed.data.leaseExpiresAt).getTime() - Date.now()) / 60000
    expect(minutes).toBeGreaterThan(58)
    expect(minutes).toBeLessThan(62)

    // 저장값도 60분이고, 최대 시간(선언 120분·clamp 실효 100분)은 바뀌지 않았다.
    const stored = await query<{ lease_started_at: string; locked_until: string }>(
      `select lease_started_at, locked_until from app_private.tasks where id = '${taskId}'`,
    )
    const span =
      (new Date(stored[0].locked_until).getTime() -
        new Date(stored[0].lease_started_at).getTime()) /
      60000
    expect(Math.round(span)).toBe(60)
  })

  it('extends by 60 minutes per heartbeat and clamps at the stored 100-minute maximum', async () => {
    const taskId = await createTask('임대 연장 60분')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok).toBe(true)

    const beat = await call<{
      leaseExpiresAt: string
      leaseMaxAt: string
      heartbeatCount: number
    }>('agent', 'public.v1_heartbeat_lease', `'${taskId}'`)
    expect(beat.ok).toBe(true)
    expect(beat.data.heartbeatCount).toBe(1)
    const extended =
      (new Date(beat.data.leaseExpiresAt).getTime() - Date.now()) / 60000
    expect(extended).toBeGreaterThan(58)
    expect(extended).toBeLessThan(62)

    // 상한 근처: 연장은 임대 시작 + 최대 상한(기본 100분 — policy_limit clamp)으로 잘린다.
    await query(
      `update app_private.tasks
          set lease_started_at = now() - interval '95 minutes',
              locked_until = now() + interval '5 minutes'
        where id = '${taskId}'`,
    )
    const nearMax = await call<{ leaseExpiresAt: string; leaseMaxAt: string }>(
      'agent',
      'public.v1_heartbeat_lease',
      `'${taskId}'`,
    )
    expect(nearMax.ok, JSON.stringify(nearMax)).toBe(true)
    expect(new Date(nearMax.data.leaseExpiresAt).getTime()).toBe(
      new Date(nearMax.data.leaseMaxAt).getTime(),
    )

    // 상한을 넘긴 뒤에는 더 연장하지 않는다.
    await query(
      `update app_private.tasks set lease_started_at = now() - interval '101 minutes' where id = '${taskId}'`,
    )
    const tooLate = await call<{ reason?: string }>(
      'agent',
      'public.v1_heartbeat_lease',
      `'${taskId}'`,
    )
    expect(tooLate.ok).toBe(false)
    expect(tooLate.code).toBe('CONFLICT')
    expect(tooLate.data.reason).toBe('LEASE_MAX_REACHED')
  })

  it('still lets an active policy row override the default', async () => {
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.lease_interval_minutes', 'limit', 'active', 1, '{"max":30}'::jsonb)`,
    )
    const taskId = await createTask('임대 정책 30분')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok).toBe(true)
    const minutes =
      (new Date(claimed.data.leaseExpiresAt).getTime() - Date.now()) / 60000
    expect(minutes).toBeGreaterThan(28)
    expect(minutes).toBeLessThan(32)
  })

  it('never leases past lease_max_minutes when the interval default exceeds the cap', async () => {
    // 큐 풀(황우석) 지적 재현: 상한 30분 · 간격 override 없음(기본 60분).
    await query(
      `delete from app_private.policies where policy_key = 'limit.lease_interval_minutes'`,
    )
    await query(
      `insert into app_private.policies (policy_key, kind, state, version, data)
       values ('limit.lease_max_minutes', 'limit', 'active', 1, '{"max":30}'::jsonb)`,
    )

    const taskId = await createTask('임대 상한 30분')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)

    // 최초 선점이 상한을 넘지 않고, 응답의 두 시각이 같은 상한을 가리킨다.
    const expiresAt = new Date(claimed.data.leaseExpiresAt).getTime()
    const maxAt = new Date(claimed.data.leaseMaxAt).getTime()
    expect(expiresAt).toBeLessThanOrEqual(maxAt)
    expect((maxAt - expiresAt) / 60000).toBeLessThan(1)

    const stored = await query<{ lease_started_at: string; locked_until: string }>(
      `select lease_started_at, locked_until from app_private.tasks where id = '${taskId}'`,
    )
    const span =
      (new Date(stored[0].locked_until).getTime() -
        new Date(stored[0].lease_started_at).getTime()) /
      60000
    expect(Math.round(span)).toBe(30)

    // 연장도 상한을 넘지 않는다.
    const beat = await call<{ leaseExpiresAt: string; leaseMaxAt: string }>(
      'agent',
      'public.v1_heartbeat_lease',
      `'${taskId}'`,
    )
    expect(beat.ok, JSON.stringify(beat)).toBe(true)
    expect(new Date(beat.data.leaseExpiresAt).getTime()).toBeLessThanOrEqual(
      new Date(beat.data.leaseMaxAt).getTime(),
    )
  })
})

// ---------------------------------------------------------------------------
// A19 — 쓰기 응답에서도 restrictedToAdmin 일감 payload 를 agent 에게서 가린다 (EXECUTE 4c1377aa)
//   claim·claim_next 는 agent 에게 restricted 일감을 주지 않고(존재도 숨김),
//   이미 임대된 일감이 나중에 restricted 로 바뀌면 heartbeat·실패 보고 응답의 payload 만 가린다.
// ---------------------------------------------------------------------------
describe('A19 write-response masking', () => {
  const restrictedPayload = `'{"objective":"관리자 전용 목표","constraints":["관리자 전용 제약"],"acceptance":["관리자 전용 제출 조건"],"restrictedToAdmin":true}'::jsonb`

  async function insertTaskA19(title: string, payload = `'{}'::jsonb`): Promise<string> {
    const rows = await query<{ id: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload, created_at, updated_at)
       values ('${title}', 'EXECUTE', 'open', 50, ${payload}, now(), now())
       returning id`,
    )
    return rows[0].id
  }

  it('rejects an agent claim of a restricted task by id and leaves it open', async () => {
    const taskId = await insertTaskA19('관리자 전용 일감', restrictedPayload)

    const denied = await claimTask(taskId, 'agent')
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('NOT_FOUND')
    expect(JSON.stringify(denied)).not.toContain('관리자 전용 제약')

    const stored = await query<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from app_private.tasks where id = '${taskId}'`,
    )
    expect(stored[0].status).toBe('open')
    expect(stored[0].claimed_by).toBeNull()
  })

  it('lets the admin claim the same restricted task with its payload', async () => {
    const taskId = await insertTaskA19('관리자 전용 일감 (관리자)', restrictedPayload)

    const claimed = await claimTask(taskId, 'admin')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task.payload).toMatchObject({
      restrictedToAdmin: true,
      constraints: ['관리자 전용 제약'],
    })
  })

  it('masks payload on heartbeat and failure responses after the lease becomes restricted', async () => {
    const { taskId, token } = await claimedTaskWithToken('나중에 제한되는 일감')

    // 표식이 없을 때는 지금처럼 payload 가 그대로 보인다.
    const before = await call<{ task: { payload: unknown } }>(
      'agent',
      'public.v1_heartbeat_lease',
      `'${taskId}'`,
    )
    expect(before.ok, JSON.stringify(before)).toBe(true)
    expect(before.data.task.payload).toEqual({})

    // 임대 중에 관리자가 restrictedToAdmin 표식을 붙인다.
    await query(`update app_private.tasks set payload = ${restrictedPayload} where id = '${taskId}'`)

    const beat = await call<{ task: { payload: unknown; heartbeatCount: number } }>(
      'agent',
      'public.v1_heartbeat_lease',
      `'${taskId}'`,
    )
    expect(beat.ok, JSON.stringify(beat)).toBe(true)
    expect(beat.data.task.heartbeatCount).toBeGreaterThan(0)
    expect(beat.data.task.payload).toBeNull()
    expect(JSON.stringify(beat)).not.toContain('관리자 전용 제약')

    const failed = await reportFailure('agent', taskId, token, 'TRANSIENT_NETWORK', '일시적 네트워크 오류')
    expect(failed.ok, JSON.stringify(failed)).toBe(true)
    expect(failed.data.task.payload).toBeNull()
    expect(JSON.stringify(failed)).not.toContain('관리자 전용 제약')
    // 임대·재시도 흐름은 그대로다.
    expect(failed.data.fromStatus).toBe('claimed')
    expect(failed.data.toStatus).toBe('open')
  })

  it('skips restricted tasks for an agent claim_next but not for the admin', async () => {
    await insertTaskA19('관리자 전용 다음 일감', restrictedPayload)

    const agentNext = await call('agent', 'public.v1_claim_next_task')
    expect(agentNext.ok).toBe(false)
    expect(agentNext.code).toBe('NO_ELIGIBLE_TASK')
    expect(JSON.stringify(agentNext)).not.toContain('관리자 전용 제약')

    const adminNext = await call<{ task: { id: string; payload: { restrictedToAdmin?: boolean } } }>(
      'admin',
      'public.v1_claim_next_task',
    )
    expect(adminNext.ok, JSON.stringify(adminNext)).toBe(true)
    expect(adminNext.data.task.payload.restrictedToAdmin).toBe(true)
  })

  it('leaves a non-restricted claim response unchanged for the agent', async () => {
    const taskId = await insertTaskA19('공개 일감')

    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task.payload).toEqual({})
  })

  it('does not replay a stored claim response once the task becomes restricted', async () => {
    const taskId = await insertTaskA19('재생 전에는 공개였던 일감')
    const requestId = crypto.randomUUID()

    const first = await call<{ task: { id: string; payload: unknown } }>(
      'agent',
      'public.v1_claim_next_task',
      `'${requestId}'::uuid`,
    )
    expect(first.ok, JSON.stringify(first)).toBe(true)
    expect(first.data.task.id).toBe(taskId)

    await query(`update app_private.tasks set payload = ${restrictedPayload} where id = '${taskId}'`)

    const replay = await call('agent', 'public.v1_claim_next_task', `'${requestId}'::uuid`)
    expect(replay.ok).toBe(false)
    expect(replay.code).toBe('NOT_FOUND')
    expect(JSON.stringify(replay)).not.toContain('관리자 전용 제약')
    expect(JSON.stringify(replay)).not.toContain('관리자 전용 목표')
  })

  it('refuses a restricted claim even with a request id, before the idempotency record', async () => {
    const taskId = await insertTaskA19('관리자 전용 일감 (request id)', restrictedPayload)
    const requestId = crypto.randomUUID()

    const denied = await call('agent', 'public.v1_claim_task', `'${taskId}', '${requestId}'::uuid`)
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('NOT_FOUND')

    const stored = await query<{ n: number }>(
      `select count(*)::int as n from app_private.idempotency_keys where actor_entity_id = (select id from app_private.entities where auth_user_id = '${AGENT_UID}')`,
    )
    expect(stored[0].n).toBe(0)
  })

  it('keeps an empty fixed search_path on the redefined write RPCs', async () => {
    const rows = await query<{ fn: string; config: string[] | null }>(
      `select p.proname as fn, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('v1_claim_task', 'v1_claim_next_task')
        order by p.proname`,
    )
    expect(rows.length).toBe(2)
    for (const row of rows) {
      expect(row.config ?? []).toContain('search_path=""')
    }
  })
})

// ---------------------------------------------------------------------------
// A21 — 코딩 로드밸런싱(머스크 + 뮤즈)과 교차검증(자기 코드 자기 리뷰 금지)
// ---------------------------------------------------------------------------
describe('A21 coding pool and cross review', () => {
  const CODER = AGENT_UID // 머스크(msk) 자리
  const MUSE = AGENT2_UID // 뮤즈(js·kn) 자리
  let CODER_ENTITY = ''
  let MUSE_ENTITY = ''

  const CODING_CAPS = ['develop', 'code_change', 'pr_create', 'bug_fix']

  async function setCaps(uid: string, caps: string[]): Promise<void> {
    await query(
      `update app_private.entities
          set meta = jsonb_build_object('capabilities', '${JSON.stringify(caps)}'::jsonb)
        where auth_user_id = '${uid}'`,
    )
  }

  interface TaskInput {
    title?: string
    caps?: string[]
    status?: string
    kind?: string
    claimedBy?: string | null
    assignedTo?: string | null
    parentId?: string | null
    dependsOn?: string[]
    payload?: Record<string, unknown>
    verificationTarget?: string | null
  }

  async function insertTask(over: TaskInput): Promise<string> {
    const id = crypto.randomUUID()
    const caps = over.caps ?? []
    const capsSql = caps.length
      ? `array[${caps.map((c) => `'${c}'`).join(', ')}]::text[]`
      : `'{}'::text[]`
    const depsSql = (over.dependsOn ?? []).length
      ? `array[${(over.dependsOn ?? []).map((d) => `'${d}'::uuid`).join(', ')}]::uuid[]`
      : `'{}'::uuid[]`
    const payload = JSON.stringify(over.payload ?? {})
    await query(
      `insert into app_private.tasks
         (id, title, kind, status, priority, required_capabilities, depends_on,
          claimed_by, assigned_to, parent_task_id, verification_target_task_id, payload)
       values
         ('${id}', '${over.title ?? 'A21 업무'}', '${over.kind ?? 'EXECUTE'}', '${over.status ?? 'open'}',
          50, ${capsSql}, ${depsSql},
          ${over.claimedBy ? `'${over.claimedBy}'::uuid` : 'null'},
          ${over.assignedTo ? `'${over.assignedTo}'::uuid` : 'null'},
          ${over.parentId ? `'${over.parentId}'::uuid` : 'null'},
          ${over.verificationTarget ? `'${over.verificationTarget}'::uuid` : 'null'},
          '${payload}'::jsonb)`,
    )
    return id
  }

  async function eligible(uid: string, taskId: string): Promise<boolean> {
    const rows = await query<{ e: boolean }>(
      `select app_private.claim_task_eligible(e, t) as e
         from app_private.entities e, app_private.tasks t
        where e.auth_user_id = '${uid}' and t.id = '${taskId}'`,
    )
    return rows[0].e
  }

  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  beforeEach(async () => {
    await setCaps(CODER, [...CODING_CAPS, 'code_review_muse'])
    await setCaps(MUSE, [...CODING_CAPS, 'code_review_muse'])
    await setCaps(LMB_UID, ['collect_all', 'channel_scrape']) // 부이 자리: 코딩·리뷰 역량 없음
    CODER_ENTITY = await entityIdOf(CODER)
    MUSE_ENTITY = await entityIdOf(MUSE)
  })

  it('opens a coding task to the whole coder pool (msk·muse) and to nobody else', async () => {
    const taskId = await insertTask({ title: '코딩 풀 일감', caps: ['develop', 'code_change'] })
    expect(await eligible(CODER, taskId)).toBe(true)
    expect(await eligible(MUSE, taskId)).toBe(true)
    expect(await eligible(LMB_UID, taskId)).toBe(false) // 부이 풀은 코딩 역량이 없다
    expect(await eligible(ADMIN_UID, taskId)).toBe(true)
  })

  it('refuses the coder of the change under review and keeps the other coders', async () => {
    const coding = await insertTask({
      title: '머스크가 고친 PR',
      caps: ['develop', 'code_change'],
      status: 'done',
      claimedBy: CODER_ENTITY,
    })
    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀)',
      caps: ['code_review_muse'],
      dependsOn: [coding],
    })

    expect(await eligible(CODER, review)).toBe(false) // A 가 코딩하면 A 는 리뷰 불가
    expect(await eligible(MUSE, review)).toBe(true) // B·C 는 리뷰 가능
    expect(await eligible(ADMIN_UID, review)).toBe(true)
  })

  it('flips the exclusion when the muse wrote the change', async () => {
    const coding = await insertTask({
      title: '뮤즈가 고친 PR',
      caps: ['develop', 'code_change'],
      status: 'done',
      claimedBy: MUSE_ENTITY,
    })
    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀)',
      caps: ['code_review_muse'],
      dependsOn: [coding],
    })

    expect(await eligible(MUSE, review)).toBe(false)
    expect(await eligible(CODER, review)).toBe(true)
  })

  it('uses the parent coding task after the dependency is cleared on release', async () => {
    const coding = await insertTask({
      title: '[충돌 해결] PR #480',
      caps: ['develop', 'code_change', 'pr_create'],
      status: 'submitted',
      claimedBy: MUSE_ENTITY,
    })
    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀): [충돌 해결] PR #480',
      caps: ['code_review_muse'],
      parentId: coding,
      dependsOn: [],
      payload: { reviewOf: coding, prNumber: 480 },
    })

    expect(await eligible(MUSE, review)).toBe(false)
    expect(await eligible(CODER, review)).toBe(true)
  })

  it('uses payload.fixTaskId when the fix task is linked directly', async () => {
    const fix = await insertTask({
      title: '[자동 수정 R1] PR #481',
      caps: ['develop', 'code_change'],
      status: 'submitted',
      claimedBy: CODER_ENTITY,
    })
    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀): PR #481 수정본 재검토',
      caps: ['code_review_muse'],
      payload: { fixTaskId: fix, prNumber: 481 },
    })

    expect(await eligible(CODER, review)).toBe(false)
    expect(await eligible(MUSE, review)).toBe(true)
  })

  it('falls back to the most recent coding task of the same PR', async () => {
    const older = await insertTask({
      title: 'PR #482 원 변경',
      caps: ['develop', 'code_change'],
      status: 'done',
      claimedBy: CODER_ENTITY,
      payload: { prNumber: 482 },
    })
    await query(`update app_private.tasks set updated_at = now() - interval '2 hours' where id = '${older}'`)
    const newest = await insertTask({
      title: 'PR #482 자동 수정',
      caps: ['develop', 'code_change'],
      status: 'submitted',
      claimedBy: MUSE_ENTITY,
      payload: { prNumber: 482 },
    })
    expect(newest).not.toBe(older)

    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀): PR #482',
      caps: ['code_review_muse'],
      payload: { prNumber: 482 },
    })

    expect(await eligible(MUSE, review)).toBe(false) // 가장 최근 코딩한 실행자
    expect(await eligible(CODER, review)).toBe(true) // 그 전 라운드 작성자는 리뷰 가능
  })

  it('keeps an unrelated task with no coding link open to everyone with the capability', async () => {
    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀): 링크 없는 리뷰',
      caps: ['code_review_muse'],
    })
    expect(await eligible(CODER, review)).toBe(true)
    expect(await eligible(MUSE, review)).toBe(true)
  })

  it('applies the same ban to a VERIFY review that targets a coding task', async () => {
    const coding = await insertTask({
      title: '검증 대상 코딩',
      caps: ['develop', 'code_change'],
      status: 'submitted',
      claimedBy: CODER_ENTITY,
    })
    const verify = await insertTask({
      title: 'VERIFY — 코딩 결과 검증(리뷰 역량)',
      kind: 'VERIFY',
      caps: ['code_review_muse'],
      verificationTarget: coding,
    })
    expect(await eligible(CODER, verify)).toBe(false)
    expect(await eligible(MUSE, verify)).toBe(true)
  })

  it('leaves the P4 VERIFY self-verification rule at submit time', async () => {
    // 리뷰 역량이 없는 일반 VERIFY 는 예전처럼 수령할 수 있고, 제출에서 독립성이 판정된다.
    const coding = await insertTask({
      title: '검증 대상 코딩 2',
      caps: ['develop', 'code_change'],
      status: 'submitted',
      claimedBy: CODER_ENTITY,
    })
    const verify = await insertTask({
      title: 'VERIFY — 일반 검증',
      kind: 'VERIFY',
      caps: [],
      verificationTarget: coding,
    })
    expect(await eligible(CODER, verify)).toBe(true)
  })

  it('rejects the coder at claim time and lets the other coder claim the same review', async () => {
    const coding = await insertTask({
      title: '머스크 PR #483',
      caps: ['develop', 'code_change'],
      status: 'done',
      claimedBy: CODER_ENTITY,
    })
    const review = await insertTask({
      title: 'PR 리뷰(뮤즈 풀): PR #483',
      caps: ['code_review_muse'],
      dependsOn: [coding],
    })

    const refused = await claimTask(review, 'agent')
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('FORBIDDEN')
    expect((refused.data as { reason?: string }).reason).toBe('TASK_NOT_ELIGIBLE')

    const rows = await query<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from app_private.tasks where id = '${review}'`,
    )
    expect(rows[0].status).toBe('open')
    expect(rows[0].claimed_by).toBeNull()

    const claimed = await claimTask(review, 'agent2')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
  })

  it('skips the self-review task when pick-next chooses for the coder', async () => {
    const coding = await insertTask({
      title: '머스크 PR #484',
      caps: ['develop', 'code_change'],
      status: 'done',
      claimedBy: CODER_ENTITY,
    })
    await insertTask({
      title: 'PR 리뷰(뮤즈 풀): PR #484',
      caps: ['code_review_muse'],
      dependsOn: [coding],
    })

    const picked = await call<{ reason?: string }>('agent', 'public.v1_claim_next_task')
    expect(picked.ok).toBe(false)
    expect(picked.code).toBe('NO_ELIGIBLE_TASK')

    const pickedMuse = await call<{ task: { id: string } }>('agent2', 'public.v1_claim_next_task')
    expect(pickedMuse.ok, JSON.stringify(pickedMuse)).toBe(true)
  })

  it('routes a coding task to the muse through pick-next (load balancing)', async () => {
    await insertTask({ title: '코딩 풀 일감 #2', caps: ['develop', 'code_change'] })
    const picked = await call<{ task: { id: string } }>('agent2', 'public.v1_claim_next_task')
    expect(picked.ok, JSON.stringify(picked)).toBe(true)
  })
})

describe('A22 restricted replay guard', () => {
  const restrictedPayload = `'{"objective":"관리자 전용 목표","constraints":["관리자 전용 제약"],"acceptance":["관리자 전용 제출 조건"],"restrictedToAdmin":true}'::jsonb`

  async function insertTaskA22(title: string, payload = `'{}'::jsonb`): Promise<string> {
    const rows = await query<{ id: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload, created_at, updated_at)
       values ('${title}', 'EXECUTE', 'open', 50, ${payload}, now(), now())
       returning id`,
    )
    return rows[0].id
  }

  async function markRestricted(taskId: string): Promise<void> {
    await query(`update app_private.tasks set payload = ${restrictedPayload} where id = '${taskId}'`)
  }

  /** 관리자 세션 없이 claim_task_impl 만 직접 호출해 잠금 이후 재검사 경로를 본다. */
  async function callClaimImpl(taskId: string, sub: string): Promise<Envelope> {
    await db.exec(`set request.jwt.claim.sub = '${sub}';`)
    try {
      const rows = await query<{ r: Envelope }>(
        `select app_private.claim_task_impl(app_private.current_entity(), '${taskId}') as r`,
      )
      return rows[0].r
    } finally {
      await db.exec(`set request.jwt.claim.sub = '';`)
    }
  }

  it('masks a heartbeat replay after the task becomes restricted and does not repeat the transition', async () => {
    const { taskId } = await claimedTaskWithToken('재생 마스킹 heartbeat')
    const requestId = crypto.randomUUID()

    const first = await heartbeat(taskId, 'agent', { note: '진행 중', requestId })
    expect(first.ok, JSON.stringify(first)).toBe(true)
    expect(first.data.replayed).toBeUndefined()
    expect(first.data.task.payload).toEqual({})
    const countAfterFirst = first.data.task.heartbeatCount

    await markRestricted(taskId)

    const replay = await heartbeat(taskId, 'agent', { note: '진행 중', requestId })
    expect(replay.ok, JSON.stringify(replay)).toBe(true)
    expect(replay.replayed).toBe(true)
    expect(replay.data.task.payload).toBeNull()
    expect(JSON.stringify(replay)).not.toContain('관리자 전용')
    // 저장 응답의 다른 필드는 그대로이고, 하트비트 상태 전이가 다시 실행되지 않는다.
    expect(replay.data.task.heartbeatCount).toBe(countAfterFirst)
    expect(replay.data.leaseExpiresAt).toBe(first.data.leaseExpiresAt)
    expect(replay.data.checkpointSaved).toBe(first.data.checkpointSaved)

    const stored = await query<{ heartbeat_count: number }>(
      `select heartbeat_count from app_private.tasks where id = '${taskId}'`,
    )
    expect(stored[0].heartbeat_count).toBe(countAfterFirst)
  })

  it('masks a failure-report replay after the task becomes restricted and keeps from/to status', async () => {
    const { taskId, token } = await claimedTaskWithToken('재생 마스킹 실패 보고')
    const requestId = crypto.randomUUID()

    const first = await reportFailure('agent', taskId, token, 'TRANSIENT_NETWORK', '일시적 네트워크 오류', {
      requestId,
    })
    expect(first.ok, JSON.stringify(first)).toBe(true)
    expect(first.data.task.payload).toEqual({})
    expect(first.data.toStatus).toBe('open')

    await markRestricted(taskId)

    const replay = await reportFailure('agent', taskId, token, 'TRANSIENT_NETWORK', '일시적 네트워크 오류', {
      requestId,
    })
    expect(replay.ok, JSON.stringify(replay)).toBe(true)
    expect(replay.replayed).toBe(true)
    expect(replay.data.task.payload).toBeNull()
    expect(JSON.stringify(replay)).not.toContain('관리자 전용')
    expect(replay.data.fromStatus).toBe(first.data.fromStatus)
    expect(replay.data.toStatus).toBe('open')
    expect(replay.data.attemptCount).toBe(first.data.attemptCount)
  })

  it('masks a stored error response replayed by an agent after the task becomes restricted', async () => {
    const taskId = await createTask('재생 마스킹 제출 오류')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    await submitWithRequest(taskId, null)

    const requestId = crypto.randomUUID()
    const duplicate = await submitWithRequest(taskId, requestId)
    expect(duplicate.ok).toBe(false)
    expect(duplicate.code).toBe('CONFLICT')
    expect(JSON.stringify(duplicate)).toContain('payload')
    expect((duplicate as unknown as Envelope<{ task: { payload: unknown } }>).data.task.payload).toEqual({})

    await markRestricted(taskId)

    const replay = await submitWithRequest(taskId, requestId)
    expect(replay.replayed).toBe(true)
    expect((replay as unknown as Envelope<{ task: { payload: unknown } }>).data.task.payload).toBeNull()
    expect(JSON.stringify(replay)).not.toContain('관리자 전용 제약')
  })

  it('leaves an admin replay unchanged', async () => {
    const taskId = await insertTaskA22('관리자 재생', restrictedPayload)
    const claimed = await claimTask(taskId, 'admin')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)

    const requestId = crypto.randomUUID()
    const first = await heartbeat(taskId, 'admin', { note: '관리자 진행', requestId })
    expect(first.ok, JSON.stringify(first)).toBe(true)
    expect(first.data.task.payload).toMatchObject({ restrictedToAdmin: true })

    const replay = await heartbeat(taskId, 'admin', { note: '관리자 진행', requestId })
    expect(replay.ok, JSON.stringify(replay)).toBe(true)
    expect(replay.replayed).toBe(true)
    expect(replay.data.task.payload).toMatchObject({
      restrictedToAdmin: true,
      constraints: ['관리자 전용 제약'],
    })
  })

  it('re-checks the restriction after the row lock so a racing marker still blocks the claim', async () => {
    const taskId = await insertTaskA22('잠금 이후 재검사')
    await markRestricted(taskId)

    // v1_claim_task 입구의 선행 검사를 거치지 않는 경로로도 잠금 이후 재검사가 거절한다.
    const denied = await callClaimImpl(taskId, AGENT_UID)
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('NOT_FOUND')
    expect(JSON.stringify(denied)).not.toContain('관리자 전용')

    const stored = await query<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from app_private.tasks where id = '${taskId}'`,
    )
    expect(stored[0].status).toBe('open')
    expect(stored[0].claimed_by).toBeNull()

    const adminClaim = await callClaimImpl(taskId, ADMIN_UID)
    expect(adminClaim.ok, JSON.stringify(adminClaim)).toBe(true)
  })

  it('leaves non-restricted replays unchanged', async () => {
    const { taskId } = await claimedTaskWithToken('공개 재생')
    const requestId = crypto.randomUUID()

    const first = await heartbeat(taskId, 'agent', { note: '공개 진행', requestId })
    expect(first.ok, JSON.stringify(first)).toBe(true)
    expect(first.data.task.payload).toEqual({})

    const replay = await heartbeat(taskId, 'agent', { note: '공개 진행', requestId })
    expect(replay.ok, JSON.stringify(replay)).toBe(true)
    expect(replay.replayed).toBe(true)
    expect(replay.data).toEqual(first.data)
  })

  it('keeps a fixed empty search_path on the redefined functions', async () => {
    const rows = await query<{ fn: string; config: string[] | null }>(
      `select p.proname as fn, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private'
          and p.proname in ('idempotency_begin', 'claim_task_impl', 'mask_replayed_task_payload')
        order by p.proname`,
    )
    expect(rows.length).toBe(3)
    for (const row of rows) {
      expect(row.config ?? []).toContain('search_path=""')
    }
  })
})

describe('A23 claim re-entry restriction guard', () => {
  const restrictedPayload = `'{"objective":"관리자 전용 목표","constraints":["관리자 전용 제약"],"restrictedToAdmin":true}'::jsonb`

  async function insertTaskA23(title: string, payload = `'{}'::jsonb`): Promise<string> {
    const rows = await query<{ id: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload, created_at, updated_at)
       values ('${title}', 'EXECUTE', 'open', 50, ${payload}, now(), now())
       returning id`,
    )
    return rows[0].id
  }

  async function leaseOf(taskId: string): Promise<{ locked_until: string; version: number; claimed_by: string | null }> {
    const rows = await query<{ locked_until: string; version: number; claimed_by: string | null }>(
      `select locked_until, version, claimed_by from app_private.tasks where id = '${taskId}'`,
    )
    return rows[0]
  }

  it('rejects an agent re-entry through v1_claim_task once the lease becomes restricted and leaves the lease untouched', async () => {
    const { taskId } = await claimedTaskWithToken('재접속 제한 일감')
    const before = await leaseOf(taskId)

    // A19 선행 검사와 잠금 사이에 관리자가 표식을 붙인 경쟁의 종료 상태.
    await query(`update app_private.tasks set payload = ${restrictedPayload} where id = '${taskId}'`)

    // 이 경로는 v1_claim_task 의 A19 선행 검사에서 거절된다(구현의 잠금 후 재검사보다 앞).
    // 잠금 후 재검사 자체는 아래 claim_task_impl 직접 호출 테스트가 고정한다.
    const again = await claimTask(taskId, 'agent')
    expect(again.ok).toBe(false)
    expect(again.code).toBe('NOT_FOUND')
    expect(JSON.stringify(again)).not.toContain('관리자 전용')

    const after = await leaseOf(taskId)
    expect(new Date(after.locked_until).getTime()).toBe(new Date(before.locked_until).getTime())
    expect(after.version).toBe(before.version)
    expect(after.claimed_by).toBe(before.claimed_by)
  })

  it('rejects an agent re-entry inside claim_task_impl after the lease becomes restricted (A23 R1)', async () => {
    const { taskId } = await claimedTaskWithToken('재접속 직접 호출 일감')
    const before = await leaseOf(taskId)
    await query(`update app_private.tasks set payload = ${restrictedPayload} where id = '${taskId}'`)

    // A19 선행 검사를 지나 잠금을 잡은 뒤의 재접속 분기를 직접 실행한다. 재접속 조회의
    // `for update` 와 잠금 뒤 재검사가 빠지면 이 호출이 OK/reconnected=true 로 돌아온다.
    await db.exec(`set request.jwt.claim.sub = '${AGENT_UID}';`)
    const rows = await query<{ r: Envelope }>(
      `select app_private.claim_task_impl(app_private.current_entity(), '${taskId}') as r`,
    )
    await db.exec(`set request.jwt.claim.sub = '';`)

    expect(rows[0].r.ok).toBe(false)
    expect(rows[0].r.code).toBe('NOT_FOUND')
    expect((rows[0].r.data as { field?: string }).field).toBe('p_task_id')
    expect(JSON.stringify(rows[0].r)).not.toContain('관리자 전용')

    const after = await leaseOf(taskId)
    expect(new Date(after.locked_until).getTime()).toBe(new Date(before.locked_until).getTime())
    expect(after.version).toBe(before.version)
    expect(after.claimed_by).toBe(before.claimed_by)
  })

  it('lets the agent re-enter the same lease after the restriction is lifted (A23 R2)', async () => {
    const { taskId } = await claimedTaskWithToken('재접속 제한 해제 일감')
    const before = await leaseOf(taskId)

    // 제한 중에는 재접속이 거절되고(위 R1 직접 호출 테스트), 표식을 걷으면 같은 임대로
    // 다시 들어갈 수 있어야 한다 — 거절이 임대를 깨뜨리거나 영구 차단으로 남지 않음을 고정한다.
    await query(`update app_private.tasks set payload = ${restrictedPayload} where id = '${taskId}'`)
    const denied = await claimTask(taskId, 'agent')
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('NOT_FOUND')

    await query(
      `update app_private.tasks set payload = payload - 'restrictedToAdmin' where id = '${taskId}'`,
    )
    const again = await claimTask(taskId, 'agent')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect((again.data as { reconnected?: boolean }).reconnected).toBe(true)
    expect(again.data.task.id).toBe(taskId)
    expect(again.data.task.payload).not.toHaveProperty('restrictedToAdmin')

    const after = await leaseOf(taskId)
    expect(new Date(after.locked_until).getTime()).toBe(new Date(before.locked_until).getTime())
    expect(after.version).toBe(before.version)
    expect(after.claimed_by).toBe(before.claimed_by)
  })

  it('lets the admin re-enter the same restricted lease with its payload', async () => {
    const taskId = await insertTaskA23('관리자 재접속', restrictedPayload)
    const first = await claimTask(taskId, 'admin')
    expect(first.ok, JSON.stringify(first)).toBe(true)

    const again = await claimTask(taskId, 'admin')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect((again.data as { reconnected?: boolean }).reconnected).toBe(true)
    expect(again.data.task.payload).toMatchObject({
      restrictedToAdmin: true,
      constraints: ['관리자 전용 제약'],
    })
  })

  it('keeps a non-restricted re-entry response the same', async () => {
    const taskId = await createTask('공개 재접속')
    const first = await claimTask(taskId, 'agent')
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const before = await leaseOf(taskId)

    const again = await claimTask(taskId, 'agent')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect((again.data as { reconnected?: boolean }).reconnected).toBe(true)
    expect(again.data.task.id).toBe(taskId)
    expect(again.data.leaseExpiresAt).toBe(first.data.leaseExpiresAt)
    expect(again.data.task.payload).toEqual({})

    const after = await leaseOf(taskId)
    expect(new Date(after.locked_until).getTime()).toBe(new Date(before.locked_until).getTime())
    expect(after.version).toBe(before.version)
  })

  it('keeps the A22 post-lock rejection for a new claim of a restricted task', async () => {
    const taskId = await insertTaskA23('새 선점 제한 일감', restrictedPayload)
    await db.exec(`set request.jwt.claim.sub = '${AGENT_UID}';`)
    const rows = await query<{ r: Envelope }>(
      `select app_private.claim_task_impl(app_private.current_entity(), '${taskId}') as r`,
    )
    await db.exec(`set request.jwt.claim.sub = '';`)

    expect(rows[0].r.ok).toBe(false)
    expect(rows[0].r.code).toBe('NOT_FOUND')
    expect(JSON.stringify(rows[0].r)).not.toContain('관리자 전용')

    const stored = await leaseOf(taskId)
    expect(stored.claimed_by).toBeNull()
  })

  it('keeps a fixed search_path on the redefined claim_task_impl', async () => {
    const rows = await query<{ config: string[] | null }>(
      `select p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.proname = 'claim_task_impl'`,
    )
    expect(rows.length).toBe(1)
    expect(rows[0].config ?? []).toContain('search_path=""')
  })
})

describe('A25 capability mismatch exclusion', () => {
  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  async function eligible(uid: string, taskId: string): Promise<boolean> {
    const rows = await query<{ e: boolean }>(
      `select app_private.claim_task_eligible(e, t) as e
         from app_private.entities e, app_private.tasks t
        where e.auth_user_id = '${uid}' and t.id = '${taskId}'`,
    )
    return rows[0].e
  }

  async function insertReview(payload: Record<string, unknown>): Promise<string> {
    const id = crypto.randomUUID()
    await query(
      `insert into app_private.tasks
         (id, title, kind, status, priority, required_capabilities, payload)
       values
         ('${id}', 'PR 리뷰(뮤즈 풀): A25', 'EXECUTE', 'open', 50,
          array['code_review_muse']::text[], '${JSON.stringify(payload)}'::jsonb)`,
    )
    return id
  }

  async function setReviewer(uid: string, email?: string): Promise<void> {
    const meta = email
      ? `jsonb_build_object('capabilities', '["code_review_muse"]'::jsonb, 'email', '${email}')`
      : `'{"capabilities":["code_review_muse"]}'::jsonb`
    await query(`update app_private.entities set meta = ${meta} where auth_user_id = '${uid}'`)
  }

  async function taskRow(taskId: string): Promise<{
    status: string
    attempt_count: number
    assigned_to: string | null
    payload: Record<string, unknown>
  }> {
    const rows = await query<{
      status: string
      attempt_count: number
      assigned_to: string | null
      payload: Record<string, unknown>
    }>(
      `select status, attempt_count, assigned_to, payload
         from app_private.tasks where id = '${taskId}'`,
    )
    return rows[0]
  }

  it('excludes the returning agent, rolls attempt_count back and clears self-assignment', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const taskId = await createTask('A25 반납 제외')
    await query(`update app_private.tasks set assigned_to = '${agentEntity}' where id = '${taskId}'`)

    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task.attemptCount).toBe(1)
    const token = claimed.data.task.leaseToken as string

    const reported = await reportFailure('agent', taskId, token, 'CAPABILITY_MISMATCH', '내 코드라 리뷰 불가')
    expect(reported.ok, JSON.stringify(reported)).toBe(true)
    expect(reported.data.toStatus).toBe('open')
    expect(reported.data.attemptCount).toBe(0)

    const row = await taskRow(taskId)
    expect(row.status).toBe('open')
    expect(row.attempt_count).toBe(0)
    expect(row.assigned_to).toBeNull()
    expect(row.payload.excludedAgentIds).toEqual([agentEntity])

    expect(await eligible(AGENT_UID, taskId)).toBe(false)
    expect(await eligible(AGENT2_UID, taskId)).toBe(true)
    expect(await eligible(ADMIN_UID, taskId)).toBe(true)

    const refused = await claimTask(taskId, 'agent')
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('FORBIDDEN')
    expect((await taskRow(taskId)).status).toBe('open')

    const other = await claimTask(taskId, 'agent2')
    expect(other.ok, JSON.stringify(other)).toBe(true)
  })

  it('does not exhaust the attempt budget and keeps excludedAgentIds deduplicated', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const taskId = await createTask('A25 시도 횟수 비소진')
    await query(`update app_private.tasks set attempt_count = 2 where id = '${taskId}'`)

    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task.attemptCount).toBe(3)
    const reported = await reportFailure(
      'agent',
      taskId,
      claimed.data.task.leaseToken as string,
      'CAPABILITY_MISMATCH',
      '역량 불일치',
    )
    expect(reported.ok, JSON.stringify(reported)).toBe(true)
    expect(reported.data.toStatus).toBe('open') // 되돌린 2 기준이라 failed 가 아니다
    expect((await taskRow(taskId)).attempt_count).toBe(2)

    // 같은 실행자가 다시 반납하는 종료 상태(경쟁·레거시)를 직접 만들어 중복 누적을 본다.
    const token = crypto.randomUUID()
    await query(
      `update app_private.tasks
          set status = 'claimed', claimed_by = '${agentEntity}',
              lease_token = '${token}', attempt_count = 3,
              locked_until = now() + interval '1 hour'
        where id = '${taskId}'`,
    )
    const again = await reportFailure('agent', taskId, token, 'CAPABILITY_MISMATCH', '또 반납')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    const row = await taskRow(taskId)
    expect(row.status).toBe('open')
    expect(row.attempt_count).toBe(2)
    expect(row.payload.excludedAgentIds).toEqual([agentEntity])
  })

  it('lets the admin claim even when the admin id is in excludedAgentIds', async () => {
    const adminEntity = await entityIdOf(ADMIN_UID)
    const taskId = await createTask('A25 관리자 예외')
    await query(
      `update app_private.tasks
          set payload = '{"excludedAgentIds":["${adminEntity}"]}'::jsonb
        where id = '${taskId}'`,
    )
    expect(await eligible(ADMIN_UID, taskId)).toBe(true)
    const claimed = await claimTask(taskId, 'admin')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
  })

  it('keeps other retry failures unchanged (no exclusion, attempt_count kept)', async () => {
    const { taskId, token } = await claimedTaskWithToken('A25 일반 재시도')
    const reported = await reportFailure('agent', taskId, token, 'MISSING_INPUT', '입력 없음')
    expect(reported.ok, JSON.stringify(reported)).toBe(true)
    const row = await taskRow(taskId)
    expect(row.attempt_count).toBe(1)
    expect(row.payload.excludedAgentIds).toBeUndefined()
    const reclaimed = await claimTask(taskId, 'agent')
    expect(reclaimed.ok, JSON.stringify(reclaimed)).toBe(true)
  })

  it('blocks the author named by payload.codingAuthorHandles and ignores unknown handles', async () => {
    await setReviewer(AGENT_UID)
    await setReviewer(AGENT2_UID)
    const review = await insertReview({ codingAuthorHandles: ['agent1', 'no-such-handle'] })
    expect(await eligible(AGENT_UID, review)).toBe(false)
    expect(await eligible(AGENT2_UID, review)).toBe(true)
    expect(await eligible(ADMIN_UID, review)).toBe(true)
  })

  it('blocks the author named by payload.codingAuthorIds and ignores invalid ids', async () => {
    await setReviewer(AGENT_UID)
    await setReviewer(AGENT2_UID)
    const agentEntity = await entityIdOf(AGENT_UID)
    const review = await insertReview({
      codingAuthorIds: [agentEntity, 'not-a-uuid', crypto.randomUUID()],
    })
    expect(await eligible(AGENT_UID, review)).toBe(false)
    expect(await eligible(AGENT2_UID, review)).toBe(true)
  })

  it('blocks the author named by payload.codingAuthorEmails and ignores unknown emails', async () => {
    await setReviewer(AGENT_UID, 'js@muse.com')
    await setReviewer(AGENT2_UID, 'kn@muse.com')
    const review = await insertReview({
      codingAuthorEmails: ['js@muse.com', 'nobody@example.test'],
    })
    expect(await eligible(AGENT_UID, review)).toBe(false)
    expect(await eligible(AGENT2_UID, review)).toBe(true)
  })

  it('does not block anyone for an ambiguous or public mailbox email identity', async () => {
    await setReviewer(AGENT_UID, 'shared@example.test')
    await setReviewer(AGENT2_UID, 'shared@example.test')
    const ambiguous = await insertReview({ codingAuthorEmails: ['shared@example.test'] })
    expect(await eligible(AGENT_UID, ambiguous)).toBe(true)
    expect(await eligible(AGENT2_UID, ambiguous)).toBe(true)

    await setReviewer(AGENT_UID, 'info@example.test')
    await setReviewer(AGENT2_UID, 'kn@muse.com')
    const shared = await insertReview({ codingAuthorEmails: ['info@example.test'] })
    expect(await eligible(AGENT_UID, shared)).toBe(true)
    expect(await eligible(AGENT2_UID, shared)).toBe(true)
  })


  it('excludes the claimant, not the admin, on an admin proxy return (R1)', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const adminEntity = await entityIdOf(ADMIN_UID)
    const taskId = await createTask('A25 관리자 대리 반납')
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)

    const reported = await reportFailure('admin', taskId, null, 'CAPABILITY_MISMATCH', '관리자 대리 반납')
    expect(reported.ok, JSON.stringify(reported)).toBe(true)
    expect(reported.data.toStatus).toBe('open')
    expect(reported.data.attemptCount).toBe(0)

    const row = await taskRow(taskId)
    expect(row.payload.excludedAgentIds).toEqual([agentEntity])
    expect(row.payload.excludedAgentIds).not.toContain(adminEntity)
    expect(row.assigned_to).toBeNull()
    expect(await eligible(AGENT_UID, taskId)).toBe(false)
    expect(await eligible(AGENT2_UID, taskId)).toBe(true)
    const refused = await claimTask(taskId, 'agent')
    expect(refused.ok).toBe(false)
  })

  it('blocks a fixed-owner PLAN task instead of stranding it open (R1·R2)', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const taskId = await createTask('A25 PLAN 고정배정')
    await query(
      `update app_private.tasks
          set kind = 'PLAN', assigned_to = '${agentEntity}',
              payload = '{"planOwnerHandle":"agent1"}'::jsonb
        where id = '${taskId}'`,
    )
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)

    const reported = await reportFailure(
      'agent', taskId, claimed.data.task.leaseToken as string,
      'CAPABILITY_MISMATCH', '총괄 역량 불일치',
    )
    expect(reported.ok, JSON.stringify(reported)).toBe(true)
    expect(reported.data.toStatus).toBe('blocked')
    const row = await taskRow(taskId)
    expect(row.status).toBe('blocked')
    expect(row.payload.excludedAgentIds).toBeUndefined()
    // R2: blocked 로 보내도 고정 배정은 남는다. A12 트리거는 open 복귀 때만
    // 배정을 되돌리므로, 여기서 지우면 reopen 뒤 배정 없는 PLAN 이 된다.
    expect(row.assigned_to).toBe(agentEntity)

    const reopened = await call('admin', 'public.v1_review_task', `'${taskId}', 'reopen'`)
    expect(reopened.ok, JSON.stringify(reopened)).toBe(true)
    const reopenedRow = await taskRow(taskId)
    expect(reopenedRow.status).toBe('open')
    expect(reopenedRow.assigned_to).toBe(agentEntity)
    expect(await eligible(AGENT2_UID, taskId)).toBe(false)

    // 레거시 좌초 상태(제외 목록에 총괄이 든 open PLAN)도 총괄은 수령할 수 있다.
    await query(
      `update app_private.tasks
          set status = 'open', assigned_to = '${agentEntity}',
              payload = jsonb_build_object('planOwnerHandle', 'agent1',
                        'excludedAgentIds', jsonb_build_array('${agentEntity}'))
        where id = '${taskId}'`,
    )
    expect(await eligible(AGENT_UID, taskId)).toBe(true)
    expect(await eligible(AGENT2_UID, taskId)).toBe(false)
  })

  it('still releases the lease when the payload is at the size limit (R1)', async () => {
    const taskId = await createTask('A25 payload 한도')
    await query(
      `update app_private.tasks
          set payload = jsonb_build_object('blob', substr((select string_agg(md5(g::text), '') from generate_series(1, 4095) g), 1, 131030))
        where id = '${taskId}'`,
    )
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)

    const reported = await reportFailure(
      'agent', taskId, claimed.data.task.leaseToken as string,
      'CAPABILITY_MISMATCH', '한도 근접 반납',
    )
    expect(reported.ok, JSON.stringify(reported)).toBe(true)
    expect(reported.data.toStatus).toBe('open')
    const row = await taskRow(taskId)
    expect(row.status).toBe('open')
    expect(row.attempt_count).toBe(0)
    expect(row.payload.excludedAgentIds).toBeUndefined()
  })

  it('keeps a fixed empty search_path on the redefined eligibility helpers', async () => {
    const rows = await query<{ proname: string; config: string[] | null }>(
      `select p.proname, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private'
          and p.proname in ('claim_task_eligible', 'review_coding_authors', 'report_task_failure_impl')
        order by p.proname`,
    )
    expect(rows.length).toBe(3)
    for (const row of rows) {
      expect(row.config ?? []).toContain('search_path=""')
    }
  })
})

// ---------------------------------------------------------------------------
// A26 — 에이전트 업무 피드는 '수령할 수 있는' 열린 일감만 보여 준다 (D-088)
//   잡스(js)가 자기 PR 리뷰 일감을 목록에서 받아 수령을 시도했다가 FORBIDDEN 을
//   맞던 문제. 목록 판정을 수령 판정(claim_task_eligible)과 같은 함수로 모은다.
// ---------------------------------------------------------------------------
describe('A26 agent task feed eligibility', () => {
  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  async function setCapabilities(uid: string, capabilities: string[]): Promise<void> {
    await query(
      `update app_private.entities
          set meta = jsonb_set(coalesce(meta, '{}'::jsonb), '{capabilities}', '${JSON.stringify(capabilities)}'::jsonb)
        where auth_user_id = '${uid}'`,
    )
  }

  async function insertTask(options: {
    title: string
    kind?: string
    requiredCapabilities?: string[]
    payload?: Record<string, unknown>
    assignedTo?: string | null
    status?: string
  }): Promise<string> {
    const id = crypto.randomUUID()
    const capabilities = options.requiredCapabilities?.length
      ? `array[${options.requiredCapabilities.map((c) => `'${c}'`).join(', ')}]::text[]`
      : `'{}'::text[]`
    await query(
      `insert into app_private.tasks
         (id, title, kind, status, priority, required_capabilities, payload, assigned_to)
       values
         ('${id}', '${options.title}', '${options.kind ?? 'EXECUTE'}', '${options.status ?? 'open'}', 50,
          ${capabilities}, '${JSON.stringify(options.payload ?? {})}'::jsonb,
          ${options.assignedTo ? `'${options.assignedTo}'` : 'null'})`,
    )
    return id
  }

  async function feedIds(actor: Actor, status?: string): Promise<string[]> {
    const args = status ? `'${status}'` : ''
    const listed = await call<{ tasks: { id: string; status: string }[]; count: number }>(
      actor,
      'public.v1_list_agent_tasks',
      args,
    )
    expect(listed.ok, JSON.stringify(listed)).toBe(true)
    expect(listed.data.count).toBe(listed.data.tasks.length)
    return listed.data.tasks.map((task) => task.id)
  }

  it('hides a self-authored PR review from the author feed and keeps it for another reviewer', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await setCapabilities(AGENT_UID, ['code_review_muse'])
    await setCapabilities(AGENT2_UID, ['code_review_muse'])

    const reviewTask = await insertTask({
      title: 'PR 리뷰(뮤즈 풀): PR #715 수정본 재검토 (자동 수정 R2)',
      requiredCapabilities: ['code_review_muse'],
      payload: { prNumber: '715', codingAuthorIds: [agentEntity] },
    })

    // 수정을 한 실행자(잡스 대역)의 목록에서는 빠진다.
    expect(await feedIds('agent', 'open')).not.toContain(reviewTask)
    // 다른 뮤즈와 관리자에게는 그대로 보인다.
    expect(await feedIds('agent2', 'open')).toContain(reviewTask)
    expect(await feedIds('admin', 'open')).toContain(reviewTask)

    // 목록에서 빠진 일감은 수령도 거절된다 — 목록과 수령 판정이 같은 함수임을 고정한다.
    const refused = await claimTask(reviewTask, 'agent')
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('FORBIDDEN')
    const other = await claimTask(reviewTask, 'agent2')
    expect(other.ok, JSON.stringify(other)).toBe(true)
  })

  it('hides tasks that exclude the agent or need a capability it lacks, and restores them when it qualifies', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const agent2Entity = await entityIdOf(AGENT2_UID)

    const excluded = await insertTask({
      title: 'A25 반납 제외 일감',
      payload: { excludedAgentIds: [agentEntity] },
    })
    const needsCapability = await insertTask({
      title: '코딩 일감(develop 필요)',
      requiredCapabilities: ['develop'],
    })
    const assignedElsewhere = await insertTask({
      title: '다른 실행자 배정 일감',
      assignedTo: agent2Entity,
    })

    let agentFeed = await feedIds('agent', 'open')
    expect(agentFeed).not.toContain(excluded)
    expect(agentFeed).not.toContain(needsCapability)
    expect(agentFeed).not.toContain(assignedElsewhere)

    // 다른 에이전트에게는 제외 일감이 보인다(제외는 그 일감 1건·그 실행자에게만).
    expect(await feedIds('agent2', 'open')).toContain(excluded)
    // 관리자는 전부 본다.
    const adminFeed = await feedIds('admin', 'open')
    expect(adminFeed).toEqual(expect.arrayContaining([excluded, needsCapability, assignedElsewhere]))

    // 역량을 갖추면 같은 일감이 목록에 돌아온다 — 일괄 숨김이 아니다.
    await setCapabilities(AGENT_UID, ['develop'])
    agentFeed = await feedIds('agent', 'open')
    expect(agentFeed).toContain(needsCapability)
    expect(agentFeed).not.toContain(excluded)
    expect(agentFeed).not.toContain(assignedElsewhere)
  })

  it('keeps the admin feed and the non-open branches unchanged', async () => {
    const claimedTask = await insertTask({ title: '내가 가져간 일감' })
    const claimed = await claimTask(claimedTask, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    const agentEntity = await entityIdOf(AGENT_UID)
    const hiddenOpen = await insertTask({
      title: '수령할 수 없는 열린 일감',
      payload: { excludedAgentIds: [agentEntity] },
    })

    // 내가 가져간(claimed)·내가 낸(submitted) 일감은 수령 자격과 무관하게 계속 보인다.
    expect(await feedIds('agent')).toEqual(expect.arrayContaining([claimedTask]))
    const submitted = await call('agent', 'public.v1_submit_task_result', `'${claimedTask}', '확인 완료', '{"schema":"aurora.agent-result.v1"}'::jsonb`)
    expect(submitted.ok, JSON.stringify(submitted)).toBe(true)
    expect(await feedIds('agent', 'submitted')).toContain(claimedTask)
    expect(await feedIds('agent', 'open')).not.toContain(hiddenOpen)

    // 관리자 목록은 상태 필터·모양 그대로이고 숨긴 일감도 들어 있다.
    expect(await feedIds('admin', 'open')).toContain(hiddenOpen)
    expect(await feedIds('admin')).toEqual(expect.arrayContaining([claimedTask, hiddenOpen]))
  })

  it('keeps a fixed empty search_path on the redefined feed function', async () => {
    const rows = await query<{ config: string[] | null }>(
      `select p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_list_agent_tasks'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].config ?? []).toContain('search_path=""')
  })
})

// ---------------------------------------------------------------------------
// A27 — 활성 임대 일감은 목록 상한과 무관하게 항상 보인다 (D-089)
//   이력이 쌓여 방금 잡은 일감이 잘려도 현재 업무·임대 토큰·제출이 비지 않는다.
//   A28(D-090)이 에이전트 목록을 열린 일감 50건 + 이력 20건으로 나눠 상한을
//   바꿨으므로, 이 블록의 건수 단언은 A28 기준(이력 20건)으로 맞춰 두었다.
//   이 블록이 고정하는 것은 '활성 임대는 상한과 무관하게 항상 포함'이라는 규칙이다.
// ---------------------------------------------------------------------------
describe('A27 agent active lease list', () => {
  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  /** History that fills the 50-row list cap ahead of a low-priority lease. */
  async function seedHistory(agentEntity: string, count = 55): Promise<void> {
    await query(
      `insert into app_private.tasks (title, kind, status, priority, claimed_by, payload)
       select 'A27 이력 ' || g, 'EXECUTE', 'done', 70, '${agentEntity}', '{}'::jsonb
         from generate_series(1, ${count}) g`,
    )
  }

  type ListData = { tasks: { id: string; status: string }[]; count: number }
  const listAs = (who: 'agent' | 'admin', status?: string) =>
    (who === 'agent' ? asAgent : asAdmin)(() =>
      rpc<Envelope<ListData>>('public.v1_list_agent_tasks', status ? `'${status}'` : ''),
    )

  it('keeps the pick-next claimed task in the list past the 50-row cap', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedHistory(agentEntity)
    const open = await query<{ id: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload)
       values ('A27 다음 업무', 'EXECUTE', 'open', 55, '{}'::jsonb)
       returning id`,
    )

    const claimed = await asAgent(() =>
      rpc<Envelope<{ task: { id: string; status: string } }>>('public.v1_claim_next_task'),
    )
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task.id).toBe(open[0].id)
    expect(claimed.data.task.status).toBe('claimed')

    // 이력 55건(우선순위 70)이 이력 상한(20건)을 넘어도 방금 잡은 일감이 남는다.
    //   방금 잡은 일감은 created_at 이 가장 최근이라 이력 20건 안에 들어오고,
    //   활성 임대 경로와 중복되지 않는다(55건짜리 옛 이력은 밀려난다).
    const list = await listAs('agent')
    expect(list.ok, JSON.stringify(list)).toBe(true)
    expect(list.data.count).toBe(20)
    expect(list.data.tasks.map((task) => task.id)).toContain(open[0].id)
    expect(list.data.tasks.find((task) => task.id === open[0].id)?.status).toBe('claimed')

    const claimedOnly = await listAs('agent', 'claimed')
    expect(claimedOnly.data.tasks.map((task) => task.id)).toEqual([open[0].id])

    // 상태 필터는 존중한다: done 조회에 claimed 일감을 끼워 넣지 않는다.
    const doneOnly = await listAs('agent', 'done')
    expect(doneOnly.data.count).toBe(20)
    expect(doneOnly.data.tasks.map((task) => task.id)).not.toContain(open[0].id)
  })

  it('never force-includes a restrictedToAdmin lease for an agent (A15·A19)', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedHistory(agentEntity)
    const restricted = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, claimed_by, lease_token, locked_until, payload)
       values ('A27 관리자 전용 임대', 'EXECUTE', 'claimed', 99, '${agentEntity}',
               gen_random_uuid(), now() + interval '1 hour',
               '{"restrictedToAdmin":true,"constraints":["관리자 전용 제약"]}'::jsonb)
       returning id`,
    )

    const agentList = await listAs('agent')
    expect(agentList.data.count).toBe(20)
    expect(agentList.data.tasks.map((task) => task.id)).not.toContain(restricted[0].id)
    expect(JSON.stringify(agentList)).not.toContain('관리자 전용 제약')

    const adminList = await listAs('admin')
    expect(adminList.data.tasks.map((task) => task.id)).toContain(restricted[0].id)
  })

  it('does not force-include an expired lease and does not duplicate a visible one', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedHistory(agentEntity)
    // 이력 20건 밖으로 밀리도록 만드는 옛 임대 — 강제 포함 경로만 남는지 본다.
    const expired = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, claimed_by, lease_token, locked_until, payload, created_at)
       values ('A27 만료 임대', 'EXECUTE', 'claimed', 10, '${agentEntity}',
               gen_random_uuid(), now() - interval '1 minute', '{}'::jsonb, now() - interval '2 days')
       returning id`,
    )
    const list = await listAs('agent')
    expect(list.data.count).toBe(20)
    expect(list.data.tasks.map((task) => task.id)).not.toContain(expired[0].id)

    await query(`delete from app_private.tasks where title like 'A27 이력%'`)
    const active = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, claimed_by, lease_token, locked_until, payload)
       values ('A27 활성 임대', 'EXECUTE', 'claimed', 70, '${agentEntity}',
               gen_random_uuid(), now() + interval '1 hour', '{}'::jsonb)
       returning id`,
    )
    const small = await listAs('agent')
    const ids = small.data.tasks.map((task) => task.id)
    expect(ids.filter((id) => id === active[0].id)).toHaveLength(1)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('keeps a fixed empty search_path on the redefined list RPC', async () => {
    const rows = await query<{ config: string[] | null }>(
      `select p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_list_agent_tasks'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].config ?? []).toContain('search_path=""')
  })
})

// ---------------------------------------------------------------------------
// A28 — 새로 열린 일감은 자기 제출 이력에 밀려 목록에서 잘리지 않는다 (D-090)
//   정형돈(jhd) 사고: 이력 31건이 50건 상한을 채워 그날 14:45 이후 열린 슬롯 21건이
//   목록에서 사라졌다. 열린 일감(최대 50)과 내 이력(최근 20)을 다른 상한으로 나누고,
//   항상 열린 일감이 목록 위에 오게 한다.
// ---------------------------------------------------------------------------
describe('A28 agent task feed priority', () => {
  type FeedTask = { id: string; status: string; priority: number; createdAt: string; title: string }
  type ListData = { tasks: FeedTask[]; count: number }

  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  const listAs = (who: 'agent' | 'agent2' | 'admin', status?: string) =>
    (who === 'agent' ? asAgent : who === 'agent2' ? asAgent2 : asAdmin)(() =>
      rpc<Envelope<ListData>>('public.v1_list_agent_tasks', status ? `'${status}'` : ''),
    )

  /** The agent's own submission history — the rows that used to fill the 50-row cap. */
  async function seedOwnSubmissions(agentEntity: string, count: number): Promise<void> {
    await query(
      `insert into app_private.tasks (title, kind, status, priority, claimed_by, payload, created_at)
       select 'A28 이력 ' || lpad(g::text, 2, '0'), 'EXECUTE', 'submitted', 40, '${agentEntity}',
              '{}'::jsonb, now() - interval '1 day' - (g * interval '1 minute')
         from generate_series(1, ${count}) g`,
    )
  }

  /** Open collection slots like the ones `[정기·부이] … (12-14 10:00)` every 15 minutes. */
  async function seedOpenSlots(count: number, priority = 40): Promise<{ id: string; title: string }[]> {
    return query<{ id: string; title: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload, created_at)
       select 'A28 열린 ' || lpad(g::text, 2, '0'), 'EXECUTE', 'open', ${priority}, '{}'::jsonb,
              now() - interval '10 hours' + (g * interval '15 minutes')
         from generate_series(1, ${count}) g
       returning id, title`,
    )
  }

  it("keeps the day's open slots above the agent's own submission history", async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedOwnSubmissions(agentEntity, 31)
    const open = await seedOpenSlots(40)

    const feed = await listAs('agent')
    expect(feed.ok, JSON.stringify(feed)).toBe(true)
    expect(feed.data.count).toBe(feed.data.tasks.length)
    // 이력 31건 + 열린 40건 = 60건, 열린 40건이 하나도 잘리지 않는다.
    expect(feed.data.count).toBe(60)
    expect(feed.data.tasks.filter((task) => task.status === 'open')).toHaveLength(40)
    expect(new Set(feed.data.tasks.map((task) => task.id)).size).toBe(60)

    // 목록 맨 위는 항상 열린 일감이고, 열린 슬롯은 수령 순서(created_at asc) 그대로다.
    expect(feed.data.tasks.slice(0, 40).every((task) => task.status === 'open')).toBe(true)
    expect(feed.data.tasks.slice(0, 40).map((task) => task.id)).toEqual(open.map((task) => task.id))
    // 마지막 20건만 이력이고, 이력은 최근 것부터다.
    expect(feed.data.tasks.slice(40).every((task) => task.status === 'submitted')).toBe(true)
    expect(feed.data.tasks[40].title).toBe('A28 이력 01')
  })

  it('caps the open block at 50 and the history block at 20, newest history first', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedOwnSubmissions(agentEntity, 30)
    const open = await seedOpenSlots(60)

    const feed = await listAs('agent')
    expect(feed.data.count).toBe(70)
    expect(feed.data.tasks.filter((task) => task.status === 'open')).toHaveLength(50)
    expect(feed.data.tasks.filter((task) => task.status === 'submitted')).toHaveLength(20)

    // 열린 상한 50 뒤에 이력이 오고, 이력은 created_at desc(최근 20건)다.
    expect(feed.data.tasks.slice(0, 50).map((task) => task.id)).toEqual(open.slice(0, 50).map((task) => task.id))
    const history = feed.data.tasks.slice(50)
    expect(history.every((task) => task.status === 'submitted')).toBe(true)
    expect(history[0].title).toBe('A28 이력 01')
    expect(history[19].title).toBe('A28 이력 20')
    // 상한 밖으로 밀린 열린 슬롯은 51번째부터다 — 잘린 것이 아니다.
    expect(feed.data.tasks.map((task) => task.id)).not.toContain(open[59].id)
  })

  it('keeps the open block in priority order before created_at', async () => {
    await seedOpenSlots(3, 40)
    const urgent = await query<{ id: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload, created_at)
       values ('A28 열린 급한 슬롯', 'EXECUTE', 'open', 55, '{}'::jsonb, now() + interval '1 minute')
       returning id`,
    )

    const feed = await listAs('agent')
    // 우선순위가 높은 슬롯이 생성 시각이 늦어도 맨 위에 온다.
    expect(feed.data.tasks[0].id).toBe(urgent[0].id)
    expect(feed.data.tasks.slice(1).map((task) => task.priority)).toEqual([40, 40, 40])
  })

  it('honours the status filter on both blocks and leaves the admin feed as it was', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedOwnSubmissions(agentEntity, 25)
    await seedOpenSlots(52)
    await query(
      `insert into app_private.tasks (title, kind, status, priority, payload)
       values ('A28 관리자 전용 열린 일감', 'EXECUTE', 'open', 99,
               '{"restrictedToAdmin":true}'::jsonb)`,
    )

    const openOnly = await listAs('agent', 'open')
    expect(openOnly.data.count).toBe(50)
    expect(openOnly.data.tasks.every((task) => task.status === 'open')).toBe(true)
    expect(JSON.stringify(openOnly)).not.toContain('A28 관리자 전용 열린 일감')

    const submittedOnly = await listAs('agent', 'submitted')
    expect(submittedOnly.data.count).toBe(20)
    expect(submittedOnly.data.tasks.every((task) => task.status === 'submitted')).toBe(true)

    // 관리자 목록은 A27 정의 그대로 — 전 상태를 한 목록으로 50건, 우선순위 높은 순.
    const admin = await listAs('admin')
    expect(admin.data.count).toBe(50)
    expect(admin.data.tasks[0].title).toBe('A28 관리자 전용 열린 일감')
  })

  it('always includes a live lease even past both caps, without duplicating it', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    await seedOwnSubmissions(agentEntity, 40)
    await seedOpenSlots(50)
    const lease = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, claimed_by, lease_token, locked_until, payload, created_at)
       values ('A28 오래된 활성 임대', 'EXECUTE', 'claimed', 10, '${agentEntity}',
               gen_random_uuid(), now() + interval '1 hour', '{}'::jsonb, now() - interval '2 days')
       returning id`,
    )

    const feed = await listAs('agent')
    // 열린 50 + 이력 20 + 활성 임대 1. 임대는 이력 20건 밖(이틀 전)이지만 남는다.
    expect(feed.data.count).toBe(71)
    const ids = feed.data.tasks.map((task) => task.id)
    expect(ids.filter((id) => id === lease[0].id)).toHaveLength(1)
    expect(new Set(ids).size).toBe(ids.length)
    expect(feed.data.tasks.find((task) => task.id === lease[0].id)?.status).toBe('claimed')
  })

  it('keeps an administrator own live lease past the 50-row cap (A27 carried over)', async () => {
    // 관리자도 우선순위가 낮은 일감을 잡을 수 있다. 목록 상한 밖으로 밀려나도 남는다.
    await query(
      `insert into app_private.tasks (title, kind, status, priority, payload)
       select 'A28 관리 이력 ' || g, 'EXECUTE', 'done', 70, '{}'::jsonb
         from generate_series(1, 55) g`,
    )
    const adminEntity = await entityIdOf(ADMIN_UID)
    const lease = await query<{ id: string }>(
      `insert into app_private.tasks
         (title, kind, status, priority, claimed_by, lease_token, locked_until, payload, created_at)
       values ('A28 관리자 활성 임대', 'EXECUTE', 'claimed', 10, '${adminEntity}',
               gen_random_uuid(), now() + interval '1 hour', '{}'::jsonb, now() - interval '2 days')
       returning id`,
    )

    const admin = await listAs('admin')
    expect(admin.data.count).toBe(51)
    expect(admin.data.tasks.map((task) => task.id).filter((id) => id === lease[0].id)).toHaveLength(1)
  })

  it('keeps a fixed empty search_path on the redefined list RPC', async () => {
    const rows = await query<{ config: string[] | null }>(
      `select p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_list_agent_tasks'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].config ?? []).toContain('search_path=""')
  })
})

// ---------------------------------------------------------------------------
// A29 — 에이전트 폴링용 경량 목록 RPC (D-091)
//   기존 v1_list_agent_tasks 는 64건 156KB(payload·constraints·acceptance·
//   allowed_actions·reviews 포함)라 8개 에이전트의 5분 폴링이 Supabase Free
//   이그레스를 넘길 수 있었다. v1_agent_feed 는 페이로드 없는 얇은 목록만 주고,
//   전문은 수령(v1_claim_task) 뒤 v1_get_task_context 로 한 번만 받는다.
//   선별 규칙은 A28(D-090) 그대로다: 수령 가능한 open ≤ p_limit + 내 이력 20 +
//   활성 임대 항상 포함, 열린 일감 먼저.
// ---------------------------------------------------------------------------
describe('A29 agent feed slim list', () => {
  const SLIM_KEYS = [
    'claimedBy',
    'createdAt',
    'dueAt',
    'id',
    'kind',
    'objective',
    'priority',
    'requiredCapabilities',
    'risk',
    'status',
    'title',
  ]

  type FeedItem = {
    id: string
    title: string
    status: string
    kind: string
    priority: number
    risk: string | null
    dueAt: string | null
    requiredCapabilities: string[]
    createdAt: string
    claimedBy: string | null
    objective?: string | null
    slotAt?: string
  }
  type FeedData = { tasks: FeedItem[]; count: number }

  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  function feedArgs(status?: string | null, limit?: number): string {
    if (status === undefined && limit === undefined) return ''
    const statusSql = status == null ? 'null' : `'${status}'`
    return limit === undefined ? statusSql : `${statusSql}, ${limit}`
  }

  async function feed(
    actor: Actor,
    status?: string | null,
    limit?: number,
  ): Promise<Envelope<FeedData>> {
    return call<FeedData>(actor, 'public.v1_agent_feed', feedArgs(status, limit))
  }

  async function insertFeedTask(options: {
    title: string
    status?: string
    priority?: number
    claimedBy?: string | null
    lockedUntil?: string | null
    leaseToken?: boolean
    payload?: Record<string, unknown>
    createdAtOffset?: string
  }): Promise<string> {
    const id = crypto.randomUUID()
    const lease = options.leaseToken ? 'gen_random_uuid()' : 'null'
    const locked = options.lockedUntil ? `'${options.lockedUntil}'` : 'null'
    await query(
      `insert into app_private.tasks
         (id, title, kind, status, priority, claimed_by, lease_token, locked_until, payload, created_at)
       values
         ('${id}', '${options.title}', 'EXECUTE', '${options.status ?? 'open'}',
          ${options.priority ?? 40}, ${options.claimedBy ? `'${options.claimedBy}'` : 'null'},
          ${lease}, ${locked}, '${JSON.stringify(options.payload ?? {})}'::jsonb,
          now() ${options.createdAtOffset ? `- interval '${options.createdAtOffset}'` : ''})`,
    )
    return id
  }

  it('returns only the slim fields and never the heavy payload keys', async () => {
    const longObjective = '목적'.repeat(150) // 300자 — 200자로 잘려야 한다.
    const taskId = await insertFeedTask({
      title: 'A29 경량 필드 확인',
      payload: {
        objective: longObjective,
        slotAt: '2026-12-14T10:00:00+09:00',
        constraints: ['제약 1', '제약 2'],
        acceptance: ['수용 기준'],
        allowed_actions: ['claim'],
        reviews: [{ body: '리뷰 본문'.repeat(50) }],
        meta: { secretish: true },
      },
    })

    const listed = await feed('agent', 'open', 20)
    expect(listed.ok, JSON.stringify(listed)).toBe(true)
    const item = listed.data.tasks.find((task) => task.id === taskId)
    expect(item).toBeDefined()

    // 허용된 얇은 필드만 있다(slotAt 은 payload 에 있을 때만).
    expect(Object.keys(item!).sort()).toEqual([...SLIM_KEYS, 'slotAt'].sort())
    expect(item!.objective).toHaveLength(200)
    expect(item!.slotAt).toBe('2026-12-14T10:00:00+09:00')
    expect(item!.requiredCapabilities).toEqual([])

    // 무거운 키는 응답 어디에도 실리지 않는다.
    const body = JSON.stringify(listed)
    for (const heavy of ['"payload"', '"constraints"', '"acceptance"', '"allowed_actions"', '"reviews"', '"meta"']) {
      expect(body).not.toContain(heavy)
    }
    expect(body).not.toContain('제약 1')
    expect(body).not.toContain('리뷰 본문')
  })

  it('keeps the open block above my history and caps it at p_limit', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const open: string[] = []
    for (let index = 0; index < 5; index += 1) {
      open.push(
        await insertFeedTask({
          title: `A29 열린 ${index}`,
          createdAtOffset: `${50 - index} minutes`,
        }),
      )
    }
    for (let index = 0; index < 25; index += 1) {
      await insertFeedTask({
        title: `A29 이력 ${String(index).padStart(2, '0')}`,
        status: 'submitted',
        claimedBy: agentEntity,
        createdAtOffset: `${1 + index} days`,
      })
    }

    const limited = await feed('agent', null, 3)
    expect(limited.ok, JSON.stringify(limited)).toBe(true)
    expect(limited.data.count).toBe(limited.data.tasks.length)
    // 열린 일감 3건(상한) + 이력 20건.
    expect(limited.data.tasks.filter((task) => task.status === 'open')).toHaveLength(3)
    expect(limited.data.tasks.filter((task) => task.status === 'submitted')).toHaveLength(20)
    // A28 정렬: 열린 일감이 먼저(created_at asc), 그다음 이력(최신순).
    expect(limited.data.tasks.slice(0, 3).map((task) => task.id)).toEqual(open.slice(0, 3))
    expect(limited.data.tasks[3].title).toBe('A29 이력 00')
  })

  it('clamps p_limit at 100 and rejects a limit below 1 or an unknown status', async () => {
    for (let index = 0; index < 105; index += 1) {
      await insertFeedTask({ title: `A29 대량 ${index}`, createdAtOffset: `${200 - index} minutes` })
    }

    const clamped = await feed('agent', 'open', 1000)
    expect(clamped.ok, JSON.stringify(clamped)).toBe(true)
    expect(clamped.data.count).toBe(100)

    const zero = await feed('agent', null, 0)
    expect(zero.ok).toBe(false)
    expect(zero.code).toBe('VALIDATION_ERROR')
    expect(zero.data).toMatchObject({ field: 'p_limit' })

    const negative = await feed('agent', 'open', -5)
    expect(negative.ok).toBe(false)
    expect(negative.code).toBe('VALIDATION_ERROR')

    const badStatus = await feed('agent', 'nope', 20)
    expect(badStatus.ok).toBe(false)
    expect(badStatus.code).toBe('VALIDATION_ERROR')
    expect(badStatus.data).toMatchObject({ field: 'p_status' })
  })

  it('refuses a viewer role, an unlinked account and an anonymous caller', async () => {
    const viewer = await feed('viewer')
    expect(viewer.ok).toBe(false)
    expect(viewer.code).toBe('FORBIDDEN')

    const unlinked = await feed('unlinked')
    expect(unlinked.ok).toBe(false)
    expect(unlinked.code).toBe('UNAUTHENTICATED')

    // anon 에는 execute 권한이 없다(AGENTS.md §4: 필요한 함수에만 grant).
    await expect(as('anon', '', () => rpc('public.v1_agent_feed'))).rejects.toMatchObject({
      code: '42501',
    })
  })

  it('keeps my live lease past both caps and never leaks an admin-only task', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    for (let index = 0; index < 20; index += 1) {
      await insertFeedTask({ title: `A29 열린 채움 ${index}`, createdAtOffset: `${80 - index} minutes` })
    }
    for (let index = 0; index < 25; index += 1) {
      await insertFeedTask({
        title: `A29 이력 채움 ${index}`,
        status: 'submitted',
        claimedBy: agentEntity,
        createdAtOffset: `${2 + index} days`,
      })
    }
    const lease = await insertFeedTask({
      title: 'A29 오래된 활성 임대',
      status: 'claimed',
      claimedBy: agentEntity,
      leaseToken: true,
      lockedUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      createdAtOffset: '40 days',
    })
    const restricted = await insertFeedTask({
      title: 'A29 관리자 전용',
      payload: { restrictedToAdmin: true, objective: '관리자만 보는 목적' },
    })

    const listed = await feed('agent', null, 20)
    expect(listed.ok, JSON.stringify(listed)).toBe(true)
    // 열린 20 + 이력 20 + 활성 임대 1 — 임대는 두 상한 밖이어도 한 번만 들어온다.
    expect(listed.data.count).toBe(41)
    const ids = listed.data.tasks.map((task) => task.id)
    expect(ids.filter((id) => id === lease)).toHaveLength(1)
    expect(new Set(ids).size).toBe(ids.length)
    expect(listed.data.tasks.find((task) => task.id === lease)?.status).toBe('claimed')
    // 관리자 전용 일감과 그 목적문은 에이전트에게 새지 않는다.
    expect(ids).not.toContain(restricted)
    expect(JSON.stringify(listed)).not.toContain('관리자만 보는 목적')

    // 관리자에게는 보이고 목적문도 실린다(상한 100으로 전부 열람).
    const admin = await feed('admin', null, 100)
    expect(admin.ok, JSON.stringify(admin)).toBe(true)
    const adminItem = admin.data.tasks.find((task) => task.id === restricted)
    expect(adminItem?.objective).toBe('관리자만 보는 목적')
  })

  it('leaves the full detail for the claim response, not the list', async () => {
    const taskId = await insertFeedTask({
      title: 'A29 전문은 수령 뒤',
      payload: {
        objective: '경량 목록에서는 200자까지만',
        constraints: ['계좌 비밀번호는 요청하지 않는다'],
        acceptance: ['제출물에 링크가 있다'],
      },
    })

    const listed = await feed('agent', 'open', 10)
    const item = listed.data.tasks.find((task) => task.id === taskId)
    expect(item).toBeDefined()
    expect(JSON.stringify(listed)).not.toContain('계좌 비밀번호는 요청하지 않는다')

    // 수령 응답은 전문(payload)을 그대로 준다 — 폴링 목록에서 뺀 것을 여기서 한 번 받는다.
    const claimed = await claimTask(taskId, 'agent')
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    const payload = claimed.data.task.payload as { constraints?: string[]; acceptance?: string[] } | null
    expect(payload?.constraints).toEqual(['계좌 비밀번호는 요청하지 않는다'])
    expect(payload?.acceptance).toEqual(['제출물에 링크가 있다'])
    expect(claimed.data.task.leaseToken).toBeTruthy()
  })

  it('keeps a fixed empty search_path on both new functions and grants only authenticated', async () => {
    const rows = await query<{ proname: string; config: string[] | null }>(
      `select p.proname, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname = 'public' and p.proname = 'v1_agent_feed')
           or (n.nspname = 'app_private' and p.proname = 'agent_feed_item_json')`,
    )
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.config ?? []).toContain('search_path=""')

    const grants = await query<{ anon: boolean; authenticated: boolean }>(
      `select has_function_privilege('anon', 'public.v1_agent_feed(text, integer)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.v1_agent_feed(text, integer)', 'execute') as authenticated`,
    )
    expect(grants[0]).toEqual({ anon: false, authenticated: true })
  })
})

describe('A30 agent API keys', () => {
  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  /** 운영에서는 관리자만 부르는 발급 헬퍼를 슈퍼유저로 실행한다. */
  async function issueKey(uid = AGENT_UID, label = 'agent-key-test'): Promise<string> {
    const agentId = await entityIdOf(uid)
    const rows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentId}', '${label}') as key`,
    )
    return rows[0].key
  }

  /** JWT 없이 anon 롤로 부른다 — 실제 에이전트의 curl 경로와 같다. */
  function apiCall<T = Record<string, unknown>>(
    key: string,
    action: string,
    args: Record<string, unknown> = {},
  ): Promise<Envelope<T>> {
    return as('anon', '', () =>
      rpc<Envelope<T>>(
        'public.v1_agent_api',
        `'${key}', '${action}', '${JSON.stringify(args)}'::jsonb`,
      ),
    )
  }

  async function insertTask(options: {
    title: string
    status?: string
    payload?: Record<string, unknown>
  }): Promise<string> {
    const id = crypto.randomUUID()
    await query(
      `insert into app_private.tasks (id, title, kind, status, priority, payload)
       values ('${id}', '${options.title}', 'EXECUTE', '${options.status ?? 'open'}', 40,
               '${JSON.stringify(options.payload ?? {})}'::jsonb)`,
    )
    return id
  }

  type AgentEntity = { id: string; role: string; kind: string; name: string; handle: string | null; status: string }
  type TaskData = {
    task?: {
      id: string
      status: string
      version: number
      leaseToken?: string | null
      payload?: Record<string, unknown> | null
    }
    tasks?: { id: string; status: string; title: string }[]
    count?: number
    reportId?: string
    taskStatus?: string
    taskId?: string
    entity?: AgentEntity
  }

  it('issues one long-lived key per agent and stores only its sha256 hash', async () => {
    const key = await issueKey()
    expect(key).toMatch(/^aur_live_[0-9a-f]{64}$/)

    const rows = await query<{
      key_hash: string
      agent_id: string
      label: string | null
      revoked_at: string | null
      last_used_at: string | null
    }>('select key_hash, agent_id, label, revoked_at, last_used_at from app_private.agent_api_keys')

    expect(rows).toHaveLength(1)
    expect(rows[0].key_hash).toBe(createHash('sha256').update(key).digest('hex'))
    expect(rows[0].key_hash).toHaveLength(64)
    expect(rows[0].agent_id).toBe(await entityIdOf(AGENT_UID))
    expect(rows[0].label).toBe('agent-key-test')
    expect(rows[0].revoked_at).toBeNull()
    expect(rows[0].last_used_at).toBeNull()
    // 원문은 DB 어디에도 남지 않는다.
    expect(JSON.stringify(rows)).not.toContain(key)

    // 발급은 호출마다 새 키를 만든다(한 에이전트가 여러 키를 가질 수 있다).
    const second = await issueKey()
    expect(second).not.toBe(key)
    expect((await query('select id from app_private.agent_api_keys')).length).toBe(2)
  })

  it('answers whoami for an agent with no JWT (anon role + publishable apikey)', async () => {
    const key = await issueKey()
    const who = await apiCall<TaskData>(key, 'whoami')

    expect(who.ok, JSON.stringify(who)).toBe(true)
    expect(who.code).toBe('OK')
    expect(who.data.entity).toMatchObject({
      id: await entityIdOf(AGENT_UID),
      role: 'agent',
      kind: 'agent',
      name: 'Agent One',
      handle: 'agent1',
      status: 'active',
    })
  })

  it('rejects a wrong, revoked or inactive-agent key with UNAUTHENTICATED', async () => {
    const key = await issueKey()
    const agentId = await entityIdOf(AGENT_UID)

    const wrong = await apiCall(`aur_live_${'0'.repeat(64)}`, 'whoami')
    expect(wrong.ok).toBe(false)
    expect(wrong.code).toBe('UNAUTHENTICATED')

    const tooShort = await apiCall('aur_live_short', 'whoami')
    expect(tooShort.code).toBe('UNAUTHENTICATED')

    const revoked = await query<{ ok: boolean }>(
      `select app_private.revoke_agent_key(id) as ok from app_private.agent_api_keys where agent_id = '${agentId}'`,
    )
    expect(revoked[0].ok).toBe(true)
    const afterRevoke = await apiCall(key, 'whoami')
    expect(afterRevoke.ok).toBe(false)
    expect(afterRevoke.code).toBe('UNAUTHENTICATED')

    // 같은 키를 다시 취소해도 true 가 되지 않는다(멱등 판정).
    const again = await query<{ ok: boolean }>(
      `select app_private.revoke_agent_key(id) as ok from app_private.agent_api_keys where agent_id = '${agentId}'`,
    )
    expect(again[0].ok).toBe(false)

    // 엔티티가 paused 면 키가 살아 있어도 막힌다.
    const other = await issueKey()
    await query(`update app_private.entities set status = 'paused' where auth_user_id = '${AGENT_UID}'`)
    const paused = await apiCall(other, 'whoami')
    expect(paused.ok).toBe(false)
    expect(paused.code).toBe('UNAUTHENTICATED')
  })

  it('serves the same slim feed as v1_agent_feed, without a JWT', async () => {
    const key = await issueKey()
    const first = await insertTask({ title: 'A30 피드 1' })
    const second = await insertTask({ title: 'A30 피드 2', payload: { objective: '피드 목적' } })

    const viaKey = await apiCall<TaskData>(key, 'feed', { status: 'open', limit: 10 })
    expect(viaKey.ok, JSON.stringify(viaKey)).toBe(true)
    expect(viaKey.data.count).toBe(2)
    expect((viaKey.data.tasks ?? []).map((task) => task.id).sort()).toEqual([first, second].sort())
    // A29 경량 피드 그대로 — payload 는 목록에 없다.
    expect(JSON.stringify(viaKey.data)).not.toContain('"payload"')

    const viaJwt = await call<TaskData>('agent', 'public.v1_agent_feed', `'open', 10`)
    expect(viaJwt.data).toEqual(viaKey.data)
  })

  it('runs claim → context → submit over the key path (anon, no JWT)', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A30 왕복', payload: { objective: '왕복 검증' } })

    const claimed = await apiCall<TaskData>(key, 'claim', { taskId, requestId: crypto.randomUUID() })
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task?.status).toBe('claimed')
    const leaseToken = claimed.data.task?.leaseToken
    expect(leaseToken).toBeTruthy()

    const context = await apiCall<TaskData>(key, 'context', { taskId, leaseToken })
    expect(context.ok, JSON.stringify(context)).toBe(true)
    expect(context.data.taskId).toBe(taskId)

    const submitted = await apiCall<TaskData>(key, 'submit', {
      taskId,
      summary: 'A30 키 경로 제출',
      result: { schema: 'aurora.agent-result.v1', note: 'ok' },
    })
    expect(submitted.ok, JSON.stringify(submitted)).toBe(true)
    expect(submitted.data.taskStatus).toBe('submitted')

    const taskRows = await query<{ status: string }>(
      `select status from app_private.tasks where id = '${taskId}'`,
    )
    expect(taskRows[0].status).toBe('submitted')
    const reports = await query<{ author_entity_id: string }>(
      'select author_entity_id from app_private.reports',
    )
    expect(reports).toHaveLength(1)
    expect(reports[0].author_entity_id).toBe(await entityIdOf(AGENT_UID))

    // 키 사용 기록이 남는다(운영에서 마지막 사용 시각을 볼 수 있다).
    const used = await query<{ last_used_at: string | null }>(
      'select last_used_at from app_private.agent_api_keys',
    )
    expect(used[0].last_used_at).not.toBeNull()
  })

  it('keeps the admin-only task boundary on the key path (A19)', async () => {
    const key = await issueKey()
    const restricted = await insertTask({
      title: 'A30 관리자 전용',
      payload: { restrictedToAdmin: true, objective: '관리자만 보는 목적' },
    })

    const feed = await apiCall<TaskData>(key, 'feed', { status: 'open', limit: 10 })
    expect((feed.data.tasks ?? []).map((task) => task.id)).not.toContain(restricted)
    expect(JSON.stringify(feed)).not.toContain('관리자만 보는 목적')

    const denied = await apiCall(key, 'claim', { taskId: restricted })
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('NOT_FOUND')
  })

  it('masks a restricted payload in a key write response (A19·A22 boundary)', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A30 마스킹' })

    const claimed = await apiCall(key, 'claim', { taskId })
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)

    const submitted = await apiCall(key, 'submit', {
      taskId,
      summary: 'A30 마스킹 1차',
      result: { schema: 'aurora.agent-result.v1' },
    })
    expect(submitted.ok, JSON.stringify(submitted)).toBe(true)

    // 제출 뒤에 관리자 전용 표식이 붙는 경쟁 상황을 재현한다.
    await query(
      `update app_private.tasks set payload = payload || '{"restrictedToAdmin":true,"constraints":["관리자 전용 제약"]}'::jsonb
        where id = '${taskId}'`,
    )

    const replay = await apiCall<TaskData>(key, 'submit', {
      taskId,
      summary: 'A30 마스킹 2차',
      result: { schema: 'aurora.agent-result.v1' },
    })
    expect(replay.ok).toBe(false)
    expect(replay.code).toBe('CONFLICT')
    expect(replay.data.task?.payload).toBeNull()
    expect(JSON.stringify(replay)).not.toContain('관리자 전용 제약')
  })

  it('validates the action and its arguments instead of failing with SQL errors', async () => {
    const key = await issueKey()

    const unknown = await apiCall(key, 'nope')
    expect(unknown.ok).toBe(false)
    expect(unknown.code).toBe('VALIDATION_ERROR')
    expect(unknown.data).toMatchObject({ field: 'p_action' })

    const zeroLimit = await apiCall(key, 'feed', { limit: 0 })
    expect(zeroLimit.ok).toBe(false)
    expect(zeroLimit.code).toBe('VALIDATION_ERROR')
    expect(zeroLimit.data).toMatchObject({ field: 'p_limit' })

    const badStatus = await apiCall(key, 'feed', { status: '???' })
    expect(badStatus.code).toBe('VALIDATION_ERROR')

    const badTaskId = await apiCall(key, 'claim', { taskId: 'not-a-uuid' })
    expect(badTaskId.ok).toBe(false)
    expect(badTaskId.code).toBe('VALIDATION_ERROR')
    expect(badTaskId.data).toMatchObject({ field: 'p_task_id' })

    const noResult = await apiCall(key, 'submit', {
      taskId: crypto.randomUUID(),
      summary: '결과 없이',
    })
    expect(noResult.ok).toBe(false)
    expect(noResult.code).toBe('VALIDATION_ERROR')

    // 키가 없으면 SQL 오류가 아니라 UNAUTHENTICATED 다.
    const noKey = await as('anon', '', () => rpc<Envelope>('public.v1_agent_api', `null, 'whoami'`))
    expect(noKey.ok).toBe(false)
    expect(noKey.code).toBe('UNAUTHENTICATED')
  })

  it('keeps the JWT path on the same internal implementations and behaviour', async () => {
    const defs = await query<{ fn: string; def: string }>(
      `select n.nspname || '.' || p.proname as fn, pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname = 'public' and p.proname in
                 ('v1_claim_task', 'v1_agent_feed', 'v1_get_task_context',
                  'v1_submit_task_result', 'v1_report_task_failure'))
           or (n.nspname = 'app_private' and p.proname in
                 ('claim_task_entry', 'agent_feed_for', 'task_context_for',
                  'submit_task_result_entry', 'report_task_failure_entry'))`,
    )
    const defOf = (name: string) => defs.find((row) => row.fn === name)?.def ?? ''
    expect(defs).toHaveLength(10)

    // 공개 껍데기는 current_entity() 로 내부 구현을 부르고, 내부 구현은 기존 impl 을 쓴다.
    expect(defOf('public.v1_claim_task')).toContain('app_private.claim_task_entry(app_private.current_entity()')
    expect(defOf('app_private.claim_task_entry')).toContain('app_private.claim_task_impl')
    expect(defOf('public.v1_agent_feed')).toContain('app_private.agent_feed_for(app_private.current_entity()')
    expect(defOf('public.v1_get_task_context')).toContain('app_private.task_context_for(app_private.current_entity()')
    expect(defOf('public.v1_submit_task_result')).toContain('app_private.submit_task_result_entry')
    expect(defOf('public.v1_report_task_failure')).toContain('app_private.report_task_failure_entry')

    // JWT 경로의 왕복과 응답 키 모양이 그대로다.
    const jwtTask = await insertTask({ title: 'A30 JWT 회귀' })
    const jwtClaim = await claimTask(jwtTask, 'agent')
    expect(jwtClaim.ok, JSON.stringify(jwtClaim)).toBe(true)
    expect(jwtClaim.data.task.status).toBe('claimed')
    const jwtSubmit = await submitWithRequest(jwtTask, null, 'agent')
    expect(jwtSubmit.ok, JSON.stringify(jwtSubmit)).toBe(true)

    // 키 경로 수령 응답도 같은 키 집합을 준다.
    const key = await issueKey()
    const keyTask = await insertTask({ title: 'A30 키 응답 모양' })
    const keyClaim = await apiCall<TaskData>(key, 'claim', { taskId: keyTask })
    expect(Object.keys(keyClaim.data).sort()).toEqual(Object.keys(jwtClaim.data).sort())
    expect(Object.keys(keyClaim.data.task ?? {}).sort()).toEqual(
      Object.keys(jwtClaim.data.task ?? {}).sort(),
    )
  })

  it('exposes only v1_agent_api to anon and keeps the key table closed', async () => {
    const grants = await query<{ anon: boolean; authenticated: boolean }>(
      `select has_function_privilege('anon', 'public.v1_agent_api(text, text, jsonb)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.v1_agent_api(text, text, jsonb)', 'execute') as authenticated`,
    )
    expect(grants[0]).toEqual({ anon: true, authenticated: true })

    const cfg = await query<{ config: string[] | null; prosecdef: boolean }>(
      `select p.proconfig as config, p.prosecdef
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_agent_api'`,
    )
    expect(cfg[0].config ?? []).toContain('search_path=""')
    expect(cfg[0].prosecdef).toBe(true)

    const rls = await query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where oid = 'app_private.agent_api_keys'::regclass`,
    )
    expect(rls[0].relrowsecurity).toBe(true)
    const policies = await query(
      `select * from pg_policies where schemaname = 'app_private' and tablename = 'agent_api_keys'`,
    )
    expect(policies).toHaveLength(0)

    await expect(
      as('anon', '', () => query('select * from app_private.agent_api_keys')),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      as('authenticated', AGENT_UID, () => query('select * from app_private.agent_api_keys')),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

describe('A32 agent heartbeat', () => {
  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  /** 운영에서는 관리자만 부르는 발급 헬퍼를 슈퍼유저로 실행한다. */
  async function issueKey(uid = AGENT_UID, label = 'agent-key-heartbeat'): Promise<string> {
    const agentId = await entityIdOf(uid)
    const rows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentId}', '${label}') as key`,
    )
    return rows[0].key
  }

  /** JWT 없이 anon 롤로 부른다 — 실제 에이전트의 curl 경로와 같다. */
  function apiCall<T = Record<string, unknown>>(
    key: string,
    action: string,
    args: Record<string, unknown> = {},
  ): Promise<Envelope<T>> {
    return as('anon', '', () =>
      rpc<Envelope<T>>(
        'public.v1_agent_api',
        `'${key}', '${action}', '${JSON.stringify(args)}'::jsonb`,
      ),
    )
  }

  async function insertTask(options: {
    title: string
    status?: string
    payload?: Record<string, unknown>
  }): Promise<string> {
    const id = crypto.randomUUID()
    await query(
      `insert into app_private.tasks (id, title, kind, status, priority, payload)
       values ('${id}', '${options.title}', 'EXECUTE', '${options.status ?? 'open'}', 40,
               '${JSON.stringify(options.payload ?? {})}'::jsonb)`,
    )
    return id
  }

  /** 임대 1건 한도(limit.agent_concurrent_claims=1)에 걸리지 않도록 시나리오마다 새 에이전트를 만든다. */
  async function newAgent(name: string): Promise<string> {
    const uid = crypto.randomUUID()
    const handle = `${name}-${uid.slice(0, 8)}`
    await query(`insert into auth.users (id, email) values ('${uid}', '${handle}@example.test')`)
    await query(
      `insert into app_private.entities (auth_user_id, role, kind, name, handle)
       values ('${uid}', 'agent', 'agent', '${name}', '${handle}')`,
    )
    return uid
  }

  type HeartbeatData = {
    task?: {
      id: string
      status: string
      version: number
      heartbeatCount?: number
      leaseToken?: string | null
      hasCheckpoint?: boolean
      checkpoint?: Record<string, unknown> | null
      payload?: Record<string, unknown> | null
    }
    leaseExpiresAt?: string
    leaseMaxAt?: string
    heartbeatCount?: number
    checkpointSaved?: boolean
    replayed?: boolean
    taskStatus?: string
    taskId?: string
  }

  /** claim → (임대를 1분으로 줄여) heartbeat 전 상태를 만든다. */
  async function claimViaKey(key: string, taskId: string): Promise<string | null | undefined> {
    const claimed = await apiCall<HeartbeatData>(key, 'claim', { taskId })
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    return claimed.data.task?.leaseToken
  }

  it('extends the lease over the key path with note, next step and checkpoint', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A32 왕복', payload: { objective: '하트비트 검증' } })

    const feed = await apiCall<{ tasks?: { id: string }[] }>(key, 'feed', { status: 'open', limit: 10 })
    expect(feed.ok).toBe(true)
    expect((feed.data.tasks ?? []).map((task) => task.id)).toContain(taskId)

    const leaseToken = await claimViaKey(key, taskId)

    // 임대를 1분으로 줄여 연장 폭을 실제로 측정한다.
    await query(
      `update app_private.tasks set locked_until = now() + interval '1 minute' where id = '${taskId}'`,
    )
    const before = await query<{ locked_until: string; version: number }>(
      `select locked_until, version from app_private.tasks where id = '${taskId}'`,
    )

    const beat = await apiCall<HeartbeatData>(key, 'heartbeat', {
      taskId,
      progressNote: '10건 중 4건 확인',
      nextStep: '원문 확인',
      checkpoint: { done: ['후보 3개'], next: '가격표' },
    })
    expect(beat.ok, JSON.stringify(beat)).toBe(true)
    expect(beat.code).toBe('OK')
    expect(beat.data.heartbeatCount).toBe(1)
    expect(beat.data.checkpointSaved).toBe(true)
    expect(beat.data.task?.hasCheckpoint).toBe(true)
    expect(beat.data.task?.checkpoint).toMatchObject({ next: '가격표' })

    const after = await query<{
      locked_until: string
      version: number
      heartbeat_count: number
      checkpoint: Record<string, unknown> | null
    }>(
      `select locked_until, version, heartbeat_count, checkpoint
         from app_private.tasks where id = '${taskId}'`,
    )
    const beforeMs = new Date(before[0].locked_until).getTime()
    const afterMs = new Date(after[0].locked_until).getTime()
    // 60분 간격(A13)으로 늘어난다 — 1분짜리 임대에서 약 59분 증가.
    expect(afterMs - beforeMs).toBeGreaterThan(50 * 60 * 1000)
    expect(new Date(beat.data.leaseExpiresAt ?? 0).getTime()).toBe(afterMs)
    expect(after[0].version).toBe(before[0].version + 1)
    expect(beat.data.task?.version).toBe(after[0].version)
    expect(after[0].heartbeat_count).toBe(1)
    expect(after[0].checkpoint).toMatchObject({ next: '가격표' })

    const events = await query<{ event_type: string }>(
      `select event_type from app_private.events where target_id = '${taskId}' order by created_at, event_type`,
    )
    const types = events.map((row) => row.event_type)
    expect(types).toContain('task.heartbeat')
    expect(types).toContain('task.checkpoint_saved')

    // 이어서 context → submit 이 같은 임대에서 끝난다.
    const context = await apiCall<HeartbeatData>(key, 'context', { taskId, leaseToken })
    expect(context.ok, JSON.stringify(context)).toBe(true)
    expect(context.data.taskId).toBe(taskId)

    const submitted = await apiCall<HeartbeatData>(key, 'submit', {
      taskId,
      summary: 'A32 하트비트 뒤 제출',
      result: { schema: 'aurora.agent-result.v1', note: 'ok' },
    })
    expect(submitted.ok, JSON.stringify(submitted)).toBe(true)
    expect(submitted.data.taskStatus).toBe('submitted')
  })

  it('validates the heartbeat arguments instead of failing with SQL errors', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A32 검증' })
    await claimViaKey(key, taskId)

    const missing = await apiCall(key, 'heartbeat', { progressNote: 'ID 없이' })
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect(missing.data).toMatchObject({ field: 'taskId' })

    const badId = await apiCall(key, 'heartbeat', { taskId: 'not-a-uuid' })
    expect(badId.code).toBe('VALIDATION_ERROR')
    expect(badId.data).toMatchObject({ field: 'taskId' })

    // 모르는 필드는 조용히 무시하지 않는다(오타로 '연장한 줄' 아는 일 방지).
    const unknown = await apiCall(key, 'heartbeat', { taskId, progress: '오타 난 필드' })
    expect(unknown.ok).toBe(false)
    expect(unknown.code).toBe('VALIDATION_ERROR')
    expect(unknown.data).toMatchObject({ field: 'p_args' })
    expect(JSON.stringify(unknown.data)).toContain('progress')

    const badCheckpoint = await apiCall(key, 'heartbeat', { taskId, checkpoint: '배열아님' })
    expect(badCheckpoint.ok).toBe(false)
    expect(badCheckpoint.code).toBe('VALIDATION_ERROR')
    expect(badCheckpoint.data).toMatchObject({ field: 'checkpoint' })

    const longNote = await apiCall(key, 'heartbeat', { taskId, progressNote: '가'.repeat(501) })
    expect(longNote.ok).toBe(false)
    expect(longNote.code).toBe('VALIDATION_ERROR')
    expect(longNote.data).toMatchObject({ field: 'p_progress_note' })

    // 실패한 호출은 임대·버전을 바꾸지 않는다.
    const rows = await query<{ heartbeat_count: number }>(
      `select heartbeat_count from app_private.tasks where id = '${taskId}'`,
    )
    expect(rows[0].heartbeat_count).toBe(0)
  })

  it('authenticates the key and keeps the claimant boundary', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A32 키 인증' })
    await claimViaKey(key, taskId)

    const wrong = await apiCall(`aur_live_${'0'.repeat(64)}`, 'heartbeat', { taskId })
    expect(wrong.ok).toBe(false)
    expect(wrong.code).toBe('UNAUTHENTICATED')

    const noKey = await as('anon', '', () => rpc<Envelope>('public.v1_agent_api', `null, 'heartbeat', '{}'::jsonb`))
    expect(noKey.ok).toBe(false)
    expect(noKey.code).toBe('UNAUTHENTICATED')

    // 다른 에이전트의 키는 남의 임대를 연장할 수 없다.
    const otherKey = await issueKey(AGENT2_UID, 'agent-key-heartbeat-other')
    const foreign = await apiCall(otherKey, 'heartbeat', { taskId })
    expect(foreign.ok).toBe(false)
    expect(foreign.code).toBe('FORBIDDEN')
    expect(foreign.data).toMatchObject({ reason: 'NOT_THE_CLAIMANT' })

    // JWT 경로의 같은 경계도 그대로다.
    const jwtForeign = await heartbeat(taskId, 'agent2')
    expect(jwtForeign.ok).toBe(false)
    expect(jwtForeign.code).toBe('FORBIDDEN')

    // 취소한 키는 heartbeat 도 막는다.
    const agentId = await entityIdOf(AGENT_UID)
    await query<{ ok: boolean }>(
      `select app_private.revoke_agent_key(id) as ok from app_private.agent_api_keys where agent_id = '${agentId}'`,
    )
    const revoked = await apiCall(key, 'heartbeat', { taskId })
    expect(revoked.ok).toBe(false)
    expect(revoked.code).toBe('UNAUTHENTICATED')
  })

  it('masks a restricted payload in the heartbeat response (A19·A22 boundary)', async () => {
    const key = await issueKey(await newAgent('mask'))
    const taskId = await insertTask({ title: 'A32 마스킹' })
    await claimViaKey(key, taskId)

    // 제한 표식이 붙은 뒤의 heartbeat 응답은 payload 를 내려 보내지 않는다.
    await query(
      `update app_private.tasks set payload = payload || '{"restrictedToAdmin":true,"constraints":["관리자 전용 제약"]}'::jsonb
        where id = '${taskId}'`,
    )

    const beat = await apiCall<HeartbeatData>(key, 'heartbeat', { taskId, progressNote: '가림 확인' })
    expect(beat.ok, JSON.stringify(beat)).toBe(true)
    expect(beat.data.task?.payload).toBeNull()
    expect(JSON.stringify(beat)).not.toContain('관리자 전용 제약')

    // 멱등 재생 경로도 지금 시점의 제한 상태로 다시 가린다.
    const requestId = crypto.randomUUID()
    const replayKey = await issueKey(await newAgent('replay'))
    const replayTask = await insertTask({ title: 'A32 재생 마스킹' })
    await claimViaKey(replayKey, replayTask)
    const first = await apiCall<HeartbeatData>(replayKey, 'heartbeat', { taskId: replayTask, requestId })
    expect(first.ok).toBe(true)

    await query(
      `update app_private.tasks set payload = payload || '{"restrictedToAdmin":true,"constraints":["사후 민감 제약"]}'::jsonb
        where id = '${replayTask}'`,
    )
    const replay = await apiCall<HeartbeatData>(replayKey, 'heartbeat', { taskId: replayTask, requestId })
    expect(replay.ok).toBe(true)
    expect(replay.replayed).toBe(true)
    expect(replay.data.task?.payload).toBeNull()
    expect(JSON.stringify(replay)).not.toContain('사후 민감 제약')
  })

  it('delegates to the same body as v1_heartbeat_lease and keeps one signature', async () => {
    const defs = await query<{ fn: string; def: string; config: string[] | null }>(
      `select n.nspname || '.' || p.proname as fn, pg_get_functiondef(p.oid) as def, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname = 'public' and p.proname = 'v1_heartbeat_lease')
           or (n.nspname = 'app_private' and p.proname = 'heartbeat_lease_entry')`,
    )
    const defOf = (name: string) => defs.find((row) => row.fn === name)?.def ?? ''
    // 오버로드 없음 — 공개 함수는 정확히 하나(다른 함수들 사이에서도).
    const count = await query<{ count: number }>(
      `select count(*)::int as count from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_heartbeat_lease'`,
    )
    expect(count[0].count).toBe(1)
    const flatJwt = defOf('public.v1_heartbeat_lease').replace(/\s+/g, ' ')
    const flatEntry = defOf('app_private.heartbeat_lease_entry').replace(/\s+/g, ' ')
    expect(flatJwt).toContain('app_private.heartbeat_lease_entry( app_private.current_entity()')
    expect(flatEntry).toContain('app_private.heartbeat_lease_impl')
    expect(defs.find((row) => row.fn === 'public.v1_heartbeat_lease')?.config ?? []).toContain('search_path=""')

    // 같은 입력이면 JWT 경로와 키 경로의 응답 모양·값이 같다(requestId·일감 id·시각 제외).
    const jwtTask = await insertTask({ title: 'A32 위임 JWT' })
    const jwtClaim = await claimTask(jwtTask, 'agent')
    expect(jwtClaim.ok, JSON.stringify(jwtClaim)).toBe(true)
    const key = await issueKey(await newAgent('delegate'))
    const keyTask = await insertTask({ title: 'A32 위임 키' })
    await claimViaKey(key, keyTask)

    const checkpoint = { done: ['1'], next: '2' }
    const beatJwt = await heartbeat(jwtTask, 'agent', {
      note: '위임 동일성',
      next: '다음',
      checkpoint: JSON.stringify(checkpoint),
    })
    const beatKey = await apiCall<HeartbeatData>(key, 'heartbeat', {
      taskId: keyTask,
      progressNote: '위임 동일성',
      nextStep: '다음',
      checkpoint,
    })
    expect(beatJwt.ok, JSON.stringify(beatJwt)).toBe(true)
    expect(beatKey.ok, JSON.stringify(beatKey)).toBe(true)
    expect(Object.keys(beatKey.data).sort()).toEqual(Object.keys(beatJwt.data).sort())
    expect(Object.keys(beatKey.data.task ?? {}).sort()).toEqual(Object.keys(beatJwt.data.task ?? {}).sort())
    expect(beatKey.data.heartbeatCount).toBe(beatJwt.data.heartbeatCount)
    expect(beatKey.data.checkpointSaved).toBe(beatJwt.data.checkpointSaved)
    expect(beatKey.data.task?.checkpoint).toEqual(beatJwt.data.task?.checkpoint)
    expect(beatKey.data.task?.version).toBe(beatJwt.data.task?.version)
  })

  it('returns the same VERSION_CONFLICT-family answer for a stale expected version', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A32 버전' })
    await claimViaKey(key, taskId)
    const rows = await query<{ version: number }>(
      `select version from app_private.tasks where id = '${taskId}'`,
    )
    const current = rows[0].version

    const stale = await apiCall<HeartbeatData>(key, 'heartbeat', {
      taskId,
      expectedVersion: current - 1,
    })
    expect(stale.ok).toBe(false)
    expect(stale.code).toBe('CONFLICT')
    expect(stale.data).toMatchObject({
      reason: 'VERSION_MISMATCH',
      expectedVersion: current - 1,
      currentVersion: current,
    })

    const fresh = await apiCall<HeartbeatData>(key, 'heartbeat', { taskId, expectedVersion: current })
    expect(fresh.ok, JSON.stringify(fresh)).toBe(true)
    expect(fresh.data.task?.version).toBe(current + 1)
  })

  it('keeps expiry and maximum-lease refusals and idempotent replay on the key path', async () => {
    const expiredKey = await issueKey(await newAgent('expired'))
    const expiredTask = await insertTask({ title: 'A32 만료' })
    await claimViaKey(expiredKey, expiredTask)
    await query(
      `update app_private.tasks set locked_until = now() - interval '1 second' where id = '${expiredTask}'`,
    )
    const expired = await apiCall<HeartbeatData>(expiredKey, 'heartbeat', { taskId: expiredTask })
    expect(expired.ok).toBe(false)
    expect(expired.code).toBe('CONFLICT')
    expect(expired.data).toMatchObject({ reason: 'LEASE_EXPIRED' })

    const cappedKey = await issueKey(await newAgent('capped'))
    const cappedTask = await insertTask({ title: 'A32 최대 임대' })
    await claimViaKey(cappedKey, cappedTask)
    await query(
      `update app_private.tasks set lease_started_at = now() - interval '3 hours' where id = '${cappedTask}'`,
    )
    const capped = await apiCall<HeartbeatData>(cappedKey, 'heartbeat', { taskId: cappedTask })
    expect(capped.ok).toBe(false)
    expect(capped.code).toBe('CONFLICT')
    expect(capped.data).toMatchObject({ reason: 'LEASE_MAX_REACHED' })

    const replayKey = await issueKey(await newAgent('idem'))
    const replayTask = await insertTask({ title: 'A32 멱등' })
    await claimViaKey(replayKey, replayTask)
    const requestId = crypto.randomUUID()
    const first = await apiCall<HeartbeatData>(replayKey, 'heartbeat', {
      taskId: replayTask,
      progressNote: '진행',
      requestId,
    })
    const again = await apiCall<HeartbeatData>(replayKey, 'heartbeat', {
      taskId: replayTask,
      progressNote: '진행',
      requestId,
    })
    expect(first.ok).toBe(true)
    expect(again.ok).toBe(true)
    expect(again.replayed).toBe(true)
    expect(again.data.heartbeatCount).toBe(1)
    const events = await query<{ count: number }>(
      `select count(*)::int as count from app_private.events
        where target_id = '${replayTask}' and event_type = 'task.heartbeat'`,
    )
    expect(events[0].count).toBe(1)
  })

  it('leaves the six earlier actions unchanged', async () => {
    const key = await issueKey()

    // unknown action 문구는 heartbeat 를 안내하되 코드·field 는 그대로다.
    const unknown = await apiCall(key, 'nope')
    expect(unknown.ok).toBe(false)
    expect(unknown.code).toBe('VALIDATION_ERROR')
    expect(unknown.data).toMatchObject({ field: 'p_action' })
    expect(unknown.message).toContain('heartbeat')

    const zeroLimit = await apiCall(key, 'feed', { limit: 0 })
    expect(zeroLimit.code).toBe('VALIDATION_ERROR')
    expect(zeroLimit.data).toMatchObject({ field: 'p_limit' })

    // 키 경로 whoami·feed 는 A30 과 같은 모양이다.
    const who = await apiCall<{ entity?: { handle?: string } }>(key, 'whoami')
    expect(who.data.entity?.handle).toBe('agent1')
    const feed = await apiCall<{ count?: number; tasks?: unknown[] }>(key, 'feed', { status: 'open', limit: 10 })
    expect(feed.ok).toBe(true)
    expect(feed.data.count).toBe(0)
    expect(feed.data.tasks).toEqual([])

    // 공개 함수 권한: anon 은 v1_agent_api 만, v1_heartbeat_lease 는 authenticated 만.
    const grants = await query<{ api_anon: boolean; beat_anon: boolean; beat_authed: boolean }>(
      `select has_function_privilege('anon', 'public.v1_agent_api(text, text, jsonb)', 'execute') as api_anon,
              has_function_privilege('anon', 'public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint)', 'execute') as beat_anon,
              has_function_privilege('authenticated', 'public.v1_heartbeat_lease(uuid, text, text, jsonb, uuid, bigint)', 'execute') as beat_authed`,
    )
    expect(grants[0]).toEqual({ api_anon: true, beat_anon: false, beat_authed: true })
  })
})

describe('A34 notice ack loop', () => {
  type NoticeCreateData = {
    notice: {
      id: string
      title: string
      summary: string
      audience: Record<string, unknown>
      requiresAck: boolean
      ackDeadline: string | null
      parentNoticeId: string | null
      status: string
    }
    recipients: number
  }
  type NoticeStatusData = {
    notice: { id: string; title: string; status: string; chainDepth: number; createdBy: { handle: string } | null }
    counts: {
      total: number
      ackRequired: number
      pending: number
      applied: number
      failed: number
      blocked: number
      notApplicable: number
      informed: number
      acked: number
    }
    recipients: { handle: string; name: string; state: string; note: string | null; attempts: number; ackedAt: string | null }[]
    unacked: string[]
    overdue: string[]
    followups: { id: string; counts: { pending: number } }[]
  }
  type MyNoticesData = {
    notices: {
      id: string
      title: string
      summary: string
      requiresAck: boolean
      ackDeadline: string | null
      overdue: boolean
      state: string
      parentNoticeId: string | null
      createdAt: string
    }[]
    recent: { id: string; title: string; state: string; note: string | null }[]
    stats: { pending: number; overdue: number; returned: number; capped: boolean }
  }
  type AckData = {
    noticeId: string
    state: string
    previousState: string
    note: string | null
    attempts: number
    ackedAt: string
    idempotent: boolean
    remainingPending?: number
  }

  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  /** 운영에서는 관리자/총괄만 부르는 발급 헬퍼를 슈퍼유저로 실행한다. */
  async function issueKey(uid: string, label = 'notice-key-test'): Promise<string> {
    const id = await entityIdOf(uid)
    const rows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${id}', '${label}') as key`,
    )
    return rows[0].key
  }

  /** JWT 없이 anon 롤로 부른다 — 실제 에이전트의 curl 경로와 같다. */
  function apiCall<T = Record<string, unknown>>(
    key: string,
    action: string,
    args: Record<string, unknown> = {},
  ): Promise<Envelope<T>> {
    return as('anon', '', () =>
      rpc<Envelope<T>>(
        'public.v1_agent_api',
        `'${key}', '${action}', '${JSON.stringify(args)}'::jsonb`,
      ),
    )
  }

  function createNotice(
    options: {
      title?: string
      body?: Record<string, unknown>
      audience?: Record<string, unknown>
      requiresAck?: boolean
      deadline?: string | null
    } = {},
    sub = ADMIN_UID,
  ): Promise<Envelope<NoticeCreateData>> {
    const body = options.body ?? { summary: '본문 요약', steps: ['1단계'] }
    const audience = options.audience ?? { kind: 'all' }
    return as('authenticated', sub, () =>
      rpc<Envelope<NoticeCreateData>>(
        'public.v1_notice_create',
        `'${options.title ?? '시험 공지'}', '${JSON.stringify(body)}'::jsonb, ` +
          `'${JSON.stringify(audience)}'::jsonb, ${options.requiresAck ?? true}, ` +
          `${options.deadline ? `'${options.deadline}'::timestamptz` : 'null::timestamptz'}, null::uuid`,
      ),
    )
  }

  it('freezes the audience as recipients at issue time (all / handles / capability)', async () => {
    const all = await createNotice()
    expect(all.ok, JSON.stringify(all)).toBe(true)
    // 발행자(관리자)는 자기 공지의 대상이 아니다.
    expect(all.data.recipients).toBe(3)

    const frozen = await query<{ handle: string; state: string }>(
      `select e.handle, r.state
         from app_private.notice_recipients r
         join app_private.entities e on e.id = r.agent_id
        where r.notice_id = '${all.data.notice.id}'
        order by e.handle`,
    )
    expect(frozen.map((row) => row.handle)).toEqual(['agent1', 'agent2', 'lmb'])
    expect(frozen.every((row) => row.state === 'pending')).toBe(true)

    // 대상 판정이 나중에 바뀌어도 이미 발행한 공지의 수신자 행은 그대로다.
    await query(`update app_private.entities set status = 'paused' where handle = 'agent2'`)
    const still = await query<{ n: number }>(
      `select count(*)::int as n from app_private.notice_recipients where notice_id = '${all.data.notice.id}'`,
    )
    expect(still[0].n).toBe(3)
    await query(`update app_private.entities set status = 'active' where handle = 'agent2'`)

    // handles 대상 — 있는 handle 만 받고, 없는 handle 은 조용히 빠지지 않고 거절한다.
    const handles = await createNotice({ title: '명단 공지', audience: { kind: 'handles', handles: ['agent1', 'agent2'] } })
    expect(handles.ok, JSON.stringify(handles)).toBe(true)
    expect(handles.data.recipients).toBe(2)

    const typo = await createNotice({ audience: { kind: 'handles', handles: ['agent1', 'nobody'] } })
    expect(typo.ok).toBe(false)
    expect(typo.code).toBe('VALIDATION_ERROR')
    expect((typo.data as unknown as { unknownHandles: string[] }).unknownHandles).toEqual(['nobody'])

    // capability 대상 — 엔티티 meta.capabilities 로 푼다.
    await query(
      `update app_private.entities set meta = '{"capabilities":["apply_submit"]}'::jsonb
        where handle = 'agent2'`,
    )
    const byCap = await createNotice({ audience: { kind: 'capability', capability: 'apply_submit' } })
    expect(byCap.ok, JSON.stringify(byCap)).toBe(true)
    expect(byCap.data.recipients).toBe(1)
    const capRows = await query<{ handle: string }>(
      `select e.handle from app_private.notice_recipients r
         join app_private.entities e on e.id = r.agent_id
        where r.notice_id = '${byCap.data.notice.id}'`,
    )
    expect(capRows.map((row) => row.handle)).toEqual(['agent2'])

    // 대상 0명이면 발행하지 않는다.
    const none = await createNotice({ audience: { kind: 'capability', capability: 'nobody_has_this' } })
    expect(none.ok).toBe(false)
    expect(none.code).toBe('VALIDATION_ERROR')
    expect((none.data as unknown as { reason: string }).reason).toBe('NO_RECIPIENTS')

    // 회신을 요구하지 않는 공지는 'informed' 로 굳고 미회신으로 세지 않는다.
    const info = await createNotice({ title: '안내 공지', requiresAck: false })
    expect(info.ok, JSON.stringify(info)).toBe(true)
    const infoStates = await query<{ state: string }>(
      `select state from app_private.notice_recipients where notice_id = '${info.data.notice.id}'`,
    )
    expect(infoStates.map((row) => row.state)).toEqual(['informed', 'informed', 'informed'])
  })

  it('lists only my unacked notices through the agent key, small and without the body', async () => {
    const key = await issueKey(AGENT_UID)
    const created = await createNotice({
      title: '키 경로 공지',
      body: { summary: '가'.repeat(400), steps: ['1', '2', '3'], data: { note: 'payload' } },
    })
    expect(created.ok).toBe(true)
    // 다른 에이전트에게만 간 공지는 내 목록에 없다.
    const others = await createNotice({ title: '남의 공지', audience: { kind: 'handles', handles: ['agent2', 'lmb'] } })

    const mine = await apiCall<MyNoticesData>(key, 'notices', {})
    expect(mine.ok, JSON.stringify(mine)).toBe(true)
    expect(mine.data.notices).toHaveLength(1)
    const item = mine.data.notices[0]
    expect(item.id).toBe(created.data.notice.id)
    expect(item.state).toBe('pending')
    expect(item.requiresAck).toBe(true)
    // 본문·steps 는 목록에 없다. 요약만 200자로 잘려 온다.
    expect(Object.keys(item).sort()).toEqual(
      ['ackDeadline', 'createdAt', 'id', 'overdue', 'parentNoticeId', 'requiresAck', 'state', 'summary', 'title'].sort(),
    )
    expect(item.summary).toHaveLength(200)
    expect(JSON.stringify(mine)).not.toContain('1단계')
    expect(mine.data.stats).toMatchObject({ pending: 1, overdue: 0, returned: 1, capped: false })

    // JWT 경로도 같은 응답이다.
    const viaJwt = await asAgent(() => rpc<Envelope<MyNoticesData>>('public.v1_my_notices', `false, 20`))
    expect(viaJwt.ok).toBe(true)
    expect(viaJwt.data.notices).toEqual(mine.data.notices)

    // 전문은 회신 전에 한 건씩 받는다.
    const body = await asAgent(() =>
      rpc<Envelope<{ notice: { body: { summary: string; steps: string[] }; myState: string } }>>(
        'public.v1_get_notice',
        `'${created.data.notice.id}'::uuid`,
      ),
    )
    expect(body.ok).toBe(true)
    expect(body.data.notice.body.steps).toEqual(['1', '2', '3'])
    expect(body.data.notice.myState).toBe('pending')

    const notMine = await asAgent(() =>
      rpc<Envelope>('public.v1_get_notice', `'${others.data.notice.id}'::uuid`),
    )
    expect(notMine.ok).toBe(false)
    expect(notMine.code).toBe('NOT_FOUND')

    const othersMine = await asAgent2(() =>
      rpc<Envelope<{ notice: { id: string } }>>('public.v1_get_notice', `'${others.data.notice.id}'::uuid`),
    )
    expect(othersMine.ok).toBe(true)
    expect(othersMine.data.notice.id).toBe(others.data.notice.id)
  })

  it('records applied/failed through the key, keeps same-state repeats idempotent', async () => {
    const created = await createNotice()
    const noticeId = created.data.notice.id
    const knKey = await issueKey(AGENT_UID)
    const jsKey = await issueKey(AGENT2_UID)

    const applied = await apiCall<AckData>(knKey, 'ack', { noticeId, state: 'applied', note: 'API 로 전환 완료' })
    expect(applied.ok, JSON.stringify(applied)).toBe(true)
    expect(applied.data).toMatchObject({ state: 'applied', previousState: 'pending', idempotent: false, attempts: 1 })
    expect(applied.data.remainingPending).toBe(2)

    const again = await apiCall<AckData>(knKey, 'ack', { noticeId, state: 'applied', note: '두 번째 호출' })
    expect(again.ok).toBe(true)
    expect(again.data).toMatchObject({ state: 'applied', idempotent: true, attempts: 1 })
    expect(again.data.note).toBe('API 로 전환 완료')

    const failed = await apiCall<AckData>(jsKey, 'ack', { noticeId, state: 'failed', note: '로그인 세션 없음' })
    expect(failed.ok, JSON.stringify(failed)).toBe(true)
    expect(failed.data).toMatchObject({ state: 'failed', previousState: 'pending', idempotent: false, attempts: 1 })

    const row = await query<{ state: string; note: string; attempts: number; acked_at: string | null }>(
      `select r.state, r.note, r.attempts, r.acked_at
         from app_private.notice_recipients r
         join app_private.entities e on e.id = r.agent_id
        where r.notice_id = '${noticeId}' and e.handle = 'agent1'`,
    )
    expect(row[0].state).toBe('applied')
    expect(row[0].note).toBe('API 로 전환 완료')
    expect(row[0].attempts).toBe(1)
    expect(row[0].acked_at).not.toBeNull()

    // 바뀐 상태는 attempts 를 올리고 이벤트를 남긴다.
    const changed = await apiCall<AckData>(jsKey, 'ack', { noticeId, state: 'blocked', note: '권한 없음' })
    expect(changed.ok).toBe(true)
    expect(changed.data).toMatchObject({ state: 'blocked', previousState: 'failed', attempts: 2 })

    const events = await query<{ event_type: string; severity: string }>(
      `select event_type, severity from app_private.events where target_id = '${noticeId}' order by created_at`,
    )
    expect(events.map((event) => event.event_type)).toEqual([
      'notice.created',
      'notice.applied',
      'notice.failed',
      'notice.blocked',
    ])
    expect(events[2].severity).toBe('warning')
  })

  it('rejects an unknown state, someone else\'s noticeId and a closed notice', async () => {
    const created = await createNotice({ audience: { kind: 'handles', handles: ['agent1'] } })
    const noticeId = created.data.notice.id
    const jsKey = await issueKey(AGENT2_UID)

    const bad = await apiCall(jsKey, 'ack', { noticeId, state: 'done' })
    expect(bad.ok).toBe(false)
    expect(bad.code).toBe('VALIDATION_ERROR')

    const missing = await apiCall(jsKey, 'ack', { state: 'applied' })
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('VALIDATION_ERROR')

    // 남의 공지 ID 는 존재도 알리지 않는다.
    const notMine = await apiCall(jsKey, 'ack', { noticeId, state: 'applied' })
    expect(notMine.ok).toBe(false)
    expect(notMine.code).toBe('NOT_FOUND')

    const knKey = await issueKey(AGENT_UID)
    const acked = await apiCall(knKey, 'ack', { noticeId, state: 'applied' })
    expect(acked.ok).toBe(true)

    const closed = await asAdmin(() => rpc<Envelope>('public.v1_notice_close', `'${noticeId}'::uuid, '시험 종료'`))
    expect(closed.ok, JSON.stringify(closed)).toBe(true)
    const afterClose = await apiCall(knKey, 'ack', { noticeId, state: 'failed' })
    expect(afterClose.ok).toBe(false)
    expect(afterClose.code).toBe('CONFLICT')

    // 닫힌 공지는 회신 목록에도 더 이상 뜨지 않는다.
    const mine = await apiCall<MyNoticesData>(await issueKey(AGENT2_UID), 'notices', { includeAcked: true })
    expect(mine.data.notices).toHaveLength(0)
  })

  it('aggregates the roster in v1_notice_status and names the unacked handles', async () => {
    const created = await createNotice({ title: '현황 공지' })
    const noticeId = created.data.notice.id
    const knKey = await issueKey(AGENT_UID)
    await apiCall(knKey, 'ack', { noticeId, state: 'applied', note: '완료' })
    // agent2 는 실패, lmb 는 미회신으로 남긴다.
    const jsKey = await issueKey(AGENT2_UID)
    await apiCall(jsKey, 'ack', { noticeId, state: 'failed', note: '실패' })

    const status = await asAdmin(() => rpc<Envelope<NoticeStatusData>>('public.v1_notice_status', `'${noticeId}'::uuid`))
    expect(status.ok, JSON.stringify(status)).toBe(true)
    expect(status.data.counts).toEqual({
      total: 3,
      ackRequired: 3,
      pending: 1,
      applied: 1,
      failed: 1,
      blocked: 0,
      notApplicable: 0,
      informed: 0,
      acked: 2,
    })
    expect(status.data.unacked).toEqual(['lmb'])
    expect(status.data.notice).toMatchObject({ id: noticeId, status: 'active', chainDepth: 1 })
    expect(status.data.notice.createdBy?.handle).toBe('admin')
    // 미회신이 먼저, 그다음 실패·막힘, 적용은 뒤에 온다.
    expect(status.data.recipients.map((row) => row.state)).toEqual(['pending', 'failed', 'applied'])

    // 마감이 지난 미회신은 overdue 로 표시된다.
    const overdueNotice = await createNotice({
      title: '마감 공지',
      audience: { kind: 'handles', handles: ['agent1'] },
      deadline: new Date(Date.now() + 60_000).toISOString(),
    })
    await query(
      `update app_private.notices set ack_deadline = now() - interval '1 hour'
        where id = '${overdueNotice.data.notice.id}'`,
    )
    const overdueStatus = await asAdmin(() =>
      rpc<Envelope<NoticeStatusData>>('public.v1_notice_status', `'${overdueNotice.data.notice.id}'::uuid`),
    )
    expect(overdueStatus.data.overdue).toEqual(['agent1'])
    const mine = await apiCall<MyNoticesData>(knKey, 'notices', {})
    expect(mine.data.notices[0]).toMatchObject({ id: overdueNotice.data.notice.id, overdue: true })
    expect(mine.data.stats.overdue).toBe(1)
  })

  it('re-broadcasts only the unacked/failed recipients and links the parent notice', async () => {
    const created = await createNotice({ title: '재공지 원본', body: { summary: '원본 요약', steps: ['A'] } })
    const noticeId = created.data.notice.id
    await apiCall(await issueKey(AGENT_UID), 'ack', { noticeId, state: 'applied' })
    await apiCall(await issueKey(AGENT2_UID), 'ack', { noticeId, state: 'failed', note: '막힘' })
    // lmb 는 pending 으로 남는다.

    const followup = await asAdmin(() =>
      rpc<Envelope<NoticeCreateData & { parentNoticeId: string; handles: string[] }>>(
        'public.v1_notice_followup',
        `'${noticeId}'::uuid, null, null, null, null, null`,
      ),
    )
    expect(followup.ok, JSON.stringify(followup)).toBe(true)
    expect(followup.data.handles).toEqual(['agent2', 'lmb'])
    expect(followup.data.recipients).toBe(2)
    expect(followup.data.parentNoticeId).toBe(noticeId)

    const child = followup.data.notice
    expect(child.parentNoticeId).toBe(noticeId)
    expect(child.title).toBe('재공지 원본')

    const childRecipients = await query<{ handle: string }>(
      `select e.handle from app_private.notice_recipients r
         join app_private.entities e on e.id = r.agent_id
        where r.notice_id = '${child.id}' order by e.handle`,
    )
    expect(childRecipients.map((row) => row.handle)).toEqual(['agent2', 'lmb'])

    // 본문은 부모를 그대로 잇고, 재공지 사유를 data 에 남긴다.
    const childBody = await query<{ body: { summary: string; steps: string[]; data: Record<string, string> } }>(
      `select body from app_private.notices where id = '${child.id}'`,
    )
    expect(childBody[0].body.steps).toEqual(['A'])
    expect(childBody[0].body.data).toMatchObject({ followupOf: noticeId })

    // 적용한 에이전트에게는 재공지가 가지 않는다.
    const knMine = await apiCall<MyNoticesData>(await issueKey(AGENT_UID), 'notices', {})
    expect(knMine.data.notices.some((item) => item.parentNoticeId === noticeId)).toBe(false)

    const parentStatus = await asAdmin(() => rpc<Envelope<NoticeStatusData>>('public.v1_notice_status', `'${noticeId}'::uuid`))
    expect(parentStatus.data.followups).toHaveLength(1)
    expect(parentStatus.data.followups[0].id).toBe(child.id)
    expect(parentStatus.data.followups[0].counts.pending).toBe(2)

    // 상태를 골라 재공지할 수 있다(failed 만).
    const failedOnly = await asAdmin(() =>
      rpc<Envelope<{ handles: string[] }>>(
        'public.v1_notice_followup',
        `'${noticeId}'::uuid, array['failed'], '실패자 재공지', null, null, null`,
      ),
    )
    expect(failedOnly.ok, JSON.stringify(failedOnly)).toBe(true)
    expect(failedOnly.data.handles).toEqual(['agent2'])

    // 재공지할 대상이 없으면 발행하지 않는다.
    const none = await asAdmin(() =>
      rpc<Envelope>(
        'public.v1_notice_followup',
        `'${child.id}'::uuid, array['not_applicable'], null, null, null, null`,
      ),
    )
    expect(none.ok).toBe(false)
    expect(none.code).toBe('VALIDATION_ERROR')
    expect((none.data as unknown as { reason: string }).reason).toBe('NO_RECIPIENTS')

    // 닫힌 공지에는 재공지하지 않는다.
    await asAdmin(() => rpc<Envelope>('public.v1_notice_close', `'${noticeId}'::uuid, '정리'`))
    const closedFollowup = await asAdmin(() =>
      rpc<Envelope>('public.v1_notice_followup', `'${noticeId}'::uuid, null, null, null, null, null`),
    )
    expect(closedFollowup.ok).toBe(false)
    expect(closedFollowup.code).toBe('CONFLICT')
  })

  it('stops an endless re-broadcast chain at depth 5', async () => {
    let current = (await createNotice({ title: '연쇄 공지' })).data.notice.id
    const codes: string[] = []

    for (let round = 0; round < 6; round += 1) {
      const next = await asAdmin(() =>
        rpc<Envelope<{ notice: { id: string } }>>(
          'public.v1_notice_followup',
          `'${current}'::uuid, null, null, null, null, null`,
        ),
      )
      if (next.ok) {
        current = next.data.notice.id
      } else {
        codes.push(next.code)
        break
      }
    }

    expect(codes).toEqual(['LIMIT_EXCEEDED'])
    const depth = await query<{ n: number }>(
      `select app_private.notice_chain_depth('${current}'::uuid) as n`,
    )
    expect(depth[0].n).toBe(5)
    const size = await query<{ n: number }>(
      `select app_private.notice_chain_size('${current}'::uuid) as n`,
    )
    expect(size[0].n).toBe(5)
  })

  it('lets only the admin or the orchestrator issue a notice', async () => {
    const agentDenied = await createNotice({}, AGENT_UID)
    expect(agentDenied.ok).toBe(false)
    expect(agentDenied.code).toBe('FORBIDDEN')

    const viewerDenied = await createNotice({}, VIEWER_UID)
    expect(viewerDenied.ok).toBe(false)
    expect(viewerDenied.code).toBe('FORBIDDEN')

    const unlinked = await as('authenticated', '', () => rpc<Envelope>('public.v1_notice_create', `'x', '{"summary":"y"}'::jsonb`))
    expect(unlinked.ok).toBe(false)
    expect(unlinked.code).toBe('UNAUTHENTICATED')

    // 총괄(이명박, orchestrate)은 JWT 로도 키로도 발행한다.
    const lmbJwt = await createNotice({ title: '총괄 공지' }, LMB_UID)
    expect(lmbJwt.ok, JSON.stringify(lmbJwt)).toBe(true)
    expect(lmbJwt.data.notice.audience).toEqual({ kind: 'all' })

    const lmbKey = await issueKey(LMB_UID)
    // orchestrate 보유자는 발행자 자신뿐이라 대상이 0명 → 발행하지 않는다.
    const viaKey = await apiCall<NoticeCreateData>(lmbKey, 'notice_create', {
      title: '총괄 키 공지',
      body: { summary: '키로 발행', steps: ['S1'] },
      audience: { kind: 'capability', capability: 'orchestrate' },
    })
    expect(viaKey.ok).toBe(false)
    expect(viaKey.code).toBe('VALIDATION_ERROR')

    const viaKey2 = await apiCall<NoticeCreateData>(lmbKey, 'notice_create', {
      title: '총괄 키 공지 2',
      body: { summary: '키로 발행', steps: ['S1'] },
      audience: { kind: 'handles', handles: ['agent1'] },
    })
    expect(viaKey2.ok, JSON.stringify(viaKey2)).toBe(true)

    // 일반 에이전트는 같은 키 경로로 발행할 수 없다.
    const agentKey = await issueKey(AGENT_UID)
    const agentViaKey = await apiCall(agentKey, 'notice_create', { title: '몰래', body: { summary: 'x' } })
    expect(agentViaKey.ok).toBe(false)
    expect(agentViaKey.code).toBe('FORBIDDEN')

    const agentStatus = await apiCall(agentKey, 'notice_status', { noticeId: lmbJwt.data.notice.id })
    expect(agentStatus.ok).toBe(false)
    expect(agentStatus.code).toBe('FORBIDDEN')

    const agentList = await apiCall(agentKey, 'notice_list', {})
    expect(agentList.ok).toBe(false)
    expect(agentList.code).toBe('FORBIDDEN')

    // 목록은 관리자에게 최신순으로 온다.
    const list = await asAdmin(() => rpc<Envelope<{ notices: { id: string; counts: { total: number } }[]; count: number }>>('public.v1_list_notices', `null, 20`))
    expect(list.ok).toBe(true)
    expect(list.data.count).toBe(2)
    expect(list.data.notices[0].id).toBe(viaKey2.data.notice.id)
  })

  it('rejects a notice body that carries a secret and keeps the payload bounded', async () => {
    const secret = await createNotice({
      body: { summary: '키 전달', data: { apiKey: 'should-not-be-here' } },
    })
    expect(secret.ok).toBe(false)
    expect(secret.code).toBe('VALIDATION_ERROR')
    expect((secret.data as unknown as { reason: string }).reason).toBe('SECRET_IN_BODY')

    const nested = await createNotice({ body: { summary: '중첩', steps: ['x'], data: { deeper: { password: 'x' } } } })
    expect(nested.ok).toBe(false)
    expect(nested.code).toBe('VALIDATION_ERROR')

    const tooBig = await createNotice({ body: { summary: 'big', data: { blob: 'x'.repeat(40_000) } } })
    expect(tooBig.ok).toBe(false)
    expect(tooBig.code).toBe('VALIDATION_ERROR')

    const pastDeadline = await createNotice({ deadline: new Date(Date.now() - 60_000).toISOString() })
    expect(pastDeadline.ok).toBe(false)
    expect(pastDeadline.code).toBe('VALIDATION_ERROR')

    const emptyTitle = await createNotice({ title: '   ' })
    expect(emptyTitle.ok).toBe(false)
    expect(emptyTitle.code).toBe('VALIDATION_ERROR')
  })

  it('keeps the notice list response small (20 pending, summary capped)', async () => {
    const key = await issueKey(AGENT_UID)
    const summary = '가'.repeat(200)
    const title = '키링 정제 안내'
    for (let index = 0; index < 24; index += 1) {
      const created = await createNotice({ title, body: { summary, steps: ['1'] } })
      expect(created.ok, JSON.stringify(created)).toBe(true)
    }

    // 기본 호출(10건, 요약 200자)은 10KB 이하다 — 폴링 표준 호출.
    const standard = await apiCall<MyNoticesData>(key, 'notices', {})
    const standardBytes = Buffer.byteLength(JSON.stringify(standard), 'utf8')
    expect(standard.data.notices).toHaveLength(10)
    expect(standard.data.stats).toMatchObject({ pending: 24, returned: 10, capped: true })
    expect(standardBytes).toBeLessThanOrEqual(10 * 1024)

    // 상한(20건)을 줘도 20건에서 멈추고, 본문·steps 는 실리지 않는다.
    const capped = await apiCall<MyNoticesData>(key, 'notices', { limit: 100 })
    expect(capped.data.notices).toHaveLength(20)
    expect(capped.data.stats.returned).toBe(20)
    expect(capped.data.notices.every((item) => item.summary.length <= 200)).toBe(true)
    const cappedBytes = Buffer.byteLength(JSON.stringify(capped), 'utf8')
    expect(cappedBytes).toBeLessThan(20 * 1024)
    expect(JSON.stringify(capped)).not.toContain('steps')
  })

  it('keeps the new tables and functions on the same security boundary', async () => {
    const rls = await query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class
        where oid in ('app_private.notices'::regclass, 'app_private.notice_recipients'::regclass)`,
    )
    expect(rls.every((row) => row.relrowsecurity)).toBe(true)

    const policies = await query(
      `select * from pg_policies where schemaname = 'app_private' and tablename in ('notices', 'notice_recipients')`,
    )
    expect(policies).toHaveLength(0)

    await expect(as('authenticated', AGENT_UID, () => query('select * from app_private.notices'))).rejects.toMatchObject({
      code: '42501',
    })
    await expect(as('anon', '', () => query('select * from app_private.notice_recipients'))).rejects.toMatchObject({
      code: '42501',
    })

    // 공지 RPC 는 anon 에 열지 않는다(v1_agent_api 만 anon 이다).
    const grants = await query<{ fn: string; anon: boolean; authenticated: boolean }>(
      `select p.proname as fn,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('v1_notice_create', 'v1_notice_status', 'v1_notice_followup',
                            'v1_list_notices', 'v1_notice_close', 'v1_my_notices',
                            'v1_get_notice', 'v1_ack_notice')
        order by p.proname`,
    )
    expect(grants).toHaveLength(8)
    expect(grants.every((row) => row.anon === false)).toBe(true)
    expect(grants.every((row) => row.authenticated === true)).toBe(true)

    // security definer + 고정 search_path.
    const cfg = await query<{ fn: string; config: string[] | null; prosecdef: boolean }>(
      `select p.proname as fn, p.proconfig as config, p.prosecdef
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private'
          and p.proname in ('notice_create_entry', 'notice_status_entry', 'notice_followup_entry',
                            'notices_for_agent', 'ack_notice_entry', 'agent_notice_action')`,
    )
    expect(cfg).toHaveLength(6)
    expect(cfg.every((row) => row.prosecdef)).toBe(true)
    expect(cfg.every((row) => (row.config ?? []).includes('search_path=""'))).toBe(true)
  })
})
describe('A37 x-api-key header support', () => {
  type AgentEntity = { id: string; role: string; kind: string; name: string; handle: string | null; status: string }
  type FeedData = {
    tasks?: { id: string; status: string; title: string; objective?: string | null }[]
    count?: number
    entity?: AgentEntity
    task?: { id: string; status: string; version: number; leaseToken?: string | null; payload?: Record<string, unknown> | null }
  }

  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  /** 운영에서는 관리자만 부르는 발급 헬퍼를 슈퍼유저로 실행한다. */
  async function issueKey(uid = AGENT_UID, label = 'a37-header-key-test'): Promise<string> {
    const agentId = await entityIdOf(uid)
    const rows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentId}', '${label}') as key`,
    )
    return rows[0].key
  }

  /**
   * 실제 에이전트의 curl 과 같은 조건: PostgREST 가 세션에 넣는 `request.headers` 를
   * 그대로 흉내 낸 뒤 anon 롤 + JWT 없음으로 부른다. `headers` 가 null 이면 설정을 지운다.
   */
  async function callWithHeaders<T = Record<string, unknown>>(
    headers: Record<string, unknown> | string | null,
    key: string | null,
    action: string,
    args: Record<string, unknown> = {},
    omitArgs = false,
  ): Promise<Envelope<T>> {
    const headerText = headers === null
      ? null
      : typeof headers === 'string'
        ? headers
        : JSON.stringify(headers)

    await db.exec(
      headerText === null
        ? 'reset request.headers;'
        : `set request.headers = '${headerText.replace(/'/g, "''")}';`,
    )

    try {
      const keySql = key === null ? 'null' : `'${key}'`
      const argSql = omitArgs
        ? `${keySql}, '${action}'`
        : `${keySql}, '${action}', '${JSON.stringify(args)}'::jsonb`

      return await as('anon', '', () => rpc<Envelope<T>>('public.v1_agent_api', argSql))
    } finally {
      await db.exec('reset request.headers;')
    }
  }

  const headersWith = (key: string) => ({ 'x-api-key': key, accept: '*/*', 'content-type': 'application/json' })

  async function insertTask(options: {
    title: string
    status?: string
    payload?: Record<string, unknown>
  }): Promise<string> {
    const id = crypto.randomUUID()
    await query(
      `insert into app_private.tasks (id, title, kind, status, priority, payload)
       values ('${id}', '${options.title}', 'EXECUTE', '${options.status ?? 'open'}', 40,
               '${JSON.stringify(options.payload ?? {})}'::jsonb)`,
    )
    return id
  }

  it('authenticates from the x-api-key header alone when p_api_key is empty', async () => {
    const key = await issueKey()

    for (const bodyKey of [null, '']) {
      const who = await callWithHeaders<FeedData>(headersWith(key), bodyKey, 'whoami')

      expect(who.ok, JSON.stringify(who)).toBe(true)
      expect(who.code).toBe('OK')
      expect(who.data.entity).toMatchObject({
        id: await entityIdOf(AGENT_UID),
        role: 'agent',
        kind: 'agent',
        name: 'Agent One',
        handle: 'agent1',
        status: 'active',
      })
      // 응답은 본문 키 경로와 같은 키 집합이다(헤더 때문에 새 필드가 생기지 않는다).
      expect(Object.keys(who.data.entity ?? {}).sort()).toEqual(
        ['handle', 'id', 'kind', 'name', 'role', 'status'],
      )
    }

    // 헤더로 인증한 호출도 키 사용 시각을 남긴다(A30 last_used_at).
    const used = await query<{ last_used_at: string | null }>(
      'select last_used_at from app_private.agent_api_keys',
    )
    expect(used[0].last_used_at).not.toBeNull()
  })

  it('serves the same feed from the header key as from the body key', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: '헤더 키 피드 검증', payload: { objective: '헤더로 폴링' } })

    const viaBody = await callWithHeaders<FeedData>(null, key, 'feed', { status: 'open', limit: 10 })
    const viaHeader = await callWithHeaders<FeedData>(headersWith(key), null, 'feed', { status: 'open', limit: 10 })
    const viaHeaderNoArgs = await callWithHeaders<FeedData>(headersWith(key), null, 'feed', {}, true)

    expect(viaHeader.ok, JSON.stringify(viaHeader)).toBe(true)
    const ids = (data: FeedData) => (data.tasks ?? []).map((task) => task.id)
    expect(ids(viaHeader.data)).toContain(taskId)
    expect(ids(viaHeader.data)).toEqual(ids(viaBody.data))
    expect(viaHeader.data.count).toBe(viaBody.data.count)
    // 경량 피드(A29) 그대로 — payload 는 목록에 실리지 않는다.
    expect(JSON.stringify(viaHeader.data)).not.toContain('payload')
    // p_args 를 생략해도 기본값('{}')으로 동작한다.
    expect(ids(viaHeaderNoArgs.data)).toEqual(ids(viaHeader.data))
  })

  it('keeps the body p_api_key path unchanged (A30 regression)', async () => {
    const key = await issueKey()

    // 헤더 없음(빈 설정) + 본문 키 → 예전과 동일.
    const who = await callWithHeaders<FeedData>(null, key, 'whoami')
    expect(who.ok).toBe(true)
    expect(who.data.entity?.handle).toBe('agent1')

    // p_api_key 를 생략한 2인자 호출도 p_action 만으로 동작한다(기본값).
    const twoArg = await callWithHeaders<FeedData>(headersWith(key), null, 'whoami', {}, true)
    expect(twoArg.ok).toBe(true)

    // 본문 키가 틀리면 헤더에 옳은 키가 있어도 인증되지 않는다(명시 인자 우선).
    const wrong = `aur_live_${'0'.repeat(64)}`
    const bodyWins = await callWithHeaders<FeedData>(headersWith(key), wrong, 'whoami')
    expect(bodyWins.ok).toBe(false)
    expect(bodyWins.code).toBe('UNAUTHENTICATED')

    // 반대로 본문 키가 옳으면 헤더 키가 틀려도 본문으로 인증된다.
    const bodyOk = await callWithHeaders<FeedData>(headersWith(wrong), key, 'whoami')
    expect(bodyOk.ok).toBe(true)
    expect(bodyOk.data.entity?.handle).toBe('agent1')
  })

  it('returns UNAUTHENTICATED when no key arrives in the body or the header', async () => {
    const key = await issueKey()

    const cases: { headers: Record<string, unknown> | string | null; bodyKey: string | null }[] = [
      { headers: null, bodyKey: null },
      { headers: '', bodyKey: null },
      { headers: {}, bodyKey: null },
      { headers: { accept: '*/*' }, bodyKey: null },
      { headers: { 'x-api-key': '' }, bodyKey: null },
      { headers: { 'x-api-key': '   ' }, bodyKey: null },
      { headers: null, bodyKey: '   ' },
      { headers: { 'x-api-key': 'aur_live_short' }, bodyKey: null },
    ]

    for (const item of cases) {
      const response = await callWithHeaders<FeedData>(item.headers, item.bodyKey, 'whoami')
      expect(response.ok, JSON.stringify({ item, response })).toBe(false)
      expect(response.code).toBe('UNAUTHENTICATED')
      // 키 원문·길이·앞자리를 응답에 싣지 않는다.
      expect(JSON.stringify(response)).not.toContain(key)
      expect(JSON.stringify(response)).not.toContain('aur_live_short')
    }

    // 위 거절이 '헤더 경로가 아예 안 되어서'가 아님을 같은 테스트에서 확인한다.
    const withKey = await callWithHeaders<FeedData>(headersWith(key), null, 'whoami')
    expect(withKey.ok).toBe(true)
  })

  it('returns UNAUTHENTICATED for a wrong or revoked header key', async () => {
    const key = await issueKey()
    const agentId = await entityIdOf(AGENT_UID)

    const wrong = await callWithHeaders<FeedData>(headersWith(`aur_live_${'a'.repeat(64)}`), null, 'whoami')
    expect(wrong.ok).toBe(false)
    expect(wrong.code).toBe('UNAUTHENTICATED')

    // 같은 헤더 경로로 옳은 키는 통한다(거절이 기능 부재 때문이 아님).
    const good = await callWithHeaders<FeedData>(headersWith(key), null, 'whoami')
    expect(good.ok).toBe(true)

    // 취소한 키는 헤더로 와도 통하지 않는다.
    await query(`select app_private.revoke_agent_key(id) from app_private.agent_api_keys where agent_id = '${agentId}'`)
    const revoked = await callWithHeaders<FeedData>(headersWith(key), null, 'whoami')
    expect(revoked.ok).toBe(false)
    expect(revoked.code).toBe('UNAUTHENTICATED')

    // 비활성 엔티티의 키도 마찬가지다 — 멈추기 전에는 헤더로 통하고, 멈춘 뒤에는 막힌다.
    const other = await issueKey(AGENT2_UID, 'a37-paused')
    const beforePause = await callWithHeaders<FeedData>(headersWith(other), null, 'whoami')
    expect(beforePause.ok).toBe(true)
    expect(beforePause.data.entity?.handle).toBe('agent2')

    await query(`update app_private.entities set status = 'paused' where auth_user_id = '${AGENT2_UID}'`)
    const paused = await callWithHeaders<FeedData>(headersWith(other), null, 'whoami')
    expect(paused.ok).toBe(false)
    expect(paused.code).toBe('UNAUTHENTICATED')
  })

  it('never raises when request.headers is missing, empty, not JSON or not an object', async () => {
    const key = await issueKey()

    const broken: (Record<string, unknown> | string | null)[] = [
      null, // 설정 자체가 없음
      '', // 빈 문자열
      'not-json', // JSON 이 아님
      '{"x-api-key":', // 잘린 JSON
      '[]', // 배열
      '"aur_live_value"', // 문자열
      'null', // JSON null
      '42', // 숫자
      { 'x-api-key': { nested: 'value' } }, // 문자열이 아닌 값(중복 헤더 등)
      { 'x-api-key': ['a', 'b'] }, // 배열 값
      { 'x-api-key': 12345 }, // 숫자 값
    ]

    for (const headers of broken) {
      const response = await callWithHeaders<FeedData>(headers, null, 'whoami')
      expect(response.ok, JSON.stringify({ headers, response })).toBe(false)
      expect(response.code).toBe('UNAUTHENTICATED')
    }

    // 같은 깨진 설정에서도 옳은 본문 키는 그대로 동작한다(헤더 처리가 인증을 막지 않는다).
    const bodyOk = await callWithHeaders<FeedData>('not-json', key, 'whoami')
    expect(bodyOk.ok).toBe(true)

    // 깨진 설정을 모두 지우면 헤더 키가 다시 통한다(위 거절은 값 판정이지 예외가 아니다).
    const recovered = await callWithHeaders<FeedData>(headersWith(key), null, 'whoami')
    expect(recovered.ok).toBe(true)
  })

  it('finds the header name regardless of case and trims surrounding spaces', async () => {
    const key = await issueKey()

    const upper = await callWithHeaders<FeedData>({ 'X-Api-Key': key }, null, 'whoami')
    expect(upper.ok, JSON.stringify(upper)).toBe(true)

    const spaced = await callWithHeaders<FeedData>({ 'x-api-key': `  ${key}  ` }, null, 'whoami')
    expect(spaced.ok).toBe(true)

    // 같은 이름이 대소문자만 다르게 여러 번 오면 정확히 소문자인 쪽(PostgREST 정규화)을 쓴다.
    const wrong = `aur_live_${'b'.repeat(64)}`
    const both = await callWithHeaders<FeedData>({ 'x-api-key': wrong, 'X-Api-Key': key }, null, 'whoami')
    expect(both.ok).toBe(false)
    expect(both.code).toBe('UNAUTHENTICATED')
  })

  it('keeps the write path, masking boundary and action validation on the header path', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: '헤더 키 수령 검증', payload: { objective: '수령' } })

    const claimed = await callWithHeaders<FeedData>(headersWith(key), null, 'claim', { taskId })
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    expect(claimed.data.task?.status).toBe('claimed')
    expect(claimed.data.task?.leaseToken).toBeTruthy()
    expect(
      await query<{ status: string; claimed_by: string }>(
        `select status, claimed_by from app_private.tasks where id = '${taskId}'`,
      ),
    ).toEqual([{ status: 'claimed', claimed_by: await entityIdOf(AGENT_UID) }])

    const events = await query<{ event_type: string }>(
      `select event_type from app_private.events where target_id = '${taskId}'`,
    )
    expect(events.map((row) => row.event_type)).toContain('task.claimed')

    // 제한 표식 일감은 헤더 키로도 목록에 없고, id 로 수령할 수 없다(A19 경계 유지).
    const restrictedId = await insertTask({
      title: '관리자 전용',
      payload: { objective: '비밀', restrictedToAdmin: true },
    })
    const feed = await callWithHeaders<FeedData>(headersWith(key), null, 'feed', { status: 'open', limit: 50 })
    expect((feed.data.tasks ?? []).map((task) => task.id)).not.toContain(restrictedId)

    const denied = await callWithHeaders<FeedData>(headersWith(key), null, 'claim', { taskId: restrictedId })
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('NOT_FOUND')

    // 알 수 없는 action 은 기존과 같은 VALIDATION_ERROR 다.
    const unknown = await callWithHeaders<FeedData>(headersWith(key), null, 'poll')
    expect(unknown.ok).toBe(false)
    expect(unknown.code).toBe('VALIDATION_ERROR')
    expect(unknown.data).toMatchObject({ field: 'p_action' })
  })

  it('keeps one public function with defaulted arguments and the same privileges', async () => {
    const fns = await query<{
      proname: string
      pronargs: number
      pronargdefaults: number
      prosecdef: boolean
      config: string[] | null
      anon: boolean
      authenticated: boolean
    }>(
      `select p.proname,
              p.pronargs,
              p.pronargdefaults,
              p.prosecdef,
              p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_agent_api'`,
    )

    // 오버로드 없이 1개, 인자 3개 모두 기본값을 가진다(p_api_key 생략 = 헤더 경로).
    expect(fns).toHaveLength(1)
    expect(fns[0].pronargs).toBe(3)
    expect(fns[0].pronargdefaults).toBe(3)
    expect(fns[0].prosecdef).toBe(true)
    expect(fns[0].config ?? []).toContain('search_path=""')
    expect(fns[0].anon).toBe(true)
    expect(fns[0].authenticated).toBe(true)

    const args = await query<{ name: string; has_default: boolean }>(
      `select a.argname as name,
              (a.ordinal_position > p.pronargs - p.pronargdefaults) as has_default
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
         cross join lateral unnest(p.proargnames) with ordinality as a(argname, ordinal_position)
        where n.nspname = 'public' and p.proname = 'v1_agent_api'
        order by a.ordinal_position`,
    )
    expect(args.map((row) => row.name)).toEqual(['p_api_key', 'p_action', 'p_args'])
    expect(args.every((row) => row.has_default)).toBe(true)

    // 헤더 헬퍼는 내부용 — 세 역할 모두 execute 권한이 없다.
    const helper = await query<{ prosecdef: boolean; config: string[] | null; anon: boolean; authenticated: boolean }>(
      `select p.prosecdef,
              p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.proname = 'request_header'`,
    )
    expect(helper).toHaveLength(1)
    expect(helper[0].prosecdef).toBe(true)
    expect(helper[0].config ?? []).toContain('search_path=""')
    expect(helper[0].anon).toBe(false)
    expect(helper[0].authenticated).toBe(false)

    await expect(
      as('authenticated', AGENT_UID, () => query(`select app_private.request_header('x-api-key')`)),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

// ---------------------------------------------------------------------------
// A39 — v1_agent_api 보고서 조회 reports·report
//   앞 단계 결과 보고서를 에이전트 키 하나로 읽는다. 기존 v1_list_reports·v1_get_report
//   (authenticated 전용)는 그대로 두고, 같은 본문을 엔티티 인자로 옮겨 두 경로가 같은 응답을 낸다.
//   restrictedToAdmin 경계(A15)는 키 경로에서도 같다.
// ---------------------------------------------------------------------------
describe('A39 agent API reports', () => {
  async function entityIdOf(uid: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `select id from app_private.entities where auth_user_id = '${uid}'`,
    )
    return rows[0].id
  }

  async function issueKey(uid = AGENT_UID, label = 'a39-key-test'): Promise<string> {
    const agentId = await entityIdOf(uid)
    const rows = await query<{ key: string }>(
      `select app_private.issue_agent_key('${agentId}', '${label}') as key`,
    )
    return rows[0].key
  }

  /** JWT 없이 anon 롤로 부른다 — 실제 에이전트의 curl 경로와 같다. */
  function apiCall<T = Record<string, unknown>>(
    key: string,
    action: string,
    args: Record<string, unknown> = {},
  ): Promise<Envelope<T>> {
    return as('anon', '', () =>
      rpc<Envelope<T>>(
        'public.v1_agent_api',
        `'${key}', '${action}', '${JSON.stringify(args)}'::jsonb`,
      ),
    )
  }

  /** A37 헤더 경로 — 본문 키 없이 x-api-key 만 붙인 호출. */
  async function headerCall<T = Record<string, unknown>>(
    key: string,
    action: string,
    args: Record<string, unknown> = {},
  ): Promise<Envelope<T>> {
    const headers = JSON.stringify({ 'x-api-key': key, accept: '*/*' }).replace(/'/g, "''")
    await db.exec(`set request.headers = '${headers}';`)
    try {
      return await as('anon', '', () =>
        rpc<Envelope<T>>(
          'public.v1_agent_api',
          `null, '${action}', '${JSON.stringify(args)}'::jsonb`,
        ),
      )
    } finally {
      await db.exec('reset request.headers;')
    }
  }

  async function insertReport(options: {
    summary: string
    kind?: string
    status?: string
    taskId?: string | null
    threadId?: string | null
    restricted?: boolean
    created?: string
    revisionOf?: string | null
  }): Promise<string> {
    const body = options.restricted
      ? `'{"text":"관리자 전용 본문","markdown":"# 관리자만","restrictedToAdmin":true}'::jsonb`
      : `'{"text":"근거 본문 전체","markdown":"# 근거"}'::jsonb`
    const rows = await query<{ id: string }>(
      `insert into app_private.reports
         (task_id, thread_id, author_entity_id, kind, status, summary, body, evidence, metadata,
          revision_of, created_at)
       values (
         ${options.taskId ? `'${options.taskId}'` : 'null'},
         ${options.threadId ? `'${options.threadId}'` : 'null'},
         (select id from app_private.entities where auth_user_id = '${AGENT_UID}'),
         '${options.kind ?? 'result'}',
         '${options.status ?? 'submitted'}',
         '${options.summary}',
         ${body},
         '[{"source_url":"https://example.org/a","source_title":"공식 공고","source_type":"official"}]'::jsonb,
         '{"verdict":"pass"}'::jsonb,
         ${options.revisionOf ? `'${options.revisionOf}'` : 'null'},
         coalesce(nullif('${options.created ?? ''}', '')::timestamptz, now())
       )
       returning id`,
    )
    return rows[0].id
  }

  async function insertTask(options: {
    title: string
    restricted?: boolean
  }): Promise<string> {
    const payload = options.restricted ? `'{"restrictedToAdmin":true}'::jsonb` : `'{}'::jsonb`
    const rows = await query<{ id: string }>(
      `insert into app_private.tasks (title, kind, status, priority, payload)
       values ('${options.title}', 'EXECUTE', 'open', 40, ${payload})
       returning id`,
    )
    return rows[0].id
  }

  type ReportItem = { id: string; kind: string; status: string; summary: string; body?: unknown }
  type ReportListData = {
    reports: ReportItem[]
    count: number
    total: number
    offset: number
    limit: number
    nextOffset: number | null
    filters: Record<string, unknown>
  }
  type ReportDetailData = {
    report: { id: string; summary: string; body: Record<string, unknown>; evidence: unknown[]; metadata: Record<string, unknown> }
    taskDetail: { id: string; title: string } | null
    revisions: { id: string }[]
    answers: { id: string } | null
  }

  it('lists the same reports through the agent key as through the JWT path', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A39 결과 업무' })
    const first = await insertReport({ summary: 'A39 어제 결과', taskId, created: '2026-12-10T12:00:00Z' })
    const second = await insertReport({
      summary: 'A39 오늘 검증',
      kind: 'verification',
      created: '2026-12-12T12:00:00Z',
    })

    const viaKey = await apiCall<ReportListData>(key, 'reports')
    const viaJwt = await call<ReportListData>('agent', 'public.v1_list_reports')

    expect(viaKey.ok, JSON.stringify(viaKey)).toBe(true)
    expect(viaKey.code).toBe('OK')
    expect(viaKey.data).toEqual(viaJwt.data)
    expect(viaKey.data.total).toBe(2)
    expect(viaKey.data.count).toBe(2)
    expect(viaKey.data.reports.map((r) => r.id)).toEqual([second, first])
    // 목록은 본문을 싣지 않는다(P6 계약) — 전문은 report 액션 한 건으로 받는다.
    for (const item of viaKey.data.reports) expect(item).not.toHaveProperty('body')
    expect(viaKey.data.filters).toMatchObject({ kind: null, status: null, taskId: null })
  })

  it('filters by kind, status, task, thread, period and query, and paginates', async () => {
    const key = await issueKey()
    const thread = await query<{ id: string }>(
      `insert into app_private.entities (kind, role, status, name)
       values ('thread', 'agent', 'active', 'A39 인계 스레드')
       returning id`,
    )
    const threadId = thread[0].id
    const taskId = await insertTask({ title: 'A39 필터 업무' })
    const old = await insertReport({ summary: 'A39 오래된 결과', taskId, created: '2026-12-10T12:00:00Z' })
    const verified = await insertReport({
      summary: 'A39 검증 보고',
      kind: 'verification',
      status: 'verified',
      threadId,
      created: '2026-12-12T12:00:00Z',
    })
    const recent = await insertReport({ summary: 'A39 최신 결과', taskId, created: '2026-12-13T12:00:00Z' })

    const byKind = await apiCall<ReportListData>(key, 'reports', { kind: 'verification' })
    expect(byKind.ok, JSON.stringify(byKind)).toBe(true)
    expect(byKind.data.reports.map((r) => r.id)).toEqual([verified])
    expect(byKind.data.total).toBe(1)

    const byStatus = await apiCall<ReportListData>(key, 'reports', { status: 'verified' })
    expect(byStatus.data.reports.map((r) => r.id)).toEqual([verified])

    const byTask = await apiCall<ReportListData>(key, 'reports', { taskId })
    expect(byTask.data.reports.map((r) => r.id)).toEqual([recent, old])

    const byThread = await apiCall<ReportListData>(key, 'reports', { threadId })
    expect(byThread.data.reports.map((r) => r.id)).toEqual([verified])

    const byPeriod = await apiCall<ReportListData>(key, 'reports', {
      from: '2026-12-11T00:00:00Z',
      to: '2026-12-13T00:00:00Z',
    })
    expect(byPeriod.data.reports.map((r) => r.id)).toEqual([verified])

    const byQuery = await apiCall<ReportListData>(key, 'reports', { query: '최신' })
    expect(byQuery.data.reports.map((r) => r.id)).toEqual([recent])

    const byBodyText = await apiCall<ReportListData>(key, 'reports', { query: '근거 본문' })
    expect(byBodyText.data.total).toBe(3)

    // 페이지 — 같은 필터를 JWT 경로로 부른 결과와 페이지 필드까지 같다.
    const page1 = await apiCall<ReportListData>(key, 'reports', { limit: 2, offset: 0 })
    const page2 = await apiCall<ReportListData>(key, 'reports', { limit: 2, offset: 2 })
    expect(page1.data.count).toBe(2)
    expect(page1.data.nextOffset).toBe(2)
    expect(page2.data.count).toBe(1)
    expect(page2.data.nextOffset).toBeNull()
    const jwtPage = await call<ReportListData>(
      'agent',
      'public.v1_list_reports',
      `null, null, null, null, null, null, null, 2, 2`,
    )
    expect(page2.data).toEqual(jwtPage.data)

    // limit/offset 은 v1_list_reports 와 같은 클램프(1~100, 0 이상)를 따른다.
    const clamped = await apiCall<ReportListData>(key, 'reports', { limit: 500, offset: -3 })
    expect(clamped.ok).toBe(true)
    expect(clamped.data.limit).toBe(100)
    expect(clamped.data.offset).toBe(0)
  })

  it('returns one report with the full body and task detail', async () => {
    const key = await issueKey()
    const taskId = await insertTask({ title: 'A39 단건 업무' })
    const original = await insertReport({ summary: 'A39 원본', taskId })
    const reportId = await insertReport({
      summary: 'A39 수정본',
      kind: 'correction',
      revisionOf: original,
      taskId,
    })

    const detail = await apiCall<ReportDetailData>(key, 'report', { reportId })
    const jwtDetail = await call<ReportDetailData>('agent', 'public.v1_get_report', `'${reportId}'`)

    expect(detail.ok, JSON.stringify(detail)).toBe(true)
    expect(detail.code).toBe('OK')
    expect(detail.data).toEqual(jwtDetail.data)
    expect(detail.data.report.body.text).toBe('근거 본문 전체')
    expect(detail.data.report.metadata).toEqual({ verdict: 'pass' })
    expect(detail.data.report.evidence).toHaveLength(1)
    expect(detail.data.taskDetail?.id).toBe(taskId)
    expect(detail.data.taskDetail?.title).toBe('A39 단건 업무')
    // 원본 답변은 revisionOf 로 이어진다.
    expect(detail.data.answers?.id).toBe(original)

    // snake_case 별칭과 p_ 접두 별칭도 같은 reportId 로 읽는다.
    const snake = await apiCall<ReportDetailData>(key, 'report', { report_id: reportId })
    const prefixed = await apiCall<ReportDetailData>(key, 'report', { p_report_id: reportId })
    expect(snake.data.report.id).toBe(reportId)
    expect(prefixed.data.report.id).toBe(reportId)
  })

  it('rejects a missing or malformed reportId and unknown fields', async () => {
    const key = await issueKey()

    const missing = await apiCall(key, 'report')
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect(missing.data).toMatchObject({ field: 'reportId' })

    const malformed = await apiCall(key, 'report', { reportId: 'not-a-uuid' })
    expect(malformed.code).toBe('VALIDATION_ERROR')
    expect(malformed.data).toMatchObject({ field: 'reportId' })

    const unknownField = await apiCall(key, 'report', { id: crypto.randomUUID() })
    expect(unknownField.code).toBe('VALIDATION_ERROR')
    expect(unknownField.data).toMatchObject({ field: 'p_args', unknownFields: ['id'] })

    const tooMuch = await apiCall(key, 'report', { reportId: crypto.randomUUID(), wait: true })
    expect(tooMuch.code).toBe('VALIDATION_ERROR')

    const absent = await apiCall(key, 'report', { reportId: crypto.randomUUID() })
    expect(absent.ok).toBe(false)
    expect(absent.code).toBe('NOT_FOUND')
  })

  it('rejects malformed list filters instead of silently returning everything', async () => {
    const key = await issueKey()
    await insertReport({ summary: 'A39 필터 검증용' })

    const cases: { args: Record<string, unknown>; field: string }[] = [
      { args: { taskId: 'nope' }, field: 'taskId' },
      { args: { threadId: 'nope' }, field: 'threadId' },
      { args: { from: 'yesterday' }, field: 'from' },
      { args: { to: '2026-13-40' }, field: 'to' },
      { args: { limit: 'many' }, field: 'limit' },
      { args: { offset: '1.5' }, field: 'offset' },
    ]

    for (const item of cases) {
      const response = await apiCall(key, 'reports', item.args)
      expect(response.ok, JSON.stringify({ item, response })).toBe(false)
      expect(response.code, item.field).toBe('VALIDATION_ERROR')
      expect(response.data, item.field).toMatchObject({ field: item.field })
    }

    // 모르는 필드(오타)는 전체 목록을 조용히 돌려주지 않는다.
    const typo = await apiCall(key, 'reports', { since: '2026-12-01' })
    expect(typo.code).toBe('VALIDATION_ERROR')
    expect(typo.data).toMatchObject({ field: 'p_args', unknownFields: ['since'] })

    // kind·status·기간 순서 검증은 v1_list_reports 본문 그대로다.
    const badKind = await apiCall(key, 'reports', { kind: 'unknown' })
    expect(badKind.code).toBe('VALIDATION_ERROR')
    expect(badKind.data).toMatchObject({ field: 'p_kind' })

    const badRange = await apiCall(key, 'reports', {
      from: '2026-12-13T00:00:00Z',
      to: '2026-12-12T00:00:00Z',
    })
    expect(badRange.code).toBe('VALIDATION_ERROR')
    expect(badRange.data).toMatchObject({ field: 'p_to' })
  })

  it('keeps restrictedToAdmin reports hidden on the key path', async () => {
    const agentKey = await issueKey()
    const adminKey = await issueKey(ADMIN_UID, 'a39-admin')
    const secretTask = await insertTask({ title: 'A39 관리자 전용 업무', restricted: true })
    const openId = await insertReport({ summary: 'A39 팀 공개 보고서' })
    const secretId = await insertReport({ summary: 'A39 관리자 전용 보고서', restricted: true, taskId: secretTask })

    const agentList = await apiCall<ReportListData>(agentKey, 'reports')
    expect(agentList.ok).toBe(true)
    expect(agentList.data.total).toBe(1)
    expect(agentList.data.reports.map((r) => r.id)).toEqual([openId])
    expect(JSON.stringify(agentList)).not.toContain('관리자 전용')

    const agentDetail = await apiCall(agentKey, 'report', { reportId: secretId })
    expect(agentDetail.ok).toBe(false)
    expect(agentDetail.code).toBe('NOT_FOUND')
    expect(JSON.stringify(agentDetail)).not.toContain('관리자 전용 본문')

    const adminList = await apiCall<ReportListData>(adminKey, 'reports')
    expect(adminList.data.total).toBe(2)
    const adminDetail = await apiCall<ReportDetailData>(adminKey, 'report', { reportId: secretId })
    expect(adminDetail.ok, JSON.stringify(adminDetail)).toBe(true)
    expect(adminDetail.data.report.body.text).toBe('관리자 전용 본문')
    expect(adminDetail.data.taskDetail?.title).toBe('A39 관리자 전용 업무')
  })

  it('works from the x-api-key header and rejects wrong, revoked or missing keys', async () => {
    const key = await issueKey()
    const reportId = await insertReport({ summary: 'A39 헤더 조회' })

    const viaHeader = await headerCall<ReportListData>(key, 'reports')
    const viaBody = await apiCall<ReportListData>(key, 'reports')
    expect(viaHeader.ok, JSON.stringify(viaHeader)).toBe(true)
    expect(viaHeader.data.reports.map((r) => r.id)).toEqual(viaBody.data.reports.map((r) => r.id))

    const headerDetail = await headerCall<ReportDetailData>(key, 'report', { reportId })
    expect(headerDetail.ok).toBe(true)
    expect(headerDetail.data.report.id).toBe(reportId)

    const noKey = await as('anon', '', () => rpc<Envelope>('public.v1_agent_api', `null, 'reports'`))
    expect(noKey.ok).toBe(false)
    expect(noKey.code).toBe('UNAUTHENTICATED')

    const wrong = await apiCall(`aur_live_${'a'.repeat(64)}`, 'reports')
    expect(wrong.ok).toBe(false)
    expect(wrong.code).toBe('UNAUTHENTICATED')

    const agentId = await entityIdOf(AGENT_UID)
    await query(
      `select app_private.revoke_agent_key(id) from app_private.agent_api_keys where agent_id = '${agentId}'`,
    )
    const revoked = await apiCall<ReportListData>(key, 'reports')
    expect(revoked.ok).toBe(false)
    expect(revoked.code).toBe('UNAUTHENTICATED')
    // 응답에 키 원문을 싣지 않는다.
    expect(JSON.stringify(revoked)).not.toContain(key)
  })

  it('keeps the JWT report RPCs unchanged and delegates to the entity-argument bodies', async () => {
    const defs = await query<{ proname: string; def: string; config: string[] | null }>(
      `select p.proname, pg_get_functiondef(p.oid) as def, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('v1_list_reports', 'v1_get_report')
        order by p.proname`,
    )
    expect(defs).toHaveLength(2)
    const listDef = defs.find((row) => row.proname === 'v1_list_reports')?.def ?? ''
    const detailDef = defs.find((row) => row.proname === 'v1_get_report')?.def ?? ''
    expect(listDef).toContain('app_private.list_reports_for')
    expect(detailDef).toContain('app_private.get_report_for')
    for (const row of defs) expect(row.config ?? []).toContain('search_path=""')

    // 공개 보고서 RPC 권한은 그대로 — anon 없음, authenticated 있음.
    const grants = await query<{
      list_anon: boolean
      list_authed: boolean
      detail_anon: boolean
      detail_authed: boolean
    }>(
      `select has_function_privilege('anon', 'public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer)', 'execute') as list_anon,
              has_function_privilege('authenticated', 'public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer)', 'execute') as list_authed,
              has_function_privilege('anon', 'public.v1_get_report(uuid)', 'execute') as detail_anon,
              has_function_privilege('authenticated', 'public.v1_get_report(uuid)', 'execute') as detail_authed`,
    )
    expect(grants[0]).toEqual({
      list_anon: false,
      list_authed: true,
      detail_anon: false,
      detail_authed: true,
    })

    // anon 은 여전히 JWT 보고서 RPC 를 부를 수 없다(원래 막힌 그대로).
    await expect(
      as('anon', '', () => query(`select public.v1_list_reports()`)),
    ).rejects.toMatchObject({ code: '42501' })

    // 뷰어 역할은 키 경로와 같은 FORBIDDEN 경계다.
    const viewer = await call('viewer', 'public.v1_list_reports')
    expect(viewer.ok).toBe(false)
    expect(viewer.code).toBe('FORBIDDEN')

    // 내부 구현은 내부용 — 세 역할 모두 execute 권한이 없다.
    const inner = await query<{ proname: string; anon: boolean; authenticated: boolean }>(
      `select p.proname,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private'
          and p.proname in ('list_reports_for', 'get_report_for', 'agent_report_action', 'arg_timestamptz')
        order by p.proname`,
    )
    expect(inner).toHaveLength(4)
    for (const row of inner) {
      expect(row.anon, row.proname).toBe(false)
      expect(row.authenticated, row.proname).toBe(false)
    }

    await expect(
      as('authenticated', AGENT_UID, () => query(`select app_private.list_reports_for(null)`)),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('keeps one agent API function with the same arguments and privileges', async () => {
    const fns = await query<{
      pronargs: number
      pronargdefaults: number
      prosecdef: boolean
      config: string[] | null
      anon: boolean
      authenticated: boolean
    }>(
      `select p.pronargs,
              p.pronargdefaults,
              p.prosecdef,
              p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_agent_api'`,
    )

    expect(fns).toHaveLength(1)
    expect(fns[0].pronargs).toBe(3)
    expect(fns[0].pronargdefaults).toBe(3)
    expect(fns[0].prosecdef).toBe(true)
    expect(fns[0].config ?? []).toContain('search_path=""')
    expect(fns[0].anon).toBe(true)
    expect(fns[0].authenticated).toBe(true)

    // 기존 액션은 그대로 있고 안내 문구에 reports·report 가 더해진다.
    const def = await query<{ def: string }>(
      `select pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_agent_api'`,
    )
    for (const action of ['whoami', 'feed', 'claim', 'context', 'submit', 'fail', 'heartbeat', 'reports', 'report']) {
      expect(def[0].def, action).toContain(`'${action}'`)
    }
  })
})
