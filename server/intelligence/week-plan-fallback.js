// Week/day plan provider validation + deterministic fallback.
//
// A plan request must never die as "AI service unavailable" just because
// every free provider lane is busy, and a long plan must not come back as
// a short generic list. Provider output is accepted only when it is long
// enough, covers the days, and actually uses the owner's own anchors
// (projects / commitments such as JAMB study or the prayer channel) when
// personalization found them. Otherwise this module builds the plan
// deterministically from those same anchors.

import { isWeekOrDayPlanRequest } from './week-plan-personalization.js'
import { parseDetailedPlanRequest } from './detailed-plan.js'

const COMPOSITE_OR_ACTION = /\b(?:linkedin|e-?mail|gmail|send|post|publish|schedule (?:a|the|my)|browse|open https?|search (?:the web|online|for)|research|report file|create (?:a )?(?:file|image|video)|make (?:a )?(?:file|image|video)|calendar|automation|remind me|book|buy|pay|delete)\b/i

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

// Nigerian public holidays on fixed dates, plus Good Friday / Easter
// Monday by computus. Eid dates move with the moon and are not guessed.
function nigerianHoliday(date) {
  const fixed = {
    '1-1': "New Year's Day", '5-1': "Workers' Day", '6-12': 'Democracy Day',
    '10-1': 'Independence Day', '12-25': 'Christmas Day', '12-26': 'Boxing Day',
  }
  const key = `${date.getUTCMonth() + 1}-${date.getUTCDate()}`
  if (fixed[key]) return fixed[key]
  const year = date.getUTCFullYear()
  const a = year % 19, b = Math.floor(year / 100), c = year % 100
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const easterMonth = Math.floor((h + l - 7 * m + 114) / 31)
  const easterDay = ((h + l - 7 * m + 114) % 31) + 1
  const easter = Date.UTC(year, easterMonth - 1, easterDay)
  const diffDays = Math.round((date.getTime() - easter) / 86_400_000)
  if (diffDays === -2) return 'Good Friday'
  if (diffDays === 1) return 'Easter Monday'
  return null
}

function todayInZone(now, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
    }).formatToParts(now)
    const get = (type) => Number(parts.find((part) => part.type === type)?.value)
    return new Date(Date.UTC(get('year'), get('month') - 1, get('day')))
  } catch {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  }
}

function planDay(date, today) {
  const weekday = WEEKDAYS[date.getUTCDay()]
  const label = `${weekday} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
  return {
    weekday,
    iso: date.toISOString().slice(0, 10),
    label,
    shortLabel: `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()].slice(0, 3)}`,
    holiday: nigerianHoliday(date),
    isToday: date.getTime() === today.getTime(),
    isWeekend: [0, 6].includes(date.getUTCDay()),
  }
}

// A week plan starts today (or next Monday when the user says "next
// week") and runs seven real dated days. Planning Monday-Wednesday
// that are already past, with no dates, was the live failure.
export function parseWeekPlanRequest(message, { now = new Date(), timeZone = 'Africa/Lagos' } = {}) {
  if (typeof message !== 'string' || parseDetailedPlanRequest(message) || !isWeekOrDayPlanRequest(message)) return null
  if (COMPOSITE_OR_ACTION.test(message)) return null
  const wordMatch = /\b(\d{3,4})\s*(?:-| )?(?:words?|word)\b/i.exec(message)
  const requestedWords = wordMatch ? Number(wordMatch[1]) : null
  const long = /\b(?:long|detailed|detail|comprehensive|in[- ]depth|full|complete|thorough)\b/i.test(message)
  const horizon = /\b(?:week|weekly)\b/i.test(message) ? 'week' : 'day'
  const targetWords = requestedWords
    ? Math.min(3000, Math.max(250, requestedWords))
    : long ? 900 : horizon === 'week' ? 550 : 400
  const today = todayInZone(now, timeZone)
  const start = new Date(today)
  const nextWeek = horizon === 'week' && /\bnext week\b/i.test(message)
  if (nextWeek) {
    const untilMonday = ((8 - today.getUTCDay()) % 7) || 7
    start.setUTCDate(start.getUTCDate() + untilMonday)
  } else if (horizon === 'day' && /\btomorrow\b/i.test(message)) {
    start.setUTCDate(start.getUTCDate() + 1)
  }
  const dayCount = horizon === 'week' ? 7 : 1
  const days = Array.from({ length: dayCount }, (_, index) => {
    const date = new Date(start)
    date.setUTCDate(date.getUTCDate() + index)
    return planDay(date, today)
  })
  return {
    horizon, targetWords, requestedWords,
    long: long || targetWords >= 800,
    days, nextWeek, timeZone,
    startLabel: days[0].label,
    endLabel: days[days.length - 1].label,
  }
}

export function weekPlanDateInstruction(intent) {
  const list = intent.days
    .map((day) => `${day.label}${day.isToday ? ' (today)' : ''}${day.holiday ? ` — ${day.holiday}, a public holiday: keep it light, family and rest first` : ''}`)
    .join('; ')
  return `The plan covers exactly these real dates, in this order: ${list}. Start from the first date; never plan days that are already past and never restart from Monday unless Monday is the first date listed. Put the weekday and date on every day heading. Give each day different concrete deliverables with clock times — never repeat the same template sentence across days.`
}

export function countWords(text) {
  return String(text || '').match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)?.length || 0
}

const THEME_ANCHORS = [
  [/\bjamb\b/i, 'JAMB study'],
  [/\bwaec\b/i, 'WAEC study'],
  [/\bprayer\b/i, 'prayer channel'],
  [/\byoutube\b/i, 'YouTube channel'],
  [/\balpha study\b/i, 'Alpha Study'],
  [/\balphatekx\b/i, 'Alphatekx'],
  [/\bnoun\b/i, 'NOUN application'],
  [/\blinkedin\b/i, 'LinkedIn'],
  [/\bbiz\b/i, 'Biz'],
]

function cleanAnchor(value) {
  return String(value || '')
    .replace(/\[.*?\]\s*$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:\s]+|[-–—:\s]+$/g, '')
    .trim()
    .slice(0, 64)
}

export function extractPlanAnchors(personalization, message = '') {
  const anchors = []
  const seen = new Set()
  const add = (value) => {
    const anchor = cleanAnchor(value)
    const key = anchor.toLowerCase()
    if (anchor.length < 3 || seen.has(key)) return
    if (/^(?:plan|week|day|work|project|goal|task|preference|recent|saved|user|owner)$/i.test(anchor)) return
    seen.add(key)
    anchors.push(anchor)
  }
  const items = Array.isArray(personalization?.items) ? personalization.items : []
  const allText = [message, ...items.map((item) => item.text)].join('\n')
  // Named commitments first: if the owner's own data says JAMB / prayer,
  // the plan must visibly revolve around them, not generic "deep work".
  for (const [pattern, label] of THEME_ANCHORS) {
    if (pattern.test(allText)) add(label)
  }
  for (const item of items) {
    if (item.source === 'project' || item.source === 'goal' || item.source === 'task') {
      const head = String(item.text || '').split(/[:—-]/)[0].trim()
      // Open-task titles are often imperative fragments ("Research 5
      // note…", "Write a LinkedIn post…"); they are work items inside a
      // day, not commitments a week revolves around.
      const imperative = /^(?:research|write|create|make|draft|send|post|plan|fix|build|check|review|update|add|prepare|do|get|find|read|watch|call|email)\b/i.test(head)
      if (head && head.length <= 64 && !imperative && head.split(/\s+/).length <= 6) {
        add(head.replace(/\s+goal$/i, ''))
      }
    }
    if (anchors.length >= 6) break
  }
  // Capitalized multi-word names from memory/conversations.
  if (anchors.length < 4) {
    for (const item of items) {
      for (const match of String(item.text || '').matchAll(/\b([A-Z][A-Za-z0-9]+(?: [A-Z][A-Za-z0-9]+){1,3})\b/g)) {
        const words = match[1].toLowerCase().split(/\s+/)
        if (anchors.some((anchor) => anchor.toLowerCase().split(/\s+/).some((word) => words.includes(word)))) continue
        add(match[1])
        if (anchors.length >= 6) break
      }
      if (anchors.length >= 6) break
    }
  }
  return anchors.slice(0, 6)
}

export function weekPlanReplyIsUsable(reply, intent, anchors = []) {
  const text = String(reply || '').trim()
  if (!text) return false
  if (/AI service unavailable|AI generation is unavailable|no configured (?:AI )?provider|all ai lanes|brain lane/i.test(text)) return false
  if (countWords(text) < Math.floor(intent.targetWords * 0.82)) return false
  if (intent.horizon === 'week') {
    const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
      .filter((day) => new RegExp(`\\b${day}\\b`, 'i').test(text)).length
    if (days < 5) return false
  }
  // Date awareness: the plan must name its real dates, starting today
  // (or next Monday), not a dateless Monday-Sunday template.
  if (Array.isArray(intent.days) && intent.days.length) {
    const dated = intent.days.filter((day) => {
      const [dayNum, monthShort] = day.shortLabel.split(' ')
      const monthFull = MONTHS.find((month) => month.startsWith(monthShort))
      return new RegExp(`\\b${dayNum}\\s*(?:${monthShort}|${monthFull})\\b|\\b(?:${monthShort}|${monthFull})\\s*${dayNum}\\b`, 'i').test(text)
    }).length
    if (dated < Math.min(4, intent.days.length)) return false
    if (!new RegExp(`\\b${intent.days[0].weekday}\\b`, 'i').test(text)) return false
  }
  // Repetition: the same long sentence recycled across days is a
  // template, not a plan.
  const sentences = text.toLowerCase().split(/[.!?\n]+/).map((part) => part.replace(/[^a-z0-9 ]/g, '').trim())
    .filter((part) => part.split(/\s+/).length >= 9)
  const counts = new Map()
  for (const sentence of sentences) counts.set(sentence, (counts.get(sentence) || 0) + 1)
  if ([...counts.values()].some((count) => count >= 3)) return false
  if ((text.match(/choose the single next visible deliverable/gi) || []).length > 1) return false
  // Personal anchors are the point of the plan: a generic provider reply
  // that ignores the owner's projects/commitments is rejected.
  const required = anchors.slice(0, 4)
  for (const anchor of required) {
    const probe = anchor.replace(/\s+(?:study|channel|application)$/i, '')
    if (!new RegExp(probe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text)) return false
  }
  return true
}

// Concrete, different work per day: rotating variants so no two days
// read as the same template with the anchor name swapped.
function anchorWork(anchor, variant = 0) {
  const pick = (options) => options[variant % options.length]
  if (/jamb|waec/i.test(anchor)) {
    return pick([
      { block: `${anchor}: timed past questions first while your brain is fresh, then mark honestly and list every weak topic by name.`, outcome: `a marked timed set and a named weak-topic list for ${anchor}` },
      { block: `${anchor}: attack yesterday's weak topics with focused reading, then redo the exact questions you missed until they are easy.`, outcome: `yesterday's weak topics retested and cleared or narrowed for ${anchor}` },
      { block: `${anchor}: definitions, formulas and exact statements — say each one aloud from memory, write the ones you fumble, and repeat those slowly.`, outcome: `the exact statements you can now recite without looking for ${anchor}` },
      { block: `${anchor}: one full mixed mock under exam timing, no pausing, then score it and note where time leaked.`, outcome: `a scored mock with a time-leak note for ${anchor}` },
      { block: `${anchor}: comprehension and speed work — read fast, answer faster, and check every answer against the passage, not your guess.`, outcome: `a timed comprehension set with checked answers for ${anchor}` },
      { block: `${anchor}: light revision only — flashcards, weak-topic notes and one short timed set. Protect rest today.`, outcome: `a short revision pass and a rested brain for ${anchor}` },
      { block: `${anchor}: weekly review — compare this week's scores, pick next week's two weakest areas, and set the first task.`, outcome: `next week's two ${anchor} focus areas chosen from real scores` },
    ])
  }
  if (/prayer/i.test(anchor)) {
    return pick([
      { block: `${anchor}: prepare the morning prayer early, check captions and sound, then prepare the night prayer before evening so nothing is rushed.`, outcome: `morning and night ${anchor} pieces ready on time, captions and sound checked` },
      { block: `${anchor}: choose fresh Scriptures for the next two days, write original words around them, and keep the invitation gentle.`, outcome: `two days of Scripture-rooted ${anchor} drafts ready` },
      { block: `${anchor}: check titles and descriptions carry clear search words (morning/night, the Scripture, the need it speaks to).`, outcome: `${anchor} titles a searching person can actually find` },
      { block: `${anchor}: read recent comments, reply warmly where it helps, and note what people are asking prayer for.`, outcome: `comment themes noted to shape coming ${anchor} pieces` },
      { block: `${anchor}: check the live/stream health and recent retention honestly; change one thing only, not everything.`, outcome: `one measured ${anchor} improvement, not a rebuild` },
      { block: `${anchor}: prepare visuals and music ahead so the weekend pieces need only final checks.`, outcome: `weekend ${anchor} visuals and music ready` },
      { block: `${anchor}: review the week's reach and watch time, thank the people who stayed, and choose next week's themes.`, outcome: `next week's ${anchor} themes chosen from real response` },
    ])
  }
  if (/youtube/i.test(anchor)) {
    return pick([
      { block: `${anchor}: check what is live and healthy, then prepare the next piece end to end.`, outcome: `the next ${anchor} piece prepared and checked` },
      { block: `${anchor}: study retention on recent pieces and write down the one moment viewers leave.`, outcome: `one retention lesson from ${anchor} numbers` },
      { block: `${anchor}: sharpen titles and thumbnails for search and click honesty — no bait the video cannot pay.`, outcome: `clearer ${anchor} titles that match the content` },
      { block: `${anchor}: batch-record or batch-prepare so one busy day cannot break the schedule.`, outcome: `a buffer of prepared ${anchor} material` },
      { block: `${anchor}: answer comments and pin the one that helps the next viewer most.`, outcome: `${anchor} comments answered and the best pinned` },
      { block: `${anchor}: light day — schedule what is ready and rest your voice and eyes.`, outcome: `${anchor} scheduled without a rushed upload` },
      { block: `${anchor}: weekly numbers review and next week's topic list, in priority order.`, outcome: `next week's ${anchor} topics ranked` },
    ])
  }
  return pick([
    { block: `${anchor}: ship the smallest testable piece today and capture proof it works (a screenshot, a link, a passing check).`, outcome: `one shipped, proven piece of ${anchor}` },
    { block: `${anchor}: fix the top blocker or bug first, then retest the exact path that failed before touching anything new.`, outcome: `the worst ${anchor} blocker fixed and retested` },
    { block: `${anchor}: improve one user-facing screen or page and compare before/after with fresh eyes.`, outcome: `one visibly better ${anchor} surface` },
    { block: `${anchor}: write the docs and exact next steps so future-you (or a helper) can continue without guessing.`, outcome: `${anchor} documented with the next step written down` },
    { block: `${anchor}: test it like a stranger — first visit, phone in hand — list every friction point, fix the worst one.`, outcome: `a friction list for ${anchor} with the worst item fixed` },
    { block: `${anchor}: review feedback and numbers, then decide plainly what to keep, change or stop.`, outcome: `a keep/change/stop decision for ${anchor}` },
    { block: `${anchor}: light review only — tidy the workspace, confirm what is live, and set next week's first task.`, outcome: `${anchor} tidy with next week's first task set` },
  ])
}

const DAY_FOCUS = {
  Monday: 'Set the week up properly and start with the hardest important work while energy is fresh',
  Tuesday: 'Build momentum by finishing what Monday opened instead of starting new things',
  Wednesday: 'Midweek correction: check progress honestly and remove anything blocking the main outcomes',
  Thursday: 'Push the main outcomes forward and prepare anything that must be ready before the weekend',
  Friday: 'Finish and hand over what is ready, then clear loose ends before they follow you into the weekend',
  Saturday: 'Lighter production and review: catch up only on what truly matters and protect rest',
  Sunday: 'Rest, review the week honestly, reset the workspace and choose next week\u2019s first priorities',
}
const EVENING_CLOSE = [
  'tick what is truly done, move what slipped to a named day, and prepare tomorrow\u2019s first task',
  'write three lines: finished, slipped, and the one change that makes tomorrow better',
  'score the day out of ten by proof, not feelings, and set tomorrow\u2019s first block',
  'clear the desk, charge devices, and leave tomorrow\u2019s materials where you will see them',
  'note one lesson from today and one thing to stop doing',
  'confirm the weekend is protected: only true emergencies carry over',
  'close the week: what moved, what did not and why, and next week\u2019s first priority',
]

export function buildWeekPlanFallback({ intent, personalization = null, message = '' } = {}) {
  const anchors = extractPlanAnchors(personalization, message)
  const effectiveAnchors = anchors.length ? anchors : ['your main priority', 'your second priority', 'learning and review']
  const personalized = Boolean(personalization?.personalized && anchors.length)
  const lines = []
  const planDays = Array.isArray(intent.days) && intent.days.length
    ? intent.days
    : parseWeekPlanRequest(intent.horizon === 'week' ? 'plan my week' : 'plan my day').days
  lines.push(intent.horizon === 'week' ? '# Your week plan' : '# Your day plan')
  lines.push('')
  lines.push(intent.horizon === 'week'
    ? `**${planDays[0].label} to ${planDays[planDays.length - 1].label}**${intent.nextWeek ? ' (next week)' : ' — starting today, no past days'}.`
    : `**${planDays[0].label}**${planDays[0].isToday ? ' (today)' : ''}.`)
  const holidays = planDays.filter((day) => day.holiday)
  if (holidays.length) {
    lines.push('')
    lines.push(`Public holiday in this stretch: ${holidays.map((day) => `${day.holiday} (${day.shortLabel})`).join(', ')} — those days are kept light below, family and rest first.`)
  }
  lines.push('')
  lines.push(personalized
    ? `Personalized using ${personalization.sources?.join(', ') || 'your projects and saved preferences'}. The week is built around ${effectiveAnchors.join(', ')}, in that order of importance, so the plan protects your real commitments instead of filling the days with generic busywork.`
    : `${personalization?.sourceNote || 'This is a general plan.'} It still gives every day a clear main outcome, protected focus blocks, a review checkpoint and a recovery option if the day goes off track.`)
  lines.push('')
  lines.push('## The rules that make this week work')
  lines.push('')
  lines.push('Protect the main block before small tasks, work on one anchor at a time, and end every block by writing the next exact step. Review honestly at night — finished, slipped, one change for tomorrow — and move slipped work to a named day instead of carrying it silently.')
  lines.push('')

  planDays.forEach((day, index) => {
    const light = Boolean(day.holiday) || day.weekday === 'Sunday'
    const primary = effectiveAnchors[index % effectiveAnchors.length]
    const secondary = effectiveAnchors[(index + 1) % effectiveAnchors.length]
    const primaryWork = anchorWork(primary, index)
    const secondaryWork = anchorWork(secondary, index + 2)
    const focus = day.holiday
      ? `${day.holiday} — rest and family first, only light essentials`
      : DAY_FOCUS[day.weekday]
    lines.push(`## ${day.label}${day.isToday ? ' (today)' : ''} — ${focus}`)
    lines.push('')
    if (light) {
      lines.push(`**Light essentials only (about 1 hour, whenever suits the day) — ${primary}.** ${primaryWork.block} Stop at ${primaryWork.outcome}; anything bigger waits for the next working day. The rest of ${day.weekday} is for rest, family and recharging — that is the plan working, not time wasted.`)
      lines.push('')
    } else {
      const morning = day.isWeekend ? '09:00–11:00' : '07:00–10:00'
      const midday = day.isWeekend ? '12:00–13:30' : '11:00–13:00'
      lines.push(`**Morning main block ${morning} — ${primary}.** ${primaryWork.block} The outcome to aim for is ${primaryWork.outcome}. ${['Keep the phone away except for tools the work needs.', 'If you get stuck, write the exact blocker down and do the next part you can.', 'No project-switching inside this block.', 'Start with the hardest part while energy is fresh.'][index % 4]}`)
      lines.push('')
      lines.push(`**Midday second block ${midday} — ${secondary}.** ${secondaryWork.block} Stop when you have ${secondaryWork.outcome}. ${['Eat and rest your eyes before this block.', 'Move your body between blocks.', 'Keep this block shorter than the morning one.', 'Stop on time even if it is going well.'][index % 4]}`)
      lines.push('')
      lines.push(`**Afternoon (30–45 min).** Batched replies, errands and minor fixes for ${primary} and ${secondary}; anything bigger gets a named slot tomorrow.`)
      lines.push('')
    }
    lines.push(`**Evening close (15 minutes).** Review ${day.weekday} ${day.shortLabel}: ${EVENING_CLOSE[index % EVENING_CLOSE.length]}. ${[`If ${primary} slipped, the next working morning returns to it first.`, 'End at a sane time — sleep is part of the plan.', 'Leave tomorrow\u2019s first task visible before you stop.', 'No new work after this review; rest is the next task.'][index % 4]}`)
    lines.push('')
  })

  lines.push('## If the week goes off track')
  lines.push('')
  lines.push(`Return to ${effectiveAnchors[0]} first, shrink the next step until it fits one sitting, finish and check it, then move to ${effectiveAnchors[1] || 'the next priority'}. If a whole day is lost, protect the following morning and postpone the lowest-value item — a week is recovered by the next right block, not by working through the night.`)
  lines.push('')
  lines.push('## End-of-week checkpoint')
  lines.push('')
  lines.push(`By the last evening of this plan you should be able to point to concrete proof for each anchor: ${effectiveAnchors.map((anchor) => anchorWork(anchor).outcome).join('; ')}. Write three lines: what moved, what did not and why, and next week's first priority.`)

  let reply = lines.join('\n')
  // Long-plan guarantee: expand with concrete operating detail until the
  // requested length is genuinely met, never pad with repeated filler.
  const expansions = [
    `\n\n## Daily rhythm in detail\n\nWake at a consistent time and give the first hour a calm order: prayer and gratitude, water and light movement, then a two-minute look at today’s main outcome before opening messages. The first work block belongs to ${effectiveAnchors[0]}. After it, take a real break away from the screen. The second block belongs to ${effectiveAnchors[1] || effectiveAnchors[0]}, followed by food and rest. Use the late afternoon for smaller tasks, replies and preparation, because judgement is usually weaker then and small tasks fit that energy better. In the evening, close open loops, prepare tomorrow, and stop work early enough that sleep can do its own repair work.`,
    `\n\n## How to judge each day\n\nA good day is not a day where everything on a long list was touched. A good day is a day where the main outcome moved in a way another person could see: questions marked, a prayer prepared and checked, a feature tested, a page improved, a message answered with a clear next step. If you cannot point to proof, the block was probably spent switching, worrying or polishing. Tomorrow, make the outcome smaller and more visible. Keep a simple score for the day out of ten, based on proof rather than feelings, and let the weekly pattern show you which hours and habits truly produce results.`,
    `\n\n## Protecting energy and attention\n\nAttention is the real budget of the week. Every open tab, unfinished argument and vague intention spends some of it. Close what is not in use, write worries onto paper instead of carrying them into study or production blocks, and batch small decisions into one short period. When tiredness rises, shorten the block rather than lowering the standard: twenty honest minutes with full attention beat two distracted hours. Rest is scheduled with the same seriousness as work, because the person doing next week’s work is built by this week’s sleep, food, prayer and recovery.`,
    `\n\n## Weekly preparation checklist\n\nBefore the first day begins, confirm the materials for ${effectiveAnchors.join(', ')} are ready: notes and past questions where study is involved, scripts, captions and sound checks where prayer or video is involved, and the exact next task written down where project work is involved. Charge devices, clear the desk, prepare clothes and food where possible, and decide the wake time for the week. These small preparations look ordinary, but they remove the morning negotiations that quietly steal the first and best block of the day.`,
  ]
  let expansionIndex = 0
  while (countWords(reply) < intent.targetWords && expansionIndex < expansions.length) {
    reply += expansions[expansionIndex]
    expansionIndex += 1
  }
  return reply
}
