export function parseModelJson(text) {
  if (typeof text !== 'string') {
    throw new SyntaxError('Model output must be a string.')
  }
  const trimmed = text.trim()
  try {
    return JSON.parse(trimmed)
  } catch (initialError) {
    const fenced = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```\s*$/i.exec(trimmed)
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim())
      } catch {
        // Fall through to balanced-brace extraction.
      }
    }
    const extracted = extractFirstJsonObject(trimmed)
    if (extracted !== null) {
      try {
        return JSON.parse(extracted)
      } catch {
        // Throw the initial syntax error below.
      }
    }
    throw initialError
  }
}

function extractFirstJsonObject(text) {
  const start = text.indexOf('{')
  if (start === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return text.slice(start, index + 1)
      }
    }
  }
  return null
}
