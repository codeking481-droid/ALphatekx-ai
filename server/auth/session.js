import { auth } from './auth.js'
import { fromNodeHeaders } from 'better-auth/node'
import { accountAccess, getAccountState, isAdminUser, isSupremeAdminUser } from './account.js'

export function createRequireUser(
  getSession = (headers) => auth.api.getSession({ headers }),
  { allowUnverified = false, allowBanned = false, getState = getAccountState } = {},
) {
  return async function requireUser(req, res, next) {
    try {
      const session = await getSession(fromNodeHeaders(req.headers))
      if (!session?.user?.id) return res.status(401).json({ error: 'Authentication required', code: 'authentication_required' })
      let state = null
      try { state = await getState(session.user.id) } catch { state = null }
      // DB state is authoritative (cookie cache can be stale after OTP
      // verification or grandfather migration). If the lookup is
      // unavailable, fall back to the session user rather than inventing
      // a verification state.
      const user = state ? { ...session.user, ...state } : session.user
      const access = accountAccess(user)
      req.user = user
      req.session = session.session
      req.accountAccess = access
      if (!allowBanned && access.banned && !access.isSupremeAdmin) {
        return res.status(403).json({
          error: 'Your account has been disabled.',
          code: 'account_disabled',
          banned: true,
          banReason: access.banReason,
        })
      }
      if (!allowUnverified && access.verificationRequired) {
        return res.status(403).json({
          error: 'Continue with the same verified Google email to link and enter Biz.',
          code: 'email_verification_required',
          emailVerified: false,
          grandfathered: false,
        })
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}

export const requireUser = createRequireUser()
export const requireSession = createRequireUser(undefined, { allowUnverified: true })
export const requireAccountStatus = createRequireUser(undefined, { allowUnverified: true, allowBanned: true })

export function requireVerifiedUser(req, res, next) {
  if (!req.user?.id) return res.status(401).json({ error: 'Authentication required', code: 'authentication_required' })
  if (!req.user.emailVerified) {
    return res.status(403).json({
      error: 'Link a verified Google account first. Advertiser and admin actions need proven identity.',
      code: 'email_verification_required',
    })
  }
  next()
}

export function requireAdmin(req, res, next) {
  if (!req.user?.id) return res.status(401).json({ error: 'Authentication required', code: 'authentication_required' })
  if (!isAdminUser(req.user)) return res.status(403).json({ error: 'Admin access required.', code: 'admin_required' })
  next()
}

export function requireSupremeAdmin(req, res, next) {
  if (!req.user?.id) return res.status(401).json({ error: 'Authentication required', code: 'authentication_required' })
  if (!isSupremeAdminUser(req.user)) return res.status(403).json({ error: 'Supreme admin access required.', code: 'supreme_admin_required' })
  next()
}
