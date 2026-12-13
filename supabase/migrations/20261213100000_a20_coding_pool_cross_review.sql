-- A20 — 코딩 로드밸런싱(머스크 + 뮤즈)과 교차검증(자기가 쓴 코드는 자기가 리뷰하지 않는다)
--
-- 사용자 지시(2026-12-13): "뮤즈들도 코딩하게하자 두개 로드밸런싱걸어서 …
--   머스크 a 뮤즈 b 뮤즈 c 면 b 가 코딩시 a c 가 리뷰할 수 있게, c 가 코딩시 a b,
--   a 가 코딩시 b c 가 리뷰하게 교차검증되게 해줘. 그리고 정준하 정형돈 부이야"
--
-- 바뀌는 것
--   1) 역량: 뮤즈(js·kn)에게 코딩 역량(develop·code_change·pr_create·bug_fix)을 더하고,
--      머스크(msk)에게 뮤즈 리뷰 역량(code_review_muse)을 더한다. 그래서 코딩 일감은
--      msk·js·kn 이, 뮤즈 풀 리뷰 일감은 msk·js·kn 이 함께 가져갈 수 있다(선착순 로드밸런싱).
--      부이(jhd·jjh)·큐·키링은 역량을 건드리지 않으므로 코딩·뮤즈 리뷰를 가져갈 수 없다.
--   2) 판정: `claim_task_eligible` 이 리뷰 일감(`code_review_muse`/`code_review_cue`)에서
--      **그 코드를 쓴 실행자 본인**을 수령 단계에서 거절한다.
--      리뷰 대상 코드의 작성자는 다음 순서로 찾는다.
--        (a) 선행(depends_on) 중 코딩 역량 일감 전부의 claimed_by / assigned_to
--        (b) (a) 가 없으면 payload.fixTaskId·codingTaskId·targetTaskId 가 가리키는 코딩 일감
--        (c) (b) 도 없으면 부모 일감(parent_task_id)이 코딩 일감일 때 그 실행자
--        (d) 그래도 없으면 같은 PR(payload.prNumber)의 가장 최근 코딩 일감 실행자
--      관리자(role='admin')는 사람의 최종 판단이므로 예외로 둔다(기존 규칙과 같다).
--   3) 조회: 같은 PR 의 코딩 일감을 찾을 수 있게 `payload->>'prNumber'` 부분 인덱스를 둔다.
--
-- 바꾸지 않는 것: 테이블 구조·RLS·다른 RPC(v1_claim_task·v1_claim_next_task 본문은 A02/A06/A19 그대로),
-- 공개 RPC 표면. 이 마이그레이션은 app_private 헬퍼 4개와 claim_task_eligible 하나만 만진다.

begin;

-- ---------------------------------------------------------------------------
-- 0) 역량 부여 (데이터 마이그레이션, 재실행해도 같다)
-- ---------------------------------------------------------------------------
-- 뮤즈 2명: 코딩 역량을 더한다(이미 있으면 그대로).
update app_private.entities e
   set meta = jsonb_set(
         e.meta,
         '{capabilities}',
         (
           select jsonb_agg(c order by c)
             from (
               select distinct c
                 from (
                   select value as c from jsonb_array_elements_text(coalesce(e.meta -> 'capabilities', '[]'::jsonb))
                   union all
                   select unnest(array['develop', 'code_change', 'pr_create', 'bug_fix']::text[])
                 ) u
             ) s
         ),
         true
       ),
       version = e.version + 1,
       updated_at = now()
 where e.kind = 'agent'
   and e.handle in ('js', 'kn')
   and not (coalesce(e.meta -> 'capabilities', '[]'::jsonb) ?& array['develop', 'code_change', 'pr_create']::text[]);

-- 머스크: 뮤즈가 코딩한 PR 을 리뷰할 수 있게 code_review_muse 를 더한다.
update app_private.entities e
   set meta = jsonb_set(
         e.meta,
         '{capabilities}',
         (
           select jsonb_agg(c order by c)
             from (
               select distinct c
                 from (
                   select value as c from jsonb_array_elements_text(coalesce(e.meta -> 'capabilities', '[]'::jsonb))
                   union all
                   select 'code_review_muse'::text
                 ) u
             ) s
         ),
         true
       ),
       version = e.version + 1,
       updated_at = now()
 where e.kind = 'agent'
   and e.handle = 'msk'
   and not (coalesce(e.meta -> 'capabilities', '[]'::jsonb) ? 'code_review_muse');

-- 같은 역량을 바인딩 meta 에도 맞춘다(화면·감사에서 에이전트와 바인딩이 같은 값을 보이게).
update app_private.entities b
   set meta = jsonb_set(
         b.meta,
         '{capabilities}',
         (
           select jsonb_agg(c order by c)
             from (
               select distinct c
                 from (
                   select value as c from jsonb_array_elements_text(coalesce(b.meta -> 'capabilities', '[]'::jsonb))
                   union all
                   select unnest(array['develop', 'code_change', 'pr_create', 'bug_fix']::text[])
                 ) u
             ) s
         ),
         true
       ),
       version = b.version + 1,
       updated_at = now()
  from app_private.entities a
 where b.kind = 'binding'
   and b.agent_id = a.id
   and a.handle in ('js', 'kn')
   and not (coalesce(b.meta -> 'capabilities', '[]'::jsonb) ?& array['develop', 'code_change', 'pr_create']::text[]);

update app_private.entities b
   set meta = jsonb_set(
         b.meta,
         '{capabilities}',
         (
           select jsonb_agg(c order by c)
             from (
               select distinct c
                 from (
                   select value as c from jsonb_array_elements_text(coalesce(b.meta -> 'capabilities', '[]'::jsonb))
                   union all
                   select 'code_review_muse'::text
                 ) u
             ) s
         ),
         true
       ),
       version = b.version + 1,
       updated_at = now()
  from app_private.entities a
 where b.kind = 'binding'
   and b.agent_id = a.id
   and a.handle = 'msk'
   and not (coalesce(b.meta -> 'capabilities', '[]'::jsonb) ? 'code_review_muse');

-- ---------------------------------------------------------------------------
-- 1) 판정 헬퍼
-- ---------------------------------------------------------------------------
-- "코드를 바꾸는 일감"의 역량 집합. 코드에서 한 곳으로 모아 두어
-- 일감을 만드는 쪽(도우미·총괄)과 판정하는 쪽이 같은 기준을 쓴다.
create or replace function app_private.coding_capabilities()
returns text[]
language sql immutable
set search_path = ''
as $$
  select array['develop', 'code_change', 'pr_create', 'bug_fix']::text[];
$$;

create or replace function app_private.review_capabilities()
returns text[]
language sql immutable
set search_path = ''
as $$
  select array['code_review_muse', 'code_review_cue']::text[];
$$;

create or replace function app_private.is_coding_task(p_task app_private.tasks)
returns boolean
language sql stable
set search_path = ''
as $$
  select p_task.required_capabilities && app_private.coding_capabilities();
$$;

-- 교차검증 대상 일감인가 — 리뷰 역량(code_review_muse·code_review_cue)을 요구하는 일감.
--   P4 의 VERIFY 자기검증 금지는 제출 시점(`SELF_VERIFICATION_NOT_INDEPENDENT`)에 그대로 두고,
--   여기서는 PR 리뷰 풀 일감만 수령 단계에서 막는다(기존 계약을 바꾸지 않는다).
create or replace function app_private.is_cross_review_task(p_task app_private.tasks)
returns boolean
language sql stable
set search_path = ''
as $$
  select p_task.required_capabilities && app_private.review_capabilities();
$$;

-- 리뷰 대상 코드를 쓴 실행자들. 리뷰 일감이 아니면 빈 배열.
create or replace function app_private.review_coding_authors(p_task app_private.tasks)
returns uuid[]
language sql stable
set search_path = ''
as $$
with dep as (
  -- (a) 선행 코딩 일감 전부 — 의존이 남아 있으면 그 일감이 리뷰 대상이다.
  select coalesce(d.claimed_by, d.assigned_to) as author_id
    from unnest(p_task.depends_on) as dep(id)
    join app_private.tasks d on d.id = dep.id
   where d.required_capabilities && app_private.coding_capabilities()
),
vt as (
  -- 검증 일감(VERIFY)은 검증 대상 일감을 직접 가리킬 수 있다 — 그 실행자가 검증자 본인인지 본다.
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and p_task.kind = 'VERIFY'
     and c.id = p_task.verification_target_task_id
),
pay as (
  -- (b) payload 가 직접 가리키는 코딩 일감(fixTaskId·codingTaskId·targetTaskId).
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and not exists (select 1 from vt)
     and c.required_capabilities && app_private.coding_capabilities()
     and c.id in (
       nullif(p_task.payload ->> 'fixTaskId', '')::uuid,
       nullif(p_task.payload ->> 'codingTaskId', '')::uuid,
       nullif(p_task.payload ->> 'targetTaskId', '')::uuid
     )
),
par as (
  -- (c) 부모가 코딩 일감 — 충돌 해결처럼 코딩 일감 아래에 리뷰 자식이 붙는 모양.
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and not exists (select 1 from vt)
     and not exists (select 1 from pay)
     and c.id = p_task.parent_task_id
     and c.id <> p_task.id
     and c.required_capabilities && app_private.coding_capabilities()
),
same_pr as (
  -- (d) 같은 PR 의 가장 최근 코딩 일감 — 자동 해제로 depends_on 이 비워진 뒤의 안전망.
  select coalesce(c.claimed_by, c.assigned_to) as author_id
    from app_private.tasks c
   where not exists (select 1 from dep)
     and not exists (select 1 from vt)
     and not exists (select 1 from pay)
     and not exists (select 1 from par)
     and coalesce(p_task.payload ->> 'prNumber', '') ~ '^[0-9]+$'
     and c.payload ->> 'prNumber' = p_task.payload ->> 'prNumber'
     and c.id <> p_task.id
     and c.required_capabilities && app_private.coding_capabilities()
     and (c.claimed_by is not null or c.assigned_to is not null)
   order by c.updated_at desc, c.created_at desc
   limit 1
)
select coalesce(array_agg(distinct a order by a), '{}'::uuid[])
  from (
    select author_id as a from dep
    union all select author_id from vt
    union all select author_id from pay
    union all select author_id from par
    union all select author_id from same_pr
  ) s
 where a is not null;
$$;

-- ---------------------------------------------------------------------------
-- 2) 수령 판정 — A02 본문에 교차검증 조건 하나만 더한다.
-- ---------------------------------------------------------------------------
create or replace function app_private.claim_task_eligible(p_entity app_private.entities, p_task app_private.tasks)
returns boolean
language sql stable
set search_path = ''
as $$
  select p_task.status = 'open'
    and p_entity.role in ('admin','agent')
    and p_entity.status = 'active'
    and (p_task.assigned_to is null or p_task.assigned_to = p_entity.id or p_entity.role = 'admin')
    and p_task.risk <> 'BLOCKED'
    and not exists (
      select 1 from unnest(p_task.depends_on) dep(id)
      left join app_private.tasks d on d.id = dep.id
      where d.id is null or not (d.status = 'done' or
        (p_task.kind = 'VERIFY' and d.id = p_task.verification_target_task_id and d.status = 'submitted'))
    )
    -- A20 교차검증: 리뷰 일감은 리뷰 대상 코드를 쓴 실행자가 가져갈 수 없다.
    --   A(머스크)가 코딩 → B·C(뮤즈)만, B 가 코딩 → A·C 만, C 가 코딩 → A·B 만.
    and (
      not app_private.is_cross_review_task(p_task)
      or p_entity.role = 'admin'
      or not (p_entity.id = any (app_private.review_coding_authors(p_task)))
    )
    and (
      p_entity.role = 'admin' or cardinality(p_task.required_capabilities) = 0
      or (jsonb_typeof(p_entity.meta -> 'capabilities') = 'array'
          and (p_entity.meta -> 'capabilities') ?& p_task.required_capabilities)
      or exists (
        select 1 from app_private.entities b
        where b.kind = 'binding' and b.agent_id = p_entity.id and b.status = 'active'
          and b.lifecycle in ('candidate','probation','active','reserve')
          and not b.user_disabled
          and b.availability not in ('quota_exhausted_confirmed','connection_error_confirmed','blocked')
          and jsonb_typeof(b.meta -> 'capabilities') = 'array'
          and (b.meta -> 'capabilities') ?& p_task.required_capabilities
      )
    );
$$;

revoke all on function app_private.coding_capabilities() from public, anon, authenticated;
revoke all on function app_private.review_capabilities() from public, anon, authenticated;
revoke all on function app_private.is_coding_task(app_private.tasks) from public, anon, authenticated;
revoke all on function app_private.is_cross_review_task(app_private.tasks) from public, anon, authenticated;
revoke all on function app_private.review_coding_authors(app_private.tasks) from public, anon, authenticated;
revoke all on function app_private.claim_task_eligible(app_private.entities, app_private.tasks) from public, anon, authenticated;

-- 같은 PR 의 최근 코딩 일감을 찾는 조회(payload->>'prNumber')를 빠르게 한다.
create index if not exists tasks_pr_number_idx
  on app_private.tasks ((payload ->> 'prNumber'));

commit;
