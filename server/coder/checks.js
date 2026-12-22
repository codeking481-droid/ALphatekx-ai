import { spawn } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { findContainerRuntime, runContainerCommand } from './container-runner.js'
import { cautiousExecPolicy } from '../governance/policy.js'

export const ALLOWED_CHECKS = ['test','lint','typecheck','build','check']
export async function readProjectScripts(projectPath){
  try{ const m=JSON.parse(await readFile(path.join(projectPath,'package.json'),'utf8')); return m.scripts||{} }
  catch(e){ if(e.code==='ENOENT') return {}; throw new Error('Project package.json is invalid.') }
}

const UNSAFE_CODE = /\b(?:process\.env|child_process|node:fs|node:net|node:http|node:https|node:dgram|eval\s*\(|new\s+Function|fetch\s*\(|XMLHttpRequest|WebSocket)\b/
const SAFE_NODE_TEST = /^node\s+(--experimental-strip-types\s+)?--test(?:\s+[\w./*-]+)?$/

async function listFiles(root, prefix=''){
  const out=[]
  let entries
  try{ entries=await readdir(path.join(root,prefix),{withFileTypes:true}) }catch{ return out }
  for(const entry of entries){
    if(['node_modules','dist','.git'].includes(entry.name)) continue
    const rel=prefix?`${prefix}/${entry.name}`:entry.name
    if(entry.isDirectory()) out.push(...await listFiles(root,rel))
    else if(entry.isFile()) out.push(rel)
  }
  return out
}

// A dependency-free project whose only test command is Node's built-in
// test runner (or Python unittest over stdlib-only code) can run on a
// safe alternate road when Docker/Podman is unavailable on the host:
// fixed argv (never the package script text), stripped environment,
// short timeout, cwd pinned to the project. Anything else still
// needs the network-disabled container.
export async function safeDependencyFreeTest(projectPath){
  const files=await listFiles(projectPath)
  const jsFiles=files.filter(f=>/\.(?:js|mjs|cjs|ts)$/.test(f))
  if(jsFiles.length){
    let manifest
    try{ manifest=JSON.parse(await readFile(path.join(projectPath,'package.json'),'utf8')) }catch{ return null }
    if(Object.keys(manifest.dependencies||{}).length||Object.keys(manifest.devDependencies||{}).length) return null
    const script=manifest.scripts?.test
    if(typeof script!=='string'||!SAFE_NODE_TEST.test(script.trim())) return null
    for(const file of jsFiles){
      const content=await readFile(path.join(projectPath,file),'utf8')
      if(UNSAFE_CODE.test(content)) return null
      for(const match of content.matchAll(/(?:from\s+|require\(\s*)['"]([^'"]+)['"]/g)){
        const spec=match[1]
        if(!spec.startsWith('node:')&&!spec.startsWith('./')&&!spec.startsWith('../')) return null
      }
    }
    return {kind:'node',stripTypes:script.includes('--experimental-strip-types')}
  }
  const pyFiles=files.filter(f=>f.endsWith('.py'))
  if(pyFiles.length&&pyFiles.some(f=>f.startsWith('tests/test_'))){
    if(files.some(f=>/^(?:requirements.*\.txt|pyproject\.toml|setup\.py)$/.test(f))) return null
    for(const file of pyFiles){
      const content=await readFile(path.join(projectPath,file),'utf8')
      if(/\b(?:os\.|subprocess|socket|urllib|requests|eval\s*\(|exec\s*\(|open\s*\()/.test(content)) return null
      for(const match of content.matchAll(/^\s*(?:from|import)\s+([a-zA-Z_][\w]*)/gm)){
        if(!['sys','unittest','pathlib'].includes(match[1])&&!pyFiles.some(f=>path.basename(f,'.py')===match[1])) return null
      }
    }
    return {kind:'python'}
  }
  return null
}

export async function runProjectChecks({projectPath,checks=['test'],signal,findRuntime=findContainerRuntime,runCommand=runContainerCommand,allowLocal=false,timeoutMs=240000}={}){
  if(allowLocal&&process.env.BIZ_ALLOW_LOCAL_CHECKS!=='1') throw new Error('Local host checks are disabled; use the sandbox container.')
  const wanted=[...new Set(checks)]; if(!wanted.length||wanted.some(c=>!ALLOWED_CHECKS.includes(c))) throw new Error(`Checks must be chosen from: ${ALLOWED_CHECKS.join(', ')}.`)
  const scripts=await readProjectScripts(projectPath)
  const safeTest=wanted.length===1&&wanted[0]==='test'?await safeDependencyFreeTest(projectPath):null
  const results=[]
  let road=null
  for(const name of wanted){
    if(typeof scripts[name]!=='string'&&!(name==='test'&&safeTest?.kind==='python')){
      results.push({name,status:'missing',exit_code:null,exec_policy:cautiousExecPolicy({command:`npm run ${name}`,allowlisted:true}),log:`No npm script named "${name}".`}); continue
    }
    const started=Date.now()
    try{
      let output
      if(allowLocal){ output=await runLocalNpm(projectPath,name,timeoutMs,signal); road='local' }
      else{
        const runtime=await findRuntime()
        if(!runtime){
          if(name==='test'&&safeTest){
            output=await runSafeTest(projectPath,safeTest,Math.min(timeoutMs,60000),signal)
            road='safe dependency-free test runner (sandbox unavailable)'
          }else{
            throw Object.assign(new Error('Sandbox checks need Docker/Podman access on the Oracle host; none is available to Biz right now.'),{code:'SANDBOX_UNAVAILABLE'})
          }
        }else{
          road='network-disabled sandbox container'
          const r=await runCommand(runtime,['run','--rm','--pull=missing','--network=none','--memory=1g','--cpus=1','--pids-limit=256','--cap-drop=ALL','--security-opt=no-new-privileges','--read-only','--tmpfs','/tmp:rw,nosuid,size=100m','--mount',`type=bind,source=${path.resolve(projectPath)},target=/workspace`,'--workdir','/workspace','--env','CI=true','node:22-alpine','npm','run',name],{signal,timeoutMs})
          output=r.output
        }
      }
      results.push({name,status:'passed',exit_code:0,duration_ms:Date.now()-started,exec_policy:cautiousExecPolicy({command:`npm run ${name}`,allowlisted:true}),log:String(output||'').slice(-8000)})
    }catch(e){ results.push({name,status:e.code==='SANDBOX_UNAVAILABLE'?'unavailable':'failed',exit_code:e.exitCode??null,duration_ms:Date.now()-started,exec_policy:cautiousExecPolicy({command:`npm run ${name}`,allowlisted:true}),log:String(e.output||e.message||e).slice(-8000)}) }
  }
  return {checks:results,passed:results.every(r=>r.status==='passed'),ran:results.filter(r=>['passed','failed'].includes(r.status)).length,exec_policy:{mode:'cautious',allowlist:ALLOWED_CHECKS,ask_on_miss:true,fallback:'deny'},...(road?{road}:{})}
}

function runSafeTest(cwd,safeTest,timeoutMs,signal){
  const command=safeTest.kind==='python'?'python3':process.execPath
  const args=safeTest.kind==='python'
    ?['-I','-m','unittest','discover','-s','tests','-v']
    :[...(safeTest.stripTypes?['--experimental-strip-types']:[]),'--test']
  return runFixed(command,args,cwd,timeoutMs,signal)
}
function runLocalNpm(cwd,name,timeoutMs,signal){
  return runFixed(process.platform==='win32'?'npm.cmd':'npm',['run',name],cwd,timeoutMs,signal)
}
function runFixed(command,args,cwd,timeoutMs,signal){
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd,windowsHide:true,env:{PATH:process.env.PATH,HOME:process.env.HOME,CI:'true'},stdio:['ignore','pipe','pipe']})
    let out=''; const add=c=>{out=(out+c.toString()).slice(-16000)}; child.stdout.on('data',add); child.stderr.on('data',add)
    const t=setTimeout(()=>{child.kill();reject(Object.assign(new Error(`Check timed out.`),{output:out}))},timeoutMs)
    signal?.addEventListener('abort',()=>child.kill(),{once:true})
    child.once('error',e=>{clearTimeout(t);e.output=out;reject(e)})
    child.once('close',code=>{clearTimeout(t); if(code===0)resolve(out); else reject(Object.assign(new Error(out.trim()||`${command} exited ${code}`),{exitCode:code,output:out}))})
  })
}
