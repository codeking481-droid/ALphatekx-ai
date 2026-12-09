import test from "node:test";
import assert from "node:assert/strict";
import { getBizComputerMonitorState, MAX_RECONNECT_ATTEMPTS } from "./biz-computer-monitor-state.js";

test("BizComputerMonitor reports real connecting attempt progress, offline restart state, and connected state", () => {
  const attempt2 = getBizComputerMonitorState({ attempt: 2, maxRetries: MAX_RECONNECT_ATTEMPTS, error: "Daemon offline" });
  assert.equal(attempt2.phase, "connecting");
  assert.equal(attempt2.badge, "Connecting... (attempt 2/3)");

  const offline = getBizComputerMonitorState({ offline: true, error: "Biz Computer daemon is offline or unreachable." });
  assert.equal(offline.phase, "offline");
  assert.equal(offline.badge, "Offline");

  const restarting = getBizComputerMonitorState({ restarting: true, offline: true });
  assert.equal(restarting.phase, "restarting");
  assert.equal(restarting.badge, "Restarting…");

  const connected = getBizComputerMonitorState({ ready: true });
  assert.equal(connected.phase, "connected");
  assert.equal(connected.badge, "Connected");
});
