-- A14: '최근 접속'의 하트비트 출처를 행 인증된 실행자 기준으로만 센다 (EXECUTE b1933c9b)
--
-- 배경: A11(20261213010000_a11_agent_last_seen.sql)은 하트비트 근거로
--   ① app_private.tasks.last_heartbeat_at(claimed_by = 실행자, heartbeat_count > 0)
--   ② events.event_type = 'task.heartbeat' (actor = 실행자)
-- 를 함께 썼다. 그런데 app_private.heartbeat_lease_impl 은 **관리자**가 다른 실행자가
-- 선점한 임대를 대신 연장하는 것을 허용하고(20261211180000_p2_lease_idempotency.sql:665-810),
-- 그때 claimed_by 는 실행자로 남은 채 last_heartbeat_at·heartbeat_count 만 갱신된다.
-- 그래서 ①은 관리자가 대신 보낸 하트비트를 그 실행자의 접속으로 귀속시키는 문제가 있었다
-- (Codex P2 "Attribute heartbeats to their authenticated actor", PR #39 재리뷰 2026-12-12T18:58Z,
--  뮤즈 R1 지적 1의 남은 부분). 행만 봐서는 누가 하트비트를 보냈는지 구분할 수 없다.
--
-- 고친 방법: 하트비트 출처를 **행 인증된 감사 이벤트**(actor_entity_id = 실행자,
-- event_type = 'task.heartbeat')만으로 센다. v1_heartbeat_lease 는 실제 연장 때마다 이 이벤트를
-- 같은 트랜잭션에 남기므로(20261211180000_p2_lease_idempotency.sql:812-826) 진짜 하트비트는 모두
-- 남고, 관리자가 대신 연장한 하트비트는 actor 가 관리자라 제외된다. 선점 초기값은 이벤트가 없어
-- 애초에 들어오지 않는다. tasks.last_heartbeat_at 은 더 이상 접속 근거로 쓰지 않는다(화면 표시는
-- 계속 lastHeartbeatAt 필드로 따로 보여 준다).
--
-- 대가: 하트비트 이벤트가 보존 정책(P7 retention)으로 지워지면 그 실행자의 하트비트 기록도
-- 최근 접속에서 사라진다. 추정으로 채우지 않는다는 원칙(AGENTS.md §3)에 따라 이 선택을 택했고,
-- 이벤트 보존 기간이 짧아 문제가 되면 하트비트 작성자 컬럼을 추가하는 후속 변경이 필요하다.
--
-- 기존 마이그레이션 파일은 수정하지 않고, 이 파일에서 함수만 교체한다. 호스팅 DB에는 적용하지
-- 않는다(적용은 머지 후 별도 운영 절차).

create or replace function app_private.agent_last_seen(p_agent_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_heartbeat timestamptz;
  v_event timestamptz;
  v_login timestamptz;
  v_at timestamptz;
  v_source text;
begin
  if p_agent_id is null then
    return jsonb_build_object('at', null, 'source', null);
  end if;

  -- heartbeat — 실행자 본인이 인증된 요청으로 남긴 task.heartbeat 이벤트만.
  --   * actor 기준이라 관리자가 대신 연장한 하트비트(actor = 관리자)는 제외된다.
  --   * 선점 직후의 last_heartbeat_at 초기값은 이벤트가 없으므로 들어오지 않는다.
  select max(e.created_at)
    into v_heartbeat
    from app_private.events e
   where e.actor_entity_id = p_agent_id
     and e.event_type = 'task.heartbeat';

  -- login — 실행자 본인이 자기 바인딩의 가용 상태를 관측한 기록만(A11과 같은 정의).
  select max(e.created_at)
    into v_login
    from app_private.events e
    join app_private.entities b on b.id = e.target_id
   where e.actor_entity_id = p_agent_id
     and e.event_type = 'binding.availability_observed'
     and e.target_type = 'entity'
     and b.kind = 'binding'
     and b.agent_id = p_agent_id;

  -- event — 위 둘을 뺀 실행자 본인의 감사 이벤트
  select max(e.created_at)
    into v_event
    from app_private.events e
   where e.actor_entity_id = p_agent_id
     and e.event_type not in ('task.heartbeat', 'binding.availability_observed');

  -- 같은 시각이면 더 구체적인 증거를 먼저 쓴다: heartbeat > login > event.
  if v_heartbeat is not null then
    v_at := v_heartbeat;
    v_source := 'heartbeat';
  end if;

  if v_login is not null and (v_at is null or v_login > v_at) then
    v_at := v_login;
    v_source := 'login';
  end if;

  if v_event is not null and (v_at is null or v_event > v_at) then
    v_at := v_event;
    v_source := 'event';
  end if;

  return jsonb_build_object('at', v_at, 'source', v_source);
end;
$$;

comment on function app_private.agent_last_seen(uuid) is
  '최근 접속 기록 = max(실행자 본인의 task.heartbeat 이벤트, 실행자 본인의 바인딩 접촉 이벤트, 그 밖의 실행자 이벤트). 행(tasks) 기준 하트비트는 관리자 대리 연장과 구분할 수 없어 쓰지 않는다. 없으면 null.';

revoke all on function app_private.agent_last_seen(uuid) from public;
revoke all on function app_private.agent_last_seen(uuid) from anon;
revoke all on function app_private.agent_last_seen(uuid) from authenticated;
