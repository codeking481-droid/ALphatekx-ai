import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const [settings, advertise, legal, card, chat, app, sidebar] = await Promise.all([
  read('./Settings.jsx'),
  read('./Advertise.jsx'),
  read('./Legal.jsx'),
  read('../components/chat/SponsoredCard.jsx'),
  read('./Chat.jsx'),
  read('../App.jsx'),
  read('../components/layout/SidebarNav.jsx'),
])

test('no premium/no-ads upsell language anywhere in the ads surfaces', () => {
  for (const source of [settings, advertise, legal, card, chat]) {
    assert.doesNotMatch(source, /premium shows no ads|upgrade.*no ads|pay.*remove ads|pro plan|without ads\. the plan/i)
  }
  assert.match(settings, /Free for everyone/)
  assert.match(card, /never asks whether to see ads/)
  assert.match(legal, /no premium plan/i)
})

test('ads box never asks; X after 20s hides that ad for the session; settings opt-out persists', () => {
  assert.doesNotMatch(card, /I am 18 or older|Turn off ads|ageConfirmed18/)
  assert.match(card, /SPONSORED_CLOSE_DELAY_MS = 20_000/)
  assert.match(card, /canClose &&/)
  assert.match(card, /sessionStorage/)
  assert.match(card, /rememberDismissed\(ad\.id\)/)
  assert.match(settings, /role="switch"/)
  assert.match(settings, /api\.auth\.setAdsOptOut/)
  assert.match(chat, /accountStatus\.adsOptOut/)
  assert.doesNotMatch(chat, /accountStatus\?\.plan/)
})

test('privacy, terms, about and advertise are public routes with footer links', () => {
  for (const route of ['/privacy', '/terms', '/about', '/advertise']) {
    assert.ok(app.includes(`path="${route}"`), route)
    assert.ok(sidebar.includes(`to="${route}"`), `sidebar ${route}`)
    assert.ok(settings.includes(`"${route}"`), `settings ${route}`)
  }
  assert.match(legal, /Advertisers never receive your conversations/)
  assert.match(legal, /aggregate counts only/)
})

test('advertise sells flat founding test packages honestly, manual payment only', () => {
  assert.match(advertise, /enquiry\/test prices/)
  assert.match(advertise, /do not promise any audience size, reach, impressions, clicks, or sales/i)
  assert.match(advertise, /no online checkout/i)
  assert.match(advertise, /manually confirmed/)
  assert.match(advertise, /SPONSOR_BLOCKLIST/)
  assert.doesNotMatch(advertise, /CPC|CPM|bid per/i)
})
