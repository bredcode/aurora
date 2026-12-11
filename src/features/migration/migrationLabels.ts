/**
 * Labels for the migration screen. They name server values; they never decide
 * them. An unknown value is shown as written rather than guessed into a nicer
 * word (§12.1 empty/error honesty).
 */

export const MIGRATION_STAGE_LABELS: Record<string, string> = {
  imported_readonly: '읽기 전용 수집',
  shadow_compared: '비교 운전',
  cutover_approved: '전환 승인',
  active_in_aurora: '오로라 활성',
  rolled_back: '원복',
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
  SOURCE_NOT_VERIFIED: '출처(레거시 원본) 확인이 기록되지 않았습니다.',
  SHADOW_COMPARISON_REQUIRED: '비교 운전 기록이 없습니다.',
  SHADOW_FIELDS_INCOMPLETE: '필수 7개 필드를 모두 비교한 새로운 기록이 필요합니다.',
  SHADOW_MISMATCH_OPEN: '최신 비교에 불일치가 있어 전환할 수 없습니다.',
  TASK_MISSING: '중앙 업무가 연결되어 있지 않습니다.',
  TASK_NOT_PARKED: '중앙 업무가 대기(차단) 상태가 아닙니다.',
  EFFECT_KEY_REQUIRED: '외부 행동 중복 방지 키가 없습니다.',
  EFFECT_KEY_TAKEN: '같은 외부 행동 키를 다른 업무가 이미 사용하고 있습니다.',
  ITEM_ROLLED_BACK: '원복된 단위입니다. 다시 수집해야 합니다.',
  ITEM_NOT_FOUND: '이관 단위를 찾지 못했습니다.',
}

export function cutoverBlockerLabel(code: string): string {
  return CUTOVER_BLOCKER_LABELS[code] ?? code
}

export const SOURCE_SYSTEM_LABELS: Record<string, string> = {
  'event-entries': '기존 event-entries 응모·게시 업무',
}

export function sourceSystemLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return SOURCE_SYSTEM_LABELS[value] ?? value
}
