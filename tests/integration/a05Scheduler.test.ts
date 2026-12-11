// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync,readdirSync } from 'node:fs'
import { join } from 'node:path'
let db:PGlite
const uid='11111111-1111-4111-8111-111111111111'
beforeAll(async()=>{db=await PGlite.create();await db.exec(`create role anon nologin;create role authenticated nologin;create role service_role nologin;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`)
 const dir=join(process.cwd(),'supabase','migrations');for(const file of readdirSync(dir).filter(n=>n.endsWith('.sql')).sort())await db.exec(readFileSync(join(dir,file),'utf8'))
 await db.exec(`insert into auth.users values('${uid}','admin@example.test');insert into app_private.entities(auth_user_id,role,kind,name) values('${uid}','admin','human','Owner');set request.jwt.claim.sub='${uid}';`)
})
afterAll(async()=>{await db?.close()})
async function rpc(sql:string){const r=await db.query<{r:{ok:boolean;data:{created?:number;id?:string;version?:number}}}>(`select ${sql} as r`);return r.rows[0].r}
describe('A05 read-only schedule',()=>{it('collapses missed runs and does not duplicate an occurrence',async()=>{
 for(let i=0;i<22;i++)expect((await rpc("public.v1_save_read_schedule(null,'Future','read only',60,now()+interval '3 days',true,null)")).ok).toBe(true)
 const made=await rpc("public.v1_save_read_schedule(null,'Daily','read only',60,now()-interval '3 hours',true,null)");expect(made.ok).toBe(true)
 expect((await rpc('public.v1_read_schedule_tick(20)')).data.created).toBe(1)
 expect((await rpc('public.v1_read_schedule_tick(20)')).data.created).toBe(0)
 expect((await db.query("select id from app_private.tasks where payload->>'source'='read_schedule'")).rows).toHaveLength(1)
 const stopped=await rpc(`public.v1_save_read_schedule('${made.data.id}','Daily','read only',60,now()-interval '1 hour',false,1)`);expect(stopped.ok).toBe(true)
 expect((await rpc('public.v1_read_schedule_tick(20)')).data.created).toBe(0)
})})
