/**
 * AURORA backup bundle — encryption, manifest and isolated restore.
 *
 * MASTER_SPEC §13.3 asks for an export whose manifest carries schema_version,
 * export_at, table counts and SHA-256 checksums, encrypted with a key the user
 * keeps separately, and for a restore that is actually tested instead of
 * assumed. This module is the one implementation both CLIs and the tests use.
 *
 * Rules kept here, not in a caller:
 *   * AES-256-GCM with a scrypt-derived key. The passphrase never reaches the
 *     manifest, the file system or a log — the caller supplies it.
 *   * Credential-shaped columns (password, token, secret, cookie, credential,
 *     api key, private key) are removed from the dataset before it is written,
 *     and the removal is listed in the manifest. `tasks.lease_token` is the
 *     column this schema has today.
 *   * Auth rows are never exported. A backup file cannot restore passwords.
 *   * A restore never resumes in-flight external work: a `claimed` task becomes
 *     `open` with its lease cleared, and schedule policies come back disabled.
 *     Both transformations are reported, not silently applied.
 *
 * Nothing here writes to a database that was not handed to it, and nothing
 * executes an external action.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'

export const BUNDLE_MAGIC = 'AURORA-BACKUP-1'
export const BUNDLE_FORMAT = 'aurora.backup.v1'
export const BUNDLE_EXTENSION = '.aur'
export const KDF_PARAMS = { name: 'scrypt', N: 16384, r: 8, p: 1, keyLength: 32 }

const MAGIC_BYTES = Buffer.from(`${BUNDLE_MAGIC}\0`, 'utf8') // 16 bytes
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16

/** Every table the export covers, in a human-readable order. */
export const BACKUP_TABLES = [
  'app_private.entities',
  'app_private.tasks',
  'app_private.reports',
  'app_private.knowledge',
  'app_private.events',
  'app_private.policies',
  'app_private.idempotency_keys',
  'app_private.effect_keys',
  'app_private.notifications',
  'app_private.notification_settings',
  'app_private.goal_measurements',
  'app_private.learning_proposals',
  'app_private.evaluations',
  'app_private.backup_manifests',
  'app_private.release_gates',
  'app_private.resource_controls',
  'app_private.legacy_migration_batches',
  'app_private.legacy_migration_items',
  'app_private.legacy_migration_comparisons',
  // A43 승인 장부 — 결정·답변은 이벤트에 남지 않으므로 백업에서 빠지면 복원으로 되살릴 수 없다.
  'app_private.agent_approvals',
]

/**
 * Tables a backup may legitimately lack because it was exported before the table
 * existed. Older bundles must stay verifiable and restorable; only bundles whose
 * schemaVersion is at or after the introducing migration are required to carry it.
 */
export const TABLE_INTRODUCED_IN = {
  'app_private.agent_approvals': '20261217090000_a43_agent_approvals',
}

/** True when this bundle predates `table`, so an absent entry is not a defect. */
function missingBeforeTableExisted(table, manifest) {
  const introduced = TABLE_INTRODUCED_IN[table]
  if (!introduced) return false
  const version = typeof manifest?.schemaVersion === 'string' ? manifest.schemaVersion : ''
  return version !== '' && version < introduced
}

/** Column names that must never leave the database in a backup. */
export const SENSITIVE_COLUMN = /(password|passwd|secret|token|api_?key|cookie|credential|private_?key)/i

/** A policy row that represents a schedule is restored switched off. */
export const SCHEDULE_POLICY = /^(schedule|cron)\./i

export class BackupError extends Error {
  constructor(code, message, detail) {
    super(message)
    this.name = 'BackupError'
    this.code = code
    this.detail = detail ?? null
  }
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** Canonical JSON: keys in the given column order, so two runs agree. */
export function canonicalRow(row, columns) {
  const ordered = {}
  for (const column of columns) {
    if (Object.prototype.hasOwnProperty.call(row, column)) {
      ordered[column] = row[column]
    }
  }
  return JSON.stringify(ordered)
}

export function canonicalRows(rows, columns) {
  return rows.map((row) => canonicalRow(row, columns)).join('\n')
}

export function encryptBundle(plaintext, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12) {
    throw new BackupError('WEAK_PASSPHRASE', '백업 암호는 12자 이상이어야 합니다.')
  }
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const key = scryptSync(passphrase, salt, KDF_PARAMS.keyLength, {
    N: KDF_PARAMS.N,
    r: KDF_PARAMS.r,
    p: KDF_PARAMS.p,
  })
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([MAGIC_BYTES, salt, iv, tag, body])
}

export function decryptBundle(bundle, passphrase) {
  const buffer = Buffer.isBuffer(bundle) ? bundle : Buffer.from(bundle)
  const header = MAGIC_BYTES.length + SALT_BYTES + IV_BYTES + TAG_BYTES

  if (buffer.length <= header || buffer.subarray(0, MAGIC_BYTES.length).toString('utf8') !== `${BUNDLE_MAGIC}\0`) {
    throw new BackupError('BAD_FORMAT', 'AURORA 백업 형식이 아닙니다.')
  }

  const salt = buffer.subarray(MAGIC_BYTES.length, MAGIC_BYTES.length + SALT_BYTES)
  const iv = buffer.subarray(MAGIC_BYTES.length + SALT_BYTES, MAGIC_BYTES.length + SALT_BYTES + IV_BYTES)
  const tag = buffer.subarray(MAGIC_BYTES.length + SALT_BYTES + IV_BYTES, header)
  const body = buffer.subarray(header)

  const key = scryptSync(passphrase, salt, KDF_PARAMS.keyLength, {
    N: KDF_PARAMS.N,
    r: KDF_PARAMS.r,
    p: KDF_PARAMS.p,
  })
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)

  try {
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
  } catch {
    // GCM cannot tell a wrong key from a changed byte, and guessing between
    // them would be a claim this code cannot support.
    throw new BackupError('DECRYPT_FAILED', '복호화에 실패했습니다. 암호가 다르거나 파일이 변조되었습니다.')
  }
}

/**
 * Builds the in-memory dataset and its manifest from raw table rows.
 * `tables` is `{ 'app_private.tasks': [row, ...] }`; anything not listed stays
 * empty rather than being invented.
 */
export function buildDataset({ tables, columns = {}, schemaVersion, exportAt, source = 'fixture', databaseName = null }) {
  const redactedColumns = {}
  const cleanTables = {}
  const tableCounts = {}
  const tableChecksums = {}

  for (const table of BACKUP_TABLES) {
    const rawRows = Array.isArray(tables[table]) ? tables[table] : []
    const tableColumns = columns[table] ?? (rawRows[0] ? Object.keys(rawRows[0]) : [])
    const removed = tableColumns.filter((column) => SENSITIVE_COLUMN.test(column))
    const kept = tableColumns.filter((column) => !SENSITIVE_COLUMN.test(column))
    const rows = rawRows.map((row) => {
      const copy = {}
      for (const column of kept) {
        if (Object.prototype.hasOwnProperty.call(row, column)) copy[column] = row[column]
      }
      return copy
    })

    if (removed.length > 0) redactedColumns[table] = removed
    cleanTables[table] = { columns: kept, rows }
    tableCounts[table] = rows.length
    tableChecksums[table] = sha256Hex(canonicalRows(rows, kept))
  }

  const payload = JSON.stringify({ format: BUNDLE_FORMAT, tables: cleanTables })
  const manifest = {
    format: BUNDLE_FORMAT,
    schemaVersion,
    exportAt,
    source,
    databaseName,
    tables: Object.fromEntries(
      BACKUP_TABLES.map((table) => [
        table,
        {
          rows: tableCounts[table],
          columns: cleanTables[table].columns,
          sha256: tableChecksums[table],
        },
      ]),
    ),
    tableCounts,
    tableChecksums,
    redactedColumns,
    payloadSha256: sha256Hex(payload),
    appliedRules: [
      'auth_rows_excluded',
      'credential_columns_removed',
      'claimed_tasks_resume_blocked',
      'schedule_policies_disabled_by_default',
      'external_effects_not_replayed',
    ],
    notes: [
      '이 파일에는 인증 비밀번호 해시·외부 토큰·Vault 비밀이 없습니다. 계정은 다시 인증/재연결해야 합니다.',
      '복원은 진행 중이던 외부 작업을 자동 재실행하지 않습니다.',
    ],
  }

  return { dataset: { format: BUNDLE_FORMAT, tables: cleanTables }, manifest, payload }
}

/** Recomputes counts and checksums against the manifest. */
export function verifyDataset(dataset, manifest) {
  const problems = []

  if (!manifest || manifest.format !== BUNDLE_FORMAT) {
    problems.push({ code: 'MANIFEST_FORMAT', message: 'manifest 형식이 다릅니다.' })
    return { ok: false, problems }
  }
  if (!dataset || dataset.format !== BUNDLE_FORMAT) {
    problems.push({ code: 'PAYLOAD_FORMAT', message: 'payload 형식이 다릅니다.' })
    return { ok: false, problems }
  }

  const payloadSha = sha256Hex(JSON.stringify(dataset))
  if (payloadSha !== manifest.payloadSha256) {
    problems.push({ code: 'PAYLOAD_CHECKSUM', message: 'payload 전체 체크섬이 manifest와 다릅니다.', expected: manifest.payloadSha256, observed: payloadSha })
  }

  const unexpected = [...new Set([...Object.keys(dataset.tables ?? {}), ...Object.keys(manifest.tables ?? {})])].filter(t => !BACKUP_TABLES.includes(t))
  if (unexpected.length) problems.push({ code: 'TABLE_NOT_ALLOWED', message: '허용되지 않은 테이블이 포함되어 있습니다.' })
  for (const table of BACKUP_TABLES) {
    const expected = manifest.tables?.[table]
    const actual = dataset.tables?.[table]
    if (!expected || !actual) {
      // A43 이후 새로 생긴 장부는 그 전에 뜬 백업에 없다 — 그 백업은 여전히 유효하다.
      if (!expected && !actual && missingBeforeTableExisted(table, manifest)) continue
      problems.push({ code: 'TABLE_MISSING', table, message: `${table}가 manifest 또는 payload에 없습니다.` })
      continue
    }
    if (!Array.isArray(actual.rows) || !Array.isArray(actual.columns) || !Array.isArray(expected.columns)
        || actual.columns.some(c => typeof c !== 'string' || !/^[a-z_][a-z0-9_]*$/.test(c) || SENSITIVE_COLUMN.test(c))
        || new Set(actual.columns).size !== actual.columns.length
        || JSON.stringify(actual.columns) !== JSON.stringify(expected.columns)
        || actual.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) ||
            Object.keys(row).some(c => !actual.columns.includes(c)))) {
      problems.push({ code: 'TABLE_SHAPE', table, message: '테이블 열 또는 행 형식이 올바르지 않습니다.' })
      continue
    }
    if (actual.rows.length !== expected.rows) {
      problems.push({ code: 'ROW_COUNT', table, expected: expected.rows, observed: actual.rows.length })
    }
    const checksum = sha256Hex(canonicalRows(actual.rows, expected.columns))
    if (checksum !== expected.sha256) {
      problems.push({ code: 'TABLE_CHECKSUM', table, expected: expected.sha256, observed: checksum })
    }
  }

  return { ok: problems.length === 0, problems }
}

/**
 * Applies the restore rules before anything is inserted.
 * Returns a new dataset plus what the rules changed, so the caller can show it.
 */
export function planRestore(dataset) {
  const tables = structuredClone(dataset.tables)
  const suppressed = {
    claimedTasks: [],
    schedulePolicies: [],
    preparedEffects: [],
    authBindingsCleared: [],
    redactedColumns: [],
  }

  // Auth rows (and their password hashes) are never exported, so a restored
  // entity cannot point at a login that does not exist here. The link is
  // cleared and the account must be re-linked after re-authentication (§13.3).
  const entities = tables['app_private.entities']?.rows ?? []
  for (const entity of entities) {
    if (entity.auth_user_id) {
      suppressed.authBindingsCleared.push({ id: entity.id, name: entity.name })
      entity.auth_user_id = null
    }
  }

  const tasks = tables['app_private.tasks']?.rows ?? []
  const effectTaskIds = new Set((tables['app_private.effect_keys']?.rows ?? []).filter(e => ['prepared','committed'].includes(e.state)).map(e => e.task_id))
  for (const task of tasks) {
    if (task.status === 'claimed') {
      suppressed.claimedTasks.push({ id: task.id, title: task.title })
      task.status = effectTaskIds.has(task.id) ? 'blocked' : 'open'
      task.claimed_by = null
      task.locked_until = null
      if ('lease_token' in task) task.lease_token = null
      if ('lease_started_at' in task) task.lease_started_at = null
      if ('last_heartbeat_at' in task) task.last_heartbeat_at = null
      if ('heartbeat_count' in task) task.heartbeat_count = 0
      if (task.status === 'blocked' && 'failure_code' in task) task.failure_code = 'EXTERNAL_EFFECT_UNKNOWN'
    }
    if (task.status === 'open' && effectTaskIds.has(task.id)) task.status = 'blocked'
  }

  const policies = tables['app_private.policies']?.rows ?? []
  for (const policy of policies) {
    if (typeof policy.policy_key === 'string' && SCHEDULE_POLICY.test(policy.policy_key) && policy.state === 'active') {
      suppressed.schedulePolicies.push({ id: policy.id, policyKey: policy.policy_key })
      policy.state = 'draft'
    }
  }

  const effects = tables['app_private.effect_keys']?.rows ?? []
  for (const effect of effects) {
    if (effect.state === 'prepared') {
      suppressed.preparedEffects.push({ effectKey: effect.effect_key, taskId: effect.task_id })
    }
  }

  return { dataset: { format: BUNDLE_FORMAT, tables }, suppressed }
}

/** Topological order of tables so foreign keys insert parents first. */
export function foreignKeyOrder(constraints, tables) {
  const nodes = new Set(tables)
  const edges = new Map()
  for (const node of nodes) edges.set(node, new Set())
  for (const fk of constraints) {
    if (nodes.has(fk.table) && nodes.has(fk.referencedTable) && fk.table !== fk.referencedTable) {
      edges.get(fk.table).add(fk.referencedTable)
    }
  }

  const order = []
  const state = new Map()
  const visit = (node, trail) => {
    const current = state.get(node)
    if (current === 'done') return
    if (current === 'visiting') {
      throw new BackupError('FK_CYCLE', `외래키 순환: ${[...trail, node].join(' → ')}`)
    }
    state.set(node, 'visiting')
    for (const parent of edges.get(node) ?? []) visit(parent, [...trail, node])
    state.set(node, 'done')
    order.push(node)
  }
  for (const node of nodes) visit(node, [])
  return order
}

/**
 * The real schema has a cycle (tasks.approval_report_id → reports.task_id →
 * tasks), so a single strict order cannot exist. Inside a cycle the linking
 * columns are inserted as NULL and set afterwards; every other column keeps its
 * order. This keeps foreign keys enforced throughout the restore instead of
 * switching them off for a bulk load.
 */
export function planInsert(constraints, tables) {
  const nodes = [...tables]
  const relations = constraints.filter(
    (fk) => fk.table !== fk.referencedTable && nodes.includes(fk.table) && nodes.includes(fk.referencedTable),
  )

  const edges = new Map(nodes.map((node) => [node, []]))
  for (const fk of relations) edges.get(fk.table).push(fk.referencedTable)

  const reach = new Map(nodes.map((node) => [node, new Set()]))
  const walk = (start, node, seen) => {
    for (const next of edges.get(node) ?? []) {
      if (seen.has(next)) continue
      seen.add(next)
      reach.get(start).add(next)
      walk(start, next, seen)
    }
  }
  for (const node of nodes) walk(node, node, new Set())

  const deferred = new Map(nodes.map((node) => [node, new Set()]))
  for (const fk of relations) {
    if (reach.get(fk.referencedTable).has(fk.table)) deferred.get(fk.table).add(fk.column)
  }

  const remaining = new Map(
    nodes.map((node) => [
      node,
      new Set(
        relations
          .filter((fk) => fk.table === node && !deferred.get(node).has(fk.column))
          .map((fk) => fk.referencedTable),
      ),
    ]),
  )

  const order = []
  const placed = new Set()
  while (order.length < nodes.length) {
    const ready = nodes.find(
      (node) => !placed.has(node) && [...remaining.get(node)].every((parent) => placed.has(parent)),
    )
    if (!ready) {
      // Defensive: a cycle that deferred columns did not break is reported
      // rather than guessed at.
      throw new BackupError('FK_CYCLE', `외래키 순서를 정하지 못했습니다: ${nodes.filter((node) => !placed.has(node)).join(', ')}`)
    }
    placed.add(ready)
    order.push(ready)
  }

  return { order, deferred }
}

/** Reads every backup table plus its foreign keys from a PGlite instance. */
export async function dumpDatabase(db, { schemaVersion, exportAt, databaseName = null, tables = BACKUP_TABLES }) {
  const rawTables = {}
  const columns = {}
  for (const table of tables) {
    const result = await db.query(`select * from ${table}`)
    const fields = result.fields.map((field) => field.name)
    columns[table] = fields
    rawTables[table] = result.rows
  }
  const constraints = await loadForeignKeys(db, tables)
  return {
    ...buildDataset({ tables: rawTables, columns, schemaVersion, exportAt, source: 'pglite', databaseName }),
    constraints,
  }
}

export async function loadForeignKeys(db, tables = BACKUP_TABLES) {
  const list = tables.map((table) => `'${table}'`).join(', ')
  const result = await db.query(`
    select ns.nspname || '.' || cl.relname as table_name,
           att.attname as column_name,
           fns.nspname || '.' || fcl.relname as referenced_table,
           fatt.attname as referenced_column
      from pg_constraint con
      join pg_class cl on cl.oid = con.conrelid
      join pg_namespace ns on ns.oid = cl.relnamespace
      join pg_class fcl on fcl.oid = con.confrelid
      join pg_namespace fns on fns.oid = fcl.relnamespace
      join lateral unnest(con.conkey) with ordinality as ck(attnum, ord) on true
      join lateral unnest(con.confkey) with ordinality as fk(attnum, ord) on fk.ord = ck.ord
      join pg_attribute att on att.attrelid = cl.oid and att.attnum = ck.attnum
      join pg_attribute fatt on fatt.attrelid = fcl.oid and fatt.attnum = fk.attnum
     where con.contype = 'f'
       and ns.nspname = 'app_private'
       and (ns.nspname || '.' || cl.relname) in (${list})
     order by 1, 2
  `)
  return result.rows.map((row) => ({
    table: row.table_name,
    column: row.column_name,
    referencedTable: row.referenced_table,
    referencedColumn: row.referenced_column,
  }))
}

/** Inserts a planned dataset into an empty database that has the migrations. */
export async function restoreDataset(db, dataset, { constraints } = {}) {
  const tables = Object.keys(dataset.tables)
  for (const table of tables) {
    if (!BACKUP_TABLES.includes(table)) throw new BackupError('TABLE_NOT_ALLOWED', '허용되지 않은 복원 테이블입니다.')
    const {columns,rows} = dataset.tables[table]
    if (!Array.isArray(columns) || !Array.isArray(rows) || new Set(columns).size !== columns.length || columns.some(c=>typeof c!=='string'||!/^[a-z_][a-z0-9_]*$/.test(c)||SENSITIVE_COLUMN.test(c))) throw new BackupError('TABLE_SHAPE','복원 열 형식이 잘못되었습니다.')
  }
  const { order, deferred } = planInsert(constraints ?? (await loadForeignKeys(db, tables)), tables)
  const inserted = {}

  // A restored database starts from the backup, not from mixed state. The
  // migrations seed one row (resource_controls id=true), so those rows are
  // cleared children-first before the backup is written. A non-empty table
  // beyond that seed (for example events, which is append-only) fails loudly
  // instead of being silently merged.
  for (const table of [...order].reverse()) {
    await db.query(`delete from ${table}`)
  }

  for (const table of order) {
    const { rows, columns } = dataset.tables[table]
    if (!rows.length) {
      inserted[table] = 0
      continue
    }
    const skip = deferred.get(table) ?? new Set()
    const safeColumns = columns.filter((column) => !skip.has(column))
    // The column list is explicit so a column absent from the export keeps its
    // server default instead of being written as NULL. json_populate_recordset
    // keeps each column's real type, so jsonb, uuid arrays and timestamps
    // survive the round trip without hand-made casts.
    await db.query(
      `insert into ${table} (${safeColumns.map((column) => `"${column}"`).join(', ')})
       select ${safeColumns.map((column) => `"${column}"`).join(', ')}
         from json_populate_recordset(null::${table}, $1::json)`,
      [JSON.stringify(rows.map((row) => pick(row, safeColumns)))],
    )
    inserted[table] = rows.length
  }

  // Second pass: set the columns that closed a cycle. Both sides exist now, so
  // the foreign key check runs against real rows instead of being disabled.
  for (const table of order) {
    const skip = deferred.get(table)
    if (!skip || skip.size === 0) continue
    const rows = dataset.tables[table].rows
    if (rows.length === 0) continue
    if (!rows[0] || !('id' in rows[0])) {
      throw new BackupError('FK_CYCLE_KEY', `${table}의 순환 컬럼을 되돌릴 기본키 id가 없습니다.`)
    }
    for (const column of skip) {
      for (const row of rows) {
        if (row[column] === null || row[column] === undefined) continue
        await db.query(
          `update ${table} target set ${column} = source.${column}
             from json_populate_record(null::${table}, $1::json) source
            where target.id = source.id`,
          [JSON.stringify(pick(row, ['id', column]))],
        )
      }
    }
  }

  return { inserted, order }
}

function pick(row, columns) {
  const out = {}
  for (const column of columns) {
    if (Object.prototype.hasOwnProperty.call(row, column)) out[column] = row[column]
  }
  return out
}

/** Post-restore checks: counts, foreign keys, no resumed work, schedules off. */
export async function verifyRestored(db, dataset, { constraints } = {}) {
  const problems = []
  const tables = Object.keys(dataset.tables)

  for (const table of tables) {
    const expected = dataset.tables[table].rows.length
    const result = await db.query(`select count(*)::int as n from ${table}`)
    const observed = result.rows[0].n
    if (observed !== expected) {
      problems.push({ code: 'ROW_COUNT', table, expected, observed })
    }
  }

  const fks = constraints ?? (await loadForeignKeys(db, tables))
  for (const fk of fks) {
    if (!tables.includes(fk.referencedTable)) continue
    const result = await db.query(
      `select count(*)::int as n
         from ${fk.table} child
        where child.${fk.column} is not null
          and not exists (
            select 1 from ${fk.referencedTable} parent where parent.${fk.referencedColumn} = child.${fk.column}
          )`,
    )
    if (result.rows[0].n !== 0) {
      problems.push({ code: 'FK_ORPHAN', table: fk.table, column: fk.column, referencedTable: fk.referencedTable, orphans: result.rows[0].n })
    }
  }

  const claimed = await db.query(`select count(*)::int as n from app_private.tasks where status = 'claimed'`)
  if (claimed.rows[0].n !== 0) {
    problems.push({ code: 'CLAIMED_TASK_RESUMED', message: '복원 후에도 claimed 업무가 있습니다.', count: claimed.rows[0].n })
  }

  const schedules = await db.query(
    `select count(*)::int as n from app_private.policies where state = 'active' and policy_key ~* '^(schedule|cron)\\.'`,
  )
  if (schedules.rows[0].n !== 0) {
    problems.push({ code: 'SCHEDULE_ACTIVE', message: '복원 후 활성 스케줄 정책이 있습니다.', count: schedules.rows[0].n })
  }

  const unsafe = await db.query(`select count(*)::int as n from app_private.tasks t join app_private.effect_keys e on e.task_id=t.id where t.status in ('open','claimed') and e.state in ('prepared','committed')`)
  if (unsafe.rows[0].n !== 0) problems.push({code:'EFFECT_TASK_RESUMED', count:unsafe.rows[0].n})
  const prepared = await db.query(`select count(*)::int as n from app_private.effect_keys where state = 'prepared'`)
  return {
    ok: problems.length === 0,
    problems,
    preparedEffects: prepared.rows[0].n,
    note: '복원된 준비 효과는 재실행하지 않습니다. 확인 후 사용자가 직접 정리합니다.',
  }
}
