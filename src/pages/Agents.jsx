import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle, ArrowUpRight, BadgeCheck, Bot, Brain, CalendarClock,
  CheckCircle2, ChevronRight, FolderKanban, Hand, Loader2, Pause, Play,
  RefreshCw, Search, ShieldCheck, Wrench, X, Zap,
} from "lucide-react";
import { api } from "@/api/client";
import { AGENT_FILTERS, buildAgentRoster, filterAgents } from "@/lib/agent-roster";
import { cn } from "@/lib/utils";

// Agents control room. One screen at every size: header + summary +
// filters stay put, the roster scrolls inside its own column, and the
// selected agent's detail is a side inspector on desktop / a bottom
// sheet on phones. Data comes from existing APIs (portfolio, active
// jobs, approvals, projects); a future /api/agents/roster payload is
// merged when present and silently ignored when it is not merged yet.
// Deep green is rationed: live dot, selected ring, progress and the
// single primary Take over action. Everything else is warm neutral.

const KIND = {
  lead: { label: "Lead agent", icon: Bot },
  specialist: { label: "Specialist", icon: Brain },
  project: { label: "Project agent", icon: FolderKanban },
  standing: { label: "Standing agent", icon: Zap },
};

const STATUS_DOT = {
  working: "bg-[#1E7A4F] biz-live-dot",
  waiting_approval: "bg-amber-500",
  blocked: "bg-destructive",
  scheduled: "bg-foreground/35",
  paused: "bg-foreground/20",
  idle: "bg-foreground/20",
  done: "bg-foreground/35",
};

function initials(name) {
  const words = String(name || "Biz").replace(/\bagent$/i, "")
    .split(/[^A-Za-z0-9]+/).filter(Boolean);
  return words.slice(0, 2).map((word) => word[0].toUpperCase()).join("") || "B";
}

function fmtNextRun(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const weekday = date.toLocaleDateString([], { weekday: "short" });
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    .replace(/\s/g, "").toLowerCase();
  return `${weekday} ${time}`;
}

function fmtTime(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString([], {
    weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit",
  });
}

function StatusPill({ agent }) {
  return (
    <span className={cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
      agent.status === "working"
        ? "border-[#1E7A4F]/45 text-[#1E7A4F] dark:text-[#7BD8A8]"
        : agent.status === "blocked"
          ? "border-destructive/35 text-destructive"
          : "border-border text-muted-foreground",
    )}>
      <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[agent.status])} aria-hidden="true" />
      {agent.statusText}
    </span>
  );
}

function AgentRow({ agent, selected, onSelect }) {
  const KindIcon = KIND[agent.kind]?.icon || Bot;
  return (
    <button
      type="button"
      onClick={() => onSelect(agent.key)}
      aria-current={selected ? "true" : undefined}
      aria-label={`${agent.name}, ${KIND[agent.kind]?.label || "Agent"}, ${agent.statusText}`}
      className={cn(
        "w-full rounded-2xl border px-3.5 py-3 text-left transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected
          ? "border-[#1E7A4F]/55 bg-card dark:bg-[#171B18]"
          : "border-border/60 bg-card/50 hover:bg-accent/50 dark:bg-white/[0.02]",
      )}
    >
      <span className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold",
            agent.kind === "lead"
              ? "bg-[#123528] text-[#d9ffe9] ring-1 ring-inset ring-[#1E7A4F]/40"
              : "bg-muted text-foreground/80 ring-1 ring-inset ring-border/60",
          )}
        >
          {initials(agent.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold tracking-[-0.01em]">
              {agent.name}
            </span>
            <StatusPill agent={agent} />
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
            <KindIcon className="h-3 w-3" aria-hidden="true" />
            {KIND[agent.kind]?.label}
            {agent.projectName && agent.kind === "standing" && (
              <span className="normal-case tracking-normal">· {agent.projectName}</span>
            )}
          </span>
          {agent.now && (
            <span className="mt-1.5 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">
              {agent.now}
            </span>
          )}
          <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
            {agent.approvals > 0 && (
              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {agent.approvals} approval{agent.approvals === 1 ? "" : "s"} waiting
              </span>
            )}
            {agent.scheduleLabel && (
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                {agent.scheduleLabel}
              </span>
            )}
            {agent.progressLabel && <span>{agent.progressLabel}</span>}
            {agent.verdict && <span>{agent.verdict}</span>}
          </span>
          {agent.progressPercent !== null && (
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span
                className="block h-full rounded-full bg-[#1E7A4F]"
                style={{ width: `${agent.progressPercent}%` }}
              />
            </span>
          )}
        </span>
        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground/60 lg:hidden" aria-hidden="true" />
      </span>
    </button>
  );
}

function DetailSection({ title, children }) {
  return (
    <section className="border-t border-border/60 pt-3.5">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {title}
      </h3>
      <div className="mt-1.5 text-[13.5px] leading-relaxed">{children}</div>
    </section>
  );
}

function AgentDetail({ agent, busy, onAutomationAction, onClose = null }) {
  if (!agent) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
        Select an agent to see its live status, proof and controls.
      </div>
    );
  }
  const takeoverLabel = agent.conversationId
    ? "Take over live in chat"
    : agent.kind === "standing" ? "Take over controls"
    : agent.kind === "project" ? "Take over in Projects"
    : "Take over in chat";
  const showApprovals = agent.approvals > 0 || agent.status === "waiting_approval";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div className="flex items-start gap-3.5">
        <span
          aria-hidden="true"
          className={cn(
            "flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-[15px] font-semibold",
            agent.kind === "lead"
              ? "bg-[#123528] text-[#d9ffe9] ring-1 ring-inset ring-[#1E7A4F]/40"
              : "bg-muted text-foreground/80 ring-1 ring-inset ring-border/60",
          )}
        >
          {initials(agent.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[19px] font-semibold leading-tight tracking-[-0.02em]">{agent.name}</h2>
          <p className="mt-0.5 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
            {KIND[agent.kind]?.label}
            {agent.projectName && agent.kind !== "project" ? ` · ${agent.projectName}` : ""}
          </p>
        </div>
        <StatusPill agent={agent} />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close agent details"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            <X className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        )}
      </div>

      <p className="mt-3.5 text-[14px] leading-relaxed text-muted-foreground">{agent.role}</p>

      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          to={agent.takeoverHref || agent.href || "/"}
          aria-label={`${takeoverLabel} — ${agent.name}`}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#123528] px-4 py-2 text-[13px] font-semibold text-[#d9ffe9] ring-1 ring-inset ring-[#1E7A4F]/45 transition-transform active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Hand className="h-4 w-4" aria-hidden="true" />
          Take over
          <ArrowUpRight className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
        </Link>
        {showApprovals && (
          <Link
            to="/approvals"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-foreground/60 px-4 py-2 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Review approvals{agent.approvals > 0 ? ` (${agent.approvals})` : ""}
          </Link>
        )}
        {agent.automationId && agent.status !== "done" && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAutomationAction(agent, "run")}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium hover:bg-muted/60 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" /> Run now
            </button>
            {agent.status === "paused" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAutomationAction(agent, "resume")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium hover:bg-muted/60 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" /> Resume
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAutomationAction(agent, "pause")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium hover:bg-muted/60 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Pause className="h-3.5 w-3.5" aria-hidden="true" /> Pause
              </button>
            )}
          </>
        )}
      </div>
      <p className="mt-2 text-[12px] text-muted-foreground">
        {agent.conversationId
          ? "Take over opens the live conversation — you can redirect Biz or drive the browser yourself, then hand back."
          : "Take over opens the exact place this agent is controlled from. Nothing external runs without your approval."}
      </p>

      <div className="mt-5 space-y-3.5">
        {agent.now && <DetailSection title="Now">{agent.now}</DetailSection>}
        {agent.next && <DetailSection title="Next">{agent.next}</DetailSection>}
        {agent.blocker && (
          <section className="rounded-2xl border border-destructive/25 px-3.5 py-3">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-destructive">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> Blocked
            </h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed">
              {agent.blocker.message}
              {agent.blocker.next && (
                <span className="text-muted-foreground"> {agent.blocker.next}</span>
              )}
            </p>
          </section>
        )}
        <DetailSection title="Proof — recorded evidence">
          {agent.proof ? (
            <p className="flex items-start gap-2">
              <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#1E7A4F] dark:text-[#7BD8A8]" aria-hidden="true" />
              <span>
                {agent.proof}
                {agent.proofReferenceLabel && <span className="text-muted-foreground"> · {agent.proofReferenceLabel}</span>}
                {agent.proofAt && <span className="text-muted-foreground"> · {fmtTime(agent.proofAt)}</span>}
                {agent.verdict && !["Series in progress", "Series scheduled"].includes(agent.verdict) && (
                  <span className="text-muted-foreground"> · {agent.verdict}</span>
                )}
              </span>
            </p>
          ) : (
            <p className="text-muted-foreground">
              No proof on record yet. Proof means recorded evidence — a run,
              ledger or read-back — not Biz simply saying “done”.
            </p>
          )}
          {agent.progressPercent !== null && (
            <div className="mt-2.5">
              <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div className="h-full rounded-full bg-[#1E7A4F]" style={{ width: `${agent.progressPercent}%` }} />
              </div>
              <p className="mt-1 text-[12px] text-muted-foreground">
                {agent.progressLabel ? `${agent.progressLabel} · ` : ""}{agent.progressPercent}%
              </p>
            </div>
          )}
        </DetailSection>
        <DetailSection title="Guardrails">
          <ul className="space-y-1.5 text-muted-foreground">
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> Sends, posts and purchases wait for your exact approval.</li>
            <li className="flex gap-2"><BadgeCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> Work is only called done with proof on record.</li>
            <li className="flex gap-2"><Hand className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> You can take over, redirect or pause this agent at any time.</li>
          </ul>
        </DetailSection>
        {(agent.scheduleLabel || agent.nextRunAt || agent.lastRunAt || agent.lastRunStatus) && (
          <DetailSection title="Schedule">
            <dl className="grid grid-cols-2 gap-3 text-[13px]">
              {agent.scheduleLabel && (
                <div>
                  <dt className="text-muted-foreground">Runs</dt>
                  <dd className="mt-0.5 font-medium">{agent.scheduleLabel}</dd>
                </div>
              )}
              {agent.nextRunAt && (
                <div>
                  <dt className="text-muted-foreground">Next run</dt>
                  <dd className="mt-0.5 font-medium">{fmtTime(agent.nextRunAt)}</dd>
                </div>
              )}
              {(agent.lastRunAt || agent.lastRunStatus) && (
                <div>
                  <dt className="text-muted-foreground">Last run</dt>
                  <dd className="mt-0.5 font-medium">
                    {agent.lastRunStatus || "Recorded"}
                    {agent.lastRunAt ? ` · ${fmtTime(agent.lastRunAt)}` : ""}
                  </dd>
                </div>
              )}
            </dl>
          </DetailSection>
        )}
      </div>
    </div>
  );
}

export default function Agents() {
  const [roster, setRoster] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const mounted = useRef(true);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setRefreshing(true);
    const settle = (promise) => promise.then(
      (value) => ({ ok: true, value }),
      () => ({ ok: false, value: null }),
    );
    const [backend, portfolio, jobs, approvals, projects] = await Promise.all([
      // Future roster slice: any failure (incl. 404 before it merges)
      // falls back to the derived roster below — never an error banner.
      settle(api.agents.roster()),
      settle(api.portfolio()),
      settle(api.jobs.active()),
      settle(api.approvals.list()),
      settle(api.projects.list()),
    ]);
    if (!mounted.current) return;
    const anySource = [portfolio, jobs, approvals, projects].some((result) => result.ok);
    setRoster(buildAgentRoster({
      portfolio: portfolio.value,
      activeJobs: jobs.value?.items || [],
      approvals: approvals.value?.items || [],
      approvalsCounts: approvals.value?.counts || null,
      projects: projects.value?.items || [],
      backendRoster: backend.ok ? backend.value : null,
    }));
    setError(anySource ? "" :
      "Biz couldn't reach its control-room data just now. Your agents keep working in the background — tap Refresh to try again.");
    setUpdatedAt(new Date());
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    load({ silent: true });
    const timer = window.setInterval(() => {
      if (!document.hidden) load({ silent: true });
    }, 15_000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  useEffect(() => {
    if (!sheetOpen) return undefined;
    const onKey = (event) => { if (event.key === "Escape") setSheetOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  const agents = roster?.agents || [];
  const summary = roster?.summary || {};
  const visible = useMemo(
    () => filterAgents(agents, filter, query),
    [agents, filter, query],
  );
  const selected = agents.find((agent) => agent.key === selectedKey) || visible[0] || agents[0] || null;

  const select = (key) => {
    setSelectedKey(key);
    if (window.matchMedia("(max-width: 1023px)").matches) setSheetOpen(true);
  };

  const automationAction = async (agent, action) => {
    if (!agent.automationId || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "run") {
        const run = await api.automations.run(agent.automationId);
        setNotice(run?.status === "running"
          ? `${agent.name} is running in the background. Anything external will wait in Approvals.`
          : `${agent.name} finished — proof is on its card.`);
      } else if (action === "pause") {
        await api.automations.update(agent.automationId, { status: "paused" });
        setNotice(`${agent.name} paused. Nothing runs until you resume it.`);
      } else {
        await api.automations.update(agent.automationId, { status: "active" });
        setNotice(`${agent.name} resumed. Biz continues on schedule.`);
      }
      await load({ silent: true });
    } catch (requestError) {
      setError(requestError.message || "That action couldn't be completed. Nothing changed — try again.");
    } finally {
      setBusy(false);
    }
  };

  const stats = [
    { label: "Live", value: summary.working ?? 0, detail: "working now", live: (summary.working ?? 0) > 0 },
    { label: "For you", value: summary.needsYou ?? 0, detail: "blocked / expired" },
    { label: "Approve", value: summary.pendingApprovals ?? 0, detail: "live pending only", href: "/approvals" },
    {
      label: "Next",
      value: fmtNextRun(summary.nextRunAt),
      detail: summary.nextRunName || "scheduled run",
      small: true,
    },
  ];

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pt-6 lg:px-8">
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h1 className="font-heading text-[clamp(24px,6vw,32px)] font-semibold leading-[1.1] tracking-[-0.03em]">
            Agents
          </h1>
          <p className="hidden [font-family:var(--font-display)] text-[clamp(17px,4.6vw,21px)] sm:block leading-snug text-muted-foreground">
            Your team for projects and standing work — done only counts with proof.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {updatedAt && (
            <span className="hidden items-center gap-1.5 text-[12px] text-muted-foreground sm:inline-flex" role="status">
              <span className={cn("h-1.5 w-1.5 rounded-full", summary.working ? "bg-[#1E7A4F] biz-live-dot" : "bg-foreground/25")} aria-hidden="true" />
              Live · {updatedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          {(summary.pendingApprovals ?? 0) > 0 && (
            <Link
              to="/approvals"
              className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground/60 px-3 py-1.5 text-[12.5px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {summary.pendingApprovals} approval{summary.pendingApprovals === 1 ? "" : "s"}
            </Link>
          )}
          <button
            type="button"
            onClick={() => load()}
            disabled={refreshing}
            aria-label="Refresh agent roster"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[12.5px] font-medium hover:bg-muted/60 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </header>

      <section
        aria-label="Control room summary"
        className="mt-2 grid shrink-0 grid-cols-4 sm:mt-4 divide-x divide-border/60 rounded-2xl border border-border/60 bg-card/60 dark:bg-white/[0.02]"
      >
        {stats.map((stat) => {
          const body = (
            <>
              <span className="flex items-center gap-1.5 text-[9.5px] font-medium uppercase tracking-[0.04em] sm:text-[10.5px] sm:tracking-[0.07em] text-muted-foreground">
                {stat.live && <span className="h-1.5 w-1.5 rounded-full bg-[#1E7A4F] biz-live-dot" aria-hidden="true" />}
                <span className="truncate">{stat.label}</span>
              </span>
              <span className={cn(
                "mt-0.5 block truncate font-semibold tracking-[-0.01em]",
                stat.small ? "text-[11px] leading-6 sm:text-[12.5px]" : "text-[20px] leading-6",
              )}>
                {loading ? "…" : stat.value}
              </span>
              {stat.detail && (
                <span className="block truncate text-[10px] leading-4 text-muted-foreground">
                  {stat.detail}
                </span>
              )}
            </>
          );
          return stat.href ? (
            <Link
              key={stat.label}
              to={stat.href}
              aria-label={`${stat.label}: ${stat.value}, ${stat.detail || "live pending only"}. Open Approvals`}
              className="min-w-0 px-2.5 py-2.5 focus-visible:outline-none sm:px-4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
            >
              {body}
            </Link>
          ) : (
            <div key={stat.label} className="min-w-0 px-2.5 py-2.5 sm:px-4">{body}</div>
          );
        })}
      </section>
      <p className="mt-2 hidden shrink-0 text-[12px] leading-relaxed text-muted-foreground sm:block">
        <span className="font-medium text-foreground">For you</span> counts agents blocked or waiting on you
        {(summary.expiredApprovals ?? 0) > 0
          ? `, including ${summary.expiredApprovals} expired approval${summary.expiredApprovals === 1 ? "" : "s"} to reissue or dismiss`
          : ", including expired approvals to reissue or dismiss"}.
        {" "}<span className="font-medium text-foreground">Approve</span> counts only live pending approvals —
        expired approvals are not pending and never count there.
      </p>

      {error && (
        <p role="alert" className="mt-3 shrink-0 rounded-xl border border-destructive/30 px-3 py-2 text-[13px] text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 flex shrink-0 items-center gap-2 rounded-xl border border-border px-3 py-2 text-[13px]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> {notice}
        </p>
      )}

      <div className="mt-2 flex shrink-0 flex-col gap-2 sm:mt-3.5 sm:flex-row sm:items-center">
        <label className="relative block sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search agents"
            aria-label="Search agents"
            className="h-10 w-full rounded-full border border-border bg-background/60 pl-9 pr-3 text-[13.5px] outline-none placeholder:text-muted-foreground focus:border-[#1E7A4F]/60"
          />
        </label>
        <div className="biz-chip-row flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label="Filter agents">
          {AGENT_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              aria-pressed={filter === item.id}
              className={cn(
                "min-h-9 shrink-0 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filter === item.id
                  ? "border-[#123528] bg-[#123528] text-[#d9ffe9]"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-2 grid min-h-[160px] sm:mt-3.5 flex-1 gap-4 lg:min-h-0 lg:grid-cols-[minmax(320px,0.95fr)_minmax(0,1.05fr)]">
        <section aria-label="Agent roster" className="min-h-0 overflow-y-auto pr-0.5">
          {loading ? (
            <div className="space-y-2" aria-label="Loading agents">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-[104px] animate-pulse rounded-2xl border border-border/50 bg-muted/40" />
              ))}
              <p className="flex items-center gap-2 pt-1 text-[13px] text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading your agents…
              </p>
            </div>
          ) : visible.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border px-5 py-8 text-center">
              <Bot className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2.5 text-sm font-medium">No agents match this view</p>
              <p className="mx-auto mt-1 max-w-xs text-[13px] leading-relaxed text-muted-foreground">
                {query
                  ? "Try a different search, or clear the filter to see the whole team."
                  : "Project and standing agents appear here as soon as you create a project or an automation."}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => { setFilter("all"); setQuery(""); }}
                  className="rounded-full border border-border px-3.5 py-1.5 text-[12.5px] font-medium hover:bg-muted/60"
                >
                  Show all agents
                </button>
                <Link to="/automations" className="rounded-full border border-border px-3.5 py-1.5 text-[12.5px] font-medium hover:bg-muted/60">
                  Create standing work
                </Link>
              </div>
            </div>
          ) : (
            <ul className="space-y-2 pb-1">
              {visible.map((agent) => (
                <li key={agent.key}>
                  <AgentRow
                    agent={agent}
                    selected={selected?.key === agent.key}
                    onSelect={select}
                  />
                </li>
              ))}
            </ul>
          )}
          {!loading && (
            <p className="flex items-center gap-1.5 px-1 pb-1 pt-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
              <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {summary.source === "roster"
                ? "Live agent roster, refreshed every few seconds."
                : "Live from your projects, automations, background work and approvals."}
              {" "}Sends and posts always wait in Approvals.
            </p>
          )}
        </section>

        <section
          aria-label="Selected agent"
          className="hidden min-h-0 flex-col overflow-hidden rounded-3xl border border-border/60 bg-card/70 dark:bg-[#141815] lg:flex"
        >
          <AgentDetail agent={selected} busy={busy} onAutomationAction={automationAction} />
        </section>
      </div>

      {sheetOpen && selected && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label={`${selected.name} details`}>
          <button
            type="button"
            aria-label="Close agent details"
            onClick={() => setSheetOpen(false)}
            className="absolute inset-0 bg-black/55"
          />
          <div className="biz-agent-sheet absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col overflow-hidden rounded-t-[28px] border-t border-border bg-background pb-[env(safe-area-inset-bottom)] shadow-2xl">
            <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-foreground/20" aria-hidden="true" />
            <AgentDetail
              agent={selected}
              busy={busy}
              onAutomationAction={automationAction}
              onClose={() => setSheetOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
