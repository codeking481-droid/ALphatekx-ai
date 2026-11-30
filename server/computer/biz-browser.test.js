import test from 'node:test'
import assert from 'node:assert/strict'
import Jimp from 'jimp'
import { assertPublicHttpsUrl, browsePublicPage, MAX_BIZ_BROWSER_SCREENSHOT_BYTES } from './biz-browser.js'

const screenshot = await new Jimp(32, 32, 0x28594aff).getBufferAsync(Jimp.MIME_JPEG)
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

test('Biz Browser searches, reads, and reports bounded evidence without enabling JavaScript', async () => {
  const progress = []
  let browserClosed = false
  let contextClosed = false
  let javaScriptEnabled
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    screenshot: async () => screenshot,
    goto: async (url) => {
      page.currentUrl = url
      await new Promise((resolve) => setTimeout(resolve, 2_050))
    },
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Pricing\nFree plan available for personal projects.' }),
  }
  const browser = {
    newContext: async (options) => {
      javaScriptEnabled = options.javaScriptEnabled
      return {
        newPage: async () => page,
        close: async () => { contextClosed = true },
      }
    },
    close: async () => { browserClosed = true },
  }
  const result = await browsePublicPage({
    topic: 'Dreamina AI',
    search: async (query) => ({
      results: [{ title: 'Dreamina Pricing', url: 'https://dreamina.example/pricing', snippet: 'Plans' }],
      query,
    }),
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    onProgress: async (update) => progress.push(update),
  })

  assert.equal(result.free, 'yes')
  assert.match(result.free_evidence[0], /Free plan/)
  assert.equal(result.url, 'https://dreamina.example/pricing')
  assert.ok(result.screenshot_bytes <= MAX_BIZ_BROWSER_SCREENSHOT_BYTES)
  assert.equal(javaScriptEnabled, false)
  assert.equal(browserClosed, true)
  assert.equal(contextClosed, true)
  assert.ok(progress.length >= 4)
  assert.ok(progress.every((item) => item.stage === 'biz_browser'))
})

test('Biz Browser blocks non-public DNS results before launching Chromium', async () => {
  let launched = false
  await assert.rejects(() => browsePublicPage({
    topic: 'private host',
    search: async () => ({
      results: [{ title: 'Private', url: 'https://rebound.example/' }],
    }),
    resolveHost: async () => [{ address: '169.254.169.254', family: 4 }],
    launchBrowser: async () => { launched = true },
  }), /private or reserved network address/)
  assert.equal(launched, false)
})

test('Biz Browser rejects IPv4 documentation and reserved ranges', async () => {
  for (const address of [
    '0.0.0.1',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
  ]) {
    await assert.rejects(() => assertPublicHttpsUrl('https://example.test', async () => [
      { address, family: 4 },
    ]), /private or reserved network address/)
  }
})

test('Biz Browser blocks reserved and documentation IPv6 ranges', async () => {
  for (const address of ['::1', 'fc00::1', '2001::1', '2001:db8::1', '3fff::1', '2002::1']) {
    await assert.rejects(() => assertPublicHttpsUrl('https://example.test', async () => [
      { address, family: 6 },
    ]), /private or reserved network address/)
  }
  await assert.doesNotReject(() => assertPublicHttpsUrl('https://example.test', async () => [
    { address: '2001:4860:4860::8888', family: 6 },
  ]))
})
