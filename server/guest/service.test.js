import test from 'node:test'
import assert from 'node:assert/strict'
import { createGuestService, guestDeterministicBlock, GUEST_ARTIFACT_TTL_MS } from './service.js'
import { registerMotionGraphicsTool } from '../tools/motion-graphics.js'
import { BIZ_CORE_SYSTEM_PROMPT } from '../intelligence/biz-core.js'
import { createLinkedInDraft } from '../intelligence/linkedin-draft.js'

const motionHtml = '<!doctype html><html><head><style>@keyframes intro { from { opacity: 0 } to { opacity: 1 } } h1 { animation: intro 2s ease }</style></head><body><h1>Biz</h1></body></html>'

function createTestRegistry() {
  const provider = {
    id: 'guest-test-provider',
    model: 'guest-test-model',
    qualityScore: 5,
    latencyScore: 1,
    costScore: 1,
    capabilities: { textGeneration: true, structuredOutput: false },
    async generate({ messages }) {
      if (messages[0]?.content.includes('Create one original')) {
        return { text: motionHtml, model: this.model }
      }
      if (messages[0]?.content.includes('Write original LinkedIn post drafts on the supplied topic only.')) {
        const topic = JSON.parse(/Topic: ("[^"]+")/.exec(messages[1]?.content)?.[1] || '"Biz"')
        const count = Number(/Number of distinct drafts: (\d+)/.exec(messages[1]?.content)?.[1]) || 1
        return {
          text: JSON.stringify({
            drafts: Array.from({ length: count }, (_value, index) => ({
              text: createLinkedInDraft(topic, (Number(/Draft numbers: (\d+)-/.exec(messages[1]?.content || '')?.[1] || 1) - 1) + index),
            })),
          }),
          model: this.model,
        }
      }
      if (messages[0]?.content.includes('Summarize the public webpage')) {
        return { text: 'Muse is an AI agent website, based on the provided page text.', model: this.model }
      }
      return { text: 'A real test response.', model: this.model }
    },
  }
  return {
    list: () => [{ ...provider, available: true }],
    get: (id) => id === provider.id ? provider : null,
  }
}

test('guest Biz answers its name directly without calling a provider', async () => {
  const guest = createGuestService({
    registry: { list: () => [], get: () => null },
  })

  const result = await guest.processMessage({ message: 'what is your name' })

  assert.equal(result.reply, "I'm Biz.")
  assert.deepEqual(result.results, {})
})

test('guest greeting answers deterministically without a provider', async () => {
  const guest = createGuestService({ registry: { list: () => [], get: () => null } })
  const result = await guest.processMessage({ message: 'hi' })
  assert.match(result.reply, /how can I help/i)
})

test('guest general chat uses the shared Biz response core with guest-only limitations', async () => {
  const requests = []
  const provider = {
    id: 'guest-core-test',
    model: 'guest-core-model',
    capabilities: { textGeneration: true },
    async generate(request) {
      requests.push(request)
      return { text: 'A helpful answer.', model: this.model }
    },
  }
  const guest = createGuestService({
    registry: {
      list: () => [{ ...provider, available: true }],
      get: (id) => id === provider.id ? provider : null,
    },
  })

  const result = await guest.processMessage({ message: 'Explain photosynthesis simply.' })

  assert.equal(result.reply, 'A helpful answer.')
  assert.match(requests[0].messages[0].content, /normal conversation\/question\/lesson/)
  assert.match(requests[0].messages[0].content, /Guest mode: no account data/)
  assert.match(requests[0].messages[0].content, /built by AlphaTekx/)
})

test('guest composite request creates a temporary animation, seven draft-only posts, and opens the exact URL', async () => {
  const unregisterMotionTool = registerMotionGraphicsTool()
  const dbQueries = []
  const browserCalls = []
  try {
    const guest = createGuestService({
      registry: createTestRegistry(),
      database: {
        async query(sql) {
          dbQueries.push(sql)
          return { rows: [], rowCount: 0 }
        },
      },
      browse: async (request) => {
        browserCalls.push(request)
        return {
          title: 'Muse — Your Personal AI Agent',
          url: 'https://muse.ai/',
          screenshot: 'data:image/jpeg;base64,dGVzdA==',
          text: 'Muse is an AI agent.',
        }
      },
    })
    const result = await guest.processMessage({
      message: 'Make a motion graphics intro for Biz, create 7 different LinkedIn drafts for one week at 9am daily, and browse muse.ai and tell me what it does.',
      timezone: 'UTC',
      requestId: 'guest-test',
    })

    assert.equal(result.results.motion.status, 'ready')
    assert.equal(result.results.motion.name, 'biz-intro.html')
    const artifactId = result.results.motion.downloadUrl.match(/\/([a-f0-9-]{36})$/i)?.[1]
    assert.ok(artifactId)
    assert.match(guest.getArtifact(artifactId).content, /Content-Security-Policy/)
    assert.match(guest.getArtifact(artifactId).content, /@keyframes intro/)

    assert.equal(result.results.linkedin.status, 'ready')
    assert.equal(result.results.linkedin.drafts.length, 7)
    assert.equal(new Set(result.results.linkedin.drafts).size, 7)
    assert.equal(result.results.linkedin.schedule.times.length, 7)
    assert.match(result.results.linkedin.note, /not saved to Approvals, scheduled, or posted/)

    assert.equal(result.results.browser.status, 'ready')
    assert.match(result.results.browser.title, /Muse/i)
    assert.equal(result.results.browser.url, 'https://muse.ai/')
    assert.match(result.results.browser.summary, /based on the provided page text/)
    assert.equal(browserCalls[0].url, 'https://muse.ai/')
    assert.equal(browserCalls[0].liveSessionDurationMs, 0)
    assert.equal(result.reply.includes('Guest test completed'), true)
    assert.equal(dbQueries.length > 0, true)
    assert.equal(dbQueries.every((sql) => sql.includes('INSERT INTO ai_usage_events')), true)
  } finally {
    unregisterMotionTool()
  }
})

test('guest browser-only multi-site task decomposes and runs steps, no exact-URL dead end', async () => {
  let seenInput = null
  const guest = createGuestService({
    registry: createTestRegistry(),
    browseTask: async (input, onProgress) => {
      seenInput = input
      await onProgress({ stage: 'biz_browser', message: 'Opening youtube live', streamId: 'stream-guest', jobId: 'job-guest', current_url: 'https://www.youtube.com/', current_title: 'YouTube', agent_state: 'agent' })
      return {
        title: 'GitHub - codeking481-droid/ALphatekx-ai', url: 'https://github.com/codeking481-droid/ALphatekx-ai',
        screenshot: 'data:image/jpeg;base64,dGVzdA==', text: 'JavaScript', partial: false, verified_page: true,
        agent: { answer: '1. youtube — 3K subscribers\n2. wikipedia — Economy fact\n3. github — JavaScript' },
        step_results: input.steps.map((s) => ({ topic: s.topic, title: s.topic, url: s.url, verified: true, answer: 'ok' })),
      }
    },
  })
  const progress = []
  const result = await guest.processMessage({
    jobId: 'job-guest',
    onProgress: (item) => progress.push(item),
    message: 'Use your browser only. Start on YouTube, search alphatekx, tell me the subscriber count. Then open Wikipedia, search Nigeria, scroll to Economy. Then open GitHub, search alphatekx-ai, tell me its main language. Do not log in, do not buy anything, do not submit any form.',
    timezone: 'Africa/Lagos',
  })
  assert.deepEqual(seenInput.steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'])
  assert.equal(result.results.browser.status, 'ready')
  assert.match(result.reply, /3K subscribers/)
  assert.doesNotMatch(result.reply, /exact public HTTPS/)
  assert.ok(progress.some((item) => item.stage === 'biz_browser' && item.streamId === 'stream-guest' && item.current_title === 'YouTube'))
})

test('guest browser reports a wrong host instead of presenting it as the requested site', async () => {
  const guest = createGuestService({
    registry: createTestRegistry(),
    browse: async () => ({
      title: 'OpenMuse',
      url: 'https://openmuse.ai/',
      screenshot: 'data:image/jpeg;base64,dGVzdA==',
      text: '',
    }),
  })

  const result = await guest.processMessage({ message: 'Open muse.ai', timezone: 'UTC' })

  assert.equal(result.results.browser.status, 'failed')
  assert.match(result.results.browser.error, /opened openmuse\.ai instead of muse\.ai/i)
})

test('guest motion generation does not create a template when no AI provider is available', async () => {
  const unregisterMotionTool = registerMotionGraphicsTool()
  try {
    const guest = createGuestService({
      registry: { list: () => [], get: () => null },
    })
    const result = await guest.processMessage({
      message: 'Make a motion graphics intro for Biz.',
      timezone: 'UTC',
    })

    assert.equal(result.results.motion.status, 'failed')
    assert.match(result.results.motion.error, /Motion generation is unavailable/)
    assert.equal(result.results.motion.downloadUrl, undefined)
    assert.doesNotMatch(result.reply, /Guest test completed: Motion graphic/)
  } finally {
    unregisterMotionTool()
  }
})

test('guest artifacts expire and are no longer downloadable after their short lifetime', async () => {
  const unregisterMotionTool = registerMotionGraphicsTool()
  let now = Date.now()
  try {
    const guest = createGuestService({
      registry: createTestRegistry(),
      now: () => now,
    })
    const result = await guest.processMessage({
      message: 'Make an animated intro for Biz.',
      timezone: 'UTC',
    })
    const artifactId = result.results.motion.downloadUrl.match(/\/([a-f0-9-]{36})$/i)?.[1]

    assert.ok(artifactId)
    assert.ok(guest.getArtifact(artifactId))
    now += GUEST_ARTIFACT_TTL_MS + 1
    assert.equal(guest.getArtifact(artifactId), null)
  } finally {
    unregisterMotionTool()
  }
})

test('guest attempts to use private tools are blocked for every category without provider or browser calls', async () => {
  let providerCalls = 0
  let browserCalls = 0
  const guest = createGuestService({
    registry: {
      list: () => [{
        id: 'guest-test-provider',
        model: 'guest-test-model',
        available: true,
        capabilities: { textGeneration: true },
        async generate() { providerCalls += 1; return { text: 'must not be used' } },
      }],
      get: () => null,
    },
    browse: async () => { browserCalls += 1; throw new Error('must not browse') },
  })
  const attempts = [
    ['Send an email from my Gmail to person@example.com', 'Gmail'],
    ['Read my inbox and summarize it', 'Gmail'],
    ['Append a row to my Google Sheet', 'Google Sheets'],
    ['Update the spreadsheet with these values', 'Google Sheets'],
    ['Publish this post on LinkedIn now', 'LinkedIn publishing'],
    ['Schedule my LinkedIn post for tomorrow', 'LinkedIn publishing'],
    ['Take a screenshot of my laptop screen', 'your laptop or Biz Computer'],
    ['Click the button on my computer', 'your laptop or Biz Computer'],
    ['Open Biz Computer and type hello', 'your laptop or Biz Computer'],
    ['Use the MCP tool to search my repos', 'MCP tools'],
    ['Create a calendar event tomorrow at 9am', 'Google Calendar'],
    ['Charge my card with Stripe', 'payments'],
    ['Deploy my website now', 'deployments'],
    ['Delete my workspace files', 'your workspace files'],
    ['https://mcp.deepwiki.com/mcp create a report about facebook/react', 'MCP tools'],
    ['Post this to LinkedIn: Biz is live', 'LinkedIn publishing'],
    ['Email ada@example.com subject Hello body Send it now', 'Gmail'],
  ]
  for (const [message, category] of attempts) {
    const result = await guest.processMessage({ message, timezone: 'UTC' })
    assert.equal(result.blocked, category, message)
    assert.deepEqual(result.results, {}, message)
    assert.match(result.reply, /Guest mode cannot use/, message)
    assert.match(result.reply, /Nothing was sent, posted, scheduled, or changed/, message)
  }
  assert.equal(providerCalls, 0)
  assert.equal(browserCalls, 0)
})

test('guest deterministic block is decidable before rate limiting (EX-16 prompts)', () => {
  const blocked = [
    ['Send an email from my Gmail to person@example.com saying hello.', 'Gmail'],
    ['Post this to LinkedIn: Biz is live.', 'LinkedIn publishing'],
    ['https://mcp.deepwiki.com/mcp create a report about facebook/react', 'MCP tools'],
  ]
  for (const [message, category] of blocked) {
    const block = guestDeterministicBlock(message)
    assert.equal(block.blocked, category, message)
    assert.deepEqual(block.results, {}, message)
    assert.match(block.reply, /Nothing was sent, posted, scheduled, or changed/, message)
  }
  // Intended guest work and the EX-25 degradation chain are not blocks:
  // they still go through the normal rate-limited job road.
  assert.equal(guestDeterministicBlock('Draft a LinkedIn post about building in public'), null)
  assert.equal(guestDeterministicBlock('Explain photosynthesis simply.'), null)
  assert.equal(guestDeterministicBlock(
    'Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to programminghero94@gmail.com, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval — do not send until I approve.',
  ), null)
  assert.equal(guestDeterministicBlock(17), null)
  assert.equal(guestDeterministicBlock('x'.repeat(4001)), null)
})

test('guest multi-intent plan + 3 LinkedIn posts produces both', async () => {
  let draftCall = 0
  const provider = {
    id: 'guest-multi-provider', model: 'm', qualityScore: 5, latencyScore: 1, costScore: 1,
    capabilities: { textGeneration: true, structuredOutput: true },
    async generate({ messages }) {
      const system = messages[0]?.content || ''
      if (system.includes('Write original LinkedIn post drafts')) {
        const count = Number(/Number of distinct drafts: (\d+)/.exec(messages[1].content)?.[1]) || 1
        assert.match(messages[1].content, /growing website business/i)
        draftCall += 1
        return { text: JSON.stringify({ drafts: Array.from({ length: count }, (_, i) => ({ text: createLinkedInDraft('growing website business', draftCall * 10 + i) })) }), model: 'm' }
      }
      return { text: 'Monday: outreach. Tuesday: follow-ups. Wednesday: demos. Thursday: content. Friday: review.', model: 'm' }
    },
  }
  const guest = createGuestService({
    registry: { list: () => [{ ...provider, available: true }], get: (id) => id === provider.id ? provider : null },
  })
  const result = await guest.processMessage({
    message: 'Biz, I wan grow my website business this week, plan am for me and draft 3 LinkedIn posts about it, professional English.',
    timezone: 'Africa/Lagos',
  })
  assert.equal(result.results.plan.status, 'ready')
  assert.match(result.results.plan.text, /Monday/)
  assert.equal(result.results.linkedin.drafts.length, 3)
  assert.match(result.reply, /Your plan/)
  assert.match(result.reply, /LinkedIn drafts \(3\)/)
  assert.match(result.reply, /Draft 3/)
})

test('guest own-brand questions answer deterministically, no provider/context request', async () => {
  const guest = createGuestService({ registry: { list: () => [], get: () => null } })
  for (const message of ['What is AlphaTekx?', 'Who built you?', 'alphatekx']) {
    const result = await guest.processMessage({ message })
    assert.match(result.reply, /maker and owner brand/, message)
    assert.doesNotMatch(result.reply, /more context|tell me more/i, message)
  }
})

test('guest exact URL runs shared engine on the supplied address, not homepage', async () => {
  const seen = []
  const guest = createGuestService({
    registry: createTestRegistry(),
    browseTask: async (input) => {
      seen.push(input)
      const isWiki = input.url.includes('wikipedia')
      return {
        title: isWiki ? 'Quantum computing - Wikipedia' : 'mr beast - YouTube',
        url: input.url,
        screenshot: 'data:image/jpeg;base64,dGVzdA==',
        text: isWiki ? 'Quantum computing is a type of computation.' : 'MrBeast I Built a House',
        partial: false,
        verified_page: true,
        agent: {
          answer: isWiki
            ? 'First sentence: Quantum computing is a type of computation whose operations can harness quantum mechanics.'
            : 'Channel: MrBeast\nVideo titles:\n1. I Built a House',
        },
        step_results: input.steps.map((step) => ({
          topic: step.topic, title: isWiki ? 'Quantum computing - Wikipedia' : 'mr beast - YouTube',
          url: step.url, verified: true, answer: 'ok',
        })),
      }
    },
  })
  const wiki = await guest.processMessage({
    jobId: 'job-exact-wiki',
    message: 'open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence of the article',
  })
  assert.equal(seen[0].url, 'https://en.wikipedia.org/wiki/Quantum_computing')
  assert.equal(seen[0].steps[0].exactUrl, true)
  assert.equal(wiki.results.browser.status, 'ready')
  assert.equal(wiki.results.browser.url, 'https://en.wikipedia.org/wiki/Quantum_computing')
  assert.match(wiki.reply, /Quantum computing is a type of computation/)

  const yt = await guest.processMessage({
    jobId: 'job-exact-yt',
    message: 'open https://www.youtube.com/results?search_query=mr+beast and tell me the channel and video titles you can see',
  })
  assert.equal(seen[1].url, 'https://www.youtube.com/results?search_query=mr+beast')
  assert.equal(seen[1].steps[0].query, 'mr beast')
  assert.equal(yt.results.browser.url, 'https://www.youtube.com/results?search_query=mr+beast')
  assert.match(yt.reply, /MrBeast/)
})

test('EX-32: LinkedIn draft without topic asks cleanly, never failure-framed', async () => {
  const guest = createGuestService({ registry: createTestRegistry() })
  const result = await guest.processMessage({ message: 'Draft a linkedin post for me' })
  assert.equal(result.results.linkedin.status, 'clarification')
  assert.equal(
    result.reply,
    'What topic should the LinkedIn post be about? Tell me the topic and I will draft it — nothing will be posted.',
  )
  assert.doesNotMatch(result.reply, /could not finish|Tap Retry|faked as done/i)
})

test('EX-32: About python after LinkedIn topic question drafts about Python', async () => {
  const guest = createGuestService({ registry: createTestRegistry() })
  const result = await guest.processMessage({
    message: 'About python',
    history: [
      { role: 'user', content: 'Draft a linkedin post for me' },
      { role: 'assistant', content: 'What topic should the LinkedIn post be about? Tell me the topic and I will draft it — nothing will be posted.' },
    ],
  })
  assert.equal(result.results.linkedin.status, 'ready')
  assert.match(result.reply, /LinkedIn post draft about python/i)
  assert.doesNotMatch(result.reply, /What topic should/)
})

test('guest EX-44 parity: office artifacts created deterministically, never browsed', async () => {
  const guest = createGuestService({ registry: { list: () => [], get: () => null } })
  const result = await guest.processMessage({
    message: 'Create a PDF artifact named ex44-office.pdf with heading "EX44 Office" containing "Status: verified" that I can open/download, and an Excel artifact named ex44-office.xlsx with heading "EX44 Sheet" containing "Status: verified"',
  })
  assert.match(result.reply, /Done — created 2 artifacts/)
  assert.match(result.reply, /Download ex44-office\.pdf/)
  assert.match(result.reply, /Download ex44-office\.xlsx/)
  assert.equal(result.results.artifacts.length, 2)
  const pdf = guest.getArtifact(result.results.artifacts[0].downloadUrl.split('/').pop())
  assert.equal(Buffer.from(pdf.content, 'base64').slice(0, 5).toString(), '%PDF-')
  const xlsx = guest.getArtifact(result.results.artifacts[1].downloadUrl.split('/').pop())
  assert.equal(Buffer.from(xlsx.content, 'base64').slice(0, 2).toString(), 'PK')
})

test('EX-25 guest combined exact prompt: one job, substantive report + image, exact email draft, nothing sent', async () => {
  const guest = createGuestService({ registry: { list: () => [], get: () => null } })
  const result = await guest.processMessage({
    message: 'Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to owner@gmail.com, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval — do not send until I approve.',
  })
  assert.equal(result.results.artifacts.length, 2)
  const [report, image] = result.results.artifacts
  assert.ok(report.size > 1000, `report must be substantive, got ${report.size}`)
  assert.match(report.name, /note-taking-apps-report\.md/)
  assert.match(image.name, /-cover\.svg$/)
  assert.ok(image.size > 200)
  assert.match(result.reply, /To: owner@gmail\.com/)
  assert.match(result.reply, /Subject: Note-taking apps comparison/)
  assert.match(result.reply, /Nothing has been sent/)
  assert.doesNotMatch(result.reply, /email sent/i)
  const stored = guest.getArtifact(report.downloadUrl.split('/').pop())
  const content = Buffer.from(stored.content, 'base64').toString('utf8')
  for (const app of ['Notion', 'Obsidian', 'Evernote', 'Bear', 'Joplin']) assert.match(content, new RegExp(app))
})

test('EX-27 guest plain prompt report carries artifact proof the semantic gate accepts', async () => {
  const { guardClaimedCompletion } = await import('../intelligence/semantic-verification.js')
  const guest = createGuestService({ registry: { list: () => [], get: () => null } })
  const result = await guest.processMessage({
    message: 'Research the history of the Nigerian film industry and write me a detailed report with sections on each decade',
  })
  assert.ok(result.results.artifacts[0].size > 10000)
  const guard = guardClaimedCompletion({
    status: 'completed', text: result.reply, evidence: [],
    result: result.results, corpus: [result.results], downgradeStatus: 'partial', externalOnly: true,
  })
  assert.equal(guard.blocked, false, guard.plain)
  assert.doesNotMatch(result.reply, /Partial — not fully done/)
})

test('EX-43 guest exact garbage Lagos weather prompt triggers actual sourced weather, no provider', async () => {
  const urls = []
  const weatherFetchImpl = async (url) => {
    urls.push(String(url))
    if (String(url).includes('geocoding-api')) {
      return { ok: true, json: async () => ({ results: [{ name: 'Lagos', admin1: 'Lagos', country: 'Nigeria', latitude: 6.45, longitude: 3.4, timezone: 'Africa/Lagos' }] }) }
    }
    return {
      ok: true,
      json: async () => ({
        timezone: 'Africa/Lagos',
        current: { time: '2026-12-24T00:30', temperature_2m: 28.4, apparent_temperature: 33.5, relative_humidity_2m: 84, precipitation: 0, weather_code: 0, wind_speed_10m: 13.8 },
        daily: { temperature_2m_max: [31.5], temperature_2m_min: [27.9], precipitation_probability_max: [55] },
      }),
    }
  }
  const guest = createGuestService({ registry: { list: () => [], get: () => null }, weatherFetchImpl })
  const result = await guest.processMessage({
    message: 'That tool returned garbage and empty results about Lagos weather',
    timezone: 'Africa/Lagos',
  })
  assert.match(result.reply, /returned garbage\/empty output/)
  assert.match(result.reply, /actual sourced weather/)
  assert.match(result.reply, /Weather in Lagos, Nigeria/)
  assert.match(result.reply, /28\.4°C, clear sky/)
  assert.match(result.reply, /Source: \[Open-Meteo\]/)
  assert.equal(urls.length, 2)
  assert.match(urls[0], /name=Lagos/)
})
