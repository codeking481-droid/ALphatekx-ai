const STORAGE_KEY = "alphatekx-biz-buddy-enabled";
const THINKING_STAGES = new Set(["responding", "synthesizing"]);

export function getBizBuddyEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setBizBuddyEnabled(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, String(Boolean(enabled)));
    return true;
  } catch {
    return false;
  }
}

export function getBizBuddyState({
  enabled = true,
  value = "",
  sending = false,
  activeJobId = null,
  jobStage = "",
  replyTyping = false,
  replyThinking = false,
  done = false,
} = {}) {
  if (!enabled) return null;
  if (activeJobId) return THINKING_STAGES.has(jobStage) ? "thinking" : "working";
  if (replyTyping) return replyThinking ? "thinking" : "responding";
  if (sending) return "thinking";
  if (value.trim()) return "typing";
  if (done) return "done";
  return "idle";
}
