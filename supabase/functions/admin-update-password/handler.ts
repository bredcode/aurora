/**
 * `admin-update-password` — 관리자(admin)가 에이전트 계정의 비밀번호를 지정한다.
 *
 * 이 파일은 Deno/네트워크에 의존하지 않는 순수 로직이다. `index.ts`가 실제
 * Supabase 클라이언트를 주입하고, `tests/unit/passwordAdmin.test.ts`가 같은
 * 로직을 목(mock)으로 검증한다(UNIT/MOCK, REAL-APP 아님).
 *
 * 지키는 것:
 * - 호출자는 Authorization 헤더의 JWT로만 확인한다. 본문의 사용자 id·역할은 믿지 않는다.
 * - 대상은 entity id로만 받고, 대상 auth_user_id는 서버 RPC가 찾는다(임의 user id 신뢰 금지).
 * - 비밀번호는 응답·로그·감사 payload 어디에도 남기지 않는다.
 * - 권한이 없으면 403 FORBIDDEN, 브라우저(authenticated)가 아니라 service_role만
 *   RPC를 실행할 수 있으므로 agent 세션의 직접 호출은 항상 403이다.
 */

/** 화면 입력 검증과 같은 규칙. Supabase Auth 의 최소 길이(6)보다 엄격하게 8자를 쓴다. */
export const MIN_PASSWORD_LENGTH = 8
/** bcrypt 입력 상한(72바이트). 넘으면 Auth가 조용히 자르므로 먼저 거절한다. */
export const MAX_PASSWORD_LENGTH = 72

export interface HandlerRequest {
  method: string
  header(name: string): string | null
  json(): Promise<unknown>
}

export interface HandlerResponse {
  status: number
  body: Record<string, unknown>
}

export interface PasswordChangeDeps {
  /** GoTrue로 JWT를 검증하고 호출자 auth 사용자 id를 돌려준다. 무효면 null. */
  verifyCaller(accessToken: string): Promise<{ id: string } | null>
  /** 서버 RPC. admin이 아니면 FORBIDDEN, 대상이 에이전트가 아니면 TARGET_* 예외를 던진다. */
  authorize(callerAuthUserId: string, entityId: string): Promise<string>
  /** service_role로 대상 계정의 비밀번호를 바꾼다. */
  setPassword(targetAuthUserId: string, password: string): Promise<void>
  /**
   * 감사 기록. 실패해도 비밀번호 변경 결과를 되돌리지 않는다(호출자가 best-effort로 다룬다).
   * 다만 실패를 조용히 삼키지 않는다 — 서버 로그와 응답(`audit: 'failed'`)에 남긴다.
   */
  record(callerAuthUserId: string, entityId: string, outcome: 'success' | 'failed'): Promise<void>
  /** 서버 로그. 기본값은 `console.error`. 테스트가 기록을 검사할 수 있게 주입할 수 있다. */
  log?(message: string): void
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(status: number, code: string, message: string): HandlerResponse {
  return { status, body: { ok: false, code, message } }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return 'UNKNOWN'
}

/** 대상이 에이전트가 아니거나 연결된 Auth 계정이 없을 때의 코드. */
const TARGET_CODES = ['TARGET_NOT_AGENT', 'TARGET_ARCHIVED', 'TARGET_UNLINKED'] as const

export function validatePasswordInput(value: unknown): { password: string } | { error: string } {
  if (typeof value !== 'string') return { error: '새 비밀번호를 입력해 주세요.' }
  if (value.length < MIN_PASSWORD_LENGTH) {
    return { error: `새 비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.` }
  }
  if (new TextEncoder().encode(value).length > MAX_PASSWORD_LENGTH) {
    return { error: `새 비밀번호는 ${MAX_PASSWORD_LENGTH}바이트를 넘을 수 없습니다.` }
  }
  if (value.trim() !== value) return { error: '비밀번호 앞뒤에 공백을 넣지 마세요.' }
  return { password: value }
}

/**
 * 한 번의 비밀번호 지정 요청을 처리한다.
 *
 * 응답 상태:
 * - 200 성공 · 400 잘못된 본문 · 401 로그인 필요 · 403 관리자 아님
 * - 405 POST 아님 · 422 정책 위반(비밀번호·대상) · 502 Auth 변경 실패
 *
 * 감사 기록은 200·502 모두 `audit` 필드로 결과를 알린다. 기록이 실패하면
 * `audit: 'failed'` 와 경고 문구를 함께 돌려주고 서버 로그에 남긴다 — 비밀번호는
 * 이미 바뀌었으므로 성공을 실패로 뒤집지는 않지만, 감사 공백을 숨기지도 않는다.
 */

/** 감사 기록 결과. `failed` 는 기록이 남지 않았다는 뜻이며 응답에 그대로 실린다. */
export type AuditStatus = 'recorded' | 'failed'

async function recordAudit(
  deps: PasswordChangeDeps,
  callerAuthUserId: string,
  entityId: string,
  outcome: 'success' | 'failed',
): Promise<AuditStatus> {
  try {
    await deps.record(callerAuthUserId, entityId, outcome)
    return 'recorded'
  } catch (error) {
    const log = deps.log ?? ((message: string) => console.error(message))
    log(`admin-update-password: 감사 기록 실패 (outcome=${outcome}) — ${messageOf(error)}`)
    return 'failed'
  }
}
export async function handleAdminPasswordRequest(
  request: HandlerRequest,
  deps: PasswordChangeDeps,
): Promise<HandlerResponse> {
  if (request.method !== 'POST') {
    return fail(405, 'METHOD_NOT_ALLOWED', 'POST만 허용합니다.')
  }

  const header = request.header('authorization') ?? request.header('Authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match) {
    return fail(401, 'UNAUTHENTICATED', '로그인 세션이 필요합니다.')
  }

  let caller: { id: string } | null
  try {
    caller = await deps.verifyCaller(match[1].trim())
  } catch {
    caller = null
  }
  if (!caller) {
    return fail(401, 'UNAUTHENTICATED', '세션을 확인할 수 없습니다. 다시 로그인해 주세요.')
  }

  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return fail(400, 'INVALID_BODY', '요청 본문이 JSON이 아닙니다.')
  }

  const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const entityId = typeof body.entityId === 'string' ? body.entityId.trim() : ''
  if (!UUID_PATTERN.test(entityId)) {
    return fail(400, 'INVALID_BODY', '대상 에이전트 id가 올바르지 않습니다.')
  }

  const validated = validatePasswordInput(body.password)
  if ('error' in validated) {
    return fail(422, 'VALIDATION_ERROR', validated.error)
  }

  let targetAuthUserId: string
  try {
    targetAuthUserId = await deps.authorize(caller.id, entityId)
  } catch (error) {
    const message = messageOf(error)
    if (message.includes('FORBIDDEN')) {
      return fail(403, 'FORBIDDEN', '관리자만 다른 계정의 비밀번호를 바꿀 수 있습니다.')
    }
    const targetCode = TARGET_CODES.find((code) => message.includes(code))
    if (targetCode) {
      return fail(422, targetCode, '이 계정의 비밀번호는 이 화면에서 바꿀 수 없습니다.')
    }
    return fail(500, 'AUTHORIZE_FAILED', '권한을 확인하지 못했습니다. 잠시 후 다시 시도하세요.')
  }

  try {
    await deps.setPassword(targetAuthUserId, validated.password)
  } catch {
    const audit = await recordAudit(deps, caller.id, entityId, 'failed')
    return {
      status: 502,
      body: {
        ...fail(502, 'PASSWORD_UPDATE_FAILED', '비밀번호를 바꾸지 못했습니다. 서버 로그를 확인하세요.').body,
        audit,
      },
    }
  }

  const audit = await recordAudit(deps, caller.id, entityId, 'success')

  return {
    status: 200,
    body: {
      ok: true,
      target: { id: entityId },
      changedAt: new Date().toISOString(),
      audit,
      ...(audit === 'failed'
        ? {
            warning:
              '비밀번호는 바뀌었지만 감사 기록을 남기지 못했습니다. 관리자에게 알려 확인해 주세요.',
          }
        : {}),
    },
  }
}

/** 브라우저가 읽을 수 있는 응답 헤더. 비밀번호·토큰은 어디에도 싣지 않는다. */
export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
