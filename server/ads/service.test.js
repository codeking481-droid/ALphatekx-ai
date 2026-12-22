import test from 'node:test'
import assert from 'node:assert/strict'
import {
  adEligibility, chargeMicros, classifyAdContext, hashAdValue,
  recordAdClick, serveSponsoredAd, signAdToken, validateCampaignInput, verifyAdToken,
} from './service.js'

test('ads eligibility: free/guest only, premium/sensitive/unknown-age suppressed', () => {
  assert.equal(adEligibility({ plan: 'free', ageConfirmed18: true }).eligible, true)
  assert.equal(adEligibility({ plan: 'free', ageConfirmed18: true, guest: true }).eligible, true)
  assert.equal(adEligibility({ plan: 'pro', ageConfirmed18: true }).reason, 'premium_no_ads')
  assert.equal(adEligibility({ plan: 'free', ageConfirmed18: true, sensitive: true }).reason, 'sensitive_topic_no_ads')
  assert.equal(adEligibility({ plan: 'free', ageConfirmed18: false }).reason, 'age_confirmation_required')
  // Allowlist truth: premium variants and unknown/missing plans suppress,
  // never fall through to eligible; age must be exactly confirmed.
  for (const plan of ['premium', 'paid', 'PRO']) {
    assert.equal(adEligibility({ plan, ageConfirmed18: true }).reason, 'premium_no_ads', plan)
  }
  for (const plan of ['unknown', '', null, undefined]) {
    assert.equal(adEligibility({ plan, ageConfirmed18: true }).eligible, false, String(plan))
    assert.equal(adEligibility({ plan, ageConfirmed18: true }).reason, 'plan_unknown_no_ads', String(plan))
  }
  assert.equal(adEligibility({ ageConfirmed18: true }).eligible, false)
  assert.equal(adEligibility({ plan: 'free', ageConfirmed18: 'yes' }).reason, 'age_confirmation_required')
  assert.equal(adEligibility({ plan: 'pro', ageConfirmed18: true, guest: true }).eligible, false)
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

test('campaign validation requires https destination and real budget', () => {
  assert.equal(validateCampaignInput({
    businessName: 'Shop', contactEmail: 'a@shop.com', headline: 'Hi', description: 'There',
    destinationUrl: 'http://shop.com', budgetMicros: 1000,
  }).ok, false)
  assert.equal(validateCampaignInput({
    businessName: 'Shop', contactEmail: 'a@shop.com', headline: 'Hi', description: 'There',
    destinationUrl: 'https://shop.com', budgetMicros: 0,
  }).ok, false)
  assert.equal(validateCampaignInput({
    businessName: 'Shop', contactEmail: 'a@shop.com', headline: 'Hi', description: 'There',
    destinationUrl: 'https://shop.com', budgetMicros: 1000, contextCategories: ['business', 'nope'],
  }).ok, true)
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
    database: db, viewerKey: 'user:1', answerKey: 'answer-1', contextHint: 'education', plan: 'free', ageConfirmed18: true,
  })
  assert.equal(first.ad.label, 'Sponsored')
  assert.equal(first.ad.advertiserName, 'Alpha Study')
  const second = await serveSponsoredAd({
    database: db, viewerKey: 'user:1', answerKey: 'answer-1', contextHint: 'education', plan: 'free', ageConfirmed18: true,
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

test('premium and sensitive serve calls never touch campaigns', async () => {
  const db = fakeDb()
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'a', plan: 'pro', ageConfirmed18: true })).ad, null)
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'b', plan: 'free', sensitive: true, ageConfirmed18: true })).ad, null)
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'c', ageConfirmed18: true })).reason, 'plan_unknown_no_ads')
  assert.equal((await serveSponsoredAd({ database: db, viewerKey: 'u', answerKey: 'd', plan: 'premium', ageConfirmed18: true })).reason, 'premium_no_ads')
  assert.equal(db.state.impressions.length, 0)
})
