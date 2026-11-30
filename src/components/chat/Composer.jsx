import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, AudioLines, Cloud, FileText, FolderKanban, Laptop, Loader2, Linkedin, Mic, Paperclip, Square, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { api } from "@/api/client";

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
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  };

  const handleInput = (event) => {
    onChange(event.target.value);
    requestAnimationFrame(resize);
  };

  const handleFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;

    setNotice("");
    setUploading(true);
    try {
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) {
          setNotice(`${file.name} is larger than 20 MB.`);
          continue;
        }
        const uploaded = await api.upload(file);
        setAttachments((prev) => [...prev, { name: uploaded.name, url: uploaded.url, type: uploaded.type }]);
      }
    } catch (error) {
      setNotice(error.message || "That file couldn't be attached. Please try again.");
    } finally {
      setUploading(false);
    }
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
    if (!canSend || !message) return;
    const ok = await onSend(message, attachments);
    if (ok) {
      setAttachments([]);
      setNotice("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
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
          "rounded-[28px] border border-[#234534] bg-secondary px-3 pb-3 pt-3 shadow-[0_8px_32px_-18px_hsl(var(--foreground)/0.18)] backdrop-blur-xl transition-colors",
          "focus-within:border-primary/40 focus-within:bg-secondary",
          listening && "border-primary/40"
        )}
      >
        {attachments.length > 0 && (
          <div className="mb-1.5 flex flex-wrap gap-1.5 px-1.5 pt-0.5">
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
        )}

        <div className="flex min-w-0 items-end gap-2">
          <input ref={fileRef} type="file" multiple className="hidden" onChange={handleFiles} />
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            placeholder="Message Biz..."
            className="max-h-[220px] min-h-12 min-w-0 flex-1 resize-none bg-transparent px-1 pb-2 pt-1 text-[16px] leading-[1.6] text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => submit()}
            disabled={!canSend}
            aria-label="Send message"
            title="Send"
            className={cn(
              "flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-all",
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

        <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              aria-label="Attach a file"
              title="Attach a file"
              className={cn(iconButton, "h-9 w-9")}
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

      {notice && <p className="mt-2 px-1 text-[12px] text-muted-foreground">{notice}</p>}
    </div>
  );
}