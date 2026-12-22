import React, { useCallback, useEffect, useState } from "react";
import { Brain, Check, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { api } from "@/api/client";
import PageContainer from "@/components/layout/PageContainer";

const MEMORY_TYPES = [
  { value: "fact", label: "Fact" },
  { value: "preference", label: "Preference" },
  { value: "project", label: "Project" },
  { value: "lesson-learned", label: "Lesson learned" },
];

const LEGACY_TYPES = {
  conversation_context: "Fact",
  project_context: "Project",
  task_history: "Lesson learned",
  agent_history: "Lesson learned",
};

const SOURCE_LABELS = {
  "chat:auto": "Auto-saved from chat",
  "chat:explicit": "Saved from chat",
  "settings:manual": "Added by you",
};

// Memory content sometimes arrives as JSON (or double-encoded JSON). The
// page must read as human facts, never raw JSON, so parse it into labelled
// readable lines for display only — editing/saving still uses the exact
// stored content, unchanged.
function humanKey(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

function humanValue(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return value.toLocaleString();
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime())) return date.toLocaleString();
  }
  return text;
}

function readableLines(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return [];
  if (typeof value === "string") {
    const text = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    if (/^[{[]/.test(text) || /^"/.test(text)) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object") return readableLines(parsed, depth + 1);
        if (typeof parsed === "string") return readableLines(parsed, depth + 1);
      } catch { /* not JSON after all: fall through to plain text */ }
    }
    return text ? [{ label: "", text, depth }] : [];
  }
  if (Array.isArray(value)) {
    const primitives = value.filter((item) => item === null || typeof item !== "object");
    const objects = value.filter((item) => item && typeof item === "object");
    const lines = [];
    const joined = primitives.map(humanValue).filter(Boolean).join(", ");
    if (joined) lines.push({ label: "", text: joined, depth });
    objects.forEach((item) => lines.push(...readableLines(item, depth)));
    return lines;
  }
  if (typeof value === "object") {
    const lines = [];
    Object.entries(value).forEach(([key, entry]) => {
      if (key === "id" || key.endsWith("_id") || entry === null || entry === undefined || entry === "") return;
      if (entry && typeof entry === "object") {
        const nested = readableLines(entry, depth + 1);
        if (nested.length === 1 && !nested[0].label) {
          lines.push({ label: humanKey(key), text: nested[0].text, depth });
        } else if (nested.length) {
          lines.push({ label: humanKey(key), text: "", depth }, ...nested);
        }
      } else if (typeof entry === "string" && /^[{[]/.test(entry.trim())) {
        const nested = readableLines(entry, depth + 1);
        if (nested.length === 1 && !nested[0].label) {
          lines.push({ label: humanKey(key), text: nested[0].text, depth });
        } else if (nested.length) {
          lines.push({ label: humanKey(key), text: "", depth }, ...nested);
        } else {
          lines.push({ label: humanKey(key), text: humanValue(entry), depth });
        }
      } else {
        lines.push({ label: humanKey(key), text: humanValue(entry), depth });
      }
    });
    return lines;
  }
  const text = humanValue(value);
  return text ? [{ label: "", text, depth }] : [];
}

function memoryLines(memory) {
  const lines = readableLines(memory?.content);
  if (!lines.length) return [{ label: "", text: "Saved memory", depth: 0 }];
  const base = Math.min(...lines.map((line) => line.depth));
  return lines.map((line) => ({ ...line, depth: line.depth - base }));
}

function savedLabel(memory) {
  const raw = memory?.updated_at || memory?.created_at;
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  return `Saved ${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

export default function Memory() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editContent, setEditContent] = useState("");
  const [editKind, setEditKind] = useState("fact");
  const [adding, setAdding] = useState(false);
  const [newContent, setNewContent] = useState("");
  const [newKind, setNewKind] = useState("fact");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const result = await api.memories.list();
      setItems(result.items || []);
      setError("");
    } catch (requestError) {
      setError(requestError.message || "Saved memories couldn't be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const beginEdit = (memory) => {
    setEditingId(memory.id);
    setEditContent(memory.content);
    setEditKind(MEMORY_TYPES.some(({ value }) => value === memory.kind) ? memory.kind : "fact");
    setError("");
    setNotice("");
  };

  const addMemory = async (event) => {
    event.preventDefault();
    setBusy("new");
    setError("");
    setNotice("");
    try {
      await api.memories.create({ kind: newKind, content: newContent, source: "settings:manual" });
      setAdding(false);
      setNewContent("");
      setNewKind("fact");
      setNotice("Memory saved. Biz can use it in future chats.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Memory couldn't be saved.");
    } finally {
      setBusy("");
    }
  };

  const saveEdit = async (memory) => {
    setBusy(memory.id);
    setError("");
    setNotice("");
    try {
      await api.memories.update(memory.id, { kind: editKind, content: editContent });
      setEditingId(null);
      setNotice("Memory updated.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Memory couldn't be updated.");
    } finally {
      setBusy("");
    }
  };

  const remove = async (memory) => {
    if (!window.confirm("Delete this saved memory?")) return;
    setBusy(memory.id);
    setError("");
    setNotice("");
    try {
      await api.memories.remove(memory.id);
      setItems((current) => current.filter((item) => item.id !== memory.id));
      setNotice("Memory deleted.");
    } catch (requestError) {
      setError(requestError.message || "Memory couldn't be deleted.");
    } finally {
      setBusy("");
    }
  };

  const removeAll = async () => {
    if (!window.confirm("Delete all saved memories? This cannot be undone.")) return;
    setBusy("all");
    setError("");
    setNotice("");
    try {
      await api.memories.removeAll();
      setItems([]);
      setEditingId(null);
      setNotice("All saved memories were deleted.");
    } catch (requestError) {
      setError(requestError.message || "Memories couldn't be deleted.");
    } finally {
      setBusy("");
    }
  };

  return (
    <PageContainer title="Memory" description="What Biz remembers about you.">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-xs leading-5 text-muted-foreground">
          Secrets are blocked.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAdding((current) => !current)}
            disabled={Boolean(busy)}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add memory
          </button>
          <button
            type="button"
            onClick={removeAll}
            disabled={!items.length || Boolean(busy)}
            className="inline-flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete all
          </button>
        </div>
      </div>

      {error && <p role="alert" className="mb-4 rounded-lg border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded-lg border border-primary/20 bg-primary/[0.05] px-3 py-2 text-sm">{notice}</p>}

      {adding && (
        <form onSubmit={addMemory} className="mb-4 space-y-3 rounded-2xl border border-primary/20 bg-card/70 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Add a memory for Biz</h2>
            <button type="button" onClick={() => setAdding(false)} disabled={Boolean(busy)} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent" aria-label="Close memory form">
              <X className="h-4 w-4" />
            </button>
          </div>
          <label className="block text-xs font-medium text-muted-foreground">
            Type
            <select
              value={newKind}
              onChange={(event) => setNewKind(event.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground sm:max-w-xs"
            >
              {MEMORY_TYPES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="block text-xs font-medium text-muted-foreground">
            What should Biz remember?
            <textarea
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
              maxLength={12000}
              rows={3}
              required
              placeholder="For example: I prefer concise answers and I’m building a small design studio."
              className="mt-1.5 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70"
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">Never save passwords, API keys, or sensitive personal information.</p>
            <button type="submit" disabled={Boolean(busy) || !newContent.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50">
              {busy === "new" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Save memory
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading memories…</div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-border/70 bg-card/60 px-5 py-8 text-sm text-muted-foreground">
          <Brain className="mb-3 h-5 w-5" />
          <p className="font-medium text-foreground">No memories saved yet</p>
          <p className="mt-1">Add a preference or project fact above, or tell Biz in chat to remember something useful.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((memory) => {
            const editing = editingId === memory.id;
            const lines = memoryLines(memory);
            const sourceLabel = SOURCE_LABELS[memory.source] || "";
            const saved = savedLabel(memory);
            return (
              <article key={memory.id} className="rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5">
                {editing ? (
                  <div className="space-y-3">
                    <label className="block text-xs font-medium text-muted-foreground">
                      Type
                      <select
                        value={editKind}
                        onChange={(event) => setEditKind(event.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground sm:max-w-xs"
                      >
                        {MEMORY_TYPES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label className="block text-xs font-medium text-muted-foreground">
                      Memory
                      <textarea
                        value={editContent}
                        onChange={(event) => setEditContent(event.target.value)}
                        maxLength={12000}
                        rows={3}
                        className="mt-1.5 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                      />
                    </label>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => saveEdit(memory)} disabled={Boolean(busy)} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50">
                        {busy === memory.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Save
                      </button>
                      <button type="button" onClick={() => setEditingId(null)} disabled={Boolean(busy)} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
                        <X className="h-3.5 w-3.5" /> Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                          {LEGACY_TYPES[memory.kind] || MEMORY_TYPES.find(({ value }) => value === memory.kind)?.label || humanKey(memory.kind || "Fact")}
                        </span>
                        {sourceLabel && <span className="text-[10px] text-muted-foreground">{sourceLabel}</span>}
                        {saved && <span className="text-[10px] text-muted-foreground">{saved}</span>}
                      </div>
                      <div className="space-y-1 text-sm leading-6 text-foreground">
                        {lines.map((line, index) => (
                          <p key={index} className="whitespace-pre-wrap break-words" style={line.depth ? { paddingLeft: `${line.depth * 14}px` } : undefined}>
                            {line.label && <span className="font-medium text-muted-foreground">{line.label}: </span>}
                            {line.text}
                          </p>
                        ))}
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button type="button" onClick={() => beginEdit(memory)} aria-label={`Edit memory: ${(lines[0]?.text || lines[0]?.label || "saved memory").slice(0, 40)}`} disabled={Boolean(busy)} className="rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50">
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button type="button" onClick={() => remove(memory)} aria-label="Delete memory" disabled={Boolean(busy)} className="rounded-md p-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50">
                        {busy === memory.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </PageContainer>
  );
}
