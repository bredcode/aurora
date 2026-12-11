#!/usr/bin/env node
/**
 * `npm run backup:export` — writes one encrypted AURORA backup bundle and its
 * plaintext manifest (counts and checksums only).
 *
 *   node scripts/backup-export.mjs --source pglite:.local/pg --out backups
 *   node scripts/backup-export.mjs --source fixture:export.json --out backups
 *
 * The passphrase is read from an environment variable (default
 * AURORA_BACKUP_PASSPHRASE) and is never printed, stored or written to the
 * manifest. A source that cannot be read fails loudly; no empty bundle is
 * produced and no file is called a backup unless it was written and hashed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { backupName, parseArgs, requirePassphrase, schemaVersionFromMigrations } from './lib/cli.mjs'
import { buildDataset, dumpDatabase, encryptBundle, sha256Hex } from './lib/backup-bundle.mjs'

async function loadFixture(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  if (!raw || typeof raw !== 'object' || typeof raw.tables !== 'object') {
    throw new Error('fixture 파일은 {"tables": { "app_private.tasks": [...] }} 형식이어야 합니다.')
  }
  return raw
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const source = args.source ?? 'pglite:.local/pg'
  const outDir = resolve(args.out ?? 'backups')
  const passphrase = requirePassphrase(args)
  const exportAt = args['export-at'] ?? new Date().toISOString()

  let built
  let sourceKind

  if (source.startsWith('fixture:')) {
    const fixturePath = source.slice('fixture:'.length)
    const fixture = await loadFixture(fixturePath)
    sourceKind = `fixture:${basename(fixturePath)}`
    built = buildDataset({
      tables: fixture.tables,
      columns: fixture.columns,
      schemaVersion: fixture.schemaVersion ?? args['schema-version'] ?? schemaVersionFromMigrations(),
      exportAt,
      source: sourceKind,
      databaseName: fixture.databaseName ?? null,
    })
  } else if (source.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite')
    const dataDir = source.slice('pglite:'.length) || ':memory:'
    const db = await PGlite.create(dataDir)
    try {
      sourceKind = `pglite:${dataDir}`
      built = await dumpDatabase(db, {
        schemaVersion: args['schema-version'] ?? schemaVersionFromMigrations(),
        exportAt,
        databaseName: dataDir,
      })
    } finally {
      await db.close()
    }
  } else {
    throw new Error('--source 는 pglite:<경로> 또는 fixture:<json> 이어야 합니다.')
  }

  const { payload, manifest } = built
  const encrypted = encryptBundle(payload, passphrase)
  const name = args.name ?? backupName(exportAt)

  mkdirSync(outDir, { recursive: true })
  const bundlePath = join(outDir, `${name}.aur`)
  const manifestPath = join(outDir, `${name}.manifest.json`)

  // The manifest records the checksum of what was actually written, computed
  // from the bytes on disk, not from a value produced before serialisation.
  writeFileSync(bundlePath, encrypted)
  const bundleChecksum = sha256Hex(readFileSync(bundlePath))
  const finalManifest = { ...manifest, bundleChecksumSha256: bundleChecksum, bundleFileName: `${name}.aur` }
  writeFileSync(manifestPath, `${JSON.stringify(finalManifest, null, 2)}\n`)

  const rows = Object.values(manifest.tableCounts).reduce((sum, n) => sum + n, 0)
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        source: sourceKind,
        bundlePath,
        manifestPath,
        sizeBytes: encrypted.length,
        bundleChecksumSha256: bundleChecksum,
        payloadSha256: manifest.payloadSha256,
        tableCounts: manifest.tableCounts,
        rows,
        redactedColumns: manifest.redactedColumns,
        note: '암호는 manifest·파일·로그에 남기지 않았습니다. 이 manifest의 bundleChecksumSha256과 파일 해시가 같아야 합니다.',
      },
      null,
      2,
    )}\n`,
  )
}

main().catch((error) => {
  process.stderr.write(`backup:export 실패: ${error?.message ?? error}\n`)
  process.exitCode = 1
})
