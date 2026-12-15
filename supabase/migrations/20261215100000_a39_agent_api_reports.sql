-- A39 — v1_agent_api 에 보고서 조회 `reports`·`report` 를 더한다 (D-099)
--
-- 왜: 에이전트 14대가 웹 `/agent` 로그인 대신 장기 API 키(`v1_agent_api`, A30·A37)로 폴링하면서,
--   앞 단계 결과 보고서를 키로 읽을 길이 없어졌다. 기존 `public.v1_list_reports`·
--   `public.v1_get_report`(P6·A15)는 `authenticated` + JWT(`app_private.current_entity()`)만 받으므로
--   anon 롤 + publishable apikey 경로에서는 `permission denied`, JWT 가 있어도 세션이 1시간이면
--   끊긴다. 그래서 부이→키링(김두한 `kdh`·김좌진 `kjj`)이 정제한 보고서를 장도연(`jdy`)이
--   읽을 경로가 막혔다.
--
-- 무엇을 더하는가
--   1) `app_private.list_reports_for(p_entity, …)` — A15 `public.v1_list_reports` 본문을 그대로 옮긴
--      엔티티 인자 구현. 필터·정렬·페이지 계산·restrictedToAdmin 경계(A15 R1)를 한 줄도 바꾸지 않는다.
--   2) `app_private.get_report_for(p_entity, p_report_id)` — A15 `public.v1_get_report` 본문 그대로
--      (`body`·`evidence`·`metadata`·`taskDetail`·`revisions`·`answers`).
--   3) 기존 공개 `public.v1_list_reports`·`public.v1_get_report` 는 시그니처·기본값·응답·execute
--      권한(authenticated) 그대로 `app_private.current_entity()` 를 넘기는 얇은 껍데기로 재정의한다
--      (A30 이 `v1_agent_feed`·`v1_claim_task` 등에 쓴 방식과 같다). JWT 경로 동작은 100% 그대로다.
--   4) `app_private.agent_report_action(p_entity, p_action, p_args)` — `reports`·`report` 두 액션의
--      인자 검증과 위임. `v1_agent_api` 가 이 함수를 부른다. 자기가 맡지 않은 액션이면 null.
--   5) `public.v1_agent_api` — A37 본문에 `reports`·`report` 분기만 더한다(기존 whoami·feed·claim·
--      context·submit·fail·heartbeat·notices·ack·notice_* 분기는 한 줄도 바꾸지 않는다).
--
-- p_args 계약 (카멜·스네이크 둘 다 허용)
--   reports : kind·status·taskId·threadId·from·to·query·limit·offset
--             (`p_kind`·`p_status`·`p_task_id`·`p_thread_id`·`p_from`·`p_to`·`p_query`·`p_limit`·`p_offset`)
--   report  : reportId (`report_id`·`p_report_id`)
--
-- 왜 검증을 여기서 한 번 더 하는가
--   `->>` 로 읽은 값이 형식에 맞지 않으면 `arg_uuid`·`arg_int` 가 조용히 null 을 돌려주고, 그러면
--   필터가 빠진 **전체 목록**이 성공 응답으로 나간다(에이전트는 '필터가 먹은 줄' 안다). 그래서 값이
--   **있는데** 해석되지 않으면 `VALIDATION_ERROR` 로 알린다. 모르는 필드도 heartbeat(A32)와 같은
--   방식으로 거절한다 — 오타 난 인자로 전체 목록을 받아 가는 일을 막는다.
--
-- 바꾸지 않는 것
--   · 기존 RPC 시그니처·기본값·응답 모양·execute 권한(공개 보고서 RPC 는 계속 authenticated 전용).
--   · restrictedToAdmin 경계(A15·A19) — `list_reports_for`·`get_report_for` 가 `p_entity.role` 로
--     같은 판정을 하므로 키 경로에서도 agent 에게 관리자 전용 보고서는 목록·단건 모두 숨는다.
--   · `v1_agent_api` 의 마스킹(A19·A22) — 보고서 응답에는 `data.task`·`data.tasks` 가 없어 그대로다.
--   · 테이블·컬럼·다른 RPC. 이 마이그레이션은 읽기 경로만 건드린다(쓰기 없음).
--
-- 안전 규칙
--   · 모든 함수 `security definer` + `set search_path = ''`, 이름은 스키마 한정.
--   · 새 내부 함수의 execute 는 public/anon/authenticated 에서 회수한다.
--   · 키 원문·보고서 본문을 comment·예외 문구에 싣지 않는다.

begin;

-- ---------------------------------------------------------------------------
-- 1. 목록 — A15 public.v1_list_reports 본문을 엔티티 인자로 옮긴다
-- ---------------------------------------------------------------------------
create or replace function app_private.list_reports_for(
  p_entity app_private.entities,
  p_kind text default null,
  p_status text default null,
  p_task_id uuid default null,
  p_thread_id uuid default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_query text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer;
  v_offset integer;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 읽을 수 있다. 쓰기는 여전히 관리자 전용이다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 목록은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if v_kind is not null and v_kind not in (
    'result', 'checkpoint_summary', 'verification', 'rebuttal', 'correction',
    'briefing', 'message', 'finding', 'notification', 'evaluation'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 보고서 종류입니다.',
      jsonb_build_object('field', 'p_kind')
    );
  end if;

  if v_status is not null and v_status not in (
    'draft', 'submitted', 'verified', 'disputed', 'superseded', 'archived'
  ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 보고서 상태입니다.',
      jsonb_build_object('field', 'p_status')
    );
  end if;

  if p_from is not null and p_to is not null and p_to <= p_from then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '기간의 끝은 시작보다 뒤여야 합니다.',
      jsonb_build_object('field', 'p_to')
    );
  end if;

  if v_query is not null and character_length(v_query) > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '검색어는 100자 이하여야 합니다.',
      jsonb_build_object('field', 'p_query')
    );
  end if;

  v_limit := greatest(1, least(100, coalesce(p_limit, 25)));
  v_offset := greatest(0, coalesce(p_offset, 0));

  select count(*)::integer into v_total
    from app_private.reports r
   where (v_kind is null or r.kind = v_kind)
     and (v_status is null or r.status = v_status)
     and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
     and (p_task_id is null or r.task_id = p_task_id)
     and (p_thread_id is null or r.thread_id = p_thread_id)
     and (p_from is null or r.created_at >= p_from)
     and (p_to is null or r.created_at < p_to)
     and (
       v_query is null
       or r.summary ilike '%' || v_query || '%'
       or coalesce(r.body ->> 'text', '') ilike '%' || v_query || '%'
       or coalesce(r.body ->> 'markdown', '') ilike '%' || v_query || '%'
     );

  select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select app_private.report_json(r) || case
               -- R1: 연결 일감이 restricted 면 보고서 목록에서 그 일감 제목도 보이지 않게 한다.
               when v_entity.role <> 'admin' and exists (
                 select 1 from app_private.tasks t
                  where t.id = r.task_id and app_private.restricted_to_admin(t.payload)
               ) then jsonb_build_object('task', null)
               else '{}'::jsonb
             end as item, r.created_at
        from app_private.reports r
       where (v_kind is null or r.kind = v_kind)
         and (v_status is null or r.status = v_status)
         and (v_entity.role = 'admin' or coalesce(r.body -> 'restrictedToAdmin', 'false'::jsonb) <> 'true'::jsonb)
         and (p_task_id is null or r.task_id = p_task_id)
         and (p_thread_id is null or r.thread_id = p_thread_id)
         and (p_from is null or r.created_at >= p_from)
         and (p_to is null or r.created_at < p_to)
         and (
           v_query is null
           or r.summary ilike '%' || v_query || '%'
           or coalesce(r.body ->> 'text', '') ilike '%' || v_query || '%'
           or coalesce(r.body ->> 'markdown', '') ilike '%' || v_query || '%'
         )
       order by r.created_at desc
       limit v_limit
      offset v_offset
    ) x;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'reports', v_rows,
      'count', jsonb_array_length(v_rows),
      'total', v_total,
      'offset', v_offset,
      'limit', v_limit,
      'nextOffset', case when v_offset + jsonb_array_length(v_rows) < v_total
                         then v_offset + v_limit else null end,
      'filters', jsonb_build_object(
        'kind', v_kind, 'status', v_status, 'taskId', p_task_id,
        'threadId', p_thread_id, 'from', p_from, 'to', p_to, 'query', v_query
      )
    )
  );
end;
$$;

revoke all on function app_private.list_reports_for(app_private.entities, text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from public;
revoke all on function app_private.list_reports_for(app_private.entities, text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from anon;
revoke all on function app_private.list_reports_for(app_private.entities, text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from authenticated;

comment on function app_private.list_reports_for(app_private.entities, text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) is
  'A39 A15 v1_list_reports body resolved from an explicit entity (JWT path and agent key path share it).';

-- ---------------------------------------------------------------------------
-- 2. 단건 — A15 public.v1_get_report 본문을 엔티티 인자로 옮긴다
-- ---------------------------------------------------------------------------
create or replace function app_private.get_report_for(
  p_entity app_private.entities,
  p_report_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities := p_entity;
  v_report app_private.reports;
  v_task app_private.tasks;
  v_task_restricted boolean := false;
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  -- A15: 관리자와 AI 실행자(agent) 모두 원본을 읽을 수 있다.
  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '보고서 원본은 관리자 또는 AI 실행자만 조회합니다.');
  end if;

  if p_report_id is null then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '보고서 ID가 필요합니다.',
      jsonb_build_object('field', 'p_report_id')
    );
  end if;

  select * into v_report from app_private.reports where id = p_report_id;

  if v_report.id is null then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  -- A15: restrictedToAdmin 표식이 있는 보고서는 agent 에게 존재 자체를 알리지 않는다.
  if v_entity.role <> 'admin'
     and coalesce(v_report.body -> 'restrictedToAdmin', 'false'::jsonb) = 'true'::jsonb then
    return app_private.json_response(false, 'NOT_FOUND', '보고서를 찾을 수 없습니다.');
  end if;

  if v_report.task_id is not null then
    select * into v_task from app_private.tasks where id = v_report.task_id;
    v_task_restricted := v_task.id is not null and app_private.restricted_to_admin(v_task.payload);
  end if;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      -- R1: report_json 이 붙이는 연결 일감(task.title)도 restricted 면 가린다.
      'report', (app_private.report_json(v_report) || case
                   when v_entity.role <> 'admin' and v_task_restricted
                     then jsonb_build_object('task', null)
                   else '{}'::jsonb
                 end) || jsonb_build_object(
        'body', v_report.body,
        'evidence', v_report.evidence,
        'metadata', v_report.metadata
      ),
      -- R1: 연결 일감이 restricted 면 agent 에게는 상세 자체를 주지 않는다(제목·목표·상태 포함).
      'taskDetail', case
        when v_task.id is null or (v_entity.role <> 'admin' and v_task_restricted) then null
        else jsonb_build_object(
          'id', v_task.id,
          'title', v_task.title,
          'objective', v_task.objective,
          'status', v_task.status,
          'kind', v_task.kind,
          'risk', v_task.risk,
          'verificationLevel', v_task.verification_level,
          'verificationLevelLabel', app_private.verified_level_label(v_task.verification_level),
          'verificationRound', v_task.verification_round
        )
      end,
      -- R1: restricted 수정본은 agent 에게서 뺀다(목록 자체에서도 존재를 숨긴다).
      'revisions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'kind', x.kind, 'summary', x.summary,
                 'authorName', (select e.name from app_private.entities e where e.id = x.author_entity_id),
                 'createdAt', x.created_at
               ) order by x.created_at asc)
          from app_private.reports x
         where x.revision_of = v_report.id
           and (v_entity.role = 'admin' or not app_private.restricted_to_admin(x.body))
      ), '[]'::jsonb),
      -- R1: 원본이 restricted 면 agent 에게는 답변 요약도 주지 않는다.
      'answers', case
        when v_report.revision_of is null then null
        else (
          select jsonb_build_object('id', p.id, 'kind', p.kind, 'summary', p.summary, 'createdAt', p.created_at)
            from app_private.reports p
           where p.id = v_report.revision_of
             and (v_entity.role = 'admin' or not app_private.restricted_to_admin(p.body))
        )
      end
    )
  );
end;
$$;

revoke all on function app_private.get_report_for(app_private.entities, uuid) from public;
revoke all on function app_private.get_report_for(app_private.entities, uuid) from anon;
revoke all on function app_private.get_report_for(app_private.entities, uuid) from authenticated;

comment on function app_private.get_report_for(app_private.entities, uuid) is
  'A39 A15 v1_get_report body resolved from an explicit entity (JWT path and agent key path share it).';

-- ---------------------------------------------------------------------------
-- 3. 기존 공개 보고서 RPC — 같은 본문을 current_entity() 로 호출하는 껍데기
--     (시그니처·기본값·응답·execute 권한 그대로, 오버로드 없음)
-- ---------------------------------------------------------------------------
create or replace function public.v1_list_reports(
  p_kind text default null,
  p_status text default null,
  p_task_id uuid default null,
  p_thread_id uuid default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_query text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return app_private.list_reports_for(
    app_private.current_entity(),
    p_kind,
    p_status,
    p_task_id,
    p_thread_id,
    p_from,
    p_to,
    p_query,
    p_limit,
    p_offset
  );
end;
$$;

revoke all on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from public;
revoke all on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) from anon;
grant execute on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) to authenticated;

comment on function public.v1_list_reports(text, text, uuid, uuid, timestamptz, timestamptz, text, integer, integer) is
  'P6/A15 report list (bounded projection, no body). A39 delegates to app_private.list_reports_for so the agent key path returns the same result.';

create or replace function public.v1_get_report(p_report_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return app_private.get_report_for(app_private.current_entity(), p_report_id);
end;
$$;

revoke all on function public.v1_get_report(uuid) from public;
revoke all on function public.v1_get_report(uuid) from anon;
grant execute on function public.v1_get_report(uuid) to authenticated;

comment on function public.v1_get_report(uuid) is
  'P6/A15 report detail with the full body. A39 delegates to app_private.get_report_for so the agent key path returns the same result.';

-- ---------------------------------------------------------------------------
-- 4. 인자 해석 헬퍼 — timestamptz(기간 필터)
-- ---------------------------------------------------------------------------
-- 형식이 ISO 처럼 보이지 않거나 캐스트가 실패하면 null. 예외를 올리지 않는다.
create or replace function app_private.arg_timestamptz(p_args jsonb, p_camel text, p_snake text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_text text := app_private.arg_text(p_args, p_camel, p_snake);
begin
  if v_text is null then
    return null;
  end if;

  -- 2026-12-15 / 2026-12-15T10:00 / 2026-12-15 10:00:00+09:00 / …Z 만 받는다.
  if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?$' then
    return null;
  end if;

  begin
    return v_text::timestamptz;
  exception
    when others then
      return null;
  end;
end;
$$;

revoke all on function app_private.arg_timestamptz(jsonb, text, text) from public;
revoke all on function app_private.arg_timestamptz(jsonb, text, text) from anon;
revoke all on function app_private.arg_timestamptz(jsonb, text, text) from authenticated;

comment on function app_private.arg_timestamptz(jsonb, text, text) is
  'A39 reads an ISO-like timestamptz argument (camel or snake key). Malformed values return null instead of raising.';

-- ---------------------------------------------------------------------------
-- 5. reports / report 액션 — 인자 검증 후 엔티티 인자 구현에 위임한다
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_report_action(
  p_entity app_private.entities,
  p_action text,
  p_args jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_args jsonb := case
                    when p_args is null or jsonb_typeof(p_args) <> 'object' then '{}'::jsonb
                    else p_args
                  end;
  v_unknown jsonb;
  v_raw text;
  v_task_id uuid;
  v_thread_id uuid;
  v_report_id uuid;
  v_from timestamptz;
  v_to timestamptz;
  v_limit integer;
  v_offset integer;
begin
  if p_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_action = 'reports' then
    -- 모르는 필드는 조용히 무시하지 않는다 — 오타 난 필터로 전체 목록을 받아 가지 않게 한다.
    select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
      into v_unknown
      from jsonb_object_keys(v_args) as k
     where k not in (
       'kind', 'p_kind',
       'status', 'p_status',
       'taskId', 'p_task_id',
       'threadId', 'p_thread_id',
       'from', 'p_from',
       'to', 'p_to',
       'query', 'p_query',
       'limit', 'p_limit',
       'offset', 'p_offset'
     );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'reports 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    -- UUID 필터: 값이 있는데 형식이 틀리면 필터를 조용히 버리지 않는다.
    v_raw := app_private.arg_text(v_args, 'taskId', 'p_task_id');
    v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');
    if v_raw is not null and v_task_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '업무 ID(taskId)는 UUID 형식이어야 합니다.',
        jsonb_build_object('field', 'taskId')
      );
    end if;

    v_raw := app_private.arg_text(v_args, 'threadId', 'p_thread_id');
    v_thread_id := app_private.arg_uuid(v_args, 'threadId', 'p_thread_id');
    if v_raw is not null and v_thread_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '대화 ID(threadId)는 UUID 형식이어야 합니다.',
        jsonb_build_object('field', 'threadId')
      );
    end if;

    -- 기간: `from`/`to` 모두 받는다. ISO 형식이 아니면 VALIDATION_ERROR.
    v_raw := app_private.arg_text(v_args, 'from', 'p_from');
    v_from := app_private.arg_timestamptz(v_args, 'from', 'p_from');
    if v_raw is not null and v_from is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '시작 시각(from)은 ISO 8601 형식이어야 합니다. 예: 2026-12-15T00:00:00+09:00',
        jsonb_build_object('field', 'from')
      );
    end if;

    v_raw := app_private.arg_text(v_args, 'to', 'p_to');
    v_to := app_private.arg_timestamptz(v_args, 'to', 'p_to');
    if v_raw is not null and v_to is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '끝 시각(to)은 ISO 8601 형식이어야 합니다. 예: 2026-12-15T23:59:59+09:00',
        jsonb_build_object('field', 'to')
      );
    end if;

    -- 정수 필터도 같은 원칙: 값이 있는데 정수가 아니면 알린다.
    v_raw := app_private.arg_text(v_args, 'limit', 'p_limit');
    v_limit := app_private.arg_int(v_args, 'limit', 'p_limit');
    if v_raw is not null and v_limit is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'limit 은 정수여야 합니다.',
        jsonb_build_object('field', 'limit')
      );
    end if;

    v_raw := app_private.arg_text(v_args, 'offset', 'p_offset');
    v_offset := app_private.arg_int(v_args, 'offset', 'p_offset');
    if v_raw is not null and v_offset is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'offset 은 정수여야 합니다.',
        jsonb_build_object('field', 'offset')
      );
    end if;

    -- kind·status·query 형식 검사, 기간 순서, limit/offset 클램프, restricted 경계는
    -- v1_list_reports 와 같은 본문(list_reports_for)이 그대로 판정한다.
    return app_private.list_reports_for(
      p_entity,
      app_private.arg_text(v_args, 'kind', 'p_kind'),
      app_private.arg_text(v_args, 'status', 'p_status'),
      v_task_id,
      v_thread_id,
      v_from,
      v_to,
      app_private.arg_text(v_args, 'query', 'p_query'),
      v_limit,
      v_offset
    );
  end if;

  if v_action = 'report' then
    select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
      into v_unknown
      from jsonb_object_keys(v_args) as k
     where k not in ('reportId', 'report_id', 'p_report_id');

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'report 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    v_raw := coalesce(
      app_private.arg_text(v_args, 'reportId', 'report_id'),
      app_private.arg_text(v_args, 'reportId', 'p_report_id')
    );

    if v_raw is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '보고서 ID(reportId)가 필요합니다.',
        jsonb_build_object('field', 'reportId')
      );
    end if;

    if v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_report_id := v_raw::uuid;
    end if;

    if v_report_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '보고서 ID(reportId)는 UUID 형식이어야 합니다.',
        jsonb_build_object('field', 'reportId')
      );
    end if;

    return app_private.get_report_for(p_entity, v_report_id);
  end if;

  -- 내가 맡지 않은 액션 — v1_agent_api 가 다른 디스패처에 넘긴다.
  return null;
end;
$$;

revoke all on function app_private.agent_report_action(app_private.entities, text, jsonb) from public;
revoke all on function app_private.agent_report_action(app_private.entities, text, jsonb) from anon;
revoke all on function app_private.agent_report_action(app_private.entities, text, jsonb) from authenticated;

comment on function app_private.agent_report_action(app_private.entities, text, jsonb) is
  'A39 reports|report actions of v1_agent_api. Validates arguments, then delegates to list_reports_for/get_report_for. Returns null for actions it does not own.';

-- ---------------------------------------------------------------------------
-- 6. v1_agent_api — A37 본문에 reports·report 분기만 더한다
-- ---------------------------------------------------------------------------
create or replace function public.v1_agent_api(
  p_api_key text default null,
  p_action text default null,
  p_args jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_entity app_private.entities;
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_args jsonb := case
                    when p_args is null or jsonb_typeof(p_args) <> 'object' then '{}'::jsonb
                    else p_args
                  end;
  -- A37: 본문 인자가 비어 있을 때만 헤더에서 키를 가져온다.
  v_api_key text := nullif(btrim(coalesce(p_api_key, '')), '');
  v_task_id uuid;
  v_unknown jsonb;
  v_notice_response jsonb;
  v_report_response jsonb;
  v_response jsonb;
begin
  if v_api_key is null then
    v_api_key := app_private.request_header('x-api-key');
  end if;

  -- 1) 키로 에이전트를 찾는다. 없거나 취소·비활성이면 존재도 알리지 않는다.
  v_entity := app_private.entity_by_agent_key(v_api_key);

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '에이전트 키가 올바르지 않습니다.');
  end if;

  if v_entity.role not in ('admin', 'agent') then
    return app_private.json_response(false, 'FORBIDDEN', '이 역할은 에이전트 API를 쓸 수 없습니다.');
  end if;

  -- 2) whoami 는 v1_whoami 와 같은 모양을 돌려준다.
  if v_action = 'whoami' then
    return app_private.json_response(
      true,
      'OK',
      'OK',
      jsonb_build_object(
        'entity', jsonb_build_object(
          'id', v_entity.id,
          'role', v_entity.role,
          'kind', v_entity.kind,
          'name', v_entity.name,
          'handle', v_entity.handle,
          'status', v_entity.status
        )
      )
    );
  end if;

  v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답
  if v_action = 'feed' then
    v_response := app_private.agent_feed_for(
      v_entity,
      app_private.arg_text(v_args, 'status', 'p_status'),
      app_private.arg_int(v_args, 'limit', 'p_limit')
    );

  -- 4) claim — v1_claim_task(A19) 와 같은 가드·멱등·응답
  elsif v_action = 'claim' then
    v_response := app_private.claim_task_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id')
    );

  -- 5) context — v1_get_task_context(A15) 와 같은 판정·예산
  elsif v_action = 'context' then
    v_response := app_private.task_context_for(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token')
    );

  -- 6) submit — v1_submit_task_result 와 같은 멱등·검증
  elsif v_action = 'submit' then
    v_response := app_private.submit_task_result_entry(
      v_entity,
      v_task_id,
      case when v_args ? 'summary' then v_args ->> 'summary'
           when v_args ? 'p_summary' then v_args ->> 'p_summary' end,
      app_private.arg_json(v_args, 'result', 'p_result'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  -- 7) fail — v1_report_task_failure 와 같은 멱등·판정
  elsif v_action = 'fail' then
    v_response := app_private.report_task_failure_entry(
      v_entity,
      v_task_id,
      app_private.arg_uuid(v_args, 'leaseToken', 'p_lease_token'),
      app_private.arg_text(v_args, 'failureCode', 'p_failure_code'),
      case when v_args ? 'reason' then v_args ->> 'reason'
           when v_args ? 'p_reason' then v_args ->> 'p_reason' end,
      coalesce(app_private.arg_json(v_args, 'partialOutcome', 'p_partial_outcome'), '{}'::jsonb),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version'),
      app_private.arg_uuid(v_args, 'bindingId', 'p_binding_id')
    );

  -- 8) heartbeat — v1_heartbeat_lease(P2) 와 같은 연장·체크포인트·멱등 (A32)
  --    모르는 필드는 조용히 무시하지 않고 VALIDATION_ERROR 로 알려 준다(에이전트가
  --    오타 난 인자로 '연장한 줄' 알게 되는 일을 막는다).
  elsif v_action = 'heartbeat' then
    select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
      into v_unknown
      from jsonb_object_keys(v_args) as k
     where k not in (
       'taskId', 'p_task_id',
       'progressNote', 'p_progress_note',
       'nextStep', 'p_next_step',
       'checkpoint', 'p_checkpoint',
       'requestId', 'p_request_id',
       'expectedVersion', 'p_expected_version'
     );

    if jsonb_array_length(v_unknown) > 0 then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        'heartbeat 가 받지 않는 필드가 있습니다.',
        jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown)
      );
    end if;

    if v_task_id is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '업무 ID(taskId)가 필요합니다.',
        jsonb_build_object('field', 'taskId')
      );
    end if;

    if (v_args ? 'checkpoint' or v_args ? 'p_checkpoint')
       and jsonb_typeof(case when v_args ? 'checkpoint' then v_args -> 'checkpoint'
                             else v_args -> 'p_checkpoint' end) <> 'object' then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '체크포인트는 JSON 객체여야 합니다.',
        jsonb_build_object('field', 'checkpoint')
      );
    end if;

    v_response := app_private.heartbeat_lease_entry(
      v_entity,
      v_task_id,
      app_private.arg_text(v_args, 'progressNote', 'p_progress_note'),
      app_private.arg_text(v_args, 'nextStep', 'p_next_step'),
      app_private.arg_json(v_args, 'checkpoint', 'p_checkpoint'),
      app_private.arg_uuid(v_args, 'requestId', 'p_request_id'),
      app_private.arg_bigint(v_args, 'expectedVersion', 'p_expected_version')
    );

  -- 9) 보고서 조회 (A39) — 앞 단계 결과 보고서를 키 하나로 읽는다.
  elsif v_action in ('reports', 'report') then
    v_response := app_private.agent_report_action(v_entity, v_action, v_args);

  else
    -- 10) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
    v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

    if v_notice_response is null then
      return app_private.json_response(
        false,
        'VALIDATION_ERROR',
        '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·reports·report·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close 중 하나를 쓰세요.',
        jsonb_build_object('field', 'p_action')
      );
    end if;

    v_response := v_notice_response;
  end if;

  -- 11) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$$;

revoke all on function public.v1_agent_api(text, text, jsonb) from public;
grant execute on function public.v1_agent_api(text, text, jsonb) to anon;
grant execute on function public.v1_agent_api(text, text, jsonb) to authenticated;

comment on function public.v1_agent_api(text, text, jsonb) is
  'A30 single entry point for long-lived agent API keys: whoami|feed|claim|context|submit|fail|heartbeat(A32)|reports|report(A39), plus A34 notices|ack|notice_body and (orchestrator) notice_create|notice_status|notice_followup|notice_list|notice_close. A37 also accepts the key from the HTTP x-api-key request header when p_api_key is empty (the explicit argument always wins). Callable with the publishable apikey and no JWT.';

commit;
