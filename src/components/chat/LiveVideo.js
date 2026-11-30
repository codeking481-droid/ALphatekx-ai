import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client.js";

const h = React.createElement;

function getLiveVideoUrl(streamId) {
  const url = new URL(`/api/computer/live/${encodeURIComponent(streamId)}?role=viewer`, window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function fetchBizBrowserFrame(streamId, requestFrame = api.computer.liveFrame) {
  return requestFrame(streamId);
}

export default function LiveVideo({ streamId, fallbackScreenshot, steps = [], onStreamEnded }) {
  const canvasRef = useRef(null);
  const [connectionState, setConnectionState] = useState(streamId ? "connecting" : "failed");
  const [viewerCount, setViewerCount] = useState(0);
  const [retryVersion, setRetryVersion] = useState(0);

  useEffect(() => {
    if (!streamId) {
      setConnectionState("failed");
      return undefined;
    }

    let active = true;
    let socket;
    let retryTimer;
    let frameTimeout;
    let pollTimer;
    let pollInFlight = false;
    let streamEnded = false;
    const stopPolling = () => {
      clearInterval(pollTimer);
      pollTimer = null;
    };
    const resetFrameTimeout = () => {
      clearTimeout(frameTimeout);
      frameTimeout = setTimeout(() => {
        if (active) {
          setConnectionState("failed");
          startPolling();
        }
      }, 4_000);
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
        const frame = await fetchBizBrowserFrame(streamId);
        if (frame) await drawFrame(frame, { fromPolling: true });
      } catch {
        if (active && !streamEnded) setConnectionState("failed");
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
        socket = new WebSocket(getLiveVideoUrl(streamId));
      } catch {
        setConnectionState("failed");
        startPolling();
        retryTimer = setTimeout(connect, 1_000);
        return;
      }
      socket.binaryType = "blob";
      resetFrameTimeout();
      socket.onmessage = async (event) => {
        if (typeof event.data === "string") {
          try {
            const message = JSON.parse(event.data);
            if (message.type === "viewer_count" || message.type === "stream_started") {
              setViewerCount(message.viewer_count || 0);
            }
            if (message.type === "stream_ended") {
              streamEnded = true;
              stopPolling();
              setConnectionState("ended");
              onStreamEnded?.();
            }
          } catch {
            setConnectionState("failed");
            startPolling();
          }
          return;
        }

        try {
          await drawFrame(event.data);
        } catch {
          setConnectionState("failed");
          startPolling();
        }
      };
      socket.onerror = () => {
        if (active) {
          setConnectionState("failed");
          startPolling();
        }
      };
      socket.onclose = () => {
        if (!active || streamEnded) return;
        setConnectionState("reconnecting");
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
  }, [onStreamEnded, streamId, retryVersion]);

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
  streamOpen = true,
  liveStreamUnavailable = false,
  fallbackScreenshot,
  steps = [],
  onStreamEnded,
}) {
  if (streamId && streamOpen && !liveStreamUnavailable) {
    return h(LiveVideo, { streamId, fallbackScreenshot, steps, onStreamEnded });
  }
  if (!fallbackScreenshot) return null;

  return h(
    "section",
    { "aria-label": "Biz Computer screenshot", className: "mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80" },
    h("div", { className: "border-b border-border/70 px-3 py-2 text-xs font-semibold" }, "Biz Computer"),
    h("img", {
      src: fallbackScreenshot,
      alt: "Screenshot of Biz Computer",
      className: "max-h-96 w-full bg-black object-contain",
    }),
    Array.isArray(steps) && steps.length > 0 && h(
      "ol",
      { className: "space-y-1 px-3 py-2 text-[11px] text-muted-foreground" },
      steps.map((step, index) => h("li", { key: `${index}-${step}` }, step)),
    ),
  );
}
