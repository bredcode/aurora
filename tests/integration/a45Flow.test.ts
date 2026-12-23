// @vitest-environment node
/**
 * INTEGRATION — A45 업무 흐름·집계 수정과 홈 요약 (D-106).
 *
 * PGlite 에 `supabase/migrations/` 의 실제 파일을 순서대로 적용하고, 화면과 같은 경로
 * (authenticated 역할 + JWT sub)로 RPC 를 부른다. 호스팅 Supabase 시험이 아니다.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')
const A45 = '20261223100000_a45_flow_fixes_and_home_overview.sql'

const USERS = {
  admin: '11111111-1111-4111-8111-111111111111',
  writer: '22222222-2222-4222-8222-222222222222',
  checker: '33333333-3333-4333-8333-333333333333',
  planner: '66666666-6666-4666-8666-666666666666',
} as const
type User = keyof typeof USERS

interface Envelope<T = Record<string, unknown>> {
  ok: boolean
  code: string
  message: string
  data: T
}
interface Attention {
  kind: string
  id: string
  taskId: string | null
  title: string
  detail: string | null
  expired: boolean
  actionType: string | null
}
interface Overview {
  attention: Attention[]
  counts: Record<string, number>
  results: { title: string; summary: string; taskStatus: string }[]
  active: { title: string; agentName: string; progressNote: string | null }[]
  agents: { name: string; working: boolean; lastSeenAt: string | null }[]
  emergencyStop: { reason: string } | null
}
interface Notice {
  id: string
  category: string
  state: string
  taskId: string | null
  resolvedAt: string | null
  occurrenceCount: number
  stillActive: boolean
}

let db: PGlite

async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows
}

async function call<T = Record<string, unknown>>(user: User, fn: string, ...args: unknown[]): Promise<Envelope<T>> {
  await db.exec(`set request.jwt.claim.sub = '${USERS[user]}'; set role authenticated;`)
  try {
    const holes = args.map((_, index) => `$${index + 1}`).join(', ')
    const values = args.map((arg) => (arg && typeof arg === 'object' ? JSON.stringify(arg) : arg))
    return (await query<{ r: Envelope<T> }>(`select public.${fn}(${holes}) as r`, values))[0].r
  } finally {
    await db.exec('reset role;')
  }
}

const statusOf = async (id: string) =>
  (await query<{ status: string }>('select status from app_private.tasks where id = $1', [id]))[0].status

const entityId = async (user: User) =>
  (await query<{ id: string }>('select id from app_private.entities where auth_user_id = $1', [USERS[user]]))[0].id

const eventsOf = async (id: string) =>
  (await query<{ t: string }>('select event_type as t from app_private.events where target_id = $1', [id])).map((r) => r.t)

async function insertTask(columns: Record<string, unknown>): Promise<string> {
  const row: Record<string, unknown> = { title: '업무', kind: 'EXECUTE', status: 'open', ...columns }
  const names = Object.keys(row)
  const rows = await query<{ id: string }>(
    `insert into app_private.tasks (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    names.map((name) => row[name]),
  )
  return rows[0].id
}

async function claim(id: string, user: User) {
  const result = await call<{ task: { leaseToken: string } }>(user, 'v1_claim_task', id)
  expect(result.ok, JSON.stringify(result)).toBe(true)
  return result
}

async function submit(id: string, user: User, summary = '결과입니다', body: Record<string, unknown> = {}) {
  await claim(id, user)
  const result = await call(user, 'v1_submit_task_result', id, summary, { body: summary, ...body })
  expect(result.ok, JSON.stringify(result)).toBe(true)
}

async function verify(id: string, verdict: string, user: User = 'checker') {
  await claim(id, user)
  return call<{ targetStatus: string; verifyTaskStatus: string }>(user, 'v1_submit_verification', id, verdict, `판정 ${verdict}`)
}

/** PLAN → 조사(위험도 지정) → 독립 검증 → 종합. */
async function plan(risk: 'LOW' | 'MEDIUM' | 'HIGH' = 'MEDIUM') {
  const input = await call<{ taskId?: string; task?: { id: string }; threadId?: string }>(
    'admin', 'v1_submit_user_input', `주제 ${crypto.randomUUID()}`,
  )
  expect(input.ok, JSON.stringify(input)).toBe(true)
  const root = (await query<{ id: string; thread_id: string }>(
    `select id, thread_id from app_private.tasks where kind = 'PLAN' order by created_at desc limit 1`,
  ))[0]
  await claim(root.id, 'planner')
  const node = (key: string, extra: Record<string, unknown> = {}) => ({
    key, title: key, objective: '목표', kind: 'EXECUTE', risk: 'LOW', depends_on: [], ...extra,
  })
  const submitted = await call('planner', 'v1_submit_plan', root.id, {
    intent: '의도', goal: '목표',
    nodes: [
      node('조사', { key: 'work', title: '조사', risk }),
      node('검증', { key: 'check', title: '검증', kind: 'VERIFY', depends_on: ['work'], verify_target: 'work' }),
      node('종합', { key: 'synth', title: '종합', kind: 'SYNTHESIZE', depends_on: ['work', 'check'] }),
    ],
  })
  expect(submitted.ok, JSON.stringify(submitted)).toBe(true)
  const rows = await query<{ id: string; title: string }>(
    'select id, title from app_private.tasks where parent_task_id = $1', [root.id],
  )
  const pick = (title: string) => rows.find((row) => row.title === title)!.id
  return { root: root.id, thread: root.thread_id, work: pick('조사'), check: pick('검증'), synth: pick('종합') }
}

beforeAll(async () => {
  db = await PGlite.create()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text unique);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `)
  for (const file of readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
  }
  // 다시 실행해도 안전해야 한다(SQL Editor 에서 두 번 누르는 일이 실제로 있다).
  await db.exec(readFileSync(join(MIGRATIONS_DIR, A45), 'utf8'))
})

beforeEach(async () => {
  await db.exec(`
    truncate table app_private.agent_approvals, app_private.notifications, app_private.events, app_private.reports,
      app_private.tasks, app_private.entities, app_private.policies, app_private.idempotency_keys, auth.users cascade;
    insert into auth.users (id, email) values
      ('${USERS.admin}', 'admin@example.test'), ('${USERS.writer}', 'writer@example.test'),
      ('${USERS.checker}', 'checker@example.test'), ('${USERS.planner}', 'planner@example.test');
    insert into app_private.entities (auth_user_id, role, kind, name, handle, meta) values
      ('${USERS.admin}', 'admin', 'human', '관리자', 'admin', '{}'),
      ('${USERS.writer}', 'agent', 'agent', '작성자', 'writer', '{"capabilities":["research"]}'),
      ('${USERS.checker}', 'agent', 'agent', '검증자', 'checker', '{"capabilities":["research"]}'),
      ('${USERS.planner}', 'agent', 'agent', '총괄', 'lmb', '{"capabilities":["orchestrate"]}');
  `)
})

describe('A45 검증 흐름', () => {
  it('통과하면 검증 업무도 끝나서 종합이 열린다', async () => {
    const p = await plan()
    await submit(p.work, 'writer')
    const result = await verify(p.check, 'pass')
    expect(result.data.targetStatus).toBe('done')
    expect(result.data.verifyTaskStatus).toBe('done')
    expect(await statusOf(p.check)).toBe('done')
    expect(await statusOf(p.synth)).toBe('open')

    const reports = await query<{ status: string }>(
      `select status from app_private.reports where task_id = $1 and kind = 'result'`, [p.work],
    )
    expect(reports.map((r) => r.status)).toEqual(['verified'])
  })

  it('수정 요청 뒤 다시 제출하면 검증이 다시 열리고, 회차 상한은 그대로 지킨다', async () => {
    const p = await plan()
    for (let round = 1; round <= 3; round += 1) {
      await submit(p.work, 'writer', `${round}차 결과`)
      expect(await statusOf(p.check)).toBe('open')
      const result = await verify(p.check, 'needs_revision')
      expect(result.ok, JSON.stringify(result)).toBe(true)
      expect(result.data.targetStatus).toBe('open')
    }
    expect(await eventsOf(p.check)).toContain('task.reverification_opened')

    await submit(p.work, 'writer', '4차 결과')
    const last = await verify(p.check, 'needs_revision')
    expect(last.data.targetStatus).toBe('blocked')

    const results = await query<{ status: string }>(
      `select status from app_private.reports where task_id = $1 and kind = 'result' order by created_at`, [p.work],
    )
    expect(results.map((r) => r.status)).toEqual(['superseded', 'superseded', 'superseded', 'submitted'])
  })

  it('검증을 통과한 결과도 반려 뒤 새 결과가 오면 이전 결과가 된다', async () => {
    const p = await plan('HIGH')
    await submit(p.work, 'writer', '1차 결과')
    expect((await verify(p.check, 'pass')).data.targetStatus).toBe('waiting_approval')
    const reports = () => query<{ summary: string; status: string }>(
      `select summary, status from app_private.reports where task_id = $1 and kind = 'result' order by created_at`, [p.work],
    )
    expect(await reports()).toEqual([{ summary: '1차 결과', status: 'verified' }])

    expect((await call('admin', 'v1_decide_approval', p.work, 'reject', '숫자를 다시 확인')).ok).toBe(true)
    await submit(p.work, 'writer', '2차 결과')
    expect(await reports()).toEqual([
      { summary: '1차 결과', status: 'superseded' },
      { summary: '2차 결과', status: 'submitted' },
    ])
    const home = await call<Overview>('admin', 'v1_home_overview')
    expect(home.data.results.map((r) => r.summary)).toEqual(['2차 결과'])
  })

  it('작성자가 자기 결과를 검증하려 하면 거절하고 임대를 바로 돌려놓는다', async () => {
    const p = await plan()
    await submit(p.work, 'writer')
    const self = await verify(p.check, 'pass', 'writer')
    expect(self.code).toBe('FORBIDDEN')
    expect(self.data).toMatchObject({ reason: 'SELF_VERIFICATION_NOT_INDEPENDENT' })
    expect(await statusOf(p.check)).toBe('open')

    const again = await call('writer', 'v1_claim_task', p.check)
    expect(again.ok).toBe(false)
    expect((await verify(p.check, 'pass')).ok).toBe(true)
  })

  it('이견(disputed)은 자동으로 넘기지 않고 홈에서 사람에게 묻는다', async () => {
    const p = await plan()
    await submit(p.work, 'writer')
    expect((await verify(p.check, 'disputed')).data.targetStatus).toBe('submitted')
    expect(await statusOf(p.check)).toBe('submitted')

    const home = await call<Overview>('admin', 'v1_home_overview')
    expect(home.data.attention.map((item) => [item.kind, item.title])).toContainEqual(['check', '조사'])

    const rework = await call('admin', 'v1_review_task', p.work, 'rework', '출처를 더 붙여 주세요')
    expect(rework.ok).toBe(true)
    await submit(p.work, 'writer', '보강한 결과')
    expect(await statusOf(p.check)).toBe('open')
  })

  it('승인 반려 뒤 다시 제출해도 검증을 받을 수 있다', async () => {
    const p = await plan('HIGH')
    await submit(p.work, 'writer')
    expect((await verify(p.check, 'pass')).data.targetStatus).toBe('waiting_approval')
    expect(await statusOf(p.check)).toBe('submitted')

    expect((await call('admin', 'v1_decide_approval', p.work, 'reject', '다시')).ok).toBe(true)
    await submit(p.work, 'writer', '다시 만든 결과')
    expect(await statusOf(p.check)).toBe('open')
    expect((await verify(p.check, 'pass')).data.targetStatus).toBe('waiting_approval')
    expect((await call('admin', 'v1_decide_approval', p.work, 'approve')).ok).toBe(true)
    expect(await statusOf(p.check)).toBe('done')
    expect(await statusOf(p.synth)).toBe('open')
  })

  it('다시 검증 요청: 없으면 만들고, 끝난 검증은 다시 열고, 진행 중이면 그대로 둔다', async () => {
    const task = await insertTask({ title: '단독 결과' })
    await submit(task, 'writer')
    const first = await call<{ verifyTaskId: string; created: boolean }>('admin', 'v1_request_verification', task, '숫자를 확인해 주세요')
    expect(first.ok, JSON.stringify(first)).toBe(true)
    expect(first.data.created).toBe(true)

    const second = await call<{ verifyTaskId: string; created: boolean }>('admin', 'v1_request_verification', task)
    expect(second.data).toMatchObject({ verifyTaskId: first.data.verifyTaskId, created: false })

    // 작성자는 가져갈 수 없고, 검증자는 대상 결과를 문맥으로 받는다.
    expect((await call('writer', 'v1_claim_task', first.data.verifyTaskId)).ok).toBe(false)
    const claimed = await claim(first.data.verifyTaskId, 'checker')
    const context = await call<{ predecessors: { text: string }[] }>(
      'checker', 'v1_get_task_context', first.data.verifyTaskId, claimed.data.task.leaseToken,
    )
    expect(context.data.predecessors).toHaveLength(1)

    expect((await call('writer', 'v1_request_verification', task)).code).toBe('FORBIDDEN')
    const open = await insertTask({ title: '아직 안 한 일' })
    expect((await call('admin', 'v1_request_verification', open)).data).toMatchObject({ reason: 'TARGET_NOT_SUBMITTED' })
  })

  it('다시 검증 요청: 검증 업무의 다른 앞 업무가 취소됐으면 맡긴 척하지 않고 알린다', async () => {
    const target = await insertTask({ title: '검증할 결과' })
    const other = await insertTask({ title: '비교 자료' })
    const check = await insertTask({
      title: '비교 검증', kind: 'VERIFY', status: 'waiting_dependency', depends_on: [target, other], verification_target_task_id: target,
    })
    await submit(target, 'writer')
    await call('admin', 'v1_cancel_task', other)
    expect(await statusOf(check)).toBe('blocked')

    const asked = await call('admin', 'v1_request_verification', target)
    expect(asked).toMatchObject({ ok: false, code: 'CONFLICT', data: { reason: 'DEPENDENCY_DEAD', verifyTaskId: check, canSkip: true } })
    expect(asked.message).toContain('비교 검증')
    expect(await statusOf(check)).toBe('blocked')

    // 안내한 대로 하면 검증자가 실제로 가져갈 수 있다.
    expect((await call('admin', 'v1_review_task', check, 'reopen_without_failed')).ok).toBe(true)
    expect((await call('admin', 'v1_request_verification', target)).data).toMatchObject({ verifyTaskId: check, created: false })
    expect((await verify(check, 'pass')).ok).toBe(true)
  })
})

describe('A45 승인 기한', () => {
  async function expiredApproval() {
    const p = await plan('HIGH')
    await submit(p.work, 'writer')
    await verify(p.check, 'pass')
    await query(`update app_private.tasks set approval_expires_at = now() - interval '1 minute' where id = $1`, [p.work])
    return p
  }

  it('기한이 지나도 반려할 수 있다', async () => {
    const p = await expiredApproval()
    expect((await call('admin', 'v1_decide_approval', p.work, 'approve')).data).toMatchObject({ reason: 'APPROVAL_EXPIRED' })
    const rejected = await call('admin', 'v1_decide_approval', p.work, 'reject', '늦었지만 다시')
    expect(rejected.ok).toBe(true)
    expect(await statusOf(p.work)).toBe('open')
  })

  it('기한을 다시 시작하면 승인할 수 있고, 내용이 바뀌었으면 늘리지 않는다', async () => {
    const p = await expiredApproval()
    const renewed = await call<{ approvalExpiresAt: string; toStatus: string }>('admin', 'v1_decide_approval', p.work, 'renew')
    expect(renewed.ok, JSON.stringify(renewed)).toBe(true)
    expect(renewed.data.toStatus).toBe('waiting_approval')
    expect(new Date(renewed.data.approvalExpiresAt).getTime()).toBeGreaterThan(Date.now())
    expect(await eventsOf(p.work)).toContain('approval.renewed')
    expect((await call('admin', 'v1_decide_approval', p.work, 'approve')).ok).toBe(true)

    const q = await expiredApproval()
    await query(`update app_private.tasks set payload = payload || '{"x":1}' where id = $1`, [q.work])
    expect((await call('admin', 'v1_decide_approval', q.work, 'renew')).data).toMatchObject({ reason: 'APPROVAL_PAYLOAD_CHANGED' })
    expect((await call('writer', 'v1_decide_approval', q.work, 'renew')).code).toBe('FORBIDDEN')
  })
})

describe('A45 멈춤·취소·재개', () => {
  it('계획을 중지하면 끝나지 않은 하위 업무가 모두 멈춘다', async () => {
    const p = await plan()
    await claim(p.work, 'writer')
    const stopped = await call<{ cancelledChildren: number }>('admin', 'v1_cancel_task', p.root, '방향 변경')
    expect(stopped.ok, JSON.stringify(stopped)).toBe(true)
    expect(stopped.data.cancelledChildren).toBe(3)
    for (const id of [p.root, p.work, p.check, p.synth]) expect(await statusOf(id)).toBe('cancelled')
    expect((await call('writer', 'v1_submit_task_result', p.work, '늦은 결과', {})).ok).toBe(false)
  })

  it('이미 제출된 결과는 계획을 중지해도 버리지 않는다', async () => {
    const p = await plan()
    await submit(p.work, 'writer')
    await call('admin', 'v1_cancel_task', p.root)
    expect(await statusOf(p.work)).toBe('submitted')
    expect(await statusOf(p.synth)).toBe('cancelled')
  })

  it('선행 업무가 취소됐으면 그냥 열지 않고, 원하면 빼고 연다', async () => {
    const before = await insertTask({ title: '먼저 할 일' })
    const after = await insertTask({ title: '나중 일', status: 'waiting_dependency', depends_on: `{${before}}` })
    await call('admin', 'v1_cancel_task', before)
    expect(await statusOf(after)).toBe('blocked')

    const refused = await call<{ reason: string; canSkip: boolean; dependencies: { title: string }[] }>(
      'admin', 'v1_review_task', after, 'reopen',
    )
    expect(refused.ok).toBe(false)
    expect(refused.data).toMatchObject({ reason: 'DEPENDENCY_DEAD', canSkip: true })
    expect(refused.data.dependencies[0].title).toBe('먼저 할 일')

    expect((await call('admin', 'v1_review_task', after, 'reopen_without_failed')).ok).toBe(true)
    await claim(after, 'writer')
  })

  it('응답 없이 끝나는 업무는 재시도 한도 뒤 멈추고, 다시 열면 처음부터 센다', async () => {
    const task = await insertTask({ title: '자꾸 끊기는 일' })
    const expire = async () => {
      await claim(task, 'writer')
      await query(`update app_private.tasks set locked_until = now() - interval '1 minute' where id = $1`, [task])
      await call('admin', 'v1_reclaim_expired_leases', 50)
    }
    await expire()
    await expire()
    expect(await statusOf(task)).toBe('open')
    await expire()
    expect(await statusOf(task)).toBe('blocked')
    const row = (await query<{ failure_code: string; attempt_count: number }>(
      'select failure_code, attempt_count from app_private.tasks where id = $1', [task]))[0]
    expect(row).toEqual({ failure_code: 'LEASE_TIMEOUT', attempt_count: 3 })

    expect((await call('admin', 'v1_review_task', task, 'reopen')).ok).toBe(true)
    await expire()
    expect(await statusOf(task)).toBe('open')
  })

  it('UUID 가 아닌 fixTaskId 하나가 다른 업무 수령을 막지 않는다', async () => {
    await query(`update app_private.entities set meta = '{"capabilities":["code_review_muse"]}' where handle = 'writer'`)
    await insertTask({ title: '깨진 리뷰', required_capabilities: '{code_review_muse}', payload: { fixTaskId: 'PR-12' }, priority: 90 })
    await insertTask({ title: '정상 업무' })
    const next = await call('writer', 'v1_claim_next_task')
    expect(next.ok, JSON.stringify(next)).toBe(true)
  })
})

describe('A45 알림', () => {
  const list = async (state: string | null = null) =>
    (await call<{ notifications: Notice[]; counts: { unread: number; resolved: number } }>(
      'admin', 'v1_list_notifications', state, null, 50, 0)).data
  const age = () => query(`update app_private.notifications set last_seen_at = last_seen_at - interval '1 hour'`)

  it('확인한 알림은 같은 일이 이어지는 동안 다시 안 읽음이 되지 않는다', async () => {
    await insertTask({ title: '막힌 일', status: 'blocked' })
    const [alert] = (await list()).notifications
    await call('admin', 'v1_ack_notification', alert.id, 'ack')
    await age()
    const after = (await list()).notifications.find((n) => n.id === alert.id)!
    expect(after.state).toBe('acknowledged')
    expect((await list()).counts.unread).toBe(0)
  })

  it('해결되면 안 읽음 수에서 빠지고, 같은 일이 다시 생기면 닫은 알림도 돌아온다', async () => {
    const task = await insertTask({ title: '막힌 일', status: 'blocked' })
    const [alert] = (await list()).notifications
    await call('admin', 'v1_ack_notification', alert.id, 'dismiss')

    await call('admin', 'v1_review_task', task, 'reopen')
    const resolved = (await list()).notifications.find((n) => n.id === alert.id)!
    expect(resolved.resolvedAt).not.toBeNull()
    expect((await list('resolved')).notifications).toHaveLength(1)

    await query(`update app_private.tasks set status = 'blocked' where id = $1`, [task])
    const back = (await list()).notifications.find((n) => n.id === alert.id)!
    expect(back).toMatchObject({ state: 'unread', resolvedAt: null, occurrenceCount: 2 })
  })

  // 아래 네 건은 그 사이에 알림이나 홈을 한 번도 열지 않는다. 읽을 때만 해결을 알아채면 새 문제가 묻힌다.
  const fail = async (task: string, code: string) => {
    const { leaseToken } = (await claim(task, 'writer')).data.task
    const result = await call('writer', 'v1_report_task_failure', task, leaseToken, code, '확인할 수 없습니다')
    expect(result.ok, JSON.stringify(result)).toBe(true)
  }
  const only = async (category: string) => {
    const rows = (await list()).notifications.filter((n) => n.category === category)
    expect(rows).toHaveLength(1)
    return rows[0]
  }

  it('확인한 멈춤이 풀렸다가 다시 멈추면, 그 사이 화면을 열지 않았어도 다시 알린다', async () => {
    const task = await insertTask({ title: '공지 확인' })
    await fail(task, 'BLOCKED_EXTERNAL_AUTH')
    expect(await statusOf(task)).toBe('blocked')
    await call('admin', 'v1_ack_notification', (await only('blocked')).id, 'ack')
    expect((await call<Overview>('admin', 'v1_home_overview')).data.counts.problems).toBe(0)

    await call('admin', 'v1_review_task', task, 'reopen')
    await fail(task, 'BLOCKED_EXTERNAL_AUTH')
    expect((await call<Overview>('admin', 'v1_home_overview')).data.counts.problems).toBe(1)
    expect(await only('blocked')).toMatchObject({ state: 'unread', resolvedAt: null, occurrenceCount: 2 })
  })

  it('외부 결과를 모르는 실패가 다시 보고되면 확인한 알림도 다시 알린다', async () => {
    const task = await insertTask({ title: '게시' })
    await fail(task, 'EXTERNAL_EFFECT_UNKNOWN')
    await call('admin', 'v1_ack_notification', (await only('effect_unknown')).id, 'ack')
    await call('admin', 'v1_review_task', task, 'reopen')
    await fail(task, 'EXTERNAL_EFFECT_UNKNOWN')
    expect(await only('effect_unknown')).toMatchObject({ state: 'unread', resolvedAt: null, occurrenceCount: 2 })
  })

  it('반려한 결과가 다시 승인을 기다리면 닫은 승인 알림도 다시 알린다', async () => {
    const p = await plan('HIGH')
    await submit(p.work, 'writer', '1차 결과')
    await verify(p.check, 'pass')
    await call('admin', 'v1_ack_notification', (await only('approval')).id, 'dismiss')
    expect((await call('admin', 'v1_decide_approval', p.work, 'reject', '다시')).ok).toBe(true)
    await submit(p.work, 'writer', '2차 결과')
    await verify(p.check, 'pass')
    expect(await only('approval')).toMatchObject({ state: 'unread', resolvedAt: null, occurrenceCount: 2 })

    // 기한만 다시 시작하는 것은 새 일이 아니다.
    await call('admin', 'v1_ack_notification', (await only('approval')).id, 'ack')
    expect((await call('admin', 'v1_decide_approval', p.work, 'renew')).ok).toBe(true)
    expect(await only('approval')).toMatchObject({ state: 'acknowledged', occurrenceCount: 2 })
  })

  it('한도가 회복됐다가 다시 바닥나면 확인한 한도 알림도 다시 알린다', async () => {
    const [{ id }] = await query<{ id: string }>(
      `with account as (
         insert into app_private.entities (kind, name, handle, meta) values ('app_account', '앱 계정', 'app-a', '{}') returning id)
       insert into app_private.entities (kind, name, handle, lifecycle, availability, agent_id, app_account_id, meta)
       select 'binding', '바인딩 A', 'binding-a', 'active', 'quota_exhausted_confirmed', $1, account.id, '{}' from account
       returning id`, [await entityId('writer')])
    const set = (value: string) => query('update app_private.entities set availability = $2 where id = $1', [id, value])
    await call('admin', 'v1_ack_notification', (await only('quota')).id, 'ack')
    await set('quota_exhausted_confirmed')
    expect((await only('quota')).state).toBe('acknowledged')
    await set('available_observed')
    await set('quota_exhausted_confirmed')
    expect(await only('quota')).toMatchObject({ state: 'unread', resolvedAt: null, occurrenceCount: 2 })
  })

  it('외부 결과를 모르는 업무 하나로 알림을 두 개 만들지 않고, 끝나면 정리한다', async () => {
    const task = await insertTask({ title: '게시', status: 'blocked', failure_code: 'EXTERNAL_EFFECT_UNKNOWN' })
    expect((await list()).notifications.map((n) => n.category)).toEqual(['effect_unknown'])
    await call('admin', 'v1_cancel_task', task)
    expect((await list()).counts).toMatchObject({ unread: 0, resolved: 1 })
  })
})

describe('A45 화면에 주는 정보', () => {
  it('홈 한 번으로 할 일·결과·진행을 준다', async () => {
    const p = await plan('HIGH')
    await submit(p.work, 'writer', '시장 조사 요약')
    await verify(p.check, 'pass')
    const failing = await insertTask({ title: '실패한 일', status: 'failed' })
    const running = await insertTask({ title: '하는 중인 일' })
    await claim(running, 'writer')
    await call('writer', 'v1_heartbeat_lease', running, '절반 끝남')
    await query(
      `insert into app_private.agent_approvals (requester_agent_id, title, summary, action_type)
       values ($1, '어느 폴더에 올릴까요?', '두 곳 중 골라 주세요', 'question')`, [await entityId('writer')],
    )

    const home = await call<Overview>('admin', 'v1_home_overview')
    expect(home.ok, JSON.stringify(home)).toBe(true)
    expect(home.data.attention.map((item) => item.kind).sort()).toEqual(['agent_request', 'approval', 'problem'])
    expect(home.data.attention.find((item) => item.kind === 'approval')?.detail).toBe('시장 조사 요약')
    expect(home.data.counts).toMatchObject({ total: 3, approvals: 1, agent_requests: 1, problems: 1, active: 1 })
    expect(home.data.results[0]).toMatchObject({ title: '조사', summary: '시장 조사 요약' })
    expect(home.data.active).toHaveLength(1)
    expect(home.data.active[0]).toMatchObject({ title: '하는 중인 일', agentName: '작성자', progressNote: '절반 끝남' })
    expect(home.data.agents.find((agent) => agent.name === '작성자')).toMatchObject({ working: true })
    expect(home.data.agents.find((agent) => agent.name === '작성자')?.lastSeenAt).not.toBeNull()

    // 확인한 실패는 할 일에서 빠진다.
    const problem = home.data.attention.find((item) => item.kind === 'problem')!
    expect(problem.taskId).toBe(failing)
    await call('admin', 'v1_ack_notification', problem.id, 'ack')
    expect((await call<Overview>('admin', 'v1_home_overview')).data.counts.problems).toBe(0)

    expect((await call('writer', 'v1_home_overview')).code).toBe('FORBIDDEN')
  })

  it('전체 정지가 켜져 있으면 나중에 연결 하나를 멈춰도 홈은 전체 정지로 알린다', async () => {
    const [{ id }] = await query<{ id: string }>(
      `with account as (
         insert into app_private.entities (kind, name, handle, meta) values ('app_account', '앱 계정', 'app-b', '{}') returning id)
       insert into app_private.entities (kind, name, handle, lifecycle, agent_id, app_account_id, meta)
       select 'binding', '바인딩 B', 'binding-b', 'active', $1, account.id, '{}' from account returning id`, [await entityId('writer')])
    const stopOf = async () =>
      (await call<{ emergencyStop: { scope: string; reason: string } | null }>('admin', 'v1_home_overview')).data.emergencyStop
    expect((await call('admin', 'v1_emergency_stop', 'binding', id, '이 연결만')).ok).toBe(true)
    expect(await stopOf()).toMatchObject({ scope: 'binding' })
    expect((await call('admin', 'v1_emergency_stop', 'global', null, '전부')).ok).toBe(true)
    expect((await call('admin', 'v1_emergency_stop', 'binding', id, '한 번 더')).ok).toBe(true)
    expect(await stopOf()).toMatchObject({ scope: 'global', reason: '전부' })
  })

  it('에이전트 요청을 화면에서 읽고 답한다', async () => {
    const rows = await query<{ id: string }>(
      `insert into app_private.agent_approvals (requester_agent_id, title, summary, action_type)
       values ($1, '어느 폴더?', '두 곳 중', 'question') returning id`, [await entityId('writer')],
    )
    const pending = await call<{ requests: { id: string; requester: { name: string } }[] }>('admin', 'v1_list_agent_requests')
    expect(pending.data.requests[0].requester.name).toBe('작성자')

    const noAnswer = await call('admin', 'v1_resolve_agent_request', rows[0].id, 'approve')
    expect(noAnswer.data).toMatchObject({ reason: 'NOTE_REQUIRED' })
    expect((await call('admin', 'v1_resolve_agent_request', rows[0].id, 'approve', '첫 번째 폴더')).ok).toBe(true)
    expect((await call<{ count: number }>('admin', 'v1_list_agent_requests')).data.count).toBe(0)
    expect((await call<{ count: number }>('admin', 'v1_list_agent_requests', 'decided')).data.count).toBe(1)

    expect((await call('planner', 'v1_list_agent_requests')).code).toBe('FORBIDDEN')
    expect((await call('writer', 'v1_resolve_agent_request', rows[0].id, 'approve', 'x')).code).toBe('FORBIDDEN')
  })

  it('실행 결과가 대화에 보이고, 실패 보고는 결과로 섞이지 않는다', async () => {
    const p = await plan()
    await submit(p.work, 'writer', '조사 결과 본문')
    const thread = await call<{ messages: { kind: string; text: string; taskTitle?: string }[] }>(
      'admin', 'v1_list_thread_messages', p.thread,
    )
    expect(thread.data.messages.find((m) => m.kind === 'result')).toMatchObject({ text: '조사 결과 본문', taskTitle: '조사' })
  })

  it('업무·대화 ID 로 찾고, 제출된 목록은 최근 것부터 보여 준다', async () => {
    const p = await plan()
    const byThread = await call<{ total: number }>('admin', 'v1_list_tasks', null, null, false, p.thread)
    expect(byThread.data.total).toBe(4)
    const byId = await call<{ tasks: { id: string }[] }>('admin', 'v1_list_tasks', null, null, false, p.work)
    expect(byId.data.tasks.map((task) => task.id)).toEqual([p.work])

    await db.exec('alter table app_private.tasks disable trigger tasks_touch_updated_at')
    await insertTask({ title: '어제 결과', status: 'submitted', updated_at: new Date(Date.now() - 86_400_000).toISOString() })
    await insertTask({ title: '방금 결과', status: 'submitted' })
    await db.exec('alter table app_private.tasks enable trigger tasks_touch_updated_at')
    const submitted = await call<{ tasks: { title: string }[] }>('admin', 'v1_list_tasks', 'submitted', null, false, '결과')
    expect(submitted.data.tasks.map((task) => task.title)).toEqual(['방금 결과', '어제 결과'])
  })

  it('잘린 문맥을 잘렸다고 알리고, 검증 대상은 더 길게 준다', async () => {
    const p = await plan()
    await submit(p.work, 'writer', '요약', { body: '가'.repeat(5000) })
    const claimed = await claim(p.check, 'checker')
    const context = await call<{ truncated: boolean; predecessors: { text: string; truncated: boolean; fullLength: number }[] }>(
      'checker', 'v1_get_task_context', p.check, claimed.data.task.leaseToken,
    )
    expect(context.data.truncated).toBe(true)
    expect(context.data.predecessors[0].truncated).toBe(true)
    expect(context.data.predecessors[0].text).toHaveLength(3000)
    expect(context.data.predecessors[0].fullLength).toBeGreaterThan(5000)
  })

  it('관제의 임대 지표가 실제 이벤트를 센다', async () => {
    const task = await insertTask({ title: '끊긴 일' })
    await claim(task, 'writer')
    await query(`update app_private.tasks set locked_until = now() - interval '1 minute' where id = $1`, [task])
    await call('admin', 'v1_reclaim_expired_leases', 50)
    const ops = await call<{ leasing: { claims7d: number; leaseExpired7d: number } }>('admin', 'v1_get_ops_summary')
    expect(ops.data.leasing).toMatchObject({ claims7d: 1, leaseExpired7d: 1 })
  })

  it('브리핑이 오늘 생긴 실패와 오래된 차단도 센다', async () => {
    await insertTask({ title: '오늘 실패', status: 'failed' })
    await insertTask({ title: '오래된 차단', status: 'blocked', created_at: '2026-01-01T00:00:00Z' })
    const briefing = await call<{ facts: { counts: { openProblems: number } } }>('admin', 'v1_briefing')
    expect(briefing.data.facts.counts.openProblems).toBe(2)
  })

  it('새 함수는 로그인 없이 부를 수 없고, 다시 정의한 함수는 빈 search_path 를 쓴다', async () => {
    const rows = await query<{ name: string; config: string[] | null; anon: boolean; definer: boolean }>(
      `select p.proname as name, p.proconfig as config, p.prosecdef as definer,
              has_function_privilege('anon', p.oid, 'execute') as anon
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app_private') and p.proname = any ($1::text[])`,
      [['v1_home_overview', 'v1_request_verification', 'v1_list_agent_requests', 'v1_resolve_agent_request',
        'v1_decide_approval', 'v1_list_tasks', 'v1_list_notifications', 'v1_briefing', 'review_task_impl',
        'cancel_task_impl', 'submit_verification_impl', 'reclaim_expired_leases_impl', 'sync_notifications']],
    )
    expect(rows).toHaveLength(13)
    for (const row of rows) {
      expect(row.config, row.name).toContain('search_path=""')
      expect(row.anon, row.name).toBe(false)
    }
  })
})
