export function approvalState(approval = {}, now = new Date()) {
  const expiresAt = approval.expires_at ? new Date(approval.expires_at) : null;
  const expired = approval.status === "expired" ||
    (approval.status === "pending" && expiresAt && expiresAt <= now);
  const status = expired ? "expired" : approval.status;
  const executionStatus = approval.execution_status || null;
  const approvedInFlight = status === "approved" && ["queued", "running"].includes(executionStatus);
  const deleted = status === "deleted";
  const stale = status === "pending" && approval.can_decide === false;
  const canDismiss = ["pending", "expired"].includes(status);
  return {
    status: stale ? "stale" : status,
    expired,
    stale,
    deleted,
    canDismiss,
    pending: status === "pending" && approval.can_decide !== false,
    canDecide: status === "pending" && approval.can_decide !== false,
    canReissue: status === "expired" && approval.can_reissue !== false &&
      (!executionStatus || executionStatus === "pending_approval"),
    canDelete: !deleted && approval.can_delete !== false && !approvedInFlight,
    approvedInFlight,
    deleteLabel: ["pending", "expired"].includes(status) ? "Dismiss & delete" : "Delete",
    deletePrompt: deleted
      ? "This approval is already deleted."
      : status === "pending"
      ? "Dismiss and delete this approval? Nothing will run, and the waiting task will be cancelled."
      : status === "expired"
        ? "Delete this expired approval? Nothing ran, and its waiting task will be cancelled."
        : "Delete this approval from your history? This cannot be undone.",
  };
}

export function sortApprovals(items = [], now = new Date()) {
  const rank = (item) => {
    const state = approvalState(item, now);
    if (state.pending) return 0;
    if (state.expired) return 1;
    if (state.approvedInFlight) return 2;
    return 3;
  };
  return [...items].sort((a, b) =>
    rank(a) - rank(b) || new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
}
