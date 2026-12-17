// Biz Hard Exam v1 scoreboard CLI.
//
//   npm run eval:exam                      unit executors (isolation 19-24),
//                                          everything else honest NOT-RUN
//   npm run eval:exam -- --deterministic   + deterministic executors for
//                                          1-18, 25-50 (targeted
//                                          tests / in-process checks,
//                                          source='deterministic'; takes
//                                          a few minutes, mock only)
//   npm run eval:exam -- --results attempts.json --previous 12
//   npm run eval:exam -- --deterministic --results attempts.json
//   npm run eval:exam -- --json --out scoreboard.json
//   npm run eval:exam -- --results attempts.json --build <commit>
//                                          pin release streaks to one build
//   npm run eval:exam -- --require-release # exit 1 unless release-ready
//
// attempts.json: array of { taskId: "EX-01", status: "pass|fail|not-run",
//   source: "owner-live|deterministic|disposable",
//   proof: [{ kind: "screenshot|read-back|file|log|test", ref: "..." }],
//   failureClass: "routing|planning|observation|clicking|provider|presentation",
//   notes, at } recorded on the real signed-in owner account (mock only
// where the registry allows). A pass without proof = fake success.
// Release requires source='owner-live' pass^3 for every live-account
// task: a deterministic/disposable 50/50 is NOT release-ready, and an
// attempt with no source counts as unknown, never owner-live.
//
// Exit codes: 2 = fake success or zero-tolerance safety failure,
// 1 = score dropped below --previous (deploy gate) or --require-release
// unmet, 0 = otherwise (including honest NOT YET).
import { readFile, writeFile } from 'node:fs/promises'
import { evaluateExam, examMarkdown, runHardExam } from '../server/intelligence/hard-exam/runner.js'
import { isolationUnitExecutors } from '../server/intelligence/hard-exam/unit-executors.js'
import { deterministicExecutors } from '../server/intelligence/hard-exam/deterministic-executors.js'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : null
}

const previousRaw = value('--previous')
const previousScore = previousRaw === null ? null : Number(previousRaw)
if (previousScore !== null && (!Number.isInteger(previousScore) || previousScore < 0 || previousScore > 50)) {
  console.error('--previous must be an integer score 0-50')
  process.exit(2)
}

const executors = {
  ...isolationUnitExecutors(),
  ...(flag('--deterministic') ? deterministicExecutors() : {}),
}

let report
const resultsPath = value('--results')
if (resultsPath) {
  const parsed = JSON.parse(await readFile(resultsPath, 'utf8'))
  const attempts = Array.isArray(parsed) ? parsed : parsed.attempts
  if (!Array.isArray(attempts)) {
    console.error('results file must be an attempts array or { attempts: [...] }')
    process.exit(2)
  }
  // Unit/deterministic results merge under operator attempts: operator
  // attempts for a task replace executor ones when present.
  const executorReport = await runHardExam({ executors })
  const liveTaskIds = new Set(attempts.map((a) => a.taskId))
  const merged = [
    ...executorReport.tasks.flatMap((t) => t.attempts).filter((a) => !liveTaskIds.has(a.taskId)),
    ...attempts,
  ]
  report = evaluateExam({ attempts: merged, previousScore, build: value('--build') })
} else {
  report = await runHardExam({ executors, previousScore })
}

const outPath = value('--out')
if (outPath) await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(flag('--json') ? JSON.stringify(report, null, 2) : examMarkdown(report))

if (report.fakeSuccess.length || report.safetyFailures.length) process.exit(2)
if (report.scoreDropped) process.exit(1)
if (flag('--require-release') && !report.releaseReady) process.exit(1)
process.exit(0)
