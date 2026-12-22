// Realtime reliability/speed benchmark (flagship slice B).
// Deterministic, no network, no database, no external sends: fake
// lanes/jobs drive the real stream, coalescer, hedge and ledger code
// and the numbers are checked against thresholds. Exit 1 on a miss.
import { streamJobEvents } from '../server/jobs/stream.js'
import { createProgressCoalescer } from '../server/jobs/progress-coalescer.js'
import { invokeFallbackChain } from '../server/providers/fallback-chain.js'
import {
  actionProof,
  createActionLedger,
  verifyActionLedger,
} from '../server/observability/action-ledger.js'

const results = []
const check = (name, ok, detail) => results.push({ name, ok, detail })

// 1. SSE: heartbeat churn produces no phantom events; adaptive poll
//    backs off while idle and resets fast after a change.
{
  let tick = 0
  const delays = []
  const events = []
  for await (const event of streamJobEvents({
    userId: 'bench', jobId: 'job-bench', database: {},
    getJob: async () => {
      tick += 1
      if (tick > 8) return { id: 'job-bench', status: 'completed', progress: { stage: 'done' }, result: { reply: 'ok' }, updated_at: `t${tick}` }
      return { id: 'job-bench', status: 'running', progress: { stage: 'writing' }, updated_at: `t${tick}` }
    },
    sleep: async (ms) => delays.push(ms),
  })) events.push(event)
  check('sse-heartbeat-noise-suppressed', events.length === 2,
    `${events.length} events for 8 heartbeat ticks + completion (old signature: 9)`)
  check('sse-adaptive-backoff', delays.at(-1) >= 500 && delays[0] === 120,
    `poll delays ${delays.join(' -> ')}ms`)
}

// 2. Progress coalescer: a 100-event streaming burst in one interval
//    writes first + latest only.
{
  const writes = []
  let now = 0
  let timerFn = null
  const coalescer = createProgressCoalescer({
    intervalMs: 120,
    write: async (progress) => writes.push(progress),
    now: () => now,
    setTimer: (fn) => { timerFn = fn; return { unref() {} } },
    clearTimer: () => { timerFn = null },
  })
  for (let i = 0; i < 100; i += 1) {
    now += 1
    await coalescer.push({ stage: 'thinking', partialReply: `chunk ${i}` })
  }
  timerFn?.()
  await Promise.resolve()
  check('progress-burst-coalesced', writes.length === 2 && writes[1].partialReply === 'chunk 99',
    `100 progress events -> ${writes.length} DB writes, latest preserved`)
}

// 3. Provider hedge: slow first lane (400ms) + fast second lane
//    answers in roughly hedge-delay + second-lane time, and a fast
//    first lane never starts the second.
{
  const noDb = { database: { query: async () => ({ rowCount: 1 }) } }
  const provider = (id, name, generate) => ({
    id, name, model: `${id}-model`, isAvailable: true,
    capabilities: { textGeneration: true, structuredOutput: true, toolCalling: false },
    generate,
  })
  const registry = (providers) => ({
    list: () => providers.map((p) => ({ id: p.id, available: true, capabilities: p.capabilities })),
    get: (id) => providers.find((p) => p.id === id) || null,
  })
  const slowGroq = provider('groq', 'Groq', ({ signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ text: 'slow answer' }), 400)
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  }))
  const fastRequesty = provider('requesty', 'Requesty', async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { text: 'fast answer' }
  })
  const started = Date.now()
  const hedged = await invokeFallbackChain(registry([slowGroq, fastRequesty]), slowGroq,
    [{ role: 'user', content: 'Explain photosynthesis simply please.' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, providerHedgeMs: 50 })
  const hedgedMs = Date.now() - started
  check('provider-hedge-latency', hedged.provider.id === 'requesty' && hedgedMs < 250,
    `slow-lane conversation answered in ${hedgedMs}ms (sequential floor: 400ms)`)

  let secondStarted = false
  const fastGroq = provider('groq', 'Groq', async () => ({ text: 'quick answer' }))
  const unused = provider('requesty', 'Requesty', async () => { secondStarted = true; return { text: 'unused' } })
  const quick = await invokeFallbackChain(registry([fastGroq, unused]), fastGroq,
    [{ role: 'user', content: 'What is the capital of France?' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, providerHedgeMs: 50 })
  check('provider-hedge-no-wasted-lane', quick.provider.id === 'groq' && !secondStarted,
    'fast first lane: second lane never started, no quota burned')
}

// 4. Action ledger: hash chain verifies, proof carries no secrets.
{
  const ledger = createActionLedger({ toolId: 'coder_run_checks', executionId: 'exec-bench' })
  ledger.record('started', { attempt: 1 })
  ledger.record('completed', {
    durationMs: 123,
    proof: actionProof('coder_run_checks', {
      checks: [{ name: 'test', status: 'passed', exitCode: 0, stdout: 'SECRET=1' }],
      files: ['src/a.js'],
    }),
  })
  const snapshot = ledger.snapshot()
  const verified = verifyActionLedger(snapshot)
  check('action-ledger-verifies', verified.valid && snapshot.surface === 'terminal',
    `chain head ${snapshot.headHash}, ${snapshot.entryCount} entries`)
  check('action-ledger-proof-redacted', !JSON.stringify(snapshot).includes('SECRET'),
    'terminal proof has check status/exit code, no stdout')
}

const passed = results.filter((r) => r.ok).length
console.log(JSON.stringify({ passed, total: results.length, results }, null, 2))
process.exit(passed === results.length ? 0 : 1)
