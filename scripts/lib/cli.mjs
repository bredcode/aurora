/**
 * Shared CLI plumbing for the backup scripts: argument parsing, the passphrase
 * environment variable and the schema version label. Kept small so both CLIs
 * behave the same way.
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

export function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) continue
    const [rawKey, inlineValue] = token.slice(2).split('=')
    const key = rawKey
    const next = argv[index + 1]
    if (inlineValue !== undefined) {
      args[key] = inlineValue
    } else if (next && !next.startsWith('--')) {
      args[key] = next
      index += 1
    } else {
      args[key] = true
    }
  }
  return args
}

/** The passphrase comes from the environment; it is never an argument. */
export function requirePassphrase(args) {
  const variable = args['passphrase-env'] ?? 'AURORA_BACKUP_PASSPHRASE'
  const value = process.env[variable]
  if (!value || value.length < 12) {
    throw new Error(`${variable} 환경변수에 12자 이상의 백업 암호를 설정하세요. 암호는 인자로 넘기지 않습니다.`)
  }
  return value
}

/** Latest migration file name, used as the manifest's schema_version. */
export function schemaVersionFromMigrations(directory = 'supabase/migrations') {
  try {
    const files = readdirSync(resolve(directory))
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const latest = files.at(-1)
    return latest ? latest.replace(/\.sql$/, '') : 'unknown'
  } catch {
    return 'unknown'
  }
}

export function backupName(exportAt) {
  const stamp = exportAt.replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', 'T')
  return `aurora-backup-${stamp}`
}

export function defaultMigrationsDir() {
  return join(process.cwd(), 'supabase', 'migrations')
}

/**
 * A Supabase project already has these roles and the auth schema. A local
 * in-process PostgreSQL does not, so the isolated restore mirrors the minimum
 * before the migrations run. Only the restore side does this; the export side
 * reads whatever database it was given.
 */
export async function bootstrapLocalDatabase(db) {
  await db.exec(`
    do $do$
    begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
    end
    $do$;
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text unique);
    create or replace function auth.uid() returns uuid
    language sql stable
    as $fn$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $fn$;
  `)
}
