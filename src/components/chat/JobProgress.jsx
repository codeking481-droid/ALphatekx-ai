import React from "react";
import { Check, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import BizAnimatedAvatar from "./BizAnimatedAvatar";

// Biz alive while typing/working: the robot-typing loop in a fixed circular
// badge (poster still for reduced-motion/data-saver). Unmounts with the
// progress row when work finishes, so it never loops in the background.
export function BizTypingAvatar({ className = "h-12 w-12 sm:h-14 sm:w-14" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#06130c] ring-1 ring-primary/60 shadow-[0_0_18px_hsl(var(--primary)/0.35)]",
        className
      )}
    >
      <BizAnimatedAvatar variant="typing" active className="h-full w-full object-cover" />
    </span>
  );
}

export function TypingIndicator({ label = "Biz is typing", showAvatar = true }) {
  return (
    <div className="flex items-center gap-3" role="status" aria-live="polite" aria-label={label}>
      {showAvatar && <BizTypingAvatar />}
      <span className="text-[15px] text-muted-foreground" aria-hidden="true">
        {label}
      </span>
      <span className="biz-typing-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

function stepState(status) {
  const value = String(status || "").toLowerCase();
  if (["completed", "complete", "done", "succeeded", "success"].includes(value)) return "completed";
  if (["running", "in_progress", "in-progress", "active", "working"].includes(value)) return "running";
  if (["failed", "error", "cancelled", "canceled", "denied"].includes(value)) return "failed";
  return "pending";
}

function StepIcon({ state }) {
  if (state === "completed") {
    return (
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-[#04120b]">
        <Check className="h-[18px] w-[18px]" strokeWidth={3} aria-hidden="true" />
      </span>
    );
  }
  if (state === "running") {
    return (
      <span className="flex h-8 w-8 shrink-0 items-center justify-center text-primary">
        <Loader2 className="h-7 w-7 animate-spin" strokeWidth={2} aria-hidden="true" />
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-destructive/15 text-destructive">
        <X className="h-[18px] w-[18px]" strokeWidth={2.6} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="h-8 w-8 shrink-0 rounded-full border-2 border-muted-foreground/45"
    />
  );
}

/**
 * Live progress exactly as reported by the job stream. When the backend
 * sends real plan steps (progress.planSteps) each step renders with its
 * true state; when it only sends a coarse stage message, a single honest
 * running row shows that message — never invented named steps.
 */
export default function JobProgress({
  message = "",
  steps = [],
  typing = false,
  thinking = false,
  onStop,
  canStop = false,
  showAvatar = true,
}) {
  const realSteps = Array.isArray(steps)
    ? steps.filter((step) => step && typeof step.label === "string" && step.label.trim())
    : [];
  const headline = thinking && typing ? "Biz is thinking" : "Biz is typing";

  return (
    <section aria-label="Biz progress" className="py-1">
      <div className="flex items-center justify-between gap-3">
        <TypingIndicator showAvatar={showAvatar} label={headline.replace(/…$/, "").replace(/\.\.\.$/, "")} />
        {canStop && onStop && (
          <button
            type="button"
            onClick={onStop}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-border/70 px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Stop
          </button>
        )}
      </div>

      {realSteps.length > 0 ? (
        <ol className="mt-5 space-y-4" aria-live="polite">
          {realSteps.map((step, index) => {
            const state = stepState(step.status);
            return (
              <li
                key={step.id || `${index}-${step.label}`}
                className="flex min-w-0 items-center gap-3.5"
                aria-current={state === "running" ? "step" : undefined}
              >
                <StepIcon state={state} />
                <span
                  className={cn(
                    "min-w-0 flex-1 break-words text-[16px] leading-snug sm:text-[17px]",
                    state === "pending" ? "text-muted-foreground" : "font-medium text-foreground"
                  )}
                >
                  {step.label}
                  <span className="sr-only">
                    {state === "completed"
                      ? " (completed)"
                      : state === "running"
                        ? " (in progress)"
                        : state === "failed"
                          ? " (failed)"
                          : " (pending)"}
                  </span>
                </span>
                {state === "completed" && (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden="true">
                    <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
                  </span>
                )}
                {state === "pending" && (
                  <span className="shrink-0 rounded-lg bg-primary/[0.16] px-2.5 py-1 text-[13px] font-medium text-primary">
                    pending
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        !typing && (
          <ol className="mt-5" aria-live="polite">
            <li className="flex min-w-0 items-center gap-3.5" aria-current="step">
              <StepIcon state="running" />
              <span className="min-w-0 flex-1 break-words text-[16px] font-medium leading-snug text-foreground sm:text-[17px]">
                {message || "Working on your task…"}
              </span>
            </li>
          </ol>
        )
      )}
    </section>
  );
}
