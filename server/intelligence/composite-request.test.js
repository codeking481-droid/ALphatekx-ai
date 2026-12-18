import test from 'node:test'
import assert from 'node:assert/strict'
import {
  captionFilePath,
  captionForImage,
  compositePlanCoverage,
  evaluateCompositeLedger,
  isCompositeArtifactRequest,
  parseCompositeDeliverables,
} from './composite-request.js'

test('image + caption text file decomposes into two ledger entries', () => {
  const message = 'Generate an image of a blue robot holding a sign that says BIZ, then save a short caption for it as a text file.'
  assert.deepEqual(parseCompositeDeliverables(message).map((d) => d.kind), ['image', 'caption_file'])
  assert.equal(isCompositeArtifactRequest(message), true)
  assert.deepEqual(parseCompositeDeliverables('Generate an image of a red car at night.').map((d) => d.kind), ['image'])
  assert.equal(isCompositeArtifactRequest('Generate an image of a red car at night.'), false)
})

test('caption copy comes from the image subject and sign text', () => {
  assert.match(captionForImage('a blue robot holding a sign that says BIZ'), /^BIZ is here!/)
  assert.match(captionForImage('a red car at night'), /^A red car at night/)
  assert.equal(captionFilePath('a blue robot!', 'abc123'), 'a-blue-robot-caption-abc123.txt')
})

const plan = (tasks) => ({ tasks })
const toolTask = (id, toolId, toolInput = {}) => ({
  id,
  requiredInputs: [{ kind: 'tool_output', toolId }],
  toolInput,
})

test('ledger refuses Done when the caption file step never ran', () => {
  const deliverables = parseCompositeDeliverables(
    'Generate an image of a robot, then save a caption for it as a text file.')
  const imageOnly = plan([toolTask('generate-image', 'mcp_image')])
  const report = {
    complete: true,
    tasks: [{
      taskId: 'generate-image',
      status: 'verified',
      output: { imageArtifact: { fileId: 'x', downloadUrl: '/api/files/x' } },
    }],
  }
  assert.deepEqual(
    compositePlanCoverage(deliverables, imageOnly, { imageToolId: 'mcp_image' })
      .map((entry) => entry.covered),
    [true, false],
  )
  const ledger = evaluateCompositeLedger(deliverables, imageOnly, report, { imageToolId: 'mcp_image' })
  assert.equal(ledger.complete, false)
  assert.deepEqual(ledger.missing.map((entry) => entry.kind), ['caption_file'])
})

test('ledger completes only with verified image and caption file evidence', () => {
  const deliverables = parseCompositeDeliverables(
    'Generate an image of a robot, then save a caption for it as a text file.')
  const full = plan([
    toolTask('generate-image', 'mcp_image'),
    toolTask('save-caption', 'file_write', { path: 'robot-caption.txt', content: 'Meet the robot.' }),
  ])
  const report = {
    complete: true,
    tasks: [
      { taskId: 'generate-image', status: 'verified', output: { imageArtifact: { fileId: 'x', downloadUrl: '/api/files/x' } } },
      { taskId: 'save-caption', status: 'verified', output: { path: 'robot-caption.txt', url: '/api/workspace/files?path=robot-caption.txt', bytes: 15 } },
    ],
  }
  assert.equal(evaluateCompositeLedger(deliverables, full, report, { imageToolId: 'mcp_image' }).complete, true)
  // A verified file_write with no caption content is not a caption.
  const empty = plan([
    toolTask('generate-image', 'mcp_image'),
    toolTask('save-caption', 'file_write', { path: 'robot-caption.txt', content: '  ' }),
  ])
  assert.equal(evaluateCompositeLedger(deliverables, empty, report, { imageToolId: 'mcp_image' }).complete, false)
})
