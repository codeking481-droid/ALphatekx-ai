import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentRoster, cleanText, filterAgents, normaliseBackendRoster,
} from "./agent-roster.js";

const UUID = "123e4567-e89b-12d3-a456-426614174000";

function fixture() {
  return {
    portfolio: {
      generatedAt: "2026-12-22T13:00:00.000Z",
      summary: { pendingApprovals: 1, nextRunAt: "2026-12-23T08:00:00.000Z", nextRunName: "LinkedIn daily" },
      projects: [{
        id: "project-1", name: "LinkedIn growth", description: "Thirty posts, one a day",
        nextAction: "Approve the exact 30-day plan",
        ledger: {
          verdict: "partial",
          progress: { verified: 3, total: 30, percent: 10 },
          evidence: [{ summary: `Plan drafted for ${UUID}` }],
          nextAction: "Approve the exact 30-day plan",
        },
      }],
      automations: [{
        id: "automation-1", kind: "automation", name: "LinkedIn daily", status: "active",
        projectId: "project-1", projectName: "LinkedIn growth",
        task: "Draft today's LinkedIn post and put it in Approvals",
        scheduleLabel: "Every day 09:00 (Africa/Lagos)",
        nextRunAt: "2026-12-23T08:00:00.000Z",
        progress: { percent: 10, label: "3/30 runs", running: false },
        lastResult: { status: "done", summary: "Draft saved to Approvals", completedAt: "2026-12-22T08:00:00.000Z" },
        approvals: [{ id: UUID, status: "pending" }],
        ledger: { verdict: "partial", progress: { verified: 3, total: 30, percent: 10 }, evidence: [] },
        blocker: null,
      }, {
        id: "automation-2", kind: "automation", name: "Paused watcher", status: "paused",
        projectId: null, projectName: null, task: "Watch a page",
        scheduleLabel: "Every day 08:00 (Africa/Lagos)", nextRunAt: null,
        progress: { percent: null, label: "Never run", running: false },
        lastResult: null, approvals: [], ledger: null,
        blocker: { kind: "paused", message: "Paused by owner.", next: "Resume to continue." },
      }],
      workflows: [],
      background: [{
        id: UUID, status: "waiting_approval", projectId: "project-1",
        message: `Post draft ${UUID}`, progressMessage: "Waiting for approval",
        blocker: { kind: "approval", message: "Waiting for approval.", next: "Decide in Approvals." },
        updatedAt: "2026-12-22T12:59:00.000Z",
      }],
      approvalsQueue: [{ id: UUID, description: "Post the draft", status: "pending" }],
    },
    activeJobs: [{
      id: UUID, conversation_id: "conversation-1", status: "running",
      message: "Research the market", progress: { message: "Reading sources" },
      updated_at: "2026-12-22T13:00:00.000Z",
    }],
    approvals: [{ id: UUID, status: "pending" }],
    projects: [{
      id: "project-1", name: "LinkedIn growth", description: "Thirty posts, one a day",
      task_count: 30, completed_task_count: 3, job_count: 4,
    }],
  };
}

test("roster: lead, specialists, project and standing agents with honest live status", () => {
  const { agents, summary } = buildAgentRoster(fixture());
  const byName = new Map(agents.map((agent) => [agent.name, agent]));
  assert.equal(byName.get("Biz").status, "working");
  assert.equal(byName.get("Biz").now, "Reading sources");
  assert.equal(byName.get("Biz").takeoverHref, "/c/conversation-1");
  assert.equal(byName.get("Research & Reasoning").status, "working");
  assert.equal(byName.get("Execution").status, "waiting_approval");
  assert.equal(byName.get("LinkedIn growth agent").kind, "project");
  assert.equal(byName.get("LinkedIn growth agent").status, "waiting_approval");
  assert.equal(byName.get("LinkedIn daily").kind, "standing");
  assert.equal(byName.get("LinkedIn daily").status, "scheduled");
  assert.equal(byName.get("Paused watcher").status, "paused");
  assert.equal(summary.pendingApprovals, 1);
  assert.equal(summary.projects, 1);
  assert.equal(summary.standing, 2);
  assert.equal(summary.source, "derived");
  // Working agents sort first so the control room opens on live work.
  assert.equal(agents[0].status, "working");
});

test("roster: proof comes from ledgers/runs and no display field carries a raw id", () => {
  const { agents } = buildAgentRoster(fixture());
  const project = agents.find((agent) => agent.kind === "project");
  assert.match(project.proof, /3 of 30 steps verified/);
  const standing = agents.find((agent) => agent.name === "LinkedIn daily");
  assert.equal(standing.proof, "Draft saved to Approvals");
  for (const agent of agents) {
    for (const field of ["name", "role", "now", "next", "proof", "projectName", "scheduleLabel"]) {
      assert.doesNotMatch(String(agent[field] || ""), new RegExp(UUID), `${agent.name}.${field}`);
    }
    if (agent.blocker) assert.doesNotMatch(agent.blocker.message, new RegExp(UUID));
  }
});

test("roster: empty/missing sources degrade honestly — core agents Ready, never fake-working", () => {
  const { agents, summary } = buildAgentRoster({});
  assert.deepEqual(agents.map((agent) => agent.name).sort(),
    ["Biz", "Execution", "Research & Reasoning"]);
  assert.ok(agents.every((agent) => agent.status === "idle"));
  assert.equal(summary.working, 0);
  assert.equal(summary.pendingApprovals, 0);
  const garbage = buildAgentRoster({ portfolio: { automations: "nope" }, activeJobs: null });
  assert.equal(garbage.agents.length, 3);
});

test("roster: future backend payload merges over derived agents and adds new ones", () => {
  const { agents, summary } = buildAgentRoster({
    ...fixture(),
    backendRoster: {
      agents: [
        { id: "a1", name: "LinkedIn daily", status: "running", now: "Drafting day 4",
          proof: "Day 3 draft verified in Approvals", pending_approvals: 2 },
        { id: UUID, name: UUID, role: "browser_operator", status: "idle",
          current_task: `Watching ${UUID}` },
      ],
    },
  });
  const standing = agents.find((agent) => agent.name === "LinkedIn daily");
  assert.equal(standing.status, "working");
  assert.equal(standing.now, "Drafting day 4");
  assert.equal(standing.approvals, 2);
  assert.equal(summary.source, "roster");
  const added = agents.find((agent) => agent.name === "Biz agent");
  assert.ok(added, "id-named backend agent gets a human fallback name");
  assert.doesNotMatch(added.now, new RegExp(UUID));
  assert.deepEqual(normaliseBackendRoster({ nope: true }), []);
  assert.deepEqual(normaliseBackendRoster(null), []);
});

test("roster filters and cleanText", () => {
  const { agents } = buildAgentRoster(fixture());
  assert.ok(filterAgents(agents, "working").every((agent) => agent.status === "working"));
  assert.ok(filterAgents(agents, "needs-you").length >= 2);
  assert.deepEqual(filterAgents(agents, "projects").map((agent) => agent.name),
    ["LinkedIn growth agent"]);
  assert.deepEqual(filterAgents(agents, "all", "linkedin").map((agent) => agent.name).sort(),
    ["LinkedIn daily", "LinkedIn growth agent"]);
  assert.equal(cleanText(`job ${UUID} done`), "job done");
});

test("roster: expired approvals never inflate APPROVE and never pin the agent Blocked", () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const { agents, summary } = buildAgentRoster({
    portfolio: { summary: { pendingApprovals: 0 }, approvalsQueue: [], automations: [], workflows: [], background: [], projects: [] },
    approvals: [
      { id: "old", status: "pending", expires_at: past, execution_status: "pending_approval", agent_status: "waiting_approval" },
      { id: "stale", status: "pending", expires_at: new Date(Date.now() + 60_000).toISOString(), execution_status: "completed", agent_status: "completed" },
    ],
    approvalsCounts: { pending: 0, expired: 8 },
    backendRoster: { agents: [{
      id: "a-blocked", name: "Operator", kind: "specialist", status: "active",
      effective_status: "idle", ready_count: 1, blocked_count: 1,
      expired_approval_count: 1, pending_approvals: 0,
      last_proof: { kind: "record", summary: "Squares verified", reference: "conversation:secret-id" },
      last_proof_at: "2026-12-22T15:00:00.000Z", last_run_status: "completed",
    }] },
  });
  assert.equal(summary.pendingApprovals, 0);
  const operator = agents.find((agent) => agent.name === "Operator");
  // Ready assignment queued: agent is available; expired work is an
  // attention blocker with a clear path, not the agent's status.
  assert.equal(operator.status, "scheduled");
  assert.notEqual(operator.statusText, "Blocked");
  assert.match(operator.blocker.message, /expired approval/);
  assert.match(operator.blocker.next, /Reissue/);
  assert.equal(operator.expiredApprovals, 1);
  assert.ok(filterAgents(agents, "needs-you").some((agent) => agent.name === "Operator"));
  assert.equal(operator.approvals, 0);
  assert.equal(operator.proof, "Squares verified");
  assert.equal(operator.proofReferenceLabel, "Conversation proof on record");
  assert.doesNotMatch(JSON.stringify(operator), /secret-id/);
  assert.equal(operator.lastRunStatus, "Done");
});

test("roster: last run done is distinct from series in progress", () => {
  const { agents } = buildAgentRoster(fixture());
  const standing = agents.find((agent) => agent.name === "LinkedIn daily");
  assert.equal(standing.lastRunStatus, "Done");
  assert.equal(standing.verdict, "Series scheduled");
  assert.equal(standing.now, "Series scheduled — waiting for the next run");
  assert.equal(standing.proofAt, "2026-12-22T08:00:00.000Z");
});

test("roster copy: lead stays Ready with expired attention; FOR YOU differs from APPROVE", () => {
  const { agents, summary } = buildAgentRoster({
    portfolio: {
      summary: { pendingApprovals: 0, expiredApprovals: 1 },
      approvalsQueue: [], expiredApprovalsQueue: [{ id: "old", status: "expired" }],
      automations: [], workflows: [], projects: [],
      background: [{ id: "blocked-1", status: "blocked", message: "Ready when you are" }],
    },
    approvalsCounts: { pending: 0, expired: 1 },
    backendRoster: { agents: [{
      id: "biz-backend", name: "Biz", kind: "lead", status: "active",
      effective_status: "blocked", now: "Ready when you are",
      blocked_count: 1, expired_approval_count: 1, pending_approvals: 0,
    }] },
  });
  const biz = agents.find((agent) => agent.name === "Biz");
  assert.equal(biz.status, "idle");
  assert.equal(biz.now, "Ready when you are");
  assert.match(biz.next, /expired is not pending/);
  assert.match(biz.blocker.message, /expired approval/);
  assert.match(biz.blocker.next, /never count under Approve/);
  assert.equal(biz.expiredApprovals, 1);
  assert.equal(summary.needsYou, 1);
  assert.equal(summary.blockedAgents, 0);
  assert.equal(summary.pendingApprovals, 0);
  assert.equal(summary.expiredApprovals, 1);
});

test("roster: 8 expired approvals — actionable need you, ended history does not pin Biz", () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const history = Array.from({ length: 8 }, (_, i) => ({
    id: `old-${i}`, status: "expired", expires_at: past,
    execution_status: "cancelled", agent_status: "completed",
  }));
  const clear = buildAgentRoster({ approvals: history });
  assert.equal(clear.summary.expiredApprovals, 0);
  assert.equal(clear.agents.find((a) => a.name === "Biz").status, "idle");
  assert.equal(clear.agents.find((a) => a.name === "Biz").blocker, null);

  const actionable = buildAgentRoster({
    approvalsCounts: { pending: 0, expired: 8 },
    backendRoster: {
      agents: [{ id: "researcher-1", name: "Research Specialist", kind: "specialist",
        status: "active", effective_status: "blocked", ready_count: 1,
        expired_approval_count: 1, pending_approvals: 0 }],
      expired_assignments: [{ id: "assignment-9", agent_id: "researcher-1", title: "Search suppliers" }],
    },
  });
  const biz = actionable.agents.find((a) => a.name === "Biz");
  assert.equal(biz.status, "idle");
  assert.equal(biz.expiredApprovals, 8);
  assert.match(biz.blocker.message, /8 expired approvals/);
  const researcher = actionable.agents.find((a) => a.name === "Research Specialist");
  assert.equal(researcher.status, "scheduled", "fresh search assignment is not blocked by expired sibling");
  assert.deepEqual(researcher.expiredAssignments.map((a) => a.title), ["Search suppliers"]);
});
