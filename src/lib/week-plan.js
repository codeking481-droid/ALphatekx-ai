// Detect a genuine week-plan answer (at least three distinct weekdays with
// plan text) so chat can render the approved glass "Week Plan" card. This
// only reformats what Biz actually wrote — it never invents days, tasks, or
// times. Anything that does not clearly parse stays as normal markdown.

const DAYS = [
  { short: "Mon", names: ["monday", "mon"] },
  { short: "Tue", names: ["tuesday", "tue", "tues"] },
  { short: "Wed", names: ["wednesday", "wed"] },
  { short: "Thu", names: ["thursday", "thu", "thur", "thurs"] },
  { short: "Fri", names: ["friday", "fri"] },
  { short: "Sat", names: ["saturday", "sat"] },
  { short: "Sun", names: ["sunday", "sun"] },
];

const DAY_LOOKUP = new Map(
  DAYS.flatMap((day) => day.names.map((name) => [name, day.short]))
);

const TIME_PATTERN = /\b(\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})\b/i;

function cleanText(value) {
  return String(value || "")
    .replace(/\*\*/g, "")
    .replace(/[`_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-–—:·•|]+/, "")
    .replace(/[-–—:·•|]+$/, "")
    .trim();
}

function parseLine(rawLine) {
  const line = String(rawLine || "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
    .replace(/^\s*#{1,6}\s+/, "")
    .trim();
  if (!line || line.startsWith("|")) return null;

  const match = line.match(
    /^\*{0,2}(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b\*{0,2}\s*(?:[-–—:·•|]\s*)?(.*)$/i
  );
  if (!match) return null;

  const day = DAY_LOOKUP.get(match[1].toLowerCase());
  let rest = cleanText(match[2]);
  if (!rest) return null;

  let time = "";
  const timeMatch = rest.match(TIME_PATTERN);
  if (timeMatch) {
    time = timeMatch[1].replace(/\s+/g, "").toLowerCase();
    // Only lift the time out when it sits at an edge, so mid-sentence times
    // ("call at 9am about X") keep their meaning in the task text.
    const atStart = rest.toLowerCase().startsWith(timeMatch[1].toLowerCase());
    const atEnd = rest.toLowerCase().endsWith(timeMatch[1].toLowerCase());
    if (atStart || atEnd) {
      rest = cleanText(rest.replace(timeMatch[1], ""));
    } else {
      time = "";
    }
  }
  if (!rest) return null;
  return { day, text: rest, time };
}

/**
 * @param {string} content assistant markdown
 * @returns {{ rows: Array<{day:string,text:string,time:string}> } | null}
 */
export function parseWeekPlan(content) {
  const text = String(content || "");
  if (!/\b(?:week|monday|tuesday|wednesday|thursday|friday)\b/i.test(text)) return null;

  const rows = [];
  const seen = new Set();
  for (const line of text.split("\n")) {
    const row = parseLine(line);
    if (!row || seen.has(row.day)) continue;
    seen.add(row.day);
    rows.push(row);
  }
  if (rows.length < 3) return null;

  const order = new Map(DAYS.map((day, index) => [day.short, index]));
  rows.sort((a, b) => order.get(a.day) - order.get(b.day));
  return { rows };
}
