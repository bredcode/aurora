// @vitest-environment node
import { afterAll,beforeAll,describe,expect,it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync,readdirSync } from 'node:fs'
import { join } from 'node:path'
let db:PGlite
beforeAll(async()=>{db=await PGlite.create();await db.exec(`create role anon nologin;create role authenticated nologin;create role service_role nologin;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);const d=join(process.cwd(),'supabase','migrations');for(const f of readdirSync(d).filter(n=>n.endsWith('.sql')).sort())await db.exec(readFileSync(join(d,f),'utf8'));await db.exec("insert into app_private.entities(role,kind,name,handle) values('admin','human','Owner','owner'),('agent','agent','Worker','worker')")})
afterAll(async()=>{await db?.close()})
async function reliability(){const r=await db.query<{score:string}>("select app_private.claim_reliability(e)::text as score from app_private.entities e where handle='worker'");return Number(r.rows[0].score)}
describe('A06 measured reliability',()=>{it('uses neutral for absent/estimated and shrinks measured samples',async()=>{
 expect(await reliability()).toBe(50)
 const add=async(sample:number,measurement:string)=>db.query(`insert into app_private.evaluations(subject_agent_id,evaluator_entity_id,period_start,period_end,items,total_score,measured_weight,coverage,sample_size,evidence)
 select s.id,a.id,now()-interval '2 days',now()-interval '1 minute',jsonb_build_array(jsonb_build_object('key','accuracy','score',25,'weight',25,'measurement',$2::text)),25,25,0.25,$1,'[{"reportId":"fixture"}]'::jsonb from app_private.entities s cross join app_private.entities a where s.handle='worker' and a.handle='owner'`,[sample,measurement])
 await add(30,'estimated');expect(await reliability()).toBe(50)
 await db.exec('delete from app_private.evaluations')
 await add(3,'measured');expect(await reliability()).toBe(51.25)
 await db.exec('delete from app_private.evaluations')
 await add(30,'measured');expect(await reliability()).toBe(62.5)
})})
