#!/usr/bin/env node
// Actual Chromium + built SPA, without a DB or external AI account.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
const delay = ms => new Promise(r => setTimeout(r,ms))
const candidates = [process.env.CHROME_PATH,'google-chrome','google-chrome-stable','chromium','chromium-browser'].filter(Boolean)
const chrome = candidates.find(p => spawnSync(p,['--version'],{stdio:'ignore'}).status===0)
if (!chrome) throw new Error('Chromium/Chrome executable required; configure CHROME_PATH. Browser smoke was not run.')
const profile = await mkdtemp(join(tmpdir(),'aurora-browser-'))
let browser, preview, ws
async function until(fn,label,ms=15000) {
  const end=Date.now()+ms
  while(Date.now()<end){try{const v=await fn();if(v)return v}catch{/* startup may not be ready */}await delay(100)}
  throw new Error('Timeout: '+label)
}
async function freePort(){
  const s=createServer()
  await new Promise((ok,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',ok)})
  const port=s.address().port
  await new Promise((ok,fail)=>s.close(e=>e?fail(e):ok()))
  return port
}
let seq=0
const pending=new Map(), exceptions=[]
function cdp(method,params={}) {
  return new Promise((ok,fail)=>{
    const id=++seq
    const timer=setTimeout(()=>{pending.delete(id);fail(new Error('CDP timeout: '+method))},10000)
    pending.set(id,{ok,fail,timer})
    ws.send(JSON.stringify({id,method,params}))
  })
}
async function evaluate(expression){
  const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)throw new Error('Browser evaluation failed')
  return r.result.value
}
async function checkRoute(origin,path,heading,extra){
  await cdp('Page.navigate',{url:origin+path})
  await until(()=>evaluate('location.pathname==='+JSON.stringify(path)+' && document.querySelector('+JSON.stringify(heading)+')?.textContent?.trim()'),'route '+path)
  if(extra)await extra()
  await cdp('Page.reload',{ignoreCache:true})
  await until(()=>evaluate('document.readyState==="complete" && location.pathname==='+JSON.stringify(path)+' && !!document.querySelector('+JSON.stringify(heading)+')'),'reload '+path)
  console.log('PASS browser route '+path+' and direct reload')
}

// Lay out every public route at phone-to-desktop widths and fail if the page (or
// anything in <main>) runs past the viewport. Elements inside an intentional
// horizontal scroller (table, raw payload, thread list, chips) are exempt: those
// scroll inside their own box by design.
const VIEWPORTS=[320,375,768,900,1024,1440,1920]
async function checkOverflow(origin,path){
  for(const width of VIEWPORTS){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<=900})
    await cdp('Page.navigate',{url:origin+path})
    await until(()=>evaluate('document.readyState==="complete"'),'load '+path+' at '+width)
    await delay(250)
    const result=await evaluate(`(() => {
      const scroller = (el) => {
        let p = el.parentElement
        while (p && p !== document.body) {
          const s = getComputedStyle(p)
          if (s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden') return true
          p = p.parentElement
        }
        return false
      }
      const offenders = Array.from(document.querySelectorAll('#main-content *')).filter((el) => {
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return false
        if (r.right <= window.innerWidth + 1) return false
        return !scroller(el)
      }).slice(0, 5).map((el) => el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ').join('.') : ''))
      return {
        scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        offenders,
      }
    })()`)
    assert.ok(result.scroll <= 1, path+' at '+width+'px scrolls sideways by '+result.scroll+'px')
    assert.equal(result.offenders.length, 0, path+' at '+width+'px overflows: '+result.offenders.join(', '))
  }
  await cdp('Emulation.clearDeviceMetricsOverride')
  console.log('PASS no horizontal overflow '+path+' at '+VIEWPORTS.join('/')+'px')
}
async function stop(child){
  if(!child||child.exitCode!==null)return
  const done=new Promise(r=>child.once('exit',r))
  child.kill('SIGTERM')
  await Promise.race([done,delay(1500)])
  if(child.exitCode===null){child.kill('SIGKILL');await Promise.race([done,delay(1000)])}
}
try{
  await readFile(resolve('dist/index.html'))
  const port=await freePort(), origin='http://127.0.0.1:'+port
  preview=spawn(process.execPath,[resolve('node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'ignore'})
  await until(async()=>{const r=await fetch(origin);return r.ok},'local preview')
  const flags=['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank']
  if(process.env.CI==='true'||process.getuid?.()===0) flags.unshift('--no-sandbox')
  browser=spawn(chrome,flags,{stdio:'ignore'})
  const debugPort=await until(async()=>Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'Chromium DevTools')
  const pages=await until(async()=>{const r=await fetch('http://127.0.0.1:'+debugPort+'/json/list');const list=await r.json();return list.find(x=>x.type==='page')},'page target')
  ws=new WebSocket(pages.webSocketDebuggerUrl)
  await new Promise((ok,fail)=>{const t=setTimeout(()=>fail(new Error('DevTools connection timeout')),5000);ws.addEventListener('open',()=>{clearTimeout(t);ok()},{once:true});ws.addEventListener('error',()=>{clearTimeout(t);fail(new Error('DevTools connection failed'))},{once:true})})
  ws.addEventListener('message',e=>{
    const m=JSON.parse(e.data)
    if(m.method==='Runtime.exceptionThrown')exceptions.push('uncaught browser exception')
    if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.fail(new Error('CDP command failed'));else p.ok(m.result)}
  })
  await cdp('Page.enable');await cdp('Runtime.enable')
  await checkRoute(origin,'/','#home-title')
  await checkRoute(origin,'/login','#login-title',async()=>{
    assert.equal(await evaluate('document.querySelector("#login-title").textContent.trim()'),'운영센터 로그인')
    assert.equal(await evaluate('!!document.querySelector("form button[type=submit]")'),true)
  })
  await checkRoute(origin,'/agent','#agent-title',async()=>{
    const controls=await evaluate('Array.from(document.querySelectorAll("button")).filter(b=>["작업 가져오기","다음 업무","결과 제출"].includes(b.textContent.trim())).map(b=>b.disabled)')
    assert.equal(controls.length,3);assert.ok(controls.every(Boolean),'unauthenticated actions must be disabled')
  })
  await checkRoute(origin,'/nonexistent-smoke-route','#nf-title')
  await checkOverflow(origin,'/')
  await checkOverflow(origin,'/login')
  await checkOverflow(origin,'/agent')
  await checkOverflow(origin,'/nonexistent-smoke-route')
  assert.equal(exceptions.length,0,'uncaught browser exceptions')
  console.log('PASS actual Chromium static SPA smoke; Auth/DB/REAL-APP are NOT verified.')
}finally{
  ws?.close()
  for(const p of pending.values()){clearTimeout(p.timer)}
  await stop(browser);await stop(preview);await rm(profile,{recursive:true,force:true,maxRetries:3})
}
