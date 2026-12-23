/**
 * Shared labels for the admin menus. They name server values; they never decide
 * them. An unknown value is shown as-is rather than guessed into a nicer word.
 *
 * One word per state on every screen (A45): the same task used to read "진행 중" on
 * the home, "실행 중" in the list and `claimed` on the worker page.
 */
import { failureEntry } from '../../domain/failureCode'

export const TASK_STATUS_LABELS: Record<string, string> = {
  waiting_dependency: '순서 대기',
  waiting_approval: '승인 대기',
  open: '대기',
  claimed: '진행 중',
  submitted: '결과 도착',
  done: '완료',
  blocked: '멈춤',
  cancelled: '취소',
  failed: '실패',
}

export function taskStatusLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return TASK_STATUS_LABELS[value] ?? value
}

/** What the state means for the person reading it. */
export const TASK_STATUS_NOTES: Record<string, string> = {
  waiting_dependency: '먼저 끝나야 할 업무를 기다리고 있습니다.',
  waiting_approval: '결과가 나왔고, 승인하면 완료됩니다.',
  open: '아직 맡은 AI가 없습니다. 조건이 맞는 AI가 가져갑니다.',
  claimed: 'AI가 작업하고 있습니다.',
  submitted: '결과가 나왔습니다. 확인하면 완료로 바뀝니다.',
  done: '끝난 업무입니다.',
  blocked: '문제가 생겨 멈췄습니다. 원인을 해결한 뒤 다시 열 수 있습니다.',
  cancelled: '취소한 업무입니다.',
  failed: '여러 번 시도했지만 실패했습니다.',
}

export const TASK_KIND_LABELS: Record<string, string> = {
  PLAN: '계획',
  EXECUTE: '실행',
  VERIFY: '검증',
  SYNTHESIZE: '종합',
  MAINTENANCE: '정비',
  SMOKE: '점검',
}

export function taskKindLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return TASK_KIND_LABELS[value] ?? value
}

/** The reason without its code; the code stays in the technical details. */
export function failureLabel(code: string | null | undefined): string | null {
  if (!code) return null
  return failureEntry(code)?.label.replace(/ \([A-Z_]+\)$/, '') ?? code
}

export const RISK_LABELS: Record<string, string> = { LOW: '낮음', MEDIUM: '보통', HIGH: '높음', BLOCKED: '금지' }

export function riskLabel(value: string | null | undefined): string {
  if (!value) return '미지정'
  return RISK_LABELS[value] ?? value
}

export const REQUEST_ACTION_LABELS: Record<string, string> = {
  general: '승인 요청',
  question: '질문',
  drive_upload: '드라이브 업로드',
  external_post: '외부 게시',
  spend: '비용 지출',
  account: '계정',
  delete: '삭제',
  publish: '공개',
}

export function requestActionLabel(value: string | null | undefined): string {
  if (!value) return '승인 요청'
  return REQUEST_ACTION_LABELS[value] ?? value
}

/** Audit events that record a decision of the person or a refusal of one. */
export const DECISION_EVENT_LABELS: Record<string, string> = {
  'approval.granted': '결과 승인',
  'approval.approved': 'AI 요청에 답함',
  'approval.rejected': '반려',
  'approval.renewed': '기한 다시 시작',
  'approval.denied': '서버가 승인을 거절',
  'system.emergency_stop_activated': '긴급 정지',
  'system.emergency_stop_cleared': '긴급 정지 해제',
}

export const ROLE_LABELS: Record<string, string> = { admin: '관리자', agent: 'AI 실행자', viewer: '보기 전용' }

export function roleLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return ROLE_LABELS[value] ?? value
}

const POLICY_KIND_LABELS: Record<string, string> = {
  rule: '규칙',
  approval: '승인 기록',
  grant: '권한',
  limit: '한도',
  risk_map: '위험 기준',
}

export function policyKindLabel(value: string): string {
  return POLICY_KIND_LABELS[value] ?? value
}

const POLICY_STATE_LABELS: Record<string, string> = { draft: '초안', active: '적용 중', expired: '만료', revoked: '취소됨' }

export function policyStateLabel(value: string): string {
  return POLICY_STATE_LABELS[value] ?? value
}

export const ENTITY_STATUS_LABELS: Record<string, string> = { active: '활동', paused: '쉬는 중', archived: '보관' }

export function entityStatusLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return ENTITY_STATUS_LABELS[value] ?? value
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
  blocked: '멈춤',
  effect_unknown: '결과 확인 필요',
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
  disputed: '이견 있음',
  superseded: '새 결과로 바뀜',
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

/** "3분 전" for something recent, the date once it is older than a week. */
export function formatAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return '—'
  const at = new Date(iso).getTime()
  if (Number.isNaN(at)) return '—'
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1 && minutes > -1) return '방금'
  const past = minutes > 0
  const size = Math.abs(minutes)
  const unit =
    size < 60
      ? `${size}분`
      : size < 60 * 24
        ? `${Math.round(size / 60)}시간`
        : size < 60 * 24 * 7
          ? `${Math.round(size / (60 * 24))}일`
          : null
  if (unit) return past ? `${unit} 전` : `${unit} 뒤`
  return new Date(at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })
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

/** The server opens a failure report with `[실패 CODE]`; people read the code's name. */
export function readableSummary(summary: string): string {
  return summary.replace(/^\[실패 ([A-Z_]+)\]\s*/, (_, code: string) => `${failureLabel(code)} — `)
}

/** Agents often start a summary with the task title; reading it twice helps nobody. */
export function withoutTitle(raw: string, title: string): string {
  const summary = readableSummary(raw)
  const rest = summary.startsWith(title) ? summary.slice(title.length) : summary
  return rest.replace(/^[\s:·—-]*(결과[\s:·—-]+)?/, '')
}
