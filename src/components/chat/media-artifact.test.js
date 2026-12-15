import test from 'node:test'
import assert from 'node:assert/strict'
import { displayContent, getImageArtifacts, getMotionGraphicId, getVerifiedMediaArtifacts, stripArtifactLines } from './media-artifact.js'

test('verified MCP video and audio results are parsed as playable file artifacts', () => {
  const content = [
    'Verified video file: [clip.mp4](/api/files/11111111-1111-4111-8111-111111111111/preview) (1024 bytes). [Download](/api/files/11111111-1111-4111-8111-111111111111)',
    'Verified audio file: [track.mp3](/api/files/22222222-2222-4222-8222-222222222222/preview) (256 bytes). [Download](/api/files/22222222-2222-4222-8222-222222222222)',
  ].join('\n\n')
  assert.deepEqual(getVerifiedMediaArtifacts(content), [
    { kind: 'video', name: 'clip.mp4', previewUrl: '/api/files/11111111-1111-4111-8111-111111111111/preview', fileId: '11111111-1111-4111-8111-111111111111', size: 1024 },
    { kind: 'audio', name: 'track.mp3', previewUrl: '/api/files/22222222-2222-4222-8222-222222222222/preview', fileId: '22222222-2222-4222-8222-222222222222', size: 256 },
  ])
  assert.equal(getMotionGraphicId(content), null)
})

test('HTML motion graphics retain their preview while video preview URLs are not misclassified', () => {
  assert.equal(getMotionGraphicId('Motion graphic: intro.html [Preview](/api/files/33333333-3333-4333-8333-333333333333/preview)'), '33333333-3333-4333-8333-333333333333')
  assert.deepEqual(getVerifiedMediaArtifacts('Verified video file: [clip.mp4](/api/files/33333333-3333-4333-8333-333333333333/preview) (99 bytes).'), [
    { kind: 'video', name: 'clip.mp4', previewUrl: '/api/files/33333333-3333-4333-8333-333333333333/preview', fileId: '33333333-3333-4333-8333-333333333333', size: 99 },
  ])
})

test('image artifact delivery: urls survive id stripping, legacy id lines vanish', () => {
  const id = '44444444-4444-4444-8444-444444444444'
  const raw = `Image created.\n\nFile ID: \`${id}\`\n\n![Generated image](/api/files/${id}/preview)\n\n[Preview](/api/files/${id}/preview) · [Download generated-a-car.jpg](/api/files/${id})\n\nVerified tool execution:\n- Generate Image verified (execution ID: ${id}).`
  const images = getImageArtifacts(raw)
  assert.deepEqual(images, [{ kind: 'image', name: 'generated-a-car.jpg', previewUrl: `/api/files/${id}/preview`, downloadUrl: `/api/files/${id}`, fileId: id }])
  const shown = stripArtifactLines(displayContent(raw), images)
  assert.match(shown, /Image created\./)
  assert.match(shown, /Generate Image verified\./)
  assert.doesNotMatch(shown, /File ID|execution ID|44444444/)
  // Without card stripping, file urls keep their uuid (delivery address).
  assert.match(displayContent(raw), new RegExp(`/api/files/${id}/preview`))
  // Already-broken legacy links degrade to text, never /api/files/ route.
  assert.equal(displayContent('[Preview](/api/files/) · [Download x.jpg](/api/files/)'), 'Preview · Download x.jpg')
})
