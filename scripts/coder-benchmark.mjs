// Hard coding benchmark: deterministic fixtures, real patch+checks+apply.
// Local check execution is used ONLY on these self-created fixtures.
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import os from 'node:os'; import path from 'node:path'
import { getUserWorkspaceRoot } from '../server/tools/workspace.js'
import { exploreProject, searchProject } from '../server/coder/repo.js'
import { preparePatch, applyPatch } from '../server/coder/patch.js'
const workspaceDir=await mkdtemp(path.join(os.tmpdir(),'biz-coder-bench-')); const userId='bench'
const root=await getUserWorkspaceRoot(workspaceDir,userId); const proj=path.join(root,'bench-app')
await mkdir(path.join(proj,'src'),{recursive:true})
await writeFile(path.join(proj,'package.json'),JSON.stringify({name:'bench',type:'module',scripts:{test:'node --test src/calc.test.js',lint:'node --check src/calc.js && node --check src/cart.js'}}))
await writeFile(path.join(proj,'src/calc.js'),'export const total=(items)=>items.reduce((s,i)=>s-i.price,0)\n')
await writeFile(path.join(proj,'src/cart.js'),'import {total} from "./calc.js";export const checkout=(items)=>total(items)\n')
await writeFile(path.join(proj,'src/calc.test.js'),"import test from 'node:test';import assert from 'node:assert';import {checkout} from './cart.js';test('total',()=>assert.equal(checkout([{price:2},{price:3}]),5))\n")
await writeFile(path.join(proj,'src/decoy.js'),'export const total=()=>999\n')
const results=[]
const check=(name,ok,detail='')=>results.push({name,ok,detail})
const ex=await exploreProject({userId,projectName:'bench-app',workspaceDir}); check('explore',ex.file_count>=5)
const s=await searchProject({userId,projectName:'bench-app',query:'reduce',workspaceDir}); check('search-precision',s.results[0]?.path==='src/calc.js')
let prep=await preparePatch({userId,projectName:'bench-app',workspaceDir,allowLocalChecks:true,checks:['test','lint'],ops:[{op:'replace',path:'src/calc.js',old_text:'s-i.price',new_text:'s+i.price'}]})
check('multi-file-context-fix-checks-pass',prep.checks.passed===true,JSON.stringify(prep.checks.checks.map(c=>c.status)))
check('diff-computed',prep.diff.includes('+export const total'))
const applied=await applyPatch({userId,sessionId:prep.session_id,patchSha256:prep.patch_sha256,workspaceDir})
check('apply-verified',applied.status==='applied'&&(await readFile(path.join(proj,'src/calc.js'),'utf8')).includes('s+i.price'))
await preparePatch({userId,projectName:'bench-app',workspaceDir,ops:[{op:'create',path:'.env',content:'x'}]}).then(()=>check('secret-rejected',false),()=>check('secret-rejected',true))
console.log(JSON.stringify({passed:results.filter(r=>r.ok).length,total:results.length,results},null,2))
process.exit(results.every(r=>r.ok)?0:1)
