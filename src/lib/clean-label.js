// Human-readable labels for approval cards: never surface raw ids, tool
// ids, or internal status strings in copy the owner reads.
export function cleanLabel(value) {
  return String(value || "")
    .replace(/\{\s*"(?:prompt|description|text)"\s*:\s*"([^"]*)"\s*\}/g, "$1")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\b(?:tool-task|task)[_-]\d+\b/gi, "this task")
    .replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (word) => word.replace(/_/g, " "))
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function humanStatus(status) {
  const labels = {
    pending: "Pending",
    queued: "Queued",
    running: "Running",
    approved: "Approved",
    denied: "Rejected",
    completed: "Done",
    partial: "Partial",
    failed: "Failed",
    cancelled: "Cancelled",
    waiting_approval: "Waiting for approval",
    blocked: "Blocked — approval expired",
    approval_expired: "Approval expired",
    awaiting_local_agent: "Waiting for your computer",
    expired: "Expired",
  };
  return labels[status] || cleanLabel(status) || "Pending";
}
