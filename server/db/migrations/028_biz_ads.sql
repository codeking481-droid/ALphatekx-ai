-- Biz Ads: one clearly sponsored card below an answer. Advertisers only
-- ever receive aggregate counts; conversation text is never stored here.
CREATE TABLE IF NOT EXISTS ad_advertisers (
  id UUID PRIMARY KEY,
  owner_user_id TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  business_name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  is_house BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ad_advertisers_owner_idx
  ON ad_advertisers(owner_user_id) WHERE owner_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ad_campaigns (
  id UUID PRIMARY KEY,
  advertiser_id UUID NOT NULL REFERENCES ad_advertisers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('draft','pending_review','approved_waiting_payment','active','paused','rejected','ended')),
  pricing_model TEXT NOT NULL CHECK (pricing_model IN ('cpc','cpm')),
  bid_micros BIGINT NOT NULL DEFAULT 0 CHECK (bid_micros >= 0),
  budget_micros BIGINT NOT NULL DEFAULT 0 CHECK (budget_micros >= 0),
  daily_budget_micros BIGINT CHECK (daily_budget_micros IS NULL OR daily_budget_micros >= 0),
  spent_micros BIGINT NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  context_categories TEXT[] NOT NULL DEFAULT ARRAY['general'],
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  payment_status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (payment_status IN ('not_configured','waiting_payment','paid','house')),
  approved_by TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ad_campaigns_serve_idx ON ad_campaigns(status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS ad_creatives (
  id UUID PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES ad_campaigns(id) ON DELETE CASCADE,
  advertiser_name TEXT NOT NULL,
  headline TEXT NOT NULL,
  description TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT 'Learn more',
  destination_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ad_creatives_campaign_idx ON ad_creatives(campaign_id, status);

CREATE TABLE IF NOT EXISTS ad_impressions (
  id UUID PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES ad_campaigns(id) ON DELETE CASCADE,
  creative_id UUID NOT NULL REFERENCES ad_creatives(id) ON DELETE CASCADE,
  viewer_hash TEXT NOT NULL,
  answer_key_hash TEXT NOT NULL,
  context_category TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  impression_charge_micros BIGINT NOT NULL DEFAULT 0,
  click_charge_micros BIGINT NOT NULL DEFAULT 0,
  clicked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(viewer_hash, answer_key_hash)
);
CREATE INDEX IF NOT EXISTS ad_impressions_viewer_idx ON ad_impressions(viewer_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS ad_impressions_campaign_idx ON ad_impressions(campaign_id, created_at DESC);

-- House ads, clearly sponsored in the UI like every other ad.
INSERT INTO ad_advertisers (id, owner_user_id, business_name, contact_email, is_house)
VALUES
  ('10000000-0000-4000-8000-000000000001', NULL, 'Alphatekx', 'house@alphatekx.local', TRUE),
  ('10000000-0000-4000-8000-000000000002', NULL, 'Alpha Study', 'house@alphastudy.local', TRUE),
  ('10000000-0000-4000-8000-000000000003', NULL, 'SkinSnap', 'house@skinsnap.local', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO ad_campaigns
  (id, advertiser_id, name, status, pricing_model, bid_micros, budget_micros, context_categories, payment_status, approved_at)
VALUES
  ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Alphatekx house','active','cpm',0,1000000000000,ARRAY['general','business','technology'],'house',now()),
  ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Alpha Study house','active','cpm',0,1000000000000,ARRAY['general','education'],'house',now()),
  ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','SkinSnap house','active','cpm',0,1000000000000,ARRAY['general','beauty','health_wellness'],'house',now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO ad_creatives
  (id, campaign_id, advertiser_name, headline, description, cta_label, destination_url, status)
VALUES
  ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Alphatekx','Clean websites and AI tools for growing businesses','Alphatekx builds fast, premium web experiences that help customers trust and contact you.','See Alphatekx','https://alphatekx-ai.pages.dev/','approved'),
  ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','Alpha Study','Study smarter for WAEC and JAMB','A focused 0-to-100 learning path with practice, progress, and honest scores.','Start studying','https://alphastudy.is-pro.dev','approved'),
  ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003','SkinSnap','Track your skin routine in one place','Log progress, routines, and photos so changes are easier to see over time.','Get SkinSnap','https://play.google.com/store/apps/details?id=com.skinsnap.app','approved')
ON CONFLICT (id) DO NOTHING;
