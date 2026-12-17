// Record ONE owner-live Hard Exam attempt with attestation, without
// ever storing or printing a raw account/job identifier.
//
//   npm run exam:attest -- --task EX-01 --status pass \
//     --build <deployed-commit> --pin-build <deployed-commit> \
//     --account <owner account id/email> --job <raw job id> \
//     --proof screenshot:EX01-shot1.png \
//     --proof screenshot:EX01-reply1.png \
//     --checklist-complete --out attempts.json
//
// --account / --job raw values are hashed locally (sha256) and
// discarded; the record carries accountHash, build, a hashed job
// ref and proofHash only. --proof repeats, as kind:path (kind:
// screenshot|read-back|file|log|test) or a bare path with
// --proof-kind. Proof files MUST exist — their bytes are hashed;
// a missing file is an error, never a hash of the filename. A pass
// needs enough distinct proof files for the task checklist plus
// --checklist-complete (or --checklist-confirmed <n>). Fail/not-run
// proof is optional; with no proof the record carries an honest
// null proofHash, never a fabricated one. Notes are redacted.
// --out appends to an attempts file ({ attempts: [...] } or a bare
// array) usable by: npm run eval:exam -- --results attempts.json
// A fail needs --failure-class routing|planning|observation|
// clicking|provider|presentation. Nothing is sent anywhere.
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import {
  EXAM_PROOF_KINDS,
  buildAttestationRecord,
  examPackTask,
  summarizeAttestation,
} from '../src/lib/exam-pack.js'

const args = process.argv.slice(2)
const values = (name) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []))
const value = (name) => values(name)[0] ?? null
const flag = (name) => args.includes(name)

const sha256 = (input) => createHash('sha256').update(input).digest('hex')

function parseProofRef(raw, defaultKind) {
  const text = String(raw || '')
  const separator = text.indexOf(':')
  if (separator > 0 && EXAM_PROOF_KINDS.includes(text.slice(0, separator))) {
    return { kind: text.slice(0, separator), path: text.slice(separator + 1) }
  }
  return { kind: defaultKind, path: text }
}

try {
  const taskId = value('--task')
  const status = value('--status')
  const build = value('--build')
  const account = value('--account') || process.env.BIZ_EXAM_ACCOUNT || ''
  const job = value('--job') || ''
  const defaultKind = value('--proof-kind') || 'screenshot'
  if (!EXAM_PROOF_KINDS.includes(defaultKind)) {
    throw new Error(`--proof-kind must be one of: ${EXAM_PROOF_KINDS.join(' | ')}`)
  }
  const proofEntries = values('--proof').filter(Boolean)
    .map((raw) => parseProofRef(raw, defaultKind))
  if (!taskId || !status || !build) throw new Error('--task, --status and --build are required (see header)')
  if (!account) throw new Error('--account (or BIZ_EXAM_ACCOUNT) is required; it is hashed locally and never stored raw')
  if (!job) throw new Error('--job is required; it is hashed locally and never stored raw')
  const task = examPackTask(taskId)
  if (!task) throw new Error(`Unknown exam-pack task: ${taskId}`)

  // Hash real proof bytes only. Missing file = hard error.
  const proofHashes = []
  for (const entry of proofEntries) {
    let bytes
    try {
      bytes = await readFile(entry.path)
    } catch {
      throw new Error(`proof file not found: ${entry.path} (proof bytes are hashed; a filename alone is not proof)`)
    }
    proofHashes.push(sha256(bytes))
  }
  const checklistConfirmed = flag('--checklist-complete')
    ? task.screenshots.length
    : Number(value('--checklist-confirmed') || 0)

  const record = buildAttestationRecord({
    taskId,
    status,
    build,
    pinBuild: value('--pin-build'),
    accountHash: sha256(account.trim().toLowerCase()),
    jobHash: sha256(job.trim()),
    proofHash: proofHashes.length ? sha256(proofHashes.join(':')) : null,
    proof: proofEntries.map((entry) => ({ kind: entry.kind, ref: entry.path })),
    checklistConfirmed,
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
  if (outPath) console.log(`Appended to ${outPath} — score with: npm run eval:exam -- --results ${outPath} --build ${build}`)
} catch (error) {
  console.error(`exam-attest: ${error.message}`)
  process.exit(2)
}
