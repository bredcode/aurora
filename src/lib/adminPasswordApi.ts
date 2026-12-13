/**
 * 관리자 전용 에이전트 비밀번호 지정 — Edge Function 호출 경계.
 *
 * 브라우저는 `auth.users`를 직접 수정하지 않는다(제약). 이 모듈은
 * `admin-update-password` 함수를 호출하고, 함수의 401/403/422/502 응답을
 * 화면이 읽을 수 있는 한 가지 모양으로 옮긴다. 함수가 아직 배포되지 않은
 * 환경에서는 연결 실패를 숨기지 않고 그대로 알린다(AGENTS.md §3).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

/** 테스트가 실제 클라이언트 없이 같은 경계를 검증할 수 있도록 좁힌 타입. */
export type FunctionsClient = Pick<SupabaseClient, 'functions'>

export interface AgentPasswordResult {
  ok: boolean
  code: string
  message: string
  targetId: string | null
}

const FUNCTION_NAME = 'admin-update-password'

function failure(code: string, message: string): AgentPasswordResult {
  return { ok: false, code, message, targetId: null }
}

/**
 * 에이전트 계정의 비밀번호를 새 값으로 지정한다.
 *
 * 성공은 함수가 200 + `{ ok: true, target: { id } }` 를 돌려준 경우에만 참이다.
 * 호출 자체가 실패했는데 성공으로 표시하지 않는다.
 */
export async function updateAgentPassword(
  client: FunctionsClient,
  input: { entityId: string; password: string },
): Promise<AgentPasswordResult> {
  const { data, error } = await client.functions.invoke(FUNCTION_NAME, {
    body: { entityId: input.entityId, password: input.password },
  })

  if (error) {
    const context = (error as { context?: Response }).context
    if (context && typeof context.json === 'function') {
      try {
        const body = (await context.json()) as { ok?: boolean; code?: unknown; message?: unknown }
        if (body && typeof body.code === 'string') {
          return failure(body.code, typeof body.message === 'string' ? body.message : '요청이 거절되었습니다.')
        }
      } catch {
        // 본문이 JSON이 아니면 아래의 상태 코드 기반 문구를 쓴다.
      }
    }
    const status = context?.status
    if (status === 401) return failure('UNAUTHENTICATED', '세션이 만료되었습니다. 다시 로그인해 주세요.')
    if (status === 403) return failure('FORBIDDEN', '관리자만 다른 계정의 비밀번호를 바꿀 수 있습니다.')
    if (status === 404) {
      return failure(
        'FUNCTION_NOT_DEPLOYED',
        '관리자 비밀번호 함수가 이 프로젝트에 배포되지 않았습니다. 배포 전에는 이 화면으로 바꿀 수 없습니다.',
      )
    }
    if (status === 422) return failure('VALIDATION_ERROR', '입력이 서버 정책을 통과하지 못했습니다.')
    return failure(
      'FUNCTION_UNAVAILABLE',
      `관리자 비밀번호 함수를 실행하지 못했습니다${status ? ` (HTTP ${status})` : ''}. 잠시 후 다시 시도하세요.`,
    )
  }

  const body = (data ?? {}) as { ok?: unknown; code?: unknown; message?: unknown; target?: { id?: unknown } }
  if (body.ok !== true) {
    return failure(
      typeof body.code === 'string' ? body.code : 'UNKNOWN',
      typeof body.message === 'string' ? body.message : '비밀번호를 바꾸지 못했습니다.',
    )
  }

  return {
    ok: true,
    code: 'OK',
    message: '비밀번호를 바꿨습니다.',
    targetId: typeof body.target?.id === 'string' ? body.target.id : null,
  }
}
