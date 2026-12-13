/**
 * Edge Function `admin-update-password` (Supabase, Deno).
 *
 * 브라우저는 이 함수를 호출할 때 자기 세션의 access token을 Authorization 헤더로
 * 보낸다. 함수는 그 토큰을 GoTrue로 검증해 호출자 auth 사용자 id를 얻고,
 * service_role로 DB RPC(`v1_admin_authorize_password_target`)를 호출해
 *   - 호출자가 role='admin' 인지,
 *   - 대상이 kind='agent' 인지(임의 user id 아님)
 * 를 서버에서 다시 확인한다. 그 뒤 service_role로 `auth.admin.updateUserById`를
 * 호출해 비밀번호를 바꾸고, 감사 이벤트를 남긴다.
 *
 * 배포(사람이 승인 후 실행):
 *   supabase functions deploy admin-update-password
 * 필요한 시크릿은 Supabase가 호스팅 함수에 기본 주입하는
 *   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 * 이며, service_role 키를 저장소·브라우저·PR 본문에 두지 않는다(AGENTS.md §1).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.47.10'
import { CORS_HEADERS, handleAdminPasswordRequest, type HandlerRequest } from './handler.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }

  if (!SUPABASE_URL || !ANON_KEY || !SERVICE_ROLE_KEY) {
    // 이름만 알려 주고 값은 절대 출력하지 않는다.
    console.error('admin-update-password: missing env (SUPABASE_URL/SUPABASE_ANON_KEY/SUPABASE_SERVICE_ROLE_KEY)')
    return jsonResponse(503, { ok: false, code: 'NOT_CONFIGURED', message: '서버 설정이 끝나지 않았습니다.' })
  }

  const anonClient = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } })
  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })

  const handlerRequest: HandlerRequest = {
    method: req.method,
    header: (name) => req.headers.get(name),
    json: () => req.json(),
  }

  const answer = await handleAdminPasswordRequest(handlerRequest, {
    verifyCaller: async (accessToken) => {
      const { data, error } = await anonClient.auth.getUser(accessToken)
      if (error || !data.user) return null
      return { id: data.user.id }
    },
    authorize: async (callerAuthUserId, entityId) => {
      const { data, error } = await serviceClient.rpc('v1_admin_authorize_password_target', {
        p_caller_auth_user_id: callerAuthUserId,
        p_target_entity_id: entityId,
      })
      if (error) throw new Error(error.message)
      if (typeof data !== 'string' || data.length === 0) throw new Error('TARGET_UNLINKED')
      return data
    },
    setPassword: async (targetAuthUserId, password) => {
      const { error } = await serviceClient.auth.admin.updateUserById(targetAuthUserId, { password })
      if (error) throw new Error(error.message)
    },
    record: async (callerAuthUserId, entityId, outcome) => {
      const { error } = await serviceClient.rpc('v1_record_entity_password_change', {
        p_caller_auth_user_id: callerAuthUserId,
        p_target_entity_id: entityId,
        p_outcome: outcome,
      })
      if (error) throw new Error(error.message)
    },
  })

  return jsonResponse(answer.status, answer.body)
})
