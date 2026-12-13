// @vitest-environment node
/**
 * UNIT — 비밀번호 입력 규칙과 Auth 오류 문구 매핑(`src/lib/passwordPolicy.ts`).
 *
 * 리뷰 지적(PR #45 R1 1번): rate-limit 안내 분기가 일반 password 분기보다 뒤에
 * 있어, "Password rate limit exceeded" 처럼 두 단어가 함께 있는 오류가 정책
 * 오류로 분류됐다. 여기서 분기 순서를 고정한다.
 */
import { describe, expect, it } from 'vitest'
import {
  mapPasswordUpdateError,
  passwordByteLength,
  validateNewPassword,
} from '../../src/lib/passwordPolicy'

describe('validateNewPassword', () => {
  it('통과하는 값에는 null을 돌려준다', () => {
    expect(validateNewPassword('good-pass-123', 'good-pass-123')).toBeNull()
  })

  it('빈 값·길이 미달·공백·확인 불일치를 거절한다', () => {
    expect(validateNewPassword('', '')).toContain('입력해 주세요')
    expect(validateNewPassword('short', 'short')).toContain('8자 이상')
    expect(validateNewPassword(' space-pass-1', ' space-pass-1')).toContain('공백')
    expect(validateNewPassword('good-pass-123', 'good-pass-124')).toContain('다릅니다')
  })

  it('72바이트를 넘는 값은 자르지 않고 거절한다', () => {
    const long = 'a'.repeat(73)
    expect(passwordByteLength(long)).toBe(73)
    expect(validateNewPassword(long, long)).toContain('너무 깁니다')
  })
})

describe('mapPasswordUpdateError', () => {
  it('rate-limit 문구는 일반 password 문구보다 먼저 재시도 안내로 간다', () => {
    expect(mapPasswordUpdateError('Password rate limit exceeded')).toContain('잠시 후 다시 시도')
    expect(mapPasswordUpdateError('Too many requests to password endpoint')).toContain('잠시 후 다시 시도')
  })

  it('정책 위반과 같은 비밀번호는 각각의 안내로 간다', () => {
    expect(mapPasswordUpdateError('Password should be at least 6 characters')).toContain('서버 정책')
    expect(mapPasswordUpdateError('New password should be different from the old password')).toContain(
      '다른 값을 입력',
    )
  })

  it('네트워크·세션 오류를 구분한다', () => {
    expect(mapPasswordUpdateError('Failed to fetch')).toContain('네트워크')
    expect(mapPasswordUpdateError('JWT expired')).toContain('세션이 만료')
  })

  it('모르는 오류는 원인을 숨기지 않고 그대로 보여 준다', () => {
    expect(mapPasswordUpdateError('unexpected boom')).toContain('unexpected boom')
  })
})
