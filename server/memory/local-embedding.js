// Local memory embedding (AgentZero MiniLM pattern, adapted): a
// deterministic hashing-vector embedding computed on-box — no
// external quota, no network, no model download — so memory recall
// ranking survives provider rate limits and restarts. Word tokens
// plus character trigrams give fuzzy/semantic-ish overlap (shared
// stems and near-spellings rank close); cosine similarity blends
// with a lexical token-overlap score, and lexical alone is the
// fallback when a query or memory has no embeddable tokens.

export const LOCAL_EMBEDDING_DIMENSIONS = 256

const STOP_WORDS = new Set([
  'about', 'after', 'before', 'from', 'have', 'into', 'that', 'them',
  'there', 'these', 'they', 'this', 'what', 'when', 'where', 'which',
  'with', 'would', 'your', 'the', 'and', 'for', 'are', 'was', 'were',
])

export function tokenizeForEmbedding(value) {
  return String(value || '')
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9+.-]{1,}/g)
    ?.filter((token) => !STOP_WORDS.has(token)) || []
}

function fnv1a(text) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministic L2-normalized hashing vector for text. */
export function embedText(text, dimensions = LOCAL_EMBEDDING_DIMENSIONS) {
  const vector = new Float64Array(dimensions)
  const tokens = tokenizeForEmbedding(text)
  const add = (feature, weight) => {
    const hash = fnv1a(feature)
    const slot = hash % dimensions
    // Signed hashing keeps unrelated features from only adding up.
    vector[slot] += (hash & 0x80000000 ? -1 : 1) * weight
  }
  for (const token of tokens) {
    add(`w:${token}`, 1)
    const padded = `#${token}#`
    for (let index = 0; index + 3 <= padded.length; index += 1) {
      add(`t:${padded.slice(index, index + 3)}`, 0.35)
    }
  }
  let norm = 0
  for (const value of vector) norm += value * value
  norm = Math.sqrt(norm)
  if (norm > 0) {
    for (let index = 0; index < dimensions; index += 1) vector[index] /= norm
  }
  return vector
}

export function cosineSimilarity(left, right) {
  if (!left || !right || left.length !== right.length) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index]
    leftNorm += left[index] * left[index]
    rightNorm += right[index] * right[index]
  }
  if (!leftNorm || !rightNorm) return 0
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}

export function lexicalScore(query, content) {
  const queryTokens = new Set(tokenizeForEmbedding(query))
  if (!queryTokens.size) return 0
  const contentTokens = new Set(tokenizeForEmbedding(content))
  let hits = 0
  for (const token of queryTokens) {
    if (contentTokens.has(token)) hits += token.length > 6 ? 2 : 1
  }
  return hits
}

/**
 * Rank approved memories by relevance to query. Pending (and denied)
 * memories are never ranked in — only owner-approved memory may
 * enter context. Rows without a status are treated as approved
 * (context queries already filter status='approved' in SQL).
 * Returns [{ memory, score, cosine, lexical, index }] best-first;
 * ties keep input order. Empty query preserves input order at 0.
 */
export function rankMemoriesByRelevance(memories, query, { limit = null } = {}) {
  const eligible = (Array.isArray(memories) ? memories : [])
    .map((memory, index) => ({ memory, index }))
    .filter(({ memory }) => memory && typeof memory.content === 'string' &&
      (!memory.status || memory.status === 'approved'))
  const queryTokens = tokenizeForEmbedding(query)
  if (!queryTokens.length) {
    const ranked = eligible.map(({ memory, index }) => ({
      memory, index, score: 0, cosine: 0, lexical: 0,
    }))
    return limit ? ranked.slice(0, limit) : ranked
  }
  const queryVector = embedText(query)
  const ranked = eligible.map(({ memory, index }) => {
    const cosine = cosineSimilarity(queryVector, embedText(memory.content))
    const lexical = lexicalScore(query, memory.content)
    // Blend: cosine carries fuzzy/stem matches lexical misses,
    // lexical keeps exact keyword hits (code words, names) on top.
    const score = Math.max(0, cosine) * 2 + lexical
    return { memory, index, score, cosine, lexical }
  }).sort((left, right) => right.score - left.score || left.index - right.index)
  return limit ? ranked.slice(0, limit) : ranked
}
