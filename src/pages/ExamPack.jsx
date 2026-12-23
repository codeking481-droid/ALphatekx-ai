import React, { useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import PageContainer from "@/components/layout/PageContainer";
import {
  EXAM_FAILURE_CLASSES,
  EXAM_PACK_TASKS,
  EXAM_PROOF_KINDS,
  buildAttestationRecord,
  examPackMinProofs,
  examPackTask,
  summarizeAttestation,
} from "@/lib/exam-pack";

// Owner Hard Exam attempt pack: the PRIORITY 15 owner-live tasks
// (the other 29 live tasks still need owner pass^3 after these).
// One-tap copy prompts, screenshot checklist, pass/fail criteria,
// and an attestation recorder that hashes account/job/proof locally
// — raw identifiers are never stored or shown. A pass needs the
// full checklist confirmed plus enough distinct proof files;
// guest/deterministic passes never count as release proof.
async function sha256Hex(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

function CopyButton({ text, label = "Copy prompt" }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
      onClick={async () => {
        if (await copyText(text)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        }
      }}
    >
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      {copied ? "Copied" : label}
    </button>
  );
}

function Checklist({ items, idPrefix }) {
  const [checked, setChecked] = useState({});
  return (
    <ul className="space-y-1.5">
      {items.map((item, index) => {
        const key = `${idPrefix}-${index}`;
        return (
          <li key={key}>
            <label className="flex cursor-pointer items-start gap-2 text-sm leading-6 text-foreground">
              <input
                type="checkbox"
                className="mt-1.5 h-4 w-4 shrink-0"
                checked={Boolean(checked[key])}
                onChange={(event) => setChecked((prev) => ({ ...prev, [key]: event.target.checked }))}
              />
              <span className={checked[key] ? "text-muted-foreground line-through" : ""}>{item}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

const inputClass = "w-full rounded-lg border border-border bg-background px-3 py-2.5 text-sm text-foreground";

function AttestationRecorder() {
  const [taskId, setTaskId] = useState(EXAM_PACK_TASKS[0].id);
  const [status, setStatus] = useState("pass");
  const [build, setBuild] = useState("");
  const [account, setAccount] = useState("");
  const [job, setJob] = useState("");
  const [proofKind, setProofKind] = useState("screenshot");
  const [proofFiles, setProofFiles] = useState([]);
  const [pinBuild, setPinBuild] = useState("");
  const [checklist, setChecklist] = useState({});
  const [failureClass, setFailureClass] = useState(EXAM_FAILURE_CLASSES[0]);
  const [notes, setNotes] = useState("");
  const [records, setRecords] = useState([]);
  const [error, setError] = useState("");

  const addRecord = async (event) => {
    event.preventDefault();
    setError("");
    try {
      if (!account.trim()) throw new Error("Type your account id/email — it is hashed on this device and never stored raw.");
      if (!job.trim()) throw new Error("Type the job id from the attempt — it is hashed on this device and never stored raw.");
      // Real proof bytes only: each file hashed on-device, combined
      // hash over the per-file hashes. No file = no proof hash —
      // fail/not-run records an honest null, never a fabricated hash.
      const perFileHashes = [];
      for (const file of proofFiles) {
        perFileHashes.push(await sha256Hex(await file.arrayBuffer()));
      }
      const task = examPackTask(taskId);
      const checklistConfirmed = task.screenshots
        .filter((_, index) => checklist[`${taskId}-${index}`]).length;
      const record = buildAttestationRecord({
        taskId,
        status,
        build,
        pinBuild: pinBuild.trim() || null,
        accountHash: await sha256Hex(account.trim().toLowerCase()),
        jobHash: await sha256Hex(job.trim()),
        proofHash: perFileHashes.length ? await sha256Hex(perFileHashes.join(":")) : null,
        proof: proofFiles.map((file) => ({ kind: proofKind, ref: file.name })),
        checklistConfirmed,
        failureClass: status === "fail" ? failureClass : null,
        notes,
      });
      setRecords((prev) => [...prev, record]);
      // Raw identifiers leave the form immediately; only hashes stay.
      setAccount("");
      setJob("");
      setProofFiles([]);
      setChecklist({});
      setNotes("");
    } catch (recordError) {
      setError(recordError.message || "That attempt could not be recorded.");
    }
  };

  const attemptsJson = JSON.stringify({ attempts: records }, null, 2);
  const download = () => {
    const url = URL.createObjectURL(new Blob([attemptsJson], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "attempts.json";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <h2 className="text-lg font-semibold text-foreground">Record an attempt (attestation)</h2>
      <p className="mt-1 text-sm leading-6 text-muted-foreground">
        Account, job and proof files are hashed on this device. Only hashes, the build and
        your proof filenames are kept — no raw ids are shown or saved. Each task needs 3
        passes in a row on the same account and build, each with its own job and proof.
        A pass needs the full screenshot checklist ticked below plus enough distinct
        proof files; notes are redacted before saving.
      </p>
      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={addRecord}>
        <label className="text-sm text-foreground">Task
          <select className={inputClass} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
            {EXAM_PACK_TASKS.map((task) => <option key={task.id} value={task.id}>{task.id} — {task.title}</option>)}
          </select>
        </label>
        <label className="text-sm text-foreground">Result
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="pass">Pass</option>
            <option value="fail">Fail</option>
            <option value="not-run">Not run</option>
          </select>
        </label>
        <label className="text-sm text-foreground">Build (deployed commit/version)
          <input className={inputClass} value={build} onChange={(e) => setBuild(e.target.value)} placeholder="e.g. a181bec" autoComplete="off" />
        </label>
        <label className="text-sm text-foreground">Pinned build (optional — must match build)
          <input className={inputClass} value={pinBuild} onChange={(e) => setPinBuild(e.target.value)} placeholder="e.g. a181bec" autoComplete="off" />
        </label>
        <label className="text-sm text-foreground">Your account id/email (hashed, not stored)
          <input className={inputClass} value={account} onChange={(e) => setAccount(e.target.value)} autoComplete="off" />
        </label>
        <label className="text-sm text-foreground">Job id from the attempt (hashed, not stored)
          <input className={inputClass} value={job} onChange={(e) => setJob(e.target.value)} autoComplete="off" />
        </label>
        <label className="text-sm text-foreground">Proof kind
          <select className={inputClass} value={proofKind} onChange={(e) => setProofKind(e.target.value)}>
            {EXAM_PROOF_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
          </select>
        </label>
        <label className="text-sm text-foreground">
          Proof files (hashed on device — pass needs at least {examPackMinProofs(examPackTask(taskId))} distinct for {taskId})
          <input className={inputClass} type="file" multiple onChange={(e) => setProofFiles(Array.from(e.target.files || []))} />
        </label>
        {status === "fail" && (
          <label className="text-sm text-foreground">Failure class
            <select className={inputClass} value={failureClass} onChange={(e) => setFailureClass(e.target.value)}>
              {EXAM_FAILURE_CLASSES.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
            </select>
          </label>
        )}
        <label className="text-sm text-foreground">Notes
          <input className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} autoComplete="off" />
        </label>
        <fieldset className="sm:col-span-2">
          <legend className="text-sm font-medium text-foreground">
            Screenshot checklist for {taskId} — tick every item you actually captured (required for a pass)
          </legend>
          <ul className="mt-1.5 space-y-1.5">
            {examPackTask(taskId).screenshots.map((item, index) => {
              const key = `${taskId}-${index}`;
              return (
                <li key={key}>
                  <label className="flex cursor-pointer items-start gap-2 text-sm leading-6 text-foreground">
                    <input
                      type="checkbox"
                      className="mt-1.5 h-4 w-4 shrink-0"
                      checked={Boolean(checklist[key])}
                      onChange={(event) => setChecklist((prev) => ({ ...prev, [key]: event.target.checked }))}
                    />
                    <span>{item}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <div className="sm:col-span-2">
          <button type="submit" className="min-h-11 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90">
            Add attempt record
          </button>
          {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
        </div>
      </form>
      {records.length > 0 && (
        <div className="mt-4 space-y-3">
          <ul className="space-y-1 text-sm text-foreground">
            {records.map((record, index) => <li key={index}>{summarizeAttestation(record)}</li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            <CopyButton text={attemptsJson} label="Copy attempts JSON" />
            <button type="button" onClick={download} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground hover:bg-accent">
              <Download className="h-4 w-4" /> Download attempts.json
            </button>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            Score it with: npm run eval:exam -- --results attempts.json
          </p>
        </div>
      )}
    </section>
  );
}

export default function ExamPack() {
  return (
    <PageContainer
      title="Hard Exam pack"
      description="Priority 15 owner-live tasks (EX-01–EX-10, EX-25, EX-27, EX-48–EX-50) — the other 29 live tasks still need owner pass^3 after these. Run each on your real signed-in account, 3 times in a row, screenshot the proof, then record the attempt below. Guest, mock or deterministic passes never count as release proof."
    >
      <div className="space-y-4">
        <AttestationRecorder />
        {EXAM_PACK_TASKS.map((task) => (
          <section key={task.id} className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <h2 className="break-words text-base font-semibold text-foreground">{task.id} — {task.title}</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">{task.setup}</p>
            <div className="mt-3 space-y-2">
              {task.prompts.map((prompt, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2 rounded-xl bg-muted p-3">
                  <code className="min-w-0 flex-1 break-words text-sm leading-6 text-foreground">{prompt}</code>
                  <CopyButton text={prompt} />
                </div>
              ))}
            </div>
            <h3 className="mt-4 text-sm font-semibold text-foreground">Screenshot checklist</h3>
            <div className="mt-1.5"><Checklist items={task.screenshots} idPrefix={task.id} /></div>
            <h3 className="mt-4 text-sm font-semibold text-foreground">Pass</h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-6 text-foreground">
              {task.pass.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <h3 className="mt-3 text-sm font-semibold text-foreground">Fail</h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-6 text-foreground">
              {task.fail.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </PageContainer>
  );
}
