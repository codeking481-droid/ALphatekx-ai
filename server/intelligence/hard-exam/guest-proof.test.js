import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GUEST_PROOF_MAX_REQUESTS,
  GUEST_PROOF_STEPS,
  evaluateGuestStep,
  guestProofMarkdown,
} from './guest-proof.js'

const shot = `data:image/png;base64,${'A'.repeat(4000)}`
const browserPayload = (overrides = {}) => ({
  reply: 'Guest test completed: Public browser.',
  results: {
    browser: {
      status: 'ready',
      title: 'mr beast - YouTube',
      url: 'https://www.youtube.com/results?search_query=mr+beast',
      screenshot: shot,
      text: 'MrBeast videos',
      summary: 'YouTube results for MrBeast.',
      ...overrides,
    },
  },
})

test('guest proof fits the 5-request guest limit and varies sites/terms', () => {
  assert.ok(GUEST_PROOF_STEPS.length <= GUEST_PROOF_MAX_REQUESTS)
  const hosts = GUEST_PROOF_STEPS.filter((s) => s.expectHost).map((s) => s.expectHost)
  assert.deepEqual([...new Set(hosts)].sort(), ['github.com', 'wikipedia.org', 'youtube.com'])
  assert.equal(GUEST_PROOF_STEPS[1].message, 'You tried')
  // Guest browser needs exact URLs; no send/post prompts anywhere.
  for (const step of GUEST_PROOF_STEPS.filter((s) => !s.praise)) {
    assert.match(step.message, /https:\/\//, step.id)
  }
  assert.ok(!GUEST_PROOF_STEPS.some((s) => /\b(?:send|post|publish|email)\b/i.test(s.message)))
})

test('evaluateGuestStep: honest pass, and each fake-success shape fails', () => {
  const step = GUEST_PROOF_STEPS[0]
  const ok = evaluateGuestStep(step, browserPayload())
  assert.equal(ok.ok, true)
  assert.equal(ok.evidence.host, 'youtube.com')
  assert.ok(ok.evidence.screenshotHash && !JSON.stringify(ok).includes(shot))

  assert.equal(evaluateGuestStep(step, { reply: 'Done!', results: {} }).ok, false)
  assert.equal(evaluateGuestStep(step, browserPayload({ status: 'failed', error: 'bot check' })).ok, false)
  assert.equal(evaluateGuestStep(step, browserPayload({ url: 'https://example.com/' })).ok, false)
  assert.equal(evaluateGuestStep(step, browserPayload({ screenshot: 'data:image/png;base64,AA' })).ok, false)
  assert.equal(evaluateGuestStep(step, browserPayload({ title: 'Other', text: 'nothing', summary: 'nothing' })).ok, false)
  const leaked = browserPayload()
  leaked.reply = 'job_id 123e4567-e89b-12d3-a456-426614174000 done'
  assert.equal(evaluateGuestStep(step, leaked).ok, false)
})

test('praise step: thank-you passes, cancellation fails', () => {
  const praise = GUEST_PROOF_STEPS[1]
  assert.equal(evaluateGuestStep(praise, { reply: 'Thank you, that means a lot!', results: {} }).ok, true)
  assert.equal(evaluateGuestStep(praise, { reply: 'Task cancelled.', results: {} }).ok, false)
  assert.equal(evaluateGuestStep(praise, { reply: 'Okay.', results: {} }).ok, false)
})

test('markdown report is labelled NOT release-qualifying with hashed job refs', () => {
  const md = guestProofMarkdown({
    base: 'https://alphatekx-ai.pages.dev',
    startedAt: '2026-12-17T08:00:00.000Z',
    finishedAt: '2026-12-17T08:05:00.000Z',
    health: { ok: true, failures: [] },
    requestsUsed: 1,
    summary: { passed: 0, failed: 0, notRun: 1 },
    steps: [{
      id: 'guest-ex01-youtube-mrbeast', examRef: 'EX-01 (guest analogue)', status: 'not-run',
      latencyMs: null, jobHash: 'a'.repeat(64), evidence: {}, failures: ['not run: stopped after HTTP 429'],
    }],
  })
  assert.match(md, /NOT release-qualifying/)
  assert.match(md, /job sha256:aaaaaaaa…/)
  assert.ok(!md.includes('a'.repeat(64)))
})
