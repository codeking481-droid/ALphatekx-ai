// Clean-UI audit: every route x 320/390/768/1440 (preview shell + mocked API,
// unauthenticated session for auth pages), screenshots + audit.json, plus the
// guest presence flow (no Typing before ask -> Typing -> Done -> Ready) and
// the sponsored box X appearing only after 20s. OUT env overrides output dir.
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const OUT=process.env.OUT||path.join(ROOT,'..','..','files','screenshots-clean-ui-audit-2026-12-23')
await mkdir(OUT,{recursive:true})
import { createRequire } from 'node:module'
const require=createRequire(path.join(ROOT,'package.json'))
const pw=require('playwright-core')
const { resolveChromiumExecutable } = await import(path.join(ROOT,'scripts/exam-viewport-check.mjs'))
const port=4187
const server=spawn(process.execPath,[path.join(ROOT,'node_modules/vite/bin/vite.js'),'--port',String(port),'--strictPort','--host','127.0.0.1'],{cwd:ROOT,detached:true,stdio:'ignore'})
const base=`http://127.0.0.1:${port}`
for(let i=0;i<80;i++){try{if((await fetch(base)).ok)break}catch{} await new Promise(r=>setTimeout(r,400))}
const browser=await pw.chromium.launch({executablePath:resolveChromiumExecutable(pw.chromium),args:['--no-sandbox']})

const mockBody=()=>JSON.stringify({
 items:[],conversations:[],projects:[],automations:[],workflows:[],runs:[],approvals:[],skills:[],memories:[],providers:[],plugins:[],keys:[],servers:[],campaigns:[],results:[],
 counts:{pending:0,total:0},services:{},connected:false,configured:false,enabled:false,
 user:{id:'preview',name:'UI Preview',full_name:'UI Preview',email:'preview@example.com',emailVerified:true},
 emailVerified:true,verificationRequired:false,ageConfirmed18:true,adsOptOut:false,plan:'free',
 settings:{theme:'system',accent:'default',design:'default',language_style:'simple'},
 theme:'system',accent:'default',design:'default',language_style:'simple',
 advertiser:null,isAdmin:false,admin:false,status:'ready',epochMs:Date.now(),
 conversation:{id:'preview-conversation',title:'Preview conversation',messages:[]},messages:[],
 nextCursor:null,cursor:null,hasMore:false,total:0,pending:0,
 pairing:null,paired:false,runner:{connected:false},gmail:{connected:false},oauth:{},
 coder:{configured:false},tavily:{configured:false},push:{enabled:false,supported:true},
 quota:null,usage:null,limits:{},features:{},ad:null
})

async function mockApi(page, opts={}){
 await page.route(url=>url.pathname.startsWith('/api/'), async route=>{
   const p=new URL(route.request().url()).pathname
   if(opts.guestFlow){
     if(p==='/api/guest/chat') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({job_id:'job-1',guest_token:'guest-token'})})
     if(p.startsWith('/api/guest/jobs/')){
       opts.polls=(opts.polls||0)+1
       if(opts.polls<4) return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({status:'running',progress:{message:'Biz is working…'}})})
       return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({status:'completed',result:{reply:'Here is a clean, complete answer for the audit. Biz finished and stopped typing.',results:[]}})})
     }
     if(p.includes('/api/ads/')) return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ad:{id:'house-1',advertiserName:'Alphatekx Digital',headline:'A clean website for your business',description:'See a free demo first. Pay only if you love it.',ctaLabel:'See how it works',clickUrl:'https://example.com',why:'House ad from Biz'}})})
   }
   if(p==='/api/auth/get-session') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({user:null,session:null})})
   return route.fulfill({status:200,contentType:'application/json',body:mockBody()})
 })
 await page.route(url=>url.hostname==='fonts.googleapis.com',route=>route.fulfill({status:200,contentType:'text/css',body:''}))
 await page.route(url=>!['127.0.0.1','localhost','fonts.googleapis.com'].includes(url.hostname),route=>route.abort())
}

const routes=[
 ['/','home',true],['/c/preview-conversation','conversation',true],['/history','history',true],['/settings','settings',true],['/connections','connections',true],['/approvals','approvals',true],['/skills','skills',true],['/memory','memory',true],['/projects','projects',true],['/automations','automations',true],['/agents','agents',true],['/exam-pack','exam-pack',true],
 ['/login','login',false],['/register','register',false],['/forgot-password','forgot-password',false],['/reset-password','reset-password',false],['/mfa','mfa',false],['/verify-email','verify-email',false],['/privacy','privacy',false],['/terms','terms',false],['/about','about',false],['/advertise','advertise',true],['/pair/TESTCODE','pair',true],['/try-biz','try-biz',false],['/no-such-page','not-found',false]
]
const viewports=[{name:'320',width:320,height:568},{name:'390',width:390,height:844},{name:'768',width:768,height:1024},{name:'1440',width:1440,height:900}]
const results=[]
for(const vp of viewports){
 const ctx=await browser.newContext({viewport:vp})
 const page=await ctx.newPage()
 let errors=[]
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,300))})
 page.on('pageerror',e=>errors.push('pageerror: '+String(e).slice(0,300)))
 await mockApi(page)
 for(const [route,slug,preview] of routes){
   errors=[]
   const url=`${base}${route}${preview?'?preview=1':''}`
   let navError=null
   await page.goto(url,{waitUntil:'domcontentloaded',timeout:20000}).catch(e=>navError=String(e).slice(0,200))
   await page.waitForFunction(()=>(document.body?.innerText||'').trim().length>20,null,{timeout:6000}).catch(()=>{})
   await page.waitForTimeout(350)
   const audit=await page.evaluate(()=>{
     const vw=innerWidth, vh=innerHeight
     const els=[...document.querySelectorAll('body *')]
     const visible=els.filter(el=>{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'})
     const offenders=[]
     for(const el of visible){
       const r=el.getBoundingClientRect()
       if(r.left<-2||r.right>vw+2){
         // ignore intentionally off-canvas drawer / hidden sidebar transforms if fully offscreen
         if(r.right<0||r.left>vw) continue
         offenders.push({tag:el.tagName.toLowerCase(),cls:String(el.className||'').slice(0,90),text:(el.innerText||el.getAttribute('aria-label')||'').trim().slice(0,60),left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width)})
         if(offenders.length>=8)break
       }
     }
     const clipped=[]
     for(const el of visible){
       if(el.children.length) continue
       const t=(el.innerText||'').trim(); if(!t) continue
       if(el.scrollWidth>el.clientWidth+2 && getComputedStyle(el).overflowX==='visible' && !el.className?.includes?.('truncate')){
         clipped.push({tag:el.tagName.toLowerCase(),text:t.slice(0,60),scrollWidth:el.scrollWidth,clientWidth:el.clientWidth})
         if(clipped.length>=5)break
       }
     }
     const smallTargets=[]
     for(const el of visible.filter(e=>e.matches('button,a,input,select,textarea,[role="button"]'))){
       const r=el.getBoundingClientRect()
       if(r.width>0&&r.height>0&&(r.height<32||r.width<24)){
         smallTargets.push({label:(el.getAttribute('aria-label')||el.innerText||el.tagName).trim().slice(0,50),w:Math.round(r.width),h:Math.round(r.height)})
         if(smallTargets.length>=8)break
       }
     }
     const headings=[...document.querySelectorAll('h1,h2')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.innerText.trim().slice(0,80)).slice(0,6)
     const text=(document.body?.innerText||'').replace(/\s+/g,' ').trim()
     return {url:location.pathname+location.search,overflowX:document.documentElement.scrollWidth-vw,bodyOverflowX:document.body.scrollWidth-vw,scrollH:document.documentElement.scrollHeight,headings,textLen:text.length,text:text.slice(0,220),blank:text.length<20,offenders,clipped,smallTargets,
       buttons:visible.filter(e=>e.matches('button')).length,links:visible.filter(e=>e.matches('a')).length}
   }).catch(e=>({error:String(e)}))
   await page.screenshot({path:`${OUT}/${slug}-${vp.name}.png`}).catch(()=>{})
   results.push({viewport:vp.name,route,navError,...audit,consoleErrors:[...new Set(errors)]})
   console.log(vp.name,route,'overflow',audit.overflowX,'blank',audit.blank,'err',errors.length,'off',audit.offenders?.length)
 }
 await ctx.close()
}

// Presence + ads functional flow (guest, 390)
const flow={steps:[]}
{
 const ctx=await browser.newContext({viewport:{width:390,height:844}})
 const page=await ctx.newPage(); const opts={guestFlow:true,polls:0}; await mockApi(page,opts)
 const errs=[]; page.on('pageerror',e=>errs.push(String(e)))
 await page.goto(`${base}/try-biz`,{waitUntil:'domcontentloaded'})
 await page.waitForTimeout(800)
 flow.steps.push({at:'before-ask',presence:(await page.locator('[role="status"]').allInnerTexts().catch(()=>[])),bodyHasTyping:(await page.locator('body').innerText()).includes('Typing')})
 await page.screenshot({path:`${OUT}/presence-before-ask-390.png`})
 const input=page.locator('textarea,input[type="text"]').last()
 await input.fill('Hello Biz, give me a short clean answer')
 await input.press('Enter').catch(async()=>{await page.locator('button[type="submit"]').last().click()})
 await page.waitForTimeout(700)
 flow.steps.push({at:'while-generating',statuses:await page.locator('[role="status"]').allInnerTexts().catch(()=>[]),text:(await page.locator('body').innerText()).slice(0,400)})
 await page.screenshot({path:`${OUT}/presence-typing-390.png`})
 await page.waitForFunction(()=>document.body.innerText.includes('clean, complete answer'),null,{timeout:15000}).catch(()=>{})
 await page.waitForTimeout(300)
 flow.steps.push({at:'answer-arrived',statuses:await page.locator('[role="status"]').allInnerTexts().catch(()=>[])})
 await page.screenshot({path:`${OUT}/presence-done-390.png`})
 // ads box
 const ad=page.locator('.biz-sponsored')
 flow.adVisible=await ad.isVisible().catch(()=>false)
 flow.adText=flow.adVisible?await ad.innerText():''
 flow.closeVisibleImmediately=await page.locator('[aria-label="Close sponsored card"]').isVisible().catch(()=>false)
 await page.screenshot({path:`${OUT}/ads-box-no-x-yet-390.png`})
 if(flow.adVisible){
   const t0=Date.now()
   await page.locator('[aria-label="Close sponsored card"]').waitFor({state:'visible',timeout:26000}).catch(()=>{})
   flow.closeAfterMs=Date.now()-t0
   flow.closeVisibleAfterWait=await page.locator('[aria-label="Close sponsored card"]').isVisible().catch(()=>false)
   await page.screenshot({path:`${OUT}/ads-box-x-after-20s-390.png`})
   if(flow.closeVisibleAfterWait){await page.locator('[aria-label="Close sponsored card"]').click(); await page.waitForTimeout(300); flow.adVisibleAfterClose=await ad.isVisible().catch(()=>false)}
 }
 await page.waitForTimeout(2200)
 flow.steps.push({at:'after-done-pulse',statuses:await page.locator('[role="status"]').allInnerTexts().catch(()=>[])})
 flow.errors=errs
 await ctx.close()
}
await browser.close(); try{process.kill(-server.pid,'SIGTERM')}catch{server.kill()}
await writeFile(`${OUT}/audit.json`,JSON.stringify({results,flow},null,2))
console.log('FLOW',JSON.stringify(flow,null,2))
const bad=results.filter(r=>r.blank||r.overflowX>1||r.offenders?.length||r.clipped?.length||r.consoleErrors?.length||r.navError||(!['/no-such-page','/forgot-password','/reset-password','/mfa','/verify-email'].includes(r.route)&&!r.url.startsWith(r.route)) ) // Google-only auth: those 4 redirect to /login by design
console.log('BAD',bad.length,'/',results.length)
for(const b of bad) console.log(JSON.stringify(b).slice(0,600))
