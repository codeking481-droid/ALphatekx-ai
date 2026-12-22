import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from '../config.js'
import { getUserWorkspaceRoot, isSensitiveWorkspacePath, normalizeWorkspacePath, verifySafeRootPath } from '../tools/workspace.js'
import { getWorkspaceProjectPath, normalizeProjectName } from './projects.js'

export const CODER_IGNORED = new Set(['.git','node_modules','dist','coverage','.next','.vite','.coder-sessions'])
// Biz's own repository (the owner's ALphatekx-ai) lives at the app root,
// not in any user's workspace. Read-only coder tools may explore it by
// name; patch/check/create tools still resolve workspace projects only,
// so this never grants write access to the running app. User data that
// happens to live under the app root stays fenced off.
export const SELF_REPO_NAME = 'alphatekx-ai'
const SELF_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SELF_REPO_FENCED = new Set(['workspace','uploads','deploy-backups'])
const MAX_FILE = 256*1024
export const sha256 = (v) => createHash('sha256').update(v).digest('hex')

export async function listProjectFiles(projectPath, { maxEntries=500, maxDepth=8, fencedTopLevel=null }={}) {
  const out=[]
  async function visit(dir,prefix='',depth=0){
    if(depth>maxDepth||out.length>=maxEntries) return
    for(const e of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      if(out.length>=maxEntries) return
      const rel=prefix?`${prefix}/${e.name}`:e.name
      if(CODER_IGNORED.has(e.name)||isSensitiveWorkspacePath(rel)) continue
      if(!prefix&&fencedTopLevel?.has(e.name)) continue
      const full=path.join(dir,e.name); const st=await lstat(full)
      if(st.isSymbolicLink()) continue
      if(st.isDirectory()){ out.push({path:rel,kind:'directory'}); await visit(full,rel,depth+1) }
      else if(st.isFile()) out.push({path:rel,kind:'file',bytes:st.size})
    }
  }
  await visit(projectPath); return out
}
async function listWorkspaceProjects(userId,workspaceDir){
  try{
    const root=await getUserWorkspaceRoot(workspaceDir||config.workspaceDir,userId)
    const names=[]
    for(const e of await readdir(root,{withFileTypes:true})){
      if(e.isDirectory()&&!e.name.startsWith('.')) names.push(e.name)
    }
    return names.sort()
  }catch{ return [] }
}
// Read-only project resolution with alternate roads, never a dead end:
// workspace project -> Biz self-repo by name -> the user's only project
// -> a plain error naming the projects that do exist.
async function project(userId,projectName,workspaceDir){
  const name=normalizeProjectName(projectName)
  try{
    const p=await getWorkspaceProjectPath({userId,projectName:name,workspaceDir:workspaceDir||config.workspaceDir})
    return {...p,selfRepo:false}
  }catch(error){
    if(name===SELF_REPO_NAME){
      return {name,path:SELF_REPO_ROOT,root:SELF_REPO_ROOT,selfRepo:true,resolved_from:'biz-self-repo'}
    }
    const available=await listWorkspaceProjects(userId,workspaceDir)
    if(available.length===1){
      const p=await getWorkspaceProjectPath({userId,projectName:available[0],workspaceDir:workspaceDir||config.workspaceDir})
      return {...p,selfRepo:false,resolved_from:`only-project:${name}`}
    }
    throw new Error(available.length
      ? `Project "${name}" was not found. Available projects: ${available.join(', ')}, plus ${SELF_REPO_NAME} (Biz's own repository).`
      : `Project "${name}" was not found and this workspace has no projects yet. Biz's own repository is available as ${SELF_REPO_NAME}.`)
  }
}
const listOptions=(p,extra={})=>({...(p.selfRepo?{fencedTopLevel:SELF_REPO_FENCED}:{}),...extra})
export async function exploreProject({userId,projectName,workspaceDir,maxEntries}={}){
  const p=await project(userId,projectName,workspaceDir); const entries=await listProjectFiles(p.path,listOptions(p,{maxEntries:maxEntries||(p.selfRepo?2500:500)}))
  for(const e of entries) if(e.kind==='file'&&e.bytes<=MAX_FILE){ const verified=await verifySafeRootPath(p.path,e.path,{ignoredSegments:new Set([...CODER_IGNORED,...(p.selfRepo?SELF_REPO_FENCED:[])])}); e.sha256=sha256(await readFile(verified.path)) }
  return {project_name:p.name,...(p.resolved_from?{resolved_from:p.resolved_from}:{}),entries,file_count:entries.filter(e=>e.kind==='file').length}
}
export async function readProjectFile({userId,projectName,filePath,startLine=1,endLine,workspaceDir}={}){
  const p=await project(userId,projectName,workspaceDir); const rel=normalizeWorkspacePath(filePath).join('/')
  if(rel.split('/').some(s=>CODER_IGNORED.has(s))||(p.selfRepo&&SELF_REPO_FENCED.has(rel.split('/')[0]))) throw new Error('That path is not available to the coder.')
  const verified=await verifySafeRootPath(p.path,rel,{ignoredSegments:new Set([...CODER_IGNORED,...(p.selfRepo?SELF_REPO_FENCED:[])])})
  const full=verified.path; const st=await lstat(full)
  if(st.isSymbolicLink()||!st.isFile()) throw new Error('Coder read target must be a regular file.')
  if(st.size>MAX_FILE) throw new Error('File exceeds the 256 KB coder read limit.')
  const text=await readFile(full,'utf8'); const lines=text.split('\n')
  const start=Math.max(1,startLine||1), end=Math.min(lines.length,endLine||lines.length)
  return {project_name:p.name,path:rel,sha256:sha256(text),total_lines:lines.length,start_line:start,end_line:end,content:lines.slice(start-1,end).join('\n'),truncated:start>1||end<lines.length}
}
export async function searchProject({userId,projectName,query,regex=false,glob,maxResults=100,contextLines=0,workspaceDir}={}){
  if(typeof query!=='string'||!query||query.length>200) throw new Error('Search query must be 1-200 characters.')
  let re=null; if(regex){ try{re=new RegExp(query,'i')}catch{throw new Error('Invalid search regex.')} }
  const p=await project(userId,projectName,workspaceDir)
  // Scan the whole project before capping: alphabetical early exit used
  // to fill the result cap with docs/ before ever reaching server/.
  const entries=await listProjectFiles(p.path,listOptions(p,{maxEntries:5000}))
  const globRe=glob?new RegExp('^'+glob.split('*').map(s=>s.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$'):null
  const lowerQuery=query.toLowerCase()
  const hits=[]; let scanned=0
  for(const e of entries){
    if(e.kind!=='file'||e.bytes>MAX_FILE||(globRe&&!globRe.test(e.path))) continue
    scanned++; const verified=await verifySafeRootPath(p.path,e.path,{ignoredSegments:new Set([...CODER_IGNORED,...(p.selfRepo?SELF_REPO_FENCED:[])])}).catch(()=>null); if(!verified) continue; const text=await readFile(verified.path,'utf8').catch(()=>null); if(text==null||text.includes('\0')) continue
    const lines=text.split('\n')
    lines.forEach((line,i)=>{
      const column=re?line.search(re):line.toLowerCase().indexOf(lowerQuery)
      if(column>=0&&hits.length<10000) hits.push({path:e.path,line:i+1,column:column+1,snippet:line.slice(0,300),sha256:sha256(text),...(contextLines?{context:lines.slice(Math.max(0,i-contextLines),i+contextLines+1)}:{})})
    })
  }
  // Rank implementation files above docs/tests so the evidence shown
  // answers "where is X handled", not "where is X mentioned".
  const density=new Map(); for(const h of hits) density.set(h.path,(density.get(h.path)||0)+1)
  const rank=(h)=>{
    let score=0
    if(/^(?:server|src)\//.test(h.path)) score+=4
    if(/\.test\.|(^|\/)docs?\//.test(h.path)||/\.md$/i.test(h.path)) score-=4
    const base=h.path.split('/').pop().toLowerCase()
    for(const term of lowerQuery.split(/[^a-z0-9]+/).filter(t=>t.length>=3)) if(base.includes(term)) score+=3
    // Files that carry the flow (orchestrator/engine/intent/router/tool)
    // and files dense with hits outrank alphabetical mention-only files.
    if(/(orchestrator|engine|intent|router|routing|planner|handler)/.test(base)) score+=5
    if(/(^|\/)tools?\//.test(h.path)) score+=3
    if(/\b(export|function|class|registerTool)\b/.test(h.snippet)) score+=2
    score+=Math.min(6,Math.floor((density.get(h.path)||0)/10))
    return score
  }
  const ranked=hits.map(h=>({h,score:rank(h)})).sort((a,b)=>b.score-a.score||a.h.path.localeCompare(b.h.path)||a.h.line-b.h.line)
  // Diversify: at most 5 lines per file in the shown evidence.
  const perFile=new Map(); const results=[]
  for(const {h} of ranked){
    const count=perFile.get(h.path)||0
    if(count>=5) continue
    perFile.set(h.path,count+1); results.push(h)
    if(results.length>=Math.min(100,maxResults)) break
  }
  return {project_name:p.name,...(p.resolved_from?{resolved_from:p.resolved_from}:{}),query,results,scanned_files:scanned,total_hits:hits.length}
}
