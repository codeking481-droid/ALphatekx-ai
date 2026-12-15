import React from "react";
import { CalendarDays, Clapperboard, Music, Search } from "lucide-react";

const SUGGESTIONS = [
  {
    label: "Research an app",
    description: "Deep research with verified sources",
    prompt: "Research Notion vs Linear and give me a concise, sourced comparison.",
    icon: Search,
  },
  {
    label: "Plan my week",
    description: "Prioritize tasks, blocks, and milestones",
    prompt: "Plan my work week end-to-end with deep work blocks, priorities, and review checkpoints.",
    icon: CalendarDays,
  },
  {
    label: "Create music",
    description: "Generate a real track via Music MCP",
    prompt: "Create a calm, inspiring lo-fi focus track for me.",
    icon: Music,
  },
  {
    label: "Create an animation",
    description: "Make a downloadable motion graphic",
    prompt: "Make a motion graphics intro for Biz.",
    icon: Clapperboard,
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

export default function ChatWelcome({ onPick }) {
  return (
    <div className="flex flex-col items-center text-center">
      <h1 className="font-heading text-[32px] font-bold leading-[1.05] tracking-[-0.035em] text-foreground sm:text-[42px]">
        {greetingForTimezone()}
      </h1>
      <p className="mt-3 max-w-sm text-[15px] leading-relaxed text-muted-foreground sm:mt-3.5 sm:text-[18px]">
        What should Biz do for you today?
      </p>
      <p className="mt-2 text-xs font-semibold tracking-[0.12em] text-primary sm:text-sm">
        Chat. Connect. Automate.
      </p>

      <div className="-mx-5 mt-7 flex w-[calc(100%+2.5rem)] snap-x snap-mandatory gap-2.5 overflow-x-auto px-5 pb-2 text-left [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:mt-8 sm:grid sm:w-full sm:grid-cols-2 sm:snap-none sm:justify-center sm:gap-2.5 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-4">
        {SUGGESTIONS.map(({ label, description, prompt, icon: Icon }) => (
          <button
            key={label}
            type="button"
            onClick={() => onPick(prompt)}
            className="flex min-h-[88px] min-w-[72%] snap-start items-start gap-3 rounded-[20px] border border-border/70 bg-card/60 p-4 text-left leading-relaxed shadow-lg shadow-black/15 transition-colors hover:border-primary/45 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-0"
          >
            <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" strokeWidth={1.8} />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-foreground">{label}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{description}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}