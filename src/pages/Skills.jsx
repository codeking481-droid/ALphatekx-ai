import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Loader2, Plus, ShieldCheck, Trash2, Upload, X } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import PageContainer from "@/components/layout/PageContainer";

// Templates only open an editable draft in the create form below.
// Nothing is installed until the user reviews it and saves, which
// goes through the same create/install handler as a typed skill.
const TEMPLATES = [
  {
    name: "Weekly content planner",
    description: "Plan a week of posts for a business or channel, as drafts for approval.",
    instructions: [
      "1. Ask what is being promoted this week and who it is for, if that is not already clear.",
      "2. Plan one post per day: hook, main point, and call to action. Vary the format across the week.",
      "3. Write each post in full, ready to copy. Keep the voice plain and specific; no hype or invented results.",
      "4. Present the week as drafts for approval. Never post or schedule anything without explicit approval.",
    ].join("\n"),
  },
  {
    name: "Research brief",
    description: "Research a topic and return a short, sourced brief with unknowns stated.",
    instructions: [
      "1. Restate the question in one line, then research it with the tools available. Prefer primary sources.",
      "2. Lead with the answer, then the evidence. Link every key claim to its source.",
      "3. Separate confirmed facts from estimates, and say plainly what could not be verified.",
      "4. End with the practical next step the findings point to. Keep the brief short enough to read in two minutes.",
    ].join("\n"),
  },
  {
    name: "Lesson coach",
    description: "Teach one topic at a time with an analogy, exact wording, and a short quiz.",
    instructions: [
      "1. Teach one topic at a time. Start with a simple picture or hand analogy the learner can act out.",
      "2. Then give the exact definition or exam wording, slowly and on its own line, for memorising.",
      "3. Ask two or three short questions on what was just taught and mark the answers honestly.",
      "4. Re-teach any point that was missed before moving on. Keep each lesson short and encouraging.",
    ].join("\n"),
  },
  {
    name: "Customer reply drafts",
    description: "Draft short replies to customer messages; sending always waits for approval.",
    instructions: [
      "1. Read the customer message and identify what they are asking and what a complete answer needs.",
      "2. Draft a short, polite reply in plain words. Use only facts given; flag anything missing instead of inventing it.",
      "3. Offer one reply, not options, unless the tone is genuinely uncertain.",
      "4. Never send the reply. Present it as a draft for approval.",
    ].join("\n"),
  },
];

const ghostBtn = "inline-flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50";
const primaryBtn = "inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50";
const field = "mt-1.5 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70";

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
      const supportCount = result.supportingFilesCount || options.supportingFiles?.length || 0;
      const success = result.status === "pending_approval"
        ? `“${skillName}” needs approval before it can be installed.`
        : `“${skillName}” installed and available in chat.${supportCount ? ` ${supportCount} supporting file${supportCount === 1 ? "" : "s"} kept; scripts never run.` : ""}`;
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

  const openTemplate = (template) => {
    const hasDraft = draftName.trim() || draftDescription.trim() || draftInstructions.trim();
    if (hasDraft && !window.confirm("Replace the current draft with this template?")) return;
    setDraftName(template.name);
    setDraftDescription(template.description);
    setDraftInstructions(template.instructions);
    setError("");
    setNotice("");
    setComposerOpen(true);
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
    <PageContainer
      title="Skills"
      description="Reusable instructions Biz follows in chat. Scripts never run."
      actions={
        <div className="flex flex-wrap items-center gap-2">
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
            onClick={() => setComposerOpen((current) => !current)}
            className={primaryBtn}
          >
            <Plus className="h-4 w-4" /> Create
          </button>
          <button
            type="button"
            disabled={Boolean(busyName)}
            onClick={() => fileInput.current?.click()}
            className={ghostBtn}
          >
            {busyName === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Install
          </button>
          <button
            type="button"
            disabled={Boolean(busyName)}
            onClick={() => folderInput.current?.click()}
            className={ghostBtn}
          >
            Upload folder
          </button>
        </div>
      }
    >
      {error && <div role="alert" className="mb-4 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-4 py-3 text-sm text-destructive">{error}</div>}
      {notice && <div role="status" className="mb-4 whitespace-pre-line rounded-xl border border-border px-4 py-3 text-sm text-foreground">{notice} {notice.includes("needs approval") && <Link className="ml-1 underline" to="/approvals">Review it</Link>}</div>}

      {composerOpen ? (
        <form onSubmit={createSkill} className="mb-8 space-y-3 rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">New skill</h2>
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
              className={`${field} h-10`}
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
              className={`${field} h-10`}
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
              className={`${field} resize-y py-2`}
            />
          </label>
          <div className="flex justify-end">
            <button type="submit" disabled={Boolean(busyName) || !draftName.trim() || !draftDescription.trim() || !draftInstructions.trim()} className={primaryBtn}>
              {busyName === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Save skill
            </button>
          </div>
        </form>
      ) : (
        <section aria-label="Skill templates" className="mb-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Templates</h2>
            <p className="text-xs text-muted-foreground">Opens an editable draft. Nothing installs until you save.</p>
          </div>
          <div className="mt-3 divide-y divide-border/70 rounded-2xl border border-border/70 bg-card/70">
            {TEMPLATES.map((template) => (
              <button
                key={template.name}
                type="button"
                disabled={Boolean(busyName)}
                onClick={() => openTemplate(template)}
                aria-label={`Use ${template.name} template`}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50 disabled:opacity-50 sm:px-5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{template.name}</span>
                  <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">{template.description}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            ))}
          </div>
        </section>
      )}

      <section aria-label="Installed skills">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Installed{!loading && skills.length > 0 ? ` (${skills.length})` : ""}</h2>
          <p className="text-xs text-muted-foreground">Install accepts SKILL.md, ZIP, or a folder.</p>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading skills…</div>
        ) : skills.length === 0 ? (
          <p className="mt-3 rounded-2xl border border-dashed border-border px-5 py-8 text-sm text-muted-foreground">
            No skills yet. Start from a template, or install a SKILL.md.
          </p>
        ) : (
          <div className="mt-3 divide-y divide-border/70 rounded-2xl border border-border/70 bg-card/70">
            {skills.map((skill) => {
              const meta = [
                skill.builtin ? "Built-in" : skill.bundled ? "Example" : null,
                skill.version ? `v${skill.version}` : null,
              ].filter(Boolean).join(" · ");
              return (
                <article key={skill.name} className="px-4 py-4 sm:px-5">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold">
                        {skill.name}
                        {meta && <span className="ml-2 text-xs font-normal text-muted-foreground">{meta}</span>}
                      </h3>
                      {skill.description && (
                        <p className="mt-1 line-clamp-2 text-sm leading-6 text-muted-foreground">{skill.description}</p>
                      )}
                      {(skill.tools || []).length > 0 && (
                        <p className="mt-1.5 truncate font-mono text-[11px] text-muted-foreground" title={skill.tools.join(", ")}>
                          {skill.tools.join(", ")}
                        </p>
                      )}
                      {skill.dangerous && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Protected tools need approval to install or enable.
                        </p>
                      )}
                      {skill.markdownPreview && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                            Preview SKILL.md
                          </summary>
                          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-border/70 bg-background/50 px-3 py-2.5 font-mono text-[11px] leading-5 text-muted-foreground">
                            {skill.markdownPreview}
                            {skill.markdownPreviewTruncated ? "\n\n[Preview truncated]" : ""}
                          </pre>
                        </details>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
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
              );
            })}
          </div>
        )}
      </section>
    </PageContainer>
  );
}
