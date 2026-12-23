/**
 * Failure codes — UI mirror of MASTER_SPEC.md §10.2.
 *
 * The server (`app_private.failure_code_allowed`) is authoritative and refuses
 * anything outside its list. This module only decides what a human can pick on
 * the failure form and how the choice is described; a code shown here as
 * "retryable" is still the server's decision to act on.
 */

export const FAILURE_CODES = [
  {
    code: 'QUOTA_CONFIRMED',
    label: '무료 한도 소진 확인 (QUOTA_CONFIRMED)',
    disposition: 'blocked',
    hint: '한도가 실제로 0/소진임을 확인한 경우만. 응답이 없을 뿐이면 NO_CONTACT를 씁니다.',
  },
  {
    code: 'NO_CONTACT',
    label: '응답 없음 (NO_CONTACT)',
    disposition: 'retry',
    hint: '상태 미확인입니다. 한도 소진으로 단정하지 않습니다.',
  },
  {
    code: 'LEASE_TIMEOUT',
    label: '임대 시간 초과 (LEASE_TIMEOUT)',
    disposition: 'retry',
    hint: '작업이 임대 시간 안에 끝나지 않았습니다. 체크포인트를 남기면 이어서 할 수 있습니다.',
  },
  {
    code: 'AUTH_REQUIRED',
    label: '로그인·권한 필요 (AUTH_REQUIRED)',
    disposition: 'blocked',
    hint: '사용자의 로그인·권한 확인이 필요합니다. 무한 재로그인은 하지 않습니다. 운영센터 연결 바인딩은 잠그지 않습니다.',
  },
  {
    code: 'BLOCKED_EXTERNAL_AUTH',
    label: '외부 서비스 인증 필요 (BLOCKED_EXTERNAL_AUTH)',
    disposition: 'blocked',
    hint: '인스타그램·스레드·깃허브 같은 외부 서비스의 로그인·권한이 필요합니다. 일감만 차단하고 운영센터 연결 바인딩은 잠그지 않습니다.',
  },
  {
    code: 'TRANSIENT_NETWORK',
    label: '일시적 네트워크 오류 (TRANSIENT_NETWORK)',
    disposition: 'retry',
    hint: '재시도 가능한 오류입니다. 한도나 권한 문제와 구분합니다.',
  },
  {
    code: 'CAPABILITY_MISMATCH',
    label: '능력 범위 밖 (CAPABILITY_MISMATCH)',
    disposition: 'retry',
    hint: '이 업무는 다른 실행자나 분할이 필요합니다.',
  },
  {
    code: 'INVALID_OUTPUT',
    label: '산출물 형식 오류 (INVALID_OUTPUT)',
    disposition: 'retry',
    hint: '무엇이 잘못됐는지 함께 적어야 다음 실행이 고칠 수 있습니다.',
  },
  {
    code: 'MISSING_INPUT',
    label: '입력·자료 부족 (MISSING_INPUT)',
    disposition: 'retry',
    hint: '부분 결과를 남기고 필요한 자료를 사유에 적습니다.',
  },
  {
    code: 'APPROVAL_REQUIRED',
    label: '승인 필요 (APPROVAL_REQUIRED)',
    disposition: 'blocked',
    hint: '승인 없이 실행하지 않습니다. 승인 대기로 남깁니다.',
  },
  {
    code: 'POLICY_BLOCK',
    label: '정책상 금지 (POLICY_BLOCK)',
    disposition: 'blocked',
    hint: '약관·정책·권한 때문에 실행할 수 없습니다. 우회하지 않습니다. 이 업무만 멈춥니다.',
  },
  {
    code: 'BLOCKED_COST',
    label: '유료 필요 (BLOCKED_COST)',
    disposition: 'blocked',
    hint: '유료 전환·결제가 필요하면 보류합니다. AI가 승인할 수 없습니다.',
  },
  {
    code: 'EXTERNAL_EFFECT_UNKNOWN',
    label: '외부 행동 성공 여부 불명 (EXTERNAL_EFFECT_UNKNOWN)',
    disposition: 'blocked',
    hint: '게시·신청이 실제로 됐는지 불명확합니다. 읽기 전용 확인 전 재실행하지 않습니다.',
  },
  {
    code: 'EOS_CONFIRMED',
    label: '앱 종료 확인 (EOS_CONFIRMED)',
    disposition: 'blocked',
    hint: '공식 종료 공지 등 증거가 있을 때만. 단순 접속 장애와 구분합니다.',
  },
  {
    code: 'DB_UNAVAILABLE',
    label: 'DB 연결 불가 (DB_UNAVAILABLE)',
    disposition: 'retry',
    hint: '안전한 부분 결과를 보존하고 DB가 돌아오면 다시 제출합니다.',
  },
] as const

export type FailureCode = (typeof FAILURE_CODES)[number]['code']
export type FailureDisposition = 'blocked' | 'retry'

export const FAILURE_CODE_VALUES: readonly string[] = FAILURE_CODES.map((entry) => entry.code)

export function failureEntry(code: string) {
  return FAILURE_CODES.find((entry) => entry.code === code) ?? null
}

export function failureDisposition(code: string): FailureDisposition | null {
  return failureEntry(code)?.disposition ?? null
}

export function failureLabel(code: string): string {
  return failureEntry(code)?.label ?? code
}

/** Completion values a failure report can carry (§6.3). */
export const PARTIAL_COMPLETIONS = [
  { value: 'partial', label: '부분 결과 (partial)' },
  { value: 'failed', label: '실패 (failed)' },
  { value: 'no_change', label: '변화 없음 (no_change)' },
] as const

export type PartialCompletion = (typeof PARTIAL_COMPLETIONS)[number]['value']

export const PARTIAL_COMPLETION_VALUES: readonly string[] = PARTIAL_COMPLETIONS.map((entry) => entry.value)
