// EX-25 fountain: one long messy job — research N things, compare
// them in a table, write the report as an openable file, make an
// image for it, and email it stopping at EXACT approval — is ONE
// deterministic chain, never a planner coin-flip that can drop a
// step, drift the recipient/subject/body, or claim "email sent".
//
// Fountain rules:
//  - Order is fixed: research -> report file -> image -> email
//    approval. Synthesis renders in that same order from a ledger,
//    never from model prose.
//  - The email approval carries the report (workspace_path) and the
//    image (file_id) as real attachments, bound by task-output
//    references that resolve from verified earlier steps BEFORE the
//    approval preview is built — the owner approves exact files.
//  - Missing connector = honest degradation, not a dead job: no
//    Gmail -> research/report/image still delivered, exact email
//    draft shown, connect instruction, nothing sent, no approval
//    invented. No image tool -> the rest still runs and the ledger
//    names the image as missing. Search failure never blocks the
//    report file (no dependency edge), it only marks research
//    unverified in the ledger.
import { parseGmailSendRequest } from '../tools/gmail.js'
import { NOTE_APPS } from './artifact-creation.js'
import { parseObjectiveSpec } from './objective.js'


const WORD_COUNTS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }

/**
 * Parse the full chain ask. Returns null unless EVERY leg is present
 * with exact email slots — partial asks keep their existing roads.
 */
export function parseResearchChainRequest(message) {
  const text = String(message || '').trim()
  if (!text) return null
  const research = /\b(?:research|compare|investigate)\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+([^.,;]+?)(?=,|\band\b|\bcompare\b|$)/i.exec(text)
  if (!research) return null
  const count = /^\d+$/.test(research[1]) ? Number(research[1]) : WORD_COUNTS[research[1].toLowerCase()]
  if (!count || count < 2 || count > 10) return null
  const topic = research[2].replace(/\s+/g, ' ').trim()
  if (!topic || topic.length > 80) return null
  if (!/\b(?:table|compare|comparison|side[- ]by[- ]side)\b/i.test(text)) return null
  if (!/\b(?:report|file|document)\b/i.test(text)) return null
  if (!/\b(?:make|create|generate|draw|produce|add|include)\b[\s\S]{0,80}?\b(?:image|picture|illustration|artwork|cover)\b/i.test(text)) return null
  if (!/\b(?:email|send|mail)\b[\s\S]{0,100}?[\w.+-]+@[\w-]+\.[\w.-]+/i.test(text)) return null
  const email = parseGmailSendRequest(text)
  if (!email?.to) return null
  const noteApps = /note[- ]?taking|notes?\s+apps?/i.test(topic)
  // Curated comparison knowledge exists for note apps; other topics
  // still chain, with an honest criteria table (never invented rows).
  return {
    count,
    topic,
    noteApps,
    // Composed slots are marked explicit by the Gmail parser, but a
    // chain default is better than a subject composed from the body.
    // Only a dictated subject:/body: label overrides chain defaults.
    email: {
      to: email.to,
      subject: /\bsubject\s*(?:is\s+|[:=]\s*|[-—–]\s+)/i.test(text)
        ? email.subject
        : `${topic[0].toUpperCase()}${topic.slice(1)} comparison`,
      body: /\bbody\s*(?:is\s+|[:=]\s*|[-—–]\s+)/i.test(text)
        ? email.body
        : `Your ${topic} report is ready in Biz.`,
    },
    reportPath: `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'research'}-report.md`,
    imagePrompt: `Cover image for a report comparing ${count} ${topic}: clean, modern, no text`,
  }
}

/**
 * Host-owned objective for a fully specified chain. Constructing it
 * locally is the fountain fix: provider outage or a model-proposed
 * clarification can never block research/report/image/email-approval
 * when every slot was already supplied deterministically.
 */
export function createResearchChainObjective(intent) {
  return parseObjectiveSpec(JSON.stringify({
    goal: `Research ${intent.count} ${intent.topic}, compare them in a table, write the report file, make its image, and prepare the exact email for approval.`,
    deliverables: ['Research sources', 'Openable comparison report file', 'Report image', 'Exact email approval'],
    resources: ['web_search', 'file_write', 'image generation', 'gmail_send'],
    scopeConstraints: ['Stop at email approval; do not send until the owner approves.'],
    timeConstraints: [],
    instructions: ['Run research, report, image, then email approval in that order.', 'Degrade only a missing connector leg; never drop the whole chain.'],
    successCriteria: ['Report and image are verified deliverables.', 'Email approval shows the exact recipient, subject, body and attachments.'],
    missingInformation: [],
    ambiguities: [],
    assumptions: [],
    riskClassification: 'high',
    planningRequired: true,
    requiresExternalAction: true,
  }))
}

export function buildResearchReportContent(intent) {
  const title = intent.noteApps
    ? 'Note-taking apps compared'
    : `${intent.topic[0].toUpperCase()}${intent.topic.slice(1)} compared`
  const lines = [`# ${title}`, '']
  if (intent.noteApps) {
    const apps = NOTE_APPS.slice(0, Math.min(intent.count, NOTE_APPS.length))
    lines.push(
      `A side-by-side comparison of ${apps.length} note-taking apps.`,
      '', '## Comparison', '',
      '| App | What it is | Best for | Watch out |',
      '|---|---|---|---|',
      ...apps.map(([name, what, best, watch]) => `| ${name} | ${what} | ${best} | ${watch} |`),
      '', '## Verdict', '',
      'Pick Notion for team/project structure, Obsidian for owning your notes as local files, Evernote for capture-and-search, Bear for simple Apple-only writing, and Joplin for free open-source sync. Prices and free-tier limits change often, so check each app\'s current pricing before paying.',
      '',
    )
    if (intent.count > apps.length) {
      lines.push(`Note: ${intent.count} apps were requested; this report covers the ${apps.length} compared above.`, '')
    }
  } else {
    lines.push(
      `Comparison framework for ${intent.count} ${intent.topic}. Rows are the criteria to judge each option on — verify current pricing and features from the research sources before deciding.`,
      '', '## Comparison', '',
      '| Criterion | What to check | Why it matters |',
      '|---|---|---|',
      '| Price | Free tier limits and paid plan cost | Total cost over a year, not the headline price |',
      '| Core features | The 3 features you will use daily | Extras you never open are not value |',
      '| Platforms | Every device you own is supported | A tool missing on one device gets abandoned |',
      '| Data ownership | Export format and lock-in | You must be able to leave with your data |',
      '| Support | Docs, community, response time | Help quality decides bad days |',
      '',
    )
  }
  lines.push('---', 'Created by Biz.')
  return `${lines.join('\n')}\n`
}

function toolTask(id, description, toolId, toolInput, dependencies, risk = 'low') {
  return {
    id,
    description,
    type: 'tool',
    requiredInputs: [
      { kind: 'tool_output', description: `Result from ${toolId}.`, toolId },
      ...dependencies.map((sourceTaskId) => ({
        kind: 'task_output', description: `Output of ${sourceTaskId}.`, sourceTaskId,
      })),
    ],
    dependencies,
    expectedOutput: `${description} Verified from the ${toolId} result.`,
    acceptanceCriteria: [`${description} Verified, not merely claimed.`],
    riskClassification: risk,
    requiredCapability: 'tool_execution',
    specialistRole: 'execution',
    maxAttempts: 1,
    completionConditions: [`${description} Complete.`],
    toolInput,
  }
}

/**
 * Deterministic ordered plan. Availability decides which legs exist;
 * absent legs are ledger degradation entries, never silent drops.
 */
export function buildResearchChainPlan(intent, {
  searchAvailable = true,
  imageTool = null,
  imageInput = null,
  gmailConnected = true,
} = {}) {
  const tasks = []
  if (searchAvailable) {
    tasks.push(toolTask(
      'research-topic',
      `Research ${intent.count} ${intent.topic} from live sources.`,
      'web_search',
      { query: `best ${intent.topic} compared`, max_results: Math.max(intent.count, 5) },
      [],
    ))
  }
  // No dependency on research: a search failure degrades the ledger,
  // it must not hold the report file hostage.
  tasks.push(toolTask(
    'write-report',
    `Write the ${intent.count}-${intent.topic} comparison report file with its table.`,
    'file_write',
    { path: intent.reportPath, content: buildResearchReportContent(intent) },
    [],
  ))
  const hasImage = Boolean(imageTool && imageInput)
  if (hasImage) {
    tasks.push(toolTask(
      'make-image',
      'Make the cover image for the report.',
      imageTool.id,
      imageInput,
      ['write-report'],
    ))
  }
  if (gmailConnected) {
    const attachments = [{
      name: intent.reportPath.split('/').pop(),
      mime_type: 'text/markdown',
      workspace_path: '{{task-output:write-report#/path}}',
    }]
    if (hasImage) {
      // Bind only the owned file identity. Gmail resolves the real
      // mime type from that file record at send time; referencing
      // optional artifact metadata here made approval creation fail
      // whenever an image producer omitted it.
      attachments.push({
        name: '{{task-output:make-image#/imageArtifact/name}}',
        file_id: '{{task-output:make-image#/imageArtifact/fileId}}',
      })
    }
    tasks.push(toolTask(
      'email-report',
      `Prepare the exact email to ${intent.email.to} with the report${hasImage ? ' and image' : ''} attached, and stop at approval.`,
      'gmail_send',
      { to: intent.email.to, subject: intent.email.subject, body: intent.email.body, attachments },
      hasImage ? ['write-report', 'make-image'] : ['write-report'],
      'high',
    ))
  }
  return { tasks }
}

function taskToolId(task) {
  return task?.requiredInputs?.find((input) => input.kind === 'tool_output')?.toolId || null
}

/**
 * Ordered completion ledger. States: verified / awaiting_approval /
 * missing_connector / failed / blocked / pending. Awaiting approval
 * and missing_connector are NEVER complete.
 */
export function evaluateResearchChainLedger(intent, planGraph, executionReport, {
  searchAvailable = true,
  imageAvailable = true,
  gmailConnected = true,
} = {}) {
  const byId = new Map((planGraph?.tasks || []).map((task) => [task.id, task]))
  const execById = new Map((executionReport?.tasks || []).map((task) => [task.taskId, task]))
  const leg = (kind, label, taskId, available, missingNote) => {
    if (!available) return { kind, label, state: 'missing_connector', note: missingNote }
    const task = byId.get(taskId)
    const execution = execById.get(taskId)
    if (!task || !execution) return { kind, label, state: 'pending', note: null }
    if (execution.status === 'verified') {
      // Evidence checks per leg, not status alone.
      if (kind === 'research' && !(Array.isArray(execution.output?.results) && execution.output.results.length)) {
        return { kind, label, state: 'failed', note: 'search returned no sources' }
      }
      if (kind === 'report' && !(typeof execution.output?.path === 'string' && execution.output?.url)) {
        return { kind, label, state: 'failed', note: 'report file was not verified' }
      }
      if (kind === 'image' && !execution.output?.imageArtifact?.fileId) {
        return { kind, label, state: 'failed', note: 'no verified image file' }
      }
      return { kind, label, state: 'verified', note: null, output: execution.output }
    }
    if (execution.status === 'awaiting_approval') return { kind, label, state: 'awaiting_approval', note: null }
    if (execution.status === 'blocked') return { kind, label, state: 'blocked', note: execution.error || null }
    return { kind, label, state: 'failed', note: execution.error || execution.status }
  }
  const entries = [
    leg('research', `Research ${intent.count} ${intent.topic}`, 'research-topic', searchAvailable,
      'web search is not available'),
    leg('report', 'Report file with comparison table', 'write-report', true, null),
    leg('image', 'Report image', 'make-image', imageAvailable,
      'no image generation tool is connected'),
    leg('email', `Email to ${intent.email.to}`, 'email-report', gmailConnected,
      'Gmail is not connected'),
  ]
  return {
    entries,
    complete: entries.every((entry) => entry.state === 'verified'),
    awaitingApproval: entries.some((entry) => entry.state === 'awaiting_approval'),
    missing: entries.filter((entry) => entry.state !== 'verified' && entry.state !== 'awaiting_approval'),
  }
}

/**
 * Final synthesis in fixed ledger order. Exact email slots and
 * attachment names; degradation named with its next step; an
 * unapproved email is never described as sent.
 */
export function renderResearchChainReply(intent, ledger) {
  const entry = (kind) => ledger.entries.find((item) => item.kind === kind)
  const lines = []
  const degraded = ledger.missing.length > 0
  lines.push(degraded
    ? `Partial — finished what I could; still missing: ${ledger.missing.map((item) => item.label).join(', ')}. Nothing unfinished is claimed as done.`
    : ledger.awaitingApproval
      ? 'Done so far — everything is ready and the email is waiting for your approval. Nothing has been sent.'
      : 'Done — every step is verified.')
  lines.push('')

  const research = entry('research')
  if (research.state === 'verified') {
    const sources = research.output.results.slice(0, 5)
      .map((result) => `- [${result.title || result.url}](${result.url})`)
    lines.push(`1. Research — checked live sources for ${intent.count} ${intent.topic}:`, ...sources, '')
  } else {
    lines.push(`1. Research — ${research.state === 'missing_connector' ? 'not run: web search is not available' : `not verified${research.note ? ` (${research.note})` : ''}`}; the comparison below is from Biz's curated knowledge, so re-check current pricing before paying.`, '')
  }

  const report = entry('report')
  if (report.state === 'verified') {
    const name = report.output.path.split('/').pop()
    const preview = report.output.previewUrl ? ` · [Preview](${report.output.previewUrl})` : ''
    lines.push(`2. Report file — [${name}](${report.output.url})${preview} (${report.output.bytes} bytes, verified; comparison table of ${intent.count} ${intent.topic} inside).`, '')
  } else {
    lines.push(`2. Report file — not verified${report.note ? ` (${report.note})` : ''}.`, '')
  }

  const image = entry('image')
  if (image.state === 'verified') {
    const artifact = image.output.imageArtifact
    lines.push(`3. Image — ![${artifact.name}](${artifact.previewUrl})`, `   [Preview](${artifact.previewUrl}) · [Download ${artifact.name}](${artifact.downloadUrl})`, '')
  } else if (image.state === 'missing_connector') {
    lines.push('3. Image — not made: no image generation tool is connected. Connect an Image MCP in Connections and I will make it; the report and email do not depend on it.', '')
  } else {
    lines.push(`3. Image — not verified${image.note ? ` (${image.note})` : ''}.`, '')
  }

  const email = entry('email')
  const attachmentNames = [
    report.state === 'verified' ? report.output.path.split('/').pop() : intent.reportPath.split('/').pop(),
    ...(image.state === 'verified' ? [image.output.imageArtifact.name] : []),
  ]
  if (email.state === 'awaiting_approval') {
    lines.push(
      '4. Email — approval created, NOT sent. Review the exact email in [Approvals](/approvals):',
      `   To: ${intent.email.to}`,
      `   Subject: ${intent.email.subject}`,
      `   Body: ${intent.email.body}`,
      `   Attachments: ${attachmentNames.join(', ')}`,
      '   It sends only if you approve it there.',
    )
  } else if (email.state === 'missing_connector') {
    lines.push(
      '4. Email — not sent and no approval created: Gmail is not connected. Connect Gmail in Connections, then I can prepare this exact email for your approval:',
      `   To: ${intent.email.to}`,
      `   Subject: ${intent.email.subject}`,
      `   Body: ${intent.email.body}`,
      `   Attachments ready: ${attachmentNames.join(', ')}`,
    )
  } else if (email.state === 'verified') {
    lines.push(`4. Email — sent to ${intent.email.to} with subject "${intent.email.subject}" after approval, attachments: ${attachmentNames.join(', ')}.`)
  } else {
    lines.push(`4. Email — not sent${email.note ? ` (${email.note})` : ''}. Exact draft kept: To ${intent.email.to}, subject "${intent.email.subject}".`)
  }
  return lines.join('\n').trim()
}
