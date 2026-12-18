import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";
import { getBizComputerMonitorState, MAX_RECONNECT_ATTEMPTS } from "./biz-computer-monitor-state.js";

const h = React.createElement;

export default function BizComputerMonitor({ enabled = false }) {
  const [screenshotUrl, setScreenshotUrl] = useState("");
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(1);
  const [offline, setOffline] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);

  const handleRestart = useCallback(async () => {
    setRestarting(true);
    setError("");
    setOffline(false);
    setAttempt(1);
    try {
      await api.computer.bizComputer.restart();
    } catch (cause) {
      setError(cause?.message || "Biz Computer restart requested.");
    } finally {
      setRestarting(false);
      setReconnectTick((tick) => tick + 1);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let screenshotTimer;
    let statusTimer;
    let screenshotController;
    let currentObjectUrl = "";
    let failedAttempts = 0;

    setOffline(false);
    setAttempt(1);
    setError("");

    const scheduleNextScreenshot = (delayMs) => {
      if (active) screenshotTimer = window.setTimeout(updateScreenshot, delayMs);
    };

    const updateScreenshot = async () => {
      screenshotController = new AbortController();
      try {
        const blob = await api.computer.bizComputer.screenshot(screenshotController.signal);
        if (!active) return;
        const nextUrl = URL.createObjectURL(blob);
        if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = nextUrl;
        failedAttempts = 0;
        setScreenshotUrl(nextUrl);
        setOffline(false);
        setAttempt(1);
        setError("");
        scheduleNextScreenshot(1_000);
      } catch (cause) {
        if (!active || cause.name === "AbortError") return;
        failedAttempts += 1;
        setError(cause.message || "Biz Computer is unreachable.");
        if (failedAttempts >= MAX_RECONNECT_ATTEMPTS) {
          setOffline(true);
          return;
        }
        setAttempt(failedAttempts + 1);
        const backoffMs = Math.min(4_000, 1_000 * (2 ** (failedAttempts - 1)));
        scheduleNextScreenshot(backoffMs);
      }
    };

    const updateStatus = async () => {
      try {
        const health = await api.computer.bizComputer.health();
        if (!active) return;
        if (health?.desktop) setStatus(health.desktop);
        if (health?.desktop && !health.desktop.ownedByCurrentUser) {
          setScreenshotUrl("");
          setError("This desktop is being used by another account.");
        } else if (health?.status === "not_running") {
          setError("Biz Computer desktop is unavailable right now; the live browser still works.");
        }
      } catch (cause) {
        if (active) setError(cause.message || "Biz Computer health check failed.");
      } finally {
        if (active) statusTimer = window.setTimeout(updateStatus, 5_000);
      }
    };

    void updateScreenshot();
    void updateStatus();
    return () => {
      active = false;
      window.clearTimeout(screenshotTimer);
      window.clearTimeout(statusTimer);
      screenshotController?.abort();
      if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    };
  }, [enabled, reconnectTick]);

  if (!enabled) return null;
  const ready = Boolean(status?.xvfb && status?.xfce && status?.vnc && status?.novnc);
  const steps = Array.isArray(status?.steps) ? status.steps.slice(-5) : [];
  const monitor = getBizComputerMonitorState({
    attempt,
    maxRetries: MAX_RECONNECT_ATTEMPTS,
    ready,
    offline,
    restarting,
    error,
  });

  return h(
    "section",
    { "aria-label": "Biz Computer desktop", className: "mb-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h(
      "div",
      { className: "flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2" },
      h("span", { className: "text-xs font-semibold" }, "Biz Computer · Oracle Desktop :99"),
      h("span", { className: `text-[10px] font-medium uppercase tracking-wide ${offline ? "text-destructive" : "text-primary"}`, role: "status" }, monitor.badge),
      h("span", { className: "text-[10px] text-muted-foreground" }, `${status?.viewerCount ?? 0} viewers`),
    ),
    screenshotUrl && !offline
      ? h("img", {
          src: screenshotUrl,
          alt: "Live screenshot of the Oracle Biz Computer desktop",
          className: "max-h-[28rem] w-full bg-black object-contain",
        })
      : h(
          "div",
          { className: "flex h-48 flex-col items-center justify-center gap-3 bg-black px-4 text-center text-xs text-muted-foreground" },
          h("p", null, offline ? "Biz Computer offline - Click to restart" : monitor.detail),
          offline && error && h("p", { className: "max-w-md text-[11px] text-muted-foreground/80" }, error),
          offline && h(
            "button",
            {
              type: "button",
              onClick: handleRestart,
              disabled: restarting,
              className: "rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50",
            },
            restarting ? "Restarting…" : "Restart Biz Computer",
          ),
        ),
    error && screenshotUrl && !offline && h("p", { className: "px-3 pt-2 text-xs text-muted-foreground", role: "status" }, `${monitor.badge} ${error}`),
    h("div", { className: "flex flex-wrap gap-x-3 gap-y-1 px-3 py-2 text-[10px] text-muted-foreground" },
      h("span", null, status?.chromiumVersion || (offline ? "Desktop offline" : "Chromium checking")),
      h("span", null, status?.freeRam == null ? (offline ? "RAM unavailable" : "RAM checking") : `${status.freeRam} MB free`),
      h("span", null, status?.busy ? "Browser busy" : `Queue ${status?.queuedJobs || 0}`),
    ),
    steps.length > 0 && h("ol", { className: "space-y-1 px-3 pb-3 text-[11px] text-muted-foreground" },
      steps.map((step, index) => h("li", { key: `${index}-${step}` }, step))),
  );
}
