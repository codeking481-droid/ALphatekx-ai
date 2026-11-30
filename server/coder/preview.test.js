import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Jimp from 'jimp'
import { captureProjectPreview } from './preview.js'

const screenshot = await new Jimp(32, 32, 0x28594aff).getBufferAsync(Jimp.MIME_JPEG)

test('project preview serves local static output with scripts and external requests disabled', async () => {
  const distPath = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-preview-'))
  let contextOptions
  let responseBody = ''
  let responseCsp = ''
  let externalRequestBlocked = false
  try {
    await writeFile(path.join(distPath, 'index.html'), '<main>Static preview</main><script src="/app.js"></script>')
    const page = {
      setViewportSize: async () => {},
      route: async (_pattern, handler) => { page.routeHandler = handler },
      screenshot: async () => screenshot,
      goto: async (url) => {
        const response = await fetch(url)
        responseBody = await response.text()
        responseCsp = response.headers.get('content-security-policy')
        await page.routeHandler({
          request: () => ({ url: () => 'https://outside.example/script.js', method: () => 'GET' }),
          abort: async () => { externalRequestBlocked = true },
        })

        test('project creation preview uses only the proposed in-memory files', async () => {
          let responseBody = ''
          const page = {
            setViewportSize: async () => {},
            route: async () => {},
            screenshot: async () => screenshot,
            goto: async (url) => {
              const response = await fetch(url)
              responseBody = await response.text()
            },
          }
          const browser = {
            newContext: async () => ({
              newPage: async () => page,
              close: async () => {},
            }),
            close: async () => {},
          }
          const preview = await captureProjectPreview({
            files: [
              { path: 'index.html', content: '<main>Proposed SkinSnap</main><script>alert(1)</script>' },
              { path: 'Styles/main.css', content: 'main { color: green; }' },
            ],
            launchBrowser: async () => browser,
          })

          assert.match(preview, /^data:image\/jpeg;base64,/)
          assert.match(responseBody, /Proposed SkinSnap/)
          assert.match(responseBody, /<script>alert\(1\)<\/script>/)
        })
      },
    }
    const browser = {
      newContext: async (options) => {
        contextOptions = options
        return {
          newPage: async () => page,
          close: async () => {},
        }
      },
      close: async () => {},
    }
    const preview = await captureProjectPreview({
      distPath,
      launchBrowser: async () => browser,
    })

    assert.match(preview, /^data:image\/jpeg;base64,/)
    assert.match(responseBody, /Static preview/)
    assert.equal(contextOptions.javaScriptEnabled, false)
    assert.match(responseCsp, /script-src 'none'/)
    assert.equal(externalRequestBlocked, true)
  } finally {
    await rm(distPath, { recursive: true, force: true })
  }
})
