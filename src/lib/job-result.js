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
    // Never a generic dead end: plain reason, what was kept, next step.
    const reason = String(job.error?.message || "Biz hit a problem it could not recover from automatically this time.").trim();
    const kept = response && !/^\s*done\b/i.test(response) ? `\n\nWork kept so far:\n${response}` : "";
    response = `I could not finish that one. Reason: ${reason}${kept}\n\nNothing was faked as done. Tap Retry and I will try another road, or give me the missing detail and I will continue.`;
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
