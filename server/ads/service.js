import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { pool } from '../db/pool.js'
import { config } from '../config.js'
import { sponsorPackage } from './packages.js'

export { SPONSOR_PACKAGES, sponsorPackage } from './packages.js'

export const AD_CONTEXT_CATEGORIES = new Set([
  'general','business','technology','education','beauty','health_wellness',
  'finance','travel','food','entertainment','sports','home','shopping',
])

const SENSITIVE_PATTERNS = [
  /\b(password|passcode|api key|secret|private key|otp|one[- ]time code|seed phrase|recovery code)\b/i,
  /\b(bvn|nin|passport|bank account|card number|cvv|pin code|sort code|routing number)\b/i,
  /\b(suicide|self[- ]harm|kill myself|end my life)\b/i,
  /\b(cancer|diagnosis|symptom|pregnan|mental health|depression|anxiety|therapy|medication|disease|illness)\b/i,
  /\b(sexual|porn|erotic|nude|dating a minor|child sexual)\b/i,
  /\b(under 18|minor|child|children|teenager|school kid)\b/i,
  /\b(confidential|do not share|private data|sensitive data)\b/i,
]

const CATEGORY_PATTERNS = [
  ['education', /\b(exam|jamb|waec|study|school|university|lesson|homework|student|learn|math|physics|chemistry)\b/i],
  ['beauty', /\b(skin|skincare|makeup|beauty|hair|salon|facial|acne|glow)\b/i],
  ['business', /\b(business|startup|marketing|sales|customer|website|brand|advertis|company|shop|store)\b/i],
  ['technology', /\b(code|coding|software|app|ai|computer|phone|website|programming|developer|tech)\b/i],
  ['finance', /\b(money|budget|invest|bank|loan|salary|finance|stock|crypto|payment)\b/i],
  ['travel', /\b(travel|flight|hotel|trip|visa|holiday|vacation|airport)\b/i],
  ['food', /\b(food|recipe|cook|restaurant|meal|baking|kitchen)\b/i],
  ['entertainment', /\b(movie|music|video|game|gaming|song|film|entertainment)\b/i],
  ['sports', /\b(football|soccer|basketball|sport|fitness|gym|workout|running)\b/i],
  ['home', /\b(home|house|apartment|renovation|plumbing|roof|cleaning|furniture)\b/i],
  ['shopping', /\b(buy|shop|price|discount|deal|product|order)\b/i],
  ['health_wellness', /\b(wellness|sleep|nutrition|vitamin|healthy|exercise)\b/i],
]

export function classifyAdContext(text = '') {
  const value = String(text || '')
  if (SENSITIVE_PATTERNS.some((pattern) => pattern.test(value))) {
    return { category: 'general', sensitive: true }
  }
  for (const [category, pattern] of CATEGORY_PATTERNS) {
    if (pattern.test(value)) return { category, sensitive: false }
  }
  return { category: 'general', sensitive: false }
}

export function normalizeContextHint(value) {
  return AD_CONTEXT_CATEGORIES.has(value) ? value : 'general'
}

export function adEligibility({ ageConfirmed18 = false, sensitive = false, adsOptOut = false, guest = false } = {}) {
  // Biz is free for everyone: there is no premium/paid plan gate and no
  // paid "no ads" tier. The only suppressions are the viewer's own free
  // opt-out, a sensitive topic, and unconfirmed 18+ age.
  if (adsOptOut === true) return { eligible: false, reason: 'ads_opted_out' }
  if (sensitive) return { eligible: false, reason: 'sensitive_topic_no_ads' }
  if (ageConfirmed18 !== true) return { eligible: false, reason: 'age_confirmation_required' }
  return { eligible: true, reason: guest ? 'guest_free' : 'free_for_everyone' }
}

const BLOCKED_CAMPAIGN_PATTERNS = [
  [/\b(casino|betting|bet now|gambl|lottery|jackpot|odds boost)\b/i, 'Gambling and betting offers are not accepted.'],
  [/\b(adult|porn|erotic|escort|hookup|dating app)\b/i, 'Adult and dating offers are not accepted.'],
  [/\b(crypto|forex|get rich|guaranteed income|passive income guaranteed|mlm|binary options)\b/i, 'Crypto, forex, MLM, and guaranteed-income schemes are not accepted.'],
  [/\b(payday loan|debt relief|credit repair|instant loan|no credit check)\b/i, 'Loans, debt relief, and credit repair offers are not accepted.'],
  [/\b(cure|miracle|weight loss|fat burner|detox|before and after)\b/i, 'Health cures and weight-loss claims are not accepted.'],
  [/\b(alcohol|whisky|vodka|beer|tobacco|cigarette|vape|vaping)\b/i, 'Alcohol, tobacco, and vaping offers are not accepted.'],
  [/\b(gun|firearm|weapon|ammunition)\b/i, 'Weapons offers are not accepted.'],
  [/\b(vote for|election campaign|political campaign)\b/i, 'Political campaigning is not accepted.'],
]

export function campaignBlockReason(text = '') {
  const value = String(text || '')
  for (const [pattern, reason] of BLOCKED_CAMPAIGN_PATTERNS) {
    if (pattern.test(value)) return reason
  }
  return null
}

export function chargeMicros(campaign, event) {
  // Flat founding packages are paid once, manually confirmed; serving
  // and clicks never add per-event charges.
  if (campaign?.pricing_model === 'flat' || campaign?.pricingModel === 'flat') return 0
  const bid = Math.max(0, Math.floor(Number(campaign?.bid_micros ?? campaign?.bidMicros ?? 0)))
  if (campaign?.pricing_model === 'cpm' || campaign?.pricingModel === 'cpm') {
    return event === 'impression' ? Math.floor(bid / 1000) : 0
  }
  return event === 'click' ? bid : 0
}

export function hashAdValue(value) {
  return createHash('sha256').update(String(value || '')).digest('hex')
}

function signingSecret() {
  return process.env.ADS_SIGNING_SECRET || config.authSecret || 'biz-ads-development-secret'
}

export function signAdToken(payload, secret = signingSecret()) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url')
  return `${encoded}.${signature}`
}

export function verifyAdToken(token, secret = signingSecret()) {
  const [encoded, signature] = String(token || '').split('.')
  if (!encoded || !signature) return null
  const expected = createHmac('sha256', secret).update(encoded).digest('base64url')
  const left = Buffer.from(signature)
  const right = Buffer.from(expected)
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (!payload?.impressionId || !payload?.exp || payload.exp < Date.now()) return null
    return payload
  } catch { return null }
}

export function validateCampaignInput(input = {}) {
  const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''
  const businessName = text(input.businessName, 120)
  const contactEmail = text(input.contactEmail, 254).toLowerCase()
  const headline = text(input.headline, 90)
  const description = text(input.description, 180)
  const ctaLabel = text(input.ctaLabel || 'Learn more', 32)
  const destinationUrl = text(input.destinationUrl, 500)
  // Founding sponsors buy a flat package at an enquiry/test price. The
  // package is the pricing truth: clients cannot set their own bid,
  // budget, or duration, and no reach or clicks are promised.
  const pkg = sponsorPackage(text(input.packageId, 64))
  const categories = [...new Set((Array.isArray(input.contextCategories) ? input.contextCategories : ['general'])
    .map(normalizeContextHint))].slice(0, pkg?.maxCategories || 1)
  let url
  try { url = new URL(destinationUrl) } catch { url = null }
  const errors = []
  if (!businessName) errors.push('Business name is required.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) errors.push('A valid contact email is required.')
  if (!headline) errors.push('Headline is required.')
  if (!description) errors.push('Description is required.')
  if (!url || url.protocol !== 'https:') errors.push('Destination must be a secure https:// URL.')
  if (!pkg) errors.push('Choose a founding sponsor package.')
  const blocked = campaignBlockReason(`${businessName} ${headline} ${description} ${ctaLabel}`)
  if (blocked) errors.push(blocked)
  return {
    ok: errors.length === 0,
    errors,
    value: {
      businessName, contactEmail, headline, description, ctaLabel,
      destinationUrl: url?.toString() || destinationUrl,
      pricingModel: 'flat',
      packageId: pkg?.id || null,
      packageName: pkg?.name || null,
      durationDays: pkg?.days || null,
      bidMicros: (pkg?.priority || 0) * 1000,
      budgetMicros: (pkg?.priceDollars || 0) * 1_000_000,
      categories,
    },
  }
}

export async function serveSponsoredAd({
  database = pool,
  viewerKey,
  answerKey,
  contextHint = 'general',
  sensitive = false,
  adsOptOut = false,
  ageConfirmed18 = false,
  guest = false,
} = {}) {
  const eligibility = adEligibility({ ageConfirmed18, sensitive, adsOptOut, guest })
  if (!eligibility.eligible) return { ad: null, reason: eligibility.reason }
  const category = normalizeContextHint(contextHint)
  const viewerHash = hashAdValue(viewerKey)
  const answerKeyHash = hashAdValue(answerKey || randomUUID())

  const existing = await database.query(
    `SELECT i.id AS impression_id, i.token_hash, c.id AS campaign_id, cr.advertiser_name,
            cr.headline, cr.description, cr.cta_label, cr.destination_url
       FROM ad_impressions i
       JOIN ad_campaigns c ON c.id = i.campaign_id
       JOIN ad_creatives cr ON cr.id = i.creative_id
      WHERE i.viewer_hash = $1 AND i.answer_key_hash = $2 AND i.expires_at > now()`,
    [viewerHash, answerKeyHash],
  )
  // A repeat render for the same answer never creates a second box or
  // a second impression. The client keeps the first card it received.
  if (existing.rows[0]) return { ad: null, reason: 'already_served_for_answer' }

  const frequency = await database.query(
    `SELECT count(*)::int AS count FROM ad_impressions
      WHERE viewer_hash = $1 AND created_at > now() - interval '1 hour'`,
    [viewerHash],
  )
  if ((frequency.rows[0]?.count || 0) >= 6) return { ad: null, reason: 'frequency_capped' }

  const { rows } = await database.query(
    `SELECT c.*, cr.id AS creative_id, cr.advertiser_name, cr.headline,
            cr.description, cr.cta_label, cr.destination_url, a.is_house
       FROM ad_campaigns c
       JOIN ad_advertisers a ON a.id = c.advertiser_id AND a.status = 'active'
       JOIN ad_creatives cr ON cr.campaign_id = c.id AND cr.status = 'approved'
      WHERE c.status = 'active'
        AND c.payment_status IN ('paid','house')
        AND (c.starts_at IS NULL OR c.starts_at <= now())
        AND (c.ends_at IS NULL OR c.ends_at > now())
        AND (c.pricing_model = 'flat' OR c.spent_micros < c.budget_micros)
        AND ($1 = ANY(c.context_categories) OR 'general' = ANY(c.context_categories))
      ORDER BY CASE WHEN $1 = ANY(c.context_categories) AND $1 <> 'general' THEN 0 ELSE 1 END,
               c.bid_micros DESC, c.created_at ASC
      LIMIT 10`,
    [category],
  )
  for (const campaign of rows) {
    const impressionCharge = chargeMicros(campaign, 'impression')
    const client = typeof database.connect === 'function' ? await database.connect() : null
    const db = client || database
    try {
      if (client) await db.query('BEGIN')
      if (impressionCharge > 0) {
        const spent = await db.query(
          `UPDATE ad_campaigns
              SET spent_micros = spent_micros + $2, updated_at = now()
            WHERE id = $1 AND status = 'active' AND spent_micros + $2 <= budget_micros
            RETURNING id`,
          [campaign.id, impressionCharge],
        )
        if (!spent.rows[0]) { if (client) await db.query('ROLLBACK'); continue }
      }
      const impressionId = randomUUID()
      const expiresAt = new Date(Date.now() + 30 * 60_000)
      const token = signAdToken({ impressionId, campaignId: campaign.id, exp: expiresAt.getTime() })
      await db.query(
        `INSERT INTO ad_impressions
           (id, campaign_id, creative_id, viewer_hash, answer_key_hash, context_category,
            token_hash, impression_charge_micros, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [impressionId, campaign.id, campaign.creative_id, viewerHash, answerKeyHash, category,
          hashAdValue(token), impressionCharge, expiresAt],
      )
      if (client) await db.query('COMMIT')
      return {
        ad: {
          id: campaign.creative_id,
          label: 'Sponsored',
          advertiserName: campaign.advertiser_name,
          headline: campaign.headline,
          description: campaign.description,
          ctaLabel: campaign.cta_label,
          clickUrl: `/api/ads/click/${encodeURIComponent(token)}`,
          why: category === 'general'
            ? 'Biz is free for everyone; sponsored cards help support it. Ads never change Biz answers.'
            : `Shown for ${category.replace('_', ' ')} context. Biz is free for everyone; sponsored cards help support it and never change answers.`,
          house: Boolean(campaign.is_house),
        },
        reason: eligibility.reason,
      }
    } catch (error) {
      if (client) await db.query('ROLLBACK').catch(() => {})
      if (error?.code === '23505') return { ad: null, reason: 'already_served_for_answer' }
      throw error
    } finally {
      client?.release?.()
    }
  }
  return { ad: null, reason: 'no_eligible_campaign' }
}

export async function recordAdClick({ database = pool, token } = {}) {
  const payload = verifyAdToken(token)
  if (!payload) return { ok: false, status: 410, error: 'This sponsored link has expired.' }
  const client = typeof database.connect === 'function' ? await database.connect() : null
  const db = client || database
  try {
    if (client) await db.query('BEGIN')
    const { rows } = await db.query(
      `SELECT i.*, c.pricing_model, c.bid_micros, cr.destination_url
         FROM ad_impressions i
         JOIN ad_campaigns c ON c.id = i.campaign_id
         JOIN ad_creatives cr ON cr.id = i.creative_id
        WHERE i.id = $1 AND i.token_hash = $2 AND i.expires_at > now()
        FOR UPDATE OF i`,
      [payload.impressionId, hashAdValue(token)],
    )
    const impression = rows[0]
    if (!impression) {
      if (client) await db.query('ROLLBACK')
      return { ok: false, status: 410, error: 'This sponsored link has expired.' }
    }
    let charged = 0
    let duplicate = Boolean(impression.clicked_at)
    if (!duplicate) {
      charged = chargeMicros(impression, 'click')
      if (charged > 0) {
        const spent = await db.query(
          `UPDATE ad_campaigns
              SET spent_micros = spent_micros + $2, updated_at = now()
            WHERE id = $1 AND spent_micros + $2 <= budget_micros
            RETURNING id`,
          [impression.campaign_id, charged],
        )
        if (!spent.rows[0]) charged = 0
      }
      await db.query(
        `UPDATE ad_impressions SET clicked_at = now(), click_charge_micros = $2 WHERE id = $1`,
        [impression.id, charged],
      )
    }
    if (client) await db.query('COMMIT')
    return { ok: true, destinationUrl: impression.destination_url, chargedMicros: charged, duplicate }
  } catch (error) {
    if (client) await db.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client?.release?.()
  }
}
