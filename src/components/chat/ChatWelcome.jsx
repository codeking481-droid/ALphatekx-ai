import React from "react";
import { CalendarDays, Play, Search } from "lucide-react";

// Exact three starter cards from the approved home mockup. Each one loads a
// real prompt into the composer (the user can edit it, then send) — no dead
// buttons and no invented destinations.
const SUGGESTIONS = [
  {
    label: "Research an app",
    prompt: "Research an app for me: compare the best options with verified sources, pricing, strengths, and weaknesses. Which app should I research?",
    icon: Search,
  },
  {
    label: "Plan my week",
    prompt: "Plan my work week end-to-end with priorities, deep-work blocks, and review checkpoints.",
    icon: CalendarDays,
  },
  {
    label: "Create a video",
    prompt: "Create a video for me. If you need the topic, style, or length, ask me first — then make the real video file.",
    icon: Play,
  },
];

export const DEFAULT_GREETING_TIME_ZONE = "Africa/Lagos";

// Greeting by wall-clock hour in the given IANA timezone (owner default:
// Africa/Lagos), not the device clock — a phone/browser set to another
// timezone must not greet the owner with the wrong time of day. An invalid
// timezone falls back to the browser timezone, then to Africa/Lagos.
export function greetingForTimezone(date = new Date(), timeZone = DEFAULT_GREETING_TIME_ZONE) {
  const hourIn = (zone) => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "numeric",
      hourCycle: "h23",
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    if (!Number.isFinite(hour)) throw new RangeError(`No hour for timezone ${zone}`);
    return hour % 24;
  };
  let hour;
  try {
    hour = hourIn(timeZone || DEFAULT_GREETING_TIME_ZONE);
  } catch {
    try {
      hour = hourIn(Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch {
      hour = hourIn(DEFAULT_GREETING_TIME_ZONE);
    }
  }
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function firstNameOf(name) {
  const first = String(name || "").trim().split(/\s+/).filter(Boolean)[0] || "";
  // Never greet with an email handle or a placeholder account label.
  if (!first || first.includes("@") || /^(your|ui)$/i.test(first)) return "";
  return first;
}

export default function ChatWelcome({ onPick, userName = "" }) {
  const firstName = firstNameOf(userName);
  const greeting = greetingForTimezone();

  return (
    <div className="flex w-full flex-col items-center text-center">
      <div className="biz-hero" aria-hidden="true">
        <img
          src="/images/biz-avatar.png"
          alt=""
          width="1152"
          height="768"
          fetchPriority="high"
          className="biz-hero__img"
        />
        <span className="biz-hero__glow" />
      </div>

      <h1 className="mt-1 max-w-full text-balance font-heading text-[32px] font-semibold leading-[1.12] tracking-[-0.03em] text-foreground sm:text-[44px]">
        {greeting}
        {firstName ? `, ${firstName}.` : "."}
      </h1>
      <p className="mt-2.5 text-[17px] leading-relaxed text-muted-foreground sm:text-[20px]">
        What should we build today?
      </p>

      <div className="mt-7 grid w-full grid-cols-3 gap-2.5 sm:mt-9 sm:gap-4">
        {SUGGESTIONS.map(({ label, prompt, icon: Icon }) => (
          <button
            key={label}
            type="button"
            onClick={() => onPick(prompt)}
            aria-label={`${label} — load this prompt into the message box`}
            className="biz-glass group flex min-h-[168px] flex-col items-center rounded-[22px] px-2.5 pb-5 pt-7 text-center transition-all hover:-translate-y-0.5 hover:border-primary/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[210px] sm:rounded-[26px] sm:px-4 sm:pb-6 sm:pt-9"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-[18px] border border-primary/45 bg-primary/[0.07] text-primary shadow-[inset_0_0_24px_hsl(var(--primary)/0.10)] transition-colors group-hover:bg-primary/[0.13] sm:h-[72px] sm:w-[72px] sm:rounded-[22px]">
              <Icon className="h-7 w-7 sm:h-9 sm:w-9" strokeWidth={1.9} aria-hidden="true" />
            </span>
            <span className="mt-auto whitespace-nowrap pt-8 text-[12px] font-medium leading-snug text-foreground min-[420px]:text-[13px] sm:text-[16px]">
              {label}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
