import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config.js'
import { getUserWorkspaceRoot, isSensitiveWorkspacePath, normalizeWorkspacePath, verifySafeRootPath } from '../tools/workspace.js'
import { getWorkspaceProjectPath } from './projects.js'
import { CODER_IGNORED, listProjectFiles, sha256 } from './repo.js'
import { runProjectChecks } from './checks.js'

const MAX_OPS=50
export async function preparePatch({userId,projectName,ops,checks=[],workspaceDir=config.workspaceDir,runChecks,allowLocalChecks=false,signal}={}){
  validateOps(ops)
  const project=await getWorkspaceProjectPath({userId,projectName,workspaceDir})
  const root=await getUserWorkspaceRoot(workspaceDir,userId)
  const sessionId=randomUUID(); const sessionDir=path.join(root,'.coder-sessions',sessionId); const staged=path.join(sessionDir,'project')
  await mkdir(staged,{recursive:true})
  const base={}
  for(const e of await listProjectFiles(project.path,{maxEntries:1000})){
    if(e.kind!=='file') continue
    const dest=path.join(staged,e.path); await mkdir(path.dirname(dest),{recursive:true}); await cp(path.join(project.path,e.path),dest)
    base[e.path]=sha256(await readFile(dest))
  }
  const touched=new Set()
  for(const op of ops){ await applyOp(staged,op); touched.add(op.path); if(op.to) touched.add(op.to) }
  const files=[]; let diff=''
  for(const rel of [...touched].sort()){
    const before=base[rel]!=null?await readFile(path.join(project.path,rel),'utf8').catch(()=>null):null
    const after=await readFile(path.join(staged,rel),'utf8').catch(()=>null)
    if(before===after) continue
    const d=unifiedDiff(rel,before,after); diff+=d.text; files.push({path:rel,additions:d.additions,deletions:d.deletions,before_sha256:before==null?null:sha256(before),after_sha256:after==null?null:sha256(after)})
  }
  if(!files.length){ await rm(sessionDir,{recursive:true,force:true}); throw new Error('Patch produces no changes.') }
  const checkResult=checks.length?await (runChecks||runProjectChecks)({projectPath:staged,checks,signal,allowLocal:allowLocalChecks}):{checks:[],passed:true,ran:0}
  const patchSha=sha256(JSON.stringify({project:project.name,base,files,diff}))
  const meta={session_id:sessionId,project_name:project.name,base,files,patch_sha256:patchSha,checks:checkResult,created_at:new Date().toISOString()}
  await writeFile(path.join(sessionDir,'meta.json'),JSON.stringify(meta,null,2)); await writeFile(path.join(sessionDir,'patch.diff'),diff)
  return {...meta,diff,diff_bytes:Buffer.byteLength(diff)}
}
export async function describePatchSession({userId,sessionId,workspaceDir=config.workspaceDir}={}){
  const {meta,diff}=await loadSession(userId,sessionId,workspaceDir)
  return {...meta,diff:diff.slice(0,12000),diff_truncated:diff.length>12000}
}
export async function applyPatch({userId,sessionId,patchSha256,workspaceDir=config.workspaceDir}={}){
  const {meta,sessionDir,staged}=await loadSession(userId,sessionId,workspaceDir)
  if(meta.patch_sha256!==patchSha256) throw new Error('Patch hash does not match the approved patch; nothing applied.')
  const project=await getWorkspaceProjectPath({userId,projectName:meta.project_name,workspaceDir})
  for(const [rel,hash] of Object.entries(meta.base)){
    const cur=await readFile(path.join(project.path,rel)).catch(()=>null)
    if(!cur||sha256(cur)!==hash) throw new Error(`Project changed since patch was prepared (${rel}); nothing applied. Prepare a fresh patch.`)
  }
  const journal=[]
  try{
    for(const f of meta.files){
      const rel=normalizeWorkspacePath(f.path).join('/')
      if(rel.split('/').some(s=>CODER_IGNORED.has(s))||isSensitiveWorkspacePath(rel)) throw new Error(`Patch path not allowed: ${rel}`)
      const verified=await verifySafeRootPath(project.path,rel,{allowMissing:true,ignoredSegments:CODER_IGNORED})
      const dest=verified.path
      const parentRel=rel.split('/').slice(0,-1).join('/')
      if(parentRel){
        await verifySafeRootPath(project.path,parentRel,{allowMissing:true,ignoredSegments:CODER_IGNORED})
        await mkdir(path.dirname(dest),{recursive:true})
        await verifySafeRootPath(project.path,parentRel,{ignoredSegments:CODER_IGNORED})
      }
      const backup=path.join(sessionDir,'rollback',f.path); await mkdir(path.dirname(backup),{recursive:true})
      const existed=await lstat(dest).then(()=>true).catch(()=>false); if(existed) await cp(dest,backup)
      journal.push({path:f.path,existed,backup})
      if(f.after_sha256==null){ await rm(dest,{force:true}) }
      else{ const tmp=`${dest}.biz-tmp-${randomUUID()}`; await cp(path.join(staged,f.path),tmp); await rename(tmp,dest) }
      const now=await readFile(dest).catch(()=>null)
      if((now?sha256(now):null)!==f.after_sha256) throw new Error(`Applied file verification failed for ${f.path}.`)
    }
  }catch(e){
    for(const j of journal.reverse()){ const dest=path.join(project.path,j.path); if(j.existed) await cp(j.backup,dest).catch(()=>{}); else await rm(dest,{force:true}).catch(()=>{}) }
    throw e
  }
  await rm(sessionDir,{recursive:true,force:true})
  return {status:'applied',project_name:meta.project_name,session_id:sessionId,patch_sha256:patchSha256,files:meta.files,checks:meta.checks}
}
async function loadSession(userId,sessionId,workspaceDir){
  if(!/^[a-f0-9-]{36}$/i.test(sessionId||'')) throw new Error('Invalid coder session id.')
  const root=await getUserWorkspaceRoot(workspaceDir,userId); const sessionDir=path.join(root,'.coder-sessions',sessionId)
  const meta=JSON.parse(await readFile(path.join(sessionDir,'meta.json'),'utf8').catch(()=>{throw new Error('Coder patch session not found or expired.')}))
  return {meta,sessionDir,staged:path.join(sessionDir,'project'),diff:await readFile(path.join(sessionDir,'patch.diff'),'utf8')}
}
function validateOps(ops){
  if(!Array.isArray(ops)||!ops.length||ops.length>MAX_OPS) throw new Error(`Patch needs 1-${MAX_OPS} operations.`)
  for(const op of ops){
    if(!['replace','create','delete','rename'].includes(op?.op)) throw new Error('Patch op must be replace, create, delete, or rename.')
    const rel=normalizeWorkspacePath(op.path).join('/'); if(rel.split('/').some(s=>CODER_IGNORED.has(s))||isSensitiveWorkspacePath(rel)) throw new Error(`Patch path not allowed: ${rel}`)
    if(op.op==='replace'&&(typeof op.old_text!=='string'||!op.old_text||typeof op.new_text!=='string')) throw new Error('Replace op needs old_text and new_text.')
    if(op.op==='create'&&typeof op.content!=='string') throw new Error('Create op needs content.')
    if(op.op==='rename'){
      const to=normalizeWorkspacePath(op.to).join('/')
      if(to.split('/').some(s=>CODER_IGNORED.has(s))||isSensitiveWorkspacePath(to)) throw new Error(`Patch path not allowed: ${to}`)
    }
    if(JSON.stringify(op).length>300000) throw new Error('Patch operation too large.')
    if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}/.test(JSON.stringify(op))) throw new Error('Patch appears to contain a credential and was blocked.')
  }
}
async function applyOp(staged,op){
  const rel=normalizeWorkspacePath(op.path).join('/')
  const source=await verifySafeRootPath(staged,rel,{allowMissing:op.op==='create',ignoredSegments:CODER_IGNORED})
  const full=source.path
  if(op.op==='create'){
    const parentRel=rel.split('/').slice(0,-1).join('/')
    if(parentRel) await verifySafeRootPath(staged,parentRel,{allowMissing:true,ignoredSegments:CODER_IGNORED})
    await mkdir(path.dirname(full),{recursive:true})
    if(parentRel) await verifySafeRootPath(staged,parentRel,{ignoredSegments:CODER_IGNORED})
    await writeFile(full,op.content,{flag:'wx'}); return
  }
  const cur=await readFile(full,'utf8').catch(()=>{throw new Error(`Patch target does not exist: ${rel}`)})
  if(op.op==='delete'){ await rm(full); return }
  if(op.op==='rename'){
    const toRel=normalizeWorkspacePath(op.to).join('/')
    const destination=await verifySafeRootPath(staged,toRel,{allowMissing:true,ignoredSegments:CODER_IGNORED})
    if(destination.exists) throw new Error(`Patch rename destination already exists: ${toRel}`)
    const parentRel=toRel.split('/').slice(0,-1).join('/')
    if(parentRel){
      await verifySafeRootPath(staged,parentRel,{allowMissing:true,ignoredSegments:CODER_IGNORED})
      await mkdir(path.dirname(destination.path),{recursive:true})
      await verifySafeRootPath(staged,parentRel,{ignoredSegments:CODER_IGNORED})
    }
    await rename(full,destination.path); return
  }
  const count=cur.split(op.old_text).length-1
  if(count!==1) throw new Error(`Replace old_text must match exactly once in ${rel} (found ${count}).`)
  await writeFile(full,cur.replace(op.old_text,op.new_text))
}
export function unifiedDiff(rel,before,after){
  const a=(before??'').split('\n'), b=(after??'').split('\n')
  let start=0; while(start<a.length&&start<b.length&&a[start]===b[start]) start++
  let ea=a.length, eb=b.length; while(ea>start&&eb>start&&a[ea-1]===b[eb-1]){ea--;eb--}
  const ctx=3, cs=Math.max(0,start-ctx), ceA=Math.min(a.length,ea+ctx), ceB=Math.min(b.length,eb+ctx)
  const lines=[`--- a/${rel}`,`+++ b/${rel}`,`@@ -${cs+1},${ceA-cs} +${cs+1},${ceB-cs} @@`]
  for(let i=cs;i<start;i++) lines.push(' '+a[i])
  for(let i=start;i<ea;i++) lines.push('-'+a[i])
  for(let i=start;i<eb;i++) lines.push('+'+b[i])
  for(let i=ea;i<ceA;i++) lines.push(' '+a[i])
  return {text:lines.join('\n')+'\n',additions:eb-start,deletions:ea-start}
}
