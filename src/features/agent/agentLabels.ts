/**
 * Labels and formatters shared by the `/agent` and `/apps` screens.
 *
 * They describe server values; they never decide them. A lifecycle or
 * availability shown here is the last observed value from the RPC, not a live
 * claim about the external app.
 */

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })
}

export const LIFECYCLE_LABELS: Record<string, string> = {
  candidate: '후보',
  probation: '수습',
  active: '활성',
  reserve: '예비',
  disabled: '직접 끔',
  eos: '종료',
}

export const AVAILABILITY_LABELS: Record<string, string> = {
  unknown: '미확인',
  available_observed: '사용 가능 확인됨',
  busy: '사용 중',
  waiting: '대기',
  quota_exhausted_confirmed: '한도 소진',
  connection_error_confirmed: '연결 오류',
  stale: '확인한 지 오래됨',
  blocked: '막힘',
}

const MODE_LABELS: Record<string, string> = {
  web_pull: 'AI가 사이트에 와서 가져감',
  scheduled: '앱의 예약 실행',
  manual: '사람이 직접 실행',
  api: 'API로 연결',
}

export function modeLabel(value: string | null | undefined): string {
  if (!value) return '미확인'
  return MODE_LABELS[value] ?? value
}

export function lifecycleLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return LIFECYCLE_LABELS[value] ?? value
}

export function availabilityLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return AVAILABILITY_LABELS[value] ?? value
}

export function lifecycleBadge(value: string | null | undefined): string {
  switch (value) {
    case 'active':
      return 'badge--ok'
    case 'candidate':
    case 'probation':
    case 'reserve':
      return 'badge--wait'
    case 'disabled':
    case 'eos':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}

export function availabilityBadge(value: string | null | undefined): string {
  switch (value) {
    case 'available_observed':
      return 'badge--ok'
    case 'busy':
    case 'waiting':
    case 'unknown':
      return 'badge--wait'
    case 'quota_exhausted_confirmed':
    case 'connection_error_confirmed':
    case 'stale':
    case 'blocked':
      return 'badge--warn'
    default:
      return 'badge--muted'
  }
}
