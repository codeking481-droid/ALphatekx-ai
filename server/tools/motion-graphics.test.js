import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { buildPlanMessages, createFallbackToolPlan, parsePlanGraph } from '../intelligence/plan-graph.js'
import { getTool } from './registry.js'
import {
  isAnimatedMotionHtml,
  isSafeMotionHtml,
  registerMotionGraphicsTool,
} from './motion-graphics.js'

test('motion graphic output permits isolated inline animation scripts and rejects unsafe external content', () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const tool = getTool('motion_graphics_create')
    const safeHtml = '<!doctype html><html><head><style>@keyframes intro { from {opacity:0} to {opacity:1} } h1 { animation: intro 2s ease }</style></head><body><h1>Biz</h1></body></html>'
    assert.equal(isSafeMotionHtml(safeHtml), true)
    assert.equal(isAnimatedMotionHtml(safeHtml), true)
    assert.equal(tool.validate({ filename: 'biz-intro.html', html: safeHtml }), true)
    assert.equal(tool.normalizeInput({ filename: 'biz-intro.html', html: safeHtml }).html, safeHtml)
    const inlineScriptHtml = safeHtml.replace('</body>', '<script>document.body.dataset.ready = "true"</script></body>')
    assert.equal(isSafeMotionHtml(inlineScriptHtml), true)
    assert.equal(tool.validate({ filename: 'biz-intro.html', html: inlineScriptHtml }), true)
    const staticHtml = '<!doctype html><html><head><style>h1 { color: green }</style></head><body><h1>Biz</h1></body></html>'
    assert.equal(isSafeMotionHtml(staticHtml), true)
    assert.equal(isAnimatedMotionHtml(staticHtml), false)
    assert.equal(tool.validate({ filename: 'biz-intro.html', html: staticHtml }), false)
    assert.equal(isSafeMotionHtml(safeHtml.replace('</body>', '<script src="/app.js"></script></body>')), false)
    assert.equal(isSafeMotionHtml(safeHtml.replace('</body>', '<img src=x onerror=alert(1)></body>')), false)
    assert.equal(isSafeMotionHtml(safeHtml.replace('</body>', '<img src=https://example.com/a.png></body>')), false)
    assert.equal(tool.validate({ filename: '../biz.html', html: safeHtml }), false)
  } finally {
    unregister()
  }
})

test('motion graphic validation allows inert metadata and script identifiers while blocking active metadata', () => {
  const animatedHtml = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#064e3b"><style>@keyframes intro { from {opacity:0} to {opacity:1} } h1 { animation: intro 2s ease }</style></head><body><h1>Biz</h1><script>const onSnowflake = true; const reference = "https://example.com";</script></body></html>'
  const activeMetaHtml = animatedHtml.replace(
    '<meta charset="utf-8">',
    '<meta http-equiv="refresh" content="0;url=https://example.com">',
  )

  assert.equal(isSafeMotionHtml(animatedHtml), true)
  assert.equal(isSafeMotionHtml(activeMetaHtml), false)
  assert.equal(isSafeMotionHtml(animatedHtml.replace('</body>', '<a href="javascript:alert(1)">open</a></body>')), false)
})

test('motion graphic verification accepts PostgreSQL BIGINT size strings', async () => {
  const id = '123e4567-e89b-42d3-a456-426614174000'
  let savedBytes
  const unregister = registerMotionGraphicsTool({
    save: async ({ file }) => {
      savedBytes = Buffer.from(file.buffer)
      return { id, name: file.originalname, url: `/api/files/${id}`, size: file.size }
    },
    getSavedFile: async () => ({ mime_type: 'text/html', size_bytes: String(savedBytes.length), stream: Readable.from([savedBytes]) }),
  })
  try {
    const tool = getTool('motion_graphics_create')
    const result = await tool.execute({
      input: { filename: 'biz-intro.html', html: '<!doctype html><html><head></head><body><style>@keyframes fade{to{opacity:1}}body{animation:fade 1s}</style></body></html>' },
      userId: 'user-1',
      database: {},
    })
    assert.equal(result.size, savedBytes.length)
    assert.equal(tool.verifyResult(result), true)
  } finally {
    unregister()
  }
})

test('motion plans reject missing or unsafe generated HTML rather than silently using a template', () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const plan = JSON.stringify({
      tasks: [{
        id: 'make-intro',
        description: 'Create a motion graphics intro.',
        type: 'tool',
        requiredInputs: [{
          kind: 'tool_output',
          description: 'Generated animation file.',
          toolId: 'motion_graphics_create',
        }],
        dependencies: [],
        expectedOutput: 'A downloadable animated intro.',
        acceptanceCriteria: ['A safe HTML animation is created.'],
        riskClassification: 'low',
        requiredCapability: 'tool_execution',
        specialistRole: 'execution',
        maxAttempts: 1,
        completionConditions: ['The animation file is available.'],
      }],
    })
    assert.throws(() => parsePlanGraph(plan, {
      allowedToolIds: ['motion_graphics_create'],
      requiresExternalAction: true,
      message: 'Make a motion graphics intro for Biz.',
      skill: { name: 'motion-graphics', tools: ['motion_graphics_create'] },
    }), /missing required information/)

    const tool = getTool('motion_graphics_create')
    const emptyInput = tool.normalizeInput({}, { message: 'Make an intro for Biz.' })
    assert.equal(emptyInput.filename, 'biz-intro.html')
    assert.equal(emptyInput.html, '')
    assert.equal(tool.validate(emptyInput), false)

    const inlineScriptInput = tool.normalizeInput({
      html: '<!doctype html><html><head></head><body><script>document.body.dataset.ready = "true"; document.querySelector("h1").animate([{opacity: 0}, {opacity: 1}], {duration: 1000})</script><h1>Biz</h1></body></html>',
    }, { message: 'Make an intro for Biz.' })
    assert.equal(tool.validate(inlineScriptInput), true)
  } finally {
    unregister()
  }
})

test('a provider-generated motion plan can still call the motion graphics tool', () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const generatedHtml = '<!doctype html><html><head><style>@keyframes intro { from {opacity:0} to {opacity:1} } h1 { animation: intro 2s ease }</style></head><body><h1>Coffee launch</h1></body></html>'
    const graph = parsePlanGraph(JSON.stringify({
      tasks: [{
        id: 'make-intro',
        description: 'Create a coffee launch animation.',
        type: 'tool',
        requiredInputs: [{
          kind: 'tool_output',
          description: 'Generated animation file.',
          toolId: 'motion_graphics_create',
        }],
        dependencies: [],
        expectedOutput: 'A downloadable AI-generated animation.',
        acceptanceCriteria: ['The prompt-specific animation file is available.'],
        riskClassification: 'low',
        requiredCapability: 'tool_execution',
        specialistRole: 'execution',
        maxAttempts: 1,
        completionConditions: ['The animation file is available.'],
        toolInput: { filename: 'coffee-launch.html', html: generatedHtml },
      }],
    }), {
      allowedToolIds: ['motion_graphics_create'],
      requiresExternalAction: false,
      message: 'Create a motion graphics intro for a coffee brand.',
    })

    assert.equal(graph.tasks[0].type, 'tool')
    assert.equal(graph.tasks[0].requiredInputs[0].toolId, 'motion_graphics_create')
    assert.equal(graph.tasks[0].toolInput.html, generatedHtml)
  } finally {
    unregister()
  }
})

test('local fallback cannot fabricate or submit a motion graphic', () => {
  const unregister = registerMotionGraphicsTool()
  try {
    assert.equal(createFallbackToolPlan({
      message: 'Make a motion graphics intro for Biz.',
      allowedToolIds: ['motion_graphics_create'],
    }), null)

    assert.equal(createFallbackToolPlan({
      message: 'Make it different',
      allowedToolIds: ['motion_graphics_create'],
    }), null)
  } finally {
    unregister()
  }
})

test('motion planning explicitly requests prompt-specific, distinct HTML and CSS', () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const [system] = buildPlanMessages({
      message: 'Create a motion graphics intro for Biz',
      objective: {},
      allowedToolIds: ['motion_graphics_create'],
    })
    assert.match(system.content, /original HTML document/)
    assert.match(system.content, /clearly different design/)
    assert.match(system.content, /inline JavaScript is allowed only for local animation or interaction/)
    assert.match(system.content, /Do not use event-handler attributes/)
  } finally {
    unregister()
  }
})
