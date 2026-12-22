import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cosineSimilarity, embedText, lexicalScore, rankMemoriesByRelevance,
} from './local-embedding.js'

const memory = (content, extra = {}) => ({ content, status: 'approved', ...extra })

test('local embedding is deterministic, normalized, and similarity-ordered', () => {
  const a = embedText('Hooke law spring extension force')
  const b = embedText('Hooke law spring extension force')
  assert.deepEqual([...a], [...b])
  assert.ok(Math.abs(cosineSimilarity(a, b) - 1) < 1e-9)
  const related = cosineSimilarity(a, embedText('spring stretches under force, extension grows'))
  const unrelated = cosineSimilarity(a, embedText('cooking rice with tomatoes and pepper'))
  assert.ok(related > unrelated, `${related} > ${unrelated}`)
  assert.equal(cosineSimilarity(embedText(''), embedText('anything')), 0)
  assert.ok(lexicalScore('SkinSnap business', 'Business: SkinSnap') > 0)
})

test('rankMemoriesByRelevance blends cosine+lexical and never ranks pending', () => {
  const memories = [
    memory('Works as a graphic designer in Lagos'),
    memory('Business: SkinSnap skin tracker app'),
    memory('Secret pending SkinSnap note', { status: 'pending' }),
    memory('Denied SkinSnap note', { status: 'denied' }),
    memory('Likes simple English answers'),
  ]
  const ranked = rankMemoriesByRelevance(memories, 'Write about SkinSnap business')
  assert.equal(ranked[0].memory.content, 'Business: SkinSnap skin tracker app')
  assert.ok(ranked.every(({ memory: item }) => item.status === 'approved'))
  assert.ok(ranked[0].lexical > 0 && ranked[0].cosine > 0)
  // Fuzzy stem match lexical alone would miss still ranks above noise.
  const fuzzy = rankMemoriesByRelevance([
    memory('Cooking rice and stew for dinner'),
    memory('Studying springs and elasticity for physics'),
  ], 'elastic spring extension')
  assert.match(fuzzy[0].memory.content, /springs/)
  // Empty query preserves order at score 0 (lexical fallback path).
  const broad = rankMemoriesByRelevance(memories, '')
  assert.deepEqual(broad.map(({ memory: item }) => item.content),
    memories.filter((item) => item.status === 'approved').map((item) => item.content))
  assert.ok(broad.every(({ score }) => score === 0))
})
