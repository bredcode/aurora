-- A50: 모든 활성 에이전트가 기존 에이전트 API 키 하나로 public.entries(응모 장부)를 조회·수정한다.
--
-- 배경
--   v1_agent_api 는 지금까지 Aurora DB(app_private)만 다뤘고 entries 장부는 다른 PostgreSQL
--   (VM 127.0.0.1:5433, 컨테이너 postgres-entries)에 있다. 에이전트 키 경로로 entries 를
--   직접 읽고 고칠 수 있도록 postgres_fdw 로 연결하고 action 세 개를 추가한다.
--     entries_get    — id(UUID) 단건 조회
--     entries_list   — 필터·페이지 조회(요약 필드, 최대 200건)
--     entry_update   — id(UUID) 단건 수정(허용 필드 화이트리스트만)
--   임의 SQL·DELETE 는 어떤 경로로도 허용하지 않는다.
--
-- 적용 위치: Oracle VM postgres-aurora(5432) DB(postgres) — ops/2027-01-01-a50/DEPLOY.md 참고.
-- 이 파일에는 비밀값이 없다. 최초 1회는 entries_fdw user mapping 의 비밀번호를
--   psql 변수 `aurora.entries_pw` 로 세션에 넣어 두고 실행한다(이미 매핑이 있으면 건너뛴다).
--   예) set_config('aurora.entries_pw', ..., false) 후 이 파일 실행.


-- ---------------------------------------------------------------------------
-- 1) entries DB 로의 postgres_fdw 연결 (idempotent)
-- ---------------------------------------------------------------------------
create extension if not exists postgres_fdw with schema extensions;

do $$
begin
  if not exists (select 1 from pg_foreign_server where srvname = 'entries_fdw') then
    execute 'create server entries_fdw foreign data wrapper postgres_fdw '
         || 'options (host ''postgres-entries'', port ''5432'', dbname ''postgres'', fetch_size ''200'')';
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_user_mappings where srvname = 'entries_fdw' and usename = 'postgres'
  ) then
    if nullif(current_setting('aurora.entries_pw', true), '') is null then
      raise exception 'entries_fdw user mapping 이 없고 aurora.entries_pw 도 비어 있습니다.';
    end if;
    execute format(
      'create user mapping for postgres server entries_fdw options (user ''postgres'', password %L)',
      current_setting('aurora.entries_pw')
    );
  end if;
end $$;

-- 원격 public.entries 중 API 가 쓰는 컬럼만 매핑한다(읽기·수정 모두 이 외 컬럼은 다루지 않는다).
create foreign table if not exists app_private.entries_remote (
  id uuid,
  created_at timestamptz,
  title text,
  category text,
  deadline date,
  benefit text,
  link text,
  joined boolean,
  result text,
  note text,
  owner text,
  channel text,
  status text,
  result_date date,
  locked_until timestamptz,
  login_type text,
  review_channel text,
  review_deadline date,
  account text,
  source text,
  prize_value integer,
  form_key text,
  host_account text
) server entries_fdw options (schema_name 'public', table_name 'entries');

revoke all on table app_private.entries_remote from public;

-- ---------------------------------------------------------------------------
-- 2) 공용 도우미
-- ---------------------------------------------------------------------------

-- 인자 키 여러 이름(카멜·스네이크·p_스네이크) 중 처음 존재하는 키의 원본 JSONB.
-- 키가 아예 없으면 SQL NULL, 값이 JSON null 이면 jsonb 'null' 을 돌려준다(둘을 구별한다).
create or replace function app_private.entries_arg_raw(p_args jsonb, p_variants text[])
returns jsonb
language sql
immutable
set search_path to ''
as $fn$
  select p_args -> v
    from unnest(p_variants) with ordinality as t(v, ord)
   where p_args ? v
   order by ord
   limit 1;
$fn$;

create or replace function app_private.entries_norm_host_account(p_text text)
returns text
language sql
immutable
set search_path to ''
as $fn$
  select case
           when nullif(btrim(coalesce(p_text, '')), '') is null then null
           when left(btrim(p_text), 1) = '@' then lower(btrim(p_text))
           else '@' || lower(btrim(p_text))
         end;
$fn$;

create or replace function app_private.entries_entry_json(p_row app_private.entries_remote)
returns jsonb
language sql
stable
set search_path to ''
as $fn$
  select jsonb_build_object(
    'id', p_row.id,
    'title', p_row.title,
    'category', p_row.category,
    'deadline', p_row.deadline,
    'benefit', p_row.benefit,
    'link', p_row.link,
    'joined', p_row.joined,
    'result', p_row.result,
    'note', p_row.note,
    'owner', p_row.owner,
    'channel', p_row.channel,
    'status', p_row.status,
    'result_date', p_row.result_date,
    'locked_until', p_row.locked_until,
    'login_type', p_row.login_type,
    'review_channel', p_row.review_channel,
    'review_deadline', p_row.review_deadline,
    'account', p_row.account,
    'source', p_row.source,
    'prize_value', p_row.prize_value,
    'form_key', p_row.form_key,
    'host_account', p_row.host_account,
    'created_at', p_row.created_at
  );
$fn$;

create or replace function app_private.entries_entry_slim_json(p_row app_private.entries_remote)
returns jsonb
language sql
stable
set search_path to ''
as $fn$
  select jsonb_build_object(
    'id', p_row.id,
    'title', p_row.title,
    'category', p_row.category,
    'deadline', p_row.deadline,
    'link', p_row.link,
    'joined', p_row.joined,
    'result', p_row.result,
    'owner', p_row.owner,
    'channel', p_row.channel,
    'status', p_row.status,
    'result_date', p_row.result_date,
    'locked_until', p_row.locked_until,
    'account', p_row.account,
    'host_account', p_row.host_account,
    'created_at', p_row.created_at,
    'notePreview', case
                     when p_row.note is null then null
                     when character_length(p_row.note) > 200 then left(p_row.note, 200) || '…'
                     else p_row.note
                   end
  );
$fn$;

-- ---------------------------------------------------------------------------
-- 3) entries_get — id(UUID) 단건 조회
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_entries_get(
  p_actor app_private.entities,
  p_args jsonb
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_unknown jsonb;
  v_raw jsonb;
  v_text text;
  v_id uuid;
  v_row app_private.entries_remote%rowtype;
begin
  v_unknown := app_private.args_unknown(p_args, array['id', 'entryId', 'entry_id', 'p_id', 'p_entry_id']);
  if jsonb_array_length(v_unknown) > 0 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'entries_get 가 받지 않는 필드가 있습니다.',
      jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown));
  end if;

  v_raw := app_private.entries_arg_raw(p_args, array['id', 'entryId', 'entry_id', 'p_id', 'p_entry_id']);
  if v_raw is null then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '장부 id(UUID)가 필요합니다.', jsonb_build_object('field', 'id'));
  end if;
  if jsonb_typeof(v_raw) <> 'string'
     or btrim(v_raw #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '장부 id 는 UUID 형식이어야 합니다.',
      jsonb_build_object('field', 'id', 'received', v_raw));
  end if;
  v_id := btrim(v_raw #>> '{}')::uuid;

  select * into v_row
    from app_private.entries_remote e
   where e.id = v_id;

  if v_row.id is null then
    return app_private.json_response(false, 'NOT_FOUND',
      '해당 id의 장부 항목을 찾을 수 없습니다.',
      jsonb_build_object('field', 'id', 'id', v_id));
  end if;

  return app_private.json_response(true, 'OK', 'OK',
    jsonb_build_object('entry', app_private.entries_entry_json(v_row)));
end;
$function$;

-- ---------------------------------------------------------------------------
-- 4) entries_list — 필터·페이지 조회 (요약 필드)
--    필터: status, result, category, owner, account, hostAccount, channel,
--          joined, deadlineFrom, deadlineTo, link, q(제목+메모 검색)
--    페이지: limit(기본 20, 최대 200), offset(기본 0)
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_entries_list(
  p_actor app_private.entities,
  p_args jsonb
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_unknown jsonb;
  v_raw jsonb;
  v_text text;
  v_limit integer := 20;
  v_offset integer := 0;
  v_has_status boolean := false; v_status text;
  v_has_result boolean := false; v_result text;
  v_has_category boolean := false; v_category text;
  v_has_owner boolean := false; v_owner text;
  v_has_account boolean := false; v_account text;
  v_has_host boolean := false; v_host text;
  v_has_channel boolean := false; v_channel text;
  v_has_joined boolean := false; v_joined boolean;
  v_has_deadline_from boolean := false; v_deadline_from date;
  v_has_deadline_to boolean := false; v_deadline_to date;
  v_has_link boolean := false; v_link text;
  v_has_q boolean := false; v_q text;
  v_fetched integer := 0;
  v_entries jsonb := '[]'::jsonb;
begin
  v_unknown := app_private.args_unknown(p_args, array[
    'status', 'p_status',
    'result', 'p_result',
    'category', 'p_category',
    'owner', 'p_owner',
    'account', 'p_account',
    'hostAccount', 'host_account', 'p_host_account',
    'channel', 'p_channel',
    'joined', 'p_joined',
    'deadlineFrom', 'deadline_from', 'p_deadline_from',
    'deadlineTo', 'deadline_to', 'p_deadline_to',
    'link', 'p_link',
    'q', 'search', 'p_q',
    'limit', 'p_limit',
    'offset', 'p_offset'
  ]);
  if jsonb_array_length(v_unknown) > 0 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'entries_list 가 받지 않는 필드가 있습니다.',
      jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown));
  end if;

  -- limit / offset
  v_raw := app_private.entries_arg_raw(p_args, array['limit', 'p_limit']);
  if v_raw is not null then
    v_text := case when jsonb_typeof(v_raw) in ('number', 'string') then btrim(v_raw #>> '{}') else null end;
    if v_text is null or v_text !~ '^[0-9]{1,3}$' or v_text::integer < 1 or v_text::integer > 200 then
      return app_private.json_response(false, 'VALIDATION_ERROR',
        'limit 는 1~200 사이의 정수여야 합니다.',
        jsonb_build_object('field', 'limit', 'received', v_raw));
    end if;
    v_limit := v_text::integer;
  end if;

  v_raw := app_private.entries_arg_raw(p_args, array['offset', 'p_offset']);
  if v_raw is not null then
    v_text := case when jsonb_typeof(v_raw) in ('number', 'string') then btrim(v_raw #>> '{}') else null end;
    if v_text is null or v_text !~ '^[0-9]{1,6}$' then
      return app_private.json_response(false, 'VALIDATION_ERROR',
        'offset 은 0 이상의 정수여야 합니다.',
        jsonb_build_object('field', 'offset', 'received', v_raw));
    end if;
    v_offset := v_text::integer;
  end if;

  -- status
  v_raw := app_private.entries_arg_raw(p_args, array['status', 'p_status']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'status 는 문자열이어야 합니다.', jsonb_build_object('field', 'status'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if v_text not in ('대기', '진행중', '완료', '보류', '제외') then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'status 허용값이 아닙니다.',
        jsonb_build_object('field', 'status', 'received', v_text,
          'allowed', to_jsonb(array['대기', '진행중', '완료', '보류', '제외']::text[])));
    end if;
    v_status := v_text;
    v_has_status := true;
  end if;

  -- result
  v_raw := app_private.entries_arg_raw(p_args, array['result', 'p_result']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'result 는 문자열이어야 합니다.', jsonb_build_object('field', 'result'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if v_text not in ('대기', '당첨', '탈락', '제외') then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'result 허용값이 아닙니다.',
        jsonb_build_object('field', 'result', 'received', v_text,
          'allowed', to_jsonb(array['대기', '당첨', '탈락', '제외']::text[])));
    end if;
    v_result := v_text;
    v_has_result := true;
  end if;

  -- category
  v_raw := app_private.entries_arg_raw(p_args, array['category', 'p_category']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'category 는 문자열이어야 합니다.', jsonb_build_object('field', 'category'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if v_text not in ('추첨', '체험단', '응모', '공모전', '해커톤', '축하박스') then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'category 허용값이 아닙니다.',
        jsonb_build_object('field', 'category', 'received', v_text,
          'allowed', to_jsonb(array['추첨', '체험단', '응모', '공모전', '해커톤', '축하박스']::text[])));
    end if;
    v_category := v_text;
    v_has_category := true;
  end if;

  -- owner / account / channel / link (문자열 그대로)
  v_raw := app_private.entries_arg_raw(p_args, array['owner', 'p_owner']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'owner 는 문자열이어야 합니다.', jsonb_build_object('field', 'owner'));
    end if;
    v_owner := btrim(v_raw #>> '{}');
    v_has_owner := true;
  end if;

  v_raw := app_private.entries_arg_raw(p_args, array['account', 'p_account']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'account 는 문자열이어야 합니다.', jsonb_build_object('field', 'account'));
    end if;
    v_account := btrim(v_raw #>> '{}');
    v_has_account := true;
  end if;

  v_raw := app_private.entries_arg_raw(p_args, array['channel', 'p_channel']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'channel 은 문자열이어야 합니다.', jsonb_build_object('field', 'channel'));
    end if;
    v_channel := btrim(v_raw #>> '{}');
    v_has_channel := true;
  end if;

  v_raw := app_private.entries_arg_raw(p_args, array['link', 'p_link']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'link 는 문자열이어야 합니다.', jsonb_build_object('field', 'link'));
    end if;
    v_link := btrim(v_raw #>> '{}');
    v_has_link := true;
  end if;

  -- hostAccount (소문자·@ 정규화 후 일치)
  v_raw := app_private.entries_arg_raw(p_args, array['hostAccount', 'host_account', 'p_host_account']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'hostAccount 는 문자열이어야 합니다.', jsonb_build_object('field', 'hostAccount'));
    end if;
    v_host := app_private.entries_norm_host_account(v_raw #>> '{}');
    if v_host is null then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'hostAccount 가 비어 있습니다.', jsonb_build_object('field', 'hostAccount'));
    end if;
    v_has_host := true;
  end if;

  -- joined
  v_raw := app_private.entries_arg_raw(p_args, array['joined', 'p_joined']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) = 'boolean' then
      v_joined := (v_raw #>> '{}')::boolean;
    elsif jsonb_typeof(v_raw) = 'string' then
      v_text := lower(btrim(v_raw #>> '{}'));
      if v_text in ('true', 't', '1', 'yes', 'y') then v_joined := true;
      elsif v_text in ('false', 'f', '0', 'no', 'n') then v_joined := false;
      else
        return app_private.json_response(false, 'VALIDATION_ERROR', 'joined 는 true/false 여야 합니다.', jsonb_build_object('field', 'joined', 'received', v_raw));
      end if;
    else
      return app_private.json_response(false, 'VALIDATION_ERROR', 'joined 는 true/false 여야 합니다.', jsonb_build_object('field', 'joined', 'received', v_raw));
    end if;
    v_has_joined := true;
  end if;

  -- deadlineFrom
  v_raw := app_private.entries_arg_raw(p_args, array['deadlineFrom', 'deadline_from', 'p_deadline_from']);
  if v_raw is not null then
    v_text := case when jsonb_typeof(v_raw) = 'string' then btrim(v_raw #>> '{}') else null end;
    if v_text is null or v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'deadlineFrom 은 YYYY-MM-DD 여야 합니다.', jsonb_build_object('field', 'deadlineFrom', 'received', v_raw));
    end if;
    begin
      v_deadline_from := v_text::date;
    exception when others then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'deadlineFrom 날짜가 올바르지 않습니다.', jsonb_build_object('field', 'deadlineFrom', 'received', v_text));
    end;
    v_has_deadline_from := true;
  end if;

  -- deadlineTo
  v_raw := app_private.entries_arg_raw(p_args, array['deadlineTo', 'deadline_to', 'p_deadline_to']);
  if v_raw is not null then
    v_text := case when jsonb_typeof(v_raw) = 'string' then btrim(v_raw #>> '{}') else null end;
    if v_text is null or v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'deadlineTo 는 YYYY-MM-DD 여야 합니다.', jsonb_build_object('field', 'deadlineTo', 'received', v_raw));
    end if;
    begin
      v_deadline_to := v_text::date;
    exception when others then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'deadlineTo 날짜가 올바르지 않습니다.', jsonb_build_object('field', 'deadlineTo', 'received', v_text));
    end;
    v_has_deadline_to := true;
  end if;

  -- q (제목·메모 부분검색, 대소문자 무시)
  v_raw := app_private.entries_arg_raw(p_args, array['q', 'search', 'p_q']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' or character_length(btrim(v_raw #>> '{}')) = 0 then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'q 는 비어 있지 않은 문자열이어야 합니다.', jsonb_build_object('field', 'q'));
    end if;
    v_q := btrim(v_raw #>> '{}');
    if character_length(v_q) > 100 then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'q 는 100자 이하여야 합니다.', jsonb_build_object('field', 'q'));
    end if;
    v_has_q := true;
  end if;

  select count(*),
         coalesce(
           jsonb_agg(app_private.entries_entry_slim_json(x.rec) order by x.idx) filter (where x.idx <= v_limit),
           '[]'::jsonb
         )
    into v_fetched, v_entries
    from (
      select e as rec,
             row_number() over (order by e.created_at desc, e.id) as idx
        from app_private.entries_remote e
       where (not v_has_status or e.status = v_status)
         and (not v_has_result or e.result = v_result)
         and (not v_has_category or e.category = v_category)
         and (not v_has_owner or e.owner = v_owner)
         and (not v_has_account or e.account = v_account)
         and (not v_has_channel or e.channel = v_channel)
         and (not v_has_link or e.link = v_link)
         and (not v_has_host or lower(coalesce(e.host_account, '')) = v_host)
         and (not v_has_joined or e.joined = v_joined)
         and (not v_has_deadline_from or e.deadline >= v_deadline_from)
         and (not v_has_deadline_to or e.deadline <= v_deadline_to)
         and (not v_has_q or position(lower(v_q) in lower(coalesce(e.title, '') || E'\n' || coalesce(e.note, ''))) > 0)
       order by e.created_at desc, e.id
       limit v_limit + 1
      offset v_offset
    ) x;

  return app_private.json_response(true, 'OK', 'OK', jsonb_build_object(
    'entries', v_entries,
    'count', jsonb_array_length(v_entries),
    'limit', v_limit,
    'offset', v_offset,
    'hasMore', coalesce(v_fetched, 0) > v_limit
  ));
end;
$function$;

-- ---------------------------------------------------------------------------
-- 5) entry_update — id(UUID) 단건 수정 (허용 필드 화이트리스트)
--    허용: status, joined, result, result_date, note, note_append,
--          owner, account, host_account, deadline, locked_until(null 로 잠금 해제)
--    DELETE·임의 컬럼·다건 수정은 없다.
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_entries_update(
  p_actor app_private.entities,
  p_args jsonb
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_unknown jsonb;
  v_raw jsonb;
  v_text text;
  v_id uuid;
  v_before app_private.entries_remote%rowtype;
  v_row app_private.entries_remote%rowtype;
  v_fields text[] := array[]::text[];

  v_has_status boolean := false; v_status text;
  v_has_joined boolean := false; v_joined boolean;
  v_has_result boolean := false; v_result text;
  v_has_result_date boolean := false; v_result_date date;
  v_has_deadline boolean := false; v_deadline date;
  v_has_locked boolean := false; v_locked timestamptz;
  v_has_owner boolean := false; v_owner text;
  v_has_account boolean := false; v_account text;
  v_has_host boolean := false; v_host text;
  v_has_note boolean := false; v_note text;
  v_has_append boolean := false; v_append text;
begin
  v_unknown := app_private.args_unknown(p_args, array[
    'id', 'entryId', 'entry_id', 'p_id', 'p_entry_id',
    'status', 'p_status',
    'joined', 'p_joined',
    'result', 'p_result',
    'resultDate', 'result_date', 'p_result_date',
    'note', 'p_note',
    'noteAppend', 'note_append', 'p_note_append',
    'owner', 'p_owner',
    'account', 'p_account',
    'hostAccount', 'host_account', 'p_host_account',
    'deadline', 'p_deadline',
    'lockedUntil', 'locked_until', 'p_locked_until'
  ]);
  if jsonb_array_length(v_unknown) > 0 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'entry_update 가 받지 않는 필드가 있습니다. 허용 필드만 보내세요.',
      jsonb_build_object('field', 'p_args', 'unknownFields', v_unknown,
        'allowed', to_jsonb(array['status', 'joined', 'result', 'result_date', 'note', 'note_append',
                                  'owner', 'account', 'host_account', 'deadline', 'locked_until']::text[])));
  end if;

  -- id
  v_raw := app_private.entries_arg_raw(p_args, array['id', 'entryId', 'entry_id', 'p_id', 'p_entry_id']);
  if v_raw is null then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '장부 id(UUID)가 필요합니다.', jsonb_build_object('field', 'id'));
  end if;
  if jsonb_typeof(v_raw) <> 'string'
     or btrim(v_raw #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '장부 id 는 UUID 형식이어야 합니다.',
      jsonb_build_object('field', 'id', 'received', v_raw));
  end if;
  v_id := btrim(v_raw #>> '{}')::uuid;

  -- status
  v_raw := app_private.entries_arg_raw(p_args, array['status', 'p_status']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'status 는 문자열이어야 합니다.',
        jsonb_build_object('field', 'status', 'allowed', to_jsonb(array['대기', '진행중', '완료', '보류', '제외']::text[])));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if v_text not in ('대기', '진행중', '완료', '보류', '제외') then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'status 허용값이 아닙니다.',
        jsonb_build_object('field', 'status', 'received', v_text,
          'allowed', to_jsonb(array['대기', '진행중', '완료', '보류', '제외']::text[])));
    end if;
    v_status := v_text;
    v_has_status := true;
    v_fields := v_fields || 'status'::text;
  end if;

  -- joined
  v_raw := app_private.entries_arg_raw(p_args, array['joined', 'p_joined']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) = 'boolean' then
      v_joined := (v_raw #>> '{}')::boolean;
    elsif jsonb_typeof(v_raw) = 'string' then
      v_text := lower(btrim(v_raw #>> '{}'));
      if v_text in ('true', 't', '1', 'yes', 'y') then v_joined := true;
      elsif v_text in ('false', 'f', '0', 'no', 'n') then v_joined := false;
      else
        return app_private.json_response(false, 'VALIDATION_ERROR', 'joined 는 true/false 여야 합니다.', jsonb_build_object('field', 'joined', 'received', v_raw));
      end if;
    else
      return app_private.json_response(false, 'VALIDATION_ERROR', 'joined 는 true/false 여야 합니다.', jsonb_build_object('field', 'joined', 'received', v_raw));
    end if;
    v_has_joined := true;
    v_fields := v_fields || 'joined'::text;
  end if;

  -- result
  v_raw := app_private.entries_arg_raw(p_args, array['result', 'p_result']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'result 는 문자열이어야 합니다.',
        jsonb_build_object('field', 'result', 'allowed', to_jsonb(array['대기', '당첨', '탈락', '제외']::text[])));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if v_text not in ('대기', '당첨', '탈락', '제외') then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'result 허용값이 아닙니다.',
        jsonb_build_object('field', 'result', 'received', v_text,
          'allowed', to_jsonb(array['대기', '당첨', '탈락', '제외']::text[])));
    end if;
    v_result := v_text;
    v_has_result := true;
    v_fields := v_fields || 'result'::text;
  end if;

  -- result_date (YYYY-MM-DD | null | "")
  v_raw := app_private.entries_arg_raw(p_args, array['resultDate', 'result_date', 'p_result_date']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) = 'null' then
      v_result_date := null;
    elsif jsonb_typeof(v_raw) = 'string' then
      v_text := btrim(v_raw #>> '{}');
      if v_text = '' then
        v_result_date := null;
      else
        if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
          return app_private.json_response(false, 'VALIDATION_ERROR', 'result_date 는 YYYY-MM-DD 또는 null 여야 합니다.',
            jsonb_build_object('field', 'result_date', 'received', v_text));
        end if;
        begin
          v_result_date := v_text::date;
        exception when others then
          return app_private.json_response(false, 'VALIDATION_ERROR', 'result_date 날짜가 올바르지 않습니다.',
            jsonb_build_object('field', 'result_date', 'received', v_text));
        end;
      end if;
    else
      return app_private.json_response(false, 'VALIDATION_ERROR', 'result_date 는 YYYY-MM-DD 또는 null 여야 합니다.', jsonb_build_object('field', 'result_date', 'received', v_raw));
    end if;
    v_has_result_date := true;
    v_fields := v_fields || 'result_date'::text;
  end if;

  -- deadline (YYYY-MM-DD | null | "")
  v_raw := app_private.entries_arg_raw(p_args, array['deadline', 'p_deadline']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) = 'null' then
      v_deadline := null;
    elsif jsonb_typeof(v_raw) = 'string' then
      v_text := btrim(v_raw #>> '{}');
      if v_text = '' then
        v_deadline := null;
      else
        if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
          return app_private.json_response(false, 'VALIDATION_ERROR', 'deadline 은 YYYY-MM-DD 또는 null 여야 합니다.',
            jsonb_build_object('field', 'deadline', 'received', v_text));
        end if;
        begin
          v_deadline := v_text::date;
        exception when others then
          return app_private.json_response(false, 'VALIDATION_ERROR', 'deadline 날짜가 올바르지 않습니다.',
            jsonb_build_object('field', 'deadline', 'received', v_text));
        end;
      end if;
    else
      return app_private.json_response(false, 'VALIDATION_ERROR', 'deadline 은 YYYY-MM-DD 또는 null 여야 합니다.', jsonb_build_object('field', 'deadline', 'received', v_raw));
    end if;
    v_has_deadline := true;
    v_fields := v_fields || 'deadline'::text;
  end if;

  -- locked_until (ISO 시각 | null | "" → 잠금 해제)
  v_raw := app_private.entries_arg_raw(p_args, array['lockedUntil', 'locked_until', 'p_locked_until']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) = 'null' then
      v_locked := null;
    elsif jsonb_typeof(v_raw) = 'string' then
      v_text := btrim(v_raw #>> '{}');
      if v_text = '' then
        v_locked := null;
      else
        if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?$' then
          return app_private.json_response(false, 'VALIDATION_ERROR',
            'locked_until 은 ISO 시각(예: 2027-01-01T16:00:00+09:00) 또는 null 여야 합니다.',
            jsonb_build_object('field', 'locked_until', 'received', v_text));
        end if;
        begin
          v_locked := v_text::timestamptz;
        exception when others then
          return app_private.json_response(false, 'VALIDATION_ERROR', 'locked_until 시각이 올바르지 않습니다.',
            jsonb_build_object('field', 'locked_until', 'received', v_text));
        end;
      end if;
    else
      return app_private.json_response(false, 'VALIDATION_ERROR', 'locked_until 은 ISO 시각 또는 null 여야 합니다.', jsonb_build_object('field', 'locked_until', 'received', v_raw));
    end if;
    v_has_locked := true;
    v_fields := v_fields || 'locked_until'::text;
  end if;

  -- owner
  v_raw := app_private.entries_arg_raw(p_args, array['owner', 'p_owner']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'owner 는 1~100자 문자열이어야 합니다.', jsonb_build_object('field', 'owner'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if character_length(v_text) = 0 or character_length(v_text) > 100 then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'owner 는 1~100자 문자열이어야 합니다.', jsonb_build_object('field', 'owner'));
    end if;
    v_owner := v_text;
    v_has_owner := true;
    v_fields := v_fields || 'owner'::text;
  end if;

  -- account
  v_raw := app_private.entries_arg_raw(p_args, array['account', 'p_account']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'account 는 1~200자 문자열이어야 합니다.', jsonb_build_object('field', 'account'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if character_length(v_text) = 0 or character_length(v_text) > 200 then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'account 는 1~200자 문자열이어야 합니다.', jsonb_build_object('field', 'account'));
    end if;
    v_account := v_text;
    v_has_account := true;
    v_fields := v_fields || 'account'::text;
  end if;

  -- host_account (소문자·@ 정규화)
  v_raw := app_private.entries_arg_raw(p_args, array['hostAccount', 'host_account', 'p_host_account']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'host_account 는 문자열이어야 합니다.', jsonb_build_object('field', 'host_account'));
    end if;
    v_text := app_private.entries_norm_host_account(v_raw #>> '{}');
    if v_text is null or character_length(v_text) > 100 or v_text !~ '^@[a-z0-9._]+$' then
      return app_private.json_response(false, 'VALIDATION_ERROR',
        'host_account 는 인스타 아이디여야 합니다(예: @oliveyoung_official; 소문자·@ 자동 보정).',
        jsonb_build_object('field', 'host_account', 'received', v_raw));
    end if;
    v_host := v_text;
    v_has_host := true;
    v_fields := v_fields || 'host_account'::text;
  end if;

  -- note (전체 교체, 1~60000자)
  v_raw := app_private.entries_arg_raw(p_args, array['note', 'p_note']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'note 는 1~60000자 문자열이어야 합니다.', jsonb_build_object('field', 'note'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if character_length(v_text) = 0 or character_length(v_text) > 60000 then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'note 는 1~60000자 문자열이어야 합니다.', jsonb_build_object('field', 'note'));
    end if;
    v_note := v_text;
    v_has_note := true;
    v_fields := v_fields || 'note'::text;
  end if;

  -- note_append (기존 note 뒤에 \n 붙여 추가, 1~20000자)
  v_raw := app_private.entries_arg_raw(p_args, array['noteAppend', 'note_append', 'p_note_append']);
  if v_raw is not null then
    if jsonb_typeof(v_raw) <> 'string' then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'note_append 는 1~20000자 문자열이어야 합니다.', jsonb_build_object('field', 'note_append'));
    end if;
    v_text := btrim(v_raw #>> '{}');
    if character_length(v_text) = 0 or character_length(v_text) > 20000 then
      return app_private.json_response(false, 'VALIDATION_ERROR', 'note_append 는 1~20000자 문자열이어야 합니다.', jsonb_build_object('field', 'note_append'));
    end if;
    v_append := v_text;
    v_has_append := true;
    v_fields := v_fields || 'note_append'::text;
  end if;

  if v_has_note and v_has_append then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      'note 와 note_append 는 한 요청에 함께 쓸 수 없습니다. 보통은 note_append 만 쓰세요.',
      jsonb_build_object('field', 'note_append'));
  end if;

  if jsonb_array_length(to_jsonb(v_fields)) = 0 then
    return app_private.json_response(false, 'VALIDATION_ERROR',
      '수정할 필드가 없습니다. status·joined·result·result_date·note·note_append·owner·account·host_account·deadline·locked_until 중 하나 이상 보내세요.',
      jsonb_build_object('field', 'p_args'));
  end if;

  select * into v_before
    from app_private.entries_remote e
   where e.id = v_id;
  if v_before.id is null then
    return app_private.json_response(false, 'NOT_FOUND',
      '해당 id의 장부 항목을 찾을 수 없습니다.',
      jsonb_build_object('field', 'id', 'id', v_id));
  end if;

  update app_private.entries_remote e
     set status = case when v_has_status then v_status else e.status end,
         joined = case when v_has_joined then v_joined else e.joined end,
         result = case when v_has_result then v_result else e.result end,
         result_date = case when v_has_result_date then v_result_date else e.result_date end,
         deadline = case when v_has_deadline then v_deadline else e.deadline end,
         locked_until = case when v_has_locked then v_locked else e.locked_until end,
         owner = case when v_has_owner then v_owner else e.owner end,
         account = case when v_has_account then v_account else e.account end,
         host_account = case when v_has_host then v_host else e.host_account end,
         note = case
                  when v_has_note then v_note
                  when v_has_append then
                    case when e.note is null or e.note = '' then v_append
                         else e.note || E'\n' || v_append end
                  else e.note
                end
   where e.id = v_id
  returning * into v_row;

  if v_row.id is null then
    return app_private.json_response(false, 'NOT_FOUND',
      '장부 항목을 수정하지 못했습니다(행이 사라졌습니다).',
      jsonb_build_object('field', 'id', 'id', v_id));
  end if;

  -- 누가 어떤 항목을 어떻게 바꿨는지 남긴다(append-only events).
  insert into app_private.events (actor_entity_id, event_type, target_type, target_id, severity, payload)
  values (
    p_actor.id,
    'entries.updated',
    'entry',
    v_id,
    'info',
    jsonb_build_object(
      'handle', p_actor.handle,
      'title', v_row.title,
      'fields', to_jsonb(v_fields),
      'statusBefore', v_before.status,
      'statusAfter', v_row.status,
      'resultBefore', v_before.result,
      'resultAfter', v_row.result,
      'lockedBefore', v_before.locked_until,
      'lockedAfter', v_row.locked_until
    )
  );

  return app_private.json_response(true, 'OK', '장부를 수정했습니다.', jsonb_build_object(
    'entry', app_private.entries_entry_json(v_row),
    'updatedFields', to_jsonb(v_fields)
  ));
end;
$function$;

-- ---------------------------------------------------------------------------
-- 6) action 라우터
-- ---------------------------------------------------------------------------
create or replace function app_private.agent_entries_action(
  p_entity app_private.entities,
  p_action text,
  p_args jsonb
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_entity app_private.entities := p_entity;
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
begin
  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '에이전트 키가 올바르지 않습니다.');
  end if;

  if p_action = 'entries_get' then
    return app_private.agent_entries_get(v_entity, v_args);
  elsif p_action = 'entries_list' then
    return app_private.agent_entries_list(v_entity, v_args);
  elsif p_action = 'entry_update' then
    return app_private.agent_entries_update(v_entity, v_args);
  end if;

  return null;
end;
$function$;

comment on function app_private.agent_entries_action(app_private.entities, text, jsonb) is
  'A50: 에이전트 키 경로의 public.entries(응모 장부) 조회·수정 — entries_get·entries_list·entry_update.';

-- ---------------------------------------------------------------------------
-- 7) v1_agent_api 에 entries action 연결 (기존 본문에서 dispatch 목록만 확장)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v1_agent_api(p_api_key text DEFAULT NULL::text, p_action text DEFAULT NULL::text, p_args jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_approval_response jsonb;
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

  v_task_id := app_private.arg_uuid(v_args, 'taskId', 'p_task_id');

  -- 2) whoami 는 v1_whoami 와 같은 모양을 돌려준다.
  --    A44: 성공 응답 뒤의 자동 복구 훅이 whoami 에도 돌도록 early return 대신 v_response 에 담는다.
  if v_action = 'whoami' then
    v_response := app_private.json_response(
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

  -- 3) feed — v1_agent_feed(A29) 와 같은 선별·응답 (+ A43 approvals)
  elsif v_action = 'feed' then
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

  -- 9.5) 장부(public.entries) 조회·수정 (A50) — 모든 활성 에이전트가 기존 키로 직접 다룬다.
  elsif v_action in ('entries_get', 'entries_list', 'entry_update') then
    v_response := app_private.agent_entries_action(v_entity, v_action, v_args);

  else
    -- 10) 승인·질문 (A43) — request_approval·approval_status·approvals·approval_resolve.
    v_approval_response := app_private.agent_approval_action(v_entity, v_action, v_args);

    if v_approval_response is not null then
      v_response := v_approval_response;
    else
      -- 11) 공지 순환(A34) — notices·ack(모든 에이전트) / notice_*(관리자·총괄).
      v_notice_response := app_private.agent_notice_action(v_entity, v_action, v_args);

      if v_notice_response is null then
        return app_private.json_response(
          false,
          'VALIDATION_ERROR',
          '알 수 없는 action 입니다. whoami·feed·claim·context·submit·fail·heartbeat·reports·report·request_approval·approval_status·approvals·approval_resolve·notices·ack·notice_body·notice_create·notice_status·notice_followup·notice_list·notice_close·entries_get·entries_list·entry_update 중 하나를 쓰세요.',
          jsonb_build_object('field', 'p_action')
        );
      end if;

      v_response := v_notice_response;
    end if;
  end if;

  -- 12) A44 자동 복구: 인증된 호출이 성공(ok=true)하면 그 실행자의 연결 오류 확인
  --     (connection_error_confirmed) 바인딩을 새 접촉 관측(available_observed)으로 되돌린다.
  --     실패·거절 응답에서는 복구하지 않으며, 무엇을 복구했는지는
  --     binding.availability_observed 이벤트(recoveredFrom·action·previousObservedAt)로 남는다(D-105).
  if coalesce((v_response ->> 'ok')::boolean, false) then
    perform app_private.recover_connection_error_bindings(v_entity, v_action);
  end if;

  -- 13) A19·A22 마스킹: 키 경로에는 auth.uid() 가 없으므로 역할을 직접 넘겨 같은 경계를 지킨다.
  return app_private.mask_task_payloads(v_response, v_entity.role <> 'admin');
end;
$function$
;
