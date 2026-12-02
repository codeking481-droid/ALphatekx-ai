import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, ShieldCheck, Sparkles, Trash2, Upload, X } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";

export default function Skills() {
  const [skills, setSkills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyName, setBusyName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftInstructions, setDraftInstructions] = useState("");
  const fileInput = useRef(null);
  const folderInput = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api.skills.list();
      setSkills(data.items || []);
      setError("");
    } catch (requestError) {
      setError(requestError.message || "Skills couldn't be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
  }, []);

  const uploadSkill = async (file, options = {}) => {
    if (!file) return;
    setBusyName("upload");
    setError("");
    setNotice("");
    try {
      const result = await api.skills.install(file, options);
      const skillName = result.skill?.name || result.approval?.name || file.name;
      const tools = result.skill?.tools || result.approval?.tools || [];
      const supportCount = result.supportingFilesCount || options.supportingFiles?.length || 0;
      const success = result.status === "pending_approval"
        ? `“${skillName}” needs approval before it can be installed.`
        : `Skill ${skillName} uploaded ✅ - Tools: ${tools.length ? tools.join(", ") : "none"}${supportCount ? ` - Supporting files: ${supportCount} (scripts are never run)` : ""} - Now available in chat.`;
      setNotice([success, ...(result.warnings || [])].join("\n"));
      await refresh();
      return true;
    } catch (requestError) {
      setError(requestError.message || "Skill couldn't be installed.");
      return false;
    } finally {
      setBusyName("");
    }
  };

  const createSkill = async (event) => {
    event.preventDefault();
    const slug = draftName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!slug || slug.length > 64) {
      setError("Enter a skill name that can be converted to a short, lowercase name.");
      return;
    }
    if (!draftDescription.trim() || !draftInstructions.trim()) {
      setError("Add a short description and instructions for the skill.");
      return;
    }
    const markdown = `---\nname: ${slug}\ndescription: ${JSON.stringify(draftDescription.trim())}\nversion: 1.0.0\n---\n\n${draftInstructions.trim()}\n`;
    const file = new File([markdown], `${slug}.md`, { type: "text/markdown" });
    const installed = await uploadSkill(file, { fallbackName: slug });
    if (installed) {
      setDraftName("");
      setDraftDescription("");
      setDraftInstructions("");
      setComposerOpen(false);
    }
  };

  const install = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    await uploadSkill(file);
  };

  const installFolder = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    const skillFiles = files.filter((file) => file.name.toLowerCase() === "skill.md");
    if (skillFiles.length !== 1) {
      setError(skillFiles.length
        ? "The folder contains multiple SKILL.md files. Select a folder with exactly one."
        : "No SKILL.md found in the selected folder. Choose a folder containing SKILL.md.");
      return;
    }
    const skillFile = skillFiles[0];
    const relativePath = skillFile.webkitRelativePath || skillFile.name;
    const parts = relativePath.split("/").filter(Boolean);
    const fallbackName = parts.length > 1 ? parts[parts.length - 2] : skillFile.name.replace(/\.md$/i, "");
    const skillRoot = parts.slice(0, -1).join("/");
    const supportingFiles = [];
    const ignored = [];
    for (const file of files) {
      if (file === skillFile) continue;
      const filePath = file.webkitRelativePath || file.name;
      const relativePath = filePath.startsWith(`${skillRoot}/`) ? filePath.slice(skillRoot.length + 1) : "";
      if (/^(scripts|references|assets)\/.+/i.test(relativePath)) supportingFiles.push({ file, path: relativePath });
      else ignored.push(filePath);
    }
    if (supportingFiles.length > 8 || supportingFiles.some(({ file }) => file.size > 2 * 1024 * 1024) ||
      supportingFiles.reduce((sum, { file }) => sum + file.size, 0) > 4 * 1024 * 1024) {
      setError("A skill folder can include up to 8 supporting files and 4 MiB total (2 MiB per file).");
      return;
    }
    const allIgnoredFiles = ignored;
    const ignoredFiles = allIgnoredFiles.length > 20
      ? [...allIgnoredFiles.slice(0, 19), `${allIgnoredFiles.length - 19} additional files`]
      : allIgnoredFiles;
    await uploadSkill(skillFile, { fallbackName, ignoredFiles, supportingFiles });
  };

  const setEnabled = async (skill) => {
    setBusyName(skill.name);
    setError("");
    setNotice("");
    try {
      const result = await api.skills.setEnabled(skill.name, !skill.enabled);
      setNotice(result.status === "pending_approval"
        ? `“${skill.name}” needs approval before it can be enabled.`
        : `“${skill.name}” is ${result.status}.`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Skill setting couldn't be changed.");
    } finally {
      setBusyName("");
    }
  };

  const remove = async (skill) => {
    if (!window.confirm(`Remove “${skill.name}” from your skills?`)) return;
    setBusyName(skill.name);
    setError("");
    setNotice("");
    try {
      await api.skills.remove(skill.name);
      setNotice(`“${skill.name}” was removed from your skills.`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Skill couldn't be removed.");
    } finally {
      setBusyName("");
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-8 sm:py-12">
      <header className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/[0.15] text-primary">
            <Sparkles className="h-5 w-5" strokeWidth={1.8} />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Skills</h1>
            <p className="mt-1 text-sm text-muted-foreground">Optional Markdown guidance. Built-in tools work with no skills enabled.</p>
          </div>
        </div>
        <div>
          <input
            ref={fileInput}
            type="file"
            accept=".md,.zip,text/markdown,application/zip"
            onChange={install}
            className="sr-only"
            aria-label="Upload a SKILL.md file or ZIP"
          />
          <input
            ref={folderInput}
            type="file"
            multiple
            onChange={installFolder}
            className="sr-only"
            aria-label="Upload a skill folder"
          />
          <button
            type="button"
            disabled={Boolean(busyName)}
            onClick={() => fileInput.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {busyName === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Install skill
          </button>
          <button
            type="button"
            disabled={Boolean(busyName)}
            onClick={() => folderInput.current?.click()}
            className="ml-2 inline-flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-medium text-foreground disabled:opacity-50"
          >
            Upload folder
          </button>
          <button
            type="button"
            disabled={Boolean(busyName)}
            onClick={() => setComposerOpen((current) => !current)}
            className="ml-2 inline-flex items-center gap-2 rounded-lg border border-primary/30 px-3.5 py-2 text-sm font-medium text-primary hover:bg-primary/[0.06] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" /> Create skill
          </button>
        </div>
      </header>

      <p className="mb-6 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-xs leading-5 text-muted-foreground">
        Upload a <code>SKILL.md</code>, ZIP, or folder containing one. The <code>scripts/</code>, <code>references/</code>, and <code>assets/</code> folders are stored as inert supporting files; scripts are never executed. Skills are isolated per account, and existing permissions and approvals still apply.
      </p>

      {error && <div role="alert" className="mb-4 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-4 py-3 text-sm text-destructive">{error}</div>}
      {notice && <div role="status" className="mb-4 whitespace-pre-line rounded-xl border border-primary/20 bg-primary/[0.05] px-4 py-3 text-sm text-foreground">{notice} {notice.includes("needs approval") && <Link className="ml-1 underline" to="/approvals">Review it</Link>}</div>}

      {composerOpen && (
        <form onSubmit={createSkill} className="mb-5 space-y-3 rounded-2xl border border-primary/20 bg-card/70 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Create a skill from instructions</h2>
              <p className="mt-1 text-xs text-muted-foreground">Give Biz reusable steps. Uploaded scripts are stored as files and never executed.</p>
            </div>
            <button type="button" onClick={() => setComposerOpen(false)} disabled={Boolean(busyName)} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent disabled:opacity-50" aria-label="Close skill form">
              <X className="h-4 w-4" />
            </button>
          </div>
          <label className="block text-xs font-medium text-muted-foreground">
            Skill name
            <input
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              maxLength={100}
              required
              placeholder="e.g. LinkedIn weekly planner"
              className="mt-1.5 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70"
            />
          </label>
          <label className="block text-xs font-medium text-muted-foreground">
            Short description
            <input
              value={draftDescription}
              onChange={(event) => setDraftDescription(event.target.value)}
              maxLength={300}
              required
              placeholder="When should Biz use this skill?"
              className="mt-1.5 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70"
            />
          </label>
          <label className="block text-xs font-medium text-muted-foreground">
            Instructions
            <textarea
              value={draftInstructions}
              onChange={(event) => setDraftInstructions(event.target.value)}
              maxLength={60000}
              rows={6}
              required
              placeholder={"1. Describe the steps Biz should follow.\n2. Say what a good result looks like.\n3. Note any limits or approval requirements."}
              className="mt-1.5 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70"
            />
          </label>
          <div className="flex justify-end">
            <button type="submit" disabled={Boolean(busyName) || !draftName.trim() || !draftDescription.trim() || !draftInstructions.trim()} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {busyName === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Save skill
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading skills…</div>
      ) : skills.length === 0 ? (
        <div className="rounded-2xl border border-border/70 bg-card/60 px-5 py-8 text-sm text-muted-foreground">
          No skills are installed. Biz can still reason and use its built-in tools.
        </div>
      ) : (
        <div className="space-y-3">
          {skills.map((skill) => (
            <article key={skill.name} className="rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold">{skill.name}</h2>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">v{skill.version}</span>
                    {skill.bundled && <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">Example</span>}
                    {skill.builtin && <span className="rounded-full border border-primary/20 bg-primary/[0.05] px-2 py-0.5 text-[10px] text-primary">Built-in</span>}
                    <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">{skill.source}</span>
                  </div>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{skill.description}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">What it can create</span>
                    {(skill.creates || ["text"]).map((type) => (
                      <span key={type} className="rounded-full border border-primary/20 bg-primary/[0.05] px-2 py-0.5 text-[10px] capitalize text-primary">{type}</span>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <span className="mr-1 self-center text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Tools</span>
                    {(skill.tools || []).length
                      ? skill.tools.map((tool) => <span key={tool} className="rounded-md bg-muted/70 px-2 py-1 font-mono text-[10px] text-muted-foreground">{tool}</span>)
                      : <span className="rounded-md bg-muted/70 px-2 py-1 text-[10px] text-muted-foreground">Selected from available tools when needed</span>}
                  </div>
                  {skill.markdownPreview && (
                    <details className="mt-3 rounded-lg border border-border/70 bg-background/50">
                      <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-foreground/80">
                        Preview SKILL.md
                      </summary>
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap border-t border-border/70 px-3 py-2.5 font-mono text-[11px] leading-5 text-muted-foreground">
                        {skill.markdownPreview}
                        {skill.markdownPreviewTruncated ? "\n\n[Preview truncated]" : ""}
                      </pre>
                    </details>
                  )}
                  {skill.dangerous && (
                    <p className="mt-3 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                      <ShieldCheck className="h-3.5 w-3.5" /> Skills requesting protected tools require approval to install or enable.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={skill.enabled}
                    aria-label={`${skill.enabled ? "Disable" : "Enable"} ${skill.name}`}
                    disabled={Boolean(busyName) || skill.builtin}
                    onClick={() => setEnabled(skill)}
                    className={`relative h-6 w-11 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${skill.enabled ? "bg-primary" : "bg-muted"}`}
                  >
                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${skill.enabled ? "translate-x-[22px]" : "translate-x-0.5"}`} />
                  </button>
                  {!skill.bundled && !skill.builtin && (
                    <button
                      type="button"
                      aria-label={`Delete ${skill.name}`}
                      title="Delete skill"
                      disabled={Boolean(busyName)}
                      onClick={() => remove(skill)}
                      className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    >
                      {busyName === skill.name ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
