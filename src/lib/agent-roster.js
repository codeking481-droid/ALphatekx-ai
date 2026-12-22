// Agent roster model for the Agents control room.
//
// The roster is derived from APIs that already exist today — the
// portfolio/control-room aggregation (projects, automations, workflows,
// background jobs, approvals queue), active jobs, approvals and the
// project list — so the page is truthful before any dedicated agents
// backend lands. When a future `/api/agents/roster` slice is merged its
// payload is normalised and merged over the derived roster (backend
// status/proof wins); a 404 or any failure simply keeps the derived
// view. Nothing here invents work: an agent is only "working" when a
// real background/active job says so, and proof only appears when a
// ledger, run or approval actually carries it.
//
// Display fields never carry raw ids: every human-facing string goes
// through cleanText(), which strips UUIDs, long hex tokens and
// snake_case tool ids. Internal keys (for React/selection and for
// calling existing pause/run routes) are kept separate from display.

import { cleanLabel } from "./clean-label.js";

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_TOKEN_RE = /\b[0-9a-f]{24,}\b/gi;

export function cleanText(value, max = 280) {
  const cleaned = cleanLabel(String(value ?? ""))
    .replace(UUID_RE, "")
    .replace(LONG_TOKEN_RE, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trim()}…` : cleaned;
}

function looksLikeId(value) {
  const text = String(value ?? "").trim();
  return !text || UUID_RE.test(text) || /^[0-9a-f]{16,}$/i.test(text) ||
    /^[a-z]+(?:[_-][a-z0-9]+){2,}$/i.test(text) && !/\s/.test(text);
}

export function displayName(value, fallback) {
  const name = cleanText(value, 90);
  return name && !looksLikeId(value) ? name : fallback;
}

const STATUS = {
  working: { label: "Working now", rank: 0 },
  waiting_approval: { label: "Waiting for you", rank: 1 },
  blocked: { label: "Blocked", rank: 2 },
  scheduled: { label: "On schedule", rank: 3 },
  paused: { label: "Paused", rank: 4 },
  idle: { label: "Ready", rank: 5 },
  done: { label: "Finished", rank: 6 },
};

export function statusLabel(status) {
  return STATUS[status]?.label || "Ready";
}

function normaliseStatus(value) {
  const status = String(value || "").toLowerCase().replace(/[\s-]+/g, "_");
  if (["working", "running", "active_job", "in_progress", "busy"].includes(status)) return "working";
  if (["waiting_approval", "awaiting_approval", "needs_approval", "pending_approval"].includes(status)) return "waiting_approval";
  if (["blocked", "failed", "error", "approval_expired", "expired"].includes(status)) return "blocked";
  if (["scheduled", "active", "queued", "due"].includes(status)) return "scheduled";
  if (["paused", "draft"].includes(status)) return "paused";
  if (["done", "completed", "finished", "success"].includes(status)) return "done";
  return "idle";
}

function isoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function proofFromLedger(ledger) {
  if (!ledger || typeof ledger !== "object") return null;
  const evidence = Array.isArray(ledger.evidence) ? ledger.evidence : [];
  const first = evidence.find((item) => item?.summary || item?.description);
  const verified = Number(ledger.progress?.verified);
  const total = Number(ledger.progress?.total);
  const parts = [];
  if (Number.isFinite(verified) && Number.isFinite(total) && total > 0) {
    parts.push(`${verified} of ${total} steps verified`);
  }
  if (first) parts.push(cleanText(first.summary || first.description, 180));
  if (!parts.length && ledger.verdict === "done") parts.push("Finished with evidence on record");
  return parts.length ? parts.join(" · ") : null;
}

function verdictLabel(verdict, status = null) {
  // A recurring series can have a done last run while more runs are
  // still scheduled. Say that plainly instead of implying the last
  // run itself is still in progress.
  if (verdict === "partial") {
    return status === "scheduled" ? "Series scheduled" : "Series in progress";
  }
  return { done: "Done · proven", blocked: "Blocked" }[verdict] || null;
}

const READY_NOW_RE = /^(ready when you are|ready to be called|ready —|ready$)/i;

function canonicalNow(status, now, blocker = null) {
  const text = cleanText(now, 220) || null;
  if (status === "blocked") {
    if (!text || READY_NOW_RE.test(text)) {
      return cleanText(blocker?.message, 220) || "Blocked — see the blocker below";
    }
  }
  if (status === "waiting_approval" && (!text || READY_NOW_RE.test(text))) {
    return "Paused at an approval checkpoint — nothing runs until you decide";
  }
  return text;
}

export function lastRunLabel(status) {
  return {
    done: "Done", completed: "Done", success: "Done",
    running: "In progress", queued: "Queued",
    waiting_approval: "Waiting for approval", blocked: "Blocked",
    failed: "Failed", skipped: "Skipped", cancelled: "Cancelled",
  }[String(status || "").toLowerCase()] || null;
}

function proofParts(proof) {
  if (!proof) return {};
  if (typeof proof === "string") return { summary: proof };
  if (typeof proof !== "object") return {};
  const reference = typeof proof.reference === "string" ? proof.reference : "";
  return {
    summary: proof.summary || proof.description || null,
    kind: proof.kind || null,
    at: proof.completed_at || proof.completedAt || proof.recorded_at || proof.recordedAt || null,
    referenceLabel: /^https?:\/\//i.test(reference)
      ? "Source link on record"
      : reference.startsWith("conversation:")
        ? "Conversation proof on record"
        : reference ? "Reference on record" : null,
  };
}

function liveApprovalCount(rows, now = new Date()) {
  return (Array.isArray(rows) ? rows : []).filter((item) => {
    const status = item.effective_status || item.effectiveStatus || item.status;
    if (status !== "pending") return false;
    const expires = item.expires_at || item.expiresAt;
    if (expires && new Date(expires).getTime() <= now.getTime()) return false;
    if (item.execution_status && item.execution_status !== "pending_approval") return false;
    if (item.agent_status && !["running", "waiting_approval", "blocked"].includes(item.agent_status)) return false;
    return true;
  }).length;
}

function baseAgent(fields) {
  return {
    key: fields.key,
    kind: fields.kind, // lead | specialist | project | standing
    name: fields.name,
    role: cleanText(fields.role, 160),
    status: fields.status || "idle",
    statusText: fields.statusText || statusLabel(fields.status || "idle"),
    now: cleanText(fields.now, 220) || null,
    next: cleanText(fields.next, 220) || null,
    proof: cleanText(fields.proof, 260) || null,
    proofKind: cleanText(fields.proofKind, 60) || null,
    proofAt: isoOrNull(fields.proofAt),
    proofReferenceLabel: cleanText(fields.proofReferenceLabel, 80) || null,
    verdict: fields.verdict || null,
    progressPercent: Number.isFinite(fields.progressPercent)
      ? Math.max(0, Math.min(100, Math.round(fields.progressPercent))) : null,
    progressLabel: cleanText(fields.progressLabel, 80) || null,
    projectName: fields.projectName ? displayName(fields.projectName, null) : null,
    scheduleLabel: cleanText(fields.scheduleLabel, 90) || null,
    nextRunAt: isoOrNull(fields.nextRunAt),
    lastRunAt: isoOrNull(fields.lastRunAt),
    lastRunStatus: fields.lastRunStatus ? lastRunLabel(fields.lastRunStatus) : null,
    updatedAt: isoOrNull(fields.updatedAt),
    approvals: Number(fields.approvals) || 0,
    approvalsKnown: fields.approvalsKnown === true,
    expiredApprovals: Number(fields.expiredApprovals) || 0,
    blocker: fields.blocker
      ? { kind: fields.blocker.kind || null, message: cleanText(fields.blocker.message, 220), next: cleanText(fields.blocker.next, 220) || null }
      : null,
    // Internal routing only — ids are never rendered as text.
    backendId: fields.backendId || null,
    expiredAssignments: Array.isArray(fields.expiredAssignments) ? fields.expiredAssignments : [],
    // Internal routing only — never rendered as text.
    automationId: fields.automationId || null,
    conversationId: fields.conversationId || null,
    href: fields.href || null,
    takeoverHref: fields.takeoverHref || null,
  };
}

/**
 * Normalise a future backend roster payload. Accepts
 * `{ agents: [...] }`, `{ items: [...] }` or a bare array, with
 * camelCase or snake_case fields. Returns [] for anything else so the
 * caller can fall back to the derived roster.
 */
export function normaliseBackendRoster(payload) {
  const rows = Array.isArray(payload) ? payload
    : Array.isArray(payload?.agents) ? payload.agents
    : Array.isArray(payload?.items) ? payload.items
    : [];
  return rows
    .filter((row) => row && typeof row === "object")
    .map((row, index) => {
      const kind = row.kind === "manager" ? "lead" : row.kind === "project" ? "project" : ["lead", "specialist", "standing"].includes(row.kind) ? row.kind : "specialist";
      const counts = {
        running: Number(row.running_count) || 0,
        ready: Number(row.ready_count) || 0,
        waiting: Number(row.waiting_approval_count ?? row.pending_approvals ?? row.pendingApprovals) || 0,
        expired: Number(row.expired_approval_count ?? row.expired_approvals ?? row.expiredApprovals) || 0,
        blocked: Number(row.blocked_count) || 0,
        failed: Number(row.failed_count) || 0,
      };
      let status = normaliseStatus(row.effective_status || row.effectiveStatus || row.status || row.state);
      // Agent status = availability for new work. Expired/blocked/
      // failed assignments block only that paused work (kept below as
      // an attention blocker with a reissue/dismiss path); they must
      // never pin the reusable agent Blocked forever. A stale backend
      // "blocked" derived only from such counts is downgraded too.
      if (status !== "paused" && status !== "working") {
        if (counts.waiting > 0) status = "waiting_approval";
        else if (status === "blocked") status = counts.ready > 0 ? "scheduled" : "idle";
        else if (counts.ready > 0 && status === "idle") status = "scheduled";
      }
      const proof = proofParts(row.proof || row.last_proof || row.lastProof ||
        row.last_result || row.lastResult || row.evidence);
      const explicitApprovals = row.pending_approvals ?? row.pendingApprovals ??
        row.waiting_approval_count ?? row.approvals?.length;
      return baseAgent({
        key: `backend:${row.id || row.agent_id || row.slug || index}`,
        kind,
        name: displayName(row.name || row.title, kind === "project" ? "Project agent" : "Biz agent"),
        role: row.role || row.description || row.purpose || "Works for you in the background",
        status,
        now: canonicalNow(status,
          // A stale backend "Blocked — approval expired" now-line must
          // not survive the availability downgrade above.
          (status !== "blocked" && /blocked — approval expired/i.test(String(row.now || ""))
            ? null : row.now) ||
          row.current_task || row.currentTask || row.activity || row.progress?.message ||
          (status === "waiting_approval" ? "Paused at an approval checkpoint — nothing runs until you decide"
            : status === "scheduled" && counts.ready ? "Ready assignment queued for the runner"
            : status === "idle" ? "Ready when you are" : null),
          row.blocker || (counts.expired
            ? { kind: "approval_expired", message: `${counts.expired} expired approval${counts.expired === 1 ? "" : "s"} — that paused work did not run.` }
            : { message: row.latest_blocked_reason || row.latest_error || "An assignment needs you." })),
        next: row.next || row.next_action || row.nextAction ||
          (status === "waiting_approval" ? "Approve or decline the exact assignment"
            : counts.expired ? "Reissue the exact assignment or dismiss it — expired is not pending"
            : null),
        proof: proof.summary,
        proofKind: proof.kind,
        proofAt: proof.at || row.last_proof_at || row.lastProofAt,
        proofReferenceLabel: proof.referenceLabel,
        verdict: verdictLabel(row.verdict || row.ledger?.verdict, status),
        progressPercent: row.progress?.percent ?? row.progress_percent,
        progressLabel: row.progress?.label,
        projectName: row.project_name || row.projectName || row.project?.name,
        scheduleLabel: row.schedule_label || row.scheduleLabel,
        nextRunAt: row.next_run_at || row.nextRunAt,
        lastRunAt: row.last_run_at || row.lastRunAt || row.last_proof_at || row.lastProofAt || proof.at || row.last_result?.completedAt,
        lastRunStatus: row.last_run_status || row.lastRunStatus || (proof.summary ? "completed" : null),
        updatedAt: row.heartbeat_at || row.heartbeatAt || row.updated_at || row.updatedAt,
        approvals: explicitApprovals ?? (Array.isArray(payload?.pending_approvals)
          ? payload.pending_approvals.filter((a) => a.agent_id === row.id &&
              a.status === "waiting_approval" && a.approval_status === "pending").length
          : undefined),
        approvalsKnown: explicitApprovals !== undefined || Array.isArray(payload?.pending_approvals),
        expiredApprovals: counts.expired,
        backendId: row.id || row.agent_id || null,
        blocker: row.blocker || (counts.expired || counts.blocked
          ? {
              kind: counts.expired ? "approval_expired" : "blocked",
              message: counts.expired
                ? `${counts.expired} expired approval${counts.expired === 1 ? "" : "s"} — that paused work did not run. This agent is still available for new work.`
                : row.latest_blocked_reason || row.latest_error || "An assignment is blocked.",
              next: counts.expired ? "Reissue the exact assignment or dismiss it. Expired approvals are not pending and never count under Approve." : "Resolve that assignment or dismiss it; this agent can still take new work.",
            }
          : status === "waiting_approval"
            ? { kind: "approval", message: "An assignment is waiting for your exact approval.", next: "Approve or decline it; nothing runs until you decide." }
            : null),
        automationId: row.automation_id || row.automationId || null,
        conversationId: row.conversation_id || row.conversationId || null,
        href: typeof row.href === "string" && row.href.startsWith("/") ? row.href : null,
        takeoverHref: typeof (row.takeover_href || row.takeoverHref) === "string" &&
          (row.takeover_href || row.takeoverHref).startsWith("/")
          ? (row.takeover_href || row.takeoverHref) : null,
      });
    });
}

/**
 * Build the full roster from existing API payloads. Every argument is
 * optional; missing/failed sources degrade to an honest smaller roster
 * (core specialists are always listed as Ready, never as working).
 */
export function buildAgentRoster({
  portfolio = null,
  activeJobs = [],
  approvals = [],
  approvalsCounts = null,
  projects = [],
  backendRoster = null,
} = {}) {
  const background = Array.isArray(portfolio?.background) ? portfolio.background : [];
  const automations = Array.isArray(portfolio?.automations) ? portfolio.automations : [];
  const workflows = Array.isArray(portfolio?.workflows) ? portfolio.workflows : [];
  const portfolioProjects = Array.isArray(portfolio?.projects) ? portfolio.projects : [];
  const approvalsQueue = Array.isArray(portfolio?.approvalsQueue) ? portfolio.approvalsQueue : [];
  const summary = portfolio?.summary || {};
  const jobs = Array.isArray(activeJobs) ? activeJobs : [];
  const approvalRows = Array.isArray(approvals) ? approvals : [];
  // Project list carries task counts; the portfolio copy carries the
  // ledger/proof. Merge both so a project agent shows real proof.
  const portfolioById = new Map(portfolioProjects.map((project) => [project.id, project]));
  const projectRows = (Array.isArray(projects) && projects.length ? projects : portfolioProjects)
    .map((project) => ({ ...portfolioById.get(project.id), ...project,
      ledger: project.ledger || portfolioById.get(project.id)?.ledger || null,
      nextAction: project.nextAction || portfolioById.get(project.id)?.nextAction || null }));

  const runningJobs = jobs.filter((job) => job.status === "running");
  const queuedJobs = jobs.filter((job) => job.status === "queued");
  const waitingJobs = jobs.filter((job) => job.status === "waiting_approval");
  const backgroundWorking = background.filter((job) => ["running", "queued"].includes(job.status));
  const backgroundWaiting = background.filter((job) => job.status === "waiting_approval");
  const backgroundBlocked = background.filter((job) => job.status === "blocked");
  // APPROVE is live/decidable only. Expired stored-pending rows never
  // inflate it; every source below uses that same definition.
  const pendingApprovals = Math.max(
    Number(summary.pendingApprovals) || 0,
    Number(approvalsCounts?.pending) || 0,
    approvalsQueue.filter((item) => liveApprovalCount([item]) === 1).length,
    liveApprovalCount(approvalRows),
  );

  const expiredApprovals = Math.max(
    Number(summary.expiredApprovals) || 0,
    Number(approvalsCounts?.expired) || 0,
    Array.isArray(portfolio?.expiredApprovalsQueue) ? portfolio.expiredApprovalsQueue.length : 0,
    approvalRows.filter((item) => {
      const status = item.effective_status || item.effectiveStatus || item.status;
      const expires = item.expires_at || item.expiresAt;
      const expired = status === "expired" ||
        (status === "pending" && expires && new Date(expires).getTime() <= Date.now());
      // Only expired approvals that can still be reissued/dismissed
      // count; ended-task history must not pin the lead agent.
      const actionable = (!item.execution_status || item.execution_status === "pending_approval") &&
        (!item.agent_status || ["running", "waiting_approval", "blocked"].includes(item.agent_status));
      return expired && actionable;
    }).length,
  );

  const liveJob = runningJobs[0] || queuedJobs[0] || null;
  // Expired/blocked background work needs the owner (blocker below)
  // but does not make the lead agent unavailable for new work.
  const leadStatus = runningJobs.length || backgroundWorking.length ? "working"
    : pendingApprovals > 0 || waitingJobs.length || backgroundWaiting.length ? "waiting_approval"
    : automations.some((item) => item.status === "active") ? "scheduled"
    : "idle";
  const leadNow = liveJob
    ? cleanText(liveJob.progress?.message || liveJob.message, 220)
    : backgroundWorking[0]
      ? cleanText(backgroundWorking[0].progressMessage || backgroundWorking[0].message, 220)
      : null;

  const agents = [
    baseAgent({
      key: "lead:biz",
      kind: "lead",
      name: "Biz",
      role: "Your lead agent — plans the work, calls the specialists, and reports back with proof",
      status: leadStatus,
      now: canonicalNow(leadStatus, leadNow || (leadStatus === "waiting_approval"
        ? "Paused at an approval checkpoint — nothing runs until you decide"
        : leadStatus === "scheduled"
          ? "Standing work is on schedule"
          : "Ready when you are")),
      next: pendingApprovals > 0
        ? `Review ${pendingApprovals} live approval${pendingApprovals === 1 ? "" : "s"} to unblock paused work`
        : expiredApprovals > 0
          ? `Reissue or dismiss ${expiredApprovals} expired approval${expiredApprovals === 1 ? "" : "s"} — expired is not pending`
          : summary.nextRunName
            ? `Next standing run: ${cleanText(summary.nextRunName, 90)}`
            : "Give Biz a task in chat, or set standing work in Automations",
      approvals: pendingApprovals,
      expiredApprovals,
      blocker: expiredApprovals > 0 ? {
        kind: "approval_expired",
        message: `${expiredApprovals} expired approval${expiredApprovals === 1 ? "" : "s"} — that paused work did not run. Biz is still available for new work.`,
        next: "Reissue the exact action or dismiss it in Approvals. Expired approvals are not pending and never count under Approve.",
      } : backgroundBlocked[0]?.blocker || null,
      conversationId: liveJob?.conversation_id || null,
      href: "/",
      takeoverHref: liveJob?.conversation_id ? `/c/${liveJob.conversation_id}` : "/",
      updatedAt: liveJob?.updated_at || backgroundWorking[0]?.updatedAt,
    }),
    baseAgent({
      key: "specialist:research",
      kind: "specialist",
      name: "Research & Reasoning",
      role: "Reads, reasons, writes and checks — one bounded task at a time, from real sources",
      status: runningJobs.length ? "working" : "idle",
      now: runningJobs.length ? "Supporting the task Biz is running now" : "Ready to be called by Biz",
      next: "Biz calls this specialist automatically when a task needs depth",
      href: "/",
      takeoverHref: "/",
    }),
    baseAgent({
      key: "specialist:execution",
      kind: "specialist",
      name: "Execution",
      role: "Runs one approved tool step at a time — sends, posts and purchases always wait for you",
      status: pendingApprovals > 0 ? "waiting_approval" : runningJobs.length ? "working" : "idle",
      now: pendingApprovals > 0
        ? "Holding an exact action for your approval"
        : runningJobs.length ? "Running approved steps for the current task" : "Ready — nothing runs without approval",
      next: pendingApprovals > 0 ? "Approve or decline the exact action in Approvals" : null,
      approvals: pendingApprovals,
      href: "/approvals",
      takeoverHref: "/approvals",
    }),
  ];

  // Project agents: one per project, status rolled up from the standing
  // work and background jobs that belong to that project.
  for (const project of projectRows) {
    const projectId = project.id;
    const name = displayName(project.name, "Project");
    const ownAutomations = automations.filter((item) => item.projectId === projectId);
    const ownWorkflows = workflows.filter((item) => item.projectId === projectId);
    const ownBackground = background.filter((job) => job.projectId === projectId);
    const ledger = project.ledger || null;
    const taskCount = Number(project.task_count);
    const completedCount = Number(project.completed_task_count);
    const status = ownBackground.some((job) => ["running", "queued"].includes(job.status)) ? "working"
      : ownBackground.some((job) => job.status === "waiting_approval") ? "waiting_approval"
      : [...ownAutomations, ...ownWorkflows].some((item) => item.status === "active") ? "scheduled"
        : [...ownAutomations, ...ownWorkflows].length &&
            [...ownAutomations, ...ownWorkflows].every((item) => item.status === "paused") ? "paused"
        : "idle";
    const standing = ownAutomations.length + ownWorkflows.length;
    agents.push(baseAgent({
      key: `project:${projectId}`,
      kind: "project",
      name: `${name} agent`,
      role: cleanText(project.description, 160) ||
        `Keeps ${name} moving — its tasks, standing work and proof in one place`,
      status,
      now: ownBackground.find((job) => ["running", "queued", "waiting_approval"].includes(job.status))
        ? cleanText(ownBackground.find((job) => ["running", "queued", "waiting_approval"].includes(job.status)).progressMessage ||
            ownBackground.find((job) => ["running", "queued", "waiting_approval"].includes(job.status)).message, 220)
        : standing
          ? `${standing} standing job${standing === 1 ? "" : "s"} attached to this project`
          : Number.isFinite(taskCount) && taskCount > 0
            ? `${completedCount || 0} of ${taskCount} tasks recorded complete`
            : "No standing work yet — attach an automation to this project",
      next: project.nextAction || ledger?.nextAction ||
        (standing ? "Standing work continues on schedule" : "Open the project to add tasks or standing work"),
      proof: proofFromLedger(ledger),
      verdict: verdictLabel(ledger?.verdict, status),
      progressPercent: ledger?.progress?.percent ??
        (Number.isFinite(taskCount) && taskCount > 0
          ? Math.round(((completedCount || 0) / taskCount) * 100) : null),
      progressLabel: Number.isFinite(taskCount) && taskCount > 0
        ? `${completedCount || 0}/${taskCount} tasks` : null,
      projectName: name,
      blocker: ownBackground.find((job) => job.blocker)?.blocker ||
        [...ownAutomations, ...ownWorkflows].find((item) => item.blocker)?.blocker || null,
      href: "/projects",
      takeoverHref: "/projects",
    }));
  }

  // Standing agents: each automation/workflow is a named agent that
  // keeps working while the owner is away.
  for (const item of [...automations, ...workflows]) {
    const isAutomation = item.kind !== "workflow";
    const last = item.lastResult || null;
    const status = item.progress?.running ? "working"
      : item.blocker?.kind === "approval" ? "waiting_approval"
      : item.blocker && item.status === "active" &&
          !["overdue", "approval_expired"].includes(item.blocker.kind) ? "blocked"
      : item.status === "active" ? "scheduled"
      : item.status === "completed" ? "done"
      : "paused";
    agents.push(baseAgent({
      key: `${isAutomation ? "automation" : "workflow"}:${item.id}`,
      kind: "standing",
      name: displayName(item.name, isAutomation ? "Standing automation" : "Standing workflow"),
      role: cleanText(item.task, 180) ||
        (isAutomation ? "Runs on schedule in the background" : "Runs its approved steps on schedule"),
      status,
      now: canonicalNow(status, item.progress?.running
        ? "Running now in the background"
        : item.overdue
          ? "Due now — the worker will run it or reschedule a stale slot"
          : status === "scheduled"
            ? "Series scheduled — waiting for the next run"
            : item.progress?.label || null, item.blocker),
      next: item.blocker?.next || item.ledger?.nextAction ||
        (item.status === "active" ? "Next run on schedule" : "Resume it to continue on schedule"),
      proof: last?.summary
        ? cleanText(last.summary, 240)
        : last?.status === "done" ? "Last run completed; run record on file"
        : proofFromLedger(item.ledger),
      proofAt: last?.status === "done" ? last.completedAt : null,
      verdict: verdictLabel(item.ledger?.verdict, status),
      progressPercent: item.progress?.percent,
      progressLabel: last && item.progress?.label?.startsWith("Last run")
        ? `Last run: ${lastRunLabel(last.status) || last.status}`
        : item.progress?.label,
      projectName: item.projectName,
      scheduleLabel: item.scheduleLabel,
      nextRunAt: item.status === "active" ? item.nextRunAt : null,
      lastRunAt: last?.completedAt || last?.startedAt,
      lastRunStatus: last?.status,
      approvals: Array.isArray(item.approvals) ? liveApprovalCount(item.approvals) : 0,
      blocker: item.blocker && item.blocker.kind !== "paused" ? item.blocker : null,
      automationId: isAutomation ? item.id : null,
      href: "/automations",
      takeoverHref: "/automations",
    }));
  }

  // Merge a future backend roster over the derived one: same-name
  // agents take the backend's live fields; new backend agents join.
  const backendAgents = normaliseBackendRoster(backendRoster);
  const expiredAssignmentRows = Array.isArray(backendRoster?.expired_assignments)
    ? backendRoster.expired_assignments : [];
  for (const backendAgent of backendAgents) {
    backendAgent.expiredAssignments = expiredAssignmentRows
      .filter((item) => item.agent_id && item.agent_id === backendAgent.backendId)
      .map((item) => ({ id: item.id, title: cleanText(item.title, 120) || "Expired assignment" }));
    if (backendAgent.expiredAssignments.length) {
      backendAgent.expiredApprovals = Math.max(
        backendAgent.expiredApprovals || 0, backendAgent.expiredAssignments.length);
    }
  }
  for (const backendAgent of backendAgents) {
    const match = agents.find((agent) =>
      agent.name.toLowerCase() === backendAgent.name.toLowerCase() ||
      (backendAgent.automationId && agent.automationId === backendAgent.automationId));
    if (match) {
      const severity = { working: 0, waiting_approval: 1, blocked: 2, scheduled: 3, paused: 4, idle: 5, done: 6 };
      const status = severity[backendAgent.status] <= severity[match.status]
        ? backendAgent.status : match.status;
      Object.assign(match, {
        status,
        statusText: statusLabel(status),
        now: canonicalNow(status, backendAgent.now || match.now,
          backendAgent.blocker || match.blocker),
        next: backendAgent.next || match.next,
        proof: backendAgent.proof || match.proof,
        proofKind: backendAgent.proofKind || match.proofKind,
        proofAt: backendAgent.proofAt || match.proofAt,
        proofReferenceLabel: backendAgent.proofReferenceLabel || match.proofReferenceLabel,
        verdict: (backendAgent.verdict || match.verdict) === "Series in progress" && status === "scheduled"
          ? "Series scheduled" : backendAgent.verdict || match.verdict,
        progressPercent: backendAgent.progressPercent ?? match.progressPercent,
        progressLabel: backendAgent.progressLabel || match.progressLabel,
        approvals: backendAgent.approvalsKnown ? backendAgent.approvals : match.approvals,
        expiredApprovals: Math.max(match.expiredApprovals || 0, backendAgent.expiredApprovals || 0),
        backendId: backendAgent.backendId || match.backendId,
        expiredAssignments: backendAgent.expiredAssignments?.length
          ? backendAgent.expiredAssignments : match.expiredAssignments,
        lastRunAt: backendAgent.lastRunAt || match.lastRunAt,
        lastRunStatus: backendAgent.lastRunStatus || match.lastRunStatus,
        blocker: backendAgent.blocker || match.blocker,
        conversationId: backendAgent.conversationId || match.conversationId,
        takeoverHref: backendAgent.takeoverHref || match.takeoverHref,
        updatedAt: backendAgent.updatedAt || match.updatedAt,
      });
    } else {
      agents.push(backendAgent);
    }
  }

  agents.sort((a, b) =>
    (STATUS[a.status].rank - STATUS[b.status].rank) ||
    ({ lead: 0, project: 1, standing: 2, specialist: 3 }[a.kind] -
     { lead: 0, project: 1, standing: 2, specialist: 3 }[b.kind]) ||
    a.name.localeCompare(b.name));

  return {
    agents,
    summary: {
      total: agents.length,
      working: agents.filter((agent) => agent.status === "working").length,
      needsYou: agents.filter((agent) =>
        ["waiting_approval", "blocked"].includes(agent.status) ||
        (agent.blocker && !["paused", "overdue"].includes(agent.blocker.kind))).length,
      pendingApprovals,
      expiredApprovals,
      blockedAgents: agents.filter((agent) => agent.status === "blocked").length,
      waitingAgents: agents.filter((agent) => agent.status === "waiting_approval").length,
      projects: agents.filter((agent) => agent.kind === "project").length,
      standing: agents.filter((agent) => agent.kind === "standing").length,
      nextRunAt: isoOrNull(summary.nextRunAt),
      nextRunName: summary.nextRunName ? displayName(summary.nextRunName, null) : null,
      generatedAt: isoOrNull(portfolio?.generatedAt),
      source: backendAgents.length ? "roster" : "derived",
    },
  };
}

export const AGENT_FILTERS = [
  { id: "all", label: "All agents" },
  { id: "working", label: "Working" },
  { id: "needs-you", label: "Needs you" },
  { id: "projects", label: "Projects" },
  { id: "standing", label: "Standing" },
  { id: "ready", label: "Ready" },
];

export function filterAgents(agents, filter = "all", query = "") {
  const needle = String(query || "").trim().toLowerCase();
  return (agents || []).filter((agent) => {
    const matchesFilter = filter === "all" ? true
      : filter === "working" ? agent.status === "working"
      : filter === "needs-you" ? ["waiting_approval", "blocked"].includes(agent.status) ||
          Boolean(agent.blocker && !["paused", "overdue"].includes(agent.blocker.kind))
      : filter === "projects" ? agent.kind === "project"
      : filter === "standing" ? agent.kind === "standing"
      : filter === "ready" ? ["idle", "scheduled"].includes(agent.status)
      : true;
    if (!matchesFilter) return false;
    if (!needle) return true;
    return [agent.name, agent.role, agent.projectName, agent.now]
      .some((field) => field && field.toLowerCase().includes(needle));
  });
}
