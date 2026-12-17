import { createHash, timingSafeEqual } from 'node:crypto'
import { pool } from '../db/pool.js'
import { adminEmails } from './account.js'
import { audit } from '../observability/audit.js'

// Safe admin bootstrap.
//
// Rules (no exceptions, no default admin):
//  - Admin is env-defined: a verified email in ADMIN_EMAILS, or a
//    verified user holding an unrevoked admin_grants row created by
//    the claim below. A bare role='admin' in the user table grants
//    nothing (see isAdminUser in account.js).
//  - The first-admin claim is DISABLED unless ADMIN_BOOTSTRAP_SECRET
//    is present in the environment (min 32 chars). No secret in env
//    means no claim path exists at all.
//  - The claim only works while no admin exists yet: if ADMIN_EMAILS
//    is non-empty or an active grant exists, claiming is refused.
//    It is a bootstrap for a fresh deploy, not a standing backdoor.
//  - Every attempt (granted / refused / disabled) is audit-logged.
//    The secret value is never logged, returned, or stored.

export const MIN_BOOTSTRAP_SECRET_LENGTH = 32

export function bootstrapClaimState(env = process.env) {
  const secret = typeof env.ADMIN_BOOTSTRAP_SECRET === 'string' ? env.ADMIN_BOOTSTRAP_SECRET : ''
  if (!secret) return { enabled: false, reason: 'no_env_secret' }
  if (secret.length < MIN_BOOTSTRAP_SECRET_LENGTH) return { enabled: false, reason: 'env_secret_too_short' }
  if (adminEmails(env).size > 0) return { enabled: false, reason: 'admin_emails_configured' }
  return { enabled: true, reason: null }
}

function secretMatches(provided, expected) {
  if (typeof provided !== 'string' || !provided || !expected) return false
  const providedHash = createHash('sha256').update(provided).digest()
  const expectedHash = createHash('sha256').update(expected).digest()
  return timingSafeEqual(providedHash, expectedHash)
}

export async function claimFirstAdmin({
  user,
  secret,
  database = pool,
  env = process.env,
  auditLog = audit,
} = {}) {
  const record = async (outcome, details = {}) => {
    try {
      await auditLog({
        userId: user?.id || null,
        event: 'admin.bootstrap_claim',
        resourceType: 'admin_grant',
        resourceId: user?.id || null,
        details: { outcome, ...details },
      }, database)
    } catch (error) {
      // Audit failure must not turn a refusal into a grant or leak
      // internals. For a grant, the caller compensates (revokes) so
      // no unaudited admin is ever kept.
      if (outcome === 'granted') throw error
    }
  }

  if (!user?.id || !user.emailVerified) {
    await record('refused_unverified')
    return { ok: false, status: 403, code: 'email_verification_required', error: 'Link a verified Google account first. Admin claim needs proven identity.' }
  }
  const state = bootstrapClaimState(env)
  if (!state.enabled) {
    await record('disabled', { reason: state.reason })
    return { ok: false, status: 403, code: 'admin_claim_disabled', error: 'Admin claim is disabled on this deployment.' }
  }
  if (!secretMatches(secret, env.ADMIN_BOOTSTRAP_SECRET)) {
    await record('refused_bad_secret')
    return { ok: false, status: 403, code: 'admin_claim_refused', error: 'Admin claim refused.' }
  }

  // First-admin only, enforced in SQL so two racing claims cannot both
  // win: insert only while no active grant exists.
  const { rows } = await database.query(
    `INSERT INTO admin_grants (user_id, granted_via)
     SELECT $1, 'bootstrap_claim'
     WHERE NOT EXISTS (SELECT 1 FROM admin_grants WHERE revoked_at IS NULL)
     ON CONFLICT (user_id) DO UPDATE SET revoked_at = NULL, granted_via = 'bootstrap_claim'
       WHERE admin_grants.revoked_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM admin_grants WHERE revoked_at IS NULL)
     RETURNING user_id, created_at`,
    [user.id],
  )
  if (!rows[0]) {
    await record('refused_admin_exists')
    return { ok: false, status: 409, code: 'admin_already_exists', error: 'An admin already exists; bootstrap claim is closed.' }
  }
  try {
    await record('granted')
  } catch {
    await database.query(
      'UPDATE admin_grants SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [user.id],
    ).catch(() => {})
    return { ok: false, status: 500, code: 'admin_claim_audit_failed', error: 'Admin claim could not be audit-logged, so no grant was kept.' }
  }
  return { ok: true, status: 201, userId: rows[0].user_id, grantedAt: rows[0].created_at }
}
