import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
const ROOT = '/home/hatch/workspace/goals/biz-autonomous-ai-finish/work/ALphatekx-ai'
const OUT = '/home/hatch/workspace/goals/biz-autonomous-ai-finish/files/screenshots-goal-ledger'
const { buildPortfolio, planManagerTick } = await import(path.join(ROOT, 'server/portfolio/manager.js'))
const { resolveChromiumExecutable } = await import(path.join(ROOT, 'scripts/exam-viewport-check.mjs'))
const now = new Date()
const room = buildPortfolio({
  now,
  projects: [{ id: 'p1', name: 'Biz Launch' }, { id: 'p2', name: 'Alpha Study' }],
  tasks: [{ id: 't1', project_id: 'p1', title: 'Landing page', status: 'completed', dependencies: [] }],
  jobs: [{ id: 'j1', status: 'running', updated_at: now, input: { message: 'Research competitor pricing' },
    progress: { stage: 'browsing', message: 'Reading 3 sources — leave the chat, Biz continues.' } }],
  automations: [
    { id: 'a1', name: 'Daily LinkedIn draft', status: 'active', project_id: 'p1', timezone: 'Africa/Lagos',
      schedule: { kind: 'daily', hour: 9, minute: 0 }, next_run_at: new Date(now.getTime() + 86400000).toISOString(), runs_done: 12,
      steps: [{ toolId: 'biz_chat_task', input: { prompt: 'Draft one professional LinkedIn post about building Biz in public and put it in Approvals. Nothing posts without approval.' }, description: 'Run through Biz and approval flow.' }] },
    { id: 'a2', name: 'Monday SkinSnap / Biz post', status: 'paused', project_id: 'p1', timezone: 'Africa/Lagos',
      schedule: { kind: 'weekly', weekday: 1, hour: 9, minute: 0 }, next_run_at: null, runs_done: 3,
      steps: [{ toolId: 'biz_chat_task', input: { prompt: 'Prepare the Monday LinkedIn post and request approval.' }, description: 'Prepare post' }] },
    { id: 'a3', name: 'Alpha Study weekly check', status: 'active', project_id: 'p2', timezone: 'Africa/Lagos',
      schedule: { kind: 'cron', expression: '0 8 * * 1' }, next_run_at: new Date(now.getTime() + 2 * 86400000).toISOString(), runs_done: 5,
      steps: [{ toolId: 'biz_chat_task', input: { prompt: 'Check Alpha Study is live and report only if something changed.' }, description: 'Watch' }] },
  ],
  automationRuns: [{ id: 'r1', automation_id: 'a1', status: 'success',
    started_at: new Date(now.getTime() - 86400000).toISOString(), completed_at: new Date(now.getTime() - 86300000).toISOString(),
    what_was_done: [{ description: 'Draft', result: { reply: 'Draft ready in Approvals — nothing posted yet.' } }], error: null, approval_id: null }],
  workflows: [{ id: 'w1', name: 'Morning brief graph', status: 'active', project_id: 'p1', timezone: 'Africa/Lagos',
    schedule: { kind: 'daily', hour: 8, minute: 0 }, next_run_at: new Date(now.getTime() + 3600000).toISOString(),
    approval_status: 'approved', graph_hash: 'abc123',
    graph: { steps: [{ id: 's1', description: 'Read calendar and inbox', dependsOn: [] }] } }],
  workflowRuns: [],
  approvals: [{ id: 'ap1', description: 'Post today\u2019s LinkedIn draft', status: 'pending', created_at: now, expires_at: null }],
})
room.managerTick = planManagerTick(room, { now })
const workflowItems = [{ id: 'w1', name: 'Morning brief graph', status: 'active', timezone: 'Africa/Lagos',
  next_run_at: room.workflows[0].nextRunAt,
  version: { version: 2, approvalStatus: 'approved', graphHash: 'abc123def456' },
  preview: { steps: [
    { id: 's1', order: 1, description: 'Read calendar and inbox', kind: 'tool', toolId: 'calendar', readOnly: true, approval: 'none', dependsOn: [] },
    { id: 's2', order: 2, description: 'Draft the morning brief', kind: 'transform', readOnly: true, approval: 'none', dependsOn: ['s1'] },
  ] } }]
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) }) }
const port = await freePort()
const base = `http://127.0.0.1:${port}`
const vite = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, detached: true, stdio: 'ignore' })
const { chromium } = await import('playwright-core')
let browser
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break } catch {} await new Promise(r => setTimeout(r, 250)) }
  browser = await chromium.launch({ executablePath: resolveChromiumExecutable(chromium), args: ['--no-sandbox'] })
  mkdirSync(OUT, { recursive: true })
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport, colorScheme: 'light' })
    await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
      const { pathname } = new URL(route.request().url())
      const body = pathname === '/api/automations/control-room' ? room
        : pathname === '/api/projects' ? { items: [{ id: 'p1', name: 'Biz Launch' }, { id: 'p2', name: 'Alpha Study' }] }
        : pathname === '/api/workflows' ? { items: workflowItems }
        : pathname.endsWith('/runs') ? { items: room.automations[0] ? [{ id: 'r1', status: 'success', started_at: now, completed_at: now, error: null, approval_id: null, what_was_done: [{ description: 'Draft', result: { reply: 'Draft ready in Approvals — nothing posted yet.' } }] }] : [] }
        : { items: [], user: { id: 'owner', name: 'Owner', email: 'owner@example.com' } }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort())
    await page.goto(`${base}/automations?preview=1`, { waitUntil: 'domcontentloaded', timeout: 20000 })
    await page.locator('text=Set it once').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(600)
    const file = path.join(OUT, `automations-control-room-${viewport.width}x${viewport.height}.png`)
    await page.screenshot({ path: file })
    console.log('saved', file)
    await page.close()
  }
} finally {
  await browser?.close().catch(() => {})
  try { process.kill(-vite.pid, 'SIGTERM') } catch { vite.kill('SIGTERM') }
}
