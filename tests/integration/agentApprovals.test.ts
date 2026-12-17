// @vitest-environment node
/**
 * INTEGRATION — A43 agent approvals against a real PostgreSQL engine.
 *
 * PGlite runs the same PostgreSQL server code as Supabase in-process, so this
 * test applies the actual files in `supabase/migrations/` and exercises the real
 * `v1_agent_api` key path (anon role + api key), SECURITY DEFINER functions and
 * RLS. It is NOT a Supabase-hosted test — the project has had the SQL applied by
 * `ops/2026-12-17-a43/DEPLOY.md`, and that is recorded there.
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
const LMB_UID = '66666666-6666-4666-8666-666666666666'

let db: PGlite

type Row = Record<string, unknown>

interface Envelope<T = Record<string, unknown>> {
  ok: boolean
  code: string
  message: string
  data: T
  requestId: string
  replayed?: boolean
}

interface ApprovalSummary {
  id: string
  status: string
  title: string
  actionType: string
  taskId: string | null
  createdAt: string
  expiresAt: string
  decidedAt: string | null
  decisionNote: string | null
  requesterHandle?: string
  summaryPreview?: string
  waitingMinutes?: number
  deduplicated?: boolean
}

interface ApprovalDetail extends ApprovalSummary {
  summary: string
  payload: Record<string, unknown>
  requester: { id: string; handle: string; name: string }
  decision: { by: { handle: string } | null; note: string | null; at: string | null }
}

async function query<T extends Row = Row>(sql: string): Promise<T[]> {
  const result = await db.query<T>(sql)
  return result.rows
}

async function as<T>(role: 'authenticated' | 'anon', sub: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set request.jwt.claim.sub = '${sub}'; set role ${role};`)
  try {
    return await fn()
  } finally {
    await db.exec('reset role;')
  }
}

const asAnon = <T>(fn: () => Promise<T>) => as('anon', '', fn)

async function rpc<T = Row>(fn: string, args = ''): Promise<T> {
  const rows = await query<{ r: T }>(`select ${fn}(${args}) as r`)
  return rows[0].r
}

function jsonArg(value: unknown): string {
  return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`
}

/** Calls v1_agent_api exactly as an agent does: anon role, key in the body. */
function api(
  key: string | null,
  action: string,
  args: Record<string, unknown> = {},
): Promise<Envelope> {
  const keySql = key === null ? 'null::text' : `'${key}'`
  return asAnon(() => rpc<Envelope>('public.v1_agent_api', `${keySql}, '${action}', ${jsonArg(args)}`))
}

/** Calls v1_agent_api with no body key so A37 takes it from the HTTP header. */
function apiViaHeader(
  key: string,
  action: string,
  args: Record<string, unknown> = {},
): Promise<Envelope> {
  return db.exec(`set request.headers = '${JSON.stringify({ 'x-api-key': key })}';`).then(() =>
    asAnon(() => rpc<Envelope>('public.v1_agent_api', `null::text, '${action}', ${jsonArg(args)}`)),
  )
}

let agent1Key: string
let agent2Key: string
let lmbKey: string
let adminKey: string

async function entityId(authUid: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `select id from app_private.entities where auth_user_id = '${authUid}'`,
  )
  return rows[0].id
}

beforeAll(async () => {
  db = await PGlite.create()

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

  expect(files).toContain('20261217090000_a43_agent_approvals.sql')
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
      app_private.reports,
      app_private.tasks,
      app_private.notices,
      app_private.notice_recipients,
      app_private.entities,
      app_private.idempotency_keys,
      auth.users
    cascade;

    insert into auth.users (id, email) values
      ('${ADMIN_UID}', 'admin@example.test'),
      ('${AGENT_UID}', 'agent@example.test'),
      ('${AGENT2_UID}', 'agent2@example.test'),
      ('${VIEWER_UID}', 'viewer@example.test'),
      ('${LMB_UID}', 'lmb@example.test');

    insert into app_private.entities (auth_user_id, role, kind, name, handle) values
      ('${ADMIN_UID}', 'admin', 'human', 'Admin', 'admin'),
      ('${AGENT_UID}', 'agent', 'agent', '민희진', 'mhj'),
      ('${AGENT2_UID}', 'agent', 'agent', '장도연', 'jdy'),
      ('${VIEWER_UID}', 'viewer', 'human', 'Viewer', 'viewer'),
      ('${LMB_UID}', 'agent', 'agent', '이명박', 'lmb');

    update app_private.entities
       set meta = '{"capabilities":["orchestrate"]}'::jsonb
     where auth_user_id = '${LMB_UID}';

    insert into app_private.resource_controls (id) values (true) on conflict (id) do nothing;
  `)

  const issue = async (uid: string, label: string): Promise<string> => {
    const id = await entityId(uid)
    const rows = await query<{ k: string }>(
      `select app_private.issue_agent_key('${id}'::uuid, '${label}') as k`,
    )
    return rows[0].k
  }

  agent1Key = await issue(AGENT_UID, 'a43-mhj')
  agent2Key = await issue(AGENT2_UID, 'a43-jdy')
  lmbKey = await issue(LMB_UID, 'a43-lmb')
  adminKey = await issue(ADMIN_UID, 'a43-admin')
})

afterAll(async () => {
  await db?.close()
})

describe('A43 request_approval', () => {
  it('records a mid-task approval request from an agent key', async () => {
    const res = await api(agent1Key, 'request_approval', {
      title: '구글 드라이브 업로드·AURORA 제출 승인',
      summary: '민희진 릴스 2편을 invia_film 드라이브에 올리고 보고서를 제출해도 되는지 확인이 필요합니다.',
      actionType: 'drive_upload',
      payload: { files: 2, folder: 'invia_film/2026-12-17' },
    })

    expect(res.ok).toBe(true)
    expect(res.code).toBe('OK')
    const data = res.data as unknown as ApprovalSummary
    expect(data.status).toBe('pending')
    expect(data.actionType).toBe('drive_upload')
    expect(data.title).toContain('승인')
    expect(typeof data.id).toBe('string')

    const rows = await query<{ action_type: string; status: string; requester_agent_id: string }>(
      `select action_type, status, requester_agent_id from app_private.agent_approvals`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].action_type).toBe('drive_upload')
    expect(rows[0].status).toBe('pending')
    expect(rows[0].requester_agent_id).toBe(await entityId(AGENT_UID))
  })

  it('defaults actionType to general and accepts a linked task', async () => {
    const task = await query<{ id: string }>(
      `insert into app_private.tasks (title, objective, kind, status, priority)
       values ('AURORA 승인 표면 실측', '스모크', 'SMOKE', 'open', 50) returning id`,
    )

    const res = await api(agent1Key, 'request_approval', {
      title: '링크된 일감에 대한 승인',
      summary: '일감에 붙은 승인 요청',
      taskId: task[0].id,
    })

    expect(res.ok).toBe(true)
    expect((res.data as unknown as ApprovalSummary).actionType).toBe('general')
    expect((res.data as unknown as ApprovalSummary).taskId).toBe(task[0].id)
  })

  it('deduplicates the same title and task while pending', async () => {
    const first = await api(agent1Key, 'request_approval', {
      title: '같은 요청',
      summary: '한 번만 접수되어야 한다',
    })
    const second = await api(agent1Key, 'request_approval', {
      title: '같은 요청',
      summary: '한 번만 접수되어야 한다',
    })

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect((second.data as unknown as ApprovalSummary).deduplicated).toBe(true)
    expect((second.data as unknown as ApprovalSummary).id).toBe((first.data as unknown as ApprovalSummary).id)

    const count = await query<{ n: number }>(`select count(*)::int as n from app_private.agent_approvals`)
    expect(count[0].n).toBe(1)
  })

  it('refuses a request without title or summary', async () => {
    const noTitle = await api(agent1Key, 'request_approval', { summary: '내용만 있음' })
    expect(noTitle.ok).toBe(false)
    expect(noTitle.code).toBe('VALIDATION_ERROR')
    expect((noTitle.data as unknown as { field: string }).field).toBe('title')

    const noSummary = await api(agent1Key, 'request_approval', { title: '제목만 있음' })
    expect(noSummary.ok).toBe(false)
    expect((noSummary.data as unknown as { field: string }).field).toBe('summary')
  })

  it('refuses unknown fields, a non-object payload and a secret in the payload', async () => {
    const typo = await api(agent1Key, 'request_approval', { title: '제목', text: '요약을 다른 이름으로' })
    expect(typo.ok).toBe(false)
    expect(typo.code).toBe('VALIDATION_ERROR')
    expect((typo.data as unknown as { unknownFields: string[] }).unknownFields).toEqual(['text'])

    const notObject = await api(agent1Key, 'request_approval', {
      title: '제목',
      summary: '요약',
      payload: 'drive에 올릴 파일 목록',
    })
    expect(notObject.ok).toBe(false)
    expect((notObject.data as unknown as { field: string }).field).toBe('payload')

    const secret = await api(agent1Key, 'request_approval', {
      title: '제목',
      summary: '요약',
      payload: { drive: { accessToken: 'redacted' } },
    })
    expect(secret.ok).toBe(false)
    expect(secret.code).toBe('VALIDATION_ERROR')
    expect((secret.data as unknown as { reason: string }).reason).toBe('SECRET_IN_PAYLOAD')

    const rows = await query<{ n: number }>(`select count(*)::int as n from app_private.agent_approvals`)
    expect(rows[0].n).toBe(0)
  })

  it('refuses an unknown actionType and an unknown taskId', async () => {
    const badType = await api(agent1Key, 'request_approval', {
      title: '제목',
      summary: '요약',
      actionType: 'anything',
    })
    expect(badType.ok).toBe(false)
    expect((badType.data as unknown as { field: string }).field).toBe('actionType')

    const badTask = await api(agent1Key, 'request_approval', {
      title: '제목',
      summary: '요약',
      taskId: '99999999-9999-4999-8999-999999999999',
    })
    expect(badTask.ok).toBe(false)
    expect((badTask.data as unknown as { field: string }).field).toBe('taskId')
  })

  it('refuses a request from an invalid key', async () => {
    const res = await api('aur_live_not_a_real_key_000000000000000000000000', 'request_approval', {
      title: '제목',
      summary: '요약',
    })
    expect(res.ok).toBe(false)
    expect(res.code).toBe('UNAUTHENTICATED')
  })

  it('caps pending requests at 20 per agent', async () => {
    const me = await entityId(AGENT_UID)
    for (let i = 0; i < 20; i += 1) {
      await db.exec(
        `insert into app_private.agent_approvals (requester_agent_id, title, summary)
         values ('${me}'::uuid, '쌓인 요청 ${i}', '요약')`,
      )
    }

    const res = await api(agent1Key, 'request_approval', { title: '21번째', summary: '요약' })
    expect(res.ok).toBe(false)
    expect((res.data as unknown as { reason: string }).reason).toBe('TOO_MANY_PENDING')
  })

  it('accepts the key from the x-api-key header (A37 path)', async () => {
    const res = await apiViaHeader(agent1Key, 'request_approval', {
      title: '헤더 키로 올린 승인',
      summary: '본문 키 없이',
    })
    expect(res.ok).toBe(true)
    expect((res.data as unknown as ApprovalSummary).status).toBe('pending')
  })
})

describe('A43 approval_status', () => {
  it('lists my own requests and shows one in full by id', async () => {
    const created = await api(agent1Key, 'request_approval', {
      title: '드라이브 업로드',
      summary: 'invia_film 폴더 업로드 승인',
      payload: { folder: 'invia_film/2026-12-17' },
    })
    const id = (created.data as unknown as ApprovalSummary).id

    // 다른 에이전트가 올린 건은 내 목록에 없다.
    await api(agent2Key, 'request_approval', { title: '남의 요청', summary: '요약' })

    const list = await api(agent1Key, 'approval_status', {})
    expect(list.ok).toBe(true)
    const data = list.data as unknown as { approvals: ApprovalSummary[]; count: number; pendingCount: number }
    expect(data.count).toBe(1)
    expect(data.pendingCount).toBe(1)
    expect(data.approvals[0].id).toBe(id)
    expect(data.approvals[0].requesterHandle).toBeUndefined()

    const one = await api(agent1Key, 'approval_status', { approvalId: id })
    expect(one.ok).toBe(true)
    const detail = (one.data as unknown as { approval: ApprovalDetail }).approval
    expect(detail.payload).toEqual({ folder: 'invia_film/2026-12-17' })
    expect(detail.summary).toContain('업로드')
    expect(detail.requester.handle).toBe('mhj')
    expect(detail.decision.by).toBeNull()
  })

  it('hides another agent approval and reports an unknown id', async () => {
    const created = await api(agent1Key, 'request_approval', { title: '비공개 요청', summary: '요약' })
    const id = (created.data as unknown as ApprovalSummary).id

    const other = await api(agent2Key, 'approval_status', { approvalId: id })
    expect(other.ok).toBe(false)
    expect(other.code).toBe('FORBIDDEN')

    const missing = await api(agent1Key, 'approval_status', {
      approvalId: '99999999-9999-4999-8999-999999999999',
    })
    expect(missing.code).toBe('NOT_FOUND')

    const badField = await api(agent1Key, 'approval_status', { approval: id })
    expect(badField.code).toBe('VALIDATION_ERROR')
    expect((badField.data as unknown as { unknownFields: string[] }).unknownFields).toEqual(['approval'])
  })

  it('marks a past-due pending request as expired on read', async () => {
    const created = await api(agent1Key, 'request_approval', { title: '기한 지난 요청', summary: '요약' })
    const id = (created.data as unknown as ApprovalSummary).id
    await db.exec(`update app_private.agent_approvals set expires_at = now() - interval '1 hour' where id = '${id}'`)

    const one = await api(agent1Key, 'approval_status', { approvalId: id })
    expect((one.data as unknown as { approval: ApprovalDetail }).approval.status).toBe('expired')
  })
})

describe('A43 approvals queue and approval_resolve', () => {
  it('keeps the queue to the orchestrator', async () => {
    await api(agent1Key, 'request_approval', { title: '승인 대기 1', summary: '요약' })

    const agent = await api(agent1Key, 'approvals', {})
    expect(agent.ok).toBe(false)
    expect(agent.code).toBe('FORBIDDEN')

    const queue = await api(lmbKey, 'approvals', {})
    expect(queue.ok).toBe(true)
    const data = queue.data as unknown as { approvals: ApprovalSummary[]; count: number; pendingCount: number }
    expect(data.count).toBe(1)
    expect(data.pendingCount).toBe(1)
    expect(data.approvals[0].requesterHandle).toBe('mhj')
    expect(data.approvals[0].summaryPreview).toBe('요약')
    expect(data.approvals[0].waitingMinutes).toBeGreaterThanOrEqual(0)

    const admin = await api(adminKey, 'approvals', {})
    expect(admin.ok).toBe(true)
  })

  it('rejects and approves, is idempotent and conflicts on a different decision', async () => {
    const created = await api(agent1Key, 'request_approval', {
      title: '반려될 요청',
      summary: '사유가 필요한 반려',
      actionType: 'spend',
    })
    const id = (created.data as unknown as ApprovalSummary).id

    const byAgent = await api(agent1Key, 'approval_resolve', { approvalId: id, decision: 'approve' })
    expect(byAgent.code).toBe('FORBIDDEN')

    const noNote = await api(lmbKey, 'approval_resolve', { approvalId: id, decision: 'reject' })
    expect(noNote.ok).toBe(false)
    expect((noNote.data as unknown as { reason: string }).reason).toBe('NOTE_REQUIRED')

    const rejected = await api(lmbKey, 'approval_resolve', {
      approvalId: id,
      decision: 'reject',
      note: '이번 건은 무료 한도 때문에 다음 주기로 미룹니다.',
    })
    expect(rejected.ok).toBe(true)
    const detail = rejected.data as unknown as ApprovalDetail
    expect(detail.status).toBe('rejected')
    expect(detail.decision.by?.handle).toBe('lmb')
    expect(detail.decision.note).toContain('다음 주기')

    const replay = await api(lmbKey, 'approval_resolve', {
      approvalId: id,
      decision: 'reject',
      note: '이번 건은 무료 한도 때문에 다음 주기로 미룹니다.',
    })
    expect(replay.ok).toBe(true)
    expect((replay.data as unknown as { replayed?: boolean }).replayed).toBe(true)

    const conflict = await api(lmbKey, 'approval_resolve', {
      approvalId: id,
      decision: 'approve',
      note: '마음이 바뀜',
    })
    expect(conflict.ok).toBe(false)
    expect(conflict.code).toBe('CONFLICT')
    expect((conflict.data as unknown as { reason: string }).reason).toBe('ALREADY_DECIDED')
  })

  it('requires an answer note when the request is a question', async () => {
    const created = await api(agent1Key, 'request_approval', {
      title: '드라이브 폴더를 어디에 만들까요',
      summary: 'invia_film 루트인지 연도 폴더인지 확인이 필요합니다.',
      actionType: 'question',
    })
    const id = (created.data as unknown as ApprovalSummary).id

    const noAnswer = await api(lmbKey, 'approval_resolve', { approvalId: id, decision: 'approve' })
    expect(noAnswer.ok).toBe(false)
    expect((noAnswer.data as unknown as { reason: string }).reason).toBe('NOTE_REQUIRED')

    const answered = await api(lmbKey, 'approval_resolve', {
      approvalId: id,
      decision: 'approve',
      note: '연도 폴더(2026) 아래 날짜 폴더로 만들어 주세요.',
    })
    expect(answered.ok).toBe(true)
    expect((answered.data as unknown as ApprovalDetail).status).toBe('approved')

    const read = await api(agent1Key, 'approval_status', { approvalId: id })
    expect((read.data as unknown as { approval: ApprovalDetail }).approval.decision.note).toContain('2026')
  })

  it('refuses to decide an expired request', async () => {
    const created = await api(agent1Key, 'request_approval', { title: '만료될 요청', summary: '요약' })
    const id = (created.data as unknown as ApprovalSummary).id
    await db.exec(`update app_private.agent_approvals set expires_at = now() - interval '1 minute' where id = '${id}'`)

    const res = await api(lmbKey, 'approval_resolve', { approvalId: id, decision: 'approve', note: '늦음' })
    expect(res.ok).toBe(false)
    expect(res.code).toBe('CONFLICT')
    expect((res.data as unknown as { reason: string }).reason).toBe('APPROVAL_EXPIRED')
  })

  it('validates decision and approval id', async () => {
    const created = await api(agent1Key, 'request_approval', { title: '제목', summary: '요약' })
    const id = (created.data as unknown as ApprovalSummary).id

    const longNote = await api(lmbKey, 'approval_resolve', {
      approvalId: id,
      decision: 'reject',
      note: '가'.repeat(2001),
    })
    expect(longNote.ok).toBe(false)
    expect(longNote.code).toBe('VALIDATION_ERROR')
    expect((longNote.data as unknown as { reason: string }).reason).toBe('NOTE_TOO_LONG')

    const badDecision = await api(lmbKey, 'approval_resolve', { approvalId: id, decision: 'maybe' })
    expect(badDecision.code).toBe('VALIDATION_ERROR')
    expect((badDecision.data as unknown as { field: string }).field).toBe('decision')

    const noId = await api(lmbKey, 'approval_resolve', { decision: 'approve' })
    expect(noId.code).toBe('VALIDATION_ERROR')
    expect((noId.data as unknown as { field: string }).field).toBe('approvalId')

    const unknown = await api(lmbKey, 'approval_resolve', { approvalId: id, decision: 'approve', comment: 'x' })
    expect(unknown.code).toBe('VALIDATION_ERROR')
    expect((unknown.data as unknown as { unknownFields: string[] }).unknownFields).toEqual(['comment'])
  })
})

describe('A43 feed carries approvals', () => {
  it('gives the requester its pending items and the decision', async () => {
    const created = await api(agent1Key, 'request_approval', {
      title: '피드로 볼 승인',
      summary: '요약',
      actionType: 'external_post',
    })
    const id = (created.data as unknown as ApprovalSummary).id

    const pendingFeed = await api(agent1Key, 'feed', {})
    expect(pendingFeed.ok).toBe(true)
    const pendingData = pendingFeed.data as unknown as { approvals: ApprovalSummary[]; approvalsPending: number }
    expect(pendingData.approvalsPending).toBe(1)
    expect(pendingData.approvals.find((item) => item.id === id)?.status).toBe('pending')

    await api(lmbKey, 'approval_resolve', {
      approvalId: id,
      decision: 'approve',
      note: '올려도 됩니다.',
    })

    const decidedFeed = await api(agent1Key, 'feed', {})
    const decidedData = decidedFeed.data as unknown as { approvals: ApprovalSummary[]; approvalsPending: number }
    expect(decidedData.approvalsPending).toBe(0)
    const decided = decidedData.approvals.find((item) => item.id === id)
    expect(decided?.status).toBe('approved')
    expect(decided?.decisionNote).toBe('올려도 됩니다.')

    // 다른 에이전트의 승인은 내 피드에 없다.
    const otherFeed = await api(agent2Key, 'feed', {})
    expect((otherFeed.data as unknown as { approvals: ApprovalSummary[] }).approvals).toHaveLength(0)
  })

  it('shows the orchestrator every pending approval with its requester', async () => {
    await api(agent1Key, 'request_approval', { title: '민희진 요청', summary: '요약' })
    await api(agent2Key, 'request_approval', { title: '장도연 요청', summary: '요약' })

    const feed = await api(lmbKey, 'feed', {})
    expect(feed.ok).toBe(true)
    const data = feed.data as unknown as { approvals: ApprovalSummary[]; approvalsPending: number }
    expect(data.approvalsPending).toBe(2)
    expect(data.approvals.map((item) => item.requesterHandle).sort()).toEqual(['jdy', 'mhj'])
    expect(data.approvals.every((item) => item.status === 'pending')).toBe(true)
  })

  it('keeps the A29 feed shape intact', async () => {
    const feed = await api(agent1Key, 'feed', {})
    const data = feed.data as unknown as { tasks: unknown[]; count: number }
    expect(Array.isArray(data.tasks)).toBe(true)
    expect(data.count).toBe(0)
  })
})

describe('A43 limits and effective expiry', () => {
  it('caps the queue and the own list while keeping the true pending count', async () => {
    for (let i = 0; i < 3; i += 1) {
      await api(agent1Key, 'request_approval', { title: `상한 확인 ${i}`, summary: '요약' })
    }

    const queue = await api(lmbKey, 'approvals', { limit: 1 })
    const q = queue.data as unknown as { approvals: ApprovalSummary[]; count: number; pendingCount: number }
    expect(q.count).toBe(1)
    expect(q.approvals).toHaveLength(1)
    expect(q.pendingCount).toBe(3)

    const all = await api(lmbKey, 'approvals', { status: 'all', limit: 2 })
    expect((all.data as unknown as { count: number }).count).toBe(2)

    const own = await api(agent1Key, 'approval_status', { limit: 2 })
    const o = own.data as unknown as { approvals: ApprovalSummary[]; count: number; pendingCount: number }
    expect(o.approvals).toHaveLength(2)
    expect(o.count).toBe(2)
    expect(o.pendingCount).toBe(3)
  })

  it('filters by effective status before the out-of-band cleanup runs', async () => {
    const stale = await api(agent1Key, 'request_approval', { title: '기한 지난 미결', summary: '요약' })
    const staleId = (stale.data as unknown as ApprovalSummary).id
    await db.exec(
      `update app_private.agent_approvals set expires_at = now() - interval '1 hour' where id = '${staleId}'`,
    )

    const pending = await api(lmbKey, 'approvals', {})
    const p = pending.data as unknown as { approvals: ApprovalSummary[]; count: number; pendingCount: number }
    expect(p.count).toBe(0)
    expect(p.pendingCount).toBe(0)

    const expired = await api(lmbKey, 'approvals', { status: 'expired' })
    const e = expired.data as unknown as { approvals: ApprovalSummary[]; count: number }
    expect(e.count).toBe(1)
    expect(e.approvals[0].status).toBe('expired')

    const own = await api(agent1Key, 'approval_status', {})
    expect((own.data as unknown as { pendingCount: number }).pendingCount).toBe(0)

    const feed = await api(agent1Key, 'feed', {})
    expect((feed.data as unknown as { approvalsPending: number }).approvalsPending).toBe(0)
  })

  it('gives the orchestrator its own decided request in the feed too', async () => {
    const mine = await api(lmbKey, 'request_approval', {
      title: '총괄 본인 질문',
      summary: '이 폴더로 해도 될까요',
      actionType: 'question',
    })
    const id = (mine.data as unknown as ApprovalSummary).id

    const before = await api(lmbKey, 'feed', {})
    expect((before.data as unknown as { approvalsPending: number }).approvalsPending).toBe(1)

    // 사람 관리자가 답한다.
    await api(adminKey, 'approval_resolve', { approvalId: id, decision: 'approve', note: '그 폴더로 하세요.' })

    const after = await api(lmbKey, 'feed', {})
    const data = after.data as unknown as { approvals: ApprovalSummary[]; approvalsPending: number }
    expect(data.approvalsPending).toBe(0)
    const answered = data.approvals.find((item) => item.id === id)
    expect(answered?.status).toBe('approved')
    expect(answered?.decisionNote).toBe('그 폴더로 하세요.')
  })
})

describe('A43 schema and security boundary', () => {
  it('enables RLS on agent_approvals and hides it from anon and authenticated', async () => {
    const rows = await query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where oid = 'app_private.agent_approvals'::regclass`,
    )
    expect(rows[0].relrowsecurity).toBe(true)

    await expect(
      as('authenticated', AGENT_UID, () => query('select * from app_private.agent_approvals')),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      asAnon(() => query('select * from app_private.agent_approvals')),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('keeps the internal implementations out of reach', async () => {
    const calls = [
      "app_private.request_approval_entry(null::app_private.entities, 't', 's', null, null, null)",
      'app_private.approval_status_for(null::app_private.entities, null, null)',
      "app_private.approval_queue_for(null::app_private.entities, null, null)",
      "app_private.resolve_agent_approval_impl(null, null, 'approve', null)",
      "app_private.agent_approval_action(null::app_private.entities, 'approvals', '{}'::jsonb)",
      "app_private.can_decide_approval(null::app_private.entities)",
      "app_private.args_unknown('{}'::jsonb, array[]::text[])",
    ]

    for (const call of calls) {
      await expect(asAnon(() => query(`select ${call} as r`))).rejects.toMatchObject({
        code: '42501',
      })
    }
  })

  it('keeps v1_agent_api a single 3-argument security definer function', async () => {
    const rows = await query<{ n: number; pronargs: number; secure: boolean }>(
      `select count(*) over ()::int as n, pronargs,
              (prosecdef) as secure
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'v1_agent_api'`,
    )
    expect(rows[0].n).toBe(1)
    expect(rows[0].pronargs).toBe(3)
    expect(rows[0].secure).toBe(true)
  })

  it('rejects an unknown action and lists the approval actions', async () => {
    const res = await api(agent1Key, 'approve_this', {})
    expect(res.code).toBe('VALIDATION_ERROR')
    expect(res.message).toContain('request_approval')
    expect(res.message).toContain('approval_resolve')
  })

  it('does not leak the key or payload into other agents feed', async () => {
    await api(agent1Key, 'request_approval', {
      title: '민감한 본문',
      summary: '요약',
      payload: { note: '내부 포인터' },
    })

    const feed = await api(agent2Key, 'feed', {})
    const serialized = JSON.stringify(feed)
    expect(serialized).not.toContain('내부 포인터')
    expect(serialized).not.toContain(agent1Key)
  })

  it('keeps the decision record when the deciding account reference is gone', async () => {
    const created = await api(agent1Key, 'request_approval', { title: '결정자 참조 끊김', summary: '요약' })
    const id = (created.data as unknown as ApprovalSummary).id
    await api(lmbKey, 'approval_resolve', { approvalId: id, decision: 'approve', note: '올려도 됩니다.' })

    // 결정자 계정이 지워지면 FK(on delete set null)가 이 모양을 만든다 — 상태는 decided_at 으로 판정.
    await db.exec(`update app_private.agent_approvals set decided_by = null where id = '${id}'`)

    const rows = await query<{ status: string; decided_by: string | null; decided_at: string | null }>(
      `select status, decided_by, decided_at from app_private.agent_approvals where id = '${id}'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('approved')
    expect(rows[0].decided_by).toBeNull()
    expect(rows[0].decided_at).not.toBeNull()

    const read = await api(agent1Key, 'approval_status', { approvalId: id })
    expect((read.data as unknown as { approval: ApprovalDetail }).approval.decision.by).toBeNull()
    expect((read.data as unknown as { approval: ApprovalDetail }).approval.status).toBe('approved')
  })

  it('keeps events append-only for approvals', async () => {
    await api(agent1Key, 'request_approval', { title: '이벤트 기록', summary: '요약' })
    const events = await query<{ event_type: string }>(
      `select event_type from app_private.events where event_type = 'approval.requested'`,
    )
    expect(events).toHaveLength(1)
    await expect(query(`update app_private.events set event_type = 'tampered'`)).rejects.toMatchObject({
      code: '42501',
    })
  })
})
