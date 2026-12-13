// @vitest-environment node
/**
 * INTEGRATION — A16 관리자 비밀번호 지정의 서버 권한 경계.
 *
 * PGlite(실제 PostgreSQL 엔진)에 `supabase/migrations/` 전체를 적용한 뒤 확인한다.
 * Supabase 호스팅 프로젝트·GoTrue·Edge Function 왕복은 여기서 검증하지 않는다
 * (호스팅 DB 미적용, REAL-APP 아님 — AGENTS.md §3).
 *
 * 확인하는 것:
 *  - 두 공개 RPC는 service_role 전용이다. 브라우저 역할(authenticated·anon)은
 *    실행 권한 자체가 없어 Edge Function을 거치지 않은 직접 호출이 불가능하다.
 *  - 호출자가 admin이 아니면 FORBIDDEN, 대상이 에이전트가 아니면 TARGET_* 로 거절한다.
 *  - admin + 에이전트 대상이면 그 에이전트의 auth_user_id를 돌려준다.
 *  - 감사 이벤트에는 결과·경로만 남고 비밀번호·이메일은 남지 않는다.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')

const ADMIN_UID = '11111111-1111-4111-8111-111111111111'
const AGENT_UID = '22222222-2222-4222-8222-222222222222'
const VIEWER_UID = '44444444-4444-4444-8444-444444444444'
const UNLINKED_UID = '55555555-5555-4555-8555-555555555555'

let db: PGlite

type Row = Record<string, unknown>

async function query<T extends Row = Row>(sql: string): Promise<T[]> {
  const result = await db.query<T>(sql)
  return result.rows
}

/** Runs `fn` as a Supabase role. */
async function as<T>(role: 'authenticated' | 'anon' | 'service_role', fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role};`)
  try {
    return await fn()
  } finally {
    await db.exec('reset role;')
  }
}

async function entityIdOf(uid: string): Promise<string> {
  const rows = await query<{ id: string }>(`select id from app_private.entities where auth_user_id = '${uid}'`)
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

  for (const file of files) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
  }
})

beforeEach(async () => {
  await db.exec(`
    truncate table
      app_private.events,
      app_private.backup_manifests,
      app_private.release_gates,
      app_private.resource_controls,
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
      ('${AGENT_UID}', 'smoke-agent@aurora.local'),
      ('${VIEWER_UID}', 'viewer@example.test'),
      ('${UNLINKED_UID}', 'unlinked@example.test');

    insert into app_private.entities (auth_user_id, role, kind, name, handle) values
      ('${ADMIN_UID}', 'admin', 'human', 'Admin', 'admin'),
      ('${AGENT_UID}', 'agent', 'agent', 'Smoke Agent', 'smoke'),
      ('${VIEWER_UID}', 'viewer', 'human', 'Viewer', 'viewer'),
      -- Auth 사용자가 연결되지 않은 에이전트 (비밀번호를 바꿀 대상이 없음)
      (null, 'agent', 'agent', 'Unlinked Agent', 'unlinked');

    insert into app_private.resource_controls (id) values (true) on conflict (id) do nothing;
  `)
})

afterAll(async () => {
  await db?.close()
})

describe('A16 admin password provisioning', () => {
  it('공개 RPC 두 개는 service_role 전용이고 authenticated·anon 은 실행할 수 없다', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)

    for (const role of ['authenticated', 'anon'] as const) {
      await expect(
        as(role, () =>
          query(
            `select public.v1_admin_authorize_password_target('${ADMIN_UID}', '${agentEntity}')`,
          ),
        ),
      ).rejects.toThrow(/permission denied/i)

      await expect(
        as(role, () =>
          query(
            `select public.v1_record_entity_password_change('${ADMIN_UID}', '${agentEntity}', 'success')`,
          ),
        ),
      ).rejects.toThrow(/permission denied/i)
    }
  })

  it('SECURITY DEFINER 이고 search_path 가 빈 문자열로 고정되어 있다', async () => {
    const rows = await query<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
      `select p.proname, p.prosecdef, p.proconfig
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('v1_admin_authorize_password_target', 'v1_record_entity_password_change')
        order by p.proname`,
    )

    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.prosecdef).toBe(true)
      expect(row.proconfig).toContain('search_path=""')
    }
  })

  it('admin 이 에이전트를 지정하면 그 에이전트의 auth_user_id 를 돌려준다', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)

    const rows = await as('service_role', () =>
      query<{ target: string }>(
        `select public.v1_admin_authorize_password_target('${ADMIN_UID}', '${agentEntity}') as target`,
      ),
    )

    expect(rows[0].target).toBe(AGENT_UID)
  })

  it('agent·viewer 호출자는 FORBIDDEN 이다 (자기 자신조차 이 경로로는 못 바꾼다)', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const viewerEntity = await entityIdOf(VIEWER_UID)

    for (const caller of [AGENT_UID, VIEWER_UID]) {
      await expect(
        as('service_role', () =>
          query(`select public.v1_admin_authorize_password_target('${caller}', '${agentEntity}')`),
        ),
      ).rejects.toThrow('FORBIDDEN')

      await expect(
        as('service_role', () =>
          query(`select public.v1_admin_authorize_password_target('${caller}', '${viewerEntity}')`),
        ),
      ).rejects.toThrow('FORBIDDEN')
    }
  })

  it('연결되지 않은 auth 사용자 id 는 FORBIDDEN 이다', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)

    await expect(
      as('service_role', () =>
        query(`select public.v1_admin_authorize_password_target('${UNLINKED_UID}', '${agentEntity}')`),
      ),
    ).rejects.toThrow('FORBIDDEN')
  })

  it('사람(admin·viewer) 계정과 없는 엔티티는 TARGET_NOT_AGENT 로 거절한다', async () => {
    const adminEntity = await entityIdOf(ADMIN_UID)
    const viewerEntity = await entityIdOf(VIEWER_UID)

    for (const target of [adminEntity, viewerEntity, '99999999-9999-4999-8999-999999999999']) {
      await expect(
        as('service_role', () =>
          query(`select public.v1_admin_authorize_password_target('${ADMIN_UID}', '${target}')`),
        ),
      ).rejects.toThrow('TARGET_NOT_AGENT')
    }
  })

  it('Auth 사용자가 연결되지 않은 에이전트는 TARGET_UNLINKED, 보관된 에이전트는 TARGET_ARCHIVED 다', async () => {
    const unlinked = await query<{ id: string }>(
      `select id from app_private.entities where handle = 'unlinked'`,
    )

    await expect(
      as('service_role', () =>
        query(`select public.v1_admin_authorize_password_target('${ADMIN_UID}', '${unlinked[0].id}')`),
      ),
    ).rejects.toThrow('TARGET_UNLINKED')

    const archived = await query<{ id: string }>(
      `update app_private.entities set status = 'archived' where handle = 'smoke' returning id`,
    )

    await expect(
      as('service_role', () =>
        query(`select public.v1_admin_authorize_password_target('${ADMIN_UID}', '${archived[0].id}')`),
      ),
    ).rejects.toThrow('TARGET_ARCHIVED')
  })

  it('감사 기록은 호출자·대상·결과만 남고 비밀번호·이메일은 남지 않는다', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)
    const adminEntity = await entityIdOf(ADMIN_UID)

    const rows = await as('service_role', () =>
      query<{ event_id: string }>(
        `select public.v1_record_entity_password_change('${ADMIN_UID}', '${agentEntity}', 'success') as event_id`,
      ),
    )
    expect(rows[0].event_id).toMatch(/^[0-9a-f-]{36}$/)

    const events = await query<{ actor_entity_id: string; event_type: string; target_type: string; target_id: string; payload: Record<string, unknown> }>(
      `select actor_entity_id, event_type, target_type, target_id, payload
         from app_private.events
        where event_type = 'entity.password_change'`,
    )

    expect(events).toHaveLength(1)
    expect(events[0].actor_entity_id).toBe(adminEntity)
    expect(events[0].target_type).toBe('entity')
    expect(events[0].target_id).toBe(agentEntity)
    expect(events[0].payload).toMatchObject({ outcome: 'success', via: 'admin-update-password', targetKind: 'agent' })

    const serialised = JSON.stringify(events[0])
    expect(serialised).not.toContain('smoke-agent@aurora.local')
    expect(Object.keys(events[0].payload).sort()).toEqual(['actorRole', 'outcome', 'targetKind', 'via'])
  })

  it('감사 기록도 admin 만 할 수 있고 결과 값은 success·failed 만 받는다', async () => {
    const agentEntity = await entityIdOf(AGENT_UID)

    await expect(
      as('service_role', () =>
        query(`select public.v1_record_entity_password_change('${AGENT_UID}', '${agentEntity}', 'success')`),
      ),
    ).rejects.toThrow('FORBIDDEN')

    await expect(
      as('service_role', () =>
        query(`select public.v1_record_entity_password_change('${ADMIN_UID}', '${agentEntity}', 'done')`),
      ),
    ).rejects.toThrow('VALIDATION_ERROR')
  })
})
