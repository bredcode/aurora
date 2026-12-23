/**
 * Labels for the `/memory` and `/learning` screens.
 *
 * A truth state is the server's classification of one memory row, not an
 * opinion this screen adds. `disputed` and `deprecated` are shown as such so an
 * obsolete fact is never read as current.
 */

export const TRUTH_LABELS: Record<string, string> = {
  user_directive: '사용자 지시',
  verified_fact: '검증된 사실',
  observed: '직접 확인',
  inference: '추측',
  unverified: '미확인',
  disputed: '의견 다름',
  deprecated: '안 씀',
}

const KNOWLEDGE_STATUS_LABELS: Record<string, string> = {
  active: '사용 중',
  superseded: '이전 버전',
  proposed: '제안됨',
  rejected: '반려됨',
  deprecated: '안 씀',
  archived: '보관',
}

export function knowledgeStatusLabel(value: string): string {
  return KNOWLEDGE_STATUS_LABELS[value] ?? value
}

export const SCOPE_LABELS: Record<string, string> = {
  user: '사용자',
  global: '전체 규칙',
  workspace: '워크스페이스',
  project: '프로젝트',
  agent: 'AI 개인',
  task: '업무',
}

export const SENSITIVITY_LABELS: Record<string, string> = {
  public: '공개',
  internal: '내부',
  restricted: '제한',
  sensitive: '민감',
  secret: '비밀(저장 금지)',
}

export const PROPOSAL_STATE_LABELS: Record<string, string> = {
  proposed: '제안',
  evaluating: '평가 중',
  promoted: '적용됨',
  rejected: '반려',
  rolled_back: '되돌림',
}

export const RISK_LABELS: Record<string, string> = {
  low: '낮음',
  security: '보안',
  cost: '비용',
  user_goal: '사용자 목표',
  core_code: '핵심 코드',
  approval_policy: '승인 정책',
}

export const MEASUREMENT_LABELS: Record<string, string> = {
  measured: '측정',
  estimated: '추정',
  unmeasured: '미확인',
}

export function truthLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return TRUTH_LABELS[value] ?? value
}

export function truthBadge(value: string | null | undefined): string {
  switch (value) {
    case 'user_directive':
    case 'verified_fact':
      return 'badge--ok'
    case 'observed':
    case 'inference':
      return 'badge--wait'
    case 'disputed':
    case 'deprecated':
    case 'unverified':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

export function scopeLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return SCOPE_LABELS[value] ?? value
}

export function sensitivityLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return SENSITIVITY_LABELS[value] ?? value
}

export function proposalStateLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return PROPOSAL_STATE_LABELS[value] ?? value
}

export function proposalStateBadge(value: string | null | undefined): string {
  switch (value) {
    case 'promoted':
      return 'badge--ok'
    case 'evaluating':
    case 'proposed':
      return 'badge--wait'
    case 'rejected':
    case 'rolled_back':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

export function riskLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return RISK_LABELS[value] ?? value
}

export function measurementLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return MEASUREMENT_LABELS[value] ?? value
}

/** Review answer for a knowledge suggestion, in one-word form for a button. */
export function shortBody(text: string, max = 400): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}
