import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BizComputerController, getBizComputerHealth } from './biz-computer.js'
const ORACLE_DESKTOP_AVAILABLE = process.platform === 'linux' &&
  ['/usr/bin/chromium-browser', '/usr/bin/scrot', '/usr/bin/Xvfb'].every(existsSync)

function makeController({ screenshotRunner = async (target) => writeFile(target, makePng()) } = {}) {
  const actions = []
  let pageUrl = 'about:blank'
  let pageText = 'Example Domain\nThis domain is for use in documentation examples.'
  let scrollY = 0
  const page = {
    isClosed: () => false,
    route: async () => {},
    setDefaultNavigationTimeout: () => {},
    goto: async (url) => { pageUrl = url; actions.push(`open:${url}`) },
    url: () => pageUrl,
    title: async () => 'Example Domain',
    locator: () => ({ innerText: async () => pageText }),
    evaluate: async (_callback, amount) => {
      if (amount === undefined) {
        return { title: 'Example Domain', text: pageText, links: [], headings: ['Example Domain'] }
      }
      scrollY += Number(amount) || 0
      actions.push(`scroll:${amount}`)
      return scrollY
    },
    mouse: { click: async (x, y) => actions.push(`click:${x},${y}`) },
    keyboard: { type: async (text) => actions.push(`type:${text}`) },
    waitForTimeout: async () => {},
    getByText: () => ({ first: () => ({ count: async () => 1, click: async () => actions.push('click-target') }) }),
  }
  const context = { pages: () => [page], newPage: async () => page }
  const browser = { contexts: () => [context], close: async () => {} }
  const controller = new BizComputerController({
    processEnv: { BIZ_COMPUTER_SKIP_DESKTOP_START: '1' },
    chromiumClient: { connectOverCDP: async () => browser },
    screenshotRunner,
    screenshotDirectory: os.tmpdir(),
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  })
  return { controller, actions }
}

function makePng() {
  const png = Buffer.alloc(16_384, 0x42)
  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png)
  return png
}

test('Biz Computer controller serializes desktop actions and captures real screenshot bytes through scrot', async () => {
  const { controller, actions } = makeController()
  const page = await controller.open('https://example.com')
  const screenshot = await controller.screenshot()
  await controller.scroll(800)
  const text = await controller.getText()

  assert.equal(page.title, 'Example Domain')
  assert.equal(page.url, 'https://example.com/')
  assert.ok(screenshot.length > 10_000)
  assert.deepEqual([...screenshot.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
  assert.match(text.text, /Example Domain/)
  assert.deepEqual(actions.slice(0, 2), ['open:https://example.com/', 'scroll:800'])
})

test('Biz Computer browse keeps navigation, find, text, and desktop screenshot in one queue operation', async () => {
  const { controller, actions } = makeController()
  const result = await controller.browse('https://example.com', 'Example Domain', 'user-a')

  assert.equal(result.url, 'https://example.com/')
  assert.equal(result.title, 'Example Domain')
  assert.equal(result.found, true)
  assert.match(result.text, /Example Domain/)
  assert.ok(result.screenshot.length > 10_000)
  assert.deepEqual(actions, ['open:https://example.com/'])
})

test('Biz Computer page and screenshot are isolated to the account that opened it', async () => {
  const { controller } = makeController()
  await controller.open('https://example.com', 'user-a')
  await assert.rejects(controller.getText('user-b'), /private/i)
  await assert.rejects(controller.screenshot('user-b'), /private/i)
  const privateStatus = await controller.status('user-b')
  assert.equal(privateStatus.ownedByCurrentUser, false)
  assert.equal(privateStatus.url, null)
  assert.equal(privateStatus.title, null)
  assert.deepEqual(privateStatus.steps, [])
  assert.match((await controller.getText('user-a')).text, /Example Domain/)
})

test('Oracle desktop integration opens example.com, captures :99, scrolls, and reads Example Domain', {
  skip: ORACLE_DESKTOP_AVAILABLE ? false : 'Requires the Oracle :99 Xvfb display, /usr/bin/chromium-browser, and scrot.',
}, async () => {
  const controller = new BizComputerController({
    display: ':99',
    chromiumPath: '/usr/bin/chromium-browser',
  })
  try {
    await controller.open('https://example.com')
    const screenshot = await controller.screenshot()
    assert.ok(screenshot.length > 10_000)
    await controller.scroll(800)
    const result = await controller.getText()
    assert.match(result.text, /Example Domain/)
  } finally {
    await controller.close()
  }
})

test('Biz Computer API service binds its daemon to loopback and rejects absent credentials', async () => {
  const { createBizComputerDaemon } = await import('./biz-computer.js')
  const fakeController = {
    status: async () => ({ display: ':99' }),
    screenshot: async () => makePng(),
  }
  const daemon = createBizComputerDaemon({ controller: fakeController, port: 0, token: 'test-secret' })
  await daemon.listen()
  const address = daemon.server.address()
  try {
    const rejected = await fetch(`http://127.0.0.1:${address.port}/status`)
    assert.equal(rejected.status, 401)
    const accepted = await fetch(`http://127.0.0.1:${address.port}/status`, {
      headers: { authorization: 'Bearer test-secret' },
    })
    assert.deepEqual(await accepted.json(), { display: ':99' })
  } finally {
    await new Promise((resolve) => daemon.server.close(resolve))
  }
})

test('Biz Computer screenshot files are removed after a capture', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'biz-computer-test-'))
  const { controller } = makeController({ screenshotRunner: async (target) => writeFile(target, makePng()) })
  controller.screenshotDirectory = directory
  try {
    const image = await controller.screenshot()
    assert.ok(image.length > 10_000)
    assert.deepEqual(await (await import('node:fs/promises')).readdir(directory), [])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('getBizComputerHealth returns running when desktop services are up and not_running with lastError when offline', async () => {
  const healthy = await getBizComputerHealth({
    status: async () => ({ xvfb: true, xfce: true, vnc: true, novnc: true, viewerCount: 1 }),
  })
  assert.equal(healthy.running, true)
  assert.equal(healthy.status, 'running')
  assert.equal(healthy.lastError, null)

  const offline = await getBizComputerHealth({
    status: async () => {
      throw new Error('Biz Computer daemon is offline or unreachable.')
    },
  })
  assert.equal(offline.running, false)
  assert.equal(offline.status, 'not_running')
  assert.match(offline.lastError, /offline or unreachable/i)
})
