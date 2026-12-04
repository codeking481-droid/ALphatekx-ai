/** @param {number} ms @param {AbortSignal | undefined} signal @returns {Promise<boolean>} */
function wait(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }

    const finish = (completed) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(completed);
    };
    const timer = setTimeout(() => finish(true), ms);
    const onAbort = () => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * @param {string} text
 * @param {{
 *   signal?: AbortSignal,
 *   onUpdate?: (content: string) => void,
 *   onThinking?: (thinking: boolean) => void,
 *   reducedMotion?: boolean,
 *   random?: () => number,
 *   delay?: (ms: number, signal?: AbortSignal) => Promise<boolean>
 * }} [options]
 * @returns {Promise<boolean>}
 */
export async function typeReply(text, {
  signal,
  onUpdate = () => {},
  onThinking = () => {},
  reducedMotion = false,
  random = Math.random,
  delay = wait,
} = {}) {
  const characters = Array.from(String(text || ""));
  if (reducedMotion || characters.length > 2000) {
    onUpdate(characters.join(""));
    return true;
  }

  let index = 0;
  let visibleText = "";
  while (index < characters.length) {
    if (signal?.aborted) return false;

    const start = index;
    let end = Math.min(start + 32, characters.length);
    for (let cursor = start; cursor < end; cursor += 1) {
      if (/[,.!?;:\n]/.test(characters[cursor])) {
        end = cursor + 1;
        break;
      }
    }

    index = end;
    visibleText += characters.slice(start, end).join("");
    onUpdate(visibleText);

    const lastCharacter = characters[index - 1];
    const sentencePause = /[.!?]/.test(lastCharacter);
    if (sentencePause) onThinking(true);

    const pause = sentencePause
      ? 60
      : /[,;:\n]/.test(lastCharacter)
        ? 20 + Math.floor(random() * 11)
        : 8 + Math.floor(random() * 5);
    const completed = await delay(pause, signal);

    if (sentencePause) onThinking(false);
    if (!completed || signal?.aborted) return false;
  }

  return true;
}
