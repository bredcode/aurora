#!/usr/bin/env node
/**
 * `npm run backup:verify` — decrypts a bundle, checks it against its manifest,
 * restores it into an isolated PostgreSQL (PGlite, in-process) and verifies the
 * restore. Nothing is written to the operating database and no external action
 * is taken.
 *
 *   node scripts/backup-restore-verify.mjs \
 *     --bundle backups/aurora-backup-....aur \
 *     --manifest backups/aurora-backup-....manifest.json
 *
 * Exit code 0 means: decrypted, every table checksum and row count matched,
 * the isolated restore completed, foreign keys held, no claimed task came back
 * and no schedule policy came back enabled. Anything else exits 1 with the
 * problem list.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  decryptBundle,
  planRestore,
  restoreDataset,
  sha256Hex,
  verifyDataset,
  verifyRestored,
} from './lib/backup-bundle.mjs'
import { bootstrapLocalDatabase, defaultMigrationsDir, parseArgs, requirePassphrase } from './lib/cli.mjs'

async function applyMigrations(db, directory) {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  if (files.length === 0) throw new Error(`마이그레이션 파일이 없습니다: ${directory}`)
  for (const file of files) {
    await db.exec(readFileSync(join(directory, file), 'utf8'))
  }
  return files.length
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.bundle || args.bundle === true) throw new Error('--bundle <파일.aur> 이 필요합니다.')
  if (!args.manifest || args.manifest === true) throw new Error('--manifest <manifest.json> 이 필요합니다.')

  const passphrase = requirePassphrase(args)
  const bundlePath = resolve(args.bundle)
  const manifestPath = resolve(args.manifest)
  const bundle = readFileSync(bundlePath)
  const rawManifest = readFileSync(manifestPath, 'utf8')
  const manifest = JSON.parse(rawManifest)

  // The file's own hash is checked before the key is used, so a truncated or
  // replaced file is reported as that, not as a wrong passphrase.
  const bundleChecksum = sha256Hex(bundle)
  if (typeof manifest.bundleChecksumSha256 !== 'string' || manifest.bundleChecksumSha256 !== bundleChecksum) {
    throw new Error(
      `bundle 파일 해시가 manifest와 다릅니다. 기록 ${manifest.bundleChecksumSha256}, 관측 ${bundleChecksum}`,
    )
  }

  const payload = decryptBundle(bundle, passphrase)
  const dataset = JSON.parse(payload)
  const verified = verifyDataset(dataset, manifest)
  if (!verified.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, stage: 'verify', problems: verified.problems }, null, 2)}\n`)
    process.exitCode = 1
    return
  }

  const planned = planRestore(dataset)

  const { PGlite } = await import('@electric-sql/pglite')
  const db = await PGlite.create()
  let migrations = 0
  let restored
  let checked
  try {
    await bootstrapLocalDatabase(db)
    migrations = await applyMigrations(db, resolve(args.migrations ?? defaultMigrationsDir()))
    restored = await restoreDataset(db, planned.dataset)
    checked = await verifyRestored(db, planned.dataset)
  } finally {
    await db.close()
  }

  const ok = checked.ok
  process.stdout.write(
    `${JSON.stringify(
      {
        ok,
        stage: ok ? 'restored' : 'restore_verify',
        bundlePath,
        bundleChecksumSha256: bundleChecksum,
        payloadSha256: manifest.payloadSha256,
        schemaVersion: manifest.schemaVersion,
        exportAt: manifest.exportAt,
        migrationsApplied: migrations,
        rowCounts: Object.fromEntries(
          Object.entries(planned.dataset.tables).map(([table, value]) => [table, value.rows.length]),
        ),
        suppressed: planned.suppressed,
        restore: { problems: checked.problems, preparedEffects: checked.preparedEffects, note: checked.note },
        note: '격리된 임시 PostgreSQL에서만 복원했습니다. 운영 DB에는 아무것도 쓰지 않았습니다.',
      },
      null,
      2,
    )}\n`,
  )
  if (!ok) process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`backup:verify 실패: ${error?.message ?? error}\n`)
  process.exitCode = 1
})
