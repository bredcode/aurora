/**
 * 비밀번호 입력 규칙 — 화면과 결과 보고가 같은 말을 하도록 한 곳에 둔다.
 *
 * Edge Function(`supabase/functions/admin-update-password/handler.ts`)은 따로
 * 배포되는 코드라 같은 규칙을 자기 파일에 복사해 가진다. 두 곳의 숫자가
 * 달라지면 서버가 화면보다 엄격해져 사용자가 이유를 알 수 없으므로, 값을
 * 바꿀 때는 두 파일을 함께 고친다.
 */

/** Supabase Auth의 최소 길이(6)보다 엄격한 8자. */
export const PASSWORD_MIN_LENGTH = 8

/** bcrypt 입력 상한(72바이트). 넘는 값은 Auth가 조용히 자르므로 먼저 거절한다. */
export function passwordByteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

/** 새 비밀번호와 확인 입력을 검사한다. 문제가 없으면 null. */
export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length === 0) return '새 비밀번호를 입력해 주세요.'
  if (password.length < PASSWORD_MIN_LENGTH) return `새 비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`
  if (passwordByteLength(password) > 72) return '새 비밀번호가 너무 깁니다(72바이트 이하).'
  if (password.trim() !== password) return '비밀번호 앞뒤에 공백을 넣지 마세요.'
  if (password !== confirm) return '새 비밀번호와 확인이 다릅니다.'
  return null
}

/** `auth.updateUser` 오류 메시지를 화면 문구로 옮긴다. 원인을 숨기지 않는다. */
export function mapPasswordUpdateError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('should be different') || m.includes('same password')) {
    return '지금 쓰는 비밀번호와 다른 값을 입력해 주세요.'
  }
  // 재시도 안내가 정책 안내보다 먼저다. "Password rate limit exceeded"처럼 두 단어가
  // 함께 있는 오류를 정책 오류로 오분류하면 사용자가 같은 값을 다시 넣게 된다.
  if (m.includes('rate') || m.includes('too many')) {
    return '시도가 너무 많습니다. 잠시 후 다시 시도하세요.'
  }
  if (m.includes('at least') || m.includes('weak') || m.includes('password')) {
    return `비밀번호가 서버 정책을 통과하지 못했습니다: ${message}`
  }
  if (m.includes('fetch') || m.includes('network')) {
    return '네트워크 때문에 변경하지 못했습니다. 연결을 확인하고 다시 시도하세요.'
  }
  if (m.includes('session') || m.includes('jwt') || m.includes('auth')) {
    return '세션이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요.'
  }
  return `비밀번호를 바꾸지 못했습니다: ${message}`
}
