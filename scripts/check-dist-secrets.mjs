#!/usr/bin/env node
/**
 * Fails when secret-shaped material reached the static bundle.
 *
 * Usage: node scripts/check-dist-secrets.mjs [dist-dir]
 *
 * Only the file name and the reason are printed — never the matched value,
 * because CI logs are public to everyone who can read the repository.
 *
 * The `sb_publishable_` public key is expected and allowed. The runtime guard's
 * own pattern strings (`sb_secret_` as an empty-prefix literal) are not secret
 * material, so every pattern requires an actual key-sized token after it.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

const ROOT = process.argv[2] ?? 'dist'

const PATTERNS = [
  { reason: 'Supabase secret key', test: /sb_secret_[A-Za-z0-9_-]{8,}/ },
  { reason: 'JWT (legacy anon / service_role key)', test: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./ },
  { reason: 'private key block', test: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
]

const SCANNED_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.json', '.txt', '.svg', '.map'])

async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collect(path)))
    } else if ([...SCANNED_EXTENSIONS].some((extension) => entry.name.endsWith(extension))) {
      files.push(path)
    }
  }
  return files
}

let files
try {
  files = await collect(ROOT)
} catch (error) {
  console.error(`scan-dist-secrets: cannot read ${ROOT} — build first (${error.code ?? 'error'}).`)
  process.exit(1)
}

const findings = []
for (const file of files) {
  const text = await readFile(file, 'utf8')
  for (const pattern of PATTERNS) {
    if (pattern.test.test(text)) {
      findings.push(`${relative(process.cwd(), file)} — ${pattern.reason}`)
    }
  }
}

if (findings.length > 0) {
  console.error('Secret-like material found in the static bundle. Refusing to ship:')
  for (const finding of findings) console.error(`  - ${finding}`)
  console.error('Remove the value from .env / build environment and rotate it (docs/DECISIONS.md D-018).')
  process.exit(1)
}

console.log(`scan-dist-secrets: ${files.length} files checked, no secret-shaped strings.`)
