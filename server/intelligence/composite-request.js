// Composite plain-request decomposition + completion ledger.
//
// One sentence can ask for several deliverables ("generate an image,
// then save a caption as a text file"). A single-intent road must not
// amputate it to the first tool and call it Done: every requested
// artifact is a ledger entry, the plan must cover each entry, and the
// reply may only claim completion when each entry is verified from
// real tool evidence.

const IMAGE_RE = /\b(?:generate|create|make|draw|render|produce)\b[\s\S]{0,80}?\b(?:image|picture|photo|illustration|artwork)\b/i
const CAPTION_FILE_RE = /\b(?:save|write|create|export|put|store)\b[\s\S]{0,60}?\bcaption\b[\s\S]{0,40}?\b(?:text\s*file|file|\.txt)\b|\bcaption\b[\s\S]{0,40}?\b(?:as|in|to)\s+(?:a\s+)?(?:text\s*file|file|\.txt)\b/i
const TEXT_FILE_RE = /\b(?:save|write|create|export|put|store)\b[\s\S]{0,60}?\b(?:text\s*file|\.txt\b)/i
const FILE_RE = /\b(?:save|write|create|export|put|store)\b[\s\S]{0,60}?\b(?:file|document|report)\b/i

export function parseCompositeDeliverables(message) {
  const text = String(message || '')
  const found = []
  const add = (kind, label, match) => {
    if (match && !found.some((item) => item.kind === kind)) {
      found.push({ kind, label, index: match.index })
    }
  }
  add('image', 'generated image', text.match(IMAGE_RE))
  add('caption_file', 'caption text file', text.match(CAPTION_FILE_RE))
  if (!found.some((item) => item.kind === 'caption_file')) {
    add('text_file', 'text file', text.match(TEXT_FILE_RE))
  }
  if (!found.some((item) => item.kind.endsWith('_file'))) {
    add('file', 'saved file', text.match(FILE_RE))
  }
  return found
    .sort((a, b) => a.index - b.index)
    .map(({ kind, label }) => ({ kind, label }))
}

export function isCompositeArtifactRequest(message) {
  return parseCompositeDeliverables(message).length >= 2
}

/** Caption copy derived from the verified image subject/prompt. */
export function captionForImage(prompt) {
  const subject = String(prompt || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')
  if (!subject) return 'Fresh from Biz — created for you.'
  const sign = subject.match(/\bsign that says\s+["“']?([A-Za-z0-9][\w -]{0,40}?)["”']?(?:\s|$)/i)
  const capitalised = subject.charAt(0).toUpperCase() + subject.slice(1)
  if (sign) {
    return `${sign[1].trim()} is here! ${capitalised} — ready to help you build, create, and get things done.`
  }
  return `${capitalised} — fresh from Biz, created for you.`
}

export function captionFilePath(prompt, suffix = '') {
  const slug = String(prompt || 'image').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'image'
  const cleanSuffix = String(suffix || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12)
  return `${slug}-caption${cleanSuffix ? `-${cleanSuffix}` : ''}.txt`
}

function taskToolId(task) {
  return task?.requiredInputs?.find((input) => input.kind === 'tool_output')?.toolId || null
}

/** Which ledger entries the plan covers (tool present), regardless of outcome. */
export function compositePlanCoverage(deliverables, planGraph, { imageToolId = null } = {}) {
  const tasks = planGraph?.tasks || []
  return deliverables.map((deliverable) => {
    const covered = deliverable.kind === 'image'
      ? tasks.some((task) => taskToolId(task) === imageToolId)
      : tasks.some((task) => taskToolId(task) === 'file_write')
    return { ...deliverable, covered }
  })
}

/**
 * Completion ledger: an entry is verified only from real evidence —
 * a saved image artifact for the image, a verified file_write output
 * (path + download URL + bytes) for file entries. Anything else is
 * missing, and Done must not be claimed.
 */
export function evaluateCompositeLedger(deliverables, planGraph, executionReport, { imageToolId = null } = {}) {
  const entries = deliverables.map((deliverable) => {
    const planned = (planGraph?.tasks || []).filter((task) =>
      deliverable.kind === 'image'
        ? taskToolId(task) === imageToolId
        : taskToolId(task) === 'file_write')
    const verifiedTask = planned
      .map((task) => ({
        task,
        execution: (executionReport?.tasks || []).find((item) => item.taskId === task.id),
      }))
      .find(({ task, execution }) => {
        if (execution?.status !== 'verified' || !execution.output) return false
        if (deliverable.kind === 'image') {
          const artifact = execution.output.imageArtifact
          return Boolean(artifact?.fileId && artifact?.downloadUrl)
        }
        const output = execution.output
        const fileOk = typeof output.path === 'string' &&
          typeof output.url === 'string' && Number.isInteger(output.bytes) && output.bytes > 0
        if (!fileOk) return false
        if (deliverable.kind === 'caption_file') {
          return /\.txt$/i.test(output.path) &&
            typeof task.toolInput?.content === 'string' && task.toolInput.content.trim().length > 0
        }
        return true
      })
    return {
      ...deliverable,
      verified: Boolean(verifiedTask),
      taskId: verifiedTask?.task.id || planned[0]?.id || null,
    }
  })
  const missing = entries.filter((entry) => !entry.verified)
  return { entries, missing, complete: missing.length === 0 }
}
