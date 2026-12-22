import React, { useEffect, useState } from "react";
import { ArrowUpRight, CalendarDays, Code2, Globe, Linkedin, Repeat, Search } from "lucide-react";
import BizAnimatedAvatar from "./BizAnimatedAvatar";

// Exact three starter cards from the approved home mockup. Each one loads a
// real prompt into the composer (the user can edit it, then send) — no dead
// buttons and no invented destinations.
const SUGGESTIONS = [
  { label: "Browse & verify", hint: "Live web, with proof", prompt: "Open your browser, search for MrBeast on YouTube, open his channel and tell me the subscriber count and latest videos.", icon: Globe },
  { label: "Research", hint: "Compare options", prompt: "Research an app for me: compare the best options with verified sources, pricing, strengths, and weaknesses. Which app should I research?", icon: Search },
  { label: "Plan my week", hint: "Priorities & blocks", prompt: "Plan my work week end-to-end with priorities, deep-work blocks, and review checkpoints.", icon: CalendarDays },
  { label: "Create a LinkedIn post", hint: "Draft only", prompt: "Draft a LinkedIn post for me in professional English. Ask me the topic first, then write the post — draft only, do not post it without my approval.", icon: Linkedin },
  { label: "Build with code", hint: "Write, test, show files", prompt: "Build a small working project for me, test it, and show me the files. Ask what I want to build first.", icon: Code2 },
  { label: "Automate work", hint: "Runs for you", prompt: "Set up an automation for me. Ask what should run, when, and what proof I want when it finishes.", icon: Repeat },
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
  if (!timeZone || timeZone === DEFAULT_GREETING_TIME_ZONE) {
    hour = (date.getUTCHours() + 1) % 24;
    if (hour < 12) return "Good morning";
    if (hour < 18) return "Good afternoon";
    return "Good evening";
  }
  try {
    hour = hourIn(timeZone);
  } catch {
    // Never fall back to the device timezone: a wrong device zone is
    // exactly how the owner got greeted with the wrong daypart.
    hour = (date.getUTCHours() + 1) % 24;
  }
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

const GENERIC_PROFILE_WORDS = new Set([
  "good", "great", "hello", "hi", "hey", "user", "guest", "admin",
  "test", "biz", "google", "unknown", "your", "ui",
]);

export function firstNameOf(name) {
  const first = String(name || "").trim().split(/\s+/).filter(Boolean)[0] || "";
  // Never greet with an email handle or a generic placeholder word —
  // owner home said "Good morning, Good." from a "Good …" profile name.
  if (!first || first.includes("@") || GENERIC_PROFILE_WORDS.has(first.toLowerCase())) return "";
  return first;
}

export default function ChatWelcome({ onPick, userName = "", active = false }) {
  const firstName = firstNameOf(userName);
  // Live greeting: recompute on a timer and whenever the page resumes,
  // anchored to server time so a stale overnight page or a wrong
  // device clock can never greet with the wrong daypart (owner exam
  // 2026-12-17 11:29 WAT: "Good evening").
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let alive = true;
    let offsetMs = 0;
    const tick = () => { if (alive) setNow(new Date(Date.now() + offsetMs)); };
    fetch("/api/time", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!alive || !data || !Number.isFinite(data.epochMs)) return;
        offsetMs = data.epochMs - Date.now();
        tick();
      })
      .catch(() => {});
    const timer = window.setInterval(tick, 30_000);
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", tick);
    window.addEventListener("focus", tick);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const greeting = greetingForTimezone(now);

  return (
    <div className="biz-welcome">
      <div className="biz-hero" aria-hidden="true">
        <BizAnimatedAvatar variant="hero" active={active} className="biz-hero__img" />
        
      </div>

      <h1 className="biz-greeting font-heading text-foreground">
        {greeting}
        {firstName ? `, ${firstName}.` : "."}
      </h1>
      <p className="biz-subtitle text-muted-foreground">
        What can I do for you?
      </p>

      <div className="biz-cards">
        {SUGGESTIONS.map(({ label, hint, prompt, icon: Icon }) => (
          <button
            key={label}
            type="button"
            onClick={() => onPick(prompt)}
            aria-label={`${label} — load this prompt into the message box`}
            className="biz-template group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="biz-template-icon">
              <Icon strokeWidth={1.9} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-sm font-medium text-foreground">{label}</span>
              <span className="block truncate text-xs text-muted-foreground">{hint}</span>
            </span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}
