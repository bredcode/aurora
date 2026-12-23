// @vitest-environment node
/**
 * INTEGRATION — A47 모든 함수의 빈 search_path (D-108).
 *
 * PGlite 에 `supabase/migrations/` 의 실제 파일을 순서대로 적용한다. 호스팅 Supabase 시험이 아니다.
 * 새 마이그레이션이 규칙을 어기면 여기에서 함수 이름과 함께 실패한다.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')
const OPS_DIR = join(process.cwd(), 'ops', '2026-12-23-a47')
const A47 = '20261223150000_a47_empty_search_path.sql'

interface Fn {
  name: string
  definer: boolean
  settings: string[] | null
  definition: string
  access: string
}

/** Every migration in the folder: the rule holds for whatever comes later, too. */
let latest: PGlite
/** Stops at A47, so a later migration does not change what is said about this one. */
let db: PGlite
let before: Map<string, Fn>
let problemsBefore: unknown[]
const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8')

async function functions(source = db): Promise<Map<string, Fn>> {
  const { rows } = await source.query<Fn>(
    `select n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as name, p.prosecdef as definer,
            p.proconfig as settings, pg_get_functiondef(p.oid) as definition,
            p.proowner::regrole::text || ' ' || coalesce(p.proacl::text, '') as access
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'app_private') and p.prokind = 'f'`,
  )
  return new Map(rows.map((row) => [row.name, row]))
}
const loose = (all: Map<string, Fn>) =>
  [...all.values()].filter((fn) => !(fn.settings ?? []).includes('search_path=""')).map((fn) => fn.name)
/** Everything about a function except the one setting this migration changes. */
const rest = (fn: Fn) => `${fn.definition.replace(/^ SET search_path TO .*$/m, '')}\n${fn.access}`

async function start(): Promise<PGlite> {
  const fresh = new PGlite()
  await fresh.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon, service_role;
  `)
  return fresh
}

beforeAll(async () => {
  const files = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  latest = await start()
  for (const file of files) await latest.exec(read(MIGRATIONS_DIR, file))

  db = await start()
  for (const file of files.filter((name) => name < A47)) await db.exec(read(MIGRATIONS_DIR, file))
  before = await functions()
  problemsBefore = (await db.query(read(OPS_DIR, 'precheck.sql'))).rows
  await db.exec(read(MIGRATIONS_DIR, A47))
}, 60_000)

afterAll(async () => {
  await latest.close()
  await db.close()
})

describe('every function, after every migration', () => {
  it('looks no name up in public', async () => {
    expect(loose(await functions(latest))).toEqual([])
  })

  it('still resolves every name when each function is checked again with the empty path', async () => {
    // `create or replace` makes PostgreSQL check SQL bodies and declared types under the function's own setting.
    await latest.exec('begin')
    try {
      for (const fn of (await functions(latest)).values()) {
        await latest.exec(fn.definition).catch((error: Error) => {
          throw new Error(`${fn.name}: ${error.message}`)
        })
      }
    } finally {
      await latest.exec('rollback')
    }
  })

  it('never calls a public function without naming its schema', async () => {
    const all = [...(await functions(latest)).values()]
    const exposed = new Set(all.filter((fn) => fn.name.startsWith('public.')).map((fn) => fn.name.slice(7).split('(')[0]))
    const bare = all.flatMap((fn) => {
      const code = fn.definition
        .slice(fn.definition.indexOf('AS $'))
        .replace(/--[^\n]*/g, ' ')
        .replace(/'(?:[^']|'')*'/g, "''")
      return [...code.matchAll(/(?<![\w.])([a-z_][a-z0-9_]*)\s*\(/g)].filter((m) => exposed.has(m[1])).map((m) => `${fn.name} → ${m[1]}`)
    })
    expect(bare).toEqual([])
  })
})

describe('A47 itself', () => {
  it('empties the path of the 145 functions that still had one', async () => {
    expect(loose(before)).toHaveLength(145)
    expect(loose(await functions())).toEqual([])
  })

  it('changes that setting only: body, arguments, owner and grants stay', async () => {
    const after = await functions()
    for (const [name, fn] of before) expect(rest(after.get(name)!), name).toBe(rest(fn))
  })

  it('has a precheck that is quiet on this repository and names a function that differs', async () => {
    expect(problemsBefore).toEqual([])

    await db.exec('begin')
    try {
      await db.exec(`create or replace function app_private.write_gate_probe() returns int language sql as 'select 1'`)
      const [target] = (await db.query<{ definition: string }>(
        `select pg_get_functiondef('public.v1_whoami()'::regprocedure) as definition`,
      )).rows
      await db.exec(target.definition.replace(/begin\b/i, 'begin perform 1;'))
      const { rows } = await db.query<{ 함수: string; 문제: string }>(read(OPS_DIR, 'precheck.sql'))
      expect(rows.map((row) => row.함수)).toEqual(['app_private.write_gate_probe()', 'public.v1_whoami()'])
    } finally {
      await db.exec('rollback')
    }
  })

  it('can run twice, and the rollback file restores exactly the earlier state', async () => {
    const applied = await functions()
    await db.exec(read(MIGRATIONS_DIR, A47))
    expect(await functions()).toEqual(applied)

    await db.exec(read(OPS_DIR, 'rollback.sql'))
    expect(await functions()).toEqual(before)
    await db.exec(read(MIGRATIONS_DIR, A47))
    expect(await functions()).toEqual(applied)
  })
})
