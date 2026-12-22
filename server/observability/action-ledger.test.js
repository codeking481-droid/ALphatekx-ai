import test from 'node:test'
import assert from 'node:assert/strict'
import {
  actionProof,
  actionSurface,
  createActionLedger,
  verifyActionLedger,
} from './action-ledger.js'

test('action surfaces classify browser, computer and terminal tools', () => {
  assert.equal(actionSurface('biz_browser_browse'), 'browser')
  assert.equal(actionSurface('computer_click'), 'computer')
  assert.equal(actionSurface('coder_run_checks'), 'terminal')
  assert.equal(actionSurface('github_push'), 'terminal')
  assert.equal(actionSurface('gmail_send'), 'tool')
})

test('proof is structural and redacted: no query tokens, screenshot bytes or stdout', () => {
  const browser = actionProof('biz_browser_browse', {
    finalUrl: 'https://example.com/account?token=secret-value#frag',
    title: 'Account',
    steps: [{}, {}, {}],
  })
  assert.equal(browser.url, 'example.com/account')
  assert.equal(JSON.stringify(browser).includes('secret-value'), false)
  assert.equal(browser.stepCount, 3)

  const computer = actionProof('computer_screenshot', {
    success: true,
    screenshot: { mimeType: 'image/jpeg', data: 'a'.repeat(4000) },
    screen_size: { width: 1920, height: 1080 },
    windows: [{ title: 'a' }, { title: 'b' }],
  })
  assert.equal(computer.screenshot.present, true)
  assert.equal(computer.screenshot.width, 1920)
  assert.equal(JSON.stringify(computer).includes('aaaa'), false)
  assert.equal(computer.windowCount, 2)

  const terminal = actionProof('coder_run_checks', {
    checks: [{ name: 'test', status: 'passed', exitCode: 0, stdout: 'TOKEN=abc' }],
    files: ['src/a.js'],
  })
  assert.deepEqual(terminal.checks, [{ name: 'test', status: 'passed', exitCode: 0 }])
  assert.equal(JSON.stringify(terminal).includes('TOKEN'), false)
  assert.deepEqual(terminal.files, { count: 1, names: ['src/a.js'] })
})

test('ledger hash chain verifies and detects tampering', () => {
  let tick = 0
  const ledger = createActionLedger({
    toolId: 'biz_browser_browse', executionId: 'exec-1', jobId: 'job-1',
    now: () => 1_700_000_000_000 + (tick += 1000),
  })
  ledger.record('started', { attempt: 1 })
  ledger.record('uncertain', { durationMs: 5000, uncertain: true, code: 'TOOL_TIMEOUT' })
  ledger.record('reconciled_completed', {
    durationMs: 6200, uncertain: false,
    proof: actionProof('biz_browser_browse', { finalUrl: 'https://example.com/done', title: 'Done' }),
  })
  const snapshot = ledger.snapshot()
  assert.equal(snapshot.surface, 'browser')
  assert.equal(snapshot.state, 'reconciled_completed')
  assert.equal(snapshot.entryCount, 3)
  assert.deepEqual(verifyActionLedger(snapshot), {
    valid: true, entryCount: 3, headHash: snapshot.headHash,
  })

  const tampered = JSON.parse(JSON.stringify(snapshot))
  tampered.entries[1].state = 'completed'
  assert.equal(verifyActionLedger(tampered).valid, false)
  assert.equal(verifyActionLedger(null).valid, false)
  assert.equal(verifyActionLedger({ entries: 'nope' }).valid, false)
})
