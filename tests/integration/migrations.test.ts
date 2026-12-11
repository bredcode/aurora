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
      app_private.events,
      app_private.learning_proposals,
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

const TABLES = [
  'effect_keys',
  'entities',
  'evaluations',
  'events',
  'idempotency_keys',
  'knowledge',
  'learning_proposals',
  'policies',
  'reports',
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

type Actor = 'admin' | 'agent' | 'agent2' | 'viewer' | 'anon' | 'unlinked' | 'scheduler'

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
    }
    leaseExpiresAt: string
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
    task: { id: string; status: string; heartbeatCount: number; hasCheckpoint: boolean; checkpoint: unknown }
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

  it('marks an executor connection error without disabling the binding', async () => {
    const { bindingId } = await createBinding({ agentUid: AGENT_UID })
    const { taskId, token } = await claimedTaskWithToken('인증 필요 업무')

    const reported = await reportFailure('agent', taskId, token, 'AUTH_REQUIRED', '세션이 만료됨', { bindingId })
    expect(reported.ok).toBe(true)
    expect(reported.data.toStatus).toBe('blocked')

    const row = await bindingRow(bindingId)
    expect(row.availability).toBe('connection_error_confirmed')
    expect(row.lifecycle).toBe('active')

    const refused = await claimTask(await createTask('인증 오류 후 업무'))
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('APP_UNAVAILABLE')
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
  actor: Actor = 'agent',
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
    await claimTask(taskId, 'agent')

    const sent = await call<{ message: { id: string; text: string }; threadId: string }>(
      'agent',
      'public.v1_send_message',
      `'${threadId}', '업무 분할이 필요합니다. 검증 담당을 지정해 주세요.', '${taskId}'`,
    )
    expect(sent.ok).toBe(true)
    expect(sent.data.threadId).toBe(threadId)

    const original = await call<{ message: { id: string } }>(
      'agent',
      'public.v1_send_message',
      `'${threadId}', '1차 정리입니다.', '${taskId}'`,
    )
    expect(original.ok).toBe(true)

    const correction = await call<{ message: { revisionOf: string } }>(
      'agent',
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
    await claimTask(a.taskId, 'agent')
    await claimTask(b.taskId, 'agent')

    const noTarget = await call(
      'agent',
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
      'agent',
      'public.v1_send_message',
      `'${b.threadId}', '다른 대화 정정', '${b.taskId}', 'correction', '${foreign.data.message.id}'::uuid`,
    )
    expect(cross.ok).toBe(false)
    expect(cross.code).toBe('VALIDATION_ERROR')
  })

  it('hides a thread whose task the agent cannot see', async () => {
    const { taskId, threadId } = await newPlanTask('비공개 대화')
    await claimTask(taskId, 'agent')

    const hidden = await call('agent2', 'public.v1_list_thread_messages', `'${threadId}'`)
    expect(hidden.ok).toBe(false)
    expect(hidden.code).toBe('FORBIDDEN')

    const visible = await call('agent', 'public.v1_list_thread_messages', `'${threadId}'`)
    expect(visible.ok).toBe(true)
  })
})

describe('P4 PLAN DAG registration', () => {
  it('registers a DAG atomically and releases the next task when dependencies complete', async () => {
    const { taskId: planTaskId } = await newPlanTask('신규 주제 E2E')
    await claimTask(planTaskId, 'agent')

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
      'agent',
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
    await claimTask(planTaskId, 'agent')

    const cycle = await submitPlan(
      planTaskId,
      {
        nodes: [
          planNode('a', { depends_on: ['b'] }),
          planNode('b', { depends_on: ['a'] }),
        ],
      },
      'agent',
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
      'agent',
    )
    expect(deep.ok).toBe(false)
    expect((deep.data as { reason?: string }).reason).toBe('DEPTH_EXCEEDED')

    const tooMany = await submitPlan(
      planTaskId,
      {
        nodes: Array.from({ length: 13 }, (_, i) => planNode(`n${i}`)),
      },
      'agent',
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

    const overBudget = await submitPlan(planTaskId, { nodes: Array.from({ length: 5 }, (_, i) => planNode(`b${i}`)) }, 'agent')
    expect(overBudget.ok).toBe(false)
    expect((overBudget.data as { reason?: string }).reason).toBe('ROOT_BUDGET')
  })

  it('refuses an unknown dependency, a bad key and a verify target that is not a dependency', async () => {
    const { taskId: planTaskId } = await newPlanTask('그래프 형식 오류')
    await claimTask(planTaskId, 'agent')

    const unknown = await submitPlan(
      planTaskId,
      { nodes: [planNode('a', { depends_on: ['ghost'] })] },
      'agent',
    )
    expect(unknown.ok).toBe(false)
    expect((unknown.data as { reason?: string }).reason).toBe('UNKNOWN_DEPENDENCY')

    const badKey = await submitPlan(planTaskId, { nodes: [{ ...planNode('a'), key: 'BAD KEY' }] }, 'agent')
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
      'agent',
    )
    expect(badVerify.ok).toBe(false)
    expect((badVerify.data as { reason?: string }).reason).toBe('VERIFY_TARGET')
  })

  it('lets only the plan owner or an admin register the plan', async () => {
    const { taskId: planTaskId } = await newPlanTask('권한 확인')
    await claimTask(planTaskId, 'agent')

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
    await claimTask(planTaskId, 'agent')

    const nodes: PlanNodeInput[] = [
      planNode('work', { title: '조사 수행', risk: options.risk ?? 'LOW' }),
    ]

    if (options.withVerify !== false) {
      nodes.push(planNode('check', { title: '독립 검증', kind: 'VERIFY', depends_on: ['work'], verify_target: 'work' }))
    }

    const plan = await submitPlan(planTaskId, { nodes }, 'agent')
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
    expect(verifyTask[0].status).toBe('submitted')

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
    await claimTask(planTaskId, 'agent')
    const plan = await submitPlan(
      planTaskId,
      {
        nodes: [
          planNode('work', { title: '고위험 실행', risk: 'HIGH' }),
          planNode('check', { title: '독립 검증', kind: 'VERIFY', depends_on: ['work'], verify_target: 'work' }),
        ],
      },
      'agent',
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
    await claimTask(planTaskId, actor)
    const plan = await submitPlan(planTaskId, { nodes: [planNode('work', { title: '게시 실행' })] }, actor)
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

    const receipt = await call<{ state: string }>(
      'agent',
      'public.v1_commit_effect_receipt',
      `'${workId}', 'acct1:post:abc', '{"url":"https://example.org/p/1","at":"2026-12-11T12:00:00Z"}'::jsonb`,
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
    for (let index = 0; index < 5; index += 1) {
      await proposeKnowledge('agent', {
        key: `bulk/${index}`,
        body: 'x'.repeat(3000),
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
    expect(listed.data.count).toBe(2)
    expect(listed.data.agents.map((agent) => agent.name).sort()).toEqual(['Agent One', 'Agent Two'])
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
