import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Loader2, ShieldCheck, Trash2, X } from "lucide-react";

import { api, boundedPoll } from "@/api/client";
import { cleanLabel, humanStatus } from "@/lib/clean-label";
import { useComputerAgent } from "@/components/computer/ComputerAgentContext";

const TERMINAL_JOB_STATES = new Set(["completed", "failed", "cancelled", "waiting_approval"]);

export default function Approvals() {
  const [items, setItems] = useState([]);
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
      setPermissions(permissionData.items || []);
      setSkillApprovals(skillApprovalData.items || []);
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
    try {
      await api.approvals.reissue(approval.id);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "This approval could not be reissued. Ask Biz again for a fresh one.");
    } finally {
      setBusyId(null);
    }
  };

  const decide = async (approval, decision) => {
    setBusyId(approval.id);
    setError("");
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
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "The approval decision couldn't be saved.");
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
    try {
      await api.skills.decideApproval(approval.id, decision);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "The skill approval couldn't be saved.");
    } finally {
      setBusySkillId(null);
    }
  };

  const deleteApproval = async (approval) => {
    if (!window.confirm("Delete this resolved approval from your history? This cannot be undone.")) return;
    setDeleteBusyId(approval.id);
    setError("");
    setNotice("");
    try {
      await api.approvals.remove(approval.id);
      setItems((current) => current.filter((item) => item.id !== approval.id));
      setRecent((current) => current.filter((item) => item.id !== approval.id));
      setNotice("Approval history item deleted.");
    } catch (requestError) {
      setError(requestError.message || "Approval history couldn't be deleted.");
    } finally {
      setDeleteBusyId(null);
    }
  };

  const displayedItems = [
    ...items,
    ...recent.filter((recentItem) => !items.some((item) => item.id === recentItem.id)),
  ];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 pb-[calc(3rem+env(safe-area-inset-bottom))] sm:px-8 sm:py-12">
      <div className="mb-7 flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/[0.15] text-primary">
          <ShieldCheck className="h-5 w-5" strokeWidth={1.8} />
        </span>
        <div>
          <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.03em]">Approvals</h1>
          <p className="mt-1 text-sm text-muted-foreground">Review pending requests and see past tool decisions.</p>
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
          <h2 className="text-sm font-semibold">Skills awaiting approval</h2>
          {skillApprovals.map((approval) => (
            <article key={approval.id} className="biz-glass rounded-[24px] p-4 sm:p-5">
              <p className="text-sm font-medium">
                {approval.action === "install" ? "Install" : "Enable"} skill: {approval.name}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Requested tools: {(approval.tools || []).map(cleanLabel).join(", ")}. Tool permissions and per-action approvals still apply.
              </p>
              {approval.markdown && (
                <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border/70 bg-background/70 p-3 text-xs">
                  {approval.markdown}
                </pre>
              )}
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  disabled={busySkillId === approval.id}
                  onClick={() => decideSkill(approval, "approved")}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {busySkillId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  Approve skill
                </button>
                <button
                  type="button"
                  disabled={busySkillId === approval.id}
                  onClick={() => decideSkill(approval, "denied")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  Deny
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
          {displayedItems.map((approval) => {
            const job = jobs[approval.id];
            const decision = decisions[approval.id];
            const pending = approval.status === "pending" && new Date(approval.expires_at) > new Date();
            const resolved = approval.can_delete === true;
            return (
              <article key={approval.id} className="biz-glass rounded-[24px] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-[15px] font-medium">{cleanLabel(approval.description)}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {cleanLabel(approval.tool_name || approval.tool_id) || "Biz action"} · Expires {new Date(approval.expires_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
                      {humanStatus(job?.status || (pending ? "pending" : approval.status === "pending" ? "expired" : approval.status))}
                    </span>
                    {resolved && (
                      <button
                        type="button"
                        aria-label={`Delete approval history: ${approval.description}`}
                        title="Delete resolved approval"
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
                    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">
                      {approval.input.content}
                    </pre>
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

                {!decision && !pending && (approval.status === "expired" || approval.status === "pending") && approval.execution_status === "pending_approval" && (
                  <div className="mt-4">
                    <p className="mb-2 text-xs text-muted-foreground">This approval expired before you decided. Nothing ran. Reissue the exact same action for a fresh decision window.</p>
                    <button type="button" disabled={busyId === approval.id} onClick={() => reissue(approval)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      {busyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Reissue approval
                    </button>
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
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyId === approval.id ||
                          (approval.tool_id?.startsWith("computer_") &&
                            (computerAgentStatus !== "connected" || !computerPreviews[approval.id]?.screenshot?.data))}
                        onClick={() => decide(approval, "approved")}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                      >
                        {busyId === approval.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyId === approval.id}
                        onClick={() => decide(approval, "denied")}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        Deny
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
