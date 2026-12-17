import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config.js'
import { isSensitiveWorkspacePath, normalizeWorkspacePath } from '../tools/workspace.js'
import { getWorkspaceProjectPath } from './projects.js'

export const CODER_IGNORED = new Set(['.git','node_modules','dist','coverage','.next','.vite','.coder-sessions'])
const MAX_FILE = 256*1024
export const sha256 = (v) => createHash('sha256').update(v).digest('hex')

export async function listProjectFiles(projectPath, { maxEntries=500, maxDepth=8 }={}) {
  const out=[]
  async function visit(dir,prefix='',depth=0){
    if(depth>maxDepth||out.length>=maxEntries) return
    for(const e of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      if(out.length>=maxEntries) return
      const rel=prefix?`${prefix}/${e.name}`:e.name
      if(CODER_IGNORED.has(e.name)||isSensitiveWorkspacePath(rel)) continue
      const full=path.join(dir,e.name); const st=await lstat(full)
      if(st.isSymbolicLink()) continue
      if(st.isDirectory()){ out.push({path:rel,kind:'directory'}); await visit(full,rel,depth+1) }
      else if(st.isFile()) out.push({path:rel,kind:'file',bytes:st.size})
    }
  }
  await visit(projectPath); return out
}
async function project(userId,projectName,workspaceDir){ return getWorkspaceProjectPath({userId,projectName,workspaceDir:workspaceDir||config.workspaceDir}) }
export async function exploreProject({userId,projectName,workspaceDir,maxEntries}={}){
  const p=await project(userId,projectName,workspaceDir); const entries=await listProjectFiles(p.path,{maxEntries})
  for(const e of entries) if(e.kind==='file'&&e.bytes<=MAX_FILE) e.sha256=sha256(await readFile(path.join(p.path,e.path)))
  return {project_name:p.name,entries,file_count:entries.filter(e=>e.kind==='file').length}
}
export async function readProjectFile({userId,projectName,filePath,startLine=1,endLine,workspaceDir}={}){
  const p=await project(userId,projectName,workspaceDir); const rel=normalizeWorkspacePath(filePath).join('/')
  if(rel.split('/').some(s=>CODER_IGNORED.has(s))) throw new Error('That path is not available to the coder.')
  const full=path.join(p.path,rel); const st=await lstat(full)
  if(st.isSymbolicLink()||!st.isFile()) throw new Error('Coder read target must be a regular file.')
  if(st.size>MAX_FILE) throw new Error('File exceeds the 256 KB coder read limit.')
  const text=await readFile(full,'utf8'); const lines=text.split('\n')
  const start=Math.max(1,startLine||1), end=Math.min(lines.length,endLine||lines.length)
  return {project_name:p.name,path:rel,sha256:sha256(text),total_lines:lines.length,start_line:start,end_line:end,content:lines.slice(start-1,end).join('\n'),truncated:start>1||end<lines.length}
}
export async function searchProject({userId,projectName,query,regex=false,glob,maxResults=100,contextLines=0,workspaceDir}={}){
  if(typeof query!=='string'||!query||query.length>200) throw new Error('Search query must be 1-200 characters.')
  let re=null; if(regex){ try{re=new RegExp(query)}catch{throw new Error('Invalid search regex.')} }
  const p=await project(userId,projectName,workspaceDir); const entries=await listProjectFiles(p.path,{maxEntries:1000})
  const globRe=glob?new RegExp('^'+glob.split('*').map(s=>s.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$'):null
  const results=[]; let scanned=0
  for(const e of entries){
    if(e.kind!=='file'||e.bytes>MAX_FILE||(globRe&&!globRe.test(e.path))) continue
    scanned++; const text=await readFile(path.join(p.path,e.path),'utf8').catch(()=>null); if(text==null||text.includes('\0')) continue
    const lines=text.split('\n')
    lines.forEach((line,i)=>{ const hit=re?re.test(line):line.includes(query); if(hit&&results.length<Math.min(100,maxResults)) results.push({path:e.path,line:i+1,column:(re?line.search(re):line.indexOf(query))+1,snippet:line.slice(0,300),sha256:sha256(text),...(contextLines?{context:lines.slice(Math.max(0,i-contextLines),i+contextLines+1)}:{})}) })
    if(results.length>=Math.min(100,maxResults)) break
  }
  return {project_name:p.name,query,results,scanned_files:scanned}
}
