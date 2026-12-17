// Settled success-screen rules (EX-49), extracted pure so they are
// testable without rendering Chat: a terminal job clears the live
// browser preview, an approved completed execution gets exactly one
// "Done ✅", and failed/cancelled/denied never claim Done.

export const TERMINAL_JOB_STATUSES = ["completed", "failed", "cancelled"];

export function isTerminalJobStatus(status) {
  return TERMINAL_JOB_STATUSES.includes(status);
}

/** Terminal jobs clear live progress; running/waiting never do. */
export function shouldClearBrowserProgress(job) {
  return isTerminalJobStatus(job?.status);
}

/**
 * The exact final reply text for a settled job. Applying it twice
 * (stream replay, resume, duplicate poll) never duplicates Done:
 * a reply already containing "done" is returned unchanged.
 */
export function terminalJobResponse(job, decision = null) {
  let response = job?.result?.reply || "";
  if (job?.status === "failed") {
    response = `The task failed: ${job.error?.message || "The worker could not complete it."}`;
  } else if (job?.status === "cancelled" || decision === "denied") {
    response = "Task cancelled. No further action was taken.";
  } else if (
    job?.status === "completed" &&
    decision === "approved" &&
    job.result?.execution?.complete &&
    !/\bdone\b/i.test(response)
  ) {
    response = response ? `${response}\n\nDone ✅` : "Done ✅";
  }
  return response;
}
