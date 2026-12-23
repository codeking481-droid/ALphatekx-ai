import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { resolveChromiumExecutable } from './exam-viewport-check.mjs'

const ROOT = '/home/hatch/workspace/goals/biz-autonomous-ai-finish/work/ALphatekx-ai'
const OUT = '/home/hatch/workspace/goals/biz-autonomous-ai-finish/files/screenshots-ads-responsive'
await mkdir(OUT, { recursive: true })
const port = 4179
const server = spawn('npx', ['vite', '--port', String(port), '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' })
const base = `http://127.0.0.1:${port}`
for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break } catch {} await new Promise(r => setTimeout(r, 500)) }
const browser = await chromium.launch({ executablePath: resolveChromiumExecutable(chromium), args: ['--no-sandbox'] })
const routes = ['/', '/history', '/settings', '/connections', '/approvals', '/skills', '/memory', '/projects', '/automations', '/agents', '/exam-pack', '/login', '/privacy', '/terms', '/about', '/advertise', '/try-biz']
const viewports = [{ name: 'mobile320', width: 320, height: 568 }, { name: 'mobile390', width: 390, height: 844 }, { name: 'tablet768', width: 768, height: 1024 }, { name: 'desktop1440', width: 1440, height: 900 }]
const results = []
for (const vp of viewports) {
  const page = await browser.newPage({ viewport: vp })
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) })
  page.on('pageerror', e => errors.push(String(e).slice(0, 200)))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"user":null,"services":{},"connected":false}' }))
  await page.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname), route => route.abort())
  for (const route of routes) {
    errors.length = 0
    const sep = route.includes('?') ? '&' : '?'
    await page.goto(`${base}${route}${sep}preview=1`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {})
    await page.waitForTimeout(600)
    const audit = await page.evaluate(() => ({
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      title: document.title,
      text: (document.body?.innerText || '').slice(0, 120).replace(/\s+/g, ' '),
      blank: (document.body?.innerText || '').trim().length < 20,
    })).catch(e => ({ error: String(e) }))
    const slug = route === '/' ? 'home' : route.slice(1).replace(/\//g, '-')
    if (vp.name === 'mobile390' || vp.name === 'desktop1440') {
      await page.screenshot({ path: `${OUT}/${slug}-${vp.name}.png` }).catch(() => {})
    }
    results.push({ viewport: vp.name, route, ...audit, consoleErrors: [...errors] })
  }
  await page.close()
}
await browser.close(); server.kill()
console.log(JSON.stringify(results, null, 1))
