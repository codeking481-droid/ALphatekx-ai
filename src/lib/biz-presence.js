// Biz presence truth, Muse-style:
// - idle/Ready before the owner asks (never typing)
// - typing only while Biz is actually generating/working
// - the moment the answer arrives, typing stops: Done briefly, then Ready
// - failed / cancelled / waiting-approval work is never "Done"
const GENERATING_STATES = new Set(["typing", "thinking", "working", "responding"]);

export function isBizGenerating(state) {
  return GENERATING_STATES.has(state);
}

export function bizPresence({ working = false, done = false } = {}) {
  if (working) return { state: "typing", label: "Typing…" };
  if (done) return { state: "success", label: "Done" };
  return { state: "idle", label: "Ready" };
}

export function isBizDoneStatus(status, result = null, decision = null) {
  if (decision === "denied" || decision === "computer_failed") return false;
  if (result?.pending_approval_id) return false;
  return status === "completed";
}
