import { betterAuth } from 'better-auth'
import { oAuthProxy } from 'better-auth/plugins'
import { pool } from '../db/pool.js'
import { config } from '../config.js'

const googleConfigured = process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET

export const auth = betterAuth({
  database: pool,
  secret: config.authSecret,
  baseURL: config.authUrl,
  trustedOrigins: config.trustedOrigins,
  // Google-only full accounts. Email/password and email OTP are disabled
  // in Better Auth and blocked again in auth-guard for direct API calls.
  emailAndPassword: { enabled: false },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 30,
    customRules: {
      '/sign-in/social': { window: 60, max: 20 },
    },
  },
  appName: 'Biz',
  // Two production front doors (alphabiz.pages.dev + the original
  // alphatekx-ai.pages.dev). Google's registered redirect URI stays on
  // the original origin; the OAuth proxy hands the finished session
  // back to whichever front door started sign-in, so the session
  // cookie lands on the right domain. Production only: local dev must
  // never proxy sign-in through the live site.
  ...(config.isProduction
    ? { plugins: [oAuthProxy({ productionURL: config.authUrl })] }
    : {}),
  user: {
    additionalFields: {
      role: { type: 'string', required: false, defaultValue: 'user', input: false },
      authGrandfatheredAt: { type: 'date', required: false, input: false },
      ageConfirmed18At: { type: 'date', required: false, input: false },
      adsOptOutAt: { type: 'date', required: false, input: false },
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      // Do not mark Google as a trusted provider: Better Auth then requires
      // Google's own email_verified claim before implicit linking.
      trustedProviders: [],
      allowDifferentEmails: false,
      allowUnlinkingAll: false,
      // Existing pre-Google accounts may be grandfathered but unverified.
      // A verified Google profile with the same email links into that row,
      // preserving owner data instead of creating a duplicate/lockout.
      // New email/password registration is disabled, so no new unverified
      // local rows can be planted for this path.
      requireLocalEmailVerified: false,
    },
  },
  ...(googleConfigured
    ? {
        socialProviders: {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            requireEmailVerification: true,
            prompt: 'select_account',
          },
        },
      }
    : {}),
  advanced: {
    useSecureCookies: config.isProduction,
    defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: config.isProduction, path: '/' },
  },
})
