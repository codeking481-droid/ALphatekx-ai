const ANIME_COPY = [
  'Anime is a storytelling medium that brings together animation, memorable characters, and imaginative worlds. Its range is part of its appeal: it can make room for humor, ambition, friendship, grief, and big questions about who we want to become.',
  'People connect with anime because a strong story can make an unfamiliar world feel personal. Distinctive art catches the eye, but character growth and emotional stakes are what keep audiences invested and talking long after an episode ends.',
  'There is a useful lesson here for creators and teams: presentation earns attention, while meaning earns commitment. Give people a clear point of view, make the experience memorable, and respect the audience enough to let the story develop.',
  'That principle applies well beyond entertainment. Whether we are building a product, teaching an idea, or sharing our work, thoughtful storytelling helps people understand why it matters and gives them a reason to return.',
  'What is one anime story that changed how you think about creativity or persistence?',
]

const GENERAL_COPY = [
  'People are drawn to it because it creates an experience they can recognize, discuss, and share. The details matter, but the lasting value comes from the ideas and emotions underneath them.',
  'For creators, there is a practical lesson: a strong first impression earns attention, while a clear point of view gives people a reason to stay. Useful work combines craft with meaning rather than relying on polish alone.',
  'The same principle applies at work. When we explain why something matters, connect it to real people, and make the next step clear, good ideas are easier to understand and act on.',
  'What has it taught you about creativity, learning, or the way people connect?',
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
  const words = trimmed.match(/\b[\w'-]+\b/g) || []
  return words.length >= 80 && trimmed.toLowerCase() !== String(topic || '').trim().toLowerCase()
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
  const body = animeTopic ? ANIME_COPY : GENERAL_COPY
  const hashtag = subject.toLowerCase().match(/[a-z0-9]{3,}/g)?.[0] || 'Ideas'
  return [
    opening,
    ...body,
    angle.insight,
    angle.question,
    `#${hashtag} #Creativity #Learning`,
  ].join('\n\n')
}
