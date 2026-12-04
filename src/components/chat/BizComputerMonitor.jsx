import React, { useEffect, useState } from "react";
import { api } from "@/api/client";

const h = React.createElement;

export default function BizComputerMonitor({ enabled = false }) {
  const [screenshotUrl, setScreenshotUrl] = useState("");
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let screenshotTimer;
    let statusTimer;
    let screenshotController;
    let currentObjectUrl = "";

    const updateScreenshot = async () => {
      screenshotController = new AbortController();
      try {
        const blob = await api.computer.bizComputer.screenshot(screenshotController.signal);
        if (!active) return;
        const nextUrl = URL.createObjectURL(blob);
        if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = nextUrl;
        setScreenshotUrl(nextUrl);
        setError("");
      } catch (cause) {
        if (active && cause.name !== "AbortError") setError(cause.message || "Biz Computer is reconnecting.");
      } finally {
        if (active) screenshotTimer = window.setTimeout(updateScreenshot, 1_000);
      }
    };
    const updateStatus = async () => {
      try {
        const nextStatus = await api.computer.bizComputer.status();
        if (active) {
          setStatus(nextStatus);
          if (!nextStatus.ownedByCurrentUser) {
            setScreenshotUrl("");
            setError("This desktop is being used by another account.");
          }
        }
      } catch (cause) {
        if (active) setError(cause.message || "Biz Computer is reconnecting.");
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
  }, [enabled]);

  if (!enabled) return null;
  const ready = Boolean(status?.xvfb && status?.xfce && status?.vnc && status?.novnc);
  const steps = Array.isArray(status?.steps) ? status.steps.slice(-5) : [];

  return h(
    "section",
    { "aria-label": "Biz Computer desktop", className: "mb-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h(
      "div",
      { className: "flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2" },
      h("span", { className: "text-xs font-semibold" }, "Biz Computer · Oracle Desktop :99"),
      h("span", { className: "text-[10px] font-medium uppercase tracking-wide text-primary", role: "status" },
        error ? "Reconnecting…" : ready ? "Connected" : "Starting desktop…"),
      h("span", { className: "text-[10px] text-muted-foreground" }, `${status?.viewerCount ?? 0} viewers`),
    ),
    screenshotUrl
      ? h("img", {
          src: screenshotUrl,
          alt: "Live screenshot of the Oracle Biz Computer desktop",
          className: "max-h-[28rem] w-full bg-black object-contain",
        })
      : h("div", { className: "flex h-48 items-center justify-center bg-black px-4 text-center text-xs text-muted-foreground" },
          error || "Connecting to the Oracle desktop…"),
    error && screenshotUrl && h("p", { className: "px-3 pt-2 text-xs text-muted-foreground", role: "status" }, `Reconnecting… ${error}`),
    h("div", { className: "flex flex-wrap gap-x-3 gap-y-1 px-3 py-2 text-[10px] text-muted-foreground" },
      h("span", null, status?.chromiumVersion || "Chromium checking"),
      h("span", null, status?.freeRam == null ? "RAM checking" : `${status.freeRam} MB free`),
      h("span", null, status?.busy ? "Browser busy" : `Queue ${status?.queuedJobs || 0}`),
    ),
    steps.length > 0 && h("ol", { className: "space-y-1 px-3 pb-3 text-[11px] text-muted-foreground" },
      steps.map((step, index) => h("li", { key: `${index}-${step}` }, step))),
  );
}
