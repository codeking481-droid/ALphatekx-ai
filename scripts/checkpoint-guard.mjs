#!/usr/bin/env node
// Regression checkpoint guard: static audit that generic dead-end
// strings and known hijack patterns have not crept back into
// user-visible surfaces. Run before deploy; nonzero exit blocks it.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const BANNED = [
  /The task failed:/,
  /"The worker could not complete/,
  /'The guest task could not be completed\.'/,
  /Biz could not complete the scheduled/,
]
const SKIP = [/\.test\.js$/, /never-dead-end\.js$/, /checkpoint-guard/, /canary-self-test/, /guest-proof/, /api\/client\.js$/]
let failures = 0
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) { if (entry !== 'node_modules') walk(path); continue }
    if (!/\.(js|jsx)$/.test(entry)) continue
    const rel = path.slice(ROOT.length)
    if (SKIP.some((p) => p.test(rel))) continue
    const text = readFileSync(path, 'utf8')
    for (const pattern of BANNED) {
      if (pattern.test(text)) { console.error(`GUARD FAIL ${rel}: ${pattern}`); failures += 1 }
    }
  }
}
walk(join(ROOT, 'server'))
walk(join(ROOT, 'src'))
if (failures) { console.error(`CHECKPOINT GUARD FAILED (${failures}) — do not deploy; rollback target is the last green backup.`); process.exit(1) }
console.log('CHECKPOINT GUARD PASS: no generic dead-end strings in user surfaces')
