const ANIME_COPY = [
  'Anime is a storytelling medium that brings together animation, memorable characters, and imaginative worlds. Its range is part of its appeal: it can make room for humor, ambition, friendship, grief, and big questions about who we want to become.',
  'People connect with anime because a strong story can make an unfamiliar world feel personal. Distinctive art catches the eye, but character growth and emotional stakes are what keep audiences invested and talking long after an episode ends.',
  'There is a useful lesson here for creators and teams: presentation earns attention, while meaning earns commitment. Give people a clear point of view, make the experience memorable, and respect the audience enough to let the story develop.',
  'That principle applies well beyond entertainment. Whether we are building a product, teaching an idea, or sharing our work, thoughtful storytelling helps people understand why it matters and gives them a reason to return.',
  'What is one anime story that changed how you think about creativity or persistence?',
]

const CODING_COPY = [
  'Coding is the practice of turning a problem into instructions a computer can run. Writing code starts with breaking a goal into small steps, choosing data, and deciding what the program should do when input changes.',
  'A small app is a useful place to learn coding: build a form, save a record, and show a useful result. While building, developers test one change at a time so failures are easier to trace.',
  'Debugging is part of the work, not a detour. Read the error, reproduce the bug, inspect values, and change one thing before rerunning tests. That habit makes code clearer and helps teams solve problems instead of guessing.',
  'Good coding also includes review, documentation, and shipping. A working feature is more valuable when another person can understand it, maintain it, and trust its behavior. Learning coding through small projects builds confidence faster than waiting for perfect mastery.',
  'What is one small thing you have built, debugged, or shipped that taught you something?',
]

const JESUS_COPY = [
  'For many people, Jesus is more than a historical or cultural subject; his life and teachings are central to faith and a source of hope. The stories about Jesus invite reflection on compassion, forgiveness, humility, and how we treat people who are often overlooked.',
  'A lesson people draw from Jesus is that love is shown through action: listening carefully, serving others, and choosing patience when it would be easier to dismiss someone. Those values can shape everyday decisions at home, in a community, and at work.',
  'People approach Jesus from different backgrounds, so thoughtful conversation starts with respect. We can share what the teachings of Jesus mean to us while making room to hear how others understand faith, the Bible, and a life of service.',
  'For leaders and teams, that example is a reminder that integrity is visible in how we care for people, especially when there is nothing to gain from doing so.',
  'What teaching or story about Jesus has shaped the way you live or lead?',
]

const DRAFT_ANGLES = [
  {
    opening: (subject) => `Why does ${subject} keep drawing people in?`,
    insight: 'The strongest stories make an idea feel personal before they try to make it impressive.',
    question: 'What is one example of it that stayed with you?',
  },
  {
    opening: (subject) => `There is more to ${subject} than a passing trend.`,
    insight: 'A memorable experience gives people a reason to return, not just a reason to click once.',
    question: 'What keeps you interested in it over time?',
  },
  {
    opening: (subject) => `A useful conversation about ${subject} starts with the people it brings together.`,
    insight: 'Different perspectives make a shared subject richer and often reveal details we would otherwise miss.',
    question: 'What perspective has changed how you see it?',
  },
  {
    opening: (subject) => `The craft behind ${subject} is worth a closer look.`,
    insight: 'Careful choices in structure, timing, and presentation can make complex ideas easier to feel and understand.',
    question: 'Which craft choice do you appreciate most?',
  },
  {
    opening: (subject) => `${subject} is a reminder that imagination can be practical.`,
    insight: 'Creative work helps us test possibilities, learn from change, and make room for solutions that were not obvious at first.',
    question: 'Where have you seen imagination make a practical difference?',
  },
  {
    opening: (subject) => `One lesson ${subject} offers creators is the value of patience.`,
    insight: 'Trust grows when people can see thoughtful progress rather than a rushed attempt to win attention.',
    question: 'What has taught you to stay patient with your own work?',
  },
  {
    opening: (subject) => `The lasting value of ${subject} comes from more than its first impression.`,
    insight: 'A clear point of view, developed with care, can turn an interesting idea into something people remember and share.',
    question: 'What makes an idea memorable for you?',
  },
]

export function isCompleteLinkedInDraft(text, topic, { minWords = 110, maxWords = 280 } = {}) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  const paragraphs = trimmed.split(/\n\s*\n/)
  // Single-block drafts (weak lanes often skip blank lines) have no
  // separate hook paragraph; the whole text is the body, otherwise
  // on-topic checks see an empty body and reject every such draft.
  const body = (paragraphs.length > 1 ? paragraphs.slice(1).join(' ') : trimmed)
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
  const words = trimmed.replace(/#[\p{L}\p{N}_]+/gu, ' ').match(/\b[\w'-]+\b/g) || []
  return words.length >= minWords &&
    words.length <= maxWords &&
    trimmed.toLowerCase() !== String(topic || '').trim().toLowerCase() &&
    !hasInternalLinkedInDraftLeak(trimmed) &&
    !/\bthis(?:\s+broad)?\s+subject\b/i.test(body) &&
    isOnTopic(body, topic)
}

export function hasInternalLinkedInDraftLeak(text) {
  if (typeof text !== 'string') return true
  return /\bcurrent\s+user\s+request\b|\bobjectivespec\b|\bvalidated\b|\{\s*["']?goal["']?\s*:|\bsubmit\s+the\s+linkedin\b|\btool\s+(?:catalog|context|input|output|call|list|ids?)\b|\bavailable\s+tools?\b|\bsystem\s+prompt\b|\bplanner\b|#current\b/i
    .test(text)
}

const UNUSABLE_TOPIC = /^(?:me|us|one|two|three|seven|thirty|day|days|week|weeks|month|months|post|posts|linkedin|idea|thing|stuff|something|anything)(?:\s+(?:me|us|one|two|three|seven|thirty|day|days|week|weeks|month|months|post|posts|linkedin))*$/i

export function isUsableDraftTopic(topic) {
  const subject = String(topic || '').trim().replace(/\s+/g, ' ')
  return subject.length >= 3 && !UNUSABLE_TOPIC.test(subject)
}

export function createLinkedInDraft(topic, variation = 0) {
  if (!isUsableDraftTopic(topic)) {
    // Foundation rule: never template-fill a nonsense topic. Callers must
    // clarify the topic or report generation unavailable instead.
    throw new Error('A real LinkedIn topic is required; refusing to template-fill an unusable topic.')
  }
  const subject = String(topic || 'the idea you shared')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .slice(0, 120) || 'the idea you shared'
  const animeTopic = /\banime\b/i.test(subject)
  const variationIndex = Math.abs(Math.trunc(variation) || 0)
  const angle = DRAFT_ANGLES[variationIndex % DRAFT_ANGLES.length]
  // Rotate the insight/question independently of the opening so a series of
  // up to 49 fallback drafts (e.g. a 30-day plan) stays distinct instead of
  // repeating every 7 drafts.
  const rotation = Math.floor(variationIndex / DRAFT_ANGLES.length) % DRAFT_ANGLES.length
  const insightAngle = DRAFT_ANGLES[(variationIndex + rotation) % DRAFT_ANGLES.length]
  const opening = angle.opening(subject)
  const jesusTopic = /\bjesus\b/i.test(subject)
  const codingTopic = /\bcoding\b/i.test(subject)
  const body = animeTopic
    ? ANIME_COPY
    : jesusTopic
      ? JESUS_COPY
      : codingTopic
        ? CODING_COPY
        : [
            `${subject} is easier to understand when we look at the people it affects and the choices it asks us to make. Concrete examples show how ${subject} works in daily life, beyond a headline or a passing trend.`,
            `A practical way to explore ${subject} is to start with one real question, gather useful evidence, and test an idea on a manageable scale. That process makes ${subject} less abstract and helps people learn from results rather than guess.`,
            `The value of ${subject} becomes clearer when we explain what changed, what did not work, and what we learned. Teams can use those details to make better decisions and build on progress instead of repeating avoidable mistakes.`,
            `Taking time to understand ${subject} can lead to more thoughtful work and a stronger conversation.`,
            `What is one example of ${subject} that changed how you think or work?`,
          ]
  const hashtags = jesusTopic
    ? '#Jesus #Faith #Hope'
    : animeTopic
      ? '#Anime #Storytelling #Creativity'
      : `#${toHashtag(subject)} #Creativity #Learning`
  return [
    opening,
    ...body,
    insightAngle.insight,
    insightAngle.question,
    hashtags,
  ].join('\n\n')
}

function isOnTopic(body, topic) {
  const normalizedTopic = String(topic || '').trim()
  if (!normalizedTopic) return true
  const normalizedBody = body.toLowerCase()
  if (/\bjesus\b/i.test(normalizedTopic)) {
    return (normalizedBody.match(/\bjesus\b/g) || []).length >= 3 &&
      /\b(?:faith|bible|compassion|forgiveness)\b/i.test(body)
  }
  if (/\banime\b/i.test(normalizedTopic)) {
    return (normalizedBody.match(/\banime\b/g) || []).length >= 3 &&
      /\b(?:storytelling|characters|lessons?)\b/i.test(body)
  }
  if (/\b(?:coding|programming|software|developer)\b/i.test(normalizedTopic)) {
    // Semantic, not exact-word: a good post about mastering coding
    // faster says code/programming/projects/practice, not necessarily
    // coding x3 + building + debugging (owner live failure 2026-12-16:
    // 8 usable drafts rejected, mislabelled provider failure).
    const mentions = (normalizedBody.match(/\b(?:coding|code|programming|programmer|developer|software)\b/g) || []).length
    return mentions >= 3 &&
      /\b(?:building|build|projects?|debugging|debug|practice|practising|practicing|learning|master(?:y|ing)?|faster|skills?)\b/i.test(body)
  }
  const topicWords = normalizedTopic.toLowerCase().match(/[a-z0-9]+/g) || []
  const ignored = new Set(['about', 'and', 'for', 'from', 'into', 'that', 'the', 'this', 'with'])
  const meaningfulWords = topicWords.filter((word) => word.length > 2 && !ignored.has(word))
  if (!meaningfulWords.length) return true
  return meaningfulWords.some((word) =>
    (normalizedBody.match(new RegExp(`\\b${escapeRegExp(word)}\\b`, 'g')) || []).length >= 2)
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function toHashtag(value) {
  const word = String(value).match(/[a-z0-9]{3,}/i)?.[0] || 'Ideas'
  if (word.toLowerCase() === 'current') return 'Ideas'
  return `${word[0].toUpperCase()}${word.slice(1)}`
}

// ---------------------------------------------------------------------------
// Pre-approval quality gate (smart-conversation fountain).
//
// Nothing reaches Approvals unless it is publishable copy: a clarification
// question echoed back, a bare topic phrase, a planner placeholder, or
// short nonsense is rejected here regardless of which flow produced it
// (writer, planner, skill, or fallback). Explicit exact text supplied by
// the user is preserved, but even exact text may not be a question echo or
// internal leakage.
// ---------------------------------------------------------------------------

const QUESTION_ECHO = /^(?:\d{1,2}[.)]\s*)?(?:what|which)\s+(?:text|topic|subject)\b[^?\n]*\?\s*:|^(?:what|which)\s+(?:text|topic|subject)\s+should\b|^\d{1,2}[.)]\s*[^?\n]+\?\s*:\s*\S/i
const PLACEHOLDER_DRAFT = /^(?:draft(?:\s+\d+)?\s+about\b|post\s+about\b|topic\s*:|user clarification\s*:)/i

export function hasLinkedInDraftEcho(text) {
  if (typeof text !== 'string') return true
  const trimmed = text.trim()
  if (!trimmed) return true
  if (hasInternalLinkedInDraftLeak(trimmed)) return true
  if (QUESTION_ECHO.test(trimmed)) return true
  if (PLACEHOLDER_DRAFT.test(trimmed) && wordCount(trimmed) <= 12) return true
  return false
}

function wordCount(text) {
  return String(text || '').match(/\b[\w'-]+\b/g)?.length || 0
}

function normalizeForEcho(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^(?:about|on|the topic of)\s+/, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function assessLinkedInDraftQuality(text, {
  topic = null,
  exact = false,
  revision = null,
  sourceText = null,
} = {}) {
  const reasons = []
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (!trimmed) reasons.push('empty')
  if (trimmed && hasLinkedInDraftEcho(trimmed)) reasons.push('question_or_placeholder_echo')
  const words = wordCount(trimmed)
  const normalized = normalizeForEcho(trimmed)
  const normalizedTopic = normalizeForEcho(topic)
  if (normalizedTopic && normalized === normalizedTopic) reasons.push('topic_echo')
  if (/^about\s+\S+(?:\s+\S+){0,3}$/i.test(trimmed)) reasons.push('topic_echo')
  if (exact) {
    // User-supplied exact copy may be short ("Hello world") but may not be
    // a single word, a topic phrase, or an echo (checked above).
    if (words < 2) reasons.push('short_nonsense')
  } else if (revision === 'shorter') {
    if (words < 50) reasons.push('short_nonsense')
    const sourceWords = wordCount(sourceText)
    if (sourceWords > 60 && words >= sourceWords) reasons.push('not_shorter_than_source')
    if (topic && !isCompleteLinkedInDraft(trimmed, topic, { minWords: 50, maxWords: 280 })) {
      reasons.push('incomplete_draft')
    }
  } else {
    if (words < 110) reasons.push('short_nonsense')
    if (topic && !isCompleteLinkedInDraft(trimmed, topic)) reasons.push('incomplete_draft')
  }
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] }
}
