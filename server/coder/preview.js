import { createServer } from 'node:http'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { captureSmallScreenshot, launchBizChromium } from '../computer/biz-browser.js'
import { normalizeWorkspacePath } from '../tools/workspace.js'

const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/plain; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webp', 'image/webp'],
])

export async function captureProjectPreview({
  distPath,
  files,
  launchBrowser = launchBizChromium,
} = {}) {
  const virtualFiles = files === undefined ? null : normalizePreviewFiles(files)
  const root = distPath ? path.resolve(distPath) : null
  if ((!distPath && !virtualFiles) || (root && root === path.parse(root).root)) {
    throw new Error('A project dist/ folder or generated project files are required for preview.')
  }
  if (virtualFiles && !virtualFiles.has('index.html')) {
    throw new Error('A generated project preview requires a root index.html entry point.')
  }
  const server = createServer((request, response) => {
    void servePreviewFile({ request, response, root, virtualFiles })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    await closeServer(server)
    throw new Error('The local project preview server did not start.')
  }
  let browser
  let context
  try {
    const previewContextOptions = {
      viewport: { width: 800, height: 600 },
      javaScriptEnabled: false,
      acceptDownloads: false,
      serviceWorkers: 'block',
    }
    browser = await launchBrowser({ contextOptions: previewContextOptions })
    context = await browser.newContext(previewContextOptions)
    const page = await context.newPage()
    await page.route('**/*', async (route) => {
      const requestUrl = new URL(route.request().url())
      if (requestUrl.hostname !== '127.0.0.1' || requestUrl.port !== String(address.port) ||
        !['GET', 'HEAD'].includes(route.request().method())) {
        return route.abort('blockedbyclient')
      }
      await route.continue()
    })
    await page.goto(`http://127.0.0.1:${address.port}/`, {
      waitUntil: 'networkidle',
      timeout: 10_000,
    })
    const screenshot = await captureSmallScreenshot(page)
    return `data:image/jpeg;base64,${screenshot.toString('base64')}`
  } finally {
    await context?.close()
    await browser?.close()
    await closeServer(server)
  }
}

async function servePreviewFile({ request, response, root, virtualFiles }) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  let relativePath
  try {
    relativePath = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
  } catch {
    response.writeHead(400).end()
    return
  }
  const safePath = relativePath === '/' ? 'index.html' : relativePath.replace(/^\/+/, '')
  try {
    let body
    let extension
    if (virtualFiles) {
      const fileSegments = normalizeWorkspacePath(safePath)
      const file = virtualFiles.get(fileSegments.join('/').toLowerCase())
      if (!file) {
        response.writeHead(404).end()
        return
      }
      body = Buffer.from(file.content, 'utf8')
      extension = path.posix.extname(fileSegments[fileSegments.length - 1]).toLowerCase()
    } else {
      const target = path.resolve(root, safePath)
      if (!isWithin(root, target)) {
        response.writeHead(403).end()
        return
      }
      const segments = path.relative(root, target).split(path.sep).filter(Boolean)
      let current = root
      let details
      for (let index = 0; index < segments.length; index += 1) {
        current = path.join(current, segments[index])
        details = await lstat(current)
        if (details.isSymbolicLink() || (index < segments.length - 1 && !details.isDirectory())) {
          response.writeHead(404).end()
          return
        }
      }
      if (!details?.isFile() || details.size > 50 * 1024 * 1024) {
        response.writeHead(404).end()
        return
      }
      body = await readFile(target)
      extension = path.extname(target).toLowerCase()
    }
    response.writeHead(200, {
      'Content-Type': MIME_TYPES.get(extension) || 'application/octet-stream',
      'Content-Length': body.length,
      'Content-Security-Policy': "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    })
    if (request.method === 'HEAD') response.end()
    else response.end(body)
  } catch (error) {
    if (Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
      response.writeHead(error.status).end()
      return
    }
    if (error.code === 'ENOENT') {
      response.writeHead(404).end()
      return
    }
    response.destroy(error)
  }
}

function normalizePreviewFiles(files) {
  if (!Array.isArray(files) || files.length > 50) throw new Error('Project preview accepts at most 50 generated files.')
  const normalized = new Map()
  let totalBytes = 0
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') {
      throw new Error('Each project preview file must have a relative path and text content.')
    }
    const relativePath = normalizeWorkspacePath(file.path).join('/')
    if (normalized.has(relativePath.toLowerCase())) throw new Error(`Project preview path "${relativePath}" is duplicated.`)
    totalBytes += Buffer.byteLength(file.content, 'utf8')
    if (totalBytes > 2 * 1024 * 1024) throw new Error('Project preview source is limited to 2 MB.')
    normalized.set(relativePath.toLowerCase(), { path: relativePath, content: file.content })
  }
  return new Map([...normalized.values()].map((file) => [file.path, file]))
}

function isWithin(root, target) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function closeServer(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
}
