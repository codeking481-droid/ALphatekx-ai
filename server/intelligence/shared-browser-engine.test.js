import test from 'node:test'
import assert from 'node:assert/strict'
import { forwardSharedBrowserProgress, renderSharedBrowserReply, runSharedBrowserEngine, sharedBrowserIntent } from './shared-browser-engine.js'

const EXACT = 'Use your browser only. Start on YouTube, search alphatekx, open the channel, tell me the subscriber count and the title of the most viewed video you can see. Then open Wikipedia, search Nigeria, open the page, scroll to Economy, and tell me one fact from that section. Then open GitHub, search alphatekx-ai, open the first matching repository, and tell me its main language. Show me each page in your browser as you go, and give me the three answers with the page titles. Do not log in, do not buy anything, do not submit any form.'

test('guest checkpoint: exact hard prompt is shared-engine eligible with 3 steps', () => {
  const shared = sharedBrowserIntent(EXACT)
  assert.deepEqual(shared.input.steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'])
})

test('consequential browser goals stay on approval road, not shared engine', () => {
  assert.equal(sharedBrowserIntent('open youtube and subscribe to alphatekx'), null)
})

test('shared engine renders per-page answers, screenshots, presentation', async () => {
  const result = await runSharedBrowserEngine({
    message: EXACT, userId: 'owner-1',
    execute: async (input) => ({
      title: 'GitHub - codeking481-droid/ALphatekx-ai · GitHub',
      url: 'https://github.com/codeking481-droid/ALphatekx-ai',
      screenshot: 'data:image/jpeg;base64,x', partial: false, verified_page: true,
      agent: { answer: 'combined' },
      step_results: input.steps.map((s) => ({
        topic: s.topic, title: `${s.topic} title`, url: s.url, verified: true,
        answer: `${s.topic} answer`, screenshot: 'data:image/jpeg;base64,y',
      })),
    }),
  })
  assert.match(result.reply, /1\. youtube — page: youtube title/)
  assert.match(result.reply, /3\. github/)
  assert.equal(result.presentation.steps.length, 3)
  assert.ok(result.presentation.steps.every((s) => s.screenshot))
  assert.equal(result.partial, false)
})

test('shared engine failure is never a generic dead end', async () => {
  const result = await runSharedBrowserEngine({
    message: EXACT,
    execute: async () => { throw new Error('The task failed') },
  })
  assert.doesNotMatch(result.reply, /^The task failed/)
  assert.match(result.reply, /Reason:/)
  assert.match(result.reply, /Next step:/)
})

test('live-view progress forwards stream metadata intact for guest and signed-in', async () => {
  const seen = []
  await forwardSharedBrowserProgress({
    stage: 'biz_browser', message: 'Typing "alphatekx"',
    streamId: 'stream-1', stream_id: 'stream-1', jobId: 'job-1',
    liveFrameUrl: '/api/computer/live/stream-1/frame?jobId=job-1',
    agent_state: 'agent', current_url: 'https://www.youtube.com/',
    current_title: 'YouTube', current_action: 'Typing "alphatekx"',
  }, async (item) => seen.push(item))
  assert.equal(seen[0].stage, 'biz_browser')
  assert.equal(seen[0].streamId, 'stream-1')
  assert.equal(seen[0].current_title, 'YouTube')
  assert.equal(seen[0].agent_state, 'agent')
})

test('step answers do not collide with outer numbering (GitHub 1. typo)', () => {
  const reply = renderSharedBrowserReply({
    step_results: [
      { topic: 'youtube', title: 'Alphatekxai - YouTube', url: 'https://youtube.com', verified: true, answer: '3K subscribers' },
      { topic: 'wikipedia', title: 'Nigeria - Wikipedia', url: 'https://en.wikipedia.org/wiki/Nigeria', verified: true, answer: 'Economy fact' },
      { topic: 'github', title: 'GitHub - codeking481-droid/ALphatekx-ai · GitHub', url: 'https://github.com/x', verified: true, answer: '1. github — page: GitHub - codeking481-droid/ALphatekx-ai · GitHub\nJavaScript (98.8%)' },
    ],
  })
  assert.match(reply, /3\. github — page:/)
  assert.doesNotMatch(reply, /\n1\. github/)
})

test('bot-check takeover + verified step is labelled takeover, not Partial failure', () => {
  const page = {
    partial: true, takeover_needed: true,
    step_results: [
      { topic: 'jumia', title: 'Just a moment...', url: 'https://www.jumia.com.ng/', verified: false, takeover: true, answer: 'jumia showed a bot check/CAPTCHA. Please take over in the live view to clear it — no price is guessed for jumia.' },
      { topic: 'konga', title: 'AirPods | Konga', url: 'https://www.konga.com/product/x', verified: true, answer: 'konga: visible price ₦370,000. Nothing was bought or added to a cart.' },
    ],
  }
  const reply = renderSharedBrowserReply(page)
  assert.match(reply, /^Bot check on jumia — takeover needed/)
  assert.match(reply, /konga verified live below/)
  assert.doesNotMatch(reply, /Partial/)
  assert.match(reply, /₦370,000/)
})

test('price verdict only from verified same-currency prices', async () => {
  const { priceVerdict } = await import('./shared-browser-engine.js')
  assert.match(priceVerdict([
    { topic:'jumia', answer:'jumia: AirPods Pro — visible price ₦350,000' },
    { topic:'konga', answer:'konga: AirPods Pro — visible price ₦380,000' },
  ]), /jumia is cheaper.*difference ₦30,000/)
  assert.match(priceVerdict([
    { topic:'jumia', answer:'bot check, no price guessed' },
    { topic:'konga', answer:'konga: AirPods Pro — visible price ₦380,000' },
  ]), /no cheaper-site verdict — jumia/)
})

test('combined reply always renders every requested step, partial if one unverified', async () => {
  const reply = renderSharedBrowserReply({
    partial: false,
    agent: { answer: 'Guardian headline only, with a very long explanation that must not bury the MrBeast part at all.' },
    step_results: [
      { topic: 'guardian', title: 'Guardian', url: 'https://www.theguardian.com/', verified: true, answer: 'Headline + https://www.theguardian.com/story' },
      { topic: 'youtube', title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', verified: false, answer: '531M subscribers; latest titles could not be verified after retry.' },
    ],
  })
  assert.match(reply, /^Partial/)
  assert.match(reply, /1\. guardian/)
  assert.match(reply, /2\. youtube/)
  assert.match(reply, /latest titles could not be verified after retry/)
})

test('shared engine exact URL input preserves path/query and entity gate', () => {
  const wiki = sharedBrowserIntent(
    'open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence of the article',
  )
  assert.equal(wiki.input.url, 'https://en.wikipedia.org/wiki/Quantum_computing')
  assert.equal(wiki.input.exactUrl, true)
  assert.equal(wiki.input.steps[0].url, wiki.input.url)
  assert.equal(wiki.input.steps[0].exactUrl, true)

  const yt = sharedBrowserIntent(
    'open https://www.youtube.com/results?search_query=mr+beast and tell me the channel and video titles you can see',
  )
  assert.equal(yt.input.url, 'https://www.youtube.com/results?search_query=mr+beast')
  assert.equal(yt.input.steps[0].query, 'mr beast')
})
