/**
 * Shared labels for the admin menus. They name server values; they never decide
 * them. An unknown value is shown as-is rather than guessed into a nicer word.
 */

export const TASK_STATUS_LABELS: Record<string, string> = {
  waiting_dependency: '선행 대기',
  waiting_approval: '승인 대기',
  open: '대기',
  claimed: '실행 중',
  submitted: '제출됨',
  done: '완료',
  blocked: '차단',
  cancelled: '취소',
  failed: '실패',
}

export function taskStatusLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return TASK_STATUS_LABELS[value] ?? value
}

export function taskStatusBadge(value: string | null | undefined): string {
  switch (value) {
    case 'done':
      return 'badge--ok'
    case 'failed':
    case 'blocked':
      return 'badge--warn'
    case 'waiting_approval':
      return 'badge--wait'
    case 'claimed':
    case 'submitted':
      return 'badge--wait'
    case 'cancelled':
      return 'badge--muted'
    default:
      return 'badge--muted'
  }
}

export const SEVERITY_LABELS: Record<string, string> = {
  critical: '긴급',
  important: '중요',
  normal: '일반',
  trend: '추세',
  auto: '자동 기록',
}

export function severityLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return SEVERITY_LABELS[value] ?? value
}

export function severityBadge(value: string | null | undefined): string {
  switch (value) {
    case 'critical':
      return 'badge--danger'
    case 'important':
      return 'badge--warn'
    case 'normal':
      return 'badge--wait'
    case 'trend':
      return 'badge--muted'
    default:
      return 'badge--muted'
  }
}

export const CATEGORY_LABELS: Record<string, string> = {
  approval: '승인',
  failure: '실패',
  blocked: '차단',
  effect_unknown: '효과 미확인',
  quota: '한도',
  connection: '연결',
  queue: '대기열',
  knowledge: '기억',
  report: '보고',
  system: '시스템',
}

export function categoryLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return CATEGORY_LABELS[value] ?? value
}

export const BAND_LABELS: Record<string, string> = {
  normal: '정상 (50% 미만)',
  tidy_review: '정리 검토 (60% 이상)',
  long_term_retention: '장기 보관 결정 (70% 이상)',
  backup_verify: '백업 검증 후 정리 (80% 이상)',
  protect: '보호 모드 검토 (90% 이상)',
  over_limit: '한도 초과',
  unobserved: '측정값 없음',
}

export function bandLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return BAND_LABELS[value] ?? value
}

export function bandBadge(value: string | null | undefined): string {
  switch (value) {
    case 'normal':
      return 'badge--ok'
    case 'tidy_review':
    case 'long_term_retention':
      return 'badge--wait'
    case 'backup_verify':
    case 'protect':
      return 'badge--warn'
    case 'over_limit':
      return 'badge--danger'
    default:
      return 'badge--muted'
  }
}

export const REPORT_KIND_LABELS: Record<string, string> = {
  result: '결과',
  checkpoint_summary: '체크포인트 요약',
  verification: '검증',
  rebuttal: '반론',
  correction: '정정',
  briefing: '브리핑',
  message: '메시지',
  finding: '발견',
  notification: '알림',
  evaluation: '평가',
}

export function reportKindLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return REPORT_KIND_LABELS[value] ?? value
}

export const REPORT_STATUS_LABELS: Record<string, string> = {
  draft: '초안',
  submitted: '제출',
  verified: '검증됨',
  disputed: '분쟁',
  superseded: '대체됨',
  archived: '보관',
}

export function reportStatusLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return REPORT_STATUS_LABELS[value] ?? value
}

export const MESSAGE_KIND_LABELS: Record<string, string> = {
  message: '메시지',
  rebuttal: '반론',
  correction: '정정',
  result: '결과',
  verification: '검증',
}

export function messageKindLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return MESSAGE_KIND_LABELS[value] ?? value
}

export const VERIFICATION_LEVEL_LABELS: Record<number, string> = {
  0: '형식 검사',
  1: '자체 검토',
  2: '독립 검증',
  3: '반론 라운드',
  4: '사용자 승인',
}

export function verificationLevelLabel(level: number | null | undefined): string {
  if (level === null || level === undefined) return '미지정'
  return VERIFICATION_LEVEL_LABELS[level] ?? `레벨 ${level}`
}

export const EVENT_SEVERITY_LABELS: Record<string, string> = {
  debug: '디버그',
  info: '정보',
  warning: '경고',
  critical: '심각',
}

export function eventSeverityLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return EVENT_SEVERITY_LABELS[value] ?? value
}

export const GOAL_STATUS_LABELS: Record<string, string> = {
  achieved: '달성',
  on_track: '진행 중',
  at_baseline: '기준선',
  behind: '기준선 아래',
  unmeasured: '미측정',
}

export function goalStatusLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return GOAL_STATUS_LABELS[value] ?? value
}

/** Human duration for a metric in seconds; null stays "계산 불가". */
export function formatAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '계산 불가'
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))}초`
  if (seconds < 3600) return `${Math.round(seconds / 60)}분`
  if (seconds < 86400) return `${Math.round(seconds / 3600)}시간`
  return `${Math.round(seconds / 86400)}일`
}

/** Rate as a percentage; null stays "측정값 없음" instead of 0%. */
export function formatRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '측정값 없음'
  return `${(rate * 100).toFixed(1)}%`
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '미관측'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

export function formatPercent(percent: number | null | undefined): string {
  if (percent === null || percent === undefined) return '미관측'
  return `${percent.toFixed(1)}%`
}
