// @vitest-environment node
/**
 * UNIT / MOCK — `admin-update-password` Edge Function 의 판단 로직.
 *
 * 실제 Supabase·GoTrue·Auth Admin API는 부르지 않는다(그 경로는 INTEGRATION의
 * RPC 권한 테스트와 배포 후 확인이 맡는다). 여기서는 함수가
 *   ① JWT 없는/무효 요청을 401로,
 *   ② 관리자가 아닌 호출자를 403으로,
 *   ③ 에이전트가 아닌 대상을 422로,
 *   ④ 8자 미만·공백·과길이 비밀번호를 422로 거절하고,
 *   ⑤ 성공한 경우에만 setPassword·record('success')를 부르는지
 * 를 확인한다. REAL-APP 표기는 쓰지 않는다(AGENTS.md §3).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  handleAdminPasswordRequest,
  validatePasswordInput,
  type HandlerRequest,
  type PasswordChangeDeps,
} from '../../supabase/functions/admin-update-password/handler'

const CALLER_UID = '11111111-1111-4111-8111-111111111111'
const TARGET_ENTITY = 'a5378ce5-924d-4fef-b0a3-4d74c11934ca'
const TARGET_AUTH_UID = '22222222-2222-4222-8222-222222222222'

function makeRequest(options: { method?: string; token?: string | null; body?: unknown; raw?: string } = {}): HandlerRequest {
  const { method = 'POST', token = 'valid-token', body = { entityId: TARGET_ENTITY, password: 'correct-horse-9' }, raw } = options
  return {
    method,
    header: (name) => (name.toLowerCase() === 'authorization' && token !== null ? `Bearer ${token}` : null),
    json: async () => {
      if (raw !== undefined) return JSON.parse(raw)
      return body
    },
  }
}

function makeDeps(overrides: Partial<PasswordChangeDeps> = {}) {
  const deps = {
    verifyCaller: vi.fn(async () => ({ id: CALLER_UID })),
    authorize: vi.fn(async () => TARGET_AUTH_UID),
    setPassword: vi.fn(async () => undefined),
    record: vi.fn(async () => undefined),
    ...overrides,
  }
  return deps
}

describe('admin-update-password handler (MOCK)', () => {
  it('관리자가 유효한 요청을 보내면 대상 계정의 비밀번호를 바꾸고 성공을 기록한다', async () => {
    const deps = makeDeps()
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({ ok: true, target: { id: TARGET_ENTITY }, audit: 'recorded' })
    expect(answer.body.warning).toBeUndefined()
    expect(deps.authorize).toHaveBeenCalledWith(CALLER_UID, TARGET_ENTITY)
    expect(deps.setPassword).toHaveBeenCalledWith(TARGET_AUTH_UID, 'correct-horse-9')
    expect(deps.record).toHaveBeenCalledWith(CALLER_UID, TARGET_ENTITY, 'success')
    // 응답 어디에도 비밀번호가 없다.
    expect(JSON.stringify(answer.body)).not.toContain('correct-horse-9')
  })

  it('Authorization 헤더가 없으면 401이고 아무 것도 시도하지 않는다', async () => {
    const deps = makeDeps()
    const answer = await handleAdminPasswordRequest(makeRequest({ token: null }), deps)

    expect(answer.status).toBe(401)
    expect(answer.body.code).toBe('UNAUTHENTICATED')
    expect(deps.verifyCaller).not.toHaveBeenCalled()
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  it('토큰을 검증하지 못하면 401이다', async () => {
    const deps = makeDeps({ verifyCaller: vi.fn(async () => null) })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(401)
    expect(deps.authorize).not.toHaveBeenCalled()
  })

  it('agent 등 관리자가 아닌 호출자는 403 FORBIDDEN 이고 비밀번호를 바꾸지 않는다', async () => {
    const deps = makeDeps({
      authorize: vi.fn(async () => {
        throw new Error('FORBIDDEN')
      }),
    })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(403)
    expect(answer.body.code).toBe('FORBIDDEN')
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  it('에이전트가 아닌 대상은 422 이고 어떤 변경도 없다', async () => {
    const deps = makeDeps({
      authorize: vi.fn(async () => {
        throw new Error('TARGET_NOT_AGENT')
      }),
    })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(422)
    expect(answer.body.code).toBe('TARGET_NOT_AGENT')
    expect(deps.setPassword).not.toHaveBeenCalled()
    expect(deps.record).not.toHaveBeenCalled()
  })

  it('8자 미만 비밀번호는 서버를 부르지 않고 422로 거절한다', async () => {
    const deps = makeDeps()
    const answer = await handleAdminPasswordRequest(
      makeRequest({ body: { entityId: TARGET_ENTITY, password: 'short7!' } }),
      deps,
    )

    expect(answer.status).toBe(422)
    expect(answer.body.code).toBe('VALIDATION_ERROR')
    expect(deps.authorize).not.toHaveBeenCalled()
  })

  it('앞뒤 공백이 있는 비밀번호와 72바이트 초과 비밀번호를 거절한다', async () => {
    const deps = makeDeps()
    const spaced = await handleAdminPasswordRequest(
      makeRequest({ body: { entityId: TARGET_ENTITY, password: ' spaced-pass-1 ' } }),
      deps,
    )
    const long = await handleAdminPasswordRequest(
      makeRequest({ body: { entityId: TARGET_ENTITY, password: 'a'.repeat(73) } }),
      deps,
    )

    expect(spaced.status).toBe(422)
    expect(long.status).toBe(422)
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  it('대상 id가 uuid가 아니면 400이고 권한 확인도 하지 않는다', async () => {
    const deps = makeDeps()
    const answer = await handleAdminPasswordRequest(
      makeRequest({ body: { entityId: 'not-a-uuid', password: 'correct-horse-9' } }),
      deps,
    )

    expect(answer.status).toBe(400)
    expect(answer.body.code).toBe('INVALID_BODY')
    expect(deps.authorize).not.toHaveBeenCalled()
  })

  it('POST가 아니면 405다', async () => {
    const deps = makeDeps()
    const answer = await handleAdminPasswordRequest(makeRequest({ method: 'GET' }), deps)

    expect(answer.status).toBe(405)
    expect(deps.verifyCaller).not.toHaveBeenCalled()
  })

  it('Auth 변경이 실패하면 502로 알리고 실패를 기록한다', async () => {
    const deps = makeDeps({
      setPassword: vi.fn(async () => {
        throw new Error('Auth admin unavailable')
      }),
    })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(502)
    expect(answer.body.code).toBe('PASSWORD_UPDATE_FAILED')
    expect(answer.body.audit).toBe('recorded')
    expect(deps.record).toHaveBeenCalledWith(CALLER_UID, TARGET_ENTITY, 'failed')
  })

  it('감사 기록이 실패하면 조용히 삼키지 않고 200·ok와 함께 audit 실패와 경고를 알린다', async () => {
    const log = vi.fn()
    const deps = makeDeps({
      record: vi.fn(async () => {
        throw new Error('events insert failed')
      }),
      log,
    })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    // 비밀번호는 이미 바뀌었으므로 성공을 뒤집지 않는다.
    expect(answer.status).toBe(200)
    expect(answer.body.ok).toBe(true)
    // 그러나 감사 공백은 숨기지 않는다.
    expect(answer.body.audit).toBe('failed')
    expect(String(answer.body.warning)).toContain('감사 기록')
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0][0])).toContain('outcome=success')
    // 응답에 비밀번호가 섞이지 않는다.
    expect(JSON.stringify(answer.body)).not.toContain('correct-horse-9')
  })

  it('실패 기록도 실패하면 502 응답에 audit 실패를 남긴다', async () => {
    const log = vi.fn()
    const deps = makeDeps({
      setPassword: vi.fn(async () => {
        throw new Error('Auth admin unavailable')
      }),
      record: vi.fn(async () => {
        throw new Error('events insert failed')
      }),
      log,
    })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(502)
    expect(answer.body.audit).toBe('failed')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('감사 기록이 실패해도 이미 바뀐 비밀번호를 실패로 표시하지 않는다', async () => {
    const deps = makeDeps({
      record: vi.fn(async () => {
        throw new Error('events insert failed')
      }),
      log: vi.fn(),
    })
    const answer = await handleAdminPasswordRequest(makeRequest(), deps)

    expect(answer.status).toBe(200)
    expect(answer.body.ok).toBe(true)
  })

  it('JSON이 아닌 본문은 400이다', async () => {
    const deps = makeDeps()
    const answer = await handleAdminPasswordRequest(makeRequest({ raw: '{not json' }), deps)

    expect(answer.status).toBe(400)
    expect(answer.body.code).toBe('INVALID_BODY')
  })
})

describe('validatePasswordInput', () => {
  it('정책을 통과한 값만 password로 돌려준다', () => {
    expect(validatePasswordInput('good-pass-123')).toEqual({ password: 'good-pass-123' })
    expect(validatePasswordInput(123)).toHaveProperty('error')
    expect(validatePasswordInput('')).toHaveProperty('error')
  })
})
