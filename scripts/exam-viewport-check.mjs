// EX-50 phone-fit harness: real Chromium, real Vite preview build of
// the app shell (?preview=1 fake signed-in user), /api/ mocked, all
// external requests blocked. Asserts at 360x740 and 320x568: no
// horizontal overflow, composer fully on-screen and typeable, home
// visible, sidebar opens with every item reachable inside the width.
// Honest scope: this is the preview shell with mock API — the owner's
// real phone + keyboard remains the owner-live proof.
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
      console.log(`✔ ${viewport.width}x${viewport.height}: no overflow, composer + sidebar usable`)
    }
  }
  process.exit(failed ? 1 : 0)
}
