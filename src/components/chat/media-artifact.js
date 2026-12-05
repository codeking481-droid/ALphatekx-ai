export function getVerifiedMediaArtifacts(content) {
  return [...String(content || '').matchAll(/Verified (video|audio) file: \[([^\]]+)\]\((\/api\/files\/([a-f0-9-]{36})\/preview)\)\s*\((\d+) bytes\)\./gi)]
    .map((match) => ({
      kind: match[1].toLowerCase(),
      name: match[2],
      previewUrl: match[3],
      fileId: match[4],
      size: Number(match[5]),
    }))
}

export function getMotionGraphicId(content) {
  if (!/\bMotion graphic:/i.test(String(content || ''))) return null
  return String(content).match(/\/api\/files\/([a-f0-9-]{36})\/preview/i)?.[1] || null
}
