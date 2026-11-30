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

export function BizBrowserScreenshot({ screenshot }) {
  if (!screenshot) return null;
  return h("img", {
    src: screenshot,
    alt: "Screenshot of Biz Computer",
    className: "mt-4 max-h-96 w-full rounded-xl border border-primary/25 bg-black object-contain",
  });
}

export default function LiveVideo({
  streamId,
  jobId,
  liveFrameUrl,
  fallbackScreenshot,
  steps = [],
  onStreamEnded,
}) {
  const canvasRef = useRef(null);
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
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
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
      className: "max-h-64 w-full object-contain",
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
    h(
      "div",
      { className: "flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2" },
      h("span", { className: "text-xs font-semibold" }, "Watching Biz Computer"),
      h("span", { className: "text-[10px] font-medium uppercase tracking-wide text-emerald-600" },
        isLive ? "LIVE 🔴" : connectionState === "ended" ? "Ended" : "Connecting Live Video"),
      h("span", { className: "text-[10px] text-muted-foreground", "aria-live": "polite" }, `${viewerCount} watching`),
    ),
    h(
      "div",
      { className: "relative min-h-40 bg-black" },
      h("canvas", {
        ref: canvasRef,
        "aria-label": "Biz Computer live video",
        className: "block max-h-96 min-h-40 w-full object-contain",
      }),
      fallback,
      connectionState === "ended" && h(
        "p",
        { className: "absolute bottom-2 right-2 rounded bg-black/70 px-2 py-1 text-[10px] text-white" },
        "Live session ended",
      ),
    ),
    Array.isArray(steps) && steps.length > 0 && h(
      "ol",
      { className: "space-y-1 px-3 py-2 text-[11px] text-muted-foreground" },
      steps.map((step, index) => h("li", { key: `${index}-${step}` }, step)),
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
}) {
  if (streamId && streamOpen && jobId && !liveStreamUnavailable) {
    return h(LiveVideo, { streamId, jobId, liveFrameUrl, fallbackScreenshot, steps, onStreamEnded });
  }
  const fallbackError = connectionError || (streamId && streamOpen && !jobId
    ? "Missing jobId; the live viewer cannot be authenticated to this chat job."
    : null);
  if (!fallbackScreenshot && !fallbackError) return null;

  return h(
    "section",
    { "aria-label": "Biz Computer screenshot", className: "mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h("div", { className: "border-b border-border/70 px-3 py-2 text-xs font-semibold" }, "Biz Computer"),
    fallbackScreenshot && h("img", {
      src: fallbackScreenshot,
      alt: "Screenshot of Biz Computer",
      className: "max-h-96 w-full bg-black object-contain",
    }),
    fallbackError && h("p", { role: "status", className: "px-3 py-2 text-xs text-muted-foreground" },
      `Live video unavailable: ${fallbackError}`),
    Array.isArray(steps) && steps.length > 0 && h(
      "ol",
      { className: "space-y-1 px-3 py-2 text-[11px] text-muted-foreground" },
      steps.map((step, index) => h("li", { key: `${index}-${step}` }, step)),
    ),
  );
}
