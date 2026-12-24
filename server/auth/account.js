import { pool } from '../db/pool.js'

export function adminEmails(env = process.env) {
  return new Set(String(env.ADMIN_EMAILS || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean))
}

export function isAdminUser(user, env = process.env) {
  // Env/claim only, no default admin: a verified email listed in
  // ADMIN_EMAILS, or a verified user with an active admin_grants row
  // from the env-secret-gated first-admin claim (hasAdminGrant, joined
  // in getAccountState). A bare role='admin' grants nothing, so a
  // stray role value can never silently mint an admin once
  // ADMIN_EMAILS is configured. Migration path: while ADMIN_EMAILS is
  // still empty (current prod), a pre-existing verified role='admin'
  // is grandfathered so deploying this cannot lock the owner out;
  // setting ADMIN_EMAILS switches to strict env/claim-only.
  if (!user || !user.emailVerified) return false
  if (user.hasAdminGrant === true) return true
  const emails = adminEmails(env)
  if (emails.size === 0) return user.role === 'admin'
  return emails.has(String(user.email || '').toLowerCase())
}

export async function getAccountState(userId, database = pool) {
  const { rows } = await database.query(
    `SELECT u.id, u.name, u.email, u."emailVerified" AS "emailVerified", u.role,
            u."authGrandfatheredAt" AS "authGrandfatheredAt",
            u."ageConfirmed18At" AS "ageConfirmed18At",
            u."adsOptOutAt" AS "adsOptOutAt",
            COALESCE(p.plan, 'free') AS plan,
            (g.user_id IS NOT NULL) AS "hasAdminGrant",
            b.banned_at AS "bannedAt", b.reason AS "banReason"
       FROM "user" u
       LEFT JOIN user_plans p ON p.user_id = u.id
       LEFT JOIN admin_grants g ON g.user_id = u.id AND g.revoked_at IS NULL
       LEFT JOIN account_bans b ON b.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  )
  return rows[0] || null
}

export function accountAccess(user) {
  const emailVerified = Boolean(user?.emailVerified)
  const grandfathered = Boolean(user?.authGrandfatheredAt)
  return {
    emailVerified,
    grandfathered,
    verificationRequired: !emailVerified && !grandfathered,
    verificationPrompt: !emailVerified,
    ageConfirmed18: Boolean(user?.ageConfirmed18At),
    // Biz is free for everyone; adsOptOut is a free choice, not a plan.
    adsOptOut: Boolean(user?.adsOptOutAt),
    plan: 'free',
    isAdmin: isAdminUser(user),
    banned: Boolean(user?.bannedAt),
    bannedAt: user?.bannedAt || null,
    banReason: user?.banReason || null,
  }
}

export function publicAccountStatus(user) {
  const access = accountAccess(user)
  return {
    user: user ? {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role || 'user',
      emailVerified: access.emailVerified,
      authGrandfatheredAt: user.authGrandfatheredAt || null,
      ageConfirmed18At: user.ageConfirmed18At || null,
      adsOptOutAt: user.adsOptOutAt || null,
    } : null,
    ...access,
    authMethod: 'google',
    googleOnly: true,
  }
}
