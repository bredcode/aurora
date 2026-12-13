-- A24: v1_list_bindings 페이지 조회 (PR #49 자동 수정 R2)
-- 기존 계약은 p_limit(최대 100)만 받아 바인딩이 100건을 넘으면 회의실 앱 아이콘이
-- 조용히 누락됐다. p_offset·total·nextOffset을 추가해 클라이언트가 끝까지 이어 읽는다.
-- 기존 3개 인자 호출은 p_offset 기본값 0으로 그대로 동작한다.

drop function if exists public.v1_list_bindings(text, text, integer);

create function public.v1_list_bindings(
  p_lifecycle text default null,
  p_availability text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity app_private.entities;
  v_limit integer := coalesce(p_limit, 25);
  v_offset integer := coalesce(p_offset, 0);
  v_total integer;
  v_bindings jsonb;
begin
  v_entity := app_private.current_entity();

  if v_entity.id is null then
    return app_private.json_response(false, 'UNAUTHENTICATED', '로그인이 필요합니다.');
  end if;

  if v_entity.role <> 'admin' then
    return app_private.json_response(false, 'FORBIDDEN', '관리자만 전체 바인딩을 볼 수 있습니다.');
  end if;

  if p_lifecycle is not null
     and p_lifecycle not in ('candidate', 'probation', 'active', 'reserve', 'disabled', 'eos') then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 lifecycle 값입니다.',
      jsonb_build_object('field', 'p_lifecycle')
    );
  end if;

  if p_availability is not null
     and p_availability not in (
       'unknown', 'available_observed', 'busy', 'waiting',
       'quota_exhausted_confirmed', 'connection_error_confirmed', 'stale', 'blocked'
     ) then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '알 수 없는 availability 값입니다.',
      jsonb_build_object('field', 'p_availability')
    );
  end if;

  if v_limit < 1 or v_limit > 100 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '개수는 1건 이상 100건 이하여야 합니다.',
      jsonb_build_object('field', 'p_limit')
    );
  end if;

  if v_offset < 0 then
    return app_private.json_response(
      false, 'VALIDATION_ERROR', '시작 위치는 0 이상이어야 합니다.',
      jsonb_build_object('field', 'p_offset')
    );
  end if;

  select count(*) into v_total
    from app_private.entities en
   where en.kind = 'binding'
     and (p_lifecycle is null or en.lifecycle = p_lifecycle)
     and (p_availability is null or en.availability = p_availability);

  select coalesce(
           jsonb_agg(app_private.binding_json(b) order by app_private.binding_rank(b.lifecycle), b.name, b.id),
           '[]'::jsonb
         )
    into v_bindings
    from (
      select en.*
        from app_private.entities en
       where en.kind = 'binding'
         and (p_lifecycle is null or en.lifecycle = p_lifecycle)
         and (p_availability is null or en.availability = p_availability)
       order by app_private.binding_rank(en.lifecycle), en.name, en.id
       limit v_limit offset v_offset
    ) b;

  return app_private.json_response(
    true, 'OK', 'OK',
    jsonb_build_object(
      'bindings', v_bindings,
      'count', jsonb_array_length(v_bindings),
      'total', v_total,
      'nextOffset', case when v_offset + jsonb_array_length(v_bindings) < v_total
                         then v_offset + jsonb_array_length(v_bindings) else null end,
      'vocabulary', app_private.binding_vocabulary()
    )
  );
end;
$$;

revoke all on function public.v1_list_bindings(text, text, integer, integer) from public;
revoke all on function public.v1_list_bindings(text, text, integer, integer) from anon;
grant execute on function public.v1_list_bindings(text, text, integer, integer) to authenticated;
