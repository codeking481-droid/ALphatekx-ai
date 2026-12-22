import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Loader2, ShieldCheck, Trash2, X } from "lucide-react";

import { api, boundedPoll } from "@/api/client";
import { cleanLabel, humanStatus } from "@/lib/clean-label";
import { approvalState, sortApprovals } from "@/lib/approval-state";
import { useComputerAgent } from "@/components/computer/ComputerAgentContext";

const TERMINAL_JOB_STATES = new Set(["completed", "failed", "cancelled", "waiting_approval", "blocked"]);

const PAYLOAD_PREVIEW_CHARS = 600;
const PAYLOAD_PREVIEW_LINES = 12;

// Long payloads (file contents, skill text, descriptions) start truncated
// so one card cannot bury the decision buttons; the full exact text is one
// tap away and expanding never changes what Approve/Reject act on.
function ExpandablePayload({ text, className = "", plain = false }) {
  const [expanded, setExpanded] = useState(false);
  const value = String(text ?? "");
  const isLong = value.length > PAYLOAD_PREVIEW_CHARS ||
    value.split("\n").length > PAYLOAD_PREVIEW_LINES;
  const shown = !isLong || expanded
    ? value
    : `${value.slice(0, PAYLOAD_PREVIEW_CHARS).trimEnd()}\u2026`;
  const Tag = plain ? "p" : "pre";
  return (
    <div>
      <Tag className={className}>{shown}</Tag>
      {isLong && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="mt-2 text-xs font-medium text-primary underline-offset-4 hover:underline"
        >
          {expanded ? "Show less" : `Show full text (${value.length.toLocaleString()} characters)`}
        </button>
      )}
    </div>
  );
}

export default function Approvals() {
  const [items, setItems] = useState([]);
  const [counts, setCounts] = useState(null);
  const [permissions, setPermissions] = useState([]);
  const [skillApprovals, setSkillApprovals] = useState([]);
  const [recent, setRecent] = useState([]);
  const [decisions, setDecisions] = useState({});
  const [rememberSelections, setRememberSelections] = useState({});
  const [jobs, setJobs] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [busySkillId, setBusySkillId] = useState(null);
  const [deleteBusyId, setDeleteBusyId] = useState(null);
  const [revokingToolId, setRevokingToolId] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cardErrors, setCardErrors] = useState({});
  const [computerPreviews, setComputerPreviews] = useState({});
  const [previewBusy, setPreviewBusy] = useState({});
  const [computerAfter, setComputerAfter] = useState({});
  const computerAgent = useComputerAgent();
  const monitorControllers = useRef(new Map());
  const requestComputer = computerAgent.request;
  const computerAgentStatus = computerAgent.status;

  const refresh = useCallback(async () => {
    try {
      const [approvalData, permissionData, skillApprovalData] = await Promise.all([
        api.approvals.list(),
        api.toolPermissions.list(),
        api.skills.pendingApprovals(),
      ]);
      setItems(approvalData.items || []);
      setCounts(approvalData.counts || null);
      setPermissions(permissionData.items || []);
      setSkillApprovals(skillApprovalData.items || []);
      setDecisions({});
      setError("");
    } catch (requestError) {
      setError(requestError.message || "Approvals couldn't be loaded.");
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      clearInterval(timer);
      monitorControllers.current.forEach((controller) => controller.abort());
      monitorControllers.current.clear();
    };
  }, [refresh]);

  const refreshComputerPreview = useCallback(async (approvalId) => {
    setPreviewBusy((current) => ({ ...current, [approvalId]: true }));
    try {
      const screenshot = await requestComputer("computer_screenshot", {});
      setComputerPreviews((current) => ({
        ...current,
        [approvalId]: { ...screenshot, capturedAt: new Date().toISOString() },
      }));
    } catch {
      setComputerPreviews((current) => ({
        ...current,
        [approvalId]: { error: "Could not capture the required before-action screenshot." },
      }));
    } finally {
      setPreviewBusy((current) => ({ ...current, [approvalId]: false }));
    }
  }, [requestComputer]);

  useEffect(() => {
    if (computerAgentStatus !== "connected") return;
    items.forEach((approval) => {
      if (approval.status === "pending" && new Date(approval.expires_at) > new Date() &&
        approval.tool_id?.startsWith("computer_") &&
        approval.tool_id !== "computer_screenshot" &&
        !computerPreviews[approval.id] &&
        !previewBusy[approval.id]) {
        void refreshComputerPreview(approval.id);
      }
    });
  }, [computerAgentStatus, computerPreviews, items, previewBusy, refreshComputerPreview]);

  const monitorJob = useCallback(async (approvalId, jobId, signal) => {
    try {
      const job = await boundedPoll({
        signal,
        intervalMs: 1200,
        fetchOnce: () => api.jobs.get(jobId, signal),
        isTerminal: (value) => TERMINAL_JOB_STATES.has(value.status),
        onUpdate: (value) => {
          if (value?.status) setJobs((previous) => ({ ...previous, [approvalId]: value }));
        },
      });
      if (job.status === "waiting_approval") await refresh();
    } catch (requestError) {
      if (signal.aborted) return;
      setError(requestError.message || "The approved task status couldn't be refreshed. Tap Retry to check again.");
    }
  }, [refresh]);

  useEffect(() => {
    const onComputerResult = async (event) => {
      const { commandId, jobId, status } = event.detail || {};
      const approvalEntry = Object.entries(jobs).find(([, job]) => job.computer_command_id === commandId);
      if (!approvalEntry) return;
      const [approvalId] = approvalEntry;
      try {
        const command = await api.computer.get(commandId);
        setComputerAfter((previous) => ({ ...previous, [approvalId]: command }));
      } catch (requestError) {
        setError(requestError.message || "The after-action screenshot couldn't be loaded.");
      }
      if (jobId) {
        setJobs((previous) => ({
          ...previous,
          [approvalId]: { id: jobId, status: "queued", progress: { message: "Local action finished; Biz is recording the result." } },
        }));
        const controller = new AbortController();
        monitorControllers.current.set(approvalId, controller);
        void monitorJob(approvalId, jobId, controller.signal).finally(() => {
          if (monitorControllers.current.get(approvalId) === controller) monitorControllers.current.delete(approvalId);
        });
      } else {
        setJobs((previous) => ({
          ...previous,
          [approvalId]: { ...previous[approvalId], status: status === "completed" ? "completed" : "failed" },
        }));
      }
    };
    window.addEventListener("biz-computer-command-result", onComputerResult);
    return () => window.removeEventListener("biz-computer-command-result", onComputerResult);
  }, [jobs, monitorJob]);

  const reissue = async (approval) => {
    setBusyId(approval.id);
    setError("");
    setNotice("");
    setCardErrors((current) => ({ ...current, [approval.id]: "" }));
    try {
      await api.approvals.reissue(approval.id);
      setNotice("Approval reissued. You can now approve, reject, or delete it.");
      await refresh();
    } catch (requestError) {
      const message = requestError.message || "This approval could not be reissued. Ask Biz again for a fresh one.";
      setCardErrors((current) => ({ ...current, [approval.id]: message }));
      setError(message);
      await refresh().catch(() => {});
    } finally {
      setBusyId(null);
    }
  };

  const decide = async (approval, decision) => {
    setBusyId(approval.id);
    setError("");
    setNotice("");
    setCardErrors((current) => ({ ...current, [approval.id]: "" }));
    try {
      const rememberForWorkspace = decision === "approved" && rememberSelections[approval.id] === true;
      let beforeScreenshot = null;
      if (decision === "approved" && approval.tool_id?.startsWith("computer_")) {
        if (computerAgentStatus !== "connected") throw new Error("Connect the local Biz computer agent before approving this action.");
        const before = computerPreviews[approval.id];
        if (!before?.screenshot?.data) throw new Error("A before-action screenshot is required before approval.");
        beforeScreenshot = before.screenshot;
      }
      const result = await api.approvals.decide(approval.id, decision, rememberForWorkspace, beforeScreenshot);
      setDecisions((previous) => ({ ...previous, [approval.id]: decision }));
      setRecent((previous) => [approval, ...previous.filter((item) => item.id !== approval.id)].slice(0, 10));
      if (result.computer_command_id) {
        setJobs((previous) => ({
          ...previous,
          [approval.id]: {
            status: "awaiting_local_agent",
            computer_command_id: result.computer_command_id,
            progress: { message: "Waiting for the paired local agent to perform this one approved action." },
          },
        }));
      }
      if (result.job_id) {
        setJobs((previous) => ({
          ...previous,
          [approval.id]: { id: result.job_id, status: result.status, conversation_id: result.conversation_id },
        }));
        const controller = new AbortController();
        monitorControllers.current.set(approval.id, controller);
        void monitorJob(approval.id, result.job_id, controller.signal).finally(() => {
          if (monitorControllers.current.get(approval.id) === controller) {
            monitorControllers.current.delete(approval.id);
          }
        });
      }
      setNotice(decision === "approved"
        ? "Approved. Biz is continuing the exact action."
        : "Rejected. Nothing ran.");
      await refresh();
    } catch (requestError) {
      const message = requestError.message || "The approval decision couldn't be saved.";
      setCardErrors((current) => ({ ...current, [approval.id]: message }));
      setError(message);
      await refresh().catch(() => {});
    } finally {
      setBusyId(null);
    }
  };

  const revokePermission = async (toolId) => {
    setRevokingToolId(toolId);
    setError("");
    try {
      await api.toolPermissions.revoke(toolId);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "The tool permission couldn't be revoked.");
    } finally {
      setRevokingToolId(null);
    }
  };

  const decideSkill = async (approval, decision) => {
    setBusySkillId(approval.id);
    setError("");
    setNotice("");
    try {
      await api.skills.decideApproval(approval.id, decision);
      setNotice(decision === "approved" ? "Skill approved." : "Skill approval rejected. Nothing was installed.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "The skill approval couldn't be saved.");
      await refresh().catch(() => {});
    } finally {
      setBusySkillId(null);
    }
  };

  const deleteSkillApproval = async (approval) => {
    if (!window.confirm("Delete this skill approval? Nothing will be installed.")) return;
    setBusySkillId(approval.id);
    setError("");
    setNotice("");
    try {
      await api.skills.removeApproval(approval.id);
      setSkillApprovals((current) => current.filter((item) => item.id !== approval.id));
      setNotice("Skill approval deleted.");
    } catch (requestError) {
      setError(requestError.message || "Skill approval couldn't be deleted.");
    } finally {
      setBusySkillId(null);
    }
  };

  const deleteApproval = async (approval) => {
    const state = approvalState(approval);
    if (!window.confirm(state.deletePrompt)) return;
    setDeleteBusyId(approval.id);
    setError("");
    setNotice("");
    try {
      await api.approvals.remove(approval.id);
      setItems((current) => current.filter((item) => item.id !== approval.id));
      setRecent((current) => current.filter((item) => item.id !== approval.id));
      setNotice(state.canDismiss ? "Approval dismissed and deleted. Nothing ran." : "Approval deleted.");
    } catch (requestError) {
      const message = requestError.message || "Approval couldn't be deleted.";
      setCardErrors((current) => ({ ...current, [approval.id]: message }));
      setError(message);
    } finally {
      setDeleteBusyId(null);
    }
  };

  const displayedItems = sortApprovals([
    ...items,
    ...recent.filter((recentItem) => !items.some((item) => item.id === recentItem.id)),
  ]);
  // Header totals come from the API counts (same definition as
  // Automations) so a capped item list cannot under-report; derived
  // counts are only a fallback for older responses.
  const pendingCount = counts?.pending ??
    displayedItems.filter((item) => approvalState(item).pending).length;
  const expiredCount = counts?.expired ??
    displayedItems.filter((item) => approvalState(item).expired).length;
  // Anything still needing a decision or attention stays visible: pending,
  // expired (reissue/dismiss), stale, approved-but-running, just-decided, or
  // with a live/failed job. Only settled history collapses by default.
  const isHistory = (approval) => {
    const state = approvalState(approval);
    const job = jobs[approval.id];
    return !state.pending && !state.expired && !state.stale &&
      !state.approvedInFlight && !decisions[approval.id] &&
      !(job?.status && !TERMINAL_JOB_STATES.has(job.status)) &&
      job?.status !== "failed" && job?.status !== "waiting_approval";
  };
  const actionableItems = displayedItems.filter((item) => !isHistory(item));
  const historyItems = displayedItems.filter(isHistory);

  const renderApproval = (approval) => {
            const job = jobs[approval.id];
            const decision = decisions[approval.id];
            const state = approvalState(approval);
            const pending = state.pending;
            const resolved = state.canDelete;
            return (
              <article key={approval.id} className="biz-glass rounded-[24px] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <ExpandablePayload plain text={cleanLabel(approval.description)} className="break-words text-[15px] font-medium" />
                    <p className="mt-1 text-xs text-muted-foreground">
                      {cleanLabel(approval.tool_name || approval.tool_id) || "Biz action"} · {state.expired ? "Expired" : "Expires"} {new Date(approval.expires_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
                      {humanStatus(job?.status || state.status)}
                    </span>
                    {resolved && (
                      <button
                        type="button"
                        aria-label={`${state.deleteLabel}: ${approval.description}`}
                        title={state.deleteLabel}
                        disabled={deleteBusyId === approval.id}
                        onClick={() => deleteApproval(approval)}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                      >
                        {deleteBusyId === approval.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    )}
                  </div>
                </div>

                {approval.tool_id === "file_write" && approval.input && (
                  <div className="mt-3 rounded-xl border border-border/70 bg-background/70 p-3">
                    <p className="text-xs text-muted-foreground">Proposed file: {approval.input.path}</p>
                    <div className="mt-2">
                      <ExpandablePayload
                        text={approval.input.content}
                        className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs"
                      />
                    </div>
                  </div>
                )}

                {approval.tool_id?.startsWith("computer_") && approval.tool_id !== "computer_screenshot" && (
                  <div className="mt-3 rounded-xl border border-border/70 bg-background/70 p-3">
                    <p className="text-xs font-medium">Screenshot before this action</p>
                    {computerPreviews[approval.id]?.screenshot?.data ? (
                      <>
                        <img
                          src={`data:${computerPreviews[approval.id].screenshot.mimeType};base64,${computerPreviews[approval.id].screenshot.data}`}
                          alt="Desktop screenshot before the proposed computer action"
                          className="mt-2 max-h-80 w-full rounded-lg border border-border object-contain"
                        />
                        <p className="mt-2 text-[11px] text-muted-foreground">
                          Screen {computerPreviews[approval.id].screen_size?.width} × {computerPreviews[approval.id].screen_size?.height}
                          {computerPreviews[approval.id].capturedAt
                            ? ` · captured ${new Date(computerPreviews[approval.id].capturedAt).toLocaleTimeString()}`
                            : ""}
                        </p>
                      </>
                    ) : (
                      <p role="status" className="mt-2 text-xs text-muted-foreground">
                        {computerPreviews[approval.id]?.error || (computerAgent.status === "connected"
                          ? "Capturing screenshot…"
                          : "Pair the local Windows computer agent in Settings to review a screenshot.")}
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={previewBusy[approval.id] || computerAgentStatus !== "connected" || busyId === approval.id}
                      onClick={() => refreshComputerPreview(approval.id)}
                      className="mt-2 rounded-lg border border-border px-2.5 py-1.5 text-[11px] text-muted-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {previewBusy[approval.id] ? "Capturing…" : "Refresh screenshot"}
                    </button>
                    <p className="mt-2 text-xs text-destructive">
                      This approval authorizes exactly one action. Biz will capture another screenshot after it finishes.
                    </p>
                    {computerAfter[approval.id]?.screenshot_after?.data && (
                      <div className="mt-4 border-t border-border/70 pt-3">
                        <p className="text-xs font-medium">Screenshot after the action</p>
                        <img
                          src={`data:${computerAfter[approval.id].screenshot_after.mimeType};base64,${computerAfter[approval.id].screenshot_after.data}`}
                          alt="Desktop screenshot after the approved computer action"
                          className="mt-2 max-h-80 w-full rounded-lg border border-border object-contain"
                        />
                      </div>
                    )}
                    {computerAfter[approval.id]?.error?.message && (
                      <p role="alert" className="mt-2 text-xs text-destructive">
                        {computerAfter[approval.id].error.message}
                      </p>
                    )}
                  </div>
                )}

                {job?.conversation_id && (
                  <Link className="mt-3 inline-block text-xs text-primary hover:underline" to={`/c/${job.conversation_id}`}>
                    Open conversation
                  </Link>
                )}

                {job?.status && !TERMINAL_JOB_STATES.has(job.status) && (
                  <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {job.progress?.message || "The worker is continuing this task."}
                  </p>
                )}
                {job?.status === "waiting_approval" && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Another tool request is waiting for approval. Refresh this page to review it.
                  </p>
                )}
                {job?.status === "failed" && (
                  <p role="alert" className="mt-3 text-xs text-destructive">
                    {job.error?.message || "I could not finish that one yet. Nothing was faked as done. Next step: tap Retry and Biz will try another road."}
                  </p>
                )}
                {decision && !job && <p className="mt-3 text-xs text-muted-foreground">Decision recorded: {decision}.</p>}
                {cardErrors[approval.id] && (
                  <p role="alert" className="mt-3 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">
                    {cardErrors[approval.id]}
                  </p>
                )}
                {state.approvedInFlight && (
                  <p className="mt-3 text-xs text-muted-foreground">Approved and {approval.execution_status}. Delete is unavailable until this task finishes.</p>
                )}

                {!decision && state.stale && (
                  <div className="mt-4">
                    <p className="mb-2 text-xs text-muted-foreground">This approval is stale because its task ended. Nothing will run. Dismiss and delete it, or ask Biz again.</p>
                    <button type="button" disabled={deleteBusyId === approval.id} onClick={() => deleteApproval(approval)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-destructive/30 px-4 py-2 text-[13px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50">
                      {deleteBusyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      Dismiss &amp; delete
                    </button>
                  </div>
                )}
                {!decision && state.expired && (
                  <div className="mt-4">
                    <p className="mb-2 text-xs text-muted-foreground">This approval expired before you decided. Nothing ran. Reissue the exact same action for a fresh decision window, or dismiss and delete it.</p>
                    <div className="flex flex-wrap gap-2">
                      {state.canReissue && (
                        <button type="button" disabled={busyId === approval.id || deleteBusyId === approval.id} onClick={() => reissue(approval)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-[13px] font-semibold text-[#04120b] disabled:opacity-50">
                          {busyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                          Reissue approval
                        </button>
                      )}
                      <button type="button" disabled={busyId === approval.id || deleteBusyId === approval.id} onClick={() => deleteApproval(approval)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-destructive/30 px-4 py-2 text-[13px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50">
                        {deleteBusyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        Dismiss &amp; delete
                      </button>
                    </div>
                  </div>
                )}
                {!decision && pending && (
                  <div className="mt-4">
                    {approval.tool_id === "file_write" && (
                      <label className="mb-3 flex items-start gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={rememberSelections[approval.id] === true}
                          onChange={(event) => setRememberSelections((previous) => ({
                            ...previous,
                            [approval.id]: event.target.checked,
                          }))}
                          className="mt-0.5"
                        />
                        Always allow file writes in this workspace
                      </label>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyId === approval.id || deleteBusyId === approval.id ||
                          (approval.tool_id?.startsWith("computer_") &&
                            (computerAgentStatus !== "connected" || !computerPreviews[approval.id]?.screenshot?.data))}
                        onClick={() => decide(approval, "approved")}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-[13px] font-bold text-[#04120b] disabled:opacity-50"
                      >
                        {busyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyId === approval.id || deleteBusyId === approval.id}
                        onClick={() => decide(approval, "denied")}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border px-4 py-2 text-[13px] font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={busyId === approval.id || deleteBusyId === approval.id}
                        onClick={() => deleteApproval(approval)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-destructive/30 px-4 py-2 text-[13px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                      >
                        {deleteBusyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        Dismiss &amp; delete
                      </button>
                    </div>
                  </div>
                )}
                {!pending && !state.expired && !state.stale && state.canDelete && (
                  <div className="mt-4">
                    <button type="button" disabled={deleteBusyId === approval.id} onClick={() => deleteApproval(approval)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-destructive/30 px-3 py-2 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50">
                      {deleteBusyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      Delete
                    </button>
                  </div>
                )}
              </article>
            );
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 pb-[calc(3rem+env(safe-area-inset-bottom))] sm:px-8 sm:py-12">
      <div className="mb-7 flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/[0.15] text-primary">
          <ShieldCheck className="h-5 w-5" strokeWidth={1.8} />
        </span>
        <div>
          <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.03em]">Approvals</h1>
          <p className="mt-1 text-sm text-muted-foreground">{pendingCount} pending{expiredCount ? ` · ${expiredCount} expired` : ""}.</p>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="mb-4 rounded-xl border border-primary/20 bg-primary/[0.05] px-4 py-3 text-sm">
          {notice}
        </div>
      )}

      {permissions.length > 0 && (
        <section className="mb-6 rounded-2xl border border-border/70 bg-card/60 p-4">
          <h2 className="text-sm font-semibold">Allowed in this workspace</h2>
          <ul className="mt-3 space-y-2">
            {permissions.map((permission) => (
              <li key={`${permission.tool_id}:${permission.granted_at}`} className="flex items-center justify-between gap-3 text-sm">
                <span>{permission.tool_id === "file_write" ? "File writes" : cleanLabel(permission.tool_id)}</span>
                <button
                  type="button"
                  disabled={revokingToolId === permission.tool_id}
                  onClick={() => revokePermission(permission.tool_id)}
                  className="text-xs text-muted-foreground underline-offset-4 hover:underline disabled:opacity-50"
                >
                  {revokingToolId === permission.tool_id ? "Revoking…" : "Revoke"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {skillApprovals.length > 0 && (
        <section className="mb-6 space-y-3">
          <h2 className="text-sm font-semibold">Skill approvals</h2>
          {skillApprovals.map((approval) => (
            <article key={approval.id} className="biz-glass rounded-[24px] p-4 sm:p-5">
              <p className="text-sm font-medium">
                {approval.action === "install" ? "Install" : "Enable"} skill: {approval.name}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {humanStatus(approval.status)} · Requested tools: {(approval.tools || []).map(cleanLabel).join(", ")}. Tool permissions and per-action approvals still apply.
              </p>
              {approval.status === "expired" && (
                <p className="mt-2 text-xs text-muted-foreground">Expired before a decision. Nothing was installed. Delete it and upload again if you still want this skill.</p>
              )}
              {approval.markdown && (
                <div className="mt-3 rounded-xl border border-border/70 bg-background/70 p-3">
                  <ExpandablePayload
                    text={approval.markdown}
                    className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs"
                  />
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                {approval.can_decide !== false && approval.status === "pending" && (<>
                <button
                  type="button"
                  disabled={busySkillId === approval.id}
                  onClick={() => decideSkill(approval, "approved")}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-[13px] font-bold text-[#04120b] disabled:opacity-50"
                >
                  {busySkillId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  Approve skill
                </button>
                <button
                  type="button"
                  disabled={busySkillId === approval.id}
                  onClick={() => decideSkill(approval, "denied")}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border px-4 py-2 text-[13px] font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  Reject
                </button>
                </>)}
                <button
                  type="button"
                  disabled={busySkillId === approval.id}
                  onClick={() => deleteSkillApproval(approval)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-destructive/30 px-3 py-2 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {displayedItems.length === 0 && skillApprovals.length === 0 ? (
        <div className="rounded-2xl border border-border/70 bg-card/60 px-5 py-8 text-sm text-muted-foreground">
          No tool approval history yet.
        </div>
      ) : displayedItems.length > 0 ? (
        <div className="space-y-3">
          {actionableItems.map(renderApproval)}
          {historyItems.length > 0 && (
            <details className="rounded-2xl border border-border/70 bg-card/40 px-4 py-3">
              <summary className="cursor-pointer text-sm font-medium text-muted-foreground">
                History ({historyItems.length} settled)
              </summary>
              <div className="mt-3 space-y-3">
                {historyItems.map(renderApproval)}
              </div>
            </details>
          )}
        </div>
      ) : null}
    </div>
  );
}
