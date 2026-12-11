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
  'entities',
  'events',
  'idempotency_keys',
  'knowledge',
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
): Promise<Envelope<{ task: { id: string; status: string; version: number }; leaseExpiresAt: string }>> {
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
    expect(graph.data.statuses).toEqual(['open', 'claimed', 'submitted', 'blocked', 'done', 'cancelled'])
    expect(graph.data.terminal).toEqual(['done', 'cancelled'])

    const edges = graph.data.transitions.map((t) => `${t.from}->${t.to}`)
    expect(edges).toContain('open->claimed')
    expect(edges).toContain('claimed->submitted')
    expect(edges).toContain('submitted->done')
    expect(edges).toContain('submitted->open')
    expect(edges).toContain('blocked->open')
    expect(edges).not.toContain('done->open')
    expect(edges).not.toContain('open->done')
    expect(edges).not.toContain('cancelled->open')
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
