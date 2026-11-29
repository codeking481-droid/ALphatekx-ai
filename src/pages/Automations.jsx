import React, { useEffect, useState } from "react";
import { Clock3, Loader2, Pause, Play, Trash2, Pencil } from "lucide-react";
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

  const refresh = async () => {
    try {
      const result = await api.automations.list();
      setItems(result.items || []);
      setSelectedId((current) => result.items?.some((item) => item.id === current)
        ? current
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
    api.automations.runs(selectedId)
      .then((result) => setRuns(result.items || []))
      .catch((requestError) => setError(requestError.message || "Automation history couldn't be loaded."));
  }, [selectedId]);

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
    if (!window.confirm(`Delete automation “${automation.name}”?`)) return;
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
    <PageContainer title="Automations" description="Scheduled Biz work that runs on the server, with approval and run history.">
      {error && <p role="alert" className="mb-4 rounded-lg border border-destructive/25 px-3 py-2 text-sm text-destructive">{error}</p>}
      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading automations…</div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.5fr)]">
          <section className="space-y-2">
            {items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                No automations yet. Ask Biz to create one in chat.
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
                  {automation.timezone} · {automation.status === "completed" ? "Done" : automation.status}
                  {Number.isInteger(automation.schedule?.maxRuns) && (
                    <> · Runs done {automation.runs_done || 0}/{automation.schedule.maxRuns}</>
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
                        {selected.trigger_type} · {selected.timezone} · {selected.status === "completed" ? "Done" : selected.status}
                        {Number.isInteger(selected.schedule?.maxRuns) && (
                          <> · Runs done {selected.runs_done || 0}/{selected.schedule.maxRuns}</>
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
                        <p className="text-xs font-medium">{run.status} · {new Date(run.started_at).toLocaleString()}</p>
                        {run.error && <p className="mt-1 text-xs text-destructive">{run.error}</p>}
                        {run.what_was_done?.length ? (
                          <p className="mt-1 text-xs text-muted-foreground">{run.what_was_done.map((item) => item.description || item.toolId).join("; ")}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </article>
              </>
            )}
          </section>
        </div>
      )}
    </PageContainer>
  );
}
