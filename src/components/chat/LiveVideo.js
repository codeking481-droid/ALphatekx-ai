import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client.js";

const h = React.createElement;
export const LIVE_VIDEO_FRAME_TIMEOUT_MS = 2_000;

export function getLiveVideoNoFrameError(streamId, jobId, liveFrameUrl) {
  const streamEndpoint = `/api/computer/live/${encodeURIComponent(streamId)}`;
  const frameEndpoint = liveFrameUrl ||
    `${streamEndpoint}/frame?jobId=${encodeURIComponent(jobId || "")}`;
  return `No video frames arrived from ${streamEndpoint} within ${LIVE_VIDEO_FRAME_TIMEOUT_MS / 1_000} seconds; polling ${frameEndpoint}.`;
}

export function getLiveVideoUrl(streamId, jobId, origin = window.location.origin) {
  if (!jobId) throw new Error("Missing jobId for Biz Computer live video.");
  const url = new URL(`/api/computer/live/${encodeURIComponent(streamId)}`, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("role", "viewer");
  url.searchParams.set("jobId", jobId);
  return url.toString();
}

export function fetchBizBrowserFrame(streamId, requestFrame = api.computer.liveFrame, liveFrameUrl, jobId) {
  return requestFrame(streamId, undefined, liveFrameUrl, jobId);
}

export function mergeBizBrowserProgress(current, update) {
  const streamId = update.streamId || update.stream_id || current?.streamId || current?.stream_id;
  const jobId = update.jobId || update.job_id || current?.jobId || current?.job_id;
  const liveFrameUrl = update.liveFrameUrl || update.live_frame_url ||
    current?.liveFrameUrl || current?.live_frame_url;
  const merged = {
    ...current,
    ...update,
    ...(streamId ? { streamId, stream_id: streamId } : {}),
    ...(jobId ? { jobId, job_id: jobId } : {}),
    ...(liveFrameUrl ? { liveFrameUrl, live_frame_url: liveFrameUrl } : {}),
    screenshot: update.screenshot || current?.screenshot,
    steps: update.steps || current?.steps,
  };
  if (update.live_stream_unavailable === false) delete merged.live_video_error;
  return merged;
}

export function BizBrowserScreenshot({ screenshot, pageUrl = "", pageTitle = "" }) {
  if (!screenshot) return null;
  let host = "Biz Computer";
  try { host = new URL(pageUrl).hostname; } catch { /* keep default */ }
  return h("section", { "aria-label": "Biz Browser page", className: "mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h("div", { className: "bg-[#202124] px-2.5 pt-2" },
      h("div", { className: "flex h-8 items-end gap-2 overflow-hidden" },
        h("div", { className: "flex min-w-0 max-w-[70%] items-center gap-2 rounded-t-lg bg-[#35363a] px-3 py-1.5 text-[11px] text-white" },
          h("span", { className: "h-2 w-2 shrink-0 rounded-full bg-primary" }),
          h("span", { className: "truncate" }, pageTitle || host),
          h("span", { className: "shrink-0 text-white/60" }, "×"))),
      h("div", { className: "flex h-9 items-center gap-2 overflow-hidden bg-[#35363a] px-2.5" },
        h("span", { className: "text-white/60 text-xs" }, "‹ › ⟳"),
        h("div", { className: "min-w-0 flex-1 truncate rounded-full bg-[#202124] px-3 py-1 text-[11px] text-white/90" },
          pageUrl ? `🔒 ${pageUrl}` : host))),
    h("div", { className: "biz-live-frame bg-black" },
      h("img", {
        src: screenshot,
        alt: "Screenshot of Biz Computer",
        className: "absolute inset-0 h-full w-full object-contain",
      })));
}

export default function LiveVideo({
  streamId,
  jobId,
  liveFrameUrl,
  fallbackScreenshot,
  steps = [],
  onStreamEnded,
  agentState = null,
  pendingAction = null,
  currentAction = null,
  currentUrl = "",
}) {
  const canvasRef = useRef(null);
  const socketRef = useRef(null);
  const [redirectText, setRedirectText] = useState("");
  const [localMode, setLocalMode] = useState(null);
  const mode = localMode || agentState;
  const sendControl = useCallback((action, extra = {}) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "control", action, ...extra }));
      return true;
    }
    return false;
  }, []);
  const [connectionState, setConnectionState] = useState(streamId && jobId ? "connecting" : "failed");
  const [connectionError, setConnectionError] = useState(
    !jobId ? "Missing jobId; the viewer cannot be authenticated to this chat job." : "",
  );
  const [viewerCount, setViewerCount] = useState(0);
  const [retryVersion, setRetryVersion] = useState(0);

  useEffect(() => {
    if (!streamId || !jobId) {
      setConnectionState("failed");
      const reason = !jobId
        ? "Missing jobId; the viewer cannot be authenticated to this chat job."
        : "Missing streamId; there is no Biz Computer stream to connect to.";
      setConnectionError(reason);
      console.error("[Biz Computer] Live video cannot connect.", { streamId, jobId, reason });
      return undefined;
    }

    let active = true;
    let socket;
    let retryTimer;
    let frameTimeout;
    let pollTimer;
    let pollInFlight = false;
    let streamEnded = false;
    let lastReportedError = "";
    console.info("[Biz Computer] Connecting live viewer.", { streamId, jobId, liveFrameUrl });
    const reportError = (reason) => {
      setConnectionError(reason);
      if (reason !== lastReportedError) {
        console.warn("[Biz Computer] Live video connection issue.", { streamId, jobId, liveFrameUrl, reason });
        lastReportedError = reason;
      }
    };
    const stopPolling = () => {
      clearInterval(pollTimer);
      pollTimer = null;
    };
    const clearFrameTimeout = () => {
      clearTimeout(frameTimeout);
      frameTimeout = null;
    };
    const resetFrameTimeout = () => {
      clearFrameTimeout();
      frameTimeout = setTimeout(() => {
        if (active) {
          setConnectionState("failed");
          reportError(getLiveVideoNoFrameError(streamId, jobId, liveFrameUrl));
          startPolling();
        }
      }, LIVE_VIDEO_FRAME_TIMEOUT_MS);
    };
    const drawFrame = async (image, { fromPolling = false } = {}) => {
      const bitmap = await createImageBitmap(image);
      try {
        if (!active) return;
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (canvas && context) {
          if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
          if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
          context.drawImage(bitmap, 0, 0);
          setConnectionState("live");
          setConnectionError("");
          lastReportedError = "";
          resetFrameTimeout();
          if (!fromPolling) stopPolling();
        }
      } finally {
        bitmap.close();
      }
    };
    const pollFrame = async () => {
      if (!active || pollInFlight || streamEnded) return;
      pollInFlight = true;
      try {
        const frame = await fetchBizBrowserFrame(streamId, api.computer.liveFrame, liveFrameUrl, jobId);
        if (frame) await drawFrame(frame, { fromPolling: true });
      } catch (error) {
        if (active && !streamEnded) {
          setConnectionState("failed");
          reportError(error.message || "The frame polling request failed.");
        }
      } finally {
        pollInFlight = false;
      }
    };
    const startPolling = () => {
      if (!active || pollTimer || streamEnded) return;
      void pollFrame();
      pollTimer = setInterval(() => void pollFrame(), 1_000);
    };

    const connect = () => {
      if (!active) return;
      setConnectionState("connecting");
      try {
        socket = new WebSocket(getLiveVideoUrl(streamId, jobId));
      } catch (error) {
        setConnectionState("failed");
        reportError(error.message || "The live video WebSocket could not be opened.");
        startPolling();
        retryTimer = setTimeout(connect, 1_000);
        return;
      }
      socketRef.current = socket;
      socket.binaryType = "blob";
      socket.onmessage = async (event) => {
        if (typeof event.data === "string") {
          try {
            const message = JSON.parse(event.data);
            if (message.type === "viewer_count" || message.type === "stream_started") {
              setViewerCount(message.viewer_count || 0);
            }
            if (message.type === "stream_started") resetFrameTimeout();
            if (message.type === "stream_ended") {
              streamEnded = true;
              clearFrameTimeout();
              stopPolling();
              setConnectionState("ended");
              onStreamEnded?.();
            }
          } catch {
            setConnectionState("failed");
            reportError("The live video server sent an unreadable status message.");
            startPolling();
          }
          return;
        }

        try {
          await drawFrame(event.data);
        } catch (error) {
          setConnectionState("failed");
          reportError(error.message || "A live video frame could not be decoded.");
          startPolling();
        }
      };
      socket.onerror = () => {
        if (active) {
          clearFrameTimeout();
          setConnectionState("failed");
          reportError("The live video WebSocket connection failed; checking the polling endpoint.");
          startPolling();
        }
      };
      socket.onclose = (event) => {
        if (!active || streamEnded) return;
        clearFrameTimeout();
        setConnectionState("reconnecting");
        reportError(`The live video WebSocket closed (code ${event.code}${event.reason ? `: ${event.reason}` : ""}).`);
        startPolling();
        retryTimer = setTimeout(connect, 1_000);
      };
    };

    connect();
    return () => {
      active = false;
      clearTimeout(retryTimer);
      clearTimeout(frameTimeout);
      stopPolling();
      socket?.close();
    };
  }, [jobId, liveFrameUrl, onStreamEnded, streamId, retryVersion]);

  const retryLive = useCallback(() => {
    setConnectionState("connecting");
    setRetryVersion((current) => current + 1);
  }, []);

  const fallbackVisible = connectionState === "failed" || connectionState === "reconnecting";
  const isLive = connectionState === "live";
  const fallback = fallbackVisible && h(
    "div",
    { className: "absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 p-3 text-center text-xs text-white" },
    fallbackScreenshot && h("img", {
      src: fallbackScreenshot,
      alt: "Fallback screenshot of Biz Computer",
      className: "absolute inset-0 h-full w-full object-contain opacity-60",
    }),
    h("p", null, "Live video unavailable, showing screenshot."),
    connectionError && h("p", { role: "status", className: "max-w-full break-words opacity-80" }, connectionError),
    streamId && h("button", {
      type: "button",
      onClick: retryLive,
      className: "rounded-md border border-white/40 px-3 py-1.5 hover:bg-white/10",
    }, "Retry Live"),
  );

  return h(
    "section",
    { "aria-label": "Biz Computer Live Video", className: "mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h("div", { className: "bg-[#202124] px-2.5 pt-2" },
      h("div", { className: "flex h-8 items-end gap-2 overflow-hidden" },
        h("div", { className: "flex min-w-0 max-w-[70%] items-center gap-2 rounded-t-lg bg-[#35363a] px-3 py-1.5 text-[11px] text-white" },
          h("span", { className: "h-2 w-2 shrink-0 rounded-full bg-primary" }),
          h("span", { className: "truncate" }, (() => { try { return new URL(currentUrl).hostname } catch { return "Biz Computer" } })()),
          h("span", { className: "shrink-0 text-white/60" }, "×"),
        ),
        h("span", { className: "ml-auto pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-primary" },
          isLive ? "LIVE 🔴" : connectionState === "ended" ? "Ended" : "Connecting"),
      ),
      h("div", { className: "flex h-9 items-center gap-2 overflow-hidden bg-[#35363a] px-2.5" },
        h("span", { className: "text-white/60 text-xs" }, "‹ › ⟳"),
        h("div", { className: "min-w-0 flex-1 truncate rounded-full bg-[#202124] px-3 py-1 text-[11px] text-white/90" },
          currentUrl ? `🔒 ${currentUrl}` : "Biz is opening your page…"),
      ),
    ),
    h(
      "div",
      { className: "biz-live-frame bg-black" },
      h("canvas", {
        ref: canvasRef,
        width: 800,
        height: 600,
        "aria-label": mode === "takeover" ? "Biz Computer live video — tap to click" : "Biz Computer live video",
        className: `absolute inset-0 block h-full w-full object-contain ${mode === "takeover" ? "cursor-pointer" : ""}`,
        onClick: mode === "takeover" ? (event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          sendControl("takeover_click", {
            x: (event.clientX - rect.left) / rect.width,
            y: (event.clientY - rect.top) / rect.height,
          });
        } : undefined,
      }),
      fallback,
      // Caption space is always reserved; text swaps via opacity so
      // step changes never reflow the frame or the chat around it.
      h(
        "p",
        {
          className: `biz-live-caption absolute bottom-2 left-2 max-w-[92%] truncate rounded-full bg-black/75 px-3 text-[11px] font-medium leading-7 text-white transition-opacity duration-150 ${(currentAction || steps?.length > 0) && connectionState !== "ended" ? "opacity-100" : "opacity-0"}`,
          role: "status",
          "aria-hidden": !((currentAction || steps?.length > 0) && connectionState !== "ended"),
        },
        currentAction || (steps?.length > 0 ? steps[steps.length - 1] : "\u00a0"),
      ),
      connectionState === "ended" && h(
        "p",
        { className: "absolute bottom-2 right-2 rounded bg-black/70 px-2 py-1 text-[10px] text-white" },
        "Live session ended",
      ),
    ),
    agentState && connectionState !== "ended" && h(
      "div",
      { className: "space-y-2 border-t border-border/70 px-3 py-2" },
      h("p", { className: "h-4 truncate text-[11px] font-medium leading-4", role: "status" }, currentAction || "\u00a0"),
      mode === "paused_approval" && pendingAction && h(
        "div",
        { className: "rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px]" },
        h("p", null, `Biz paused: approval needed to ${pendingAction.action} "${pendingAction.label}".`),
        h("div", { className: "mt-2 flex gap-2" },
          h("button", {
            type: "button",
            className: "rounded-md bg-primary px-3 py-1.5 font-semibold text-primary-foreground",
            onClick: () => { sendControl("approve"); setLocalMode("agent"); },
          }, "Approve"),
          h("button", {
            type: "button",
            className: "rounded-md border border-border px-3 py-1.5",
            onClick: () => { sendControl("reject"); setLocalMode("agent"); },
          }, "Reject"),
        ),
      ),
      h("div", { className: "flex flex-wrap items-center gap-2" },
        mode !== "takeover"
          ? h("button", {
              type: "button",
              className: "rounded-md border border-border px-3 py-1.5 text-[11px] font-medium",
              onClick: () => { sendControl("takeover"); setLocalMode("takeover"); },
            }, "Take over")
          : h("button", {
              type: "button",
              className: "rounded-md bg-primary px-3 py-1.5 text-[11px] font-semibold text-primary-foreground",
              onClick: () => { sendControl("handback"); setLocalMode("agent"); },
            }, "Hand back to Biz"),
        h("button", {
          type: "button",
          className: "rounded-md border border-destructive/50 px-3 py-1.5 text-[11px] font-medium text-destructive",
          onClick: () => { sendControl("stop"); setLocalMode("stopped"); },
        }, "Stop"),
      ),
      h("p", { className: "h-4 truncate text-[11px] leading-4 text-muted-foreground" },
        mode === "takeover" ? "You have control — tap the screen to click." : "\u00a0"),
      h("div", { className: "flex gap-2" },
        h("input", {
          value: redirectText,
          onChange: (event) => setRedirectText(event.target.value),
          placeholder: mode === "takeover" ? "Type into the page…" : "Redirect Biz… e.g. open the pricing page instead",
          "aria-label": mode === "takeover" ? "Type into the page" : "Redirect Biz",
          className: "min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px]",
          onKeyDown: (event) => {
            if (event.key !== "Enter" || !redirectText.trim()) return;
            sendControl(mode === "takeover" ? "takeover_type" : "redirect", { text: redirectText.trim() });
            setRedirectText("");
            if (mode !== "takeover") setLocalMode("agent");
          },
        }),
        h("button", {
          type: "button",
          "aria-label": "Speak redirect",
          className: "rounded-md border border-border px-2.5 py-1.5 text-[11px]",
          onClick: () => {
            const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!Recognition) return;
            const recognition = new Recognition();
            recognition.lang = "en-NG";
            recognition.onresult = (event) => {
              const text = event.results?.[0]?.[0]?.transcript || "";
              if (text) {
                sendControl(mode === "takeover" ? "takeover_type" : "redirect", { text });
                if (mode !== "takeover") setLocalMode("agent");
              }
            };
            recognition.start();
          },
        }, "🎤"),
        h("button", {
          type: "button",
          className: "rounded-md border border-border px-3 py-1.5 text-[11px] font-medium",
          onClick: () => {
            if (!redirectText.trim()) return;
            sendControl(mode === "takeover" ? "takeover_type" : "redirect", { text: redirectText.trim() });
            setRedirectText("");
            if (mode !== "takeover") setLocalMode("agent");
          },
        }, mode === "takeover" ? "Type" : "Redirect"),
      ),
    ),
  );
}

export function BizBrowserPreview({
  streamId,
  jobId,
  liveFrameUrl,
  streamOpen = true,
  liveStreamUnavailable = false,
  fallbackScreenshot,
  connectionError,
  steps = [],
  onStreamEnded,
  agentState = null,
  pendingAction = null,
  currentAction = null,
  currentUrl = "",
}) {
  if (streamId && streamOpen && jobId && !liveStreamUnavailable) {
    return h(LiveVideo, {
      streamId, jobId, liveFrameUrl, fallbackScreenshot, steps, onStreamEnded,
      agentState, pendingAction, currentAction, currentUrl,
    });
  }
  const fallbackError = connectionError || (streamId && streamOpen && !jobId
    ? "Missing jobId; the live viewer cannot be authenticated to this chat job."
    : null);
  if (!fallbackScreenshot && !fallbackError) return null;

  return h(
    "section",
    { "aria-label": "Biz Computer screenshot", className: "mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h("div", { className: "bg-[#35363a] px-3 py-2 text-[11px] text-white/90 truncate" }, currentUrl ? `🔒 ${currentUrl}` : "Biz Computer"),
    fallbackScreenshot && h("div", { className: "biz-live-frame bg-black" },
      h("img", {
        src: fallbackScreenshot,
        alt: "Screenshot of Biz Computer",
        className: "absolute inset-0 h-full w-full object-contain",
      })),
    fallbackError && h("p", { role: "status", className: "px-3 py-2 text-xs text-muted-foreground" },
      `Live video unavailable: ${fallbackError}`),
    Array.isArray(steps) && steps.length > 0 && h(
      "ol",
      { className: "space-y-1 px-3 py-2 text-[11px] text-muted-foreground" },
      steps.map((step, index) => h("li", { key: `${index}-${step}` }, step)),
    ),
  );
}
