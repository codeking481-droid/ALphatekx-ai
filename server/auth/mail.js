import nodemailer from 'nodemailer'

export function mailConfiguration(env = process.env) {
  const resend = Boolean(env.RESEND_API_KEY && (env.EMAIL_FROM || env.SMTP_FROM))
  const smtp = Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD && (env.SMTP_FROM || env.EMAIL_FROM))
  return { configured: resend || smtp, provider: resend ? 'resend' : smtp ? 'smtp' : null }
}
function fromAddress(env) { return env.EMAIL_FROM || env.SMTP_FROM || '' }
export async function sendMail({ to, subject, text, html }, { env = process.env, fetchImpl = fetch, transporterFactory = nodemailer.createTransport } = {}) {
  const status = mailConfiguration(env)
  if (!status.configured) {
    const error = new Error('Email sending is not configured on this Biz server yet. Your email has not been verified.')
    error.code = 'email_sending_not_configured'; error.status = 503; throw error
  }
  if (status.provider === 'resend') {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromAddress(env), to: [to], subject, text, ...(html ? { html } : {}) }),
    })
    if (!response.ok) {
      const error = new Error('Biz could not send the verification email. Try again in a moment.')
      error.code = 'email_send_failed'; error.status = 502; throw error
    }
    return { provider: 'resend' }
  }
  const port = Number(env.SMTP_PORT || 587)
  const transporter = transporterFactory({ host: env.SMTP_HOST, port, secure: port === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } })
  await transporter.sendMail({ from: fromAddress(env), to, subject, text, ...(html ? { html } : {}) })
  return { provider: 'smtp' }
}
export async function sendVerificationOtpEmail(email, otp, type = 'email-verification') {
  const purpose = type === 'forget-password' ? 'reset your Biz password' : 'verify your Biz email'
  return sendMail({
    to: email,
    subject: `Your Biz verification code: ${otp}`,
    text: `Use this code to ${purpose}: ${otp}\n\nIt expires in 10 minutes and can be used once. If you did not ask for this, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;line-height:1.5;color:#111"><h2>Verify your Biz email</h2><p>Use this one-time code:</p><p style="font-size:32px;font-weight:700;letter-spacing:6px">${otp}</p><p>It expires in 10 minutes. If you did not ask for this, ignore this email.</p></div>`,
  })
}
export async function sendPasswordResetEmail(email, url) {
  return sendMail({ to: email, subject: 'Reset your Biz password', text: `Use this link to reset your Biz password: ${url}\n\nIf you did not ask for this, ignore this email.` })
}
