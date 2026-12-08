import React, { useState } from "react";
import { Check, Copy, Download, FileText, RotateCw, Sparkles } from "lucide-react";
import Markdown from "@/components/chat/Markdown";
import InlineApprovalCard from "@/components/chat/InlineApprovalCard";
import { BizBrowserScreenshot } from "./LiveVideo.js";
import { getMotionGraphicId, getVerifiedMediaArtifacts } from "./media-artifact.js";

function displayContent(content) {
  return String(content || "")
    .replace(/^\s*(?:Used skill:.*|No skill - built-in only|Task task[_-]\d+.*|tool-task-\d+.*)\s*$/gim, "")
    .replace(/\btool-task-\d+\b/gi, "Task")
    .replace(/\bTask\s+task_\d+\b/gi, "Task")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function AttachmentChip({ file }) {
  return (
    <a
      href={file.url}
      target="_blank"
      rel="noreferrer"
      className="flex max-w-[220px] items-center gap-2 rounded-lg border border-border/70 bg-card/60 px-2.5 py-1.5 text-[12px] text-foreground/85 transition-colors hover:bg-accent"
    >
      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} />
      <span className="truncate">{file.name}</span>
      <Download className="h-3 w-3 shrink-0 text-muted-foreground" strokeWidth={1.7} />
    </a>
  );
}

export default function MessageItem({ message, onApprovalDecision, onApprovalEdit, onRetry, retryDisabled = false, animateIn = false }) {
  const [copied, setCopied] = useState(false);
  const isUser = message.role === "user";
  const attachments = message.attachments || [];
  const content = isUser ? message.content || "" : displayContent(message.content);
  const usedSkill = !isUser && typeof message.skill?.name === "string" ? message.skill.name : null;
  const motionGraphicId = !isUser ? getMotionGraphicId(content) : null;
  const mediaArtifact = !isUser ? getVerifiedMediaArtifacts(content) : [];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  if (isUser) {
    return (
      <div className={`${animateIn ? "chat-message-enter " : ""}flex justify-end`}>
        <div className="max-w-[80%] space-y-2">
          {attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {attachments.map((file, index) => (
                <AttachmentChip key={`${file.url}-${index}`} file={file} />
              ))}
            </div>
          )}
          {message.content && (
            <div className="whitespace-pre-wrap rounded-2xl rounded-br-md border border-primary/20 bg-primary/[0.12] px-3.5 py-2.5 text-[16px] leading-[1.6] text-foreground sm:px-4">
              {message.content}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`${animateIn ? "chat-message-enter " : ""}group relative`}>
      <div className="min-w-0 pt-px pr-8">
        {usedSkill && (
          <span className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/[0.06] px-2.5 py-1 text-[11px] font-medium text-primary">
            <Sparkles className="h-3 w-3" strokeWidth={1.8} />
            Used skill: {usedSkill}
          </span>
        )}
        <Markdown content={content} enableCodePreview />
        {mediaArtifact.map((file) => (
          <div key={file.fileId} className="mt-3 max-w-xl overflow-hidden rounded-2xl border border-border/70 bg-card/80 shadow-sm">
            <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3.5 py-2 text-xs">
              <span className="truncate font-medium text-foreground">{file.name}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{file.size.toLocaleString()} bytes</span>
            </div>
            <div className="p-3">
              {file.kind === "video" ? (
                <video controls preload="metadata" src={file.previewUrl} className="max-h-80 w-full rounded-xl bg-black" aria-label={file.name} />
              ) : (
                <audio controls preload="metadata" src={file.previewUrl} className="w-full" aria-label={file.name} />
              )}
              <div className="mt-2.5 flex items-center justify-end">
                <a
                  href={`/api/files/${file.fileId}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.8} />
                  Download
                </a>
              </div>
            </div>
          </div>
        ))}
        {!isUser && /Providers dey busy now|Image generation is unavailable|Motion generation is unavailable/i.test(content) && onRetry && (
          <button
            type="button"
            onClick={() => onRetry(message.id)}
            disabled={retryDisabled}
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <RotateCw className="h-3.5 w-3.5" strokeWidth={1.8} />
            Retry
          </button>
        )}
        {message.isTyping && <span className="reply-typing-cursor" aria-hidden="true">|</span>}
        <BizBrowserScreenshot screenshot={message.screenshot} />
        {message.approval && (
          <InlineApprovalCard
            approval={message.approval}
            onDecide={onApprovalDecision}
            onEdit={onApprovalEdit}
          />
        )}
        {motionGraphicId && (
          <div className="mt-4 overflow-hidden rounded-2xl border border-border/70 bg-card/80 shadow-sm">
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2">
              <span className="text-xs font-medium text-foreground">Interactive Motion Graphic</span>
              <a
                href={`/api/files/${motionGraphicId}`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.8} />
                Download
              </a>
            </div>
            <iframe
              title="Motion graphic preview"
              src={`/api/files/${motionGraphicId}/preview`}
              sandbox="allow-scripts"
              loading="lazy"
              className="h-64 w-full bg-white"
            />
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy reply"
        className="absolute -top-1 right-0 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5" strokeWidth={2} />
        ) : (
          <Copy className="h-3.5 w-3.5" strokeWidth={1.7} />
        )}
      </button>
    </div>
  );
}
