const DEFAULT_CHUNK_LENGTH = 220;

export function splitSpeechIntoChunks(value, maxLength = DEFAULT_CHUNK_LENGTH) {
  if (!Number.isInteger(maxLength) || maxLength < 1) {
    throw new RangeError("Speech chunk length must be a positive integer.");
  }

  const text = String(value ?? "")
    .replace(/```[\s\S]*?```/g, " Code omitted from voice reply. ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return [];

  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [text];
  const chunks = [];
  let pending = "";

  for (const sentence of sentences) {
    let remaining = sentence.trim();
    while (remaining.length > maxLength) {
      const boundary = remaining.lastIndexOf(" ", maxLength);
      const splitAt = boundary > 0 ? boundary : maxLength;
      const part = remaining.slice(0, splitAt).trim();
      if (part) chunks.push(part);
      remaining = remaining.slice(splitAt).trim();
    }

    if (!remaining) continue;
    const combined = pending ? `${pending} ${remaining}` : remaining;
    if (combined.length > maxLength) {
      chunks.push(pending);
      pending = remaining;
    } else {
      pending = combined;
    }
  }

  if (pending) chunks.push(pending);
  return chunks;
}
