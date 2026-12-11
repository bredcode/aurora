/**
 * Types for scripts/lib/legacy-mapper.mjs, used by the unit tests. The
 * implementation is plain ESM so the export CLI, the compare CLI and Vitest load
 * the same file without a build step.
 */
export declare const DEFAULT_SOURCE_SYSTEM: string
export declare const LEGACY_FIELDS: string[]
export declare const COMPARED_FIELDS: string[]

export interface LegacyRow {
  id?: string | number
  sourceId?: string
  title?: string
  url?: string
  deadline?: string
  status?: string
  result?: string
  owner?: string
  note?: string
  category?: string
  kind?: string
  priority?: number | string
  actionKind?: string
  verified?: boolean
  sourceVerified?: boolean
  [key: string]: unknown
}

export type ActionKind = 'respond' | 'publish' | 'track' | 'none'

export interface MappedItem {
  sourceId: string
  sourceHash: string
  sourceVerified: boolean
  title: string
  url: string | null
  deadline: string | null
  category: string | null
  status: string | null
  owner: string | null
  result: string | null
  actionKind: ActionKind
  effectKey: string | null
  priority: number
  dueAt: string | null
  body: string
  legacy: Record<string, string>
}

export interface MappedRowResult {
  ok: boolean
  item: MappedItem | null
  issues: string[]
  warnings: string[]
}

export interface BatchPayload {
  batchKey: string
  sourceSystem: string
  label: string | null
  items: MappedItem[]
}

export interface BatchReport {
  batchKey: string
  sourceSystem: string
  totalRows: number
  importable: number
  duplicateSourceIds: number
  refused: number
  duplicates: { index: number; sourceId: string }[]
  refusedRows: { index: number; sourceId: string | null; issues: string[] }[]
  warnings: { index: number; warning: string }[]
  readOnly: boolean
  legacyTouched: boolean
}

export interface ComparedField {
  field: string
  legacy: string | null
  aurora: string | null
}

export interface ComparedItem {
  sourceId: string | null
  fields: ComparedField[]
  result: 'match' | 'mismatch'
  differingFields: string[]
}

export declare function looksLikeSecret(value: unknown): boolean
export declare function canonicalJson(value: unknown): string
export declare function sha256Hex(text: string): string
export declare function idempotencyKey(sourceId: string, sourceSystem?: string): string
export declare function effectKeyFor(sourceId: string, actionKind: string, sourceSystem?: string): string | null
export declare function inferActionKind(row: LegacyRow): ActionKind
export declare function parseDeadline(value: unknown): { dueAt: string | null; parsed: boolean }
export declare function mapLegacyRow(
  row: LegacyRow | null | undefined,
  options?: { sourceSystem?: string },
): MappedRowResult
export declare function buildBatch(
  rows: LegacyRow[],
  options?: { sourceSystem?: string; batchKey?: string; label?: string | null; now?: Date },
): { payload: BatchPayload; report: BatchReport }
export declare function compareItem(
  legacyItem: Partial<MappedItem> & { sourceId?: string } | null | undefined,
  auroraItem: Record<string, unknown> | null | undefined,
): ComparedItem
export declare function normalizeComparable(value: unknown): string | null
