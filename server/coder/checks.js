import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { findContainerRuntime, runContainerCommand } from './container-runner.js'

export const ALLOWED_CHECKS = ['test','lint','typecheck','build','check']
export async function readProjectScripts(projectPath){
  try{ const m=JSON.parse(await readFile(path.join(projectPath,'package.json'),'utf8')); return m.scripts||{} }
  catch(e){ if(e.code==='ENOENT') return {}; throw new Error('Project package.json is invalid.') }
}
export async function runProjectChecks({projectPath,checks=['test'],signal,findRuntime=findContainerRuntime,runCommand=runContainerCommand,allowLocal=false,timeoutMs=240000}={}){
  const wanted=[...new Set(checks)]; if(!wanted.length||wanted.some(c=>!ALLOWED_CHECKS.includes(c))) throw new Error(`Checks must be chosen from: ${ALLOWED_CHECKS.join(', ')}.`)
  const scripts=await readProjectScripts(projectPath)
  const results=[]
  for(const name of wanted){
    if(typeof scripts[name]!=='string'){ results.push({name,status:'missing',exit_code:null,log:`No npm script named "${name}".`}); continue }
    const started=Date.now()
    try{
      let output
      if(allowLocal){ output=await runLocalNpm(projectPath,name,timeoutMs,signal) }
      else{
        const runtime=await findRuntime(); if(!runtime) throw Object.assign(new Error('Sandbox checks need Docker/Podman access on the Oracle host; none is available to Biz right now.'),{code:'SANDBOX_UNAVAILABLE'})
        const r=await runCommand(runtime,['run','--rm','--pull=missing','--network=none','--memory=1g','--cpus=1','--pids-limit=256','--cap-drop=ALL','--security-opt=no-new-privileges','--read-only','--tmpfs','/tmp:rw,nosuid,size=100m','--mount',`type=bind,source=${path.resolve(projectPath)},target=/workspace`,'--workdir','/workspace','--env','CI=true','node:22-alpine','npm','run',name],{signal,timeoutMs})
        output=r.output
      }
      results.push({name,status:'passed',exit_code:0,duration_ms:Date.now()-started,log:String(output||'').slice(-8000)})
    }catch(e){ results.push({name,status:e.code==='SANDBOX_UNAVAILABLE'?'unavailable':'failed',exit_code:e.exitCode??null,duration_ms:Date.now()-started,log:String(e.output||e.message||e).slice(-8000)}) }
  }
  return {checks:results,passed:results.every(r=>r.status==='passed'),ran:results.filter(r=>['passed','failed'].includes(r.status)).length}
}
function runLocalNpm(cwd,name,timeoutMs,signal){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.platform==='win32'?'npm.cmd':'npm',['run',name],{cwd,windowsHide:true,env:{PATH:process.env.PATH,HOME:process.env.HOME,CI:'true'},stdio:['ignore','pipe','pipe']})
    let out=''; const add=c=>{out=(out+c.toString()).slice(-16000)}; child.stdout.on('data',add); child.stderr.on('data',add)
    const t=setTimeout(()=>{child.kill();reject(Object.assign(new Error(`Check ${name} timed out.`),{output:out}))},timeoutMs)
    signal?.addEventListener('abort',()=>child.kill(),{once:true})
    child.once('error',e=>{clearTimeout(t);e.output=out;reject(e)})
    child.once('close',code=>{clearTimeout(t); if(code===0)resolve(out); else reject(Object.assign(new Error(out.trim()||`npm run ${name} exited ${code}`),{exitCode:code,output:out}))})
  })
}
