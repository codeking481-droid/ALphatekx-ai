export const MAX_RECONNECT_ATTEMPTS = 3;

export function getBizComputerMonitorState({
  attempt = 0,
  maxRetries = MAX_RECONNECT_ATTEMPTS,
  ready = false,
  offline = false,
  restarting = false,
  error = "",
} = {}) {
  if (restarting) return { phase: "restarting", badge: "Restarting…", detail: "Restarting Biz Computer…" };
  if (offline) return { phase: "offline", badge: "Offline", detail: error || "Biz Computer offline - Click to restart" };
  if (ready && !error) return { phase: "connected", badge: "Connected", detail: "" };
  if (attempt > 0) {
    return {
      phase: "connecting",
      badge: `Connecting... (attempt ${Math.min(attempt, maxRetries)}/${maxRetries})`,
      detail: error ? `Connecting... (attempt ${Math.min(attempt, maxRetries)}/${maxRetries})` : "Connecting to the Oracle desktop…",
    };
  }
  return { phase: "starting", badge: "Starting desktop…", detail: "Connecting to the Oracle desktop…" };
}
