-- A16: 관리자(admin)가 에이전트 계정의 비밀번호를 지정할 수 있게 하는 서버 권한 경계
-- 요구사항(a5378ce5): 관리자 화면에서 (1) 본인 비밀번호 변경, (2) admin 역할만
--   에이전트 계정의 비밀번호를 골라 새 값으로 지정. 본인 변경은 Supabase Auth
--   `updateUser`(브라우저 세션)로 처리하므로 DB 변경이 없다. 관리자에 의한 타
--   계정 변경은 브라우저가 `auth.users`를 직접 만지지 않고 Edge Function
--   (`admin-update-password`)이 service_role로 수행한다(제약: 클라이언트에서
--   auth.users 직접 수정 금지).
--
-- 이 마이그레이션이 제공하는 것은 Edge Function이 신뢰할 수 있는 두 가지다.
--   1) 호출자가 정말 role='admin' 인지, 대상이 정말 kind='agent' 인지 서버에서
--      다시 판정하고 대상의 auth_user_id를 돌려준다. 요청 본문의 임의 user id를
--      신뢰하지 않는다(대상은 entity id로만 받고, auth_user_id는 서버가 찾는다).
--   2) 변경 성공·실패를 감사 이벤트로 남긴다. payload에는 결과·역할만 넣고
--      비밀번호·이메일·토큰은 넣지 않는다(MASTER_SPEC §4.6, AGENTS.md §1).
--
-- 권한: 두 함수 모두 public/anon/authenticated 에서 execute 를 회수하고
--   service_role 에만 준다. Edge Function이 아니라 브라우저(authenticated)가
--   직접 호출하면 함수 실행 권한 자체가 없어 실패한다. Edge Function은 호출자
--   JWT를 GoTrue로 검증해 얻은 uid를 p_caller_auth_user_id로 넘기며, 그 uid가
--   admin이 아니면 FORBIDDEN(42501)으로 거절한다. 즉 agent 세션이 Edge Function을
--   직접 호출해도 403 FORBIDDEN 이다.
--
-- 기존 로그인·권한 구조(v1_whoami, app_private.entities.role)는 바꾸지 않고 그
-- 위에 얹기만 한다. 테이블 grant·RLS·기존 RPC는 손대지 않는다.
--
-- 마이그레이션 번호: 2026-12-13 에 이미 a11(010000)·a12(020000)·a13(040000,
-- PR #41)·a14(050000, PR #42)·a15(060000, PR #44)가 쓰이고 있어 겹치지 않게
-- 070000 을 쓴다(AGENTS.md §2). 기존 마이그레이션 파일은 수정하지 않는다.

-- ---------------------------------------------------------------------------
-- 1. app_private.agent_password_target — 호출자·대상 판정을 한 곳에 모은다.
--    두 공개 함수가 같은 규칙을 쓰도록 헬퍼로 분리한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_password_target(
  p_caller_auth_user_id uuid,
  p_target_entity_id uuid
)
returns table (
  caller_entity_id uuid,
  target_entity_id uuid,
  target_auth_user_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_caller app_private.entities;
  v_target app_private.entities;
begin
  -- 1) 호출자: auth 사용자 id 로 연결된 엔티티만 인정한다. role/status 는 서버가
  --    다시 확인하며, 클라이언트가 보낸 역할 주장은 쓰지 않는다.
  if p_caller_auth_user_id is null then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  select e.* into v_caller
    from app_private.entities e
   where e.auth_user_id = p_caller_auth_user_id;

  if v_caller.id is null
     or v_caller.role <> 'admin'
     or v_caller.status <> 'active' then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  -- 2) 대상: 존재해야 하고, kind='agent' 여야 한다. 사람(admin/viewer) 계정은
  --    이 경로로 바꿀 수 없다 — 본인 비밀번호는 /settings 에서 본인이 바꾼다.
  if p_target_entity_id is null then
    raise exception 'TARGET_NOT_AGENT' using errcode = '22023';
  end if;

  select e.* into v_target
    from app_private.entities e
   where e.id = p_target_entity_id;

  if v_target.id is null or v_target.kind <> 'agent' then
    raise exception 'TARGET_NOT_AGENT' using errcode = '22023';
  end if;

  if v_target.status = 'archived' then
    raise exception 'TARGET_ARCHIVED' using errcode = '22023';
  end if;

  -- 3) Auth 사용자가 연결되지 않은 에이전트는 바꿀 비밀번호가 없다.
  if v_target.auth_user_id is null then
    raise exception 'TARGET_UNLINKED' using errcode = '22023';
  end if;

  caller_entity_id := v_caller.id;
  target_entity_id := v_target.id;
  target_auth_user_id := v_target.auth_user_id;
  return next;
end;
$$;

comment on function app_private.agent_password_target(uuid, uuid) is
  'A16: 관리자(role=admin) 호출자와 에이전트(kind=agent) 대상만 인정하고 대상 auth_user_id를 돌려준다. 그 외는 FORBIDDEN/TARGET_* 예외. service_role 전용.';

revoke all on function app_private.agent_password_target(uuid, uuid) from public;
revoke all on function app_private.agent_password_target(uuid, uuid) from anon;
revoke all on function app_private.agent_password_target(uuid, uuid) from authenticated;

-- ---------------------------------------------------------------------------
-- 2. public.v1_admin_authorize_password_target — Edge Function 이 호출하는
--    판정 진입점. 성공하면 대상 auth_user_id(uuid)를 돌려준다.
--    이 uuid 는 브라우저로 돌려주지 않는다(Edge Function 내부용).
-- ---------------------------------------------------------------------------
create or replace function public.v1_admin_authorize_password_target(
  p_caller_auth_user_id uuid,
  p_target_entity_id uuid
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.target_auth_user_id
    from app_private.agent_password_target(p_caller_auth_user_id, p_target_entity_id) t;
$$;

comment on function public.v1_admin_authorize_password_target(uuid, uuid) is
  'A16: 관리자 세션이 에이전트 계정 비밀번호를 바꿀 자격이 있는지 서버에서 판정한다. service_role(Edge Function) 전용.';

revoke all on function public.v1_admin_authorize_password_target(uuid, uuid) from public;
revoke all on function public.v1_admin_authorize_password_target(uuid, uuid) from anon;
revoke all on function public.v1_admin_authorize_password_target(uuid, uuid) from authenticated;
grant execute on function public.v1_admin_authorize_password_target(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. public.v1_record_entity_password_change — 변경 결과 감사 기록.
--    비밀번호가 바뀐 뒤(성공) 또는 시도가 실패한 뒤 호출한다. 기록 내용은
--    결과·경로·대상 종류뿐이며 비밀번호·이메일은 저장하지 않는다.
--    판정은 1번 헬퍼를 다시 사용하므로, 기록만 하려는 호출도 admin 이어야 한다.
-- ---------------------------------------------------------------------------
create or replace function public.v1_record_entity_password_change(
  p_caller_auth_user_id uuid,
  p_target_entity_id uuid,
  p_outcome text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target record;
  v_event_id uuid;
  v_outcome text := btrim(coalesce(p_outcome, ''));
begin
  if v_outcome not in ('success', 'failed') then
    raise exception 'VALIDATION_ERROR' using errcode = '22023';
  end if;

  select * into v_target
    from app_private.agent_password_target(p_caller_auth_user_id, p_target_entity_id);

  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, payload)
  values (
    v_target.caller_entity_id,
    'entity.password_change',
    'entity',
    v_target.target_entity_id,
    jsonb_build_object(
      'outcome', v_outcome,
      'via', 'admin-update-password',
      'actorRole', 'admin',
      'targetKind', 'agent'
    )
  )
  returning id into v_event_id;

  return v_event_id;
end;
$$;

comment on function public.v1_record_entity_password_change(uuid, uuid, text) is
  'A16: 관리자가 에이전트 비밀번호를 바꾼 결과를 감사 이벤트(entity.password_change)로 남긴다. 값 자체는 저장하지 않는다. service_role 전용.';

revoke all on function public.v1_record_entity_password_change(uuid, uuid, text) from public;
revoke all on function public.v1_record_entity_password_change(uuid, uuid, text) from anon;
revoke all on function public.v1_record_entity_password_change(uuid, uuid, text) from authenticated;
grant execute on function public.v1_record_entity_password_change(uuid, uuid, text) to service_role;
