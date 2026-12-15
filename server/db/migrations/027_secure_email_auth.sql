-- Secure real-email auth foundation.
-- Existing accounts are grandfathered for platform access so the owner
-- and early users are not locked out. This deliberately does NOT mark
-- them emailVerified: verification remains truthful and is prompted.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "authGrandfatheredAt" TIMESTAMPTZ;
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "ageConfirmed18At" TIMESTAMPTZ;

UPDATE "user"
   SET "authGrandfatheredAt" = now()
 WHERE "authGrandfatheredAt" IS NULL;

CREATE INDEX IF NOT EXISTS user_email_verified_idx ON "user" ("emailVerified");
