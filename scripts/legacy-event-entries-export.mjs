#!/usr/bin/env node
/**
 * `npm run legacy:export` — read a legacy `event-entries` export, map it to the
 * AURORA import payload, and write a report.
 *
 *   node scripts/legacy-event-entries-export.mjs --source fixture:drafts/event-entries.json
 *   node scripts/legacy-event-entries-export.mjs --source ndjson:event-entries.ndjson --out migration-out
 *
 * This CLI never connects to the legacy database and holds no credential. The
 * read itself is done once, by the owner, with their own access (Supabase
 * Dashboard → Table editor → export JSON/CSV → JSON). What this script does is
 * turn that read into a deterministic, reviewable payload.
 *
 * Nothing is imported here: the payload is submitted by an admin through
 * `v1_import_legacy_batch` (the `/migration` screen or SQL), which is the only
 * writer of the migration ledger.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from './lib/cli.mjs'
import { buildBatch, DEFAULT_SOURCE_SYSTEM } from './lib/legacy-mapper.mjs'

function readSource(spec) {
  if (!spec || typeof spec !== 'string') {
    throw new Error('--source 는 fixture:<json> 또는 ndjson:<file> 이어야 합니다.')
  }

  if (spec.startsWith('fixture:')) {
    const path = spec.slice('fixture:'.length)
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    const rows = Array.isArray(raw) ? raw : raw.rows
    if (!Array.isArray(rows)) {
      throw new Error('fixture 파일은 배열 또는 { "rows": [ … ] } 형식이어야 합니다.')
    }
    return { rows, source: `fixture:${basename(path)}` }
  }

  if (spec.startsWith('ndjson:')) {
    const path = spec.slice('ndjson:'.length)
    const rows = readFileSync(path, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => {
        try {
          return JSON.parse(line)
        } catch {
          throw new Error(`ndjson ${index + 1}번째 줄이 JSON이 아닙니다.`)
        }
      })
    return { rows, source: `ndjson:${basename(path)}` }
  }

  throw new Error('--source 는 fixture:<json> 또는 ndjson:<file> 이어야 합니다.')
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const { rows, source } = readSource(args.source)
  const sourceSystem = args['source-system'] ?? DEFAULT_SOURCE_SYSTEM
  const outDir = resolve(args.out ?? 'migration-out')
  const batchKey =
    args['batch-key'] ?? `event-entries-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}Z`

  const { payload, report } = buildBatch(rows, {
    sourceSystem,
    batchKey,
    label: args.label ?? null,
  })

  mkdirSync(outDir, { recursive: true })
  const payloadPath = join(outDir, `${batchKey}.mapped.json`)
  const reportPath = join(outDir, `${batchKey}.report.json`)

  writeFileSync(payloadPath, `${JSON.stringify(payload, null, 2)}\n`)
  writeFileSync(
    reportPath,
    `${JSON.stringify({ ...report, source, generatedAt: new Date().toISOString() }, null, 2)}\n`,
  )

  console.log(`출처: ${source} (${report.totalRows}행)`)
  console.log(`가져올 수 있음: ${report.importable} · 중복 source_id: ${report.duplicateSourceIds} · 거절: ${report.refused}`)
  console.log(`경고: ${report.warnings.length}건`)
  for (const refused of report.refusedRows) {
    console.log(`  거절 #${refused.index} ${refused.sourceId ?? '(id 없음)'}: ${refused.issues.join(', ')}`)
  }
  for (const warning of report.warnings) {
    console.log(`  경고 #${warning.index}: ${warning.warning}`)
  }
  console.log(`payload: ${payloadPath}`)
  console.log(`report:  ${reportPath}`)
  console.log('')
  console.log('다음 단계 (관리자):')
  console.log(`  1) v1_import_legacy_batch(batchKey => '${payload.batchKey}', sourceSystem => '${sourceSystem}', items => <payload items>)`)
  console.log('  2) 읽기 전용 비교 운전 → v1_record_shadow_comparison (단위별 itemId)')
  console.log('  3) 레거시 예약을 실제로 멈춘 뒤에만 v1_approve_cutover_unit (p_legacy_stopped => true)')
  console.log('')
  console.log('이 스크립트는 레거시 DB를 읽거나 쓰지 않았고, 어떤 외부 행동도 실행하지 않았습니다.')

  if (!rows.length) {
    console.error('행이 0건입니다. 빈 payload로 진행하지 않습니다.')
    process.exitCode = 1
    return
  }

  if (report.importable === 0) {
    console.error('가져올 수 있는 행이 없습니다. 거절 사유를 먼저 고치세요.')
    process.exitCode = 1
    return
  }

  if (report.refused > 0) {
    console.error(`거절된 행 ${report.refused}건이 있습니다. payload에는 포함되지 않았습니다.`)
    process.exitCode = 1
  }
}

try {
  main()
} catch (error) {
  console.error(`실패: ${error.message}`)
  process.exitCode = 1
}
