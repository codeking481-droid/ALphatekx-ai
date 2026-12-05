import test from 'node:test'
import assert from 'node:assert/strict'
import { getMotionGraphicId, getVerifiedMediaArtifacts } from './media-artifact.js'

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
