import test from "node:test";
import assert from "node:assert/strict";
import { parseWeekPlan } from "./week-plan.js";

test("parses a real week plan into ordered day rows with edge times", () => {
  const plan = parseWeekPlan([
    "Here is your week plan:",
    "- **Monday** · Kickoff & goals — 9:00am",
    "- Tue · Deep work: project draft · 10:30am",
    "- Wednesday: Team review & feedback 2:00pm",
    "- Thu · Content creation & social · 11:00am",
    "- Fri · Wrap-up & metrics · 4:00pm",
  ].join("\n"));
  assert.deepEqual(plan.rows.map((row) => row.day), ["Mon", "Tue", "Wed", "Thu", "Fri"]);
  assert.equal(plan.rows[0].text, "Kickoff & goals");
  assert.equal(plan.rows[0].time, "9:00am");
  assert.equal(plan.rows[2].time, "2:00pm");
});

test("does not turn ordinary prose or two-day mentions into a week card", () => {
  assert.equal(parseWeekPlan("See you on Monday. We can review it on Friday."), null);
  assert.equal(parseWeekPlan("- Monday: gym\n- Tuesday: rest"), null);
  assert.equal(parseWeekPlan(""), null);
});

test("keeps mid-sentence times inside the task text", () => {
  const plan = parseWeekPlan([
    "- Monday: call the client at 9am about pricing",
    "- Tuesday: draft the proposal",
    "- Wednesday: review and send",
  ].join("\n"));
  assert.equal(plan.rows[0].time, "");
  assert.match(plan.rows[0].text, /at 9am/);
});
