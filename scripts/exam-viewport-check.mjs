// EX-50 phone-fit + EX-10 scroll harness: real Chromium, real Vite
// dev build of the app shell (?preview=1 fake signed-in user for the
// fit checks; a mocked signed-in session + active browsing job for
// EX-10), /api/ mocked, all external requests blocked. Asserts at
// 360x740 and 320x568: no horizontal overflow, composer fully
// on-screen and typeable, home visible, sidebar opens with every
// item reachable inside the width; and (EX-10, signed-in + guest)
// scrolling up while Biz browses is never yanked back as content
// grows below, the "Jump to live" pill appears without shrinking
// the scroll viewport, and tapping it returns to the live bottom.
// Honest scope: this is the app shell with mock API — the owner's
// real phone scroll feel + keyboard remains the owner-live proof.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const VIEWPORTS = [
  { width: 360, height: 740 },
  { width: 320, height: 568 },
]
const SIDEBAR_ITEMS = ['New chat', 'Search', 'Agents', 'Projects', 'Automations', 'History',
  'Connections', 'Approvals', 'Skills', 'Memory', 'Settings']

export function resolveChromiumExecutable(chromium) {
  const candidates = []
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) candidates.push(process.env.PLAYWRIGHT_CHROMIUM_PATH)
  try { candidates.push(chromium.executablePath()) } catch { /* not installed */ }
  const puppeteerCache = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome')
  try {
    for (const entry of readdirSync(puppeteerCache).sort().reverse()) {
      candidates.push(path.join(puppeteerCache, entry, 'chrome-linux64', 'chrome'))
      candidates.push(path.join(puppeteerCache, entry, 'chrome-linux', 'chrome'))
    }
  } catch { /* no puppeteer cache */ }
  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/meta-chromium/chrome')
  const found = candidates.find((candidate) => candidate && existsSync(candidate))
  if (!found) {
    throw new Error('No Chromium executable found for the viewport check ' +
      '(set PLAYWRIGHT_CHROMIUM_PATH). Failing plainly instead of skipping.')
  }
  return found
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) { lastError = error }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Vite preview did not start: ${lastError?.message || 'timeout'}`)
}

// ---- EX-10: scroll up while Biz browses, never yanked, Jump to live ----
const EX10_MESSAGES = Array.from({ length: 24 }, (_, i) => ({
  id: `ex10-m${i}`,
  role: i % 2 ? 'assistant' : 'user',
  content: `EX10 message ${i}. ` +
    'Biz is browsing and the live view keeps growing below while you read older messages in peace. '.repeat(3),
}))

async function scrollMetrics(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.biz-chat-scroll')
    if (!el) return null
    return {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      dist: el.scrollHeight - el.scrollTop - el.clientHeight,
    }
  }).catch(() => null)
}

// Wait until Biz is actually working (job ticks flowing) AND the chat
// is pinned to the live bottom, so the scroll-up starts from the
// exact EX-10 setup instead of a half-loaded chat.
async function waitPinnedWorking(page, isWorking, label, failures) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const metrics = await scrollMetrics(page)
    if (isWorking() && metrics && metrics.scrollHeight > metrics.clientHeight * 2 && metrics.dist <= 96) {
      await page.waitForTimeout(700)
      const settled = await scrollMetrics(page)
      if (settled && settled.dist <= 96) return settled
    }
    await page.waitForTimeout(250)
  }
  failures.push(`EX-10 ${label}: never reached pinned live bottom while Biz working`)
  return null
}

async function exerciseJumpToLive(page, viewport, label, failures, { observeMs, expectGrowth }) {
  const before = await scrollMetrics(page)
  await page.mouse.move(viewport.width / 2, Math.round(viewport.height * 0.45))
  await page.mouse.wheel(0, -700)
  await page.waitForTimeout(500)
  const up = await scrollMetrics(page)
  if (!up || up.scrollTop >= before.scrollTop - 200) {
    failures.push(`EX-10 ${label}: wheel-up did not scroll up (${JSON.stringify({ before, up })})`)
    return
  }
  const pill = page.locator('button:text-is("Jump to live")')
  if (!(await pill.isVisible().catch(() => false))) {
    failures.push(`EX-10 ${label}: "Jump to live" not visible after scrolling up`)
    return
  }
  const pillBox = await pill.boundingBox()
  if (!pillBox || pillBox.x < 0 || pillBox.x + pillBox.width > viewport.width + 1) {
    failures.push(`EX-10 ${label}: jump pill cut horizontally: ${JSON.stringify(pillBox)} viewport=${viewport.width}`)
  }
  // The pill slot is reserved while Biz works: its appearance must
  // not shrink the scroll viewport and jump the content being read.
  if (up.clientHeight !== before.clientHeight) {
    failures.push(`EX-10 ${label}: scroll viewport shrank when jump pill appeared: clientHeight ${before.clientHeight} -> ${up.clientHeight}`)
  }
  await page.waitForTimeout(observeMs)
  const after = await scrollMetrics(page)
  if (!after || Math.abs(after.scrollTop - up.scrollTop) > 2) {
    failures.push(`EX-10 ${label}: position yanked while reading: scrollTop ${up.scrollTop} -> ${after?.scrollTop}`)
  }
  if (expectGrowth && after && after.scrollHeight <= up.scrollHeight) {
    failures.push(`EX-10 ${label}: no content growth below during observation (scrollHeight ${up.scrollHeight} -> ${after.scrollHeight}); no-yank unproven`)
  }
  await pill.click()
  const landed = await page.waitForFunction(() => {
    const el = document.querySelector('.biz-chat-scroll')
    return el && (el.scrollHeight - el.scrollTop - el.clientHeight) <= 96
  }, null, { timeout: 10_000 }).then(() => true).catch(() => false)
  if (!landed) failures.push(`EX-10 ${label}: "Jump to live" did not return to the live bottom`)
  await page.waitForTimeout(600)
  if (await pill.isVisible().catch(() => false)) {
    failures.push(`EX-10 ${label}: jump pill still visible after returning to live bottom`)
  }
}

async function checkChatScroll(browser, baseUrl, viewport, failures) {
  // Signed-in chat resuming an active browsing job: progress ticks
  // grow the partial reply below while the user reads above.
  {
    const page = await browser.newPage({ viewport })
    try {
      let tick = 0
      const progress = () => ({
        stage: 'biz_browser', message: 'Browsing the web…',
        partialReply: 'Live browsing update line.\n\n'.repeat(2 + tick * 2),
        current_url: 'https://example.com/',
      })
      await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
        const p = new URL(route.request().url()).pathname
        const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
        if (p === '/api/auth/get-session') return json({ user: { name: 'EX10', email: 'ex10@example.com' } })
        if (p === '/api/account/status') return json({ emailVerified: true, verificationRequired: false, ageConfirmed18: true, adsOptOut: true, plan: 'free' })
        if (p === '/api/conversations/ex10/messages') return json({ items: EX10_MESSAGES })
        if (p === '/api/conversations/ex10') return json({ id: 'ex10', project_id: null })
        if (p === '/api/jobs/active') return json({ items: [{ id: 'ex10-job', conversation_id: 'ex10', message: '' }] })
        if (p === '/api/jobs/ex10-job/stream') {
          tick += 1
          const data = { jobId: 'ex10-job', status: 'running', progress: progress() }
          return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `id: ${tick}\ndata: ${JSON.stringify(data)}\n\n` })
        }
        if (p === '/api/jobs/ex10-job') { tick += 1; return json({ id: 'ex10-job', status: 'running', progress: progress() }) }
        return json({ items: [], user: null })
      })
      await page.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort())
      await page.goto(`${baseUrl}/c/ex10`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
      await page.locator('.biz-chat-scroll').waitFor({ state: 'visible', timeout: 15_000 })
      if (await waitPinnedWorking(page, () => tick > 0, 'chat', failures)) {
        await exerciseJumpToLive(page, viewport, 'chat', failures, { observeMs: 2_500, expectGrowth: true })
      }
    } catch (error) {
      failures.push(`EX-10 chat: ${error.message}`)
    } finally {
      await page.close().catch(() => {})
    }
  }
  // Guest chat resuming a pending browsing job: same scroll contract.
  {
    const page = await browser.newPage({ viewport })
    try {
      let tick = 0
      const guestMessages = [...EX10_MESSAGES, { id: 'a-last', role: 'assistant', content: '', loading: true }]
      await page.addInitScript((msgs) => {
        localStorage.setItem('biz-guest-session-v1', JSON.stringify({
          token: 'ex10-token', pending: { jobId: 'g1', assistantId: 'a-last' }, messages: msgs,
        }))
      }, guestMessages)
      await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
        const p = new URL(route.request().url()).pathname
        const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
        if (p === '/api/guest/jobs/g1') {
          tick += 1
          return json({ id: 'g1', status: 'running', progress: { stage: 'biz_browser', message: 'Browsing…', partialReply: 'Live guest update line.\n\n'.repeat(2 + tick), current_url: 'https://example.com/' } })
        }
        return json({ items: [], user: null })
      })
      await page.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort())
      await page.goto(`${baseUrl}/try-biz`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
      await page.locator('.biz-chat-scroll').waitFor({ state: 'visible', timeout: 15_000 })
      if (await waitPinnedWorking(page, () => tick > 0, 'guest', failures)) {
        await exerciseJumpToLive(page, viewport, 'guest', failures, { observeMs: 1_500, expectGrowth: false })
      }
    } catch (error) {
      failures.push(`EX-10 guest: ${error.message}`)
    } finally {
      await page.close().catch(() => {})
    }
  }
}


async function checkChatFit(browser, baseUrl, viewport, failures) {
  const page = await browser.newPage({ viewport })
  try {
    const imageId = '123e4567-e89b-42d3-a456-426614174000'
    const messages = [
      { id: 'fit-u', role: 'user', content: 'Create an image and explain it in detail.' },
      { id: 'fit-a', role: 'assistant', content: `Image created.\n\n![Generated image](/api/files/${imageId}/preview)\n\n[Preview](/api/files/${imageId}/preview) · [Download generated-image.png](/api/files/${imageId})\n\n${'Long phone-fit explanation that must wrap cleanly without pushing the composer or image card off screen. '.repeat(12)}` },
    ]
    await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
      const p = new URL(route.request().url()).pathname
      const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
      if (p === '/api/auth/get-session') return json({ user: { name: 'EX50', email: 'ex50@example.com' } })
      if (p === '/api/account/status') return json({ emailVerified: true, verificationRequired: false, ageConfirmed18: true, adsOptOut: true, plan: 'free' })
      if (p === '/api/conversations/ex50/messages') return json({ items: messages })
      if (p === '/api/conversations/ex50') return json({ id: 'ex50', project_id: null })
      if (p === '/api/jobs/active') return json({ items: [] })
      if (p === `/api/files/${imageId}/preview`) {
        return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rXcAAAAASUVORK5CYII=', 'base64') })
      }
      return json({ items: [], user: null })
    })
    await page.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort())
    await page.goto(`${baseUrl}/c/ex50`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    const composer = page.locator('[aria-label="Ask Biz anything"]').last()
    await composer.waitFor({ state: 'visible', timeout: 15_000 })
    const image = page.locator('img[alt="generated-image.png"], img[alt="Generated image"]').first()
    await image.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => failures.push('EX-50 chat: inline image card not visible'))
    const metrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }))
    if (metrics.scrollWidth > metrics.innerWidth || metrics.bodyScrollWidth > metrics.innerWidth) {
      failures.push(`EX-50 chat overflow: ${JSON.stringify(metrics)}`)
    }
    for (const [label, locator] of [['chat composer', composer], ['inline image', image]]) {
      const box = await locator.boundingBox().catch(() => null)
      if (!box) { failures.push(`EX-50 ${label}: no bounding box`); continue }
      if (box.x < -1 || box.x + box.width > viewport.width + 1) {
        failures.push(`EX-50 ${label} cut horizontally: ${JSON.stringify(box)} viewport=${viewport.width}`)
      }
      if (label === 'chat composer' && box.y + box.height > viewport.height + 1) {
        failures.push(`EX-50 chat composer below fold: ${JSON.stringify(box)} viewport=${viewport.height}`)
      }
    }
    await composer.click()
    await composer.pressSequentially('phone fit check', { delay: 5 })
    const typed = await composer.inputValue().catch(() => '')
    if (!typed.includes('phone fit check')) failures.push('EX-50 chat composer did not accept typing')
    // Sidebar from chat: every item must be reachable, not merely in DOM.
    await page.locator('[aria-label="Open menu"]').first().click()
    await page.waitForTimeout(600)
    for (const item of SIDEBAR_ITEMS) {
      const locator = page.locator(`:text-is("${item}"):visible`).first()
      await locator.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {})
      const box = await locator.boundingBox().catch(() => null)
      if (!box || box.x < -1 || box.x + box.width > viewport.width + 1 || box.y < -1 || box.y + box.height > viewport.height + 1) {
        failures.push(`EX-50 chat sidebar item "${item}" not reachable on-screen: ${JSON.stringify(box)}`)
      }
    }
  } catch (error) {
    failures.push(`EX-50 chat: ${error.message}`)
  } finally {
    await page.close().catch(() => {})
  }
}

async function checkViewport(browser, baseUrl, viewport) {
  const failures = []
  const page = await browser.newPage({ viewport })
  try {
    // Mock ONLY the API namespace: a '**/api/**' glob would also eat
    // the /src/api/client.js module and break the page.
    await page.route((url) => url.pathname.startsWith('/api/'), (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"user":null}' }))
    await page.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname),
      (route) => route.abort())
    await page.goto(`${baseUrl}/?preview=1`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    const composer = page.locator('[aria-label="Ask Biz anything"]')
    await composer.waitFor({ state: 'visible', timeout: 15_000 })

    const metrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }))
    if (metrics.scrollWidth > metrics.innerWidth) {
      failures.push(`document overflow: scrollWidth ${metrics.scrollWidth} > innerWidth ${metrics.innerWidth}`)
    }
    if (metrics.bodyScrollWidth > metrics.innerWidth) {
      failures.push(`body overflow: scrollWidth ${metrics.bodyScrollWidth} > innerWidth ${metrics.innerWidth}`)
    }

    const box = await composer.boundingBox()
    if (!box) failures.push('composer has no bounding box')
    else {
      if (box.x < 0 || box.x + box.width > viewport.width + 1) {
        failures.push(`composer cut horizontally: x=${box.x} width=${box.width} viewport=${viewport.width}`)
      }
      if (box.y + box.height > viewport.height + 1) {
        failures.push(`composer below fold: bottom=${box.y + box.height} viewport=${viewport.height}`)
      }
    }
    // Composer is typeable (keyboard path) and stays on-screen.
    await composer.click()
    await composer.pressSequentially('hello biz', { delay: 10 })
    const typed = await composer.inputValue().catch(() => '')
    if (!typed.includes('hello biz')) failures.push(`composer did not accept typing (value="${typed}")`)

    // Sidebar: open via hamburger, every item reachable in-width.
    await page.locator('[aria-label="Open menu"]').first().click()
    // :visible skips the hidden desktop sidebar copy of the same nav.
    await page.locator(':text-is("Settings"):visible').first()
      .waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForTimeout(600) // drawer slide-in settle
    for (const item of SIDEBAR_ITEMS) {
      const locator = page.locator(`:text-is("${item}"):visible`).first()
      const itemBox = await locator.boundingBox().catch(() => null)
      if (!itemBox) { failures.push(`sidebar item "${item}" not visible`); continue }
      if (itemBox.x < -1 || itemBox.x + itemBox.width > viewport.width + 1) {
        failures.push(`sidebar item "${item}" cut: x=${itemBox.x} width=${itemBox.width}`)
      }
    }
    const afterDrawer = await page.evaluate(() => document.documentElement.scrollWidth)
    if (afterDrawer > viewport.width) {
      failures.push(`overflow after drawer open: scrollWidth ${afterDrawer} > ${viewport.width}`)
    }
    // Agents control room: one screen, no horizontal overflow, roster
    // and takeover entry reachable at this exact phone shape.
    await page.goto(`${baseUrl}/agents?preview=1`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    await page.locator('h1:text-is("Agents")').first()
      .waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('[aria-label="Agent roster"]').first()
      .waitFor({ state: 'visible', timeout: 15_000 })
    const agentsMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      bodyScrollHeight: document.body.scrollHeight,
    }))
    if (agentsMetrics.scrollWidth > agentsMetrics.innerWidth) {
      failures.push(`agents overflow: scrollWidth ${agentsMetrics.scrollWidth} > ${agentsMetrics.innerWidth}`)
    }
    if (agentsMetrics.bodyScrollHeight > agentsMetrics.innerHeight + 1) {
      failures.push(`agents page scrolls past one screen: body ${agentsMetrics.bodyScrollHeight} > ${agentsMetrics.innerHeight}`)
    }
    const rosterBox = await page.locator('[aria-label="Agent roster"]').first().boundingBox()
    if (!rosterBox || rosterBox.y + rosterBox.height > viewport.height + 1) {
      failures.push(`agents roster below fold: ${JSON.stringify(rosterBox)} viewport=${viewport.height}`)
    }
    // EX-10 scroll contract at this exact phone shape (own pages:
    // mocked signed-in session + guest session, active browsing job).
    await checkChatScroll(browser, baseUrl, viewport, failures)
    await checkChatFit(browser, baseUrl, viewport, failures)
  } finally {
    await page.close().catch(() => {})
  }
  return failures
}

export async function runViewportCheck() {
  const { chromium } = await import('playwright-core')
  const executablePath = resolveChromiumExecutable(chromium)
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const vite = spawn(process.execPath,
    [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
      '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    { cwd: ROOT, detached: true, stdio: 'ignore' })
  let browser
  try {
    await waitForServer(baseUrl)
    browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
    const results = []
    for (const viewport of VIEWPORTS) {
      const failures = await checkViewport(browser, baseUrl, viewport)
      results.push({ viewport, failures })
    }
    return results
  } finally {
    await browser?.close().catch(() => {})
    try { process.kill(-vite.pid, 'SIGTERM') } catch { vite.kill('SIGTERM') }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = await runViewportCheck()
  let failed = false
  for (const { viewport, failures } of results) {
    if (failures.length) {
      failed = true
      console.error(`✖ ${viewport.width}x${viewport.height}: ${failures.join('; ')}`)
    } else {
      console.log(`✔ ${viewport.width}x${viewport.height}: no overflow, composer + sidebar usable, EX-10 Jump to live holds (chat + guest)`)
    }
  }
  process.exit(failed ? 1 : 0)
}
