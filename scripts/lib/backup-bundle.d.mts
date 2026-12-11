/**
 * Types for scripts/lib/backup-bundle.mjs, used by the integration and unit
 * tests. The implementation is plain ESM so both Node CLIs and Vitest can load
 * the same file without a build step.
 */
export declare const BUNDLE_MAGIC: string
export declare const BUNDLE_FORMAT: string
export declare const BUNDLE_EXTENSION: string
export declare const KDF_PARAMS: { name: string; N: number; r: number; p: number; keyLength: number }
export declare const BACKUP_TABLES: string[]
export declare const SENSITIVE_COLUMN: RegExp
export declare const SCHEDULE_POLICY: RegExp

export interface BackupRow {
  [column: string]: unknown
}

export interface BackupTable {
  columns: string[]
  rows: BackupRow[]
}

export interface BackupDataset {
  format: string
  tables: Record<string, BackupTable>
}

export interface BackupTableManifest {
  rows: number
  columns: string[]
  sha256: string
}

export interface BackupManifest {
  format: string
  schemaVersion: string
  exportAt: string
  source: string
  databaseName: string | null
  tables: Record<string, BackupTableManifest>
  tableCounts: Record<string, number>
  tableChecksums: Record<string, string>
  redactedColumns: Record<string, string[]>
  payloadSha256: string
  appliedRules: string[]
  notes: string[]
}

export interface ForeignKey {
  table: string
  column: string
  referencedTable: string
  referencedColumn: string
}

export interface BackupProblem {
  code: string
  message?: string
  table?: string
  column?: string
  expected?: unknown
  observed?: unknown
  [key: string]: unknown
}

export declare class BackupError extends Error {
  code: string
  detail: unknown
  constructor(code: string, message: string, detail?: unknown)
}

export declare function sha256Hex(value: string | Uint8Array): string
export declare function canonicalRow(row: BackupRow, columns: string[]): string
export declare function canonicalRows(rows: BackupRow[], columns: string[]): string
export declare function encryptBundle(plaintext: string, passphrase: string): Uint8Array
export declare function decryptBundle(bundle: Uint8Array | string, passphrase: string): string

export declare function buildDataset(options: {
  tables: Record<string, BackupRow[]>
  columns?: Record<string, string[]>
  schemaVersion: string
  exportAt: string
  source?: string
  databaseName?: string | null
}): { dataset: BackupDataset; manifest: BackupManifest; payload: string }

export declare function verifyDataset(
  dataset: BackupDataset,
  manifest: BackupManifest,
): { ok: boolean; problems: BackupProblem[] }

export declare function planRestore(dataset: BackupDataset): {
  dataset: BackupDataset
  suppressed: {
    claimedTasks: { id?: string; title?: string }[]
    schedulePolicies: { id?: string; policyKey: string }[]
    preparedEffects: { effectKey: string; taskId: string }[]
    authBindingsCleared: { id?: string; name?: string }[]
    redactedColumns: string[]
  }
}

export declare function foreignKeyOrder(constraints: ForeignKey[], tables: string[]): string[]

export declare function dumpDatabase(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: BackupRow[]; fields: { name: string }[] }> },
  options: { schemaVersion: string; exportAt: string; databaseName?: string | null; tables?: string[] },
): Promise<{ dataset: BackupDataset; manifest: BackupManifest; payload: string; constraints: ForeignKey[] }>

export declare function loadForeignKeys(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: BackupRow[] }> },
  tables?: string[],
): Promise<ForeignKey[]>

export declare function restoreDataset(
  db: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  dataset: BackupDataset,
  options?: { constraints?: ForeignKey[] },
): Promise<{ inserted: Record<string, number>; order: string[] }>

export declare function verifyRestored(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> },
  dataset: BackupDataset,
  options?: { constraints?: ForeignKey[] },
): Promise<{ ok: boolean; problems: BackupProblem[]; preparedEffects: number; note: string }>
