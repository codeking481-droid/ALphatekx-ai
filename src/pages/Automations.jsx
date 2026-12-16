import React, { useEffect, useState } from "react";
import { Clock3, Loader2, Pause, Play, Trash2, Pencil, Plus, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import PageContainer from "@/components/layout/PageContainer";
import { api } from "@/api/client";

export default function Automations() {
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [runs, setRuns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [editJson, setEditJson] = useState("");
  const [task, setTask] = useState("");
  const [name, setName] = useState("");
  const [scheduleKind, setScheduleKind] = useState("once");
  const [onceAt, setOnceAt] = useState(defaultOneTime());
  const [dailyTime, setDailyTime] = useState("09:00");
  const [cron, setCron] = useState("0 9 * * *");
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [notice, setNotice] = useState("");

  const refresh = async (preferredId = "") => {
    try {
      const result = await api.automations.list();
      setItems(result.items || []);
      setSelectedId((current) => result.items?.some((item) => item.id === current)
        ? current
        : result.items?.some((item) => item.id === preferredId)
          ? preferredId
          : result.items?.[0]?.id || "");
    } catch (requestError) {
      setError(requestError.message || "Automations couldn't be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { refresh(); }, []);

  useEffect(() => {
    if (!selectedId) {
      setRuns([]);
      return;
    }
    let active = true;
    const loadRuns = () => api.automations.runs(selectedId)
      .then((result) => { if (active) setRuns(result.items || []); })
      .catch((requestError) => { if (active) setError(requestError.message || "Automation history couldn't be loaded."); });
    loadRuns();
    const timer = setInterval(loadRuns, 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedId]);

  const createJob = async (event) => {
    event.preventDefault();
    if (!task.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    const [hour, minute] = dailyTime.split(":").map(Number);
    const schedule = scheduleKind === "once"
      ? { kind: "once", at: onceAt }
      : scheduleKind === "daily"
        ? { kind: "daily", hour, minute }
        : { kind: "cron", expression: cron.trim() };
    try {
      const created = await api.automations.create({
        name: name.trim() || undefined,
        task: task.trim(),
        schedule,
        timezone,
      });
      setTask("");
      setName("");
      setNotice(`Scheduled “${created.name}”. External actions still wait for your approval.`);
      await refresh(created.id);
    } catch (requestError) {
      setError(requestError.message || "Scheduled job couldn't be created.");
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (automation) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const run = await api.automations.run(automation.id);
      setNotice(run.status === "running"
        ? "Job started. Biz will show any required action in Approvals before it runs."
        : "Job finished. Its proof is in run history.");
      const [history] = await Promise.all([
        api.automations.runs(automation.id),
        refresh(),
      ]);
      setRuns(history.items || []);
    } catch (requestError) {
      setError(requestError.message || "Job couldn't be started.");
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (automation, status) => {
    setBusy(true);
    setError("");
    try {
      await api.automations.update(automation.id, { status });
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Automation status couldn't be changed.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (automation) => {
    if (!window.confirm(`Cancel automation “${automation.name}”?`)) return;
    setBusy(true);
    setError("");
    try {
      await api.automations.remove(automation.id);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Automation couldn't be deleted.");
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (automation) => {
    setEditJson(JSON.stringify({
      name: automation.name,
      timezone: automation.timezone,
      schedule: automation.schedule,
      conditions: automation.conditions,
      steps: automation.steps,
    }, null, 2));
    setEditing(true);
  };

  const saveEdit = async (automation) => {
    let patch;
    try {
      patch = JSON.parse(editJson);
    } catch {
      setError("Edit data must be valid JSON.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.automations.update(automation.id, patch);
      setEditing(false);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Automation couldn't be updated.");
    } finally {
      setBusy(false);
    }
  };

  const selected = items.find((item) => item.id === selectedId);

  return (
    <PageContainer title="Automations" description="Schedule Biz work to run in the background. Connected tools and Skills are available to each run; external actions still wait for your approval.">
      {error && <p role="alert" className="mb-4 rounded-lg border border-destructive/25 px-3 py-2 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded-lg border border-primary/25 bg-primary/[0.04] px-3 py-2 text-sm">{notice}</p>}
      <form onSubmit={createJob} className="mb-6 space-y-3 rounded-2xl border border-border/70 bg-card/60 p-4">
        <div>
          <h2 className="text-sm font-semibold">Create a scheduled job</h2>
          <p className="mt-1 text-xs text-muted-foreground">Biz will use the connected tools and enabled Skills needed for the task.</p>
        </div>
        <label className="block text-xs font-medium">
          Task
          <textarea
            required
            maxLength={2000}
            value={task}
            onChange={(event) => setTask(event.target.value)}
            rows={3}
            placeholder="For example: Draft a LinkedIn post about our product launch and put it in Approvals."
            className="mt-1 w-full resize-y rounded-xl border border-border bg-background p-3 text-sm"
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium">
            Job name (optional)
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="block text-xs font-medium">
            Schedule type
            <select
              value={scheduleKind}
              onChange={(event) => setScheduleKind(event.target.value)}
              className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="once">Once</option>
              <option value="daily">Daily</option>
              <option value="cron">Cron</option>
            </select>
          </label>
          <label className="block text-xs font-medium">
            Timezone
            <input
              required
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
              maxLength={100}
              className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          {scheduleKind === "once" ? (
            <label className="block text-xs font-medium">
              Run at (local time)
              <input
                type="datetime-local"
                required
                value={onceAt}
                onChange={(event) => setOnceAt(event.target.value)}
                className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
          ) : scheduleKind === "daily" ? (
            <label className="block text-xs font-medium">
              Run every day at
              <input
                type="time"
                required
                value={dailyTime}
                onChange={(event) => setDailyTime(event.target.value)}
                className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
          ) : (
            <label className="block text-xs font-medium">
              Five-field cron (minute hour day month weekday)
              <input
                required
                value={cron}
                onChange={(event) => setCron(event.target.value)}
                placeholder="0 9 * * 1-5"
                className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm"
              />
            </label>
          )}
        </div>
        <button type="submit" disabled={busy || !task.trim()} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          Create job
        </button>
      </form>
      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading automations…</div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.5fr)]">
          <section className="space-y-2">
            {items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                No scheduled jobs yet. Create one above or ask Biz in chat.
              </div>
            ) : items.map((automation) => (
              <button
                type="button"
                key={automation.id}
                onClick={() => setSelectedId(automation.id)}
                className={`w-full rounded-xl border p-3 text-left ${selectedId === automation.id ? "border-primary/40 bg-primary/[0.05]" : "border-border/70 bg-card/50"}`}
              >
                <span className="flex items-center gap-2 text-sm font-medium"><Clock3 className="h-4 w-4" />{automation.name}</span>
                <span className="mt-2 block text-[11px] text-muted-foreground">
                  {automation.timezone} · {automation.status === "completed" ? "Schedule finished" : automation.status}
                  {Number.isInteger(automation.schedule?.maxRuns) && (
                    <> · Runs started {automation.runs_done || 0}/{automation.schedule.maxRuns}</>
                  )}
                </span>
              </button>
            ))}
          </section>

          <section className="min-w-0 space-y-4">
            {!selected ? (
              <div className="rounded-xl border border-border/70 px-4 py-8 text-sm text-muted-foreground">Select an automation to view it.</div>
            ) : (
              <>
                <article className="rounded-2xl border border-border/70 bg-card/60 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold">{selected.name}</h2>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {selected.trigger_type} · {selected.timezone} · {selected.status === "completed" ? "Schedule finished" : selected.status}
                        {Number.isInteger(selected.schedule?.maxRuns) && (
                          <> · Runs started {selected.runs_done || 0}/{selected.schedule.maxRuns}</>
                        )}
                        {selected.next_run_at && (
                          <> · Next run {new Date(selected.next_run_at).toLocaleString()}</>
                        )}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => startEdit(selected)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button type="button" disabled={busy} onClick={() => runNow(selected)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                        <Zap className="h-3.5 w-3.5" /> Run now
                      </button>
                      {selected.status === "paused" ? (
                        <button type="button" disabled={busy} onClick={() => setStatus(selected, "active")} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                          <Play className="h-3.5 w-3.5" /> Resume
                        </button>
                      ) : selected.status === "active" ? (
                        <button type="button" disabled={busy} onClick={() => setStatus(selected, "paused")} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                          <Pause className="h-3.5 w-3.5" /> Pause
                        </button>
                      ) : null}
                      {selected.status !== "completed" && (
                        <button type="button" disabled={busy} onClick={() => remove(selected)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                          <Trash2 className="h-3.5 w-3.5" /> Cancel
                        </button>
                      )}
                      {selected.status === "completed" && (
                        <button type="button" disabled={busy} onClick={() => remove(selected)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      )}
                    </div>
                  </div>
                  <pre className="mt-4 overflow-auto rounded-xl bg-background/70 p-3 text-xs">{JSON.stringify({
                    schedule: selected.schedule,
                    timezone: selected.timezone,
                    conditions: selected.conditions,
                    steps: selected.steps,
                    nextRunAt: selected.next_run_at,
                  }, null, 2)}</pre>
                  {editing && (
                    <div className="mt-3">
                      <textarea
                        value={editJson}
                        onChange={(event) => setEditJson(event.target.value)}
                        rows={14}
                        className="w-full resize-y rounded-xl border border-border bg-background p-3 font-mono text-xs"
                        aria-label="Automation JSON"
                      />
                      <div className="mt-2 flex gap-2">
                        <button type="button" disabled={busy} onClick={() => saveEdit(selected)} className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">
                          Save
                        </button>
                        <button type="button" disabled={busy} onClick={() => setEditing(false)} className="rounded-lg border border-border px-3 py-1.5 text-xs">
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </article>

                <article className="rounded-2xl border border-border/70 bg-card/60 p-4">
                  <h3 className="text-sm font-semibold">Run history</h3>
                  <div className="mt-3 space-y-2">
                    {runs.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No runs yet.</p>
                    ) : runs.map((run) => (
                      <div key={run.id} className="rounded-lg border border-border/70 p-3">
                        <p className="text-xs font-medium">{run.status === "success" ? "done" : run.status} · {new Date(run.started_at).toLocaleString()}</p>
                        {run.error && <p className="mt-1 text-xs text-destructive">{run.error}</p>}
                        {run.what_was_done?.length ? (
                          <div className="mt-2 space-y-2">
                            {run.what_was_done.map((item, index) => (
                              <div key={`${run.id}-${index}`} className="rounded-lg bg-background/60 p-2">
                                <p className="text-xs text-muted-foreground">{item.description || item.toolId}</p>
                                {item.result !== undefined && (
                                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px]">
                                    {JSON.stringify(item.result, null, 2).slice(0, 2000)}
                                  </pre>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : null}
                        {run.approval_id && (
                          <Link to="/approvals" className="mt-2 inline-block text-xs text-primary underline">
                            Approval required · {run.approval_id}
                          </Link>
                        )}
                      </div>
                    ))}
                  </div>
                </article>
              </>
            )}
          </section>
        </div>
      )}
      <WorkflowsSection />
    </PageContainer>
  );
}

function WorkflowsSection() {
  const [workflows, setWorkflows] = useState([]);
  const [message, setMessage] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [runDetail, setRunDetail] = useState(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  const refresh = async () => {
    try {
      const result = await api.workflows.list();
      setWorkflows(result.items || []);
    } catch (requestError) {
      setError(requestError.message || "Workflows couldn't be loaded.");
    }
  };
  useEffect(() => { refresh(); }, []);

  const act = async (id, fn, done) => {
    setBusyId(id); setError(""); setNotice("");
    try {
      const result = await fn();
      if (done) setNotice(done(result));
      await refresh();
      return result;
    } catch (requestError) {
      setError(requestError.message || "Workflow action failed.");
      return null;
    } finally { setBusyId(""); }
  };

  const createFromChat = async (event) => {
    event.preventDefault();
    if (!message.trim()) return;
    const created = await act("create", () => api.workflows.create({ message: message.trim(), timezone }),
      (w) => `Draft workflow “${w.name}” compiled. Review the exact graph, then approve its hash.`);
    if (created) setMessage("");
  };

  return (
    <section className="mt-8 space-y-3">
      <div>
        <h2 className="text-base font-semibold">Workflows (exact graphs)</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Compiled step graphs that run the same way every time. Nothing real runs until you approve the exact graph hash; state-changing steps still pause for approval on every run. Dry-run mocks sends/posts/writes.
        </p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-destructive/25 px-3 py-2 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-primary/25 bg-primary/[0.04] px-3 py-2 text-sm">{notice}</p>}
      <form onSubmit={createFromChat} className="flex flex-wrap gap-2 rounded-2xl border border-border/70 bg-card/60 p-4">
        <input
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          maxLength={2000}
          placeholder="For example: Every day 9am tell me the time (workflow)"
          className="min-w-64 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
          aria-label="Describe a workflow"
        />
        <button type="submit" disabled={busyId === "create" || !message.trim()} className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50">
          Compile workflow
        </button>
      </form>
      {workflows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No workflows yet.</p>
      ) : workflows.map((workflow) => (
        <article key={workflow.id} className="rounded-2xl border border-border/70 bg-card/60 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">{workflow.name}</h3>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {workflow.status} · v{workflow.version?.version} · {workflow.version?.approvalStatus}
                {" "}· hash {workflow.version?.graphHash?.slice(0, 12)}…
                {workflow.next_run_at ? ` · next ${new Date(workflow.next_run_at).toLocaleString()}` : ""}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {workflow.version?.approvalStatus !== "approved" && (
                <button type="button" disabled={busyId === workflow.id}
                  onClick={() => act(workflow.id, () => api.workflows.approve(workflow.id, workflow.version.graphHash),
                    () => "Exact graph approved and workflow activated.")}
                  className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground">
                  Approve exact graph
                </button>
              )}
              <button type="button" disabled={busyId === workflow.id}
                onClick={async () => {
                  const run = await act(workflow.id, () => api.workflows.dryRun(workflow.id),
                    (r) => `Dry-run ${r.status}. State-changing steps were mocked.`);
                  if (run) setRunDetail(run);
                }}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs">Dry-run</button>
              <button type="button" disabled={busyId === workflow.id || workflow.status !== "active"}
                onClick={async () => {
                  const run = await act(workflow.id, () => api.workflows.run(workflow.id),
                    (r) => `Run ${r.status}.`);
                  if (run) setRunDetail(run);
                }}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs disabled:opacity-50">Run now</button>
              {workflow.status === "active" ? (
                <button type="button" disabled={busyId === workflow.id}
                  onClick={() => act(workflow.id, () => api.workflows.update(workflow.id, { status: "paused" }))}
                  className="rounded-lg border border-border px-2.5 py-1.5 text-xs">Pause</button>
              ) : workflow.version?.approvalStatus === "approved" ? (
                <button type="button" disabled={busyId === workflow.id}
                  onClick={() => act(workflow.id, () => api.workflows.update(workflow.id, { status: "active" }))}
                  className="rounded-lg border border-border px-2.5 py-1.5 text-xs">Resume</button>
              ) : null}
            </div>
          </div>
          <ol className="mt-3 space-y-2">
            {(workflow.preview?.steps || []).map((step) => (
              <li key={step.id} className="rounded-lg bg-background/60 p-2 text-xs">
                <span className="font-medium">{step.order}. {step.description}</span>
                <span className="text-muted-foreground">
                  {" "}({step.kind}{step.toolId ? `: ${step.toolId}` : ""}, {step.readOnly ? "read-only" : "state-changing"}, approval: {step.approval}
                  {step.dependsOn.length ? `, after ${step.dependsOn.join(", ")}` : ""})
                </span>
              </li>
            ))}
          </ol>
        </article>
      ))}
      {runDetail && (
        <article className="rounded-2xl border border-border/70 bg-card/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Run proof · {runDetail.status}</h3>
            <div className="flex gap-2">
              {["queued", "running", "awaiting_approval"].includes(runDetail.status) && (
                <button type="button" className="rounded-lg border border-border px-2.5 py-1.5 text-xs"
                  onClick={async () => {
                    const run = await act(runDetail.id, () => api.workflows.control(runDetail.id, "stop"), () => "Stop requested.");
                    if (run) setRunDetail(run);
                  }}>Stop</button>
              )}
              {(runDetail.steps || []).filter((s) => ["failed", "dead_letter", "uncertain", "cancelled"].includes(s.status)).map((s) => (
                <button key={s.step_id} type="button" className="rounded-lg border border-border px-2.5 py-1.5 text-xs"
                  onClick={async () => {
                    const run = await act(runDetail.id, () => api.workflows.replay(runDetail.id, s.step_id),
                      (r) => `Replay ${r.status}; proven steps were skipped.`);
                    if (run) setRunDetail(run);
                  }}>Replay from {s.step_id}</button>
              ))}
            </div>
          </div>
          <div className="mt-3 space-y-2">
            {(runDetail.steps || []).map((step) => (
              <div key={step.step_id} className="rounded-lg bg-background/60 p-2 text-xs">
                <p className="font-medium">{step.step_id} · {step.status} · attempts {step.attempts}</p>
                {step.error && <p className="mt-1 text-destructive">{step.error}</p>}
                {step.output !== null && step.output !== undefined && (
                  <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-[11px]">
                    {JSON.stringify(step.output, null, 2).slice(0, 1500)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </article>
      )}
    </section>
  );
}

function defaultOneTime() {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const pad = (value) => String(value).padStart(2, "0");
  return `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T09:00`;
}
