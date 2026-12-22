import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("Agents control room: routed, in sidebar, existing APIs with roster fallback", async () => {
  const [page, app, sidebar, client] = await Promise.all([
    read("./Agents.jsx"),
    read("../App.jsx"),
    read("../components/layout/SidebarNav.jsx"),
    read("../api/client.js"),
  ]);
  assert.match(app, /path="\/agents" element=\{<Agents \/>\}/);
  assert.match(sidebar, /\{ label: "Agents", to: "\/agents", icon: Bot \}/);
  // Existing truth first; future roster endpoint merged when present.
  assert.match(page, /api\.portfolio\(\)/);
  assert.match(page, /api\.jobs\.active\(\)/);
  assert.match(page, /api\.approvals\.list\(\)/);
  assert.match(page, /api\.projects\.list\(\)/);
  assert.match(page, /api\.agents\.roster\(\)/);
  assert.match(client, /\/api\/agents/);
  assert.match(page, /buildAgentRoster/);
  // Live refresh without disturbing the owner.
  assert.match(page, /15_000/);
  assert.match(page, /document\.hidden/);
});

test("Agents control room: status, proof, approvals and takeover entry points", async () => {
  const page = await read("./Agents.jsx");
  assert.match(page, /Take over/);
  assert.match(page, /takeoverHref/);
  assert.match(page, /Review approvals/);
  assert.match(page, /to="\/approvals"/);
  assert.match(page, /title="Proof — recorded evidence"/);
  assert.match(page, /No proof on record yet/);
  assert.match(page, /StatusPill/);
  // Standing agents keep real controls via existing automation routes.
  assert.match(page, /api\.automations\.run\(agent\.automationId\)/);
  assert.match(page, /api\.automations\.update\(agent\.automationId, \{ status: "paused" \}\)/);
  assert.match(page, /api\.automations\.update\(agent\.automationId, \{ status: "active" \}\)/);
});

test("Agents control room: one-screen responsive, green rationed, no raw ids rendered", async () => {
  const [page, css] = await Promise.all([read("./Agents.jsx"), read("../index.css")]);
  // Fixed header/summary/filters; roster scrolls in its own column.
  assert.match(page, /flex h-full min-h-0 w-full max-w-6xl flex-col/);
  assert.match(page, /aria-label="Agent roster" className="min-h-0 overflow-y-auto/);
  // Desktop inspector + phone bottom sheet for the same detail.
  assert.match(page, /hidden min-h-0 flex-col overflow-hidden rounded-3xl[^"]*lg:flex/);
  assert.match(page, /biz-agent-sheet absolute inset-x-0 bottom-0/);
  assert.match(page, /max-h-\[88dvh\]/);
  // Deep green is the primary action / live signal, not every surface.
  assert.match(page, /bg-\[#123528\] px-4 py-2 text-\[13px\] font-semibold text-\[#d9ffe9\]/);
  assert.doesNotMatch(page, /bg-primary/);
  assert.match(css, /\.biz-live-dot/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\n  \.biz-live-dot, \.biz-agent-sheet/);
  // Internal keys/ids are routing only — never rendered as text.
  assert.doesNotMatch(page, />\s*\{agent\.(key|automationId|conversationId)\}\s*</);
  assert.doesNotMatch(page, />\s*\{selected\.(key|automationId|conversationId)\}\s*</);
});

test("Agents copy explains purpose, proof, FOR YOU expired vs APPROVE pending", async () => {
  const page = await read("./Agents.jsx");
  assert.match(page, /Your team for projects and standing work — done only counts with proof/);
  assert.match(page, /detail: "blocked \/ expired"/);
  assert.match(page, /detail: "live pending only"/);
  assert.match(page, /expired approvals are not pending and never count there/);
  assert.match(page, /Proof means recorded evidence/);
  assert.doesNotMatch(page, /Your team, at work — with proof/);
});
