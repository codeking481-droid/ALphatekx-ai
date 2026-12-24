import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
  MUSIC_NOT_CONNECTED,
  createHttpMusicProvider,
  createMockMusicProvider,
  generateMusic,
  registerMusicTool,
  resolveMusicProvider,
  synthesizeMockMp3,
} from './service.js'
import { detectArtifactType, verifyArtifactBytes } from '../files/artifact-verification.js'
import { getTool } from '../tools/registry.js'

const FILE_ID = '123e4567-e89b-12d3-a456-426614174000'

// A real on-disk file store stand-in: save writes the bytes to a temp
// directory and getSavedFile streams them back, mirroring saveUpload /
// getOwnedFile so verification runs against an actual file.
async function tempStore(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'biz-music-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const records = new Map()
  return {
    dir,
    records,
    save: async ({ userId, file }) => {
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path.join(dir, FILE_ID), file.buffer)
      records.set(FILE_ID, {
        userId,
        name: file.originalname,
        mime_type: file.mimetype,
        size_bytes: file.size,
      })
      return { id: FILE_ID, name: file.originalname, url: `/api/files/${FILE_ID}`, type: file.mimetype, size: file.size }
    },
    getSavedFile: async ({ userId, fileId }) => {
      const record = records.get(fileId)
      if (!record || record.userId !== userId) return null
      const bytes = await readFile(path.join(dir, fileId))
      return { ...record, stream: Readable.from([bytes]) }
    },
  }
}

test('mock provider synthesizes a real decodable MP3 that passes magic-byte verification', async () => {
  const provider = createMockMusicProvider()
  const { bytes, mimeType } = await provider.generate({ prompt: 'calm piano loop', durationSeconds: 5 })
  assert.equal(mimeType, 'audio/mpeg')
  assert.ok(bytes.length > 10_000)
  assert.equal(detectArtifactType(bytes), 'mp3')
  assert.deepEqual(verifyArtifactBytes(bytes, 'audio/mpeg').ok, true)
  // ~128 kbps for 5 seconds ≈ 80 KB.
  assert.ok(Math.abs(bytes.length - 80_000) < 5_000, `unexpected size ${bytes.length}`)
  // Different prompts produce different files; same prompt is deterministic.
  const other = synthesizeMockMp3({ durationSeconds: 5, seed: 'drums' })
  assert.equal(bytes.equals(other), false)
  assert.equal(bytes.equals(synthesizeMockMp3({ durationSeconds: 5, seed: 'calm piano loop' })), true)
})

test('mock generation saves a verified MP3 artifact file on disk', async (t) => {
  const store = await tempStore(t)
  const result = await generateMusic({
    userId: 'user-1',
    prompt: 'uplifting afrobeat instrumental',
    durationSeconds: 4,
    provider: createMockMusicProvider(),
    save: store.save,
    getSavedFile: store.getSavedFile,
    database: {},
  })
  assert.equal(result.id, FILE_ID)
  assert.equal(result.url, `/api/files/${FILE_ID}`)
  assert.equal(result.mimeType, 'audio/mpeg')
  assert.equal(result.provider, 'mock')
  assert.ok(result.size > 0)
  assert.match(result.sha256, /^[a-f0-9]{64}$/)
  const onDisk = await stat(path.join(store.dir, FILE_ID))
  assert.equal(onDisk.size, result.size)
  const bytes = await readFile(path.join(store.dir, FILE_ID))
  assert.equal(detectArtifactType(bytes), 'mp3')
})

test('provider failure is NOT done with the real reason and saves no artifact', async (t) => {
  const store = await tempStore(t)
  let saves = 0
  await assert.rejects(
    generateMusic({
      userId: 'user-1',
      prompt: 'a song',
      provider: { id: 'broken', generate: async () => { throw new Error('upstream quota exhausted') } },
      save: async (...args) => { saves += 1; return store.save(...args) },
      getSavedFile: store.getSavedFile,
      database: {},
    }),
    /Music was NOT generated: upstream quota exhausted/,
  )
  assert.equal(saves, 0)
  assert.equal(store.records.size, 0)
})

test('wrong-type provider bytes fail verification and are never saved', async (t) => {
  const store = await tempStore(t)
  let saves = 0
  await assert.rejects(
    generateMusic({
      userId: 'user-1',
      prompt: 'a song',
      provider: {
        id: 'html-error',
        generate: async () => ({ bytes: Buffer.from(`<!doctype html><html>${'x'.repeat(500)}</html>`), mimeType: 'audio/mpeg' }),
      },
      save: async (...args) => { saves += 1; return store.save(...args) },
      getSavedFile: store.getSavedFile,
      database: {},
    }),
    /failed audio verification.*Nothing was saved/,
  )
  assert.equal(saves, 0)
})

test('unconfigured HTTP provider honestly reports not-connected and creates nothing', async (t) => {
  const store = await tempStore(t)
  const provider = createHttpMusicProvider({ env: {} })
  assert.equal(provider.configured, false)
  await assert.rejects(
    generateMusic({
      userId: 'user-1',
      prompt: 'a song',
      provider,
      save: store.save,
      getSavedFile: store.getSavedFile,
      database: {},
    }),
    (error) => error.code === MUSIC_NOT_CONNECTED && /not connected yet/.test(error.message),
  )
  assert.equal(store.records.size, 0)
  // Default resolution without an external API is Biz's own audible
  // local synth (honestly labelled), never the silent mock.
  assert.equal(resolveMusicProvider({ env: {} }).id, 'biz-local-synth')
  assert.equal(resolveMusicProvider({ env: { MUSIC_PROVIDER: 'mock' } }).id, 'mock')
})

test('configured HTTP provider sends the prompt and returns verified audio bytes', async (t) => {
  const store = await tempStore(t)
  const calls = []
  const provider = createHttpMusicProvider({
    env: { MUSIC_API_URL: 'https://music.example.test/generate', MUSIC_API_KEY: 'test-key' },
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => synthesizeMockMp3({ durationSeconds: 2, seed: 'http' }),
      }
    },
  })
  assert.equal(provider.configured, true)
  const result = await generateMusic({
    userId: 'user-1',
    prompt: 'jazz trio',
    durationSeconds: 2,
    provider,
    save: store.save,
    getSavedFile: store.getSavedFile,
    database: {},
  })
  assert.equal(result.provider, 'http')
  assert.ok(result.size > 0)
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].options.body), { prompt: 'jazz trio', duration_seconds: 2 })
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key')
})

test('HTTP provider rejection is reported with its status, no fake artifact', async () => {
  const provider = createHttpMusicProvider({
    env: { MUSIC_API_URL: 'https://music.example.test/generate', MUSIC_API_KEY: 'test-key' },
    fetchImpl: async () => ({ ok: false, status: 402, headers: { get: () => 'application/json' } }),
  })
  await assert.rejects(
    provider.generate({ prompt: 'x', durationSeconds: 5 }),
    /HTTP 402.*No track was created/,
  )
})

test('music_generate tool is an internal artifact tool and verifies its result', async (t) => {
  const store = await tempStore(t)
  const dispose = registerMusicTool({
    provider: createMockMusicProvider(),
    save: store.save,
    getSavedFile: store.getSavedFile,
  })
  try {
    const tool = getTool('music_generate')
    assert.equal(tool.requiresApproval, false)
    assert.equal(tool.validate({ prompt: 'lofi beat', duration_seconds: 10 }), true)
    assert.equal(tool.validate({ prompt: '' }), false)
    assert.equal(tool.validate({ prompt: 'x', duration_seconds: 9999 }), false)
    const result = await tool.execute({
      input: { prompt: 'lofi beat', duration_seconds: 3 },
      userId: 'user-1',
      database: {},
    })
    assert.equal(tool.verifyResult(result), true)
    assert.equal(result.mimeType, 'audio/mpeg')
  } finally {
    dispose()
  }
})
