const ANIME_COPY = [
  'Anime is a storytelling medium that brings together animation, memorable characters, and imaginative worlds. Its range is part of its appeal: it can make room for humor, ambition, friendship, grief, and big questions about who we want to become.',
  'People connect with anime because a strong story can make an unfamiliar world feel personal. Distinctive art catches the eye, but character growth and emotional stakes are what keep audiences invested and talking long after an episode ends.',
  'There is a useful lesson here for creators and teams: presentation earns attention, while meaning earns commitment. Give people a clear point of view, make the experience memorable, and respect the audience enough to let the story develop.',
  'That principle applies well beyond entertainment. Whether we are building a product, teaching an idea, or sharing our work, thoughtful storytelling helps people understand why it matters and gives them a reason to return.',
  'What is one anime story that changed how you think about creativity or persistence?',
]

const GENERAL_COPY = [
  'The best conversations about this subject begin with the people it affects and the ideas it helps us understand. That human connection is often more memorable than a polished headline or a passing trend.',
  'For creators and teams, there is a practical lesson: a strong first impression earns attention, while useful substance gives people a reason to stay. Clear examples, careful listening, and a distinct point of view turn a broad subject into something people can discuss and apply.',
  'The same principle matters at work. When we explain why an idea matters, connect it to real experience, and make the next step clear, more people can take part in the conversation. Thoughtful communication is not about having the loudest answer; it is about helping others see what is worth considering.',
  'That is why this subject deserves more than a quick reaction. It can prompt us to learn, question assumptions, and notice perspectives we might otherwise miss.',
  'What has this subject helped you understand, and what would you add to the conversation?',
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

export function isCompleteLinkedInDraft(text, topic) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  const body = trimmed.replace(/#[\p{L}\p{N}_]+/gu, ' ')
  const words = body.match(/\b[\w'-]+\b/g) || []
  return words.length >= 150 &&
    words.length <= 250 &&
    trimmed.toLowerCase() !== String(topic || '').trim().toLowerCase() &&
    !hasInternalLinkedInDraftLeak(trimmed) &&
    isOnTopic(body, topic)
}

export function hasInternalLinkedInDraftLeak(text) {
  if (typeof text !== 'string') return true
  return /\bcurrent\s+user\s+request\b|\bobjectivespec\b|\bvalidated\b|\{\s*["']?goal["']?\s*:|\bsubmit\s+the\s+linkedin\b|\btool\s+(?:catalog|context|input|output|call|list|ids?)\b|\bavailable\s+tools?\b|\bsystem\s+prompt\b|\bplanner\b|#current\b/i
    .test(text)
}

export function createLinkedInDraft(topic, variation = 0) {
  const subject = String(topic || 'the idea you shared')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .slice(0, 120) || 'the idea you shared'
  const animeTopic = /\banime\b/i.test(subject)
  const angle = DRAFT_ANGLES[Math.abs(variation) % DRAFT_ANGLES.length]
  const opening = angle.opening(subject)
  const jesusTopic = /\bjesus\b/i.test(subject)
  const body = animeTopic ? ANIME_COPY : jesusTopic ? JESUS_COPY : GENERAL_COPY
  const hashtags = jesusTopic
    ? '#Jesus #Faith #Hope'
    : animeTopic
      ? '#Anime #Storytelling #Creativity'
      : `#${toHashtag(subject)} #Creativity #Learning`
  return [
    opening,
    ...body,
    angle.insight,
    angle.question,
    hashtags,
  ].join('\n\n')
}

function isOnTopic(body, topic) {
  const normalizedTopic = String(topic || '').trim()
  if (!normalizedTopic) return true
  if (/\bjesus\b/i.test(normalizedTopic)) {
    return (body.match(/\bjesus\b/gi) || []).length >= 2
  }
  const topicWords = normalizedTopic.toLowerCase().match(/[a-z0-9]+/g) || []
  const ignored = new Set(['about', 'and', 'for', 'from', 'into', 'that', 'the', 'this', 'with'])
  const meaningfulWords = topicWords.filter((word) => word.length > 2 && !ignored.has(word))
  if (!meaningfulWords.length) return true
  const normalizedBody = body.toLowerCase()
  if (/\banime\b/i.test(normalizedTopic)) return (normalizedBody.match(/\banime\b/g) || []).length >= 2
  return meaningfulWords.some((word) => normalizedBody.includes(word))
}

function toHashtag(value) {
  const word = String(value).match(/[a-z0-9]{3,}/i)?.[0] || 'Ideas'
  if (word.toLowerCase() === 'current') return 'Ideas'
  return `${word[0].toUpperCase()}${word.slice(1)}`
}
