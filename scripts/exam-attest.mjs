// Record ONE owner-live Hard Exam attempt with attestation, without
// ever storing or printing a raw account/job identifier.
//
//   npm run exam:attest -- --task EX-01 --status pass \
//     --build a181bec --account <owner account id/email> \
//     --job <raw job id> --proof EX01-shot1.png \
//     --out attempts.json
//
// --account / --job raw values are hashed locally (sha256) and
// discarded; the record carries accountHash, build, a hashed job
// ref and proofHash only. --proof may repeat; when the proof path
// is a real file its BYTES are hashed, otherwise the ref string is.
// --out appends to an attempts file ({ attempts: [...] } or a bare
// array) usable by: npm run eval:exam -- --results attempts.json
// A fail needs --failure-class routing|planning|observation|
// clicking|provider|presentation. A pass without proof is refused
// (that is fake success). Nothing is sent anywhere.
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { buildAttestationRecord, summarizeAttestation } from '../src/lib/exam-pack.js'

const args = process.argv.slice(2)
const values = (name) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []))
const value = (name) => values(name)[0] ?? null

const sha256 = (input) => createHash('sha256').update(input).digest('hex')

async function proofHashFor(refs) {
  const parts = []
  for (const ref of refs) {
    try {
      parts.push(sha256(await readFile(ref)))
    } catch {
      parts.push(sha256(`ref:${ref}`))
    }
  }
  return sha256(parts.join(':'))
}

try {
  const taskId = value('--task')
  const status = value('--status')
  const build = value('--build')
  const account = value('--account') || process.env.BIZ_EXAM_ACCOUNT || ''
  const job = value('--job') || ''
  const proofRefs = values('--proof').filter(Boolean)
  const proofKind = value('--proof-kind') || 'screenshot'
  if (!taskId || !status || !build) throw new Error('--task, --status and --build are required (see header)')
  if (!account) throw new Error('--account (or BIZ_EXAM_ACCOUNT) is required; it is hashed locally and never stored raw')
  if (!job) throw new Error('--job is required; it is hashed locally and never stored raw')

  const record = buildAttestationRecord({
    taskId,
    status,
    build,
    accountHash: sha256(account.trim().toLowerCase()),
    jobHash: sha256(job.trim()),
    proofHash: await proofHashFor(proofRefs.length ? proofRefs : [`${taskId}:${status}`]),
    proof: proofRefs.map((ref) => ({ kind: proofKind, ref })),
    failureClass: value('--failure-class'),
    notes: value('--notes') || '',
  })

  const outPath = value('--out')
  if (outPath) {
    let existing = { attempts: [] }
    try {
      const parsed = JSON.parse(await readFile(outPath, 'utf8'))
      existing = Array.isArray(parsed) ? { attempts: parsed } : parsed
      if (!Array.isArray(existing.attempts)) existing = { attempts: [] }
    } catch { /* new file */ }
    existing.attempts.push(record)
    await writeFile(outPath, `${JSON.stringify(existing, null, 2)}\n`)
  }
  console.log(summarizeAttestation(record))
  console.log(JSON.stringify(record, null, 2))
  if (outPath) console.log(`Appended to ${outPath} — score with: npm run eval:exam -- --results ${outPath}`)
} catch (error) {
  console.error(`exam-attest: ${error.message}`)
  process.exit(2)
}
