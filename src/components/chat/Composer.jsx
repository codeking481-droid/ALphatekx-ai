import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, AudioLines, Check, Cloud, FileText, FolderKanban, Laptop, Loader2, Linkedin, Mic, Paperclip, Plus, Square, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { api } from "@/api/client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const MAX_FILES_PER_MESSAGE = 5;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const READABLE_FILE_NAME = /\.(?:txt|md|csv|json|pdf|docx|xlsx|png|jpe?g|webp|gif)$/i;
const READABLE_FILE_FORMATS = "images, PDF, DOCX, XLSX, TXT, Markdown, CSV, and JSON";

/**
 * @param {{
 *   value: string,
 *   onChange: (value: string) => void,
 *   onSend: (value: string, attachments: Array<{ name: string, url: string, type: string }>) => Promise<boolean>,
 *   onVoice: () => void,
 *   projects?: Array<{ id: string, name: string }>,
 *   selectedProjectId?: string,
 *   onProjectChange?: (projectId: string) => void,
 *   computerMode: "laptop" | "biz",
 *   onComputerModeChange: (mode: "laptop" | "biz") => void,
 *   sending: boolean
 * }} props
 */
export default function Composer({
  value,
  onChange,
  onSend,
  onVoice,
  projects = [],
  selectedProjectId = "",
  onProjectChange = () => {},
  computerMode = "laptop",
  onComputerModeChange = () => {},
  sending,
}) {
  const textareaRef = useRef(null);
  const fileRef = useRef(null);
  const recognitionRef = useRef(null);
  const baseTextRef = useRef("");
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState("");
  const [linkedinConnected, setLinkedinConnected] = useState(false);

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !sending && !uploading;

  useEffect(() => {
    let active = true;
    api.linkedin.status()
      .then((status) => {
        if (active) setLinkedinConnected(status.connected === true);
      })
      .catch((error) => {
        if (active) setNotice(error.message || "LinkedIn status couldn't be checked.");
      });
    return () => { active = false; };
  }, []);

  const resize = () => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = window.matchMedia("(min-width: 768px)").matches ? 220 : 84;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  };

  const handleInput = (event) => {
    onChange(event.target.value);
    requestAnimationFrame(resize);
  };

  const handleFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    if (uploading) return;

    setNotice("");
    setUploading(true);
    const remainingSlots = Math.max(0, MAX_FILES_PER_MESSAGE - attachments.length);
    const selectedFiles = files.slice(0, remainingSlots);
    const uploadedFiles = [];
    const issues = [];

    if (files.length > remainingSlots) {
      issues.push(`Biz can read up to ${MAX_FILES_PER_MESSAGE} files per message. Remove a file to attach more.`);
    }

    try {
      for (const file of selectedFiles) {
        if (!READABLE_FILE_NAME.test(file.name)) {
          issues.push(`${file.name}: supported formats are ${READABLE_FILE_FORMATS}.`);
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          issues.push(`${file.name} is larger than 20 MB.`);
          continue;
        }

        try {
          const uploaded = await api.upload(file);
          uploadedFiles.push({ name: uploaded.name, url: uploaded.url, type: uploaded.type });
        } catch (error) {
          issues.push(`${file.name}: ${error.message || "couldn't be attached. Please try again."}`);
        }
      }

      if (uploadedFiles.length) {
        setAttachments((previous) => [...previous, ...uploadedFiles].slice(0, MAX_FILES_PER_MESSAGE));
      }
    } finally {
      setUploading(false);
    }
    setNotice(
      issues.length
        ? issues.join(" ")
        : `${uploadedFiles.length} file${uploadedFiles.length === 1 ? "" : "s"} attached. Biz will read them when you send.`,
    );
  };

  const toggleDictation = () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setNotice("Dictation isn't available in this browser.");
      return;
    }

    if (listening) {
      recognitionRef.current?.stop();
      return;
    }

    setNotice("");
    const recognition = new SpeechRecognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = true;
    baseTextRef.current = value ? `${value} ` : "";

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      onChange((baseTextRef.current + transcript).replace(/^\s+/, ""));
      requestAnimationFrame(resize);
    };
    recognition.onerror = () => {
      setListening(false);
      setNotice("Dictation didn't start. Check microphone access.");
    };
    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    recognition.start();
    setListening(true);
  };

  const submit = async (message = value.trim()) => {
    if (!canSend || (!message && !attachments.length)) return;
    const submittedMessage = message || "Please read and summarize the attached file(s).";
    const ok = await onSend(submittedMessage, attachments);
    if (ok) {
      setAttachments([]);
      setNotice("");
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
        textareaRef.current.style.overflowY = "hidden";
      }
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const iconButton =
    "flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div>
      <div
        className={cn(
          "rounded-[24px] border border-primary/20 bg-secondary px-3 py-2 shadow-[0_8px_32px_-18px_hsl(var(--foreground)/0.18)] backdrop-blur-xl transition-colors md:rounded-[28px] md:pb-3 md:pt-3",
          "focus-within:border-primary/40 focus-within:bg-secondary",
          listening && "border-primary/40"
        )}
      >
        {attachments.length > 0 && (
          <div className="mb-1.5 px-1.5 pt-0.5">
            <div className="flex flex-wrap gap-1.5">
              {attachments.map((file, index) => (
                <span
                  key={`${file.url}-${index}`}
                  className="flex max-w-[220px] items-center gap-2 rounded-lg border border-border/70 bg-background/50 py-1 pl-2 pr-1 text-[12px] text-foreground/85"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} />
                  <span className="truncate">{file.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== index))}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <X className="h-3 w-3" strokeWidth={2} />
                  </button>
                </span>
              ))}
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">
              Readable formats: {READABLE_FILE_FORMATS}. Up to 5 files, 20 MB each.
            </p>
          </div>
        )}

        <div className="flex min-w-0 items-center gap-1 md:items-end md:gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx,.png,.jpg,.jpeg,.webp,.gif,text/plain,text/markdown,text/csv,application/json,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/*"
            multiple
            className="hidden"
            onChange={handleFiles}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="More message options"
                title="More options"
                className={cn(iconButton, "h-10 w-10 shrink-0 md:hidden")}
              >
                <Plus className="h-5 w-5" strokeWidth={1.8} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" sideOffset={8} className="max-h-[70vh] w-64 overflow-y-auto">
              <DropdownMenuItem
                disabled={uploading || attachments.length >= MAX_FILES_PER_MESSAGE}
                onSelect={() => fileRef.current?.click()}
              >
                <Paperclip className="h-4 w-4" />
                Attach a file
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Computer</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => onComputerModeChange("laptop")}>
                <Laptop className="h-4 w-4" />
                My Laptop
                {computerMode === "laptop" && <Check className="ml-auto h-4 w-4" />}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onComputerModeChange("biz")}>
                <Cloud className="h-4 w-4" />
                Biz Computer
                {computerMode === "biz" && <Check className="ml-auto h-4 w-4" />}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Project</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => onProjectChange("")}>
                <FolderKanban className="h-4 w-4" />
                General
                {!selectedProjectId && <Check className="ml-auto h-4 w-4" />}
              </DropdownMenuItem>
              {projects.map((project) => (
                <DropdownMenuItem key={project.id} onSelect={() => onProjectChange(project.id)}>
                  <span className="min-w-0 truncate">{project.name}</span>
                  {selectedProjectId === project.id && <Check className="ml-auto h-4 w-4" />}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onVoice}>
                <AudioLines className="h-4 w-4" />
                Voice conversation
              </DropdownMenuItem>
              {linkedinConnected && (
                <DropdownMenuItem
                  disabled={!value.trim() || !canSend}
                  onSelect={() => submit(`Post to LinkedIn: ${value.trim()}`)}
                >
                  <Linkedin className="h-4 w-4 text-[#0A66C2]" />
                  LinkedIn
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            placeholder="Message Biz..."
            className="max-h-[84px] min-h-11 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-1 text-[16px] leading-[1.5] text-foreground placeholder:text-muted-foreground/70 focus:outline-none md:min-h-12 md:max-h-[220px]"
          />
          <button
            type="button"
            onClick={toggleDictation}
            aria-label={listening ? "Stop dictation" : "Dictate a message"}
            title="Dictate a message"
            className={cn(
              iconButton,
              "h-10 w-10 shrink-0 md:hidden",
              listening && "bg-primary/[0.15] text-primary hover:bg-primary/20 hover:text-primary"
            )}
          >
            {listening ? (
              <Square className="h-3 w-3" strokeWidth={2} fill="currentColor" />
            ) : (
              <Mic className="h-5 w-5" strokeWidth={1.7} />
            )}
          </button>
          <button
            type="button"
            onClick={() => submit()}
            disabled={!canSend}
            aria-label="Send message"
            title="Send"
            className={cn(
              "flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-all md:ml-auto",
              canSend
                ? "bg-primary text-white hover:opacity-90"
                : "bg-muted text-muted-foreground/50"
            )}
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
            ) : (
              <ArrowUp className="h-5 w-5" strokeWidth={2.1} />
            )}
          </button>
        </div>

        <div className="mt-2 hidden min-w-0 flex-wrap items-center justify-between gap-2 md:flex">
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              aria-label="Attach a file"
              title="Attach a file"
              className={cn(iconButton, "h-9 w-9")}
              disabled={uploading || attachments.length >= MAX_FILES_PER_MESSAGE}
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.8} />
              ) : (
                <Paperclip className="h-5 w-5" strokeWidth={1.7} />
              )}
            </button>

            <button
              type="button"
              onClick={toggleDictation}
              aria-label={listening ? "Stop dictation" : "Dictate a message"}
              title="Dictate a message"
              className={cn(
                iconButton,
                "h-9 w-9",
                listening && "bg-primary/[0.15] text-primary hover:bg-primary/20 hover:text-primary"
              )}
            >
              {listening ? (
                <Square className="h-3 w-3" strokeWidth={2} fill="currentColor" />
              ) : (
                <Mic className="h-5 w-5" strokeWidth={1.7} />
              )}
            </button>

            <button
              type="button"
              onClick={onVoice}
              aria-label="Start voice conversation"
              title="Voice conversation"
              className={cn(iconButton, "h-9 w-9")}
            >
              <AudioLines className="h-5 w-5" strokeWidth={1.7} />
            </button>
          </div>

          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            <div className="flex shrink-0 items-center gap-1 rounded-full border border-border/70 p-0.5" role="group" aria-label="Computer mode">
              <button
                type="button"
                onClick={() => onComputerModeChange("laptop")}
                aria-pressed={computerMode === "laptop"}
                title="Use my paired laptop"
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10px] font-medium transition-colors",
                  computerMode === "laptop" ? "bg-primary/[0.12] text-primary" : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Laptop className="h-3.5 w-3.5" /> My Laptop
              </button>
              <button
                type="button"
                onClick={() => onComputerModeChange("biz")}
                aria-pressed={computerMode === "biz"}
                title="Use Biz's isolated browser"
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10px] font-medium transition-colors",
                  computerMode === "biz" ? "bg-primary/[0.12] text-primary" : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Cloud className="h-3.5 w-3.5" /> Biz Computer
              </button>
            </div>

            <label className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-border/70 px-2 text-[11.5px] text-muted-foreground">
              <FolderKanban className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
              <select
                aria-label="Project"
                value={selectedProjectId}
                onChange={(event) => onProjectChange(event.target.value)}
                className="w-[84px] min-w-0 truncate bg-transparent text-xs text-foreground outline-none"
              >
                <option value="">General</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
            </label>

            {linkedinConnected && (
              <button
                type="button"
                onClick={() => submit(`Post to LinkedIn: ${value.trim()}`)}
                disabled={!value.trim() || !canSend}
                title="Send this draft through Biz; review it in Approvals"
                aria-label="Use LinkedIn tool and review the post in Approvals"
                className="inline-flex h-10 items-center gap-2 rounded-full border border-primary/70 px-3 text-xs font-semibold text-primary transition-colors hover:bg-primary/[0.15] disabled:opacity-40"
              >
                <Linkedin className="h-4 w-4 text-[#0A66C2]" />
                <span>LinkedIn</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {notice && <p role="status" aria-live="polite" className="mt-2 px-1 text-[12px] text-muted-foreground">{notice}</p>}
    </div>
  );
}
