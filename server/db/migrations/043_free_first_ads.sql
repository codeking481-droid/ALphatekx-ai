-- Free-first ads: Biz is free for everyone, sponsored cards help
-- support it, and turning ads off is a free choice stored on the
-- account (plus localStorage on the device) -- never a paid upgrade.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "adsOptOutAt" TIMESTAMPTZ;

-- Founding sponsors buy flat enquiry/test packages. Flat campaigns are
-- paid once (manually confirmed) and serve until ends_at; impressions
-- and clicks are reported in aggregate only and never charged per event.
ALTER TABLE ad_campaigns DROP CONSTRAINT IF EXISTS ad_campaigns_pricing_model_check;
ALTER TABLE ad_campaigns ADD CONSTRAINT ad_campaigns_pricing_model_check
  CHECK (pricing_model IN ('cpc','cpm','flat'));
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS sponsor_package TEXT;
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS duration_days INTEGER
  CHECK (duration_days IS NULL OR duration_days > 0);
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;

-- House ads go to sensible destinations in matching contexts only:
-- Alphatekx (websites for businesses) to the About/Contact page rather
-- than looping back into Biz chat, Alpha Study to Alpha Study for
-- education context, SkinSnap to its Play Store listing for beauty
-- context. No fake free-trial or results claims.
UPDATE ad_creatives SET
  headline = 'A clean website for your growing business',
  description = 'Alphatekx builds fast websites that help customers trust and contact you. Ask about yours.',
  cta_label = 'Ask Alphatekx',
  destination_url = 'https://alphatekx-ai.pages.dev/about#contact',
  updated_at = now()
WHERE id = '30000000-0000-4000-8000-000000000001';
UPDATE ad_campaigns SET context_categories = ARRAY['business'], updated_at = now()
WHERE id = '20000000-0000-4000-8000-000000000001';

UPDATE ad_creatives SET
  headline = 'Study smarter for WAEC and JAMB',
  description = 'A focused 0-to-100 learning path with practice, progress, and honest scores. No score is guaranteed.',
  cta_label = 'Start studying',
  destination_url = 'https://alphastudy.is-pro.dev',
  updated_at = now()
WHERE id = '30000000-0000-4000-8000-000000000002';
UPDATE ad_campaigns SET context_categories = ARRAY['education'], updated_at = now()
WHERE id = '20000000-0000-4000-8000-000000000002';

UPDATE ad_creatives SET
  headline = 'Track your skin routine in one place',
  description = 'Log routines and progress photos so changes are easier to see over time. Paid premium; no free trial.',
  cta_label = 'Get SkinSnap',
  destination_url = 'https://play.google.com/store/apps/details?id=com.skinsnap.app',
  updated_at = now()
WHERE id = '30000000-0000-4000-8000-000000000003';
UPDATE ad_campaigns SET context_categories = ARRAY['beauty'], updated_at = now()
WHERE id = '20000000-0000-4000-8000-000000000003';
