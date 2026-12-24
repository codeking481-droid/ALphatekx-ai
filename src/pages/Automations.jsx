import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, CalendarClock, CheckCircle2, Clock3, FolderKanban,
  Loader2, Pause, Pencil, Play, Plus, ShieldCheck, Sparkles, Trash2, Zap,
} from "lucide-react";
import { Link } from "react-router-dom";
import PageContainer from "@/components/layout/PageContainer";
import { api } from "@/api/client";

// Autonomous control room. Every card is backed by the portfolio API:
// active/paused automations + workflows, project, schedule/next run,
// last result, progress/blocker and the approvals queue. Pause, resume,
// edit, delete and run-now call the real routes; consequential steps
// still wait in Approvals. Accent green is rationed (primary action,
// live dot, approvals count, progress, selection) on warm charcoal
// hairline surfaces — no glows, no blur, no heavy shadows.

const EXAMPLES = [
  "Every Monday 9am prepare a LinkedIn post about SkinSnap, else post about Biz",
  "Every day 8am tell me the time",
];
const card = "rounded-2xl border border-border/70 bg-card dark:bg-[#171B18]";
const input = "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/60";
const ghostBtn = "inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-muted/60 disabled:opacity-50";

function fmt(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString([], {
    weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
}
// Plain schedule text — raw cron never reaches the screen. Server
// labels look like "Cron 0 */2 * * * (Africa/Lagos)" or
// "Every day 09:00 (Africa/Lagos)"; both become words a person reads.
export function plainSchedule(label, localTimezone) {
  if (!label) return null;
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const time = (hour, minute) => {
    const h = Number(hour) % 24;
    const suffix = h < 12 ? "am" : "pm";
    return `${h % 12 || 12}:${String(Number(minute) || 0).padStart(2, "0")}${suffix}`;
  };
  let text = String(label).trim();
  let timezone = null;
  const tzMatch = text.match(/\(([^)]+)\)\s*$/);
  if (tzMatch) { timezone = tzMatch[1]; text = text.slice(0, tzMatch.index).trim(); }
  const local = localTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tzSuffix = timezone && timezone !== local ? ` (${timezone})` : "";

  const fields = text.replace(/^cron\s+/i, "").split(/\s+/);
  if (fields.length === 5 && fields.every((field) => /^[\d*\/,\-]+$/.test(field))) {
    const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
    const step = (field) => { const m = field.match(/^\*\/(\d+)$/); return m ? Number(m[1]) : null; };
    const num = (field) => (/^\d+$/.test(field) ? Number(field) : null);
    const restDaily = dayOfMonth === "*" && month === "*" && dayOfWeek === "*";
    let plain = null;
    if (step(minute) && hour === "*" && restDaily) {
      plain = step(minute) === 1 ? "Every minute" : `Every ${step(minute)} minutes`;
    } else if (step(hour) && num(minute) !== null && restDaily) {
      plain = step(hour) === 1 ? "Every hour" : `Every ${step(hour)} hours`;
      if (num(minute)) plain += ` at :${String(num(minute)).padStart(2, "0")}`;
    } else if (minute === "*" && hour === "*" && restDaily) {
      plain = "Every minute";
    } else if (num(minute) !== null && hour === "*" && restDaily) {
      plain = num(minute) ? `Every hour at :${String(num(minute)).padStart(2, "0")}` : "Every hour";
    } else if (num(minute) !== null && num(hour) !== null && dayOfMonth === "*" && month === "*") {
      const at = `at ${time(hour, minute)}`;
      if (dayOfWeek === "*") plain = `Every day ${at}`;
      else {
        const chosen = new Set();
        for (const part of dayOfWeek.split(",")) {
          const range = part.match(/^(\d)-(\d)$/);
          if (range) for (let d = Number(range[1]); d <= Number(range[2]); d += 1) chosen.add(d % 7);
          else if (num(part) !== null) chosen.add(num(part) % 7);
        }
        const list = [...chosen].sort();
        if (list.join() === "1,2,3,4,5") plain = `Weekdays ${at}`;
        else if (list.join() === "0,6") plain = `Weekends ${at}`;
        else if (list.length) plain = `Every ${list.map((d) => days[d]).join(" and ")} ${at}`;
      }
    } else if (num(minute) !== null && num(hour) !== null && num(dayOfMonth) !== null && dayOfWeek === "*") {
      plain = num(month) !== null
        ? `Yearly on ${num(dayOfMonth)} ${months[num(month) - 1] || ""} at ${time(hour, minute)}`
        : `Monthly on day ${num(dayOfMonth)} at ${time(hour, minute)}`;
    }
    return `${plain || "On a schedule"}${tzSuffix}`;
  }

  if (/^manual/i.test(text)) return "Manual";
  const once = text.match(/^once at (.+)$/i);
  if (once) {
    const date = new Date(once[1]);
    return Number.isNaN(date.getTime()) ? "Once"
      : `Once · ${date.toLocaleDateString([], { day: "numeric", month: "short" })} ${time(date.getHours(), date.getMinutes())}${tzSuffix}`;
  }
  const daily = text.match(/^every (day|\w+) (\d{1,2}):(\d{2})$/i);
  if (daily) {
    const when = daily[1].toLowerCase() === "day" ? "day"
      : daily[1][0].toUpperCase() + daily[1].slice(1).toLowerCase();
    return `Every ${when} at ${time(daily[2], daily[3])}${tzSuffix}`;
  }
  return `${text.replace(/\b(\d{1,2}):(\d{2})\b/, (_, h, m) => time(h, m))}${tzSuffix}`;
}

function StatusPill({ status }) {
  const styles = {
    active: "border-primary/40 text-primary",
    paused: "border-border text-muted-foreground",
    draft: "border-border text-muted-foreground",
    completed: "border-border text-muted-foreground",
  };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${styles[status] || styles.paused}`}>
      {status === "active" && <span className="h-1.5 w-1.5 rounded-full bg-[#1E7A4F]" aria-hidden />}
      {status === "completed" ? "Schedule finished" : status}
    </span>
  );
}
function VerdictPill({ verdict }) {
  if (!verdict) return null;
  const label = { done: "Done · proven", partial: "Partial", blocked: "Blocked" }[verdict] || verdict;
  return <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">{label}</span>;
}

export default function Automations() {
  const [room, setRoom] = useState(null);
  const [projects, setProjects] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [runs, setRuns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [plain, setPlain] = useState("");
  const [projectId, setProjectId] = useState("");
  const [editing, setEditing] = useState(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Africa/Lagos";

  const refresh = useCallback(async (preferredId = "") => {
    try {
      const [result, projectResult] = await Promise.all([
        api.automations.controlRoom(),
        api.projects.list().catch(() => ({ items: [] })),
      ]);
      setRoom(result);
      setProjects(projectResult.items || []);
      setSelectedId((current) => {
        const ids = (result.automations || []).map((item) => item.id);
        return ids.includes(current) ? current
          : ids.includes(preferredId) ? preferredId : ids[0] || "";
      });
    } catch (requestError) {
      setError(requestError.message || "The control room couldn't be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const timer = setInterval(() => refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!selectedId) { setRuns([]); return; }
    let active = true;
    api.automations.runs(selectedId)
      .then((result) => { if (active) setRuns(result.items || []); })
      .catch(() => { if (active) setRuns([]); });
    return () => { active = false; };
  }, [selectedId, room?.generatedAt]);

  const automations = room?.automations || [];
  const selected = automations.find((item) => item.id === selectedId) || null;
  const summary = room?.summary || {};
  const background = room?.background || [];

  const act = async (fn, done) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await fn();
      if (done) setNotice(done(result));
      await refresh(result?.id || selectedId);
      return result;
    } catch (requestError) {
      setError(requestError.message || "That action couldn't be completed.");
      return null;
    } finally { setBusy(false); }
  };

  const createFromChat = (event) => {
    event.preventDefault();
    if (!plain.trim()) return;
    act(
      () => api.automations.fromChat({
        message: plain.trim(), timezone, project_id: projectId || undefined,
      }),
      (created) => {
        setPlain("");
        return `Automation “${created.name}” is active. Biz runs it in the background; anything external still waits for your approval.`;
      },
    );
  };

  const saveEdit = (event) => {
    event.preventDefault();
    if (!selected || !editing) return;
    const [hour, minute] = (editing.dailyTime || "09:00").split(":").map(Number);
    const schedule = selected.schedule?.kind === "daily"
      ? { ...selected.schedule, hour, minute }
      : selected.schedule;
    act(
      () => api.automations.update(selected.id, {
        name: editing.name.trim(),
        timezone: editing.timezone.trim() || timezone,
        schedule,
        project_id: editing.projectId || null,
        steps: [{
          toolId: "biz_chat_task",
          input: { prompt: editing.task.trim() },
          description: "Run the scheduled request through Biz tools and approval flow.",
        }],
      }),
      () => { setEditing(null); return "Automation updated. The next run uses the new settings."; },
    );
  };

  // One summary sentence, only what is non-zero — no KPI tiles.
  // Pending/expired approvals get their own action banners below, so
  // they are not repeated here; blocked jobs join the sentence only
  // when no expired banner already explains them.
  const activeCount = (summary.activeAutomations || 0) + (summary.activeWorkflows || 0);
  const pausedCount = (summary.pausedAutomations || 0) + (summary.pausedWorkflows || 0);
  const summaryParts = [];
  if (activeCount) summaryParts.push(`${activeCount} active`);
  if (summary.backgroundJobs) summaryParts.push(`${summary.backgroundJobs} running in background`);
  if (pausedCount) summaryParts.push(`${pausedCount} paused`);
  if (summary.blockedBackgroundJobs && !summary.expiredApprovals) {
    summaryParts.push(`${summary.blockedBackgroundJobs} blocked job${summary.blockedBackgroundJobs === 1 ? "" : "s"}`);
  }
  if (summary.nextRunAt) summaryParts.push(`Next run ${fmt(summary.nextRunAt)}`);
  const summaryLine = loading ? "Work that runs while you're away."
    : summaryParts.length ? summaryParts.join(" · ")
    : "Nothing running right now — set one up below.";

  return (
    <PageContainer title="Automations" description={summaryLine}>
      <div className="space-y-5">

        {error && <p role="alert" className="rounded-xl border border-destructive/30 px-3 py-2 text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="rounded-xl border border-border px-3 py-2 text-sm">{notice}</p>}

        {(summary.expiredApprovals || 0) > 0 && (
          <section className={`${card} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
            <p className="flex items-center gap-2 text-sm">
              <Clock3 className="h-4 w-4 shrink-0" />
              {summary.expiredApprovals} expired approval{summary.expiredApprovals === 1 ? "" : "s"} — nothing ran.
              {(summary.blockedBackgroundJobs || 0) > 0 && (
                <span className="text-muted-foreground">
                  {summary.blockedBackgroundJobs} background job{summary.blockedBackgroundJobs === 1 ? " is" : "s are"} blocked on {summary.blockedBackgroundJobs === 1 ? "one" : "them"}.
                </span>
              )}
              <span className="text-muted-foreground">Reissue the exact action or dismiss it in Approvals.</span>
            </p>
            <Link to="/approvals" className="rounded-lg border border-foreground/70 px-3 py-1.5 text-xs font-semibold">
              Review expired
            </Link>
          </section>
        )}

        {(summary.pendingApprovals || 0) > 0 && (
          <section className={`${card} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
            <p className="flex items-center gap-2 text-sm">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              {summary.pendingApprovals} action{summary.pendingApprovals === 1 ? "" : "s"} waiting for your approval.
              <span className="text-muted-foreground">Paused work resumes from its checkpoint once you decide.</span>
            </p>
            <Link to="/approvals" className="rounded-lg border border-foreground/70 px-3 py-1.5 text-xs font-semibold">
              Review approvals
            </Link>
          </section>
        )}

        <form onSubmit={createFromChat} className={`${card} space-y-3 p-4`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Create from plain words</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Say when and what. Sends and posts wait in Approvals.
              </p>
            </div>
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </div>
          <textarea
            required maxLength={2000} rows={2} value={plain}
            onChange={(event) => setPlain(event.target.value)}
            placeholder="Every day 9am draft a LinkedIn post about Biz and put it in Approvals"
            className={`${input} resize-y`} aria-label="Describe the automation"
          />
          <div className="flex flex-wrap gap-1.5">
            {EXAMPLES.map((example) => (
              <button key={example} type="button" onClick={() => setPlain(example)}
                className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground">
                {example}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <FolderKanban className="h-3.5 w-3.5" aria-hidden /> Project
              <select value={projectId} onChange={(event) => setProjectId(event.target.value)}
                className="w-full min-w-0 max-w-[220px] rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground">
                <option value="">No project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
            </label>
            <span className="text-xs text-muted-foreground">{timezone}</span>
            <button type="submit" disabled={busy || !plain.trim()}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[#1E7A4F] px-3.5 py-2 text-xs font-semibold text-[#0B120D] disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Create automation
            </button>
          </div>
        </form>

        {loading ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the control room…
          </div>
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(240px,0.8fr)_minmax(0,1.4fr)]">
            <section aria-label="Automations" className="space-y-2">
              {automations.length === 0 ? (
                <div className={`${card} border-dashed px-4 py-6 text-sm text-muted-foreground`}>
                  No automations yet. Create one above in plain words — for example the LinkedIn example.
                </div>
              ) : automations.map((item) => (
                <button key={item.id} type="button" onClick={() => { setSelectedId(item.id); setEditing(null); }}
                  className={`${card} w-full p-3.5 text-left ${selectedId === item.id ? "border-[#1E7A4F]/60" : ""}`}>
                  <span className="flex items-start justify-between gap-2">
                    <span className="line-clamp-2 text-sm font-medium leading-snug">{item.name}</span>
                    <StatusPill status={item.status} />
                  </span>
                  <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    {item.scheduleLabel && (
                      <span className="inline-flex items-center gap-1"><CalendarClock className="h-3 w-3" />{plainSchedule(item.scheduleLabel, timezone)}</span>
                    )}
                    {item.projectName && <span>{item.projectName}</span>}
                    {(item.overdue || item.nextRunAt) && (
                      <span>{item.overdue ? "Due now" : `Next ${fmt(item.nextRunAt)}`}</span>
                    )}
                    {item.lastResult && <span>Last {item.lastResult.status}</span>}
                    {item.progress?.label && <span>{item.progress.label}</span>}
                  </span>
                  {item.blocker && (
                    <span className="mt-2 flex items-center gap-1.5 text-[11px] text-destructive">
                      <AlertTriangle className="h-3 w-3 shrink-0" /><span className="line-clamp-2">{item.blocker.message}</span>
                    </span>
                  )}
                </button>
              ))}

              {background.length > 0 && (
                <div className={`${card} p-3.5`}>
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold">
                    <Clock3 className="h-3.5 w-3.5" /> Background work
                  </h3>
                  <ul className="mt-2 space-y-2">
                    {background.map((job) => (
                      <li key={job.id} className="text-xs">
                        <span className="line-clamp-2 font-medium">{job.message}</span>
                        <span className="block text-muted-foreground">
                          {job.status === "blocked" ? "Blocked — approval expired" : job.stage} · {job.progressMessage || "Biz continues in the background."}
                          {job.status === "blocked" && <>{" "}<Link to="/approvals" className="font-medium underline">Reissue or dismiss</Link></>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <section aria-label="Automation detail" className="min-w-0 space-y-4">
              {!selected ? (
                <div className={`${card} px-4 py-8 text-sm text-muted-foreground`}>
                  Select an automation to see its schedule, last result and controls.
                </div>
              ) : (
                <>
                  <article className={`${card} p-4`}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="text-[15px] font-semibold leading-snug">{selected.name}</h2>
                        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <StatusPill status={selected.status} />
                          <VerdictPill verdict={selected.ledger?.verdict} />
                          {selected.scheduleLabel && <span>{plainSchedule(selected.scheduleLabel, timezone)}</span>}
                          {selected.projectName && <span>· {selected.projectName}</span>}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" disabled={busy} className={ghostBtn}
                          onClick={() => act(() => api.automations.run(selected.id),
                            (run) => run.status === "running"
                              ? "Run started in the background. Any external action will wait in Approvals."
                              : "Run finished — proof is in the history below.")}>
                          <Zap className="h-3.5 w-3.5" /> Run now
                        </button>
                        {selected.status === "paused" ? (
                          <button type="button" disabled={busy} className={ghostBtn}
                            onClick={() => act(() => api.automations.update(selected.id, { status: "active" }),
                              () => "Resumed. Biz continues on schedule.")}>
                            <Play className="h-3.5 w-3.5" /> Resume
                          </button>
                        ) : selected.status === "active" ? (
                          <button type="button" disabled={busy} className={ghostBtn}
                            onClick={() => act(() => api.automations.update(selected.id, { status: "paused" }),
                              () => "Paused. Nothing runs until you resume it.")}>
                            <Pause className="h-3.5 w-3.5" /> Pause
                          </button>
                        ) : null}
                        <button type="button" disabled={busy} className={ghostBtn}
                          onClick={() => setEditing({
                            name: selected.name, task: selected.task || "",
                            timezone: selected.timezone,
                            projectId: selected.projectId || "",
                            dailyTime: selected.schedule?.kind === "daily"
                              ? `${String(selected.schedule.hour).padStart(2, "0")}:${String(selected.schedule.minute || 0).padStart(2, "0")}`
                              : "09:00",
                          })}>
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </button>
                        <button type="button" disabled={busy} className={`${ghostBtn} text-muted-foreground`}
                          onClick={() => {
                            if (window.confirm(`Delete automation “${selected.name}”? Its schedule stops.`)) {
                              act(() => api.automations.remove(selected.id), () => "Automation deleted.");
                            }
                          }}>
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      </div>
                    </div>

                    <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 border-t border-border/60 pt-3.5 text-xs">
                      {selected.status === "active" && selected.nextRunAt && (
                        <div>
                          <dt className="text-muted-foreground">Next run</dt>
                          <dd className="mt-0.5 font-medium">{fmt(selected.nextRunAt)}</dd>
                        </div>
                      )}
                      <div>
                        <dt className="text-muted-foreground">Last result</dt>
                        <dd className="mt-0.5 font-medium">
                          {selected.lastResult
                            ? `${selected.lastResult.status} · ${fmt(selected.lastResult.completedAt || selected.lastResult.startedAt)}`
                            : "Never run"}
                        </dd>
                      </div>
                      {selected.progress?.label && (
                        <div>
                          <dt className="text-muted-foreground">Progress</dt>
                          <dd className="mt-0.5 font-medium">{selected.progress.label}</dd>
                        </div>
                      )}
                    </dl>
                    {selected.progress?.percent !== null && selected.progress?.percent !== undefined && (
                      <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                        <div className="h-full rounded-full bg-[#1E7A4F]" style={{ width: `${selected.progress.percent}%` }} />
                      </div>
                    )}
                    {selected.task && (
                      <p title={selected.task} className="mt-3.5 line-clamp-3 rounded-xl bg-muted/50 px-3 py-2.5 text-[13px] leading-relaxed">{selected.task}</p>
                    )}
                    {selected.blocker && (
                      <p className="mt-3 flex items-start gap-2 rounded-xl border border-destructive/25 px-3 py-2.5 text-xs">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                        <span><strong className="font-medium">{selected.blocker.message}</strong>{" "}
                          <span className="text-muted-foreground">{selected.blocker.next}</span>
                          {selected.blocker.approvalId && (
                            <> <Link to="/approvals" className="font-medium underline">Open Approvals</Link></>
                          )}
                        </span>
                      </p>
                    )}
                    {selected.ledger?.nextAction && !selected.blocker && (
                      <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Next: {selected.ledger.nextAction}
                      </p>
                    )}

                    {editing && (
                      <form onSubmit={saveEdit} className="mt-4 space-y-3 border-t border-border/60 pt-4">
                        <label className="block text-xs font-medium">Name
                          <input required maxLength={120} value={editing.name}
                            onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                            className={`${input} mt-1`} />
                        </label>
                        <label className="block text-xs font-medium">Task Biz runs
                          <textarea required maxLength={2000} rows={3} value={editing.task}
                            onChange={(event) => setEditing({ ...editing, task: event.target.value })}
                            className={`${input} mt-1 resize-y`} />
                        </label>
                        <div className="grid gap-3 sm:grid-cols-3">
                          {selected.schedule?.kind === "daily" && (
                            <label className="block text-xs font-medium">Every day at
                              <input type="time" required value={editing.dailyTime}
                                onChange={(event) => setEditing({ ...editing, dailyTime: event.target.value })}
                                className={`${input} mt-1`} />
                            </label>
                          )}
                          <label className="block text-xs font-medium">Timezone
                            <input required maxLength={100} value={editing.timezone}
                              onChange={(event) => setEditing({ ...editing, timezone: event.target.value })}
                              className={`${input} mt-1`} />
                          </label>
                          <label className="block text-xs font-medium">Project
                            <select value={editing.projectId}
                              onChange={(event) => setEditing({ ...editing, projectId: event.target.value })}
                              className={`${input} mt-1`}>
                              <option value="">No project</option>
                              {projects.map((project) => (
                                <option key={project.id} value={project.id}>{project.name}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <div className="flex gap-2">
                          <button type="submit" disabled={busy}
                            className="rounded-lg bg-foreground px-3.5 py-1.5 text-xs font-semibold text-background disabled:opacity-50">
                            Save changes
                          </button>
                          <button type="button" disabled={busy} className={ghostBtn} onClick={() => setEditing(null)}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}
                  </article>

                  <article className={`${card} p-4`}>
                    <h3 className="text-sm font-semibold">Run history</h3>
                    <div className="mt-3 space-y-2">
                      {runs.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No runs yet. The first scheduled run will leave its proof here.</p>
                      ) : runs.slice(0, 10).map((run) => (
                        <div key={run.id} className="rounded-xl border border-border/60 px-3 py-2.5">
                          <p className="flex flex-wrap items-center gap-2 text-xs font-medium">
                            <span className="capitalize">{run.status === "success" ? "Done" : run.status}</span>
                            <span className="font-normal text-muted-foreground">{fmt(run.completed_at || run.started_at)}</span>
                            {run.approval_id && (
                              <Link to="/approvals" className="font-medium underline">Approval required</Link>
                            )}
                          </p>
                          {run.error && <p className="mt-1 text-xs text-destructive">{run.error}</p>}
                          {(run.what_was_done || []).slice(0, 2).map((item, index) => (
                            <p key={`${run.id}-${index}`} className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                              {typeof item.result === "string" ? item.result
                                : item.result?.reply || item.description || ""}
                            </p>
                          ))}
                        </div>
                      ))}
                    </div>
                  </article>
                </>
              )}
            </section>
          </div>
        )}

        <WorkflowsSection roomWorkflows={room?.workflows || []} onChanged={() => refresh(selectedId)} />
      </div>
    </PageContainer>
  );
}

function WorkflowsSection({ roomWorkflows, onChanged }) {
  const [workflows, setWorkflows] = useState([]);
  const [message, setMessage] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [runDetail, setRunDetail] = useState(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Africa/Lagos";

  const refresh = useCallback(async () => {
    try {
      const result = await api.workflows.list();
      setWorkflows(result.items || []);
    } catch (requestError) {
      setError(requestError.message || "Workflows couldn't be loaded.");
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  // Run proof is live: approval decisions and worker completion happen
  // outside this card, so refresh the open run until it settles. This
  // is what makes Replay appear after an approval is denied.
  useEffect(() => {
    if (!runDetail?.id || !["queued", "running", "awaiting_approval"].includes(runDetail.status)) return undefined;
    const timer = setInterval(async () => {
      try { setRunDetail(await api.workflows.runDetail(runDetail.id)); } catch { /* keep last proof */ }
    }, 3000);
    return () => clearInterval(timer);
  }, [runDetail?.id, runDetail?.status]);

  const act = async (id, fn, done) => {
    setBusyId(id); setError(""); setNotice("");
    try {
      const result = await fn();
      if (done) setNotice(done(result));
      await Promise.all([refresh(), onChanged?.()]);
      return result;
    } catch (requestError) {
      setError(requestError.message || "Workflow action failed.");
      return null;
    } finally { setBusyId(""); }
  };
  const roomById = new Map(roomWorkflows.map((item) => [item.id, item]));

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-[15px] font-semibold">Workflows</h2>
        <p className="mt-0.5 max-w-xl text-xs leading-relaxed text-muted-foreground">
          Repeatable steps. You approve before anything runs.
        </p>
      </div>
      {error && <p role="alert" className="rounded-xl border border-destructive/30 px-3 py-2 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-border px-3 py-2 text-sm">{notice}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!message.trim()) return;
          act("create", () => api.workflows.create({ message: message.trim(), timezone }),
            (workflow) => { setMessage(""); return `Draft workflow “${workflow.name}” compiled. Review the exact steps, then approve its graph.`; });
        }}
        className={`${card} flex flex-wrap gap-2 p-3.5`}
      >
        <input value={message} onChange={(event) => setMessage(event.target.value)} maxLength={2000}
          placeholder="Describe a workflow — e.g. Every day 9am tell me the time"
          className="min-w-64 flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/60"
          aria-label="Describe a workflow" />
        <button type="submit" disabled={busyId === "create" || !message.trim()}
          className="rounded-lg border border-foreground/70 px-3.5 py-2 text-xs font-semibold disabled:opacity-50">
          Compile workflow
        </button>
      </form>

      {workflows.length === 0 ? (
        <p className={`${card} border-dashed px-4 py-6 text-sm text-muted-foreground`}>No workflows yet.</p>
      ) : workflows.map((workflow) => {
        const roomCard = roomById.get(workflow.id);
        return (
          <article key={workflow.id} className={`${card} p-4`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold">{workflow.name}</h3>
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  <StatusPill status={workflow.status} />
                  <VerdictPill verdict={roomCard?.ledger?.verdict} />
                  {roomCard?.scheduleLabel && <span>{plainSchedule(roomCard.scheduleLabel, timezone)}</span>}
                  {roomCard?.projectName && <span>· {roomCard.projectName}</span>}
                  {workflow.next_run_at && <span>Next {fmt(workflow.next_run_at)}</span>}
                  {workflow.version?.approvalStatus !== "approved" && <span>Graph needs approval</span>}
                </p>
                {roomCard?.blocker && (
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-destructive">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    {roomCard.blocker.message} {roomCard.blocker.next}
                  </p>
                )}
                {roomCard?.lastResult && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Last run {roomCard.lastResult.status} · {fmt(roomCard.lastResult.completedAt || roomCard.lastResult.startedAt)}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {workflow.version?.approvalStatus !== "approved" && (
                  <button type="button" disabled={busyId === workflow.id}
                    onClick={() => act(workflow.id,
                      () => api.workflows.approve(workflow.id, workflow.version.graphHash),
                      () => "Exact graph approved and workflow activated.")}
                    className="rounded-lg border border-foreground/70 px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50">
                    Approve exact graph
                  </button>
                )}
                <button type="button" disabled={busyId === workflow.id} className={ghostBtn}
                  onClick={async () => {
                    const run = await act(workflow.id, () => api.workflows.dryRun(workflow.id),
                      (result) => `Dry-run ${result.status}. State-changing steps were mocked — nothing real ran.`);
                    if (run) setRunDetail(run);
                  }}>Dry-run</button>
                <button type="button" disabled={busyId === workflow.id || workflow.status !== "active"} className={ghostBtn}
                  onClick={async () => {
                    const run = await act(workflow.id, () => api.workflows.run(workflow.id),
                      (result) => `Run ${result.status}.`);
                    if (run) setRunDetail(run);
                  }}>Run now</button>
                {workflow.status === "active" ? (
                  <button type="button" disabled={busyId === workflow.id} className={ghostBtn}
                    onClick={() => act(workflow.id, () => api.workflows.update(workflow.id, { status: "paused" }),
                      () => "Workflow paused.")}>
                    <Pause className="h-3.5 w-3.5" /> Pause
                  </button>
                ) : workflow.version?.approvalStatus === "approved" ? (
                  <button type="button" disabled={busyId === workflow.id} className={ghostBtn}
                    onClick={() => act(workflow.id, () => api.workflows.update(workflow.id, { status: "active" }),
                      () => "Workflow resumed.")}>
                    <Play className="h-3.5 w-3.5" /> Resume
                  </button>
                ) : null}
                <button type="button" disabled={busyId === workflow.id} className={`${ghostBtn} text-muted-foreground`}
                  onClick={() => {
                    if (window.confirm(`Delete workflow “${workflow.name}”?`)) {
                      act(workflow.id, () => api.workflows.remove(workflow.id), () => "Workflow deleted.");
                    }
                  }}>
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              </div>
            </div>
            <ol className="mt-3 space-y-1.5">
              {(workflow.preview?.steps || []).map((step) => (
                <li key={step.id} className="truncate rounded-lg bg-muted/50 px-3 py-2 text-xs">
                  <span className="font-medium">{step.order}. {step.description}</span>
                  <span className="text-muted-foreground">
                    {" "}({step.readOnly ? "read-only" : "state-changing"}, approval: {step.approval}
                    {step.dependsOn.length ? `, after ${step.dependsOn.join(", ")}` : ""})
                  </span>
                </li>
              ))}
            </ol>
          </article>
        );
      })}

      {runDetail && (
        <article className={`${card} p-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Run proof · {runDetail.status}</h3>
            <div className="flex gap-1.5">
              <button type="button" className={ghostBtn}
                onClick={async () => {
                  try { setRunDetail(await api.workflows.runDetail(runDetail.id)); }
                  catch (requestError) { setError(requestError.message || "Run proof couldn't be refreshed."); }
                }}>Refresh proof</button>
              {["queued", "running", "awaiting_approval"].includes(runDetail.status) && (
                <button type="button" className={ghostBtn}
                  onClick={async () => {
                    const run = await act(runDetail.id, () => api.workflows.control(runDetail.id, "stop"),
                      () => "Stop requested.");
                    if (run) setRunDetail(run);
                  }}>Stop</button>
              )}
              {(runDetail.steps || [])
                .filter((step) => ["failed", "dead_letter", "uncertain", "cancelled"].includes(step.status))
                .map((step) => (
                  <button key={step.step_id} type="button" className={ghostBtn}
                    onClick={async () => {
                      const run = await act(runDetail.id, () => api.workflows.replay(runDetail.id, step.step_id),
                        (result) => `Replay ${result.status}; proven steps were skipped.`);
                      if (run) setRunDetail(run);
                    }}>Replay from {step.step_id}</button>
                ))}
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            {(runDetail.steps || []).map((step) => (
              <p key={step.step_id} className="rounded-lg bg-muted/50 px-3 py-2 text-xs">
                <span className="font-medium">{step.step_id} · {step.status} · attempts {step.attempts}</span>
                {step.error && <span className="block text-destructive">{step.error}</span>}
              </p>
            ))}
          </div>
        </article>
      )}
    </section>
  );
}
