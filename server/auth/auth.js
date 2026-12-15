import { betterAuth } from 'better-auth'
import { emailOTP, twoFactor } from 'better-auth/plugins'
import { pool } from '../db/pool.js'
import { config } from '../config.js'
import { sendPasswordResetEmail, sendVerificationOtpEmail } from './mail.js'

const googleConfigured = process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET

export const auth = betterAuth({
  database: pool,
  secret: config.authSecret,
  baseURL: config.authUrl,
  trustedOrigins: config.trustedOrigins,
  emailAndPassword: {
    enabled: true,
    // Platform access is gated in requireUser so pre-existing accounts
    // are grandfathered instead of locked out at sign-in. New accounts
    // still cannot use any platform API until OTP verification.
    requireEmailVerification: false,
    minPasswordLength: 10,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => sendPasswordResetEmail(user.email, url),
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
  },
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
      '/sign-in/email': { window: 60, max: 10 },
      '/sign-up/email': { window: 3600, max: 10 },
      '/request-password-reset': { window: 3600, max: 5 },
      '/email-otp/send-verification-otp': { window: 60, max: 3 },
      '/email-otp/verify-email': { window: 60, max: 5 },
    },
  },
  appName: 'Biz',
  user: {
    additionalFields: {
      role: { type: 'string', required: false, defaultValue: 'user', input: false },
      authGrandfatheredAt: { type: 'date', required: false, input: false },
      ageConfirmed18At: { type: 'date', required: false, input: false },
    },
  },
  ...(googleConfigured
    ? { socialProviders: { google: { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } } }
    : {}),
  plugins: [
    twoFactor(),
    emailOTP({
      otpLength: 6,
      expiresIn: 600,
      allowedAttempts: 3,
      storeOTP: 'hashed',
      resendStrategy: 'rotate',
      sendVerificationOnSignUp: true,
      overrideDefaultEmailVerification: true,
      disableSignUp: true,
      rateLimit: { window: 60, max: 3 },
      sendVerificationOTP: async ({ email, otp, type }) => {
        if (type !== 'email-verification') return
        await sendVerificationOtpEmail(email, otp, type)
      },
    }),
  ],
  advanced: {
    useSecureCookies: config.isProduction,
    defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: config.isProduction, path: '/' },
  },
})
