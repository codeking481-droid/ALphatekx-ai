import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalMotionGraphic } from './motion-renderer.js'
import { isAnimatedMotionHtml, isSafeMotionHtml, registerMotionGraphicsTool } from './motion-graphics.js'
import { getTool } from './registry.js'

test('built-in motion renderer makes a standalone animated file from the request brief', () => {
  const brief = [
    'Create a beautiful motion graphics animation for me.',
    'Title: "BIZ - AI WORK AGENT"',
    'Subtitle: "Chat. Work. Done."',
    '3 scenes, one after the other:',
    '1. "BIZ" big letters come in one by one',
    '2. "Chat. Work. Done." slides in',
    '3. "Built to do real work" fades in with glowing button',
    'Loop forever and add a Replay button.',
  ].join('\n')
  const html = createLocalMotionGraphic(brief)

  assert.match(html, /<title>BIZ - AI WORK AGENT — Motion Graphic<\/title>/)
  assert.match(html, /Chat\.<\/span> <span>Work\.<\/span> <span>Done\.<\/span>/)
  assert.match(html, /Built to do real work/)
  assert.match(html, /animation:scene-one 15s ease-in-out infinite/)
  assert.match(html, /id="replay"/)
  assert.match(html, /addEventListener\('click'/)
  assert.match(html, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/)
  assert.equal(isSafeMotionHtml(html), true)
  assert.equal(isAnimatedMotionHtml(html), true)
})

test('built-in motion renderer saves a downloadable HTML artifact through the motion tool', async () => {
  let savedFile
  registerMotionGraphicsTool({
    save: async ({ file }) => {
      savedFile = file
      return { name: file.originalname, url: '/api/files/test-file', size: file.size }
    },
  })
  const tool = getTool('motion_graphics_create')
  const input = {
    filename: 'biz-intro.html',
    html: createLocalMotionGraphic('Create a beautiful motion graphics animation for Biz.'),
  }

  assert.equal(tool.validate(input), true)
  const artifact = await tool.execute({ input, userId: 'user-1' })

  assert.equal(savedFile.originalname, 'biz-intro.html')
  assert.equal(savedFile.mimetype, 'text/html')
  assert.equal(savedFile.buffer.toString('utf8').includes('@keyframes scene-one'), true)
  assert.equal(artifact.url, '/api/files/test-file')
  assert.equal(artifact.previewUrl, '/api/files/test-file/preview')
})

test('built-in motion renderer escapes user-supplied visible text', () => {
  const html = createLocalMotionGraphic('Title: "<img src=x onerror=alert(1)>"')

  assert.match(html, /&lt;img src&#61;x onerror&#61;alert\(1\)&gt;/)
  assert.equal(isSafeMotionHtml(html), true)
})
