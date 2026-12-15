import { resolveMx } from 'node:dns/promises'

export const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com','10minutemail.net','20minutemail.com','33mail.com','anonbox.net',
  'burnermail.io','dispostable.com','dropmail.me','emailondeck.com','fakeinbox.com',
  'getairmail.com','getnada.com','guerrillamail.biz','guerrillamail.com','guerrillamail.de',
  'guerrillamail.info','guerrillamail.net','guerrillamail.org','guerrillamailblock.com',
  'inboxkitten.com','mail.tm','mail7.io','mailcatch.com','maildrop.cc','mailinator.com',
  'mailnesia.com','mailsac.com','mintemail.com','moakt.com','mytemp.email','nada.email',
  'sharklasers.com','spam4.me','temp-mail.io','temp-mail.org','tempinbox.com','tempmail.com',
  'tempmail.net','tempmailo.com','throwawaymail.com','trashmail.com','yopmail.com','yopmail.fr',
])

const RESERVED_DOMAINS = new Set(['example.com','example.net','example.org','invalid','localhost','test'])
const ROLE_LOCAL_PARTS = new Set(['abuse','admin','hostmaster','noreply','no-reply','postmaster','root','security','webmaster'])

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function validateEmailSyntax(value) {
  const email = normalizeEmail(value)
  const fail = (code, message) => ({ ok: false, email, code, message })
  if (!email || email.length > 254) return fail('invalid_email', 'Enter a real email address you can open.')
  if (/[\s<>()[\]\\,;:"\u0000-\u001f\u007f]/.test(email)) return fail('invalid_email', 'Enter a real email address you can open.')
  const parts = email.split('@')
  if (parts.length !== 2) return fail('invalid_email', 'Enter a real email address you can open.')
  const [local, domain] = parts
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return fail('invalid_email', 'Enter a real email address you can open.')
  }
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return fail('invalid_email', 'Enter a real email address you can open.')
  if (ROLE_LOCAL_PARTS.has(local.split('+')[0])) return fail('role_email', 'Use a personal email address you can open, not a system mailbox.')
  if (!domain || domain.length > 253 || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return fail('invalid_email', 'Enter a real email address you can open.')
  }
  const labels = domain.split('.')
  if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return fail('invalid_email', 'Enter a real email address you can open.')
  }
  const tld = labels.at(-1)
  if (!/^[a-z]{2,63}$/.test(tld)) return fail('invalid_email', 'Enter a real email address you can open.')
  if (RESERVED_DOMAINS.has(domain) || labels.some((label) => ['example','invalid','localhost','test'].includes(label))) {
    return fail('invalid_email', 'Enter a real email address you can open.')
  }
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain) || [...DISPOSABLE_EMAIL_DOMAINS].some((item) => domain.endsWith(`.${item}`))) {
    return fail('disposable_email', 'Disposable email addresses cannot create a Biz account. Use an inbox you keep.')
  }
  // Obvious keyboard-mash domains/local parts are not proof by themselves;
  // syntax + disposable + MX + OTP possession are the enforceable checks.
  return { ok: true, email, local, domain }
}

async function defaultResolveMx(domain) {
  return resolveMx(domain)
}

export async function validateRealEmail(value, { lookupMx = defaultResolveMx, timeoutMs = 3500 } = {}) {
  const syntax = validateEmailSyntax(value)
  if (!syntax.ok) return syntax
  let timer
  try {
    const records = await Promise.race([
      lookupMx(syntax.domain),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'ETIMEOUT' })), timeoutMs) }),
    ])
    const usable = Array.isArray(records) && records.some((record) => {
      const exchange = String(record?.exchange || '').replace(/\.$/, '').toLowerCase()
      return exchange && exchange !== '.' && exchange !== 'localhost'
    })
    if (!usable) {
      return { ok: false, email: syntax.email, code: 'email_domain_no_mx', message: 'That email domain cannot receive mail. Check the address and try again.' }
    }
    return { ...syntax, mx: records }
  } catch (error) {
    if (['ENODATA','ENOTFOUND','NXDOMAIN'].includes(error?.code)) {
      return { ok: false, email: syntax.email, code: 'email_domain_no_mx', message: 'That email domain cannot receive mail. Check the address and try again.' }
    }
    return { ok: false, email: syntax.email, code: 'email_domain_unverified', message: 'Biz could not verify that email domain right now. Try again in a moment.' }
  } finally {
    clearTimeout(timer)
  }
}
