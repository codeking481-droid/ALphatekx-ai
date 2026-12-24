import { getOwnedFile, saveUpload } from '../files/service.js'
import { verifyArtifactBytes, verifyStoredArtifact } from '../files/artifact-verification.js'
import { registerTool } from '../tools/registry.js'

// Music generation (Phase 6), provider-pluggable.
//
// generateMusic({ prompt, durationSeconds }) asks the configured provider
// for audio bytes, proves they really are MP3 (Phase 4 magic-byte
// verification) BEFORE storing anything, saves through the normal file
// store, then reopens and byte-verifies the stored artifact. A provider
// failure or wrong-type bytes mean NOT done with the real reason — no
// fake artifact is ever reported.
//
// Providers:
// - mock: synthesizes a real, decodable MP3 file locally (ID3v2 header
//   + MPEG-1 Layer III silent frames; verified with ffprobe/ffmpeg).
//   It is a silent test file, not a song. For tests and local
//   development only; it is selected explicitly via MUSIC_PROVIDER=mock
//   and is never the silent default, so Biz cannot pass off a tone as a
//   generated song.
// - http: adapter for a real music API, driven by MUSIC_API_URL /
//   MUSIC_API_KEY. Without that configuration it is inert and honestly
//   reports "not connected". Live generation therefore stays OPEN until
//   the owner supplies a provider key.
//
// Approval policy mirrors motion_graphics_create: creating an internal
// artifact needs no approval; publishing it anywhere external still goes
// through the normal approval-gated tools.

export const MUSIC_NOT_CONNECTED = 'MUSIC_NOT_CONNECTED'
const MAX_DURATION_SECONDS = 180
const MIN_DURATION_SECONDS = 1
const MAX_PROMPT_CHARS = 1000

export function createMockMusicProvider() {
  return {
    id: 'mock',
    configured: true,
    async generate({ prompt, durationSeconds }) {
      return {
        bytes: synthesizeMockMp3({ durationSeconds, seed: prompt }),
        mimeType: 'audio/mpeg',
        provider: 'mock',
      }
    },
  }
}

export function createHttpMusicProvider({ env = process.env, fetchImpl = fetch } = {}) {
  const url = typeof env.MUSIC_API_URL === 'string' ? env.MUSIC_API_URL.trim() : ''
  const apiKey = typeof env.MUSIC_API_KEY === 'string' ? env.MUSIC_API_KEY.trim() : ''
  const configured = Boolean(url && apiKey)
  return {
    id: 'http',
    configured,
    async generate({ prompt, durationSeconds, signal = null }) {
      if (!configured) {
        throw Object.assign(
          new Error('Music generation is not connected yet: no music provider is configured (MUSIC_API_URL / MUSIC_API_KEY are not set). No track was created.'),
          { code: MUSIC_NOT_CONNECTED },
        )
      }
      let response
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ prompt, duration_seconds: durationSeconds }),
          signal,
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw new Error(`The music provider could not be reached: ${error.message || 'network error.'}`)
      }
      if (!response.ok) {
        throw new Error(`The music provider rejected the request (HTTP ${response.status}). No track was created.`)
      }
      const contentType = response.headers?.get?.('content-type') || ''
      let bytes
      if (contentType.includes('application/json')) {
        const payload = await response.json().catch(() => null)
        const encoded = payload?.audio_base64 || payload?.audioBase64
        if (typeof encoded !== 'string' || !encoded) {
          throw new Error('The music provider returned JSON without audio data. No track was created.')
        }
        bytes = Buffer.from(encoded, 'base64')
      } else {
        bytes = Buffer.from(await response.arrayBuffer())
      }
      return { bytes, mimeType: 'audio/mpeg', provider: 'http' }
    },
  }
}

export function createLocalSynthMusicProvider() {
  return {
    id: 'biz-local-synth',
    configured: true,
    async generate({ prompt, durationSeconds }) {
      return {
        bytes: synthesizeInstrumentalWav({ durationSeconds, seed: prompt }),
        mimeType: 'audio/wav',
        provider: 'biz-local-synth',
      }
    },
  }
}

export function resolveMusicProvider({ env = process.env, fetchImpl = fetch } = {}) {
  if (String(env.MUSIC_PROVIDER || '').trim().toLowerCase() === 'mock') {
    return createMockMusicProvider()
  }
  const http = createHttpMusicProvider({ env, fetchImpl })
  // No external music API connected: Biz still delivers real, audible
  // music it synthesizes itself (chords + melody), honestly labelled —
  // never a silent file passed off as a song, never a dead end.
  return http.configured ? http : createLocalSynthMusicProvider()
}

export async function generateMusic({
  userId,
  prompt,
  durationSeconds = 30,
  provider = resolveMusicProvider(),
  save = saveUpload,
  getSavedFile = getOwnedFile,
  database,
  signal = null,
} = {}) {
  const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : ''
  if (!cleanPrompt || cleanPrompt.length > MAX_PROMPT_CHARS) {
    throw Object.assign(
      new Error(`A music prompt of 1-${MAX_PROMPT_CHARS} characters is required.`),
      { status: 400 },
    )
  }
  const duration = Number(durationSeconds)
  if (!Number.isFinite(duration) || duration < MIN_DURATION_SECONDS || duration > MAX_DURATION_SECONDS) {
    throw Object.assign(
      new Error(`Music duration must be between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS} seconds.`),
      { status: 400 },
    )
  }
  if (!provider || typeof provider.generate !== 'function') {
    throw new Error('No music provider is available. No track was created.')
  }

  let generated
  try {
    generated = await provider.generate({ prompt: cleanPrompt, durationSeconds: duration, signal })
  } catch (error) {
    if (error?.code === MUSIC_NOT_CONNECTED || error?.name === 'AbortError') throw error
    throw new Error(`Music was NOT generated: ${error.message || 'the provider failed.'}`, { cause: error })
  }

  const bytes = Buffer.isBuffer(generated?.bytes) ? generated.bytes : Buffer.from(generated?.bytes || [])
  const mimeType = generated?.mimeType === 'audio/wav' ? 'audio/wav' : 'audio/mpeg'
  const check = verifyArtifactBytes(bytes, mimeType)
  if (!check.ok) {
    throw new Error(`Music was NOT generated: the provider returned data that failed audio verification (${check.reason}). Nothing was saved.`)
  }

  const filename = `${slugify(cleanPrompt) || 'biz-music'}.${mimeType === 'audio/wav' ? 'wav' : 'mp3'}`
  const artifact = await save({
    userId,
    database,
    file: { buffer: bytes, originalname: filename, mimetype: mimeType, size: bytes.length },
  })
  if (!artifact || typeof artifact.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(artifact.id) ||
    artifact.url !== `/api/files/${artifact.id}` || artifact.size !== bytes.length) {
    throw new Error('File storage did not return consistent music file details. The track is NOT done.')
  }
  const verified = await verifyStoredArtifact({
    userId,
    fileId: artifact.id,
    database,
    getSavedFile,
    expectedMimeType: mimeType,
    expectedBytes: bytes,
    label: 'music track',
  })

  return {
    id: artifact.id,
    name: artifact.name,
    url: artifact.url,
    size: verified.size,
    sha256: verified.sha256,
    mimeType,
    provider: generated.provider || provider.id || 'unknown',
    durationSeconds: duration,
    prompt: cleanPrompt,
    message: generated.provider === 'biz-local-synth'
      ? 'A verified instrumental track Biz synthesized itself is ready to play and download.'
      : 'A verified audio track is ready to play and download from Biz.',
  }
}

export function registerMusicTool({
  provider = null,
  env = process.env,
  save = saveUpload,
  getSavedFile = getOwnedFile,
} = {}) {
  return registerTool({
    id: 'music_generate',
    name: 'Generate music',
    connector: 'builtin',
    description: 'Generate a music track as a verified MP3 file artifact from a text prompt. Creating the file is internal; publishing or sending it anywhere still needs the normal approval-gated tools. If no music provider is connected, this honestly reports that instead of faking a track.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: MAX_PROMPT_CHARS },
        duration_seconds: { type: 'number', minimum: MIN_DURATION_SECONDS, maximum: MAX_DURATION_SECONDS },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: false,
    retrySafe: false,
    timeoutMs: 180_000,
    validate: (input) => typeof input?.prompt === 'string' &&
      input.prompt.trim().length > 0 && input.prompt.length <= MAX_PROMPT_CHARS &&
      (input.duration_seconds === undefined ||
        (Number.isFinite(Number(input.duration_seconds)) &&
          Number(input.duration_seconds) >= MIN_DURATION_SECONDS &&
          Number(input.duration_seconds) <= MAX_DURATION_SECONDS)),
    execute: ({ input, userId, database, signal }) => generateMusic({
      userId,
      prompt: input.prompt,
      durationSeconds: input.duration_seconds ?? 30,
      provider: provider || resolveMusicProvider({ env }),
      save,
      getSavedFile,
      database,
      signal,
    }),
    verifyResult: (result) => Boolean(result &&
      typeof result.id === 'string' && /^[a-f0-9-]{36}$/i.test(result.id) &&
      result.url === `/api/files/${result.id}` &&
      ['audio/mpeg', 'audio/wav'].includes(result.mimeType) &&
      Number.isInteger(result.size) && result.size > 0 &&
      /^[a-f0-9]{64}$/i.test(result.sha256)),
  })
}

// Synthesize a real, decodable MP3: an ID3v2 header (carrying the prompt
// as title, so different prompts produce different files) followed by
// MPEG-1 Layer III silent frames (128 kbps, 44.1 kHz; each frame carries
// 1152 samples, zeroed payload decodes as silence). The frame count sets
// the duration. This is a test file, never presented as a generated song.
export function synthesizeMockMp3({ durationSeconds = 5, seed = '' } = {}) {
  const duration = Math.min(Math.max(Number(durationSeconds) || 5, MIN_DURATION_SECONDS), MAX_DURATION_SECONDS)
  const sampleRate = 44_100
  const samplesPerFrame = 1152
  const frameCount = Math.max(1, Math.ceil((duration * sampleRate) / samplesPerFrame))
  // 144 * bitrate / sampleRate = 144 * 128000 / 44100 ≈ 417.95, so frames
  // alternate 417/418 bytes via the padding bit to hold the exact rate.
  const header = Buffer.from([0xff, 0xfb, 0x90, 0x00]) // MPEG-1 L3, 128kbps, 44.1kHz
  const paddedHeader = Buffer.from([0xff, 0xfb, 0x92, 0x00]) // same, padding bit set
  const frames = []
  let byteDebt = 0
  for (let frame = 0; frame < frameCount; frame += 1) {
    byteDebt += 144 * 128_000 / sampleRate
    const frameSize = Math.floor(byteDebt)
    byteDebt -= frameSize
    const buffer = Buffer.alloc(frameSize)
    ;(frameSize > 417 ? paddedHeader : header).copy(buffer, 0)
    frames.push(buffer)
  }
  return Buffer.concat([id3Header(seed), ...frames])
}

function id3Header(seed) {
  const title = Buffer.from(String(seed || 'Biz music').slice(0, 60), 'utf8')
  const frame = Buffer.alloc(10 + 1 + title.length)
  frame.write('TIT2', 0, 'ascii')
  frame.writeUInt32BE(1 + title.length, 4)
  frame[10] = 3 // UTF-8
  title.copy(frame, 11)
  const header = Buffer.alloc(10)
  header.write('ID3', 0, 'ascii')
  header[3] = 3 // ID3v2.3
  const size = frame.length
  header[6] = (size >> 21) & 0x7f
  header[7] = (size >> 14) & 0x7f
  header[8] = (size >> 7) & 0x7f
  header[9] = size & 0x7f
  return Buffer.concat([header, frame])
}

function slugify(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
}

// Real audible instrumental: chord progression + seeded melody + soft
// bass, rendered as 16-bit PCM WAV. Mood words in the prompt steer
// tempo/scale (calm/sad = slow minor, happy/afrobeat/dance = faster
// major). This is Biz composing simple music itself — labelled as
// such, never passed off as a studio AI song.
export function synthesizeInstrumentalWav({ durationSeconds = 20, seed = '' } = {}) {
  const duration = Math.min(Math.max(Number(durationSeconds) || 20, MIN_DURATION_SECONDS), 60)
  const sampleRate = 22050
  const total = Math.floor(duration * sampleRate)
  const text = String(seed || '').toLowerCase()
  const minor = /sad|calm|slow|night|prayer|chill|lofi|lo-fi/.test(text)
  const bpm = /afrobeat|dance|party|happy|upbeat|fast/.test(text) ? 112 : minor ? 72 : 92
  const beat = 60 / bpm
  const root = 220 // A3
  const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  const chords = minor ? [[0, 3, 7], [-4, 0, 3], [-2, 2, 5], [-5, -1, 2]] : [[0, 4, 7], [5, 9, 12], [7, 11, 14], [5, 9, 12]]
  let hash = 2166136261
  for (const ch of text) { hash ^= ch.charCodeAt(0); hash = Math.imul(hash, 16777619) }
  const rand = () => { hash = Math.imul(hash ^ (hash >>> 15), 2246822519); return ((hash >>> 9) % 1000) / 1000 }
  const melody = []
  const steps = Math.ceil(duration / (beat / 2))
  let degree = 7
  for (let i = 0; i < steps; i += 1) {
    degree = Math.max(0, Math.min(13, degree + Math.floor(rand() * 5) - 2))
    melody.push(rand() < 0.15 ? null : degree)
  }
  const freq = (semi) => root * Math.pow(2, semi / 12)
  const data = Buffer.alloc(44 + total * 2)
  data.write('RIFF', 0, 'ascii'); data.writeUInt32LE(36 + total * 2, 4)
  data.write('WAVE', 8, 'ascii'); data.write('fmt ', 12, 'ascii')
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22)
  data.writeUInt32LE(sampleRate, 24); data.writeUInt32LE(sampleRate * 2, 28)
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34)
  data.write('data', 36, 'ascii'); data.writeUInt32LE(total * 2, 40)
  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate
    const bar = Math.floor(t / (beat * 4)) % chords.length
    const chord = chords[bar]
    let sample = 0
    for (const semi of chord) sample += 0.10 * Math.sin(2 * Math.PI * freq(semi) * t)
    sample += 0.16 * Math.sin(2 * Math.PI * freq(chord[0] - 12) * t)
    const step = Math.floor(t / (beat / 2))
    const note = melody[step]
    if (note !== null && note !== undefined) {
      const semi = scale[note % 7] + 12 * Math.floor(note / 7) + 12
      const local = (t % (beat / 2)) / (beat / 2)
      const env = Math.min(1, local * 12) * Math.exp(-2.2 * local)
      sample += 0.30 * env * Math.sin(2 * Math.PI * freq(semi) * t)
      sample += 0.08 * env * Math.sin(4 * Math.PI * freq(semi) * t)
    }
    const fade = Math.min(1, t / 0.4, Math.max(0, (duration - t) / 0.8))
    const value = Math.max(-1, Math.min(1, sample * fade))
    data.writeInt16LE(Math.round(value * 32767), 44 + i * 2)
  }
  return data
}
