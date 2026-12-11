#!/usr/bin/env node
/**
 * `npm run legacy:compare` — the shadow-comparison run.
 *
 *   node scripts/legacy-shadow-compare.mjs \
 *     --legacy migration-out/event-entries-....mapped.json \
 *     --aurora migration-out/event-entries-....aurora.json
 *
 * `--legacy` is the payload the export CLI produced. `--aurora` is what the
 * central side says now: the `items` array of `v1_list_migration_batches`, or any
 * JSON array of objects that carry `sourceId` plus the compared fields.
 *
 * Nothing is written to the database from here. The output is the exact
 * `p_fields` argument for `v1_record_shadow_comparison`, keyed by the item id the
 * list RPC returned. A mismatch makes this command exit 1, so a scripted run
 * cannot quietly treat a difference as a pass.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from './lib/cli.mjs'
import { compareItem } from './lib/legacy-mapper.mjs'

function loadJson(path, label) {
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  if (Array.isArray(raw)) return raw
  if (Array.isArray(raw.items)) return raw.items
  if (Array.isArray(raw.rows)) return raw.rows
  throw new Error(`${label} 파일은 배열 또는 { "items": [ … ] } 형식이어야 합니다.`)
}

function main() {
  const args = parseArgs(process.argv.slice(2))

  if (!args.legacy || !args.aurora) {
    throw new Error('--legacy <mapped.json> 와 --aurora <aurora.json> 가 모두 필요합니다.')
  }

  const legacyPath = resolve(args.legacy)
  const auroraPath = resolve(args.aurora)
  const outDir = resolve(args.out ?? 'migration-out')

  const legacyItems = loadJson(legacyPath, 'legacy')
  const auroraItems = loadJson(auroraPath, 'aurora')

  const legacyIds = new Set()
  for (const item of legacyItems) {
    const id = item.sourceId ?? item.source_id
    if (!id || legacyIds.has(String(id))) throw new Error('legacy comparison contains a missing or duplicate source ID')
    legacyIds.add(String(id))
  }
  const auroraBySource = new Map()
  for (const item of auroraItems) {
    const key = item.sourceId ?? item.source_id ?? item.id
    if (!key || auroraBySource.has(String(key))) throw new Error('Aurora comparison contains a missing or duplicate source ID')
    auroraBySource.set(String(key), item)
  }

  const results = []
  const missing = []

  for (const legacy of legacyItems) {
    const sourceId = legacy.sourceId ?? legacy.source_id
    const aurora = auroraBySource.get(String(sourceId))
    if (!aurora) {
      missing.push({ sourceId: sourceId ?? null })
      continue
    }
    results.push({
      itemId: aurora.itemId ?? aurora.id ?? null,
      ...compareItem(legacy, aurora),
    })
  }

  const extra = [...auroraBySource.keys()].filter(id => !legacyIds.has(id))
  const mismatched = results.filter((row) => row.result === 'mismatch')
  const report = {
    generatedAt: new Date().toISOString(),
    legacyFile: legacyPath,
    auroraFile: auroraPath,
    totalLegacy: legacyItems.length,
    compared: results.length,
    matched: results.length - mismatched.length,
    mismatched: mismatched.length,
    missingInAurora: missing.length,
    extraInAurora: extra.length,
    extra,
    missing,
    results,
    readOnly: true,
  }

  mkdirSync(outDir, { recursive: true })
  const reportPath = join(outDir, `shadow-compare-${Date.now()}.json`)
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)

  console.log(`비교 ${report.compared}건 · 일치 ${report.matched} · 불일치 ${report.mismatched} · 중앙에 없음 ${report.missingInAurora}`)
  for (const row of mismatched) {
    console.log(`  불일치 ${row.sourceId}: ${row.differingFields.join(', ')}`)
  }
  for (const row of missing) {
    console.log(`  중앙에 없음: ${row.sourceId ?? '(id 없음)'} — 아직 수집하지 않았습니다`)
  }
  console.log(`report: ${reportPath}`)
  console.log('')
  console.log('다음 단계 (관리자): 각 결과의 itemId로 v1_record_shadow_comparison(itemId, fields)를 기록합니다.')
  console.log('전환은 최신 비교가 전부 일치하고, 출처가 확인되었고, 레거시 예약을 멈춘 것을 사람이 확인했을 때만 승인됩니다.')

  if (!results.length) {
    console.error('비교한 단위가 없습니다.')
    process.exitCode = 1
    return
  }

  if (extra.length > 0) console.error('중앙에만 존재하는 단위 ' + extra.length + '건: 같은 배치 범위를 다시 확인하세요.')
  if (mismatched.length > 0 || missing.length > 0 || extra.length > 0) {
    process.exitCode = 1
  }
}

try {
  main()
} catch (error) {
  console.error(`실패: ${error.message}`)
  process.exitCode = 1
}
