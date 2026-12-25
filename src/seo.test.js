import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('Biz SEO pack points search engines at alphabiz canonical', async () => {
  const [html, robots, sitemap, manifest] = await Promise.all([
    read('../index.html'), read('../public/robots.txt'), read('../public/sitemap.xml'), read('../public/manifest.webmanifest'),
  ])
  assert.match(html, /rel="canonical" href="https:\/\/alphabiz\.pages\.dev\/"/)
  assert.match(html, /property="og:image" content="https:\/\/alphabiz\.pages\.dev\//)
  assert.match(html, /name="twitter:card" content="summary_large_image"/)
  assert.match(html, /"@type": "WebApplication"/)
  assert.match(robots, /Sitemap: https:\/\/alphabiz\.pages\.dev\/sitemap\.xml/)
  assert.match(robots, /Disallow: \/settings/)
  for (const path of ['/', '/try-biz', '/about', '/advertise', '/privacy', '/terms']) {
    assert.match(sitemap, new RegExp(`<loc>https://alphabiz\\.pages\\.dev${path.replace('/', '\\/')}<\\/loc>`))
  }
  assert.equal(JSON.parse(manifest).id, 'https://alphabiz.pages.dev/')
})

test('supreme admin is welcoming with accessible chat popup', async () => {
  const [settings, admin] = await Promise.all([
    read('./pages/Settings.jsx'), read('./components/settings/SupremeAdmin.jsx'),
  ])
  assert.match(settings, /accountStatus\?\.isSupremeAdmin/)
  assert.match(admin, /Welcome back, Boss/)
  assert.match(admin, /role="dialog" aria-modal="true"/)
  assert.match(admin, /View chats/)
  assert.match(admin, /event\.key === "Escape"/)
  assert.match(admin, /h-\[94dvh\]/)
})
