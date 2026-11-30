const STORAGE_KEY = "alphatekx-biz-buddy-enabled";
const RESPONDING_STAGES = new Set(["responding", "synthesizing"]);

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
  done = false,
} = {}) {
  if (!enabled) return null;
  if (activeJobId) return RESPONDING_STAGES.has(jobStage) ? "responding" : "working";
  if (sending) return "thinking";
  if (value.trim()) return "typing";
  if (done) return "done";
  return "idle";
}
