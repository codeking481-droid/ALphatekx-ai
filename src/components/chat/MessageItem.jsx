import React, { useState } from "react";
import { CalendarDays, Check, Copy, Download, FileText, RotateCw, Sparkles } from "lucide-react";
import Markdown from "@/components/chat/Markdown";
import InlineApprovalCard from "@/components/chat/InlineApprovalCard";
import { BizBrowserScreenshot } from "./LiveVideo.js";
import { displayContent, getImageArtifacts, getMotionGraphicId, getVerifiedMediaArtifacts, stripArtifactLines } from "./media-artifact.js";
import { parseWeekPlan } from "@/lib/week-plan";
import { isRetryableReply } from "@/api/client.js";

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


function WeekPlanCard({ plan, fullContent }) {
  return (
    <section aria-label="Week Plan" className="biz-week-plan">
      <h3 className="flex items-center gap-2.5 text-[22px] font-semibold tracking-[-0.02em] text-foreground">
        <CalendarDays className="h-6 w-6 text-primary" strokeWidth={1.9} aria-hidden="true" />
        Week Plan
      </h3>
      <ul className="mt-5 space-y-4">
        {plan.rows.map((row) => (
          <li key={row.day} className="flex min-w-0 items-baseline gap-2 text-[15px] leading-snug sm:text-[16px]">
            <span className="h-1.5 w-1.5 shrink-0 translate-y-[-2px] rounded-full bg-primary" aria-hidden="true" />
            <span className="w-10 shrink-0 font-semibold text-foreground">{row.day}</span>
            <span className="h-1.5 w-1.5 shrink-0 translate-y-[-2px] rounded-full bg-primary" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words font-medium text-foreground/95">{row.text}</span>
            {row.time && (
              <span className="shrink-0 tabular-nums text-foreground/85">{row.time}</span>
            )}
          </li>
        ))}
      </ul>
      <details className="mt-5 border-t border-white/10 pt-3">
        <summary className="cursor-pointer text-[13px] font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Full plan details
        </summary>
        <div className="mt-3">
          <Markdown content={fullContent} enableCodePreview />
        </div>
      </details>
    </section>
  );
}

const THUMB_HOSTS = new Set(["i.ytimg.com", "yt3.ggpht.com", "yt3.googleusercontent.com"]);
// One Chrome surface for browser results. When the live page stayed
// blank (bot/consent wall), Biz renders the real public-road results
// inside the same Chrome frame, labelled Partial — never a blank
// screenshot, never cards promised but missing below a huge gap.
function BrowserStepCards({ presentation }) {
  const steps = Array.isArray(presentation?.steps) ? presentation.steps : [];
  if (steps.length < 2) return null;
  return (
    <section aria-label="Biz Browser pages visited" className="mt-3 space-y-2">
      {steps.map((step, index) => (
        <figure key={`${step.url}-${index}`} className="overflow-hidden rounded-2xl border border-white/10 bg-card/80">
          <figcaption className="flex items-center gap-2 px-3 py-2 text-[12px] text-foreground">
            <span className={`h-2 w-2 shrink-0 rounded-full ${step.verified ? "bg-primary" : "bg-amber-400"}`} />
            <span className="min-w-0 truncate font-medium">{index + 1}. {step.title || step.topic}</span>
            <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">{step.verified ? "verified live" : "partial"}</span>
          </figcaption>
          {step.screenshot && <img src={step.screenshot} alt={`Screenshot of ${step.title || step.topic}`} loading="lazy" className="block w-full" />}
          {step.url && <div className="truncate px-3 py-1.5 text-[11px] text-muted-foreground">🔒 {step.url}</div>}
        </figure>
      ))}
    </section>
  );
}

function BrowserResultCards({ presentation }) {
  const results = Array.isArray(presentation?.results) ? presentation.results : [];
  if (!results.length) return null;
  const partial = presentation.status === "partial";
  let host = "Biz Browser";
  let query = presentation.query || "";
  try {
    const url = new URL(presentation.pageUrl);
    host = url.hostname.replace(/^www\./, "");
    if (!query) query = url.searchParams.get("search_query") || url.searchParams.get("q") || "";
  } catch { /* keep defaults */ }
  return (
    <section aria-label="Biz Browser results" className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-card/80">
      <div className="bg-[#202124] px-2.5 pt-2">
        <div className="flex h-8 items-end gap-2 overflow-hidden">
          <div className="flex min-w-0 max-w-[72%] items-center gap-2 rounded-t-lg bg-[#35363a] px-3 py-1.5 text-[11px] text-white">
            <span className={`h-2 w-2 shrink-0 rounded-full ${partial ? "bg-amber-400" : "bg-primary"}`} />
            <span className="truncate">{presentation.pageTitle || host}</span>
            <span className="shrink-0 text-white/60">×</span>
          </div>
          {partial && (
            <span className="mb-1 ml-auto shrink-0 rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              Partial
            </span>
          )}
        </div>
        <div className="flex h-9 items-center gap-2 overflow-hidden bg-[#35363a] px-2.5">
          <span className="shrink-0 text-xs text-white/60">‹ › ⟳</span>
          <div className="min-w-0 flex-1 truncate rounded-full bg-[#202124] px-3 py-1 text-[11px] text-white/90">
            {presentation.pageUrl ? `🔒 ${presentation.pageUrl}` : host}
          </div>
        </div>
      </div>
      {query && (
        <div className="relative flex items-center gap-2 border-b border-border/60 px-3 py-2" aria-label={`Biz searched for ${query}`}>
          <span className="biz-browser-cursor" aria-hidden="true" />
          <span className="min-w-0 truncate text-[13px] text-foreground">
            {query}<span className="biz-browser-caret" aria-hidden="true" />
          </span>
          <span className="ml-auto shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {partial ? "public results road" : "Biz Browser"}
          </span>
        </div>
      )}
      <div className="max-h-[34dvh] space-y-2 overflow-y-auto p-2.5">
        {results.map((item) => {
          let thumb = null;
          try { if (THUMB_HOSTS.has(new URL(item.thumbnailUrl).hostname)) thumb = item.thumbnailUrl; } catch { /* no thumb */ }
          return (
            <a key={item.url} href={item.url} target="_blank" rel="noreferrer"
              className="flex gap-3 rounded-xl border border-border/70 bg-background/40 p-2 transition-colors hover:bg-accent">
              {thumb && <img src={thumb} alt="" loading="lazy" className="h-14 w-24 shrink-0 rounded-lg object-cover" />}
              <span className="min-w-0 self-center">
                <span className="block break-words text-[14px] font-semibold text-foreground">{item.title}</span>
                <span className="block break-all text-[12px] text-muted-foreground">
                  {[item.kind === "channel" ? "Channel" : item.channel, item.meta].filter(Boolean).join(" · ")}
                </span>
              </span>
            </a>
          );
        })}
      </div>
      {partial && (
        <p className="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          Page stayed blank in Biz Browser — real results via the public road, not verified live.
        </p>
      )}
    </section>
  );
}

export default function MessageItem({ message, onApprovalDecision, onApprovalEdit, onApprovalDelete, onApprovalReissue, onRetry, retryDisabled = false, animateIn = false }) {
  const [copied, setCopied] = useState(false);
  const isUser = message.role === "user";
  const attachments = message.attachments || [];
  const rawContent = message.content || "";
  const imageArtifacts = !isUser ? getImageArtifacts(rawContent) : [];
  const mediaArtifact = !isUser ? getVerifiedMediaArtifacts(rawContent) : [];
  const content = isUser ? rawContent : stripArtifactLines(displayContent(rawContent), [...imageArtifacts, ...mediaArtifact]);
  const usedSkill = !isUser && typeof message.skill?.name === "string" ? message.skill.name : null;
  const motionGraphicId = !isUser ? getMotionGraphicId(rawContent) : null;
  const weekPlan = !isUser && !message.isTyping ? parseWeekPlan(content) : null;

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
        <div className="max-w-[86%] space-y-2 sm:max-w-[78%]">
          {attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {attachments.map((file, index) => (
                <AttachmentChip key={`${file.url}-${index}`} file={file} />
              ))}
            </div>
          )}
          {message.content && (
            <div className="whitespace-pre-wrap break-words rounded-[22px] bg-[#212b26] px-4 py-2.5 sm:px-[18px] sm:py-3 text-[15.5px] leading-[1.5] tracking-[-0.01em] text-white shadow-[0_14px_32px_-24px_rgb(0_0_0/0.9)] ring-1 ring-inset ring-white/[0.06] sm:text-[16px]">
              {message.content}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`${animateIn ? "chat-message-enter " : ""}group relative`}>
      <div className="min-w-0 pt-px pr-1 sm:pr-8">
        {usedSkill && (
          <span className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/[0.06] px-2.5 py-1 text-[11px] font-medium text-primary">
            <Sparkles className="h-3 w-3" strokeWidth={1.8} />
            Used skill: {usedSkill}
          </span>
        )}
        {weekPlan ? (
          <WeekPlanCard plan={weekPlan} fullContent={content} />
        ) : content ? (
          <Markdown content={content} enableCodePreview />
        ) : null}
        {imageArtifacts.map((file) => (
          <figure key={file.fileId} className="biz-glass mt-3 max-w-xl overflow-hidden rounded-[22px]">
            <a href={file.previewUrl} target="_blank" rel="noreferrer" aria-label={`Open ${file.name} full screen`}>
              <span className="biz-live-frame block bg-black/40">
                <img src={file.previewUrl} alt={file.name} loading="lazy" className="absolute inset-0 h-full w-full object-contain" />
              </span>
            </a>
            <figcaption className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/30 px-3.5 py-2">
              <span className="truncate text-xs font-medium text-foreground">{file.name}</span>
              <a href={file.downloadUrl} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15">
                <Download className="h-3.5 w-3.5" strokeWidth={1.8} /> Download
              </a>
            </figcaption>
          </figure>
        ))}
        {mediaArtifact.map((file) => (
          <div key={file.fileId} className="biz-glass mt-3 max-w-xl overflow-hidden rounded-[22px]">
            <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3.5 py-2 text-xs">
              <span className="truncate font-medium text-foreground">{file.name}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{file.size.toLocaleString()} bytes</span>
            </div>
            <div className="p-3">
              {file.kind === "video" ? (
                <video controls preload="metadata" src={file.previewUrl} className="aspect-video max-h-80 w-full rounded-xl bg-black object-contain" aria-label={file.name} />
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
        {!isUser && (message.failed || isRetryableReply(content)) && onRetry && (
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
        <BrowserResultCards presentation={message.presentation} />
        <BrowserStepCards presentation={message.presentation} />
        {!(message.presentation?.steps?.length > 1) && !(message.presentation?.status === "partial" && message.presentation?.results?.length && !message.presentation?.screenshotMeaningful) && (
          <BizBrowserScreenshot screenshot={message.screenshot} pageUrl={message.presentation?.pageUrl || ""} pageTitle={message.presentation?.pageTitle || ""} />
        )}
        {message.approval && (
          <InlineApprovalCard
            approval={message.approval}
            onDecide={onApprovalDecision}
            onEdit={onApprovalEdit}
            onDelete={onApprovalDelete}
            onReissue={onApprovalReissue}
          />
        )}
        {motionGraphicId && (
          <div className="biz-glass mt-4 overflow-hidden rounded-[22px]">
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
      {content && (
      <button
        type="button"
        onClick={copy}
        aria-label="Copy reply"
        className="absolute -top-1 right-0 hidden h-8 w-8 sm:flex items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5" strokeWidth={2} />
        ) : (
          <Copy className="h-3.5 w-3.5" strokeWidth={1.7} />
        )}
      </button>
      )}
    </div>
  );
}
