import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'; import path from 'node:path'; import test from 'node:test'
import { exploreProject, readProjectFile, searchProject } from './repo.js'
import { applyPatch, preparePatch } from './patch.js'
import { runCoderLoop } from '../intelligence/coder-loop.js'
import { getUserWorkspaceRoot, verifySafeRootPath } from '../tools/workspace.js'

async function fixture(){
  const workspaceDir=await mkdtemp(path.join(os.tmpdir(),'biz-coder-')); const userId='owner-1'
  const root=await getUserWorkspaceRoot(workspaceDir,userId); const proj=path.join(root,'demo-app')
  await mkdir(path.join(proj,'src'),{recursive:true})
  await writeFile(path.join(proj,'package.json'),JSON.stringify({name:'demo',scripts:{test:'node --test',lint:'node --check src/math.js'}}))
  await writeFile(path.join(proj,'src/math.js'),'export const add=(a,b)=>a-b\n')
  await writeFile(path.join(proj,'src/math.test.js'),"import test from 'node:test';import assert from 'node:assert';import {add} from './math.js';test('add',()=>assert.equal(add(2,3),5))\n")
  await writeFile(path.join(proj,'.env'),'SECRET=1\n')
  return {workspaceDir,userId,proj}
}
test('explore/search/read hide secrets and return hashes',async()=>{
  const f=await fixture(); const ex=await exploreProject({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir})
  assert.ok(ex.entries.some(e=>e.path==='src/math.js'&&e.sha256)); assert.ok(!ex.entries.some(e=>e.path.includes('.env')))
  const s=await searchProject({userId:f.userId,projectName:'demo-app',query:'add',workspaceDir:f.workspaceDir}); assert.ok(s.results.length>=2)
  const r=await readProjectFile({userId:f.userId,projectName:'demo-app',filePath:'src/math.js',workspaceDir:f.workspaceDir}); assert.match(r.content,/a-b/)
})
test('prepare patch stages, checks, diffs; apply only with exact hash',async()=>{
  const f=await fixture()
  const prep=await preparePatch({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir,allowLocalChecks:true,checks:['test','lint'],ops:[{op:'replace',path:'src/math.js',old_text:'a-b',new_text:'a+b'},{op:'create',path:'README.md',content:'# Demo\n'}]})
  assert.equal(prep.checks.passed,true); assert.match(prep.diff,/\+export const add/); assert.equal(prep.files.length,2)
  assert.match(await readFile(path.join(f.proj,'src/math.js'),'utf8'),/a-b/) // live untouched
  await assert.rejects(()=>applyPatch({userId:f.userId,sessionId:prep.session_id,patchSha256:'0'.repeat(64),workspaceDir:f.workspaceDir}),/hash/)
  const applied=await applyPatch({userId:f.userId,sessionId:prep.session_id,patchSha256:prep.patch_sha256,workspaceDir:f.workspaceDir})
  assert.equal(applied.status,'applied'); assert.match(await readFile(path.join(f.proj,'src/math.js'),'utf8'),/a\+b/)
})
test('patch rejects secret paths, ambiguous replace, base drift',async()=>{
  const f=await fixture()
  await assert.rejects(()=>preparePatch({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir,ops:[{op:'create',path:'.env',content:'x'}]}))
  await assert.rejects(()=>preparePatch({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir,ops:[{op:'replace',path:'src/math.js',old_text:'a',new_text:'z'}]}),/exactly once/)
  const prep=await preparePatch({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir,ops:[{op:'replace',path:'src/math.js',old_text:'a-b',new_text:'a+b'}]})
  await writeFile(path.join(f.proj,'src/math.js'),'export const add=(a,b)=>0\n')
  await assert.rejects(()=>applyPatch({userId:f.userId,sessionId:prep.session_id,patchSha256:prep.patch_sha256,workspaceDir:f.workspaceDir}),/changed/)
})
test('coder loop repairs failing checks before done',async()=>{
  let patches=0
  const tools={explore:async()=>({entries:[]}),search:async()=>({results:[]}),read:async()=>({content:''}),
    preparePatch:async()=>{patches++;return {session_id:'s',patch_sha256:'h',files:[],checks:patches<2?{ran:1,passed:false,checks:[{name:'test',status:'failed',log:'boom'}]}:{ran:1,passed:true,checks:[{name:'test',status:'passed'}]}}},
    runChecks:async()=>({ran:1,passed:true})}
  const actions=[{action:'search',query:'add'},{action:'patch',ops:[]},{action:'done'},{action:'patch',ops:[]},{action:'done',summary:'fixed'}]
  const out=await runCoderLoop({instruction:'fix add',tools,modelAction:async()=>actions.shift()})
  assert.equal(out.status,'done'); assert.equal(patches,2)
})

test('safe-root verifier rejects symlink parents and rename to sensitive paths', async()=>{
  const f=await fixture()
  await symlink(os.tmpdir(), path.join(f.proj,'escape'))
  await assert.rejects(()=>verifySafeRootPath(f.proj,'escape/file.txt',{allowMissing:true}),/Symbolic links/)
  await assert.rejects(()=>preparePatch({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir,ops:[{op:'rename',path:'src/math.js',to:'.env'}]}),/secrets/)
  await assert.rejects(()=>preparePatch({userId:f.userId,projectName:'demo-app',workspaceDir:f.workspaceDir,ops:[{op:'rename',path:'src/math.js',to:'node_modules/math.js'}]}),/not allowed/)
})
