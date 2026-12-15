import { pool } from '../db/pool.js'
import { mailConfiguration } from './mail.js'

export function adminEmails(env = process.env) {
  return new Set(String(env.ADMIN_EMAILS || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean))
}

export function isAdminUser(user, env = process.env) {
  if (!user) return false
  if (user.role === 'admin') return true
  return Boolean(user.emailVerified && adminEmails(env).has(String(user.email || '').toLowerCase()))
}

export async function getAccountState(userId, database = pool) {
  const { rows } = await database.query(
    `SELECT u.id, u.name, u.email, u."emailVerified" AS "emailVerified", u.role,
            u."authGrandfatheredAt" AS "authGrandfatheredAt",
            u."ageConfirmed18At" AS "ageConfirmed18At",
            COALESCE(p.plan, 'free') AS plan
       FROM "user" u
       LEFT JOIN user_plans p ON p.user_id = u.id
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
    plan: user?.plan === 'pro' ? 'pro' : 'free',
    isAdmin: isAdminUser(user),
  }
}

export function publicAccountStatus(user) {
  const access = accountAccess(user)
  const mail = mailConfiguration()
  return {
    user: user ? {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role || 'user',
      emailVerified: access.emailVerified,
      authGrandfatheredAt: user.authGrandfatheredAt || null,
      ageConfirmed18At: user.ageConfirmed18At || null,
    } : null,
    ...access,
    mailConfigured: mail.configured,
    mailProvider: mail.provider,
  }
}
