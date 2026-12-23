/**
 * Labels for the migration screen. They name server values; they never decide
 * them. An unknown value is shown as written rather than guessed into a nicer
 * word (§12.1 empty/error honesty).
 */

export const MIGRATION_STAGE_LABELS: Record<string, string> = {
  imported_readonly: '가져옴',
  shadow_compared: '비교함',
  cutover_approved: '전환 승인',
  active_in_aurora: 'AURORA에서 운영',
  rolled_back: '되돌림',
}

export function migrationStageLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return MIGRATION_STAGE_LABELS[value] ?? value
}

export function migrationStageBadge(value: string | null | undefined): string {
  switch (value) {
    case 'active_in_aurora':
      return 'badge--ok'
    case 'cutover_approved':
      return 'badge--wait'
    case 'rolled_back':
      return 'badge--muted'
    case 'shadow_compared':
      return 'badge--wait'
    default:
      return 'badge--muted'
  }
}

export const ACTION_KIND_LABELS: Record<string, string> = {
  respond: '응모·신청',
  publish: '게시',
  track: '결과 확인',
  none: '외부 행동 없음',
}

export function actionKindLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return ACTION_KIND_LABELS[value] ?? value
}

/** Why a cutover button is off, in words a person can act on. */
export const CUTOVER_BLOCKER_LABELS: Record<string, string> = {
  SOURCE_NOT_VERIFIED: '원래 자료를 확인했다는 기록이 없습니다.',
  SHADOW_COMPARISON_REQUIRED: '비교한 기록이 없습니다.',
  SHADOW_FIELDS_INCOMPLETE: '필수 항목 7개를 모두 비교한 새 기록이 필요합니다.',
  SHADOW_MISMATCH_OPEN: '마지막 비교에서 다른 점이 있었습니다.',
  TASK_MISSING: '연결된 AURORA 업무가 없습니다.',
  TASK_NOT_PARKED: 'AURORA 업무가 멈춤 상태가 아닙니다.',
  EFFECT_KEY_REQUIRED: '외부 행동 중복 방지 키가 없습니다.',
  EFFECT_KEY_TAKEN: '같은 외부 행동을 다른 업무가 이미 맡고 있습니다.',
  ITEM_ROLLED_BACK: '되돌린 업무입니다. 다시 가져와야 합니다.',
  ITEM_NOT_FOUND: '옮길 업무를 찾지 못했습니다.',
}

export function cutoverBlockerLabel(code: string): string {
  return CUTOVER_BLOCKER_LABELS[code] ?? code
}

export const SOURCE_SYSTEM_LABELS: Record<string, string> = {
  'event-entries': '기존 응모·게시 업무',
}

export function sourceSystemLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return SOURCE_SYSTEM_LABELS[value] ?? value
}
