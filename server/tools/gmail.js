import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { google } from 'googleapis'
import nodemailer from 'nodemailer'
import { config } from '../config.js'
import { resolveWorkspaceTarget } from './workspace.js'
import { decryptCredential } from '../integrations/credential-vault.js'
import { createGoogleApiClient } from '../google/oauth.js'
import { callMcpTool } from '../mcp/client.js'
import { blockRecentGmailDuplicate, recordGmailSend } from './gmail-duplicate.js'
import { registerTool } from './registry.js'

export function isValidEmail(value) {
  if (typeof value !== 'string') return false
  const email = value.trim()
  if (email.length > 254) return false
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

// Trailing control instructions ("stop at approval", "do not send", ...)
// direct Biz; they are never part of the email subject/body the owner
// approves. Only a trailing clause after a boundary is stripped, so a
// body that itself starts with such words stays intact.
const CONTROL_TAIL_RE = /(?:^|[\s]*[.,;!?—–-]\s*)(?:please\s+)?(?:stop at approval|wait for (?:my )?approval|do not send(?: it| yet)?|don't send(?: it| yet)?|never send(?: it)?|draft only|for approval only|put it in approvals?|show me (?:it )?first|ask me first)\b[\s\S]*$/i

function stripControlTail(value) {
  let out = String(value || '').trim()
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const match = CONTROL_TAIL_RE.exec(out)
    if (!match || match.index === 0) break
    let kept = out.slice(0, match.index).trim()
    if (!kept) break
    // Keep the sentence punctuation that separated copy from control tail.
    const boundary = match[0].trimStart().charAt(0)
    if (['.', '!', '?'].includes(boundary) && !/[.!?]$/.test(kept)) kept += boundary
    out = kept
  }
  return out
}

function unquote(value) {
  const text = String(value || '').trim()
  const quoted = /^["“'‘]([\s\S]*)["”'’]$/.exec(text)
  return (quoted ? quoted[1] : text).trim()
}

function cleanSlot(value) {
  return unquote(unquote(stripControlTail(value))
    .replace(/\s+and$/i, '')
    .replace(/[\s,;—–-]+$/, '')
    .trim())
}

const EMAIL_ADDRESS_RE = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/i
// A body label needs a separator, "body is", or a preceding subject label;
// "the body of the report" inside message copy is not a label.
const BODY_LABEL_RE = /(?:\band\s+|\bwith\s+|[,;.\n]\s*|\s)body\s*(?:is\s+|[:=]\s*|[-—–]\s+)([\s\S]+)$/i
const BODY_AFTER_SUBJECT_RE = /\bbody\s+([\s\S]+)$/i
const SUBJECT_LABEL_RE = /\bsubject\b\s*(is\s+|[:=]\s*|[-—–]\s+)?/i

// Email compose fountain: "draft an email to X about Y, compose the
// subject and body, stop at approval" asks Biz to WRITE the slots,
// not to ask what they should say. Composed subject/body are filled
// deterministically here so the approval preview shows real copy
// even when every provider lane is down. Dictated subject/body are
// never rewritten.
function emailPurpose(message, body) {
  const text = String(message || '')
  const about = /\b(?:about|regarding|concerning)\s+([^.,;]+?)(?:\s+(?:and\s+)?(?:compose|write|draft|create|prepare|stop|do not|don't|please)\b|[.,;]|$)/i.exec(text)
  if (about && !/^(?:it|that|this)$/i.test(about[1].trim())) return cleanSlot(about[1])
  const action = /\b(?:asking|telling|inviting|thanking|apologi[sz]ing|reminding|confirming|requesting)\b\s+([^.,;]+)/i.exec(text)
  if (action) return cleanSlot(`${action[0].split(/\s+/)[0].toLowerCase()} ${action[1]}`)
  if (body && !/\b(?:compose|write|draft|create|prepare)\b[\s\S]{0,40}\b(?:subject|body|email)\b/i.test(body)) {
    return cleanSlot(body.replace(/^about\s+/i, ''))
  }
  return null
}
function titleCasePurpose(purpose) {
  const clean = String(purpose || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')
  if (!clean) return 'Message from Biz'
  const titled = clean.charAt(0).toUpperCase() + clean.slice(1)
  return titled.length > 80 ? `${titled.slice(0, 77).trimEnd()}…` : titled
}
function recipientName(to) {
  const local = String(to || '').split('@')[0].replace(/[._+-]+/g, ' ').trim()
  if (!local || /^(?:test|info|hello|contact|support|admin|sales|team|office)$/i.test(local)) return null
  const first = local.split(/\s+/)[0]
  return first.length >= 2 ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : null
}
export function composeEmailSlots({ to, purpose }) {
  const cleanPurpose = String(purpose || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')
  const subject = titleCasePurpose(cleanPurpose)
  const name = recipientName(to)
  const greeting = name ? `Hello ${name},` : 'Hello,'
  const lower = cleanPurpose.toLowerCase()
  let middle
  if (/\bmeeting\b/.test(lower)) {
    middle = `I am writing about ${cleanPurpose}. Please let me know if the time still works for you, or if we should move it. I want to make sure we are aligned before we meet.`
  } else if (/\b(?:delay|delayed|late|apolog|sorry)\b/.test(lower)) {
    middle = `I am writing about ${cleanPurpose}. I sincerely apologise for the inconvenience this may have caused. I am working on it and will update you as soon as there is progress. Thank you for your patience and understanding.`
  } else if (/\b(?:follow[-\s]?up|reminder|reminding)\b/.test(lower)) {
    middle = `I am following up on ${cleanPurpose.replace(/^follow[-\s]?up\s+(?:on\s+)?/i, '')}. Please let me know the current status when you have a moment, and tell me if you need anything from me to move it forward.`
  } else if (/\b(?:invite|inviting|invitation)\b/.test(lower)) {
    middle = `I would like to invite you regarding ${cleanPurpose.replace(/^inviting\s+/i, '')}. It would be great to have you there. Please let me know if you can make it.`
  } else if (/\b(?:thank|thanking|appreciat)\b/.test(lower)) {
    middle = `Thank you for ${cleanPurpose.replace(/^thanking\s+(?:you\s+)?(?:for\s+)?/i, '')}. I truly appreciate it, and I wanted to say so properly.`
  } else if (/\b(?:invoice|payment|pay|quote|proposal|price)\b/.test(lower)) {
    middle = `I am writing about ${cleanPurpose}. Please review it when you have a moment and let me know if you have any questions or if anything needs to be adjusted.`
  } else if (/\b(?:job|application|role|position|cv|resume)\b/.test(lower)) {
    middle = `I am writing about ${cleanPurpose}. I would welcome the opportunity to discuss it further and to share how my experience could be useful. Please let me know a convenient time to talk.`
  } else {
    middle = `I am writing about ${cleanPurpose}. Please let me know your thoughts when you have a moment, and tell me if you need anything else from me.`
  }
  return {
    subject,
    body: `${greeting}\n\n${middle}\n\nBest regards`,
  }
}

export function parseGmailSendRequest(message) {
  if (typeof message !== 'string') return null
  const hasEmailWord = /\b(?:email|mail|gmail)\b/i.test(message)
  const addressAnywhere = EMAIL_ADDRESS_RE.exec(message)
  // "send/draft/write to <address>: ..." is email work even without the
  // word email; a bare address in some other task is not.
  const addressedDraft = Boolean(addressAnywhere) &&
    /\b(?:send|draft|compose|write)\b[^@]{0,60}\bto\b/i.test(message)
  if (!hasEmailWord && !addressedDraft) return null
  if (/\b(?:read|search|list|check|find|show|summari[sz]e)\b[\s\S]*\b(?:gmail|(?:e-?)?mails?|inbox|business\s+(?:messages?|(?:e-?)?mails?))\b/i.test(message) &&
    !/\b(?:send|draft|compose|write)\b/i.test(message)) return null

  const subjectLabel = SUBJECT_LABEL_RE.exec(message)
  // Body label: explicit separator form anywhere, or bare "body <text>"
  // when a subject label precedes it ("subject Hello and body This...").
  let bodyLabel = BODY_LABEL_RE.exec(message)
  if (!bodyLabel && subjectLabel) {
    const afterSubject = message.slice(subjectLabel.index)
    const bare = BODY_AFTER_SUBJECT_RE.exec(afterSubject)
    if (bare && !/^\s*of\b/i.test(bare[1])) {
      bodyLabel = { 1: bare[1], index: subjectLabel.index + bare.index }
    }
  }
  if (!bodyLabel) {
    const messageLabel = /\bmessage\s*[:=]\s*([\s\S]+)$/i.exec(message)
    if (messageLabel && subjectLabel && messageLabel.index > subjectLabel.index) {
      bodyLabel = messageLabel
    }
  }

  // Recipient: first address before the body copy starts, so an address
  // mentioned inside the body is never mistaken for the recipient.
  // Trailing sentence punctuation / angle brackets are not part of it.
  const recipientRegion = bodyLabel ? message.slice(0, bodyLabel.index) : message
  const addressMatch = EMAIL_ADDRESS_RE.exec(recipientRegion)
  const to = addressMatch && isValidEmail(addressMatch[0]) ? addressMatch[0] : null

  let subject = null
  let explicitSubject = false
  if (subjectLabel) {
    const rest = message.slice(subjectLabel.index + subjectLabel[0].length)
    const bodyInRest = bodyLabel && bodyLabel.index > subjectLabel.index
      ? rest.slice(0, Math.max(0, bodyLabel.index - (subjectLabel.index + subjectLabel[0].length)))
      : null
    let candidate
    if (bodyInRest !== null) {
      candidate = bodyInRest
    } else if (/^["“'‘]/.test(rest.trim())) {
      candidate = /^["“'‘]([^"”'’]*)["”'’]/.exec(rest.trim())?.[1] || ''
    } else if (subjectLabel[1]) {
      // "subject: Hello. <more copy>" — first line/sentence is the subject.
      candidate = rest.split(/\n|(?<=[.!?])\s+/)[0]
    } else {
      candidate = rest.split(/\n|\s+and\s+(?:say|tell|write|send)\b/i)[0]
    }
    candidate = cleanSlot(candidate).replace(/\.$/, '').trim()
    if (candidate) {
      subject = candidate.slice(0, 998)
      explicitSubject = true
    }
  }

  let body = null
  let explicitBody = false
  if (bodyLabel) {
    body = cleanSlot(bodyLabel[1]) || null
    explicitBody = Boolean(body)
  }
  if (!body) {
    const saying = /\b(?:saying|that says|which says)\s*:?\s*([\s\S]+)$/i.exec(message)
    if (saying) {
      body = cleanSlot(saying[1]) || null
      explicitBody = Boolean(body)
    }
  }
  if (!body && addressMatch) {
    const afterAddress = message
      .slice((addressMatch.index || 0) + addressMatch[0].length)
      .replace(/^\s*(?:>|\)|\])\s*/, '')
    const colonBody = /^\s*[:—–-]\s*([\s\S]+)$/.exec(afterAddress)
    if (colonBody && !SUBJECT_LABEL_RE.test(colonBody[1].slice(0, 40))) {
      body = cleanSlot(colonBody[1]) || null
      explicitBody = Boolean(body)
    } else {
      // Freeform remainder ("about the meeting", "that the launch is
      // ready") is a body candidate for the planner/clarification, but
      // it is not exact copy the owner dictated.
      const remainder = cleanSlot(afterAddress.replace(/^\s*(?:at|,|;|\.)\s*/, ''))
      if (remainder && !SUBJECT_LABEL_RE.test(remainder.slice(0, 40))) {
        body = remainder
      }
    }
  }
  if (!body && !addressMatch) {
    const colonMatch = /(?:email|mail|gmail)[^:\n]*:\s*([\s\S]+)$/i.exec(message)
    const candidate = colonMatch ? cleanSlot(colonMatch[1]) : ''
    if (candidate && !EMAIL_ADDRESS_RE.test(candidate.slice(0, 80))) {
      body = candidate
      explicitBody = true
    }
  }
  // A remainder that is only a control instruction is not a body.
  if (body && (/^(?:please\s+)?(?:stop at approval|wait for (?:my )?approval|do not send(?: it| yet)?|don't send(?: it| yet)?|draft only|for approval only)[.!]?$/i.test(body) ||
    !stripControlTail(body))) {
    body = null
    explicitBody = false
  }

  // Compose request: Biz writes missing/instruction slots itself.
  const composeWording = /\b(?:compose|write|draft|create|prepare|generate)\b[\s\S]{0,60}\b(?:subject|body)\b|\b(?:subject|body)\b[\s\S]{0,40}\b(?:compose|write|draft|create|prepare|yourself)\b|\byou\s+(?:compose|write|draft)\b|\bwrite\s+it\s+yourself\b/i.test(message)
  const approvalDraft = /\b(?:draft|write|compose|prepare)\b/i.test(message) &&
    /\b(?:stop at approval|for approval|approval|do not send|don't send|draft only)\b/i.test(message)
  const bodyIsInstruction = Boolean(body) && (!explicitBody ||
    /\b(?:compose|write|draft|create|prepare)\b[\s\S]{0,50}\b(?:subject|body|email)\b/i.test(body) ||
    /^about\s+/i.test(body))
  const purpose = emailPurpose(message, body)
  let composed = false
  if ((composeWording || approvalDraft) && purpose && (bodyIsInstruction || !body || !explicitSubject)) {
    const slots = composeEmailSlots({ to, purpose })
    const subjectIsInstruction = /\b(?:compose|write|draft|create|prepare)\b[^.,;]{0,40}\bsubject\b/i.test(message) &&
      !/\bsubject\s*(?:is\s+|[:=]\s*|[-—–]\s+)["“'‘]?\S/i.test(message)
    if (!explicitSubject || subjectIsInstruction ||
        /^(?:and|body|and body|subject|the subject)$/i.test(subject || '')) {
      subject = slots.subject
      explicitSubject = true
    }
    if (!explicitBody || bodyIsInstruction) {
      body = slots.body
      explicitBody = true
    }
    composed = true
  }

  return {
    to,
    subject: subject || (body ? 'Message from Biz' : null),
    body: body || null,
    explicitSubject,
    explicitBody,
    ...(composed ? { composed: true, purpose } : {}),
  }
}

export const GMAIL_BUSINESS_QUERY =
  'in:inbox {business invoice payment client customer order proposal contract quote meeting partnership}'

export function parseGmailReadRequest(message) {
  if (typeof message !== 'string' || parseGmailSendRequest(message)) return null
  const text = message.trim()
  const mailWord = /\b(?:gmail|(?:e-?)?mails?|inbox|messages?)\b/i.test(text)
  if (!mailWord) return null
  const explicitRead = /\b(?:read|check|show|list|search|find|look|summari[sz]e|fetch|retrieve|view|get|tell me)\b/i.test(text)
  const clearQuestion = /\b(?:what(?:'s| is)?|latest|recent|unread|new|any)\b[\s\S]{0,60}\b(?:gmail|(?:e-?)?mails?|inbox|messages?)\b/i.test(text)
  // "look for business messages, tell me what they say" is a Gmail
  // search even without the word Gmail/email. A bare business+mail ask
  // ("Business emails please", "Read business mail") is the same ask.
  const businessMessages = /\bbusiness\b[\s\S]{0,40}\b(?:messages?|(?:e-?)?mails?|inbox|gmail)\b|\b(?:messages?|(?:e-?)?mails?)\b[\s\S]{0,40}\bbusiness\b/i.test(text)
  if (!explicitRead && !clearQuestion && !businessMessages) return null
  // A bare "messages" ask with no mail/business context could be
  // WhatsApp etc. — only claim it when Gmail/email/inbox/business is named.
  if (!/\b(?:gmail|(?:e-?)?mails?|inbox|business)\b/i.test(text)) return null

  const parts = []
  let topic = ''
  const quoted = /["“]([^"”]{2,120})["”]/.exec(text)
  const fromMatch = /\bfrom\s+([\w@. -]{2,60}?)(?:\s+(?:about|and tell|tell me|please)\b|[?.!,]|$)/i.exec(text)
  const aboutMatch = /\babout\s+([\w -]{2,60}?)(?:\s+(?:and tell|tell me|in (?:my )?(?:gmail|inbox|email))\b|[?.!,]|$)/i.exec(text)
  if (businessMessages || /\bbusiness\b/i.test(text)) {
    parts.push(GMAIL_BUSINESS_QUERY)
    topic = 'business'
  } else if (quoted) {
    topic = quoted[1].trim()
    parts.push(`"${topic.replace(/"/g, '')}"`)
  } else if (aboutMatch && !/^(?:it|them|that|this)$/i.test(aboutMatch[1].trim())) {
    topic = aboutMatch[1].trim()
    parts.push(topic)
  } else {
    // Topic words with no about/quoted phrase ("search Gmail for client
    // messages", "check inbox for invoice messages") must still search
    // that topic — an empty query silently returns the latest inbox.
    const topicWord = /\b(clients?|customers?|invoices?|payments?|orders?|proposals?|contracts?|quotes?|meetings?|partnerships?)\b/i.exec(text)
    if (topicWord) {
      topic = topicWord[1].toLowerCase()
      parts.push(`in:inbox ${topic}`)
    }
  }
  // "emails from clients" is a topic, not a sender named clients.
  const fromValue = fromMatch?.[1]?.trim() || ''
  if (fromValue && !/^(?:my|the|me)\b/i.test(fromValue) &&
    !/^(?:clients?|customers?|business(?:es)?)$/i.test(fromValue)) {
    parts.push(`from:${fromValue.replace(/\s+/g, '')}`)
  }
  if (/\bunread\b/i.test(text)) parts.push('is:unread')
  if (/\b(?:today|this morning)\b/i.test(text)) parts.push('newer_than:1d')
  // "latest business emails" and "latest business messages" must mean
  // the same search; neither gets an extra 30-day fence.
  else if (/\b(?:latest|recent|new)\b/i.test(text) && topic !== 'business') parts.push('newer_than:30d')
  return {
    query: parts.join(' ').trim(),
    topic,
    summarize: /\b(?:summari[sz]e|what (?:do|did) (?:they|it) say|tell me what|what'?s in)\b/i.test(text) || topic === 'business',
    maxResults: topic === 'business' ? 20 : 10,
  }
}

export function summarizeGmailItems(items = [], { topic = '' } = {}) {
  const list = Array.isArray(items) ? items : []
  if (!list.length) {
    return topic
      ? `No ${topic} messages found in Gmail.`
      : 'No matching messages found in Gmail.'
  }
  const unread = list.filter((item) => item.unread).length
  const lines = list.map((item) => {
    const from = String(item.from || 'Unknown sender').replace(/<[^>]*>/g, '').trim() || 'Unknown sender'
    const subject = String(item.subject || '(no subject)').trim()
    const snippet = String(item.snippet || '').replace(/\s+/g, ' ').trim()
    const date = String(item.date || '').trim()
    return `- ${item.unread ? '[Unread] ' : ''}${from} — "${subject}"${date ? ` (${date})` : ''}${snippet ? `: ${snippet}` : ''}`
  })
  return [
    `Found ${list.length} ${topic ? `${topic} ` : ''}message${list.length === 1 ? '' : 's'} in Gmail${unread ? ` (${unread} unread)` : ''}. What they say:`,
    ...lines,
  ].join('\n')
}

export function registerGmailTools() {
  return [
    registerTool({
      id: 'gmail_send',
      name: 'Send Gmail',
      connector: 'gmail',
      description: 'Send email only after explicit approval and only to a verified recipient address.',
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', minLength: 3, maxLength: 254 },
          subject: { type: 'string', minLength: 1, maxLength: 998 },
          body: { type: 'string', minLength: 1, maxLength: 100000 },
          // Real attachments only: an owned uploaded/generated file
          // (file_id) or a workspace file (workspace_path), exactly
          // one reference each. Names are shown in the approval.
          attachments: {
            type: 'array',
            maxItems: 5,
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', minLength: 1, maxLength: 255 },
                mime_type: { type: 'string', maxLength: 120 },
                file_id: { type: 'string', minLength: 36, maxLength: 36 },
                workspace_path: { type: 'string', minLength: 1, maxLength: 1024 },
              },
              required: ['name'],
              additionalProperties: false,
            },
          },
          project_id: { type: 'string', minLength: 36, maxLength: 36 },
        },
        required: ['to', 'subject', 'body'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      readOnly: false,
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 30_000,
      validate: (input) =>
        isValidEmail(input?.to) &&
        typeof input?.subject === 'string' && input.subject.trim().length > 0 && input.subject.length <= 998 &&
        typeof input?.body === 'string' && input.body.trim().length > 0 && input.body.length <= 100000 &&
        validGmailAttachments(input?.attachments),
      describeAction: (input) => `Send Gmail:\n\nTo: ${input.to}\nSubject: ${input.subject}\n\n${input.body}${input.attachments?.length ? `\n\nAttachments: ${input.attachments.map((item) => item.name).join(', ')}` : ''}`,
      auditDetails: (input) => ({
        to: input.to, subject: input.subject, bodyCharacters: input.body.length,
        attachments: (input.attachments || []).map((item) => item.name),
      }),
      execute: async ({ userId, input, database, signal }) => sendGmail({ userId, input, database, signal }),
      verifyResult: (result) => result?.sent === true &&
        typeof result?.to === 'string' &&
        typeof result?.provider === 'string',
    }),
    registerTool({
      id: 'gmail_read',
      name: 'Read Gmail',
      connector: 'gmail',
      description: 'Read Gmail metadata and snippets without approval. Never return full bodies or secrets.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', maxLength: 500 },
          topic: { type: 'string', maxLength: 80 },
          max_results: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        },
        additionalProperties: false,
      },
      permissions: ['tool:read'],
      readOnly: true,
      requiresApproval: false,
      retrySafe: true,
      timeoutMs: 30_000,
      validate: (input) => input == null ||
        (typeof input === 'object' &&
          (input.query === undefined || (typeof input.query === 'string' && input.query.length <= 500)) &&
          (input.max_results === undefined || (Number.isInteger(input.max_results) && input.max_results >= 1 && input.max_results <= 50))),
      execute: async ({ userId, input, database }) => readGmail({ userId, input, database }),
      verifyResult: (result) => result && Array.isArray(result.items),
    }),
  ]
}

export async function sendGmail({
  userId,
  input,
  database,
  signal,
  callImpl = callMcpTool,
  transportFactory = nodemailer.createTransport,
  directCredentials = null,
  googleClient = google,
  env = process.env,
  now = Date.now,
  attachmentDirs = {},
}) {
  if (!isValidEmail(input.to)) {
    throw Object.assign(new Error('What is the recipient email address? No email was guessed.'), { code: 'INVALID_RECIPIENT' })
  }
  if (!validGmailAttachments(input.attachments)) {
    throw Object.assign(new Error('Email attachments must each name one owned file. No email was sent.'), { code: 'INVALID_ATTACHMENT' })
  }
  // Resolve exact bytes BEFORE any send path: a missing attachment
  // fails the send honestly instead of silently sending without it.
  const attachments = await resolveGmailAttachments({ userId, attachments: input.attachments || [], database, ...attachmentDirs })
  const duplicate = await blockRecentGmailDuplicate({
    userId,
    to: input.to,
    subject: input.subject,
    body: input.body,
    database,
  })
  if (duplicate.duplicate) {
    throw Object.assign(new Error('Already sent, not sending duplicate'), { code: 'GMAIL_DUPLICATE', uncertain: false })
  }

  let sent
  const gmail = await createGoogleApiClient({
    userId,
    service: 'gmail',
    database,
    env,
    googleClient,
    now,
  })
  if (gmail) {
    try {
      const response = await gmail.users.messages.send({
        userId: 'me',
        requestBody: { raw: encodeGmailMessage({ ...input, attachments }) },
      }, { retry: false })
      const messageId = response?.data?.id
      if (typeof messageId !== 'string' || !messageId) {
        throw new Error('Google did not confirm the Gmail message.')
      }
      sent = { sent: true, provider: 'google-oauth', to: input.to, subject: input.subject, messageId }
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error('Gmail send failed via Google OAuth. Next step: check the Gmail connection and permissions in Connections.')
    }
  } else {
    const pipedream = await findPipedreamGmail({ userId, database, send: true })
    if (pipedream && attachments.length) {
      // Pipedream send tools take text only; never drop the approved
      // attachments silently.
      throw new Error('This Gmail connection (Pipedream) cannot send attachments. Connect Gmail with Google in Connections, then approve again. No email was sent.')
    }
    if (pipedream) {
    try {
      const response = await callImpl({
        url: pipedream.server.url,
        apiKey: pipedream.server.apiKey,
        headers: pipedream.server.headers,
        toolName: pipedream.tool.name,
        input: { to: input.to, subject: input.subject, body: input.body },
      })
      if (response.isError === true) throw new Error('Pipedream Gmail send tool reported an execution error.')
      sent = { sent: true, provider: 'pipedream', to: input.to, subject: input.subject }
    } catch (error) {
      throw new Error(`Gmail send failed via Pipedream. Next step: check the Gmail connection in Connections. ${error.message || ''}`.trim())
    }
    } else {
      const direct = directCredentials || await findDirectGmail({ userId, database })
      if (!direct) {
        throw new Error('Connect Gmail with Google or in Connections > Pipedream. No email was sent.')
      }
      try {
        const transporter = transportFactory({
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          auth: { user: direct.email, pass: direct.appPassword },
        })
        const sentMail = await transporter.sendMail({
          from: direct.email,
          to: input.to,
          subject: input.subject,
          text: input.body,
          ...(attachments.length ? {
            attachments: attachments.map((item) => ({
              filename: item.name, content: item.content, contentType: item.mimeType,
            })),
          } : {}),
        })
        sent = { sent: true, provider: 'gmail-app-password', to: input.to, subject: input.subject, messageId: sentMail.messageId }
      } catch {
        throw new Error('Gmail send failed with the direct app-password method. Next step: check the Gmail app password and connection.')
      }
    }
  }
  await recordGmailSend({ userId, fingerprint: duplicate.fingerprint, database })
  return { ...sent, attachments: attachments.map((item) => item.name) }
}

export async function readGmail({
  userId,
  input,
  database,
  callImpl = callMcpTool,
  googleClient = google,
  env = process.env,
  now = Date.now,
}) {
  const gmail = await createGoogleApiClient({
    userId,
    service: 'gmail',
    database,
    env,
    googleClient,
    now,
  })
  if (gmail) {
    try {
      const maxResults = input?.max_results || 10
      let query = input?.query || ''
      let response = await gmail.users.messages.list({
        userId: 'me',
        ...(query ? { q: query } : {}),
        maxResults,
      })
      let broadened = false
      if (query && !(response?.data?.messages || []).length && query.includes('in:inbox')) {
        // One honest broadening: search all mail, not only the inbox.
        query = query.replace(/\bin:inbox\b/g, '').replace(/\s+/g, ' ').trim()
        response = await gmail.users.messages.list({ userId: 'me', q: query, maxResults })
        broadened = true
      }
      const messages = (response?.data?.messages || []).slice(0, maxResults)
      const settled = await Promise.allSettled(messages.map(async ({ id }) => {
        if (typeof id !== 'string' || !id) return null
        const result = await gmail.users.messages.get({
          userId: 'me',
          id,
          format: 'metadata',
          metadataHeaders: ['From', 'Subject', 'Date'],
        })
        const headers = result?.data?.payload?.headers || []
        const header = (name) => headers.find((item) => item.name?.toLowerCase() === name.toLowerCase())?.value || ''
        const labelIds = Array.isArray(result?.data?.labelIds) ? result.data.labelIds : []
        return {
          id,
          threadId: typeof result?.data?.threadId === 'string' ? result.data.threadId : null,
          labelIds,
          unread: labelIds.includes('UNREAD'),
          from: header('From'),
          subject: header('Subject'),
          date: header('Date'),
          snippet: sanitizeGmailSnippet(result?.data?.snippet || ''),
        }
      }))
      const items = settled
        .filter((entry) => entry.status === 'fulfilled' && entry.value)
        .map((entry) => entry.value)
      return {
        items,
        query,
        broadened,
        summary: summarizeGmailItems(items, { topic: input?.topic || '' }),
      }
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error('Gmail read failed via Google OAuth. Next step: check the Gmail connection and permissions in Connections.')
    }
  }
  const pipedream = await findPipedreamGmail({ userId, database, send: false })
  if (!pipedream) {
    // The app-password method is send-only (SMTP); it cannot search or
    // read. Saying "not connected" to a user who connected it is false.
    const direct = await findDirectGmail({ userId, database })
    if (direct) {
      throw new Error('Gmail app password is connected for sending, but Biz cannot search or read Gmail with it. Connect Gmail with Google in Connections to search and summarize messages. No email data was returned.')
    }
    throw new Error('Connect Gmail in Connections first. Gmail read is not configured. No email data was returned.')
  }
  try {
    const response = await callImpl({
      url: pipedream.server.url,
      apiKey: pipedream.server.apiKey,
      headers: pipedream.server.headers,
      toolName: pipedream.tool.name,
      input: {
        query: input?.query || '',
        max_results: input?.max_results || 10,
      },
    })
    const normalized = normalizeGmailRead(response)
    return { ...normalized, query: input?.query || '', summary: summarizeGmailItems(normalized.items, { topic: input?.topic || '' }) }
  } catch (error) {
    throw new Error(`Gmail read failed. Next step: check the Pipedream Gmail connection in Connections. ${error.message || ''}`.trim())
  }
}

async function findPipedreamGmail({ userId, database, send }) {
  if (!database?.query) return null
  const { rows } = await database.query(
    `SELECT provider_id, encrypted_credentials, credential_key_version
     FROM integration_accounts
     WHERE user_id=$1 AND provider_id LIKE 'mcp:%'`,
    [userId],
  )
  for (const row of rows) {
    let server
    try {
      server = JSON.parse(decryptCredential({
        value: row.encrypted_credentials,
        version: row.credential_key_version,
      }))
    } catch {
      continue
    }
    if (!Array.isArray(server.tools)) continue
    const tool = server.tools.find((item) => item.enabled !== false &&
      /gmail|email/i.test(`${item.name} ${item.description || ''}`) &&
      (send
        ? /\b(send|draft|compose|create)\b/i.test(`${item.name} ${item.description || ''}`)
        : /\b(read|list|search|fetch|get)\b/i.test(`${item.name} ${item.description || ''}`)))
    if (tool) return { server, tool }
  }
  return null
}

async function findDirectGmail({ userId, database }) {
  if (!database?.query) return null
  const { rows } = await database.query(
    `SELECT encrypted_credentials, credential_key_version
     FROM integration_accounts WHERE user_id=$1 AND provider_id='gmail_direct'`,
    [userId],
  )
  if (!rows[0]) return null
  try {
    return JSON.parse(decryptCredential({
      value: rows[0].encrypted_credentials,
      version: rows[0].credential_key_version,
    }))
  } catch {
    return null
  }
}

function normalizeGmailRead(response) {
  const candidates = response?.items ||
    response?.messages ||
    response?.result?.items ||
    response?.content?.map((item) => item.text ? { snippet: item.text } : item) ||
    []
  const items = candidates.slice(0, 50).map((item) => ({
    ...(typeof item.id === 'string' ? { id: item.id } : {}),
    ...(typeof item.threadId === 'string' ? { threadId: item.threadId } : {}),
    ...(Array.isArray(item.labelIds) ? { labelIds: item.labelIds, unread: item.labelIds.includes('UNREAD') } : {}),
    from: typeof item.from === 'string' ? item.from : '',
    subject: typeof item.subject === 'string' ? item.subject : '',
    date: typeof item.date === 'string' ? item.date : '',
    snippet: typeof item.snippet === 'string'
      ? sanitizeGmailSnippet(item.snippet)
      : typeof item.text === 'string'
        ? sanitizeGmailSnippet(item.text)
        : '',
  }))
  return { items }
}

const MAX_GMAIL_ATTACHMENT_BYTES = 20 * 1024 * 1024

export function validGmailAttachments(attachments) {
  if (attachments === undefined) return true
  if (!Array.isArray(attachments) || attachments.length > 5) return false
  return attachments.every((item) => item && typeof item === 'object' &&
    typeof item.name === 'string' && item.name.trim().length > 0 && item.name.length <= 255 &&
    !/[\r\n/\\]/.test(item.name) &&
    (item.mime_type === undefined ||
      (typeof item.mime_type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(item.mime_type))) &&
    Boolean(item.file_id) !== Boolean(item.workspace_path) &&
    (item.file_id === undefined || /^[a-f0-9-]{36}$/i.test(item.file_id)) &&
    (item.workspace_path === undefined ||
      (typeof item.workspace_path === 'string' && item.workspace_path.length <= 1024)))
}

/**
 * Resolve approved attachment references to exact bytes. file_id must
 * be an attachment owned by this user; workspace_path must resolve
 * inside this user's workspace (traversal/symlink/secret guards in
 * resolveWorkspaceTarget). Any failure aborts the send.
 */
export async function resolveGmailAttachments({
  userId, attachments = [], database,
  workspaceDir = config.workspaceDir, uploadDir = config.uploadDir,
} = {}) {
  const resolved = []
  let total = 0
  for (const item of attachments) {
    let content
    let mimeType = item.mime_type || 'application/octet-stream'
    if (item.file_id) {
      if (!database?.query) throw new Error(`Attachment "${item.name}" could not be verified. No email was sent.`)
      const { rows } = await database.query(
        'SELECT original_name, mime_type, storage_key FROM attachments WHERE id = $1 AND user_id = $2',
        [item.file_id, userId],
      )
      if (!rows[0]) throw new Error(`Attachment "${item.name}" was not found in your files. No email was sent.`)
      mimeType = item.mime_type || rows[0].mime_type || mimeType
      content = await readFile(path.join(uploadDir, path.basename(rows[0].storage_key)))
    } else {
      const target = await resolveWorkspaceTarget({
        workspaceDir, userId, relativePath: item.workspace_path,
      })
      content = await readFile(target.path)
    }
    total += content.length
    if (total > MAX_GMAIL_ATTACHMENT_BYTES) {
      throw new Error('Email attachments are larger than 20 MB in total. No email was sent.')
    }
    resolved.push({ name: path.basename(item.name), mimeType, content })
  }
  return resolved
}

function base64Lines(buffer) {
  return buffer.toString('base64').match(/.{1,76}/g)?.join('\r\n') || ''
}

export function encodeGmailMessage({ to, subject, body, attachments = [] }) {
  if (/[\r\n]/.test(subject)) throw new Error('Gmail subject must not contain line breaks.')
  const encodedSubject = /^[\x20-\x7e]*$/.test(subject)
    ? subject
    : `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`
  const encodedBody = base64Lines(Buffer.from(body.replace(/\r?\n/g, '\r\n'), 'utf8'))
  if (!attachments.length) {
    return Buffer.from([
      `To: ${to}`,
      `Subject: ${encodedSubject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      encodedBody,
    ].join('\r\n')).toString('base64url')
  }
  const boundary = `biz-${Buffer.from(`${to}:${subject}`).toString('hex').slice(0, 24)}`
  const parts = [
    `To: ${to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodedBody,
  ]
  for (const item of attachments) {
    const safeName = item.name.replace(/["\r\n]/g, '')
    parts.push(
      `--${boundary}`,
      `Content-Type: ${item.mimeType}; name="${safeName}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeName}"`,
      '',
      base64Lines(item.content),
    )
  }
  parts.push(`--${boundary}--`, '')
  return Buffer.from(parts.join('\r\n')).toString('base64url')
}

function sanitizeGmailSnippet(value) {
  return String(value).slice(0, 500)
    .replace(/\b(password|passcode|secret|access[\s_-]?token|refresh[\s_-]?token|api[\s_-]?key|authorization)\b(?:\s*[:=]\s*|\s+)[^\r\n,;]{1,200}/gi, '$1: [REDACTED]')
}
