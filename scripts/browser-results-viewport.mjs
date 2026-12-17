// Owner attempt-4 proof: signed-in preview shell, mocked conversation
// carrying a Partial browser presentation. Asserts the Chrome results
// surface + first card are on the first screen (no blank gap) at
// 360x740 and 320x568, and saves screenshots.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveChromiumExecutable, VIEWPORTS } from './exam-viewport-check.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const OUT = process.env.BIZ_SCREENSHOT_DIR ||
  path.join(ROOT, '..', '..', 'files', 'screenshots-attempt4')

const results = Array.from({ length: 10 }, (_, i) => ({
  kind: 'video',
  title: ['I Recreated Video Games In Real Life', 'Drive Around Earth In Lamborghini, Keep It!',
    '$250,000 Hunger Games In Real Life', 'Beat Professional Athlete, Win $100,000'][i % 4],
  channel: 'MrBeast',
  meta: `${(22 + i * 17).toLocaleString()},970,393 views`,
  url: `https://www.youtube.com/watch?v=fixture${i}`,
  thumbnailUrl: 'https://i.ytimg.com/vi/fixture/hqdefault.jpg',
}))
const messages = [
  { id: 'u1', role: 'user', content: 'open youtube search mr beast' },
  {
    id: 'a1', role: 'assistant',
    content: 'Found 10 real results in Biz Browser — tap a card to open it.',
    presentation: {
      status: 'partial', verifiedPage: false, road: 'youtube-public-results',
      wallKind: 'blank', query: 'mr beast',
      pageUrl: 'https://www.youtube.com/results?search_query=mr+beast',
      pageTitle: 'mr beast - YouTube', results,
    },
  },
]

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
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('Vite dev server did not start')
}

const { chromium } = await import('playwright-core')
const port = await freePort()
const baseUrl = `http://127.0.0.1:${port}`
const vite = spawn(process.execPath,
  [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
    '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
  { cwd: ROOT, detached: true, stdio: 'ignore' })
let browser
let failed = false
try {
  await waitForServer(baseUrl)
  browser = await chromium.launch({
    executablePath: resolveChromiumExecutable(chromium), args: ['--no-sandbox'],
  })
  mkdirSync(OUT, { recursive: true })
  for (const viewport of VIEWPORTS) {
    const page = await browser.newPage({ viewport })
    await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
      const { pathname } = new URL(route.request().url())
      const body = pathname.endsWith('/messages')
        ? { items: messages }
        : pathname.startsWith('/api/conversations/')
          ? { id: 'fixture', project_id: null }
          : { items: [], user: null }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname),
      (route) => route.abort())
    await page.goto(`${baseUrl}/c/fixture?preview=1`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    const surface = page.locator('[aria-label="Biz Browser results"]')
    await surface.waitFor({ state: 'visible', timeout: 15_000 })
    await page.waitForTimeout(400)
    const box = await surface.boundingBox()
    const firstCard = await surface.locator('a').first().boundingBox()
    const summary = await page.locator('text=Found 10 real results').first().boundingBox()
    const gap = box && summary ? Math.round(box.y - (summary.y + summary.height)) : null
    const checks = {
      surfaceTop: box ? Math.round(box.y) : null,
      firstCardTop: firstCard ? Math.round(firstCard.y) : null,
      summaryToSurfaceGapPx: gap,
      viewport,
    }
    console.log(JSON.stringify(checks))
    if (!box || box.y > viewport.height - 160) { failed = true; console.error('✖ surface below first screen') }
    if (!firstCard || firstCard.y > viewport.height - 60) { failed = true; console.error('✖ first card below first screen') }
    if (gap === null || gap > 24) { failed = true; console.error(`✖ blank gap ${gap}px`) }
    await page.screenshot({ path: path.join(OUT, `browser-results-${viewport.width}x${viewport.height}.png`) })
    await page.close()
  }
} finally {
  await browser?.close().catch(() => {})
  try { process.kill(-vite.pid, 'SIGTERM') } catch { vite.kill('SIGTERM') }
}
console.log(failed ? 'FAIL' : `PASS screenshots in ${OUT}`)
process.exit(failed ? 1 : 0)
