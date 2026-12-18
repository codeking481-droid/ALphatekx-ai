import React, { useEffect, useState } from "react";
import { Check, Loader2, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { useComputerAgent } from "@/components/computer/ComputerAgentContext";
import { cleanLabel, humanStatus } from "@/lib/clean-label";
import { approvalState } from "@/lib/approval-state";

const EDITABLE_TOOL_IDS = new Set([
  "linkedin_post",
  "gmail_send",
  "sheets_append",
  "sheets_update",
  "calendar_create",
  "calendar_delete",
  "computer_click",
  "computer_type",
  "computer_scroll",
  "computer_open_app",
  "computer_open_file",
  "computer_open_url",
  "computer_key",
]);




export default function InlineApprovalCard({ approval, onDecide, onEdit, onDelete, onReissue }) {
  const [editing, setEditing] = useState(false);
  const [editedInput, setEditedInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [beforeScreenshot, setBeforeScreenshot] = useState(null);
  const computerAgent = useComputerAgent();
  const isComputerAction = approval.tool_id?.startsWith("computer_") && approval.tool_id !== "computer_screenshot";
  const isCoderPreview = ["coder_build_project", "github_push", "cloudflare_deploy"].includes(approval.tool_id);
  const canEdit = EDITABLE_TOOL_IDS.has(approval.tool_id) && approval.input;
  const state = approvalState(approval);
  const effectiveStatus = approval.result_partial && approval.execution_status === "completed"
    ? "partial"
    : ["failed", "completed", "cancelled"].includes(approval.execution_status) && approval.status === "approved"
      ? approval.execution_status : state.status;
  const decided = !state.pending;

  useEffect(() => {
    setEditedInput(JSON.stringify(approval.input || {}, null, 2));
  }, [approval.id, approval.input]);

  useEffect(() => {
    let active = true;
    if (!isComputerAction || decided) {
      return () => { active = false; };
    }
    if (computerAgent.status !== "connected") {
      setBeforeScreenshot(null);
      return () => { active = false; };
    }
    computerAgent.request("computer_screenshot", {})
      .then((result) => {
        if (active && ["image/jpeg", "image/png"].includes(result?.screenshot?.mimeType)) {
          setBeforeScreenshot(result.screenshot);
        }
      })
      .catch((requestError) => {
        if (active) setError(requestError.message || "Could not capture the required before-action screenshot.");
      });
    return () => { active = false; };
  }, [approval.id, computerAgent.request, computerAgent.status, decided, isComputerAction]);

  const decide = async (decision) => {
    setBusy(true);
    setError("");
    try {
      let screenshot = null;
      if (decision === "approved" && isComputerAction) {
        if (computerAgent.status !== "connected") {
          throw new Error("Connect the local Biz computer agent before approving this action.");
        }
        const fresh = await computerAgent.request("computer_screenshot", {});
        if (!["image/jpeg", "image/png"].includes(fresh?.screenshot?.mimeType)) {
          throw new Error("A before-action screenshot is required before approval.");
        }
        screenshot = fresh.screenshot;
        setBeforeScreenshot(screenshot);
      }
      await onDecide(approval, decision, screenshot);
    } catch (requestError) {
      setError(requestError.message || "The approval decision couldn't be saved.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!onDelete || !window.confirm(state.deletePrompt)) return;
    setBusy(true);
    setError("");
    try {
      await onDelete(approval);
      setNotice(state.canDismiss ? "Dismissed and deleted. Nothing ran." : "Deleted.");
    } catch (requestError) {
      setError(requestError.message || "This approval couldn't be deleted.");
    } finally {
      setBusy(false);
    }
  };

  const reissue = async () => {
    if (!onReissue) return;
    setBusy(true);
    setError("");
    try {
      await onReissue(approval);
      setNotice("Reissued. You can now approve, reject, or delete it.");
    } catch (requestError) {
      setError(requestError.message || "This approval couldn't be reissued.");
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    setBusy(true);
    setError("");
    try {
      const input = JSON.parse(editedInput);
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("Edit the action as a JSON object.");
      }
      const updated = await onEdit(approval, input);
      setEditedInput(JSON.stringify(updated.input, null, 2));
      setEditing(false);
    } catch (requestError) {
      setError(requestError instanceof SyntaxError
        ? "The edited action must be valid JSON."
        : requestError.message || "The action couldn't be edited.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Approval request" className="biz-glass mt-4 overflow-hidden rounded-[24px]">
      <div className="border-b border-border/70 bg-primary/[0.06] px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 break-words text-[15px] font-semibold text-foreground">{cleanLabel(approval.tool_name) || "Biz action"}</p>
          <span className="shrink-0 rounded-full border border-primary/30 bg-primary/[0.13] px-2.5 py-1 text-[11px] font-semibold text-primary">
            {decided ? humanStatus(effectiveStatus) : "Approval required"}
          </span>
        </div>
        {cleanLabel(approval.description) && (
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-muted-foreground">{cleanLabel(approval.description)}</p>
        )}
      </div>
      {isComputerAction && (
        <div className="border-b border-border/70 px-3.5 py-3">
          <p className="text-xs font-medium">Screenshot before this action</p>
          {beforeScreenshot?.data ? (
            <img
              src={`data:${beforeScreenshot.mimeType};base64,${beforeScreenshot.data}`}
              alt="Desktop before the proposed computer action"
              className="mt-2 max-h-72 w-full rounded-lg border border-border object-contain"
            />
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              {computerAgent.status === "connected" ? "Capturing screenshot…" : "Pair the local computer agent in Settings to review and approve this action."}
            </p>
          )}
        </div>
      )}
      {approval.preview?.screenshot && (isCoderPreview || !(approval.tool_id === "biz_browser_browse" && ["open", "task", undefined].includes(approval.input?.action))) && (
        <div className="border-b border-border/70 px-3.5 py-3">
          <p className="text-xs font-medium">{isCoderPreview ? "Project preview before this action" : "Biz Computer before this action"}</p>
          <img
            src={approval.preview.screenshot}
            alt={isCoderPreview ? "Static preview of the generated project" : "Biz Computer before opening the requested public webpage"}
            className="mt-2 max-h-72 w-full rounded-lg border border-border object-contain"
          />
        </div>
      )}
      {approval.computerAfter?.screenshot_after?.data && (
        <div className="border-b border-border/70 px-3.5 py-3">
          <p className="text-xs font-medium">Screenshot after the action</p>
          <img
            src={`data:${approval.computerAfter.screenshot_after.mimeType};base64,${approval.computerAfter.screenshot_after.data}`}
            alt="Desktop after the approved computer action"
            className="mt-2 max-h-72 w-full rounded-lg border border-border object-contain"
          />
        </div>
      )}
      {approval.computerAfter?.error?.message && (
        <p role="alert" className="border-b border-border/70 px-3.5 py-3 text-xs text-destructive">
          The local action failed: {approval.computerAfter.error.message}
        </p>
      )}
      {editing && (
        <div className="px-3.5 pt-3">
          <label className="mb-1.5 block text-xs font-medium" htmlFor={`approval-edit-${approval.id}`}>Edit action data</label>
          <textarea
            id={`approval-edit-${approval.id}`}
            value={editedInput}
            onChange={(event) => setEditedInput(event.target.value)}
            rows={Math.min(10, Math.max(4, editedInput.split("\n").length))}
            spellCheck={false}
            className="w-full rounded-lg border border-border bg-background p-2.5 font-mono text-xs text-foreground outline-none focus:ring-2 focus:ring-ring/20"
          />
        </div>
      )}
      {error && <p role="alert" className="mx-3.5 mt-3 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">{error}</p>}
      {notice && <p role="status" className="mx-3.5 mt-3 rounded-xl border border-primary/25 bg-primary/[0.07] px-3 py-2 text-xs">{notice}</p>}
      {(state.expired || state.stale) && (
        <p className="px-3.5 pt-3 text-xs leading-relaxed text-muted-foreground">
          {state.expired
            ? "This approval expired before a decision, so nothing ran. Reissue the exact action or dismiss and delete it."
            : "This approval is stale because its task ended, so nothing will run. Dismiss and delete it, or ask Biz again."}
        </p>
      )}
      {!decided ? (
        <div className="flex flex-wrap gap-2 p-3.5">
          {editing ? (
            <>
              <button type="button" disabled={busy} onClick={saveEdit} className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50">
                {busy && <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />}Save edit
              </button>
              <button type="button" disabled={busy} onClick={() => setEditing(false)} className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground disabled:opacity-50">Cancel edit</button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy || (isComputerAction && (!beforeScreenshot?.data || computerAgent.status !== "connected"))}
                onClick={() => decide("approved")}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-[13px] font-bold text-[#04120b] transition-opacity disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}Approve
              </button>
              <button type="button" disabled={busy} onClick={() => decide("denied")} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50">
                <X className="h-3.5 w-3.5" />Reject
              </button>
              {onDelete && (
                <button type="button" disabled={busy} onClick={remove} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-destructive/30 px-3.5 py-2 text-[13px] font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50">
                  <Trash2 className="h-3.5 w-3.5" />Dismiss &amp; delete
                </button>
              )}
              {canEdit && (
                <button type="button" disabled={busy} onClick={() => setEditing(true)} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50">
                  <Pencil className="h-3.5 w-3.5" />Edit
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="px-3.5 py-3">
          {!(effectiveStatus === "completed" || effectiveStatus === "partial") && (
            <p role="status" className="text-xs text-muted-foreground">
              {effectiveStatus === "approved" ? "Approved. Biz is continuing the action." :
                effectiveStatus === "denied" ? "Rejected. Nothing ran." :
                  effectiveStatus === "awaiting_local_agent" ? "Approved. Waiting for your computer to run it." :
                  effectiveStatus === "failed" ? "This action failed. Biz has recorded why." :
                  effectiveStatus === "deleted" ? "Deleted. Nothing ran from this approval." :
                  humanStatus(effectiveStatus)}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {state.expired && state.canReissue && onReissue && (
              <button type="button" disabled={busy} onClick={reissue} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-[13px] font-bold text-[#04120b] disabled:opacity-50">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}Reissue approval
              </button>
            )}
            {state.canDelete && onDelete && effectiveStatus !== "deleted" && (
              <button type="button" disabled={busy} onClick={remove} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-destructive/30 px-3.5 py-2 text-[13px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}{state.deleteLabel}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
