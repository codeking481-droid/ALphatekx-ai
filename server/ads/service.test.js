import test from 'node:test'
import assert from 'node:assert/strict'
import {
  adEligibility, campaignBlockReason, chargeMicros, classifyAdContext, hashAdValue,
  recordAdClick, serveSponsoredAd, signAdToken, validateCampaignInput, verifyAdToken,
  SPONSOR_PACKAGES,
} from './service.js'
import { SPONSOR_PACKAGES as CLIENT_PACKAGES } from '../../src/lib/sponsor-packages.js'

test('ads eligibility: free for everyone, no plan gate; opt-out/sensitive/unknown-age suppressed', () => {
  assert.equal(adEligibility({ ageConfirmed18: true }).eligible, true)
  assert.equal(adEligibility({ ageConfirmed18: true, guest: true }).eligible, true)
  // No premium/paid gate: a legacy plan value changes nothing either way.
  for (const plan of ['free', 'pro', 'premium', 'paid', 'unknown', '', null, undefined]) {
    assert.equal(adEligibility({ plan, ageConfirmed18: true }).eligible, true, String(plan))
  }
  assert.equal(adEligibility({ ageConfirmed18: true, adsOptOut: true }).reason, 'ads_opted_out')
  assert.equal(adEligibility({ ageConfirmed18: true, sensitive: true }).reason, 'sensitive_topic_no_ads')
  assert.equal(adEligibility({ ageConfirmed18: false }).reason, 'age_confirmation_required')
  assert.equal(adEligibility({ ageConfirmed18: 'yes' }).reason, 'age_confirmation_required')
})

test('founding packages are flat test prices and client/server copies match', () => {
  assert.deepEqual(
    SPONSOR_PACKAGES.map(({ id, priceDollars, days }) => ({ id, priceDollars, days })),
    CLIENT_PACKAGES.map(({ id, priceDollars, days }) => ({ id, priceDollars, days })),
  )
  for (const pkg of SPONSOR_PACKAGES) assert.ok(pkg.priceDollars > 0 && pkg.days > 0)
  assert.equal(chargeMicros({ pricing_model: 'flat', bid_micros: 100_000 }, 'impression'), 0)
  assert.equal(chargeMicros({ pricing_model: 'flat', bid_micros: 100_000 }, 'click'), 0)
})

test('context classification is coarse and sensitive topics suppress ads', () => {
  assert.deepEqual(classifyAdContext('Help me study for JAMB physics'), { category: 'education', sensitive: false })
  assert.equal(classifyAdContext('my password is hunter2').sensitive, true)
  assert.equal(classifyAdContext('I feel depressed and need therapy').sensitive, true)
  assert.equal(classifyAdContext('skincare routine for acne').category, 'beauty')
})

test('CPC charges clicks only and CPM charges impressions only', () => {
  assert.equal(chargeMicros({ pricing_model: 'cpc', bid_micros: 500_000 }, 'impression'), 0)
  assert.equal(chargeMicros({ pricing_model: 'cpc', bid_micros: 500_000 }, 'click'), 500_000)
  assert.equal(chargeMicros({ pricing_model: 'cpm', bid_micros: 5_000_000 }, 'impression'), 5_000)
  assert.equal(chargeMicros({ pricing_model: 'cpm', bid_micros: 5_000_000 }, 'click'), 0)
})

test('campaign validation requires a flat package, https destination, and clean category', () => {
  const base = {
    businessName: 'Shop', contactEmail: 'a@shop.com', headline: 'Hi', description: 'There',
    destinationUrl: 'https://shop.com', packageId: 'founding-test',
  }
  assert.equal(validateCampaignInput({ ...base, destinationUrl: 'http://shop.com' }).ok, false)
  assert.equal(validateCampaignInput({ ...base, packageId: 'made-up' }).ok, false)
  assert.equal(validateCampaignInput({ ...base, packageId: undefined }).ok, false)
  const ok = validateCampaignInput({ ...base, contextCategories: ['business', 'nope', 'education'] })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.pricingModel, 'flat')
  assert.equal(ok.value.budgetMicros, 10_000_000)
  assert.equal(ok.value.durationDays, 7)
  // Test package allows one category; extra categories are dropped.
  assert.deepEqual(ok.value.categories, ['business'])
  const partner = validateCampaignInput({ ...base, packageId: 'founding-partner', contextCategories: ['business', 'education', 'travel'] })
  assert.deepEqual(partner.value.categories, ['business', 'education'])
  assert.equal(partner.value.budgetMicros, 50_000_000)
  // Client-supplied bid/budget cannot override package pricing.
  const rigged = validateCampaignInput({ ...base, bidMicros: 1, budgetMicros: 1 })
  assert.equal(rigged.value.budgetMicros, 10_000_000)
  // Blocklist screening.
  for (const headline of ['Casino bonus tonight', 'Guaranteed income with crypto', 'Miracle weight loss cure', 'Instant loan, no credit check']) {
    assert.equal(validateCampaignInput({ ...base, headline }).ok, false, headline)
    assert.ok(campaignBlockReason(headline), headline)
  }
  assert.equal(campaignBlockReason('Clean websites for growing businesses'), null)
})

test('click tokens are signed, expiring, and tamper-evident', () => {
  const token = signAdToken({ impressionId: 'abc', exp: Date.now() + 1000 }, 'secret')
  assert.equal(verifyAdToken(token, 'secret').impressionId, 'abc')
  assert.equal(verifyAdToken(`${token}x`, 'secret'), null)
  assert.equal(verifyAdToken(signAdToken({ impressionId: 'abc', exp: Date.now() - 1 }, 'secret'), 'secret'), null)
})

function fakeDb() {
  const state = { impressions: [], spent: 0 }
  const campaign = {
    id: '20000000-0000-4000-8000-000000000002',
    creative_id: '30000000-0000-4000-8000-000000000002',
    advertiser_name: 'Alpha Study', headline: 'Study smarter', description: 'WAEC and JAMB',
    cta_label: 'Start', destination_url: 'https://alphastudy.is-pro.dev',
    pricing_model: 'cpc', bid_micros: 250_000, budget_micros: 1_000_000, is_house: true,
  }
  return {
    state,
    async query(sql, params = []) {
      if (sql.includes('FROM ad_impressions i') && sql.includes('answer_key_hash')) {
        const found = state.impressions.find((i) => i.viewer_hash === params[0] && i.answer_key_hash === params[1])
        return { rows: found ? [{ impression_id: found.id }] : [] }
      }
      if (sql.includes('count(*)::int AS count FROM ad_impressions')) return { rows: [{ count: state.impressions.length }] }
      if (sql.includes('FROM ad_campaigns c')) return { rows: [campaign] }
      if (sql.includes('INSERT INTO ad_impressions')) {
        state.impressions.push({
          id: params[0], campaign_id: params[1], creative_id: params[2], viewer_hash: params[3],
          answer_key_hash: params[4], token_hash: params[6], clicked_at: null,
        })
        return { rows: [] }
      }
      if (sql.includes('FOR UPDATE OF i')) {
        const found = state.impressions.find((i) => i.id === params[0] && i.token_hash === params[1])
        return { rows: found ? [{ ...found, pricing_model: 'cpc', bid_micros: 250_000, destination_url: campaign.destination_url }] : [] }
      }
      if (sql.includes('UPDATE ad_campaigns')) { state.spent += params[1]; return { rows: [{ id: params[0] }] } }
      if (sql.includes('UPDATE ad_impressions SET clicked_at')) {
        const found = state.impressions.find((i) => i.id === params[0])
        if (found) found.clicked_at = new Date()
        return { rows: [] }
      }
      return { rows: [] }
    },
  }
}

test('serve creates one sponsored impression per answer and click charges once', async () => {
  const db = fakeDb()
  const first = await serveSponsoredAd({
    database: db, viewerKey: 'user:1', answerKey: 'answer-1', contextHint: 'education', ageConfirmed18: true,
  })
  assert.equal(first.ad.label, 'Sponsored')
  assert.equal(first.ad.advertiserName, 'Alpha Study')
  const second = await serveSponsoredAd({
    database: db, viewerKey: 'user:1', answerKey: 'answer-1', contextHint: 'education', ageConfirmed18: true,
  })
  assert.equal(second.ad, null)
  assert.equal(second.reason, 'already_served_for_answer')
  assert.equal(db.state.impressions.length, 1)
  assert.ok(!JSON.stringify(db.state.impressions).includes('conversation'))

  const token = decodeURIComponent(first.ad.clickUrl.split('/').at(-1))
  const click = await recordAdClick({ database: db, token })
  assert.equal(click.ok, true)
  assert.equal(click.chargedMicros, 250_000)
  const replay = await recordAdClick({ database: db, token })
  assert.equal(replay.ok, true)
  assert.equal(replay.duplicate, true)
  assert.equal(replay.chargedMicros, 0)
  assert.equal(db.state.spent, 250_000)
  assert.equal(hashAdValue(token), db.state.impressions[0].token_hash)
})

test('opted-out and sensitive serve calls never touch campaigns', async () => {
  const db = fakeDb()
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'a', adsOptOut: true, ageConfirmed18: true })).reason, 'ads_opted_out')
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'b', sensitive: true, ageConfirmed18: true })).ad, null)
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'c', ageConfirmed18: false })).reason, 'age_confirmation_required')
  assert.equal(db.state.impressions.length, 0)
})
