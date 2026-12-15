const FILE_URL = /\/api\/files\/([a-f0-9-]{36})(\/preview)?/gi
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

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

export function getImageArtifacts(content) {
  const text = String(content || '')
  const artifacts = []
  const seen = new Set()
  for (const match of text.matchAll(/!\[([^\]]*)\]\((\/api\/files\/([a-f0-9-]{36})\/preview)\)/gi)) {
    if (seen.has(match[3])) continue
    seen.add(match[3])
    const download = new RegExp(`\\[Download ([^\\]]+)\\]\\(/api/files/${match[3]}\\)`, 'i').exec(text)
    artifacts.push({
      kind: 'image',
      name: download?.[1]?.trim() || 'generated-image.jpg',
      previewUrl: match[2],
      downloadUrl: `/api/files/${match[3]}`,
      fileId: match[3],
    })
  }
  return artifacts
}

export function getMotionGraphicId(content) {
  if (!/\bMotion graphic:/i.test(String(content || ''))) return null
  return String(content).match(/\/api\/files\/([a-f0-9-]{36})\/preview/i)?.[1] || null
}

// Human display text: never show raw ids, but NEVER break file URLs —
// the uuid inside /api/files/<uuid> is the delivery address, not clutter.
export function displayContent(content) {
  const protectedUrls = []
  let text = String(content || '').replace(FILE_URL, (url) => {
    protectedUrls.push(url)
    return `\u0000${protectedUrls.length - 1}\u0000`
  })
  text = text
    .replace(/^\s*(?:Used skill:.*|No skill - built-in only|Task task[_-]\d+.*|tool-task-\d+.*)\s*$/gim, '')
    .replace(/^\s*File ID:\s*`[^`]*`\s*$/gim, '')
    .replace(/\(execution ID:\s*[^)]*\)/gi, '')
    .replace(/^Verified tool execution:\s*$/gim, 'Verified:')
    .replace(/\btool-task-\d+\b/gi, 'Task')
    .replace(/\bTask\s+task_\d+\b/gi, 'Task')
    .replace(UUID, '')
    .replace(/!?\[([^\]]*)\]\(\/api\/files\/(?:preview)?\)/gi, '$1')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => protectedUrls[Number(index)])
}

// When an artifact card renders the file, drop duplicated markdown lines.
export function stripArtifactLines(content, artifacts) {
  if (!artifacts?.length) return content
  let text = String(content || '')
  for (const artifact of artifacts) {
    const id = artifact.fileId
    text = text
      .replace(new RegExp(`!\\[[^\\]]*\\]\\(/api/files/${id}/preview\\)`, 'gi'), '')
      .replace(new RegExp(`\\[(?:Preview|Download[^\\]]*)\\]\\(/api/files/${id}(?:/preview)?\\)`, 'gi'), '')
      .replace(new RegExp(`Verified (?:video|audio) file: \\[[^\\]]+\\]\\(/api/files/${id}/preview\\)\\s*\\(\\d+ bytes\\)\\.\\s*\\[Download\\]\\(/api/files/${id}\\)`, 'gi'), '')
  }
  return text.replace(/[ \t]*·[ \t]*/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}
