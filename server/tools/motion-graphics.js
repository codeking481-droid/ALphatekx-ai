import { createHash } from 'node:crypto'
import { getOwnedFile, saveUpload } from '../files/service.js'
import { registerTool } from './registry.js'

export const MAX_MOTION_HTML_BYTES = 256 * 1024
export const MOTION_GRAPHIC_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"

export function applyMotionGraphicsCsp(html) {
  return html.replace(/<head\b[^>]*>/i, (head) =>
    `${head}<meta http-equiv="Content-Security-Policy" content="${MOTION_GRAPHIC_CSP}">`)
    .replace(/<html\b[^>]*>(?![\s\S]*<head\b)/i, (tag) =>
      `${tag}<head><meta http-equiv="Content-Security-Policy" content="${MOTION_GRAPHIC_CSP}"></head>`)
}

function getMotionTitle(message) {
  const subject = /\b(?:for|about|featuring|called|named)\s+["“]?([^.!?\n,"”]+)["”]?/i.exec(message)?.[1]
  const title = (subject || 'Biz')
    .replace(/\b(?:using|with|in|on|as)\b.*$/i, '')
    .replace(/^(?:a|an|the)\s+/i, '')
    .trim()
  return title.slice(0, 80) || 'Biz'
}

export function getMotionHtmlSafetyIssue(value) {
  if (typeof value !== 'string') return 'the provider returned no HTML document'
  if (Buffer.byteLength(value, 'utf8') > MAX_MOTION_HTML_BYTES) return 'the HTML document exceeds the size limit'
  if (!/^\s*<!doctype html>/i.test(value) || !/<html\b[\s\S]*<\/html>\s*$/i.test(value)) {
    return 'the provider did not return a complete HTML document'
  }

  const metaTags = value.match(/<\s*meta\b[^>]*>/gi) || []
  if (metaTags.some((tag) => /\bhttp-equiv\s*=/i.test(tag))) {
    return 'active meta http-equiv directives are not allowed'
  }

  const withoutMetaTags = value.replace(/<\s*meta\b[^>]*>/gi, '')
  if (/<\s*(iframe|object|embed|form|base|meta|foreignobject)\b/i.test(withoutMetaTags)) {
    return 'embedded content, forms, and foreign objects are not allowed'
  }
  if (/<script\b[^>]*\bsrc\s*=/i.test(value)) return 'external scripts are not allowed'
  if (/<[a-z][^>]*\son[a-z][\w:-]*\s*=/i.test(value)) {
    return 'HTML event-handler attributes are not allowed'
  }
  if (/<[^>]+\b(?:src|href|xlink:href)\s*=\s*(?:"\s*(?:https?:|\/\/|data:text\/html|javascript\s*:)|'\s*(?:https?:|\/\/|data:text\/html|javascript\s*:)|(?:https?:|\/\/|data:text\/html|javascript\s*:))/i.test(value)) {
    return 'remote or active HTML resources are not allowed'
  }
  const css = getInlineCss(value).replace(/\/\*[\s\S]*?\*\//g, '')
  if (/@import\b/i.test(css)) return 'CSS imports are not allowed'
  if (/url\(\s*['"]?\s*(?:https?:|\/\/)/i.test(css)) return 'remote CSS resources are not allowed'
  return null
}

function getInlineCss(value) {
  const styleBlocks = [...value.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)]
    .map((match) => match[1])
  const tags = value.match(/<[a-z][^>]*>/gi) || []
  const styleAttributes = tags.flatMap((tag) =>
    [...tag.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
      .map((match) => match[1] || match[2] || match[3] || ''))
  return [...styleBlocks, ...styleAttributes].join('\n')
}

export function isSafeMotionHtml(value) {
  return getMotionHtmlSafetyIssue(value) === null
}

export function isAnimatedMotionHtml(value) {
  if (typeof value !== 'string') return false
  const cssAnimation = /@(?:-webkit-)?keyframes\b/i.test(value) &&
    /\banimation(?:-name)?\s*:/i.test(value)
  const svgAnimation = /<animate(?:Transform|Motion)?\b/i.test(value)
  const scriptedAnimation = /\brequestAnimationFrame\s*\(|\.animate\s*\(/i.test(value)
  return cssAnimation || svgAnimation || scriptedAnimation
}

export function registerMotionGraphicsTool({ save = saveUpload, getSavedFile = getOwnedFile } = {}) {
  return registerTool({
    id: 'motion_graphics_create',
    name: 'Create motion graphic',
    description: 'Create a new, prompt-specific downloadable HTML/CSS/JavaScript motion graphic. Use inline scripts only for local animation or interaction; never use external scripts, event-handler attributes, network requests, workers, or remote resources. Generated code is never executed on the server and previews run in an isolated sandbox.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', minLength: 1, maxLength: 100 },
        html: { type: 'string', minLength: 1, maxLength: MAX_MOTION_HTML_BYTES },
      },
      required: ['filename', 'html'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: false,
    retrySafe: true,
    normalizeInput: (input, { message = '' } = {}) => {
      const title = getMotionTitle(message)
      const filename = typeof input.filename === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,80}\.html$/i.test(input.filename)
        ? input.filename
        : `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'biz'}-intro.html`
      return {
        filename,
        html: typeof input.html === 'string' ? input.html : '',
      }
    },
    auditDetails: (input) => ({
      filename: input.filename,
      bytes: Buffer.byteLength(input.html, 'utf8'),
      sha256: createHash('sha256').update(input.html).digest('hex'),
    }),
    validate: (input) => typeof input?.filename === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,80}\.html$/i.test(input.filename) &&
      isSafeMotionHtml(input.html) && isAnimatedMotionHtml(input.html),
    execute: async ({ input, userId, database }) => {
      const html = applyMotionGraphicsCsp(input.html)
      const file = Buffer.from(html, 'utf8')
      const artifact = await save({
        userId,
        database,
        file: {
          buffer: file,
          originalname: input.filename,
          mimetype: 'text/html',
          size: file.length,
        },
      })
      if (!artifact || typeof artifact.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(artifact.id)) {
        throw new Error('File storage did not return a valid animation file ID.')
      }
      if (typeof artifact.name !== 'string' || !artifact.name ||
        artifact.url !== `/api/files/${artifact.id}` || artifact.size !== file.length) {
        throw new Error('File storage returned inconsistent animation file details.')
      }

      const savedFile = await getSavedFile({ userId, fileId: artifact.id, database })
      if (!savedFile || savedFile.mime_type !== 'text/html' || !savedFile.stream) {
        throw new Error('The saved animation could not be reopened for verification.')
      }
      const chunks = []
      for await (const chunk of savedFile.stream) chunks.push(Buffer.from(chunk))
      const savedContent = Buffer.concat(chunks)
      const savedSha256 = createHash('sha256').update(savedContent).digest('hex')
      const expectedSha256 = createHash('sha256').update(file).digest('hex')
      const recordedSize = Number(savedFile.size_bytes)
      if (savedContent.length === 0 || !Number.isSafeInteger(recordedSize) || recordedSize !== savedContent.length ||
        savedContent.length !== file.length || savedSha256 !== expectedSha256) {
        throw new Error('The saved animation failed its size or content verification.')
      }

      return {
        id: artifact.id,
        name: artifact.name,
        url: artifact.url,
        previewUrl: `${artifact.url}/preview`,
        size: savedContent.length,
        sha256: savedSha256,
        message: 'A new AI-generated motion graphic is ready. Preview it in Biz or download the standalone file.',
      }
    },
    verifyResult: (result) => Boolean(result &&
      typeof result.id === 'string' &&
      /^[a-f0-9-]{36}$/i.test(result.id) &&
      typeof result.name === 'string' &&
      result.url === `/api/files/${result.id}` &&
      result.previewUrl === `/api/files/${result.id}/preview` &&
      Number.isInteger(result.size) && result.size > 0 &&
      /^[a-f0-9]{64}$/i.test(result.sha256)),
  })
}
