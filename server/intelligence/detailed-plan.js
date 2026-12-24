// Detailed project/business plan routing + provider validation + fallback.
//
// A request such as "a detailed 900-word plan for launching my agency
// this week, with milestones, risks and a budget" is NOT a personal
// week plan, even though it contains the words "plan" and "week". The
// subject of the plan decides the lane: a business/project objective
// (agency, startup, launch, relocation, learning goal, ...) with
// detailed sections goes here; only a plan whose subject is the user's
// own week/day belongs to the week-plan lane.
//
// Provider first, validated for length, subject and every requested
// section (milestones / risks / budget). Any provider failure, short
// reply, or a reply that drifts back into a Monday-Sunday personal
// week plan falls back to a deterministic detailed plan — never
// "AI service unavailable", never a week plan in disguise.

const PLAN_WORD = /\b(?:plan|planning|roadmap|strategy|blueprint)\b/i
const DETAILED_WORD = /\b(?:detailed|detail|comprehensive|in[- ]depth|long|full|complete|thorough|step[- ]by[- ]step)\b/i
const BUSINESS_SUBJECT = /\b(?:agency|startup|start-up|business|company|brand|product|app|website|platform|service|shop|store|restaurant|consultancy|freelanc\w*|marketing|sales|launch\w*|growth|clients?|customers?|revenue|monetiz\w*|monetis\w*)\b/i
const TEMPORAL_SUBJECT = /^(?:my\s+|the\s+|this\s+|next\s+)?(?:week|weekly|day|daily|today|tomorrow|morning|afternoon|evening)\b/i
// Writing a plan is conversation; executing sends/posts/files/research
// is a composite tool job and must not be hijacked by this lane.
const COMPOSITE_OR_ACTION = /\b(?:linkedin|e-?mail|gmail|send|publish|post it|post this|browse|open https?|search (?:the web|online|for)|research|report file|create (?:a )?(?:file|image|video)|make (?:a )?(?:file|image|video)|calendar|automation|remind me|book|buy|pay|delete)\b/i

const SECTION_PATTERNS = [
  ['milestones', /\bmilestones?\b/i],
  ['risks', /\brisks?\b/i],
  ['budget', /\bbudget\b/i],
  ['timeline', /\btimeline\b/i],
  ['marketing', /\bmarketing\b/i],
  ['metrics', /\b(?:kpis?|metrics?|success measures?)\b/i],
]

function extractSubject(message) {
  if (/\bagency\b/i.test(message)) return 'your agency'
  if (/\bstartup|start-up\b/i.test(message)) return 'your startup'
  if (/\bbusiness\b/i.test(message)) return 'your business'
  const match = /\bplan\s+(?:for|to)\s+([^.,;]+)/i.exec(message) ||
    /\b(?:roadmap|strategy|blueprint)\s+(?:for|to)\s+([^.,;]+)/i.exec(message)
  if (!match) return null
  const subject = match[1]
    .replace(/\b(?:with|including|in|over|during)\b[\s\S]*$/i, '')
    .replace(/\b\d{3,4}\s*(?:-| )?words?\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  if (!subject || TEMPORAL_SUBJECT.test(subject)) return null
  return subject
}

export function parseDetailedPlanRequest(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  if (!PLAN_WORD.test(message)) return null
  if (COMPOSITE_OR_ACTION.test(message)) return null

  const wordMatch = /\b(\d{3,4})\s*(?:-| )?words?\b/i.exec(message)
  const requestedWords = wordMatch ? Number(wordMatch[1]) : null
  const sections = SECTION_PATTERNS
    .filter(([, pattern]) => pattern.test(message))
    .map(([name]) => name)
  const detailed = DETAILED_WORD.test(message) || (requestedWords || 0) >= 400 || sections.length >= 2
  if (!detailed) return null

  const subject = extractSubject(message)
  const business = BUSINESS_SUBJECT.test(message)
  // The subject decides: no subject, or a purely temporal subject
  // ("plan my week in 900 words"), is not a project plan.
  if (!subject && !business) return null
  if (!business && sections.length < 2 && !subject) return null

  const budgetMatch = /\bbudget\s+(?:of\s+)?([₦$£€])?\s*([\d][\d,]*)\b/i.exec(message) ||
    /([₦$£€])\s*([\d][\d,]*)\s*(?:budget|agency|business|startup)/i.exec(message)
  const budgetAmount = budgetMatch ? Number(budgetMatch[2].replace(/,/g, '')) : null
  const budgetCurrency = budgetMatch?.[1] || ''

  return {
    subject: subject || 'your project',
    business,
    agency: /\bagency\b/i.test(message),
    targetWords: requestedWords
      ? Math.min(3000, Math.max(300, requestedWords))
      : 900,
    requestedWords,
    // Milestones, risks and budget are the spine of a detailed plan;
    // always deliver them, plus anything else explicitly requested.
    sections: [...new Set(['milestones', 'risks', 'budget', ...sections])],
    budgetAmount: Number.isFinite(budgetAmount) && budgetAmount > 0 ? budgetAmount : null,
    budgetCurrency,
  }
}

export function countPlanWords(text) {
  return String(text || '').match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)?.length || 0
}

const SECTION_PROBES = {
  milestones: /\bmilestones?\b/i,
  risks: /\brisks?\b/i,
  budget: /\bbudget\b/i,
  timeline: /\btimeline\b/i,
  marketing: /\bmarketing\b/i,
  metrics: /\b(?:kpis?|metrics?)\b/i,
}

export function detailedPlanReplyIsUsable(reply, intent) {
  const text = String(reply || '').trim()
  if (!text) return false
  if (/AI service unavailable|AI generation is unavailable|no configured (?:AI )?provider|all ai lanes|brain lane/i.test(text)) return false
  if (countPlanWords(text) < Math.floor(intent.targetWords * 0.82)) return false
  // A personal week plan wearing a project-plan costume is a routing
  // failure, however long it is.
  if (/^#\s*your (?:week|day) plan\b/im.test(text)) return false
  const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
    .filter((day) => new RegExp(`\\b${day}\\b`, 'i').test(text)).length
  const subjectProbe = intent.agency ? /\bagency\b/i
    : new RegExp(intent.subject.replace(/^your\s+/i, '').split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  if (!subjectProbe.test(text)) return false
  if (weekdays >= 5 && !SECTION_PROBES.milestones.test(text)) return false
  for (const section of intent.sections) {
    if (!SECTION_PROBES[section]?.test(text)) return false
  }
  return true
}

export function detailedPlanSystemPrompt(intent) {
  return `Write a detailed plan for ${intent.subject} in about ${intent.targetWords} words. This is a project/business plan, not a personal week plan: do not structure it as Monday to Sunday and do not fill it with generic daily routine. Include clear headed sections for ${intent.sections.join(', ')}. Milestones must be phased with a timeframe, concrete actions, and the proof that each milestone is done. Risks must name the risk, its early warning sign, and the mitigation. The budget must be a table or itemised list with amounts or percentage shares, labelled as planning allowances where exact prices are unknown; never invent exact market prices, clients, revenue or results. Be specific to ${intent.subject}, give a first-72-hours action list, and end with measurable success checks. No preamble about providers or tools.`
}

function budgetRows(intent) {
  const rows = [
    ['Offer, brand and sales assets', 15, 'One clear offer page/demo, proposal template, proof samples and basic identity. Spend on clarity, not decoration.'],
    ['Outreach and marketing tests', 25, 'Small controlled tests: direct outreach tools, content production and one paid test only after organic replies exist.'],
    ['Delivery tools and software', 20, 'Only tools used on paid or near-paid work. Cancel anything unused for two weeks.'],
    ['Contractor / specialist reserve', 20, 'Held back until a client commitment needs extra hands; never spent speculatively.'],
    ['Operations and admin', 10, 'Domain, email, accounting, transport/data and the small costs that keep work moving.'],
    ['Contingency', 10, 'Untouched unless a named risk happens. Replenish it before any lifestyle upgrade.'],
  ]
  if (intent.budgetAmount) {
    const money = (share) => `${intent.budgetCurrency}${Math.round(intent.budgetAmount * share / 100).toLocaleString('en-US')}`
    return [
      `Working budget: **${intent.budgetCurrency}${intent.budgetAmount.toLocaleString('en-US')}**. Treat the split below as a ceiling, not a target to spend.`,
      '',
      '| Budget line | Share | Amount | Rule |',
      '| --- | ---: | ---: | --- |',
      ...rows.map(([name, share, rule]) => `| ${name} | ${share}% | ${money(share)} | ${rule} |`),
    ]
  }
  return [
    'No total was given, so the budget is written as percentage shares of whatever you set aside. Put a real total against it before spending, and treat every line as a ceiling, not a target.',
    '',
    '| Budget line | Share | Rule |',
    '| --- | ---: | --- |',
    ...rows.map(([name, share, rule]) => `| ${name} | ${share}% | ${rule} |`),
  ]
}

export function buildDetailedPlanFallback(intent, message = '') {
  const subject = intent.subject
  const agency = intent.agency
  const customer = agency
    ? 'one specific type of client with one expensive, urgent problem'
    : 'one specific audience with one clear, urgent problem'
  const offer = agency
    ? 'one packaged service with a fixed scope, a visible demo or sample, a delivery time and a price the client can say yes to without a long negotiation'
    : 'one clear offer with a fixed scope, a visible result and a price or commitment the audience can accept without confusion'
  const lines = [
    `# Detailed plan for ${subject}`,
    '',
    `This plan treats ${subject} as a project with phases, proof points, risks and a budget — not as a list of busy days. The order matters: prove the offer with real people first, then spend on reach, then systemise delivery. Every phase below ends with evidence you can point to, and you do not move to the next phase on hope. Where exact prices or results are unknown, the plan says so and gives you a test instead of a promise.`,
    '',
    '## Positioning and offer',
    '',
    `Start narrow. Choose ${customer}, and write down the exact outcome they want, what it costs them to stay stuck, and where they already look for help. Then shape ${offer}. A narrow offer is easier to explain, easier to price and easier to deliver well; you can widen it after paying customers prove the first version. Write the offer in one sentence a stranger understands in ten seconds, list what is included and excluded, and prepare one proof asset — a demo, sample, before-and-after, or a small pilot result — before heavy outreach. If you cannot explain who it is for and what changes for them, the milestone is not done, however good the logo looks.`,
    '',
    '## Milestones',
    '',
    `**Milestone 1 — Foundation (days 1–7).** Decide the niche, the offer, the price floor and the delivery process on paper. Set up the minimum operating kit: a simple page or profile that states the offer, a way to receive payment, a proposal or agreement template, and a tracker for leads, conversations and money. Proof of completion: the one-sentence offer, the proof asset, and a list of at least thirty real prospects or audience sources you can contact. Exit rule: if the prospect list cannot be built, the niche is too vague — narrow it before spending.`,
    '',
    `**Milestone 2 — First conversations and pilot (weeks 2–4).** Contact prospects daily with a short, personal, question-first message; the goal of the first message is a reply, not a sale. Track every reply, objection and silence in the tracker, because patterns in objections are free market research. Aim for real conversations, then one pilot or first paying commitment at a price that respects delivery time. Proof of completion: a written log of outreach, replies and objections, plus at least one serious buying conversation or pilot. Exit rule: many sends with zero replies means the message or audience is wrong — change one variable at a time and retest, do not simply send more.`,
    '',
    `**Milestone 3 — Delivery and proof (month 2).** Deliver the pilot or first engagements to a standard you would happily show the next prospect. Document each step as you go: inputs needed, time taken, where clients got confused, and what result was produced. Ask for a testimonial and permission to show the work while the result is fresh. Proof of completion: delivered work, a testimonial or case note, and a delivery checklist that someone else could follow. Exit rule: if delivery eats far more time than priced, raise the price or cut scope before taking more work.`,
    '',
    `**Milestone 4 — Repeatable pipeline (month 3).** Turn what worked into a rhythm: a weekly outreach target, one content or proof post rhythm you can sustain, follow-ups for everyone who showed interest, and a simple referral ask after every good delivery. Proof of completion: new conversations arriving from at least two sources, follow-ups never older than a week, and a pipeline you can read at a glance. Exit rule: if all work still depends on one source or one client, keep prospecting even when busy — that dependence is a risk, not a success.`,
    '',
    `**Milestone 5 — Systemise and grow (after month 3).** Only now spend seriously on scale: better tools, help with delivery, or paid promotion of an offer already proven to convert. Raise prices as proof and demand grow, productise the most repeated service, and review the numbers monthly. Proof of completion: delivery no longer depends on heroic effort, margins are known per engagement, and growth spending is funded from revenue, not hope.`,
    '',
    '## Marketing and sales rhythm',
    '',
    `Marketing for ${subject} is a daily input, not a mood. Keep three channels alive: direct outreach to named prospects, proof content that shows real work and results, and follow-up with everyone who has ever shown interest. Most sales are lost to silence, not rejection, so a polite follow-up system will outperform a cleverer first message. Judge channels by replies and conversations, not likes. Every week, record sends, replies, conversations, proposals and wins; if a channel produces no conversations after a fair test, replace it instead of feeding it. Never claim results, clients or capacity you do not have — one exposed exaggeration costs more trust than a month of outreach builds.`,
    '',
    '## Budget',
    '',
    ...budgetRows(intent),
    '',
    'Cash rules: keep business money separate from personal money, price from delivery time plus costs plus margin — never from fear — and require a deposit before serious work begins. Review spending weekly against the budget lines; any line that overspends two weeks running gets frozen until revenue covers it. Free tools first, paid tools only when a named bottleneck proves the need.',
    '',
    '## Risks',
    '',
    '| Risk | Early warning sign | Mitigation |',
    '| --- | --- | --- |',
    '| No replies to outreach | Many sends, near-zero replies | Narrow the audience, lead with their problem, show proof early, test one change at a time |',
    '| Wrong niche or weak offer | Polite interest, no buying conversations | Interview prospects, shrink the offer to one urgent outcome, run a small pilot |',
    '| Underpricing | Busy but broke; delivery time exceeds price | Price floor from hours plus costs, deposits, scope in writing, raise prices with proof |',
    '| Delivery overload | Missed deadlines, quality slips | Cap concurrent work, checklist every delivery, contractor reserve, say no early |',
    '| Client non-payment | Vague promises, resistance to deposit | Deposit before work, staged payments, pause delivery when a stage is unpaid |',
    '| Dependence on one client/channel | One source is most of revenue | Keep prospecting while busy, two pipeline sources minimum, referral rhythm |',
    '| Burnout and inconsistency | Outreach stops whenever delivery gets busy | Fixed weekly rhythm, small daily targets, rest scheduled, review weekly not emotionally |',
    '| Tool and ad waste | Subscriptions and tests with no conversations | Free first, small tests with kill rules, cancel unused tools |',
    '',
    '## Metrics and weekly review',
    '',
    'Track five numbers every week: outreach sent, replies, real conversations, proposals or offers made, and money collected. Add delivery hours per engagement so pricing stays honest. Review them at the same time each week and write three lines: what moved, what did not and why, and the single change for next week. If replies are weak, fix audience or message; if conversations are strong but sales weak, fix offer, proof or price; if sales are strong but delivery is breaking, fix capacity before selling more. The metrics tell you which milestone you are really on, regardless of how busy the week felt.',
    '',
    '## First 72 hours',
    '',
    `Day one: write the niche, the one-sentence offer and the price floor; list thirty real prospects. Day two: build the proof asset and the simple page or profile; prepare the first outreach message and follow-up. Day three: send the first batch, log every result, and book the weekly review. By the end of seventy-two hours, ${subject} should exist in the market — named, priced, visible and in conversation with real people — not only in a notebook.`,
    '',
    '## Success checks',
    '',
    'You are on track when: strangers can repeat your offer back to you; outreach produces replies every week; at least one client or pilot has paid or formally committed; delivery is documented and testimonial-backed; spending stays inside the budget lines; and no single client or channel can kill the project by disappearing. Until those are true, the work is still proving the offer — and that is exactly where effort and money should stay.',
  ]

  let reply = lines.join('\n')
  const expansions = [
    `\n\n## Operating cadence in detail\n\nRun ${subject} on a simple cadence. Daily: outreach, follow-ups and delivery blocks, in that order of protection, because pipeline starvation is the most common silent killer. Twice a week: publish or share one proof item — a result, a lesson from real work, a teardown of a common problem — written for the exact client you want. Weekly: the numbers review, budget check and next-week targets. Monthly: pricing review, offer review and one deliberate improvement to delivery. This cadence is deliberately boring; boring and repeated beats intense and occasional, because clients trust consistency they can see.`,
    `\n\n## Quality and trust standards\n\nTrust is the real currency of ${subject}. Answer messages promptly, state delivery times you can beat rather than barely meet, put scope and price in writing before work starts, and report problems early with a solution attached. Keep a small library of proof: testimonials, samples, results and process notes, updated after every engagement. When something goes wrong, fix it visibly and record the lesson in the delivery checklist so the same failure cannot repeat quietly. These standards cost little and compound: they are why clients return, refer and accept higher prices over time.`,
    `\n\n## Decision checkpoints\n\nSet three decision dates now. At day thirty, judge conversations: if real buying conversations exist, continue and sharpen; if not, change audience or offer before spending more. At day sixty, judge delivery and money: if work is delivered and paid, document and raise standards; if interest exists but payment does not, fix pricing, deposit and proof. At day ninety, judge the pipeline: two working sources and known margins mean systemise and grow; one fragile source means keep prospecting and delay scale spending. Decisions made on these dates, with numbers in front of you, protect the project from both quitting too early and feeding a dead offer too long.`,
  ]
  let index = 0
  while (countPlanWords(reply) < intent.targetWords && index < expansions.length) {
    reply += expansions[index]
    index += 1
  }
  return reply
}
