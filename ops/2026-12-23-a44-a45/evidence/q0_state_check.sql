select 'A43' as "번호",
       case when to_regclass('app_private.agent_approvals') is null
            then '아직' else '적용됨' end as "상태"
union all
select 'A44',
       case when to_regprocedure('app_private.recover_connection_error_bindings(app_private.entities,text)') is null
            then '아직' else '적용됨' end
union all
select 'A45',
       case when to_regprocedure('public.v1_home_overview(integer)') is null then '아직'
            when exists (select 1 from pg_proc
                          where proname = 'v1_request_verification'
                            and prosrc like '%DEPENDENCY_DEAD%') then '적용됨'
            else '예전 파일로 적용됨' end
order by 1;
