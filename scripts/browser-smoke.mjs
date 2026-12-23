#!/usr/bin/env node
// Actual Chromium + built SPA, without a DB or external AI account.
//
// UI-Verify (D-065) widens this smoke to the agreed responsive matrix and adds
// the two things a UI renewal can silently break without a unit test noticing:
// the light/dark palette cascade and the phone menu. It still says nothing about
// a signed-in session, a live database or a real AI app — see docs/TRACEABILITY.md.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { createServer as createViteServer, normalizePath } from 'vite'
const delay = ms => new Promise(r => setTimeout(r, ms))
const candidates = [process.env.CHROME_PATH,'google-chrome','google-chrome-stable','chromium','chromium-browser'].filter(Boolean)
// On Windows `--version` prints nothing and opens a browser window that never returns.
const usable = p => process.platform === 'win32' ? existsSync(p) : spawnSync(p,['--version'],{stdio:'ignore'}).status===0
const chrome = candidates.find(usable)
if (!chrome) throw new Error('Chromium/Chrome executable required; configure CHROME_PATH. Browser smoke was not run.')
const profile = await mkdtemp(join(tmpdir(),'aurora-browser-'))
let browser, preview, ws

// The agreed matrix (D-065): small phones through 1920px desktop. 900/901 sit on
// either side of the single phone breakpoint, where the shell swaps a bottom tab
// bar for a sidebar.
const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 900, height: 800 },
  { width: 901, height: 800 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]
const PHONE_BREAKPOINT = 900
const PHONE_TABS = ['홈','대화','업무','승인','메뉴']
const ROUTES = [
  { path: '/', heading: '#home-title' },
  { path: '/login', heading: '#login-title' },
  { path: '/agent', heading: '#agent-title' },
  { path: '/meeting-room', heading: '#page-title' },
  { path: '/entries', heading: '#page-title' },
  { path: '/nonexistent-smoke-route', heading: '#nf-title' },
]

let step = 'startup'
const pageErrors = []
const consoleWarnings = []
function fail(message) { throw new Error('[' + step + '] ' + message) }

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
const pending=new Map()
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
  if(r.exceptionDetails)throw new Error('Browser evaluation failed: '+expression.slice(0,120))
  return r.result.value
}
function describeRemote(m){
  const args=(m.params?.args??[]).map(a=>a.value ?? a.description ?? a.type).join(' ')
  return (m.params?.type ?? 'console')+': '+args
}

// ---------- page drive ----------
async function setViewport(viewport){
  await cdp('Emulation.setDeviceMetricsOverride',{
    width:viewport.width,height:viewport.height,deviceScaleFactor:1,
    screenWidth:viewport.width,screenHeight:viewport.height,
    mobile:viewport.width<=PHONE_BREAKPOINT,
  })
}
async function settle(path,heading,ms=120){
  await until(()=>evaluate('document.readyState==="complete" && location.pathname==='+JSON.stringify(path)+' && !!document.querySelector('+JSON.stringify(heading)+')'),'route '+path)
  await evaluate('document.fonts?document.fonts.ready.then(()=>true):true')
  await delay(ms)
}
async function open(path,heading){
  await cdp('Page.navigate',{url:origin+path})
  await settle(path,heading)
}
async function reload(path,heading){
  await cdp('Page.reload',{ignoreCache:true})
  await settle(path,heading)
}
async function click(selector){
  const box=await evaluate(`(() => {
    const el=document.querySelector(${JSON.stringify(selector)})
    if(!el) return null
    el.scrollIntoView({block:'center'})
    const r=el.getBoundingClientRect()
    return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}
  })()`)
  if(!box||box.w<=0||box.h<=0) fail('nothing clickable at '+selector)
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:box.x,y:box.y,button:'left',clickCount:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:box.x,y:box.y,button:'left',clickCount:1})
  await delay(150)
}
async function pressEscape(){
  const key={key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27}
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',...key})
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',...key})
  await delay(150)
}

// ---------- measurements ----------
// Anything in <main> that runs past the viewport fails, except content inside an
// intentional horizontal scroller (table, raw payload, chips): those scroll in
// their own box by design.
async function overflowReport(){
  return evaluate(`(() => {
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
      inner: window.innerWidth,
      offenders,
    }
  })()`)
}
// Which palette actually rendered: the token, the painted colour and the
// browser's own color-scheme. The token alone would pass even if a later rule
// overrode the body colour, so both are compared.
async function themeReport(){
  return evaluate(`(() => {
    const root = document.documentElement
    const body = getComputedStyle(document.body)
    const nums = (body.backgroundColor.match(/[0-9.]+/g) || []).map(Number)
    const [r,g,b] = nums
    const luminance = nums.length >= 3 ? (0.2126*r + 0.7152*g + 0.0722*b) / 255 : null
    const scheme = getComputedStyle(root).colorScheme || getComputedStyle(root).getPropertyValue('color-scheme')
    return {
      dataTheme: root.getAttribute('data-theme'),
      scheme: String(scheme).trim(),
      bg: body.backgroundColor,
      luminance,
      inkToken: getComputedStyle(root).getPropertyValue('--ink').trim(),
    }
  })()`)
}
async function shellReport(){
  return evaluate(`(() => {
    const sidebar = document.querySelector('#sidebar')
    const nav = document.querySelector('nav.bottom-nav')
    const r = nav ? nav.getBoundingClientRect() : null
    return {
      sidebar: Boolean(sidebar),
      bottomNavDisplay: nav ? getComputedStyle(nav).display : 'missing',
      tabs: Array.from(document.querySelectorAll('.bottom-nav .bottom-nav-link')).map(a => (a.textContent || '').trim()),
      bottomNavInViewport: r ? r.left >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && r.height > 0 : false,
      skipLink: Boolean(document.querySelector('a.skip-link[href="#main-content"]')),
    }
  })()`)
}

// ---------- route contracts ----------
// Only what the spec promises for an unauthenticated visitor with no public env
// configured: the page renders, its plain-HTML controls exist, and the actions
// that need a server stay disabled instead of pretending to work.
async function checkHomeContract(){
  const heading = await evaluate('document.querySelector("#home-title").textContent.trim()')
  assert.ok(heading.length > 0, 'home heading is empty')
}

async function checkMobileEntryPoints() {
  for (const viewport of VIEWPORTS.filter(({ width }) => width <= PHONE_BREAKPOINT)) {
    step = 'mobile entry points ' + viewport.width
    await setViewport(viewport)
    await open('/home', '#home-title')
    const header = await evaluate(`(() => {
      const head = document.querySelector('.home-head')
      const action = head.querySelector('a[href="/chat?compose=new"]')
      return { height: head.offsetHeight, tap: action?.offsetHeight ?? 0 }
    })()`)
    assert.ok(header.height <= 90, step + ': the home heading and action take more than two rows')
    assert.ok(header.tap >= 44, step + ': new request must be reachable as a touch target')
    await click('.home-head a')
    await settle('/chat', '#page-title')
    assert.equal(await evaluate('location.search'), '?compose=new')
    assert.equal(await evaluate('document.querySelector("#page-guide").offsetHeight'), 0)
    await click('.guide-toggle')
    assert.ok(await evaluate('document.querySelector("#page-guide a").getBoundingClientRect().height > 0'))
  }
  console.log('PASS mobile home action and expandable chat guide at all six mobile widths')
}
async function checkLoginContract(){
  const form = await evaluate(`(() => {
    const submit = document.querySelector('form button[type=submit]')
    return {
      heading: document.querySelector('#login-title').textContent.trim(),
      hasForm: Boolean(document.querySelector('form.form')),
      email: Boolean(document.querySelector('#login-email')),
      password: Boolean(document.querySelector('input[type=password]')),
      submit: Boolean(submit),
      submitDisabled: submit ? submit.disabled : null,
      envNote: Boolean(document.querySelector('#login-env-note')),
      labelled: Array.from(document.querySelectorAll('form label')).every(l => Boolean(l.getAttribute('for'))),
    }
  })()`)
  assert.equal(form.heading,'운영센터 로그인')
  assert.equal(form.hasForm,true,'login form missing')
  assert.equal(form.email,true,'login email field missing')
  assert.equal(form.password,true,'login password field missing')
  assert.equal(form.submit,true,'login submit button missing')
  assert.equal(form.submitDisabled,true,'login must not submit without public env')
  assert.equal(form.envNote,true,'login must say the public env is missing')
  assert.equal(form.labelled,true,'every login field needs a label')
}
async function checkAgentContract(){
  const agent = await evaluate(`(() => {
    const text = (b) => (b.textContent || '').trim()
    const named = Array.from(document.querySelectorAll('button'))
    return {
      heading: document.querySelector('#agent-title').textContent.trim(),
      actions: named.filter(b=>['작업 가져오기','다음 업무','결과 제출'].includes(text(b))).map(b=>b.disabled),
      unnamed: named.filter(b => !text(b) && !b.getAttribute('aria-label')).length,
      textarea: Boolean(document.querySelector('textarea')),
      textInputs: document.querySelectorAll('input[type=text], input[type=url]').length,
      status: document.body.textContent.includes('내 상태'),
      unlabelled: Array.from(document.querySelectorAll('#main-content input, #main-content textarea, #main-content select'))
        .filter((el) => el.type !== 'hidden')
        .filter((el) => !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.id && document.querySelector('label[for="' + el.id + '"]'))))
        .map((el) => el.tagName.toLowerCase() + '#' + (el.id || '?')),
    }
  })()`)
  assert.ok(agent.heading.includes('작업 가져오기'), 'agent heading changed')
  assert.equal(agent.actions.length,3,'agent actions missing')
  assert.ok(agent.actions.every(Boolean),'unauthenticated agent actions must be disabled')
  assert.equal(agent.unnamed,0,'every agent button needs an accessible name (§12.2)')
  assert.equal(agent.textarea,true,'agent needs a plain textarea for low-capability apps')
  assert.ok(agent.textInputs >= 1,'agent needs plain text inputs, not JSON-only fields')
  assert.equal(agent.status,true,'agent lost the 내 상태 section (§12.2)')
  assert.deepEqual(agent.unlabelled,[],'agent fields need labels (§12.2)')
}
async function checkNotFoundContract(){
  const nf = await evaluate(`(() => ({
    heading: document.querySelector('#nf-title').textContent.trim(),
    home: Array.from(document.querySelectorAll('a')).some(a => a.getAttribute('href') === '/' && a.textContent.includes('홈으로')),
  }))()`)
  assert.equal(nf.heading,'화면을 찾을 수 없습니다')
  assert.equal(nf.home,true,'404 page needs a way home')
}
const CONTRACTS = {
  '/': checkHomeContract,
  '/login': checkLoginContract,
  '/agent': checkAgentContract,
  '/meeting-room': async () => {
    assert.equal(await evaluate('document.querySelector("#page-title").textContent'), '에이전트 회의실')
    assert.ok(await evaluate('!!document.querySelector("#main-content [role=alert]")'), 'meeting room must explain the access gate')
    assert.equal(await evaluate('document.querySelectorAll(".room-seat").length'), 0)
  },
  '/entries': async () => {
    assert.equal(await evaluate('document.querySelector("#page-title").textContent'), '응모 리스트')
  },
  '/nonexistent-smoke-route': checkNotFoundContract,
}

// ---------- phases ----------
async function checkRoutes(){
  await setViewport({width:1280,height:800})
  for(const route of ROUTES){
    step = 'route '+route.path
    await open(route.path,route.heading)
    await CONTRACTS[route.path]()
    await reload(route.path,route.heading)
    await CONTRACTS[route.path]()
    console.log('PASS browser route '+route.path+' and direct reload')
  }
}
async function checkMatrix(){
  for(const route of ROUTES){
    for(const viewport of VIEWPORTS){
      const label = viewport.width+'×'+viewport.height
      step = label+' '+route.path
      await setViewport(viewport)
      await open(route.path,route.heading)
      const report = await overflowReport()
      assert.ok(report.scroll <= 1, route.path+' at '+label+'px scrolls sideways by '+report.scroll+'px')
      assert.equal(report.offenders.length,0,route.path+' at '+label+'px overflows: '+report.offenders.join(', '))
      if(route.path === '/'){
        const shell = await shellReport()
        assert.equal(shell.skipLink,true,'skip link missing')
        if(viewport.width <= PHONE_BREAKPOINT){
          assert.equal(shell.sidebar,false,label+'px: phone shell must not mount the sidebar')
          assert.equal(shell.bottomNavDisplay,'flex',label+'px: bottom tabs must be visible on a phone')
          assert.deepEqual(shell.tabs,PHONE_TABS,label+'px: bottom tabs changed')
          assert.equal(shell.bottomNavInViewport,true,label+'px: bottom tabs sit outside the viewport')
        }else{
          assert.equal(shell.sidebar,true,label+'px: desktop shell must mount the sidebar')
          assert.equal(shell.bottomNavDisplay,'none',label+'px: bottom tabs must be hidden on a desktop')
        }
      }
    }
    await setViewport({width:1280,height:800})
    console.log('PASS no horizontal overflow '+route.path+' at '+VIEWPORTS.map(v=>v.width+'×'+v.height).join(' / '))
  }
  await setViewport({width:1280,height:800})
}
// Both ways an operator reaches a palette: the operating-system preference and
// the explicit 라이트/다크 choice, which must win over the system either way.
async function applyPrefs(theme){
  await evaluate(`(() => {
    if(${JSON.stringify(theme)} === null){ localStorage.removeItem('aurora.preferences.v1'); return }
    localStorage.setItem('aurora.preferences.v1', JSON.stringify({ theme: ${JSON.stringify(theme)} }))
  })()`)
}
async function emulateScheme(value){
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value}]})
}
async function assertPalette(path,heading,expected,label){
  await reload(path,heading)
  await until(async()=>{
    const r = await themeReport()
    return r.dataTheme === expected.dataTheme
  },'theme attribute '+label+' on '+path)
  const report = await themeReport()
  assert.equal(report.dataTheme,expected.dataTheme,label+' on '+path+': data-theme is '+report.dataTheme)
  assert.ok(report.scheme.includes(expected.scheme),label+' on '+path+': color-scheme is '+report.scheme)
  if(expected.dark){
    assert.ok(report.luminance !== null && report.luminance < 0.2,label+' on '+path+': palette did not paint dark ('+report.bg+')')
  }else{
    assert.ok(report.luminance !== null && report.luminance > 0.85,label+' on '+path+': palette did not paint light ('+report.bg+')')
  }
}
async function checkThemes(){
  const cases = [
    { name:'system light', media:'light', theme:null, expect:{ dataTheme:null, scheme:'light', dark:false } },
    { name:'system dark', media:'dark', theme:null, expect:{ dataTheme:null, scheme:'dark', dark:true } },
    { name:'explicit light over system dark', media:'dark', theme:'light', expect:{ dataTheme:'light', scheme:'light', dark:false } },
    { name:'explicit dark over system light', media:'light', theme:'dark', expect:{ dataTheme:'dark', scheme:'dark', dark:true } },
  ]
  for(const route of ROUTES){
    await setViewport({width:390,height:844})
    step = 'theme '+route.path
    await open(route.path,route.heading)
    for(const item of cases){
      step = 'theme '+item.name+' '+route.path
      await emulateScheme(item.media)
      await applyPrefs(item.theme)
      await assertPalette(route.path,route.heading,item.expect,item.name)
    }
  }

  // The desktop shell's own control, not just the CSS: three presses walk
  // 시스템 → 라이트 → 다크 → 시스템 and the attribute follows each one.
  step = 'theme button'
  await setViewport({width:1280,height:800})
  await emulateScheme('light')
  await open('/','#home-title')
  await applyPrefs(null)
  await reload('/','#home-title')
  const labels = await evaluate('document.querySelector("button.theme-button")?.getAttribute("aria-label") ?? ""')
  assert.ok(labels.startsWith('테마: 시스템'),'theme button must say the current choice, got: '+labels)
  for(const expected of ['light','dark',null]){
    await click('button.theme-button')
    await until(async()=>{
      const r = await themeReport()
      return r.dataTheme === expected && (expected === null || r.scheme.includes(expected))
    },'theme button step '+expected)
    const report = await themeReport()
    assert.equal(report.dataTheme,expected,'theme button did not apply '+expected)
    assert.ok(expected === null ? report.luminance > 0.85 : (expected === 'dark' ? report.luminance < 0.2 : report.luminance > 0.85),'theme button did not repaint '+expected)
  }
  await emulateScheme('light')
  await applyPrefs(null)
  console.log('PASS light/dark palette from system preference and explicit choice on '+ROUTES.map(r=>r.path).join(', '))
}
// D-063's headline phone feature: five tabs, a fullscreen menu with all 22
// screens, Escape closing it and focus returning to the tab that opened it.
async function checkPhoneMenu(){
  step = 'phone menu'
  await setViewport({width:390,height:844})
  await emulateScheme('light')
  await applyPrefs(null)
  await open('/','#home-title')
  await click('.bottom-nav-menu')
  await until(()=>evaluate('!!document.querySelector("#mobile-menu")'),'phone menu opens')
  const menu = await evaluate(`(() => {
    const sheet = document.querySelector('#mobile-menu')
    return {
      dialog: sheet.getAttribute('role'),
      modal: sheet.getAttribute('aria-modal'),
      closeFocused: document.activeElement?.matches('.menu-close') ?? false,
      items: new Set(Array.from(sheet.querySelectorAll('a.nav-link')).map(a => a.getAttribute('href'))).size,
      scrollLocked: getComputedStyle(document.body).overflow,
      labelled: sheet.getAttribute('aria-label'),
      lastRowBottom: Math.max(...Array.from(sheet.querySelectorAll('.nav a.nav-link')).map(a => a.getBoundingClientRect().bottom)),
      editTop: sheet.querySelector('.menu-sheet-body > button')?.getBoundingClientRect().top ?? null,
    }
  })()`)
  assert.equal(menu.dialog,'dialog','phone menu needs role=dialog')
  assert.equal(menu.modal,'true','phone menu needs aria-modal')
  assert.equal(menu.labelled,'전체 메뉴')
  // Not the search box: focusing it would open the phone keyboard over the menu (A45).
  assert.equal(menu.closeFocused,true,'the close button must take focus when the menu opens')
  assert.ok(menu.editTop !== null && menu.editTop >= menu.lastRowBottom,'the favourites button must sit below the last menu row, not on it')
  assert.equal(menu.items,22,'phone menu must list the 15 admin menus + 7 tools')
  assert.ok(await evaluate('Boolean(document.querySelector(\'#mobile-menu a[href="/meeting-room"]\'))'), 'meeting room missing from mobile menu')
  assert.ok(await evaluate('Boolean(document.querySelector(\'#mobile-menu a[href="/entries"]\'))'), 'entries list missing from mobile menu')
  assert.equal(menu.scrollLocked,'hidden','menu must lock the page behind it')
  const overflow = await overflowReport()
  assert.ok(overflow.scroll <= 1,'open phone menu scrolls sideways by '+overflow.scroll+'px')
  await pressEscape()
  await until(()=>evaluate('!document.querySelector("#mobile-menu")'),'phone menu closes on Escape')
  const restored = await evaluate(`(() => ({
    focus: document.activeElement ? document.activeElement.getAttribute('aria-label') : null,
    expanded: document.querySelector('.bottom-nav-menu')?.getAttribute('aria-expanded'),
    scroll: getComputedStyle(document.body).overflow,
  }))()`)
  assert.equal(restored.focus,'메뉴 열기','focus must return to the tab that opened the menu')
  assert.equal(restored.expanded,'false','menu tab must report it is closed')
  assert.notEqual(restored.scroll,'hidden','page scroll must be restored')
  console.log('PASS phone menu 22 screens, close button focus, Escape close, focus return')
}

// ---------- compact row / detail sheet density (UI-Renewal, D-066) ----------
// The admin lists need a signed-in session, which this smoke does not have, so the
// density contract is measured on a probe that carries the real classes: a PC row
// is 52~60px, a phone row is at least 64px, a phone detail is the whole viewport
// and a desktop drawer sits against the right edge without widening the page.
async function compactReport(){
  return evaluate(`(() => {
    const existing = document.getElementById('aurora-compact-probe')
    if (existing) existing.remove()
    const host = document.createElement('div')
    host.id = 'aurora-compact-probe'
    host.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:0;overflow:visible'
    const phone = window.innerWidth <= 900
    host.innerHTML =
      '<ul class="compact-list"><li class="compact-item">' +
      '<button type="button" class="compact-row">' +
      '<span class="badge compact-status badge--wait">대기</span>' +
      '<span class="compact-main"><span class="compact-title">업무 제목 줄</span>' +
      '<span class="compact-meta"><span class="compact-meta-item">EXECUTE · 우선순위 80</span>' +
      '<span class="compact-meta-item">담당 Agent One</span>' +
      '<span class="compact-meta-item">12-12 09:20</span></span></span>' +
      '<span class="compact-open" aria-hidden="true">›</span></button></li></ul>' +
      '<aside class="detail-sheet ' + (phone ? 'detail-sheet--phone' : 'detail-sheet--drawer') + '">' +
      '<header class="detail-sheet-head"><div class="detail-sheet-titles">' +
      '<h2 class="detail-sheet-title">상세 제목</h2></div></header>' +
      '<div class="detail-sheet-body">본문</div></aside>'
    // Real sheets render inside the page content; probing there measures the same
    // containing block the admin screens use.
    ;(document.querySelector('#main-content') || document.body).appendChild(host)
    // The drawer slides in (170ms). Measuring mid-animation would report the
    // entrance transform as if it were the resting geometry, so finish first.
    try { for (const animation of host.getAnimations({ subtree: true })) animation.finish() } catch { /* no animation support */ }
    const row = host.querySelector('.compact-row').getBoundingClientRect()
    const sheet = host.querySelector('.detail-sheet').getBoundingClientRect()
    const result = {
      phone,
      rowHeight: Math.round(row.height),
      rowWidth: Math.round(row.width),
      sheetWidth: Math.round(sheet.width),
      sheetHeight: Math.round(sheet.height),
      sheetRight: Math.round(sheet.right),
      sheetLeft: Math.round(sheet.left),
      sheetTop: Math.round(sheet.top),
      scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clientWidth: document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
      bodyRight: document.body.getBoundingClientRect().right,
    }
    host.remove()
    return result
  })()`)
}
async function checkCompact(){
  for(const viewport of VIEWPORTS){
    const label = viewport.width+'×'+viewport.height
    step = 'compact '+label
    await setViewport(viewport)
    await open('/','#home-title')
    const report = await compactReport()
    if(report.phone){
      assert.ok(report.rowHeight >= 64, label+'px: a phone compact row must be at least 64px, got '+report.rowHeight)
      assert.ok(report.rowHeight <= 84, label+'px: a phone compact row must stay compact, got '+report.rowHeight)
      assert.ok(Math.abs(report.sheetWidth - report.clientWidth) <= 1, label+'px: a phone detail must fill the width')
      assert.ok(report.sheetHeight >= viewport.height - 2, label+'px: a phone detail must be 100dvh, got '+report.sheetHeight)
      assert.ok(report.sheetTop <= 1, label+'px: a phone detail must start at the top')
    }else{
      assert.ok(report.rowHeight >= 52 && report.rowHeight <= 60, label+'px: a PC compact row is 52~60px, got '+report.rowHeight)
      assert.ok(report.sheetWidth > 200, label+'px: drawer width is '+report.sheetWidth)
      // 46vw is resolved against the viewport including the scrollbar gutter.
      assert.ok(report.sheetWidth <= Math.round(viewport.width * 0.42) + 1, label+'px: drawer wider than 42vw ('+report.sheetWidth+')')
      assert.ok(report.sheetWidth <= 521, label+'px: drawer wider than 520px ('+report.sheetWidth+')')
      // The drawer takes the right-hand column and its right edge is the layout
      // viewport's right edge (a gutter of a few px is the headless scrollbar).
      assert.ok(
        report.sheetLeft >= report.clientWidth - report.sheetWidth - 24,
        label+'px: drawer is not docked to the right '+JSON.stringify(report),
      )
      assert.ok(
        Math.abs(report.sheetRight - report.clientWidth) <= 2,
        label+'px: drawer right edge is not the viewport edge '+JSON.stringify(report),
      )
      assert.ok(report.sheetHeight >= viewport.height - 2, label+'px: drawer height is '+report.sheetHeight)
    }
    assert.ok(report.scroll <= 1, label+'px: compact probe scrolls sideways by '+report.scroll+'px')
  }
  await setViewport({width:1280,height:800})
  console.log('PASS compact row 52~60px / phone 64px+ and detail sheet (phone 100dvh, PC right drawer) at '+VIEWPORTS.map(v=>v.width+'×'+v.height).join(' / '))
}

// The static smoke above covers signed-out entry points. These screens need a
// session and records, so mount the actual routes with a test-only RPC client.
async function checkReadingAndForms() {
  const clientModule = normalizePath(resolve('src/lib/supabase.ts'))
  const server = await createViteServer({
    envDir: false,
    envPrefix: 'AURORA_SMOKE_',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://fixture.invalid'),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_layout_fixture'),
    },
    plugins: [{
      name: 'browser-layout-fixture', enforce: 'pre',
      load(id) {
        if (id === clientModule) return readFile(resolve('tests/browser/layout-client.mjs'), 'utf8')
      },
    }],
    cacheDir: join(profile, 'vite-cache'),
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    logLevel: 'error',
  })
  try {
    await server.listen()
    const fixtureOrigin = server.resolvedUrls.local[0]
    const visit = (path) => cdp('Page.navigate', { url: new URL(path, fixtureOrigin).href })
    for (const viewport of VIEWPORTS) {
      const phone = viewport.width <= PHONE_BREAKPOINT
      step = 'signed-in layout ' + viewport.width
      await setViewport(viewport)
      await visit('/chat')
      await settle('/chat', '.thread-button')
      if (phone) await click('.thread-button')
      await until(() => evaluate('!!document.querySelector(".timeline-text")'), 'thread message')
      const chat = await evaluate(`(() => {
        const lines = (node, start, end) => {
          const range = document.createRange()
          range.setStart(node, start)
          range.setEnd(node, end)
          return range.getClientRects().length
        }
        const title = document.querySelector('#thread-view-title').firstChild
        const back = document.querySelector('.chat-back')?.firstChild
        const paragraph = document.querySelector('.timeline-text')
        return {
          splitWords: Array.from(title.textContent.matchAll(/[가-힣]{2,}/g))
            .filter(m => lines(title, m.index, m.index + m[0].length) > 1).map(m => m[0]),
          backLines: back ? lines(back, 0, back.length) : 0,
          textOverflow: paragraph.scrollWidth - paragraph.clientWidth,
          duplicateTaskTitle: !!document.querySelector('.thread-head .card-meta'),
          editorHeight: document.querySelector('.composer-bar')?.offsetHeight ?? 0,
        }
      })()`)
      assert.deepEqual(chat.splitWords, [], step + ': split Korean word in thread title')
      assert.equal(chat.duplicateTaskTitle, false, step + ': task title repeated under heading')
      assert.ok(chat.textOverflow <= 1, step + ': URL overflows the paragraph')
      if (phone) {
        assert.equal(chat.backLines, 1, step + ': back button wraps')
        assert.ok(chat.editorHeight >= 44 && chat.editorHeight <= 64, step + ': closed editor size')
        await click('.composer-bar > summary')
        assert.ok(await evaluate(`(() => {
          const editor = document.querySelector('.composer-bar[open]')
          if (!editor) return false
          const toggle = editor.querySelector('summary').getBoundingClientRect()
          return toggle.top >= document.querySelector('.topbar').getBoundingClientRect().bottom &&
            toggle.bottom < document.querySelector('.bottom-nav').getBoundingClientRect().top
        })()`), step + ': opening a docked editor must bring it into view')
      }
      await visit('/agents')
      await settle('/agents', '.compact-row')
      await click('.compact-row')
      await until(() => evaluate('!!document.querySelector("#agent-password-confirm")'), 'password form')
      const gaps = await evaluate(`(() => {
        const rect = (el) => el.getBoundingClientRect()
        const input = document.querySelector('#agent-password-confirm')
        const primary = input.form.querySelector('button[type=submit]')
        const nav = document.querySelector('nav.related-links')
        const links = Array.from(nav.querySelectorAll('a'), rect)
        return {
          fields: rect(input.labels[0]).top - rect(document.querySelector('#agent-password-new')).bottom,
          save: rect(primary).top - rect(input).bottom,
          nav: rect(nav).top - rect(primary).bottom,
          targets: [rect(primary), ...links].map(r => r.height),
          betweenLinks: links.slice(1).map((r,i) => Math.max(r.top - links[i].bottom, r.left - links[i].right)),
        }
      })()`)
      assert.ok(gaps.fields >= 12 && gaps.save >= 12 && gaps.nav >= 12, step + ': form groups touch')
      assert.ok(gaps.targets.every(h => h >= 44), step + ': undersized action')
      assert.ok(gaps.betweenLinks.every(gap => gap >= 8), step + ': adjacent links touch')
    }
    console.log('PASS signed-in MOCK chat word/URL wrapping and account form action spacing at all 9 widths')
  } finally {
    await server.close()
  }
}

async function stop(child){
  if(!child||child.exitCode!==null)return
  const done=new Promise(r=>child.once('exit',r))
  child.kill('SIGTERM')
  await Promise.race([done,delay(1500)])
  if(child.exitCode===null){child.kill('SIGKILL');await Promise.race([done,delay(1000)])}
}
let origin
try{
  await readFile(resolve('dist/index.html'))
  const port=await freePort(); origin='http://127.0.0.1:'+port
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
    if(m.method==='Runtime.exceptionThrown'){
      const d=m.params?.exceptionDetails
      pageErrors.push(step+' · uncaught '+(d?.exception?.description ?? d?.text ?? 'browser exception').split('\n')[0])
    }
    if(m.method==='Runtime.consoleAPICalled'){
      if(m.params.type==='error') pageErrors.push(step+' · '+describeRemote(m))
      if(m.params.type==='warning') consoleWarnings.push(step+' · '+describeRemote(m))
    }
    if(m.method==='Log.entryAdded' && m.params.entry.level==='error'){
      pageErrors.push(step+' · '+(m.params.entry.source??'log')+': '+(m.params.entry.text??''))
    }
    if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.fail(new Error('CDP command failed: '+m.error.message));else p.ok(m.result)}
  })
  await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Log.enable')
  await checkRoutes()
  await checkMatrix()
  await checkMobileEntryPoints()
  await checkThemes()
  await checkPhoneMenu()
  await checkCompact()
  await checkReadingAndForms()
  if(consoleWarnings.length > 0) console.log('NOTE '+consoleWarnings.length+' console warning(s), first: '+consoleWarnings[0])
  assert.deepEqual(pageErrors,[],'console/page errors:\n'+pageErrors.join('\n'))
  console.log('PASS actual Chromium static SPA smoke: '+ROUTES.length+' routes × '+VIEWPORTS.length+' viewports, light/dark palette, phone menu. Auth/DB/REAL-APP are NOT verified.')
}finally{
  ws?.close()
  for(const p of pending.values()){clearTimeout(p.timer)}
  await stop(browser);await stop(preview);await rm(profile,{recursive:true,force:true,maxRetries:3})
}
