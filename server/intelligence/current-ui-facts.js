// Current app/UI fact fountain.
//
// App interfaces change. A model may explain a stable concept
// (mute vs archive) directly, but specific current options,
// durations, limits, labels, availability, or exact steps must be
// verified on the app's official help/docs. If that verification
// cannot be done, Biz must say so instead of inventing UI choices.

const APPS = [
  ['WhatsApp', /\bwhats\s?app\b/i, 'faq.whatsapp.com'],
  ['Instagram', /\binstagram\b/i, 'help.instagram.com'],
  ['Messenger', /\bmessenger\b/i, 'facebook.com'],
  ['Facebook', /\bfacebook\b/i, 'facebook.com'],
  ['TikTok', /\btik\s?tok\b/i, 'support.tiktok.com'],
  ['YouTube', /\byou\s?tube\b/i, 'support.google.com'],
  ['Gmail', /\bgmail\b/i, 'support.google.com'],
  ['Google Drive', /\bgoogle\s+drive\b/i, 'support.google.com'],
  ['Google Photos', /\bgoogle\s+photos\b/i, 'support.google.com'],
  ['Telegram', /\btelegram\b/i, 'telegram.org'],
  ['X', /\b(?:twitter|x\s+app)\b/i, 'help.x.com'],
  ['Snapchat', /\bsnapchat\b/i, 'help.snapchat.com'],
  ['LinkedIn', /\blinkedin\b/i, 'linkedin.com'],
  ['Spotify', /\bspotify\b/i, 'support.spotify.com'],
  ['Netflix', /\bnetflix\b/i, 'help.netflix.com'],
  ['Apple', /\bapple\b/i, 'support.apple.com'],
  ['Microsoft', /\bmicrosoft\b/i, 'support.microsoft.com'],
  ['ChatGPT', /\bchatgpt\b/i, 'help.openai.com'],
  ['Claude', /\bclaude\b/i, 'support.claude.com'],
  ['Canva', /\bcanva\b/i, 'canva.com'],
  ['Notion', /\bnotion\b/i, 'notion.com'],
  ['Discord', /\bdiscord\b/i, 'support.discord.com'],
  ['Reddit', /\breddit\b/i, 'support.reddithelp.com'],
  ['Pinterest', /\bpinterest\b/i, 'help.pinterest.com'],
  ['Zoom', /\bzoom\b/i, 'support.zoom.com'],
  ['Slack', /\bslack\b/i, 'slack.com'],
]

// Platforms describe where an app is used; they are modifiers, not
// the app whose official help owns the answer. They only become the
// subject when no actual app/product is named or inherited.
const PLATFORMS = [
  ['Android', /\bandroid\b/i, 'support.google.com'],
  ['iPhone', /\biphone\b/i, 'support.apple.com'],
  ['iPad', /\bipad\b/i, 'support.apple.com'],
  ['macOS', /\bmacos\b/i, 'support.apple.com'],
  ['Windows', /\bwindows\b/i, 'support.microsoft.com'],
  ['web', /\b(?:web|browser)\s+(?:version|app)\b/i, null],
  ['desktop', /\bdesktop\b/i, null],
]

const DETAIL = /\b(?:durations?|options?|choices?|lengths?|how\s+long|for\s+how\s+long|time\s+limits?|limits?|maximum|minimum|max|min|how\s+many\b[^?]{0,80}\b(?:can|allowed|add|create|have|send|upload|invite|join)|exact\s+(?:steps?|menu|setting|button|label|name|wording)|where\s+exactly|what\s+(?:settings?|options?|choices?|durations?|limits?)\b|which\s+(?:options?|choices?|durations?|settings?)\b|current(?:ly)?\s+(?:steps?|menu|setting|options?|feature|version)|latest\s+(?:steps?|menu|setting|options?|feature|version)|new\s+(?:feature|setting|option|menu)|still\s+(?:have|support|allow|available)|feature\s+available|setting\s+available|option\s+available|does\b[^?]{0,80}\b(?:have|support|allow)\b|can\s+i\s+(?:still\s+)?(?:mute|hide|turn|set|change|use|enable|disable)\b[^?]{0,80}\b(?:forever|always|permanently|for\s+\d+|without)\b)\b/i
const FEATURE = /\b(?:mute|unmute|archive|block|notifications?|privacy|last\s+seen|online\s+status|read\s+receipts?|blue\s+ticks?|disappearing|vanish|status|stories|story|reels?|close\s+friends|followers?|following|group|channel|community|broadcast|lists?|settings?|menu|button|toggle|profile|account|login|sign[-\s]?in|password|two[-\s]?step|verification|download|upload|file\s+size|video\s+length|message|chat|call|screen\s+share|recording|transcription|translation|search|filter|sort|dark\s+mode|theme|font|language|storage|backup|restore|delete|edit|pin|star|react|poll|quiz|live|stream|subscription|premium|free\s+plan)\b/i
const ADVICE_OR_CONCEPT = /^(?:should\s+i\b|what\s+is\s+the\s+difference\b|difference\s+between\b|which\s+is\s+better\b|why\s+(?:should|do|does)\b)/i
const LESSON_OR_CODE = /\b(?:jamb|waec|lesson|teach\s+me|principle|formula|equation|javascript|python|array\.prototype|mdn)\b/i

function findKnownApp(text) {
  const found = APPS.find(([, pattern]) => pattern.test(text))
  return found ? { name: found[0], domain: found[2], known: true, platform: false } : null
}

function findPlatforms(text) {
  return PLATFORMS
    .filter(([, pattern]) => pattern.test(text))
    .map(([name, , domain]) => ({ name, domain, known: Boolean(domain), platform: true }))
}

function findApp(text, { allowPlatform = true } = {}) {
  const known = findKnownApp(text)
  if (known) return known
  const generic = /\b(?:in|on|for|using)\s+(?:the\s+)?([A-Z][A-Za-z0-9&.'-]{1,30}(?:\s+[A-Z][A-Za-z0-9&.'-]{1,30}){0,2})\s+app\b/.exec(text)
    || /\b([A-Z][A-Za-z0-9&.'-]{1,30}(?:\s+[A-Z][A-Za-z0-9&.'-]{1,30}){0,2})\s+app\b/.exec(text)
  if (generic && !/^(?:The|This|That|My|Your|Android|iPhone|iPad|Windows|macOS)$/i.test(generic[1])) {
    return { name: generic[1].trim(), domain: null, known: false, platform: false }
  }
  return allowPlatform ? findPlatforms(text)[0] || null : null
}
function cleanQuery(value) {
  return String(value || '')
    .replace(/\b(?:please|abeg|bro|biz)\b/gi, ' ')
    .replace(/^(?:research|search|find|look\s+up|check|verify|compare)\b\s*/i, '')
    .replace(/[?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220)
}

export function detectCurrentUiFact(message, { history = [] } = {}) {
  const text = String(message || '').trim()
  if (!text || LESSON_OR_CODE.test(text) || ADVICE_OR_CONCEPT.test(text)) return null
  // A creator/channel's latest videos/uploads are live channel
  // content, not a YouTube UI/help fact, even when YouTube is named.
  if (/\b(?:latest|newest|most\s+recent)\s+(?:videos?|uploads?|video\s+titles?|titles?)\b/i.test(text) &&
      !/\b(?:options?|settings?|features?|menu|steps?|limits?|durations?)\b/i.test(text)) return null
  if (!DETAIL.test(text)) return null

  // The named/inherited app owns the official domain. Android,
  // iPhone, Windows etc. only qualify that app's UI; they must never
  // replace WhatsApp/Telegram/Spotify/etc. as the help subject.
  let app = findApp(text, { allowPlatform: false })
  let context = ''
  const recent = Array.isArray(history) && history.length
    ? history.slice(-4).map((item) => String(item?.content || '')).join(' ')
    : ''
  if (!app && recent) {
    app = findApp(recent, { allowPlatform: false })
    if (app && FEATURE.test(recent)) context = recent
    else app = null
  }
  if (!app) app = findApp(text) || (recent ? findApp(recent) : null)
  if (!app) return null
  if (!FEATURE.test(text) && !FEATURE.test(context)) return null

  const platforms = [...new Map(
    [...findPlatforms(text), ...findPlatforms(context)]
      .filter((platform) => platform.name !== app.name)
      .map((platform) => [platform.name, platform]),
  ).values()].map((platform) => platform.name)
  const featureContext = context
    ? cleanQuery(context).slice(-180)
    : ''
  const query = cleanQuery([
    app.name,
    featureContext && !new RegExp(`\\b${app.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)
      ? featureContext
      : '',
    cleanQuery(text),
    platforms.length ? `for ${platforms.join(' and ')}` : '',
    'official help',
  ].filter(Boolean).join(' '))
  return {
    app: app.name,
    domain: app.domain,
    knownOfficialDomain: app.known,
    platforms,
    query,
    question: text.slice(0, 300),
    reason: 'current_ui_fact_official_verification',
  }
}

export function currentUiFactBrowserIntent(message, { history = [] } = {}) {
  const fact = detectCurrentUiFact(message, { history })
  if (!fact) return null
  const searchQuery = fact.domain ? `site:${fact.domain} ${fact.query}` : `${fact.query} official help center`
  const platformText = fact.platforms?.length ? ` Platform modifier: ${fact.platforms.join(' and ')}; this does not change the official source, which remains ${fact.app} help${fact.domain ? ` (${fact.domain})` : ''}. Report platform differences only if the official ${fact.app} page shows them; if it gives one generic answer, say so instead of claiming separate platform answers.` : ''
  const goal = `Open the official ${fact.app} help result and verify this current UI fact: "${fact.question}".${platformText} Report exact options, durations, limits, labels, availability and steps only as shown on the official page, note Android/iPhone/web differences if shown, and give the official URL. Ignore unofficial results. If the official page does not show the answer, say it could not be verified and do not list guessed options. Read only.`
  return {
    action: 'task',
    topic: `${fact.app} official help`,
    url: `https://www.bing.com/search?q=${encodeURIComponent(searchQuery)}`,
    goal: goal.slice(0, 500),
    steps: [{
      topic: `${fact.app} official help`,
      url: `https://www.bing.com/search?q=${encodeURIComponent(searchQuery)}`,
      goal: goal.slice(0, 900),
      currentUiFact: fact,
    }],
    currentUiFact: fact,
  }
}
