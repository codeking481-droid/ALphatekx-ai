import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { access, readFile, readdir, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import Jimp from 'jimp'
import { config } from './config.js'
import {
  assertPublicHttpsUrl,
  normalizeBizBrowserUrl,
  verifiedLiveEvidence,
  waitForPageContent,
} from './computer/biz-browser.js'
import { bizBrowserContextOptions } from './computer/browser-runtime.js'
import { installEgressRouteGuard } from './computer/egress-guard.js'

const execFileAsync = promisify(execFile)
const MODULE_PATH = fileURLToPath(import.meta.url)
const REPOSITORY_ROOT = path.dirname(path.dirname(MODULE_PATH))
const DEFAULT_SERVICE_PORT = Number(process.env.BIZ_COMPUTER_PORT || 3020)
const DEFAULT_CDP_URL = 'http://127.0.0.1:9222'
const SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024
const PAGE_TIMEOUT_MS = 20_000

export class BizComputerController {
  constructor({
    display = process.env.BIZ_COMPUTER_DISPLAY || ':99',
    chromiumPath = process.env.BIZ_COMPUTER_CHROMIUM_PATH || '/usr/bin/chromium-browser',
    cdpUrl = DEFAULT_CDP_URL,
    chromiumClient = chromium,
    screenshotCommand = 'scrot',
    screenshotRunner = null,
    screenshotDirectory = '/tmp',
    startScript = path.join(REPOSITORY_ROOT, 'scripts', 'start-biz-computer.sh'),
    processEnv = process.env,
    resolveHost,
  } = {}) {
    this.display = display
    this.chromiumPath = chromiumPath
    this.cdpUrl = cdpUrl
    this.chromiumClient = chromiumClient
    this.screenshotCommand = screenshotCommand
    this.screenshotRunner = screenshotRunner || ((screenshotPath, env) =>
      execFileAsync(this.screenshotCommand, [screenshotPath], { timeout: 10_000, env }))
    this.screenshotDirectory = screenshotDirectory
    this.startScript = startScript
    this.processEnv = processEnv
    this.resolveHost = resolveHost
    this.browser = null
    this.page = null
    this.queue = Promise.resolve()
    this.queuedJobs = 0
    this.busy = false
    this.currentUrl = null
    this.steps = []
    this.viewers = new Map()
    this.desktopStarted = false
    this.browserProcess = null
    this.chromiumVersionCache = { value: null, expiresAt: 0 }
    this.ownerUserId = null
  }

  enqueue(operation) {
    this.queuedJobs += 1
    const current = this.queue.then(async () => {
      this.queuedJobs -= 1
      this.busy = true
      try {
        return await operation()
      } finally {
        this.busy = false
      }
    })
    this.queue = current.catch(() => {})
    return current
  }

  open(url, userId = null) {
    return this.enqueue(async () => {
      const normalized = normalizeBizBrowserUrl(url)
      if (!normalized) throw new Error('Biz Computer only opens public HTTPS website URLs.')
      await this.ensureBrowser()
      await assertPublicHttpsUrl(normalized, this.resolveHost)
      await this.page.goto(normalized, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
      this.ownerUserId = userId
      this.currentUrl = this.page.url()
      this.steps = [`Opened ${new URL(this.currentUrl).hostname}`]
      return this.pageSummaryUnsafe()
    })
  }

  browse(url, searchText, userId) {
    return this.enqueue(async () => {
      const normalized = normalizeBizBrowserUrl(url)
      if (!normalized) throw new Error('Biz Computer only opens public HTTPS website URLs.')
      await this.ensureBrowser()
      await assertPublicHttpsUrl(normalized, this.resolveHost)
      await this.page.goto(normalized, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
      this.ownerUserId = userId
      this.currentUrl = this.page.url()
      this.steps = [`Opened ${new URL(this.currentUrl).hostname}`]
      const page = searchText ? await this.scrollUntilTextUnsafe(searchText) : await this.pageSummaryUnsafe()
      return { ...page, screenshot: await this.captureDesktopScreenshot() }
    })
  }

  performAction({ action, target, text, direction, userId }) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      if (action === 'click') {
        if (typeof target !== 'string' || !target.trim()) throw new Error('A visible button or link name is required.')
        const element = this.page.getByText(target.trim(), { exact: false }).first()
        if (!await element.count()) throw new Error(`Biz Computer could not find a visible page element named “${target.slice(0, 100)}”.`)
        await element.click({ timeout: 5_000 })
        this.steps = [...this.steps, `Clicked “${target.slice(0, 100)}”`].slice(-20)
      } else if (action === 'type') {
        if (typeof text !== 'string' || !text.trim() || text.length > 2_000) throw new Error('Text must contain 1–2,000 characters.')
        if (target) {
          const byLabel = this.page.getByLabel(target, { exact: false })
          const byPlaceholder = this.page.getByPlaceholder(target, { exact: false })
          const field = await byLabel.count() ? byLabel.first() : byPlaceholder.first()
          if (!await field.count()) throw new Error(`Biz Computer could not find the field “${String(target).slice(0, 100)}”.`)
          await field.fill(text)
        } else {
          await this.page.keyboard.type(text, { delay: 8 })
        }
        this.steps = [...this.steps, `Typed ${text.length} characters`].slice(-20)
      } else if (action === 'scroll') {
        await this.scrollUnsafe(direction === 'up' ? -800 : 800)
      }
      this.currentUrl = this.page.url()
      const page = await this.pageSummaryUnsafe()
      return { ...page, screenshot: await this.captureDesktopScreenshot() }
    })
  }

  screenshot(userId = null) {
    return this.enqueue(() => {
      this.assertOwner(userId)
      return this.captureDesktopScreenshot()
    })
  }

  scroll(pixels = 800, userId = null) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      const amount = clampInteger(pixels, -4000, 4000, 800)
      const position = await this.page.evaluate((delta) => {
        window.scrollBy({ top: delta, behavior: 'instant' })
        return Math.round(window.scrollY)
      }, amount)
      this.steps = [...this.steps, `Scrolled ${amount}px (page position ${position}px)`].slice(-20)
      return { scrollY: position, ...(await this.pageSummaryUnsafe()) }
    })
  }

  click(x, y, userId = null) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      const point = validatePoint(x, y)
      await this.page.mouse.click(point.x, point.y)
      await this.page.waitForTimeout(250)
      this.currentUrl = this.page.url()
      this.steps = [...this.steps, `Clicked ${point.x},${point.y}`].slice(-20)
      return this.pageSummaryUnsafe()
    })
  }

  clickTarget(target, userId = null) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      if (typeof target !== 'string' || !target.trim() || target.length > 200) throw new Error('A visible button or link name is required.')
      const element = this.page.getByText(target.trim(), { exact: false }).first()
      if (!await element.count()) throw new Error(`Biz Computer could not find a visible page element named “${target.slice(0, 100)}”.`)
      await element.click({ timeout: 5_000 })
      await this.page.waitForTimeout(250)
      this.currentUrl = this.page.url()
      this.steps = [...this.steps, `Clicked “${target.slice(0, 100)}”`].slice(-20)
      return this.pageSummaryUnsafe()
    })
  }

  type(text, target = null, userId = null) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      if (typeof text !== 'string' || !text.trim() || text.length > 2_000) {
        throw new Error('Text must contain 1–2,000 characters.')
      }
      if (target) {
        const byLabel = this.page.getByLabel(target, { exact: false })
        const byPlaceholder = this.page.getByPlaceholder(target, { exact: false })
        const field = await byLabel.count() ? byLabel.first() : byPlaceholder.first()
        if (!await field.count()) throw new Error(`Biz Computer could not find the field “${String(target).slice(0, 100)}”.`)
        await field.fill(text)
      } else {
        await this.page.keyboard.type(text, { delay: 8 })
      }
      this.steps = [...this.steps, `Typed ${text.length} characters`].slice(-20)
      return this.pageSummaryUnsafe()
    })
  }

  getText(userId = null) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      const text = (await this.page.locator('body').innerText({ timeout: 5_000 })).slice(0, 40_000)
      return { url: this.page.url(), text }
    })
  }

  scrollUntilText(searchText, { pixels = 800, maxSteps = 25, userId = null } = {}) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.requirePage()
      return this.scrollUntilTextUnsafe(searchText, { pixels, maxSteps })
    })
  }

  async scrollUntilTextUnsafe(searchText, { pixels = 800, maxSteps = 25 } = {}) {
      if (typeof searchText !== 'string' || !searchText.trim()) return this.pageSummaryUnsafe()
      const words = searchText.toLowerCase().split(/\s+/).filter((word) => word.length > 2)
      for (let index = 0; index < clampInteger(maxSteps, 1, 25, 25); index += 1) {
        const text = (await this.page.locator('body').innerText({ timeout: 5_000 })).slice(0, 40_000)
        if (words.some((word) => text.toLowerCase().includes(word))) {
          this.steps = [...this.steps, `Found “${searchText.slice(0, 80)}” on the page`].slice(-20)
          return { url: this.page.url(), title: await this.page.title().catch(() => this.page.url()), text, found: true, steps: [...this.steps] }
        }
        const moved = await this.page.evaluate((amount) => {
          const start = window.scrollY
          window.scrollBy({ top: amount, behavior: 'instant' })
          return { start, end: Math.round(window.scrollY), bottom: window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2 }
        }, clampInteger(pixels, 100, 2000, 800))
        if (moved.end === moved.start || moved.bottom) break
      }
      const text = (await this.page.locator('body').innerText({ timeout: 5_000 })).slice(0, 40_000)
      this.steps = [...this.steps, `Reached the end of the page; “${searchText.slice(0, 80)}” was not found`].slice(-20)
      return { url: this.page.url(), title: await this.page.title().catch(() => this.page.url()), text, found: false, steps: [...this.steps] }
  }

  async scrollUnsafe(pixels) {
    const amount = clampInteger(pixels, -4000, 4000, 800)
    const position = await this.page.evaluate((delta) => {
      window.scrollBy({ top: delta, behavior: 'instant' })
      return Math.round(window.scrollY)
    }, amount)
    this.steps = [...this.steps, `Scrolled ${amount}px (page position ${position}px)`].slice(-20)
    return { scrollY: position, ...(await this.pageSummaryUnsafe()) }
  }

  close(userId = null) {
    return this.enqueue(async () => {
      this.assertOwner(userId)
      await this.page?.close().catch(() => {})
      this.page = null
      this.currentUrl = null
      this.ownerUserId = null
      this.steps = [...this.steps, 'Closed the current browser tab'].slice(-20)
      return { closed: true }
    })
  }

  pageSummary() {
    return this.enqueue(() => this.pageSummaryUnsafe())
  }

  async pageSummaryUnsafe() {
    await this.requirePage()
    // Same render wait + snapshot as every other browse lane: title,
    // text, link titles, headings — never the first blank frame.
    const snapshot = await waitForPageContent(this.page, { timeoutMs: 9_000 })
    const gate = verifiedLiveEvidence({ snapshot, screenshotBytes: 1 })
    return {
      url: snapshot.url || this.page.url(),
      title: snapshot.title || this.page.url(),
      text: snapshot.text.slice(0, 40_000),
      links: snapshot.links || [],
      headings: snapshot.headings || [],
      evidence: gate.evidence,
      verified_page: gate.verified,
      partial: !gate.verified,
      steps: [...this.steps],
    }
  }

  assertOwner(userId) {
    if (this.ownerUserId && userId !== this.ownerUserId) {
      throw Object.assign(new Error('Biz Computer is currently being used by another account. Its page and screenshot are private.'), { status: 409 })
    }
  }

  async ensureBrowser() {
    await this.ensureDesktop()
    if (this.browser && this.page?.isClosed() === false) return
    try {
      this.browser = await this.chromiumClient.connectOverCDP(this.cdpUrl, { timeout: 2_000 })
    } catch {
      const existingProcess = await findChromiumProcess()
      if (existingProcess) {
        throw new Error(`Chromium is already running (PID ${existingProcess.pid}) without a reachable remote debugging endpoint at ${this.cdpUrl}; Biz Computer will not start a second browser.`)
      }
      await access(this.chromiumPath).catch(() => {
        throw new Error(`Chromium executable not found at ${this.chromiumPath}.`)
      })
      // No Chromium process exists (checked above): stale Singleton
      // locks in the daemon profile are safe to clear.
      for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        await rm(path.join('/tmp/biz-computer-chromium', name), { force: true }).catch(() => {})
      }
      this.browserProcess = spawn(this.chromiumPath, [
        '--no-sandbox',
        '--disable-gpu',
        '--window-size=1280,800',
        '--lang=en-NG',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=9222',
        '--remote-allow-origins=*',
        '--user-data-dir=/tmp/biz-computer-chromium',
        '--no-first-run',
        '--disable-dev-shm-usage',
      ], {
        detached: true,
        stdio: 'ignore',
        env: { ...this.processEnv, DISPLAY: this.display },
      })
      this.browserProcess.unref()
      this.browser = await this.waitForBrowser()
    }
    let chromiumVersion = null
    try { chromiumVersion = this.browser.version?.() || null } catch { /* omit UA */ }
    const context = this.browser.contexts()[0] ||
      await this.browser.newContext(bizBrowserContextOptions({ chromiumVersion }))
    this.page = context.pages()[0] || await context.newPage()
    this.page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS)
    await installEgressRouteGuard(context.route ? context : this.page, {
      resolveHost: this.resolveHost,
      maxRequestsPerNavigation: 500,
      allowedMethods: ['GET', 'HEAD', 'POST'],
    }).catch(() => {})
  }

  async waitForBrowser() {
    const deadline = Date.now() + 20_000
    let lastError
    while (Date.now() < deadline) {
      try {
        return await this.chromiumClient.connectOverCDP(this.cdpUrl, { timeout: 1_000 })
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
    throw new Error(`Chromium did not expose its debugging endpoint at ${this.cdpUrl}: ${lastError?.message || 'timed out'}`)
  }

  async ensureDesktop() {
    if (this.processEnv.BIZ_COMPUTER_SKIP_DESKTOP_START === '1' || this.desktopStarted) return
    if (process.platform !== 'linux') throw new Error('Biz Computer desktop control is available on the Oracle Linux host only.')
    await execFileAsync('bash', [this.startScript], { timeout: 30_000, env: { ...this.processEnv, DISPLAY: this.display } })
    this.desktopStarted = true
  }

  async requirePage() {
    await this.ensureBrowser()
    if (!this.page || this.page.isClosed()) throw new Error('No Biz Computer browser tab is open. Open a public HTTPS URL first.')
  }

  async captureDesktopScreenshot() {
    await this.ensureDesktop()
    const screenshotPath = path.join(this.screenshotDirectory, `biz-${randomUUID()}.png`)
    try {
      await this.screenshotRunner(screenshotPath, { ...this.processEnv, DISPLAY: this.display })
      const image = await readFile(screenshotPath)
      if (image.length < 10_000 || image.length > SCREENSHOT_MAX_BYTES || image.readUInt32BE(0) !== 0x89504e47) {
        throw new Error('The :99 desktop screenshot was empty, invalid, or larger than 2 MB.')
      }
      return image
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('scrot is not installed on the Biz Computer host.')
      throw error
    } finally {
      await rm(screenshotPath, { force: true }).catch(() => {})
    }
  }

  async captureApprovalScreenshot(userId = null) {
    this.assertOwner(userId)
    const source = await this.captureDesktopScreenshot()
    let image = await Jimp.read(source)
    image = image.resize(480, Jimp.AUTO)
    for (const quality of [55, 40, 30, 20, 10]) {
      const bytes = await image.clone().quality(quality).getBufferAsync(Jimp.MIME_JPEG)
      if (bytes.length <= 45 * 1024) return bytes
    }
    throw new Error('The real :99 desktop preview could not be reduced below the approval screenshot limit.')
  }

  noteViewer(userId) {
    const key = String(userId || 'authenticated')
    this.viewers.set(key, Date.now())
    for (const [viewer, seenAt] of this.viewers) if (Date.now() - seenAt > 10_000) this.viewers.delete(viewer)
    return this.viewers.size
  }

  async status(userId) {
    await this.ensureDesktop()
    const [xvfb, xfce, vnc, novnc, freeRam, chromiumVersion, cdp] = await Promise.all([
      processExists('Xvfb'),
      processExists('xfce4-session'),
      portOpen(5900),
      portOpen(6080),
      freeMemoryMb(),
      this.chromiumVersion(),
      fetch(this.cdpUrl).then((response) => response.ok).catch(() => false),
    ])
    const ownedByCurrentUser = !this.ownerUserId || this.ownerUserId === userId
    return {
      display: this.display,
      chromiumPath: this.chromiumPath,
      chromiumVersion,
      xvfb,
      xfce,
      vnc,
      novnc,
      freeRam,
      browserOpen: cdp,
      title: ownedByCurrentUser && this.page && !this.page.isClosed() ? await this.page.title().catch(() => null) : null,
      ownedByCurrentUser,
      busy: this.busy,
      queuedJobs: this.queuedJobs,
      url: ownedByCurrentUser ? this.currentUrl : null,
      steps: ownedByCurrentUser ? [...this.steps] : [],
      viewerCount: this.noteViewer(userId),
    }
  }

  async chromiumVersion() {
    if (this.chromiumVersionCache.expiresAt > Date.now()) return this.chromiumVersionCache.value
    this.chromiumVersionCache.value = await chromiumVersionFor(this.chromiumPath)
    this.chromiumVersionCache.expiresAt = Date.now() + 60_000
    return this.chromiumVersionCache.value
  }

  async restart(userId = null) {
    this.desktopStarted = false
    this.page = null
    if (this.browser) {
      await this.browser.close().catch(() => {})
      this.browser = null
    }
    await this.ensureDesktop()
    return this.status(userId)
  }
}

export class BizComputerClient {
  constructor({ baseUrl = `http://127.0.0.1:${process.env.BIZ_COMPUTER_PORT || DEFAULT_SERVICE_PORT}`, token = process.env.BIZ_COMPUTER_SERVICE_TOKEN || config.authSecret || '' } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.token = token
  }

  status(viewerId) { return this.json('GET', `/status${viewerId ? `?viewerId=${encodeURIComponent(viewerId)}` : ''}`) }
  open(url, userId) { return this.json('POST', '/open', { url, userId }) }
  browse(url, searchText, userId) { return this.json('POST', '/browse', { url, searchText, userId }) }
  scroll(pixels, userId) { return this.json('POST', '/scroll', { pixels, userId }) }
  click(x, y, userId) { return this.json('POST', '/click', { x, y, userId }) }
  clickTarget(target, userId) { return this.json('POST', '/click-text', { target, userId }) }
  type(text, target, userId) { return this.json('POST', '/type', { text, target, userId }) }
  performAction(input) { return this.json('POST', '/action', input) }
  getText(userId) { return this.json('GET', `/text${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`) }
  scrollUntilText(searchText, options = {}) { return this.json('POST', '/find-text', { searchText, ...options }) }
  close(userId) { return this.json('POST', '/close', { userId }) }
  restart(userId) { return this.json('POST', '/restart', { userId }) }
  async screenshot(userId) {
    let response
    try {
      response = await fetch(`${this.baseUrl}/screenshot${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`, { headers: this.headers() })
    } catch (cause) {
      throw Object.assign(new Error('Biz Computer daemon is offline or unreachable.'), { status: 503, cause })
    }
    if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status })
    return Buffer.from(await response.arrayBuffer())
  }

  async approvalScreenshot(userId) {
    let response
    try {
      response = await fetch(`${this.baseUrl}/screenshot?userId=${encodeURIComponent(userId)}&preview=1`, { headers: this.headers() })
    } catch (cause) {
      throw Object.assign(new Error('Biz Computer daemon is offline or unreachable.'), { status: 503, cause })
    }
    if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status })
    return (await response.json()).screenshot
  }

  async json(method, endpoint, body) {
    let response
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, {
        method,
        headers: { ...this.headers(), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch (cause) {
      throw Object.assign(new Error('Biz Computer daemon is offline or unreachable.'), { status: 503, cause })
    }
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw Object.assign(new Error(result.error || `Biz Computer service returned HTTP ${response.status}.`), { status: response.status })
    }
    return result
  }

  headers() { return this.token ? { authorization: `Bearer ${this.token}` } : {} }
}

export const bizComputer = process.env.BIZ_COMPUTER_DIRECT === '1'
  ? new BizComputerController()
  : new BizComputerClient()

export async function getBizComputerHealth(client = bizComputer, viewerId = null) {
  try {
    const desktop = await client.status(viewerId)
    const ready = Boolean(desktop?.xvfb && desktop?.xfce && desktop?.vnc && desktop?.novnc)
    return {
      running: ready,
      status: ready ? 'running' : 'starting',
      lastError: ready ? null : 'Desktop services (Xvfb/XFCE/VNC/noVNC) are not all ready yet.',
      desktop,
    }
  } catch (error) {
    return {
      running: false,
      status: 'not_running',
      lastError: typeof error?.message === 'string' && error.message.trim()
        ? error.message.trim()
        : 'Biz Computer daemon is not running.',
      desktop: null,
    }
  }
}

export function createBizComputerDaemon({
  controller = new BizComputerController(),
  port = Number(process.env.BIZ_COMPUTER_PORT || DEFAULT_SERVICE_PORT),
  host = (process.env.BIZ_COMPUTER_HOST || '127.0.0.1').trim() || '127.0.0.1',
  token = process.env.BIZ_COMPUTER_SERVICE_TOKEN || config.authSecret || '',
} = {}) {
  const server = createServer(async (request, response) => {
    if (!token || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Unauthorized Biz Computer service request.' }))
      return
    }
    const route = new URL(request.url, `http://127.0.0.1:${port}`)
    try {
      if (request.method === 'GET' && route.pathname === '/status') return sendJson(response, 200, await controller.status(route.searchParams.get('viewerId')))
      if (request.method === 'GET' && route.pathname === '/screenshot') {
        if (route.searchParams.get('preview') === '1') {
          controller.assertOwner(route.searchParams.get('userId'))
          const preview = await controller.captureApprovalScreenshot(route.searchParams.get('userId'))
          return sendJson(response, 200, { screenshot: `data:image/jpeg;base64,${preview.toString('base64')}` })
        }
        return sendPng(response, await controller.screenshot(route.searchParams.get('userId')))
      }
      if (request.method === 'GET' && route.pathname === '/text') return sendJson(response, 200, await controller.getText(route.searchParams.get('userId')))
      if (request.method === 'POST') {
        const body = await readJsonBody(request)
        if (route.pathname === '/browse') {
          const result = await controller.browse(body.url, body.searchText, body.userId)
          const screenshot = result.screenshot
          return sendJson(response, 200, {
            ...result,
            screenshot: `data:image/png;base64,${screenshot.toString('base64')}`,
            screenshot_bytes: screenshot.length,
          })
        }
        if (route.pathname === '/action') {
          const result = await controller.performAction(body)
          const screenshot = result.screenshot
          return sendJson(response, 200, {
            ...result,
            screenshot: `data:image/png;base64,${screenshot.toString('base64')}`,
            screenshot_bytes: screenshot.length,
          })
        }
        if (route.pathname === '/open') return sendJson(response, 200, await controller.open(body.url, body.userId))
        if (route.pathname === '/scroll') return sendJson(response, 200, await controller.scroll(body.pixels, body.userId))
        if (route.pathname === '/click') return sendJson(response, 200, await controller.click(body.x, body.y, body.userId))
        if (route.pathname === '/click-text') return sendJson(response, 200, await controller.clickTarget(body.target, body.userId))
        if (route.pathname === '/type') return sendJson(response, 200, await controller.type(body.text, body.target, body.userId))
        if (route.pathname === '/find-text') return sendJson(response, 200, await controller.scrollUntilText(body.searchText, body))
        if (route.pathname === '/close') return sendJson(response, 200, await controller.close(body.userId))
        if (route.pathname === '/restart') return sendJson(response, 200, await controller.restart(body.userId))
      }
      sendJson(response, 404, { error: 'Unknown Biz Computer service route.' })
    } catch (error) {
      sendJson(response, Number.isInteger(error.status) ? error.status : 500, { error: error.message || 'Biz Computer operation failed.' })
    }
  })
  return { server, host, port, listen: () => new Promise((resolve) => server.listen(port, host, resolve)) }
}

export async function startBizComputerDaemon(options) {
  const daemon = createBizComputerDaemon(options)
  await daemon.listen()
  return daemon
}

async function findChromiumProcess() {
  try {
    const entries = await readdir('/proc')
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue
      const command = await readFile(`/proc/${entry}/cmdline`).catch(() => null)
      if (!command) continue
      const value = command.toString().replaceAll('\0', ' ')
      if (/chromium-browser|chromium|chrome/i.test(value)) return { pid: entry, command: value.slice(0, 300) }
    }
    return null
  } catch {
    return null
  }
}

async function processExists(name) {
  try {
    await execFileAsync('pgrep', ['-x', name], { timeout: 1_500 })
    return true
  } catch {
    return false
  }
}

async function portOpen(port) {
  try {
    const { stdout } = await execFileAsync('bash', ['-lc', `ss -ltnH 'sport = :${port}'`], { timeout: 1_500 })
    return Boolean(stdout.trim())
  } catch {
    return false
  }
}

async function freeMemoryMb() {
  try {
    const info = await readFile('/proc/meminfo', 'utf8')
    const available = /MemAvailable:\s+(\d+)\s+kB/.exec(info)?.[1]
    return available ? Math.floor(Number(available) / 1024) : null
  } catch {
    return null
  }
}

async function chromiumVersionFor(chromiumPath) {
  try {
    const { stdout } = await execFileAsync(chromiumPath, ['--version'], { timeout: 5_000 })
    return stdout.trim().slice(0, 120)
  } catch (error) {
    return error.message.slice(0, 200)
  }
}

function clampInteger(value, minimum, maximum, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(minimum, Math.min(maximum, Math.round(number))) : fallback
}

function validatePoint(x, y) {
  const point = { x: Number(x), y: Number(y) }
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x >= 1280 || point.y >= 800) {
    throw new Error('Click coordinates must be within the 1280×800 Biz Computer display.')
  }
  return point
}

async function readJsonBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 16_384) throw Object.assign(new Error('Biz Computer request body is too large.'), { status: 413 })
  }
  try {
    return JSON.parse(body || '{}')
  } catch {
    throw Object.assign(new Error('Biz Computer request body must be valid JSON.'), { status: 400 })
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(value))
}

function sendPng(response, image) {
  response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': image.length }).end(image)
}

if (path.resolve(process.argv[1] || '') === MODULE_PATH) {
  startBizComputerDaemon().then(({ server }) => {
    console.info(`Biz Computer daemon listening on ${process.env.BIZ_COMPUTER_HOST || '127.0.0.1'}:${process.env.BIZ_COMPUTER_PORT || DEFAULT_SERVICE_PORT}`)
    const shutdown = () => server.close(() => process.exit(0))
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  }).catch((error) => {
    console.error(`Biz Computer daemon failed: ${error.message}`)
    process.exitCode = 1
  })
}
