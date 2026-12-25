import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client.js";

const h = React.createElement;
export const LIVE_VIDEO_FRAME_TIMEOUT_MS = 2_000;
// Hysteresis: a static page emits no screencast repaints, so a short
// frame gap is normal while searching/reading. Polling starts after
// 2s silently; the view only reports reconnecting after a long gap,
// and never covers the last good frame with a fallback overlay
// (that flicker was the owner-reported shaking overlay).
export const LIVE_VIDEO_STALE_MS = 8_000;
// Fixed internal canvas = the Biz Browser viewport. Frames are drawn
// contain-fit into it; the canvas is never resized (resizing clears
// it, flashing blank whenever frame dimensions changed mid-search).
export const LIVE_VIDEO_CANVAS_WIDTH = 1280;
export const LIVE_VIDEO_CANVAS_HEIGHT = 800;
// Polling is the real road behind the Pages proxy (viewer WebSocket
// upgrade does not arrive), so 1s polling was a 1fps slideshow.
// 90ms + in-flight backpressure + unchanged-frame 204s gives a
// smooth ~11fps floor without flooding a slow phone connection.
export const LIVE_VIDEO_POLL_MS = 90;

// Takeover typing streams as the owner types: appended text and
// backspaces are sent immediately so characters visibly enter the
// page field, instead of waiting for Enter/Type.
export function takeoverTypeDiff(previous, next) {
  const before = String(previous || ""); const after = String(next || "");
  if (after === before) return [];
  if (after.startsWith(before)) return [{ action: "takeover_type", text: after.slice(before.length) }];
  if (before.startsWith(after)) {
    return Array.from({ length: before.length - after.length }, () => ({ action: "takeover_key", key: "Backspace" }));
  }
  let prefix = 0;
  while (prefix < Math.min(before.length, after.length) && before[prefix] === after[prefix]) prefix += 1;
  return [
    ...Array.from({ length: before.length - prefix }, () => ({ action: "takeover_key", key: "Backspace" })),
    ...(after.slice(prefix) ? [{ action: "takeover_type", text: after.slice(prefix) }] : []),
  ];
}

// Editable exact-values at a form approval pause: fields come from
// the server snapshot of the live DOM; older pauses without field
// descriptors fall back to editable text rows from formValues.
export function approvalFormFields(pendingAction) {
  if (Array.isArray(pendingAction?.formFields) && pendingAction.formFields.length) {
    return pendingAction.formFields
  }
  return Object.entries(pendingAction?.formValues || {}).map(([label, value], index) => ({
    key: `field-${index}`,
    label,
    value: String(value ?? ""),
    kind: "text",
    editable: !String(value).startsWith("[hidden"),
    options: [],
  }));
}

export function formEditsDirty(fields, edits) {
  return (fields || []).some((field) =>
    field.editable && edits && field.key in edits &&
    String(edits[field.key]) !== String(field.value ?? ""));
}

export function changedFormEdits(fields, edits) {
  const changed = {};
  for (const field of fields || []) {
    if (field.editable && edits && field.key in edits &&
        String(edits[field.key]) !== String(field.value ?? "")) {
      changed[field.key] = String(edits[field.key]);
    }
  }
  return changed;
}

export function fitFrameRect(canvasWidth, canvasHeight, frameWidth, frameHeight) {
  const scale = Math.min(canvasWidth / frameWidth, canvasHeight / frameHeight);
  const width = Math.round(frameWidth * scale);
  const height = Math.round(frameHeight * scale);
  return {
    x: Math.round((canvasWidth - width) / 2),
    y: Math.round((canvasHeight - height) / 2),
    width,
    height,
  };
}

// Map a tap on the (possibly letterboxed, expanded) canvas back to
// page coordinates. Clicks in the contain-fit bars are ignored, so
// takeover stays exact at any window shape — never cropped/shifted.
export function mapContainClick(clientX, clientY, rect, frameWidth = LIVE_VIDEO_CANVAS_WIDTH, frameHeight = LIVE_VIDEO_CANVAS_HEIGHT) {
  if (!rect?.width || !rect?.height) return null;
  const fit = fitFrameRect(rect.width, rect.height, frameWidth, frameHeight);
  const x = clientX - rect.left - fit.x;
  const y = clientY - rect.top - fit.y;
  if (x < 0 || y < 0 || x > fit.width || y > fit.height) return null;
  return { x: x / fit.width, y: y / fit.height };
}

// Expand/fullscreen for every Biz Browser surface (live guest,
// live signed-in, final screenshot). Native Fullscreen API where
// available; a fixed full-viewport shell where it is not (iPhone
// Safari). The frame itself never changes: same canvas, contain-fit,
// no crop, no overlay inside the page, controls stay below it.
export function useExpandableBrowser() {
  const shellRef = useRef(null);
  const nativeRef = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const toggleExpanded = useCallback(async () => {
    const element = shellRef.current;
    if (expanded) {
      if (typeof document !== "undefined" && document.fullscreenElement) {
        try { await document.exitFullscreen(); } catch { /* fallback below */ }
      }
      nativeRef.current = false;
      setExpanded(false);
      return;
    }
    setExpanded(true);
    try {
      if (element?.requestFullscreen) {
        await element.requestFullscreen({ navigationUI: "hide" });
        nativeRef.current = true;
      }
    } catch { /* fixed-shell fallback already showing */ }
  }, [expanded]);
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onFullscreenChange = () => {
      if (document.fullscreenElement === shellRef.current) {
        nativeRef.current = true;
        setExpanded(true);
      } else if (nativeRef.current) {
        nativeRef.current = false;
        setExpanded(false);
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);
  useEffect(() => {
    if (!expanded || typeof document === "undefined") return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !document.fullscreenElement) setExpanded(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded]);
  return { shellRef, expanded, toggleExpanded };
}

export function ExpandBrowserButton({ expanded, onToggle }) {
  return h("button", {
    type: "button",
    onClick: onToggle,
    "aria-label": expanded ? "Exit full screen Biz Browser" : "Expand Biz Browser full screen",
    "aria-pressed": expanded,
    title: expanded ? "Exit full screen (Esc)" : "Expand — watch Biz type, click and scroll full screen",
    className: "biz-browser-expand ml-auto shrink-0",
  }, expanded ? "✕ Exit" : "⛶ Expand");
}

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

export function fetchBizBrowserFrame(streamId, requestFrame = api.computer.liveFrame, liveFrameUrl, jobId, guestToken = null, sinceTimestamp = null) {
  return requestFrame(streamId, undefined, liveFrameUrl, jobId, guestToken, sinceTimestamp);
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
    current_url: update.current_url || update.currentUrl || current?.current_url || current?.currentUrl,
    current_title: update.current_title || update.currentTitle || current?.current_title || current?.currentTitle,
    current_action: update.current_action || update.currentAction || current?.current_action || current?.currentAction,
    agent_state: update.agent_state || update.agentState || current?.agent_state || current?.agentState,
  };
  if (update.live_stream_unavailable === false) delete merged.live_video_error;
  // A later stream/frame/screenshot progress supersedes an earlier
  // daemon/publisher-unavailable notice; unavailable must not stick
  // and hide the viewer for the rest of the job.
  if (update.live_stream_unavailable !== true &&
      (update.streamId || update.stream_id || update.screenshot || update.current_url)) {
    merged.live_stream_unavailable = false;
    delete merged.live_video_error;
  }
  return merged;
}

export function BizBrowserScreenshot({ screenshot, pageUrl = "", pageTitle = "" }) {
  const { shellRef, expanded, toggleExpanded } = useExpandableBrowser();
  if (!screenshot) return null;
  let host = "Biz Computer";
  try { host = new URL(pageUrl).hostname; } catch { /* keep default */ }
  return h("section", { ref: shellRef, "aria-label": "Biz Browser page", className: `biz-browser-shell mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80 ${expanded ? "biz-browser-shell--expanded" : ""}` },
    h("div", { className: "bg-[#202124] px-2.5 pt-2" },
      h("div", { className: "flex h-8 items-end gap-2 overflow-hidden" },
        h("div", { className: "flex min-w-0 max-w-[70%] items-center gap-2 rounded-t-lg bg-[#35363a] px-3 py-1.5 text-[11px] text-white" },
          h("span", { className: "h-2 w-2 shrink-0 rounded-full bg-primary" }),
          h("span", { className: "truncate" }, pageTitle || host),
          h("span", { className: "shrink-0 text-white/60" }, "×")),
        h(ExpandBrowserButton, { expanded, onToggle: toggleExpanded })),
      h("div", { className: "flex h-9 items-center gap-2 overflow-hidden bg-[#35363a] px-2.5" },
        h("span", { className: "text-white/60 text-xs" }, "‹ › ⟳"),
        h("div", { className: "min-w-0 flex-1 truncate rounded-full bg-[#202124] px-3 py-1 text-[11px] text-white/90" },
          pageUrl ? `🔒 ${pageUrl}` : host))),
    h("div", { className: "biz-live-frame biz-live-frame--browser bg-[#202124]" },
      h("img", {
        src: screenshot,
        alt: "Screenshot of Biz Computer",
        decoding: "async",
        draggable: false,
        className: "absolute inset-0 h-full w-full object-contain",
      })));
}

export default function LiveVideo({
  streamId,
  jobId,
  liveFrameUrl,
  steps = [],
  onStreamEnded,
  agentState = null,
  pendingAction = null,
  currentAction = null,
  currentUrl = "",
  currentTitle = "",
  guestToken = null,
  fallbackScreenshot = null,
  onStop = null,
}) {
  const { shellRef, expanded, toggleExpanded } = useExpandableBrowser();
  const frameRef = useRef(null);
  // Double-buffered canvases (DoomAgent lesson): decode+draw the
  // hidden buffer, then swap opacity. The visible frame is never
  // cleared/redrawn in place, so no blank flash or tearing.
  const canvasRefs = [useRef(null), useRef(null)];
  const activeCanvasRef = useRef(0);
  const typeInputRef = useRef(null);
  const socketRef = useRef(null);
  const controlOutboxRef = useRef([]);
  const pointerRef = useRef(null);
  const scrollQueueRef = useRef(null);
  const [redirectText, setRedirectText] = useState("");
  const redirectTextRef = useRef("");
  // Editable exact-values: local edits keyed by field key, reset on
  // every new pause (pauseId changes even if values end up identical).
  const [formEdits, setFormEdits] = useState({});
  const setFormEditRef = useRef((_key, _value) => {});
  setFormEditRef.current = (key, value) =>
    setFormEdits((current) => (current[key] === value ? current : { ...current, [key]: value }));
  const bindEditField = useCallback((field) => (element) => {
    if (!element || element.__bizEditBound) return;
    element.__bizEditBound = true;
    const update = () => setFormEditRef.current(field.key, element.value);
    element.addEventListener("input", update);
    element.addEventListener("change", update);
  }, []);
  const [applyingEdits, setApplyingEdits] = useState(false);
  const pauseKey = pendingAction?.pauseId || pendingAction?.payloadHash || "";
  const pauseKeyRef = useRef("");
  useEffect(() => {
    if (pauseKey && pauseKey !== pauseKeyRef.current) {
      pauseKeyRef.current = pauseKey;
      setFormEdits({});
      setApplyingEdits(false);
    }
    if (!pauseKey) pauseKeyRef.current = "";
  }, [pauseKey]);
  const [localMode, setLocalMode] = useState(null);
  const [stopping, setStopping] = useState(false);
  const mode = localMode || agentState;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const sendControl = useCallback((action, extra = {}) => {
    const control = { type: "control", action, ...extra };
    const payload = JSON.stringify(control);
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    } else if (controlOutboxRef.current.length < 200) {
      // Never lose a takeover/handback/type tap while connecting:
      // queue it and flush in order when the socket opens.
      controlOutboxRef.current.push(payload);
    }
    // Critical controls ALSO travel over HTTP with ack + retry: the
    // Pages proxy does not deliver the viewer WebSocket upgrade, so
    // socket-only Approve/Reject/Apply-edits queued forever and the
    // approval timed out (EX-13 live proof 2026-12-24, 3/3). These
    // actions are hash-bound/idempotent, so a duplicate delivery
    // after a socket success cannot decide a later pause.
    const critical = ["approve", "reject", "edit_form_values", "stop", "takeover", "handback"];
    if (critical.includes(action) && streamId && jobId) {
      void (async () => {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          try {
            await api.computer.liveControl(streamId, jobId, control, guestToken);
            return;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        }
      })();
    }
    return true;
  }, [guestToken, jobId, streamId]);
  // Takeover typing must register however the text arrives: real
  // keystrokes, paste, autofill, or synthetic DOM events (automation
  // fill sets the value + dispatches input/change, which React's
  // controlled-input value tracker can swallow so onChange never
  // fires — EX-13 proof 2026-12-23: Select all worked, typing into
  // the box never reached the page). One diff against a ref, fed by
  // native input/change listeners AND onChange, deduped by the ref.
  // Coalesce wheel/swipe bursts to one control per display frame;
  // the server then eases the summed distance. Sending every raw
  // event made takeover scrolling stutter and overshoot.
  const queueTakeoverScroll = useCallback((dx, dy, point) => {
    const queued = scrollQueueRef.current;
    if (queued) {
      queued.dx += dx; queued.dy += dy; queued.point = point;
      return;
    }
    const next = { dx, dy, point };
    scrollQueueRef.current = next;
    requestAnimationFrame(() => {
      scrollQueueRef.current = null;
      if (next.dx || next.dy) {
        sendControl("takeover_scroll", { dx: Math.round(next.dx), dy: Math.round(next.dy), ...next.point });
      }
    });
  }, [sendControl]);
  const sendTakeoverTextDiff = useCallback((next) => {
    const value = String(next ?? "");
    if (modeRef.current !== "takeover") {
      redirectTextRef.current = value;
      return;
    }
    for (const item of takeoverTypeDiff(redirectTextRef.current, value)) {
      sendControl(item.action, "text" in item ? { text: item.text } : { key: item.key });
    }
    redirectTextRef.current = value;
  }, [sendControl]);
  const clearTypeBox = useCallback(() => {
    redirectTextRef.current = "";
    setRedirectText("");
    if (typeInputRef.current) typeInputRef.current.value = "";
  }, []);
  // Fresh takeover = fresh type box, so the first diff is the whole
  // text the owner types, never a diff against stale redirect text.
  useEffect(() => {
    if (mode === "takeover") clearTypeBox();
  }, [mode, clearTypeBox]);
  useEffect(() => {
    const input = typeInputRef.current;
    if (!input) return undefined;
    const onNativeInput = () => {
      sendTakeoverTextDiff(input.value);
      setRedirectText(input.value);
    };
    input.addEventListener("input", onNativeInput);
    input.addEventListener("change", onNativeInput);
    return () => {
      input.removeEventListener("input", onNativeInput);
      input.removeEventListener("change", onNativeInput);
    };
  });
  // Canvas/body/button keyboard during takeover: native listener so
  // synthetic keydown dispatched on the canvas (non-bubbling) and
  // real keys after clicking Select all (focus on the button) both
  // reach the page. Typing in the type box is handled by its diff.
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onKeyDown = (event) => {
      if (modeRef.current !== "takeover" || event.__bizTakeoverHandled) return;
      const target = event.target;
      if (target === typeInputRef.current) return;
      const tag = target?.tagName || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || target?.isContentEditable) return;
      const onCanvasOrBody = target === frameRef.current || target === document.body;
      const keys = ["Enter", "Tab", "Escape", "Backspace", "ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"];
      if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === "a") {
        event.__bizTakeoverHandled = true;
        event.preventDefault();
        sendControl("takeover_key", { key: event.metaKey ? "Meta+A" : "Control+A" });
      } else if (keys.includes(event.key) && (onCanvasOrBody || event.key === "Backspace")) {
        event.__bizTakeoverHandled = true;
        event.preventDefault();
        sendControl("takeover_key", { key: event.key });
      } else if (event.key?.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.__bizTakeoverHandled = true;
        event.preventDefault();
        sendControl("takeover_type", { text: event.key });
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [sendControl]);
  useEffect(() => {
    setLocalMode(null);
    controlOutboxRef.current = [];
  }, [streamId]);
  // Optimistic local mode must yield to the server's next state.
  // Keeping local "agent" after hand-back hid the re-approval card
  // (mode stayed agent while agentState became paused_approval),
  // and after Reject hid any later pause until timeout.
  const previousAgentStateRef = useRef(agentState);
  useEffect(() => {
    if (previousAgentStateRef.current !== agentState) {
      previousAgentStateRef.current = agentState;
      setLocalMode(null);
    }
  }, [agentState]);
  const handleStop = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    setLocalMode("stopping");
    sendControl("stop");
    try {
      await onStop?.();
    } catch {
      setStopping(false);
      setLocalMode(null);
    }
  }, [onStop, sendControl, stopping]);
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
    let hasFrame = false;
    let frameSeq = 0;
    let drawnSeq = 0;
    let pendingFrame = null;
    let decodingFrame = false;
    let lastFrameTimestamp = null;
    let lastWatchdogResetAt = 0;
    let stateRef = "connecting";
    let staleTimer = null;
    const setStateOnce = (next) => {
      if (stateRef === next) return;
      stateRef = next;
      setConnectionState(next);
    };
    console.info("[Biz Computer] Connecting live viewer.", { streamId, jobId, liveFrameUrl });
    const reportError = (reason) => {
      setConnectionError((current) => (current === reason ? current : reason));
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
      clearTimeout(staleTimer);
      staleTimer = null;
      // Short gap: poll silently, keep the last frame fully visible.
      frameTimeout = setTimeout(() => {
        if (active && !streamEnded) startPolling();
      }, LIVE_VIDEO_FRAME_TIMEOUT_MS);
      // Long gap: only now say reconnecting (in the status bar below
      // the frame, never as an overlay covering the browser).
      staleTimer = setTimeout(() => {
        if (!active || streamEnded) return;
        setStateOnce(hasFrame ? "reconnecting" : "failed");
        if (!hasFrame) reportError(getLiveVideoNoFrameError(streamId, jobId, liveFrameUrl));
        startPolling();
      }, LIVE_VIDEO_STALE_MS);
    };
    const drawFrame = async (image, { fromPolling = false } = {}) => {
      // Latest-frame-only decode queue: while one JPEG decodes, newer
      // frames replace the pending one instead of queueing behind it.
      // Drawing stale frames late is what made scrolling shake.
      pendingFrame = { image, fromPolling, seq: ++frameSeq };
      if (decodingFrame) return;
      decodingFrame = true;
      try {
        while (active && pendingFrame) {
          const current = pendingFrame;
          pendingFrame = null;
          let bitmap;
          try {
            bitmap = await createImageBitmap(current.image);
          } catch (error) {
            if (!hasFrame) setStateOnce("failed");
            reportError(error.message || "A live video frame could not be decoded.");
            startPolling();
            continue;
          }
          try {
            if (!active || current.seq < drawnSeq) continue;
            // Paint on the display refresh, never mid-composite.
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (!active || current.seq < drawnSeq) continue;
            const nextIndex = 1 - activeCanvasRef.current;
            const canvas = canvasRefs[nextIndex].current;
            const context = canvas?.getContext("2d", { alpha: false, desynchronized: true });
            if (canvas && context) {
              drawnSeq = current.seq;
              hasFrame = true;
              context.imageSmoothingEnabled = true;
              const rect = fitFrameRect(canvas.width, canvas.height, bitmap.width, bitmap.height);
              if (rect.x > 0 || rect.y > 0) {
                context.fillStyle = "#202124";
                context.fillRect(0, 0, canvas.width, canvas.height);
              }
              context.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height);
              const previous = canvasRefs[activeCanvasRef.current].current;
              canvas.style.opacity = "1";
              canvas.style.zIndex = "2";
              if (previous && previous !== canvas) {
                previous.style.opacity = "0";
                previous.style.zIndex = "1";
              }
              activeCanvasRef.current = nextIndex;
              setStateOnce("live");
              setConnectionError((currentError) => (currentError ? "" : currentError));
              lastReportedError = "";
              const now = Date.now();
              if (now - lastWatchdogResetAt > 500) {
                lastWatchdogResetAt = now;
                resetFrameTimeout();
              }
              if (!current.fromPolling) stopPolling();
            }
          } finally {
            bitmap.close();
          }
        }
      } finally {
        decodingFrame = false;
      }
    };
    const pollFrame = async () => {
      if (!active || pollInFlight || streamEnded) return;
      pollInFlight = true;
      try {
        const frame = await fetchBizBrowserFrame(streamId, api.computer.liveFrame, liveFrameUrl, jobId, guestToken, lastFrameTimestamp);
        if (frame) {
          if (frame['frameTimestamp']) lastFrameTimestamp = frame['frameTimestamp'];
          await drawFrame(frame, { fromPolling: true });
        }
      } catch (error) {
        if (active && !streamEnded && !hasFrame) {
          setStateOnce("failed");
          reportError(error.message || "The frame polling request failed.");
        }
      } finally {
        pollInFlight = false;
      }
    };
    const startPolling = () => {
      if (!active || pollTimer || streamEnded) return;
      void pollFrame();
      pollTimer = setInterval(() => void pollFrame(), LIVE_VIDEO_POLL_MS);
    };

    const connect = () => {
      if (!active) return;
      // Guest viewer auth rides a path-scoped cookie (never the URL):
      // the API checks it against the guest job that owns this stream.
      if (guestToken && typeof document !== "undefined") {
        document.cookie = `biz_guest_token=${encodeURIComponent(guestToken)}; Path=/api/computer/live; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`;
      }
      setStateOnce(hasFrame ? "live" : "connecting");
      try {
        socket = new WebSocket(getLiveVideoUrl(streamId, jobId));
      } catch (error) {
        setStateOnce(hasFrame ? "reconnecting" : "failed");
        reportError(error.message || "The live video WebSocket could not be opened.");
        startPolling();
        retryTimer = setTimeout(connect, 1_000);
        return;
      }
      socketRef.current = socket;
      socket.binaryType = "blob";
      socket.onopen = () => {
        const queued = controlOutboxRef.current.splice(0);
        for (const payload of queued) {
          try { socket.send(payload); } catch { /* reconnect will requeue new taps */ }
        }
      };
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
              clearTimeout(staleTimer);
              stopPolling();
              setStateOnce("ended");
              onStreamEnded?.();
            }
          } catch {
            if (!hasFrame) setStateOnce("failed");
            reportError("The live video server sent an unreadable status message.");
            startPolling();
          }
          return;
        }

        void drawFrame(event.data);
      };
      socket.onerror = () => {
        if (active) {
          clearFrameTimeout();
          setStateOnce(hasFrame ? "live" : "failed");
          if (!hasFrame) reportError("The live video WebSocket connection failed; checking the polling endpoint.");
          startPolling();
        }
      };
      socket.onclose = (event) => {
        if (!active || streamEnded) return;
        clearFrameTimeout();
        setStateOnce(hasFrame ? "live" : "connecting");
        if (!hasFrame) reportError(`The live video WebSocket closed (code ${event.code}${event.reason ? `: ${event.reason}` : ""}).`);
        startPolling();
        retryTimer = setTimeout(connect, 1_000);
      };
    };

    connect();
    return () => {
      active = false;
      pendingFrame = null;
      clearTimeout(retryTimer);
      clearTimeout(frameTimeout);
      clearTimeout(staleTimer);
      stopPolling();
      socket?.close();
    };
  }, [guestToken, jobId, liveFrameUrl, onStreamEnded, streamId, retryVersion]);

  // Screenshot underlay drawn into the same canvas: the viewer never
  // shows black/skeleton while the stream connects, and there is
  // still exactly one Chrome surface (no static img replacing live).
  useEffect(() => {
    if (!fallbackScreenshot || connectionState === "live") return undefined;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      const canvas = canvasRefs[activeCanvasRef.current].current;
      const context = canvas?.getContext("2d", { alpha: false, desynchronized: true });
      if (!canvas || !context) return;
      const rect = fitFrameRect(canvas.width, canvas.height, image.naturalWidth, image.naturalHeight);
      context.fillStyle = "#202124";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, rect.x, rect.y, rect.width, rect.height);
    };
    image.src = fallbackScreenshot;
    return () => { cancelled = true; };
  }, [fallbackScreenshot, connectionState]);

  const retryLive = useCallback(() => {
    setConnectionState("connecting");
    setRetryVersion((current) => current + 1);
  }, []);

  const isLive = connectionState === "live";
  // Nothing ever covers the browser frame: no caption pill, no dimmed
  // fallback overlay, no ended badge inside the frame. Status text
  // lives in one reserved-height bar BELOW the frame, so step changes
  // and reconnects cannot shake, dim, or hide the page being watched.
  const statusText = connectionState === "ended"
    ? "Live session ended"
    : connectionState === "failed"
      ? (connectionError || "Live video unavailable.")
      : connectionState === "reconnecting"
        ? "Reconnecting to the live view…"
        : currentAction || (steps?.length > 0 ? steps[steps.length - 1] : "");
  const statusBar = h(
    "div",
    { className: "biz-live-status flex h-8 items-center gap-2 border-t border-border/70 px-3" },
    h("p", {
      className: "min-w-0 flex-1 truncate text-[11px] font-medium leading-4 text-muted-foreground",
      role: "status",
    }, statusText || "\u00a0"),
    connectionState === "failed" && streamId && h("button", {
      type: "button",
      onClick: retryLive,
      className: "shrink-0 rounded-md border border-border px-2.5 py-1 text-[11px] font-medium",
    }, "Retry Live"),
  );

  return h(
    "section",
    { ref: shellRef, "aria-label": "Biz Computer Live Video", className: `biz-browser-shell mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80 ${expanded ? "biz-browser-shell--expanded" : ""}` },
    h("div", { className: "bg-[#202124] px-2.5 pt-2" },
      h("div", { className: "flex h-8 items-end gap-2 overflow-hidden" },
        h("div", { className: "flex min-w-0 max-w-[70%] items-center gap-2 rounded-t-lg bg-[#35363a] px-3 py-1.5 text-[11px] text-white" },
          h("span", { className: "h-2 w-2 shrink-0 rounded-full bg-primary" }),
          h("span", { className: "truncate" }, currentTitle || (() => { try { return new URL(currentUrl).hostname } catch { return "Biz Computer" } })()),
          h("span", { className: "shrink-0 text-white/60" }, "×"),
        ),
        mode === "takeover" && h("span", {
          className: "ml-auto shrink-0 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white",
          role: "status",
        }, "You have control"),
        h("span", { className: `${mode === "takeover" ? "" : "ml-auto "}shrink-0 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-primary` },
          isLive ? "LIVE 🔴" : connectionState === "ended" ? "Ended" : "Connecting"),
        h(ExpandBrowserButton, { expanded, onToggle: toggleExpanded }),
      ),
      h("div", { className: "flex h-9 items-center gap-2 overflow-hidden bg-[#35363a] px-2.5" },
        h("span", { className: "text-white/60 text-xs" }, "‹ › ⟳"),
        h("div", { className: "min-w-0 flex-1 truncate rounded-full bg-[#202124] px-3 py-1 text-[11px] text-white/90" },
          currentUrl ? `🔒 ${currentUrl}` : "Biz is opening your page…"),
      ),
    ),
    h(
      "div",
      {
        ref: frameRef,
        tabIndex: mode === "takeover" ? 0 : -1,
        role: "img",
        "aria-label": mode === "takeover"
          ? "You have control of Biz Computer — tap to click, swipe or scroll to scroll, type to type"
          : "Biz Computer live video",
        className: `biz-live-frame biz-live-frame--browser bg-[#202124] outline-none ${mode === "takeover" ? "cursor-pointer touch-none" : ""}`,
        onDoubleClick: mode === "takeover" ? undefined : () => void toggleExpanded(),
        onWheel: mode === "takeover" ? (event) => {
          event.preventDefault();
          const point = mapContainClick(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect()) || { x: 0.5, y: 0.5 };
          queueTakeoverScroll(event.deltaX, event.deltaY, point);
        } : undefined,
        // Keyboard handled by the native document listener above so
        // synthetic/non-bubbling keydown on the canvas also lands.
        onPointerDown: mode === "takeover" ? (event) => {
          event.currentTarget.focus?.();
          const point = mapContainClick(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
          pointerRef.current = point
            ? { start: point, clientX: event.clientX, clientY: event.clientY, moved: false, touch: event.pointerType === "touch" }
            : null;
        } : undefined,
        onPointerMove: mode === "takeover" ? (event) => {
          const pointer = pointerRef.current;
          if (!pointer) return;
          const dx = event.clientX - pointer.clientX;
          const dy = event.clientY - pointer.clientY;
          if (Math.abs(dx) + Math.abs(dy) > 8) pointer.moved = true;
          // Touch swipe scrolls the page under the finger, like Muse.
          if (pointer.touch && pointer.moved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
            queueTakeoverScroll(-dx * 2, -dy * 2, pointer.start);
            pointer.clientX = event.clientX;
            pointer.clientY = event.clientY;
          }
        } : undefined,
        onPointerUp: mode === "takeover" ? (event) => {
          const pointer = pointerRef.current;
          pointerRef.current = null;
          if (!pointer) return;
          const point = mapContainClick(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
          if (!point) return;
          if (!pointer.moved) sendControl("takeover_click", point);
          else if (!pointer.touch) {
            sendControl("takeover_drag", {
              fromX: pointer.start.x, fromY: pointer.start.y, toX: point.x, toY: point.y,
            });
          }
        } : undefined,
        onPointerCancel: () => { pointerRef.current = null; },
      },
      [0, 1].map((index) => h("canvas", {
        key: index,
        ref: canvasRefs[index],
        width: LIVE_VIDEO_CANVAS_WIDTH,
        height: LIVE_VIDEO_CANVAS_HEIGHT,
        "aria-hidden": true,
        className: "biz-live-canvas absolute inset-0 block h-full w-full object-contain",
        style: { opacity: index === 0 ? 1 : 0, zIndex: index === 0 ? 2 : 1 },
      }))),

    statusBar,
    (agentState || onStop) && connectionState !== "ended" && h(
      "div",
      { className: "biz-browser-controls space-y-2 px-3 py-2" },
      mode === "paused_approval" && pendingAction && (() => {
        const fields = approvalFormFields(pendingAction);
        const dirty = formEditsDirty(fields, formEdits);
        const valueOf = (field) => (field.key in formEdits ? formEdits[field.key] : String(field.value ?? ""));
        const setValue = (field, value) =>
          setFormEdits((current) => ({ ...current, [field.key]: value }));
        const inputClass = "min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-[12px] text-foreground disabled:opacity-60";
        return h(
        "div",
        { className: "rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px]" },
        h("p", null, `Biz paused: approval needed to ${pendingAction.action} "${pendingAction.label}".`),
        fields.length > 0 && h(
          "div",
          { className: "mt-2 max-h-64 overflow-y-auto rounded-md bg-background/60 px-2 py-1.5" },
          h("p", { className: "font-semibold" }, "Exact values to submit:"),
          h("p", { className: "mt-0.5 text-muted-foreground" },
            "Edit any value here, then Apply edits — Biz updates the page and asks again with the new exact values. Or Take over below to edit on the page itself."),
          h("div", { className: "mt-1.5 space-y-1.5" },
            fields.map((field) => {
              const label = h("span", { className: "w-28 shrink-0 break-words pt-1.5 font-medium" }, `${field.label}:`);
              if (!field.editable) {
                return h("div", { key: field.key, className: "flex items-start gap-2" },
                  label,
                  h("span", { className: "min-w-0 flex-1 break-words pt-1.5" }, String(field.value ?? "")));
              }
              if (field.kind === "checkbox" && field.options?.length) {
                const chosen = valueOf(field).split(",").map((part) => part.trim()).filter(Boolean);
                return h("div", { key: field.key, className: "flex items-start gap-2" },
                  label,
                  h("div", { className: "flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1 pt-1" },
                    field.options.map((option) => h("label", {
                      key: option.value,
                      className: "flex items-center gap-1.5",
                    },
                      h("input", {
                        type: "checkbox",
                        checked: chosen.includes(option.value) || chosen.includes(option.label),
                        "aria-label": `Edit ${field.label}: ${option.label}`,
                        onChange: (event) => {
                          const next = event.target.checked
                            ? [...chosen.filter((item) => item !== option.label), option.value]
                            : chosen.filter((item) => item !== option.value && item !== option.label);
                          setValue(field, next.join(", "));
                        },
                      }),
                      option.label))));
              }
              if ((field.kind === "select" || field.kind === "radio") && field.options?.length) {
                const current = field.options.find((option) =>
                  option.value === valueOf(field) || option.label === valueOf(field));
                return h("div", { key: field.key, className: "flex items-start gap-2" },
                  label,
                  h("select", {
                    ref: bindEditField(field),
                    value: current ? current.value : valueOf(field),
                    "aria-label": `Edit ${field.label}`,
                    className: inputClass,
                    onChange: (event) => setValue(field, event.target.value),
                  },
                    !current && h("option", { value: valueOf(field) }, valueOf(field) || "—"),
                    field.options.map((option) =>
                      h("option", { key: option.value, value: option.value }, option.label))));
              }
              if (field.kind === "textarea" || String(field.value ?? "").length > 80) {
                return h("div", { key: field.key, className: "flex items-start gap-2" },
                  label,
                  h("textarea", {
                    ref: bindEditField(field),
                    value: valueOf(field),
                    rows: 2,
                    "aria-label": `Edit ${field.label}`,
                    className: inputClass,
                    onChange: (event) => setValue(field, event.target.value),
                  }));
              }
              return h("div", { key: field.key, className: "flex items-start gap-2" },
                label,
                h("input", {
                  ref: bindEditField(field),
                  type: ["email", "tel", "date", "number", "url", "search", "time"].includes(field.kind)
                    ? field.kind : "text",
                  value: valueOf(field),
                  "aria-label": `Edit ${field.label}`,
                  className: inputClass,
                  onChange: (event) => setValue(field, event.target.value),
                }));
            })),
        ),
        dirty && h("p", { className: "mt-2 font-medium", role: "status" },
          applyingEdits
            ? "Applying your edits to the page… Biz will ask again with the new exact values."
            : "You changed a value — Apply edits first. Approve unlocks when Biz asks again with the new exact values."),
        h("div", { className: "mt-2 flex flex-wrap gap-2" },
          dirty && h("button", {
            type: "button",
            disabled: applyingEdits,
            className: "min-h-[40px] rounded-md bg-amber-500 px-4 py-2 font-semibold text-white disabled:opacity-60",
            onClick: () => {
              setApplyingEdits(true);
              sendControl("edit_form_values", {
                values: changedFormEdits(fields, formEdits),
                payloadHash: pendingAction.payloadHash,
              });
            },
          }, applyingEdits ? "Applying edits…" : "Apply edits"),
          h("button", {
            type: "button",
            disabled: dirty || applyingEdits,
            className: "min-h-[40px] rounded-md bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-50",
            onClick: () => {
              sendControl("approve", { payloadHash: pendingAction.payloadHash });
              setLocalMode("agent");
            },
          }, "Approve"),
          h("button", {
            type: "button",
            className: "min-h-[40px] rounded-md border border-border px-4 py-2",
            onClick: () => {
              sendControl("reject", { payloadHash: pendingAction.payloadHash });
              setLocalMode("agent");
            },
          }, "Reject"),
        ),
        );
      })(),
      h("div", { className: "flex flex-wrap items-center gap-2" },
        mode !== "takeover"
          ? h("button", {
              type: "button",
              className: "min-h-[40px] rounded-md bg-primary px-4 py-2 text-[12px] font-semibold text-primary-foreground",
              onClick: () => {
                sendControl("takeover");
                setLocalMode("takeover");
                requestAnimationFrame(() => frameRef.current?.focus?.());
              },
            }, "✋ Take over")
          : h("button", {
              type: "button",
              className: "min-h-[40px] rounded-md bg-emerald-600 px-4 py-2 text-[12px] font-semibold text-white",
              onClick: () => { sendControl("handback"); setLocalMode("agent"); },
            }, "▶ Hand back to Biz"),
        h("button", {
          type: "button",
          disabled: stopping || mode === "stopped",
          className: "rounded-md border border-destructive/50 px-3 py-1.5 text-[11px] font-medium text-destructive disabled:opacity-50",
          onClick: () => { void handleStop(); },
        }, stopping ? "Stopping…" : mode === "stopped" ? "Stopped" : "Stop"),
      ),
      h("p", { className: "h-4 truncate text-[11px] leading-4 text-muted-foreground", role: "status" },
        mode === "takeover"
          ? "🟢 You have control — Biz is paused. Tap to click, swipe/scroll to scroll, type below."
          : "\u00a0"),
      mode === "takeover" && h("div", { className: "flex flex-wrap gap-1.5", "aria-label": "Keyboard keys" },
        [["Control+A", "Select all"], ["Enter", "Enter ⏎"], ["Tab", "Tab"], ["Backspace", "⌫"], ["ArrowUp", "↑"], ["ArrowDown", "↓"], ["PageUp", "PgUp"], ["PageDown", "PgDn"], ["Escape", "Esc"]].map(([key, label]) =>
          h("button", {
            key,
            type: "button",
            className: "min-h-[36px] rounded-md border border-border px-3 py-1.5 text-[11px] font-medium",
            onClick: () => sendControl("takeover_key", { key }),
          }, label))),
      h("div", { className: "flex gap-2" },
        h("input", {
          ref: typeInputRef,
          value: redirectText,
          onChange: (event) => {
            const next = event.target.value;
            // Native input listener normally already sent this diff;
            // ref dedupe makes this fallback a no-op then.
            sendTakeoverTextDiff(next);
            setRedirectText(next);
          },
          placeholder: mode === "takeover" ? "Type into the page…" : "Redirect Biz… e.g. open the pricing page instead",
          "aria-label": mode === "takeover" ? "Type into the page" : "Redirect Biz",
          className: "min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px]",
          onKeyDown: (event) => {
            if (event.key !== "Enter") return;
            if (mode === "takeover") {
              sendControl("takeover_key", { key: "Enter" });
              clearTypeBox();
              return;
            }
            if (!redirectText.trim()) return;
            sendControl("redirect", { text: redirectText.trim() });
            clearTypeBox();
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
            if (mode === "takeover") {
              sendControl("takeover_key", { key: "Enter" });
              clearTypeBox();
              return;
            }
            if (!redirectText.trim()) return;
            sendControl("redirect", { text: redirectText.trim() });
            clearTypeBox();
            if (mode !== "takeover") setLocalMode("agent");
          },
        }, mode === "takeover" ? "Enter ⏎" : "Redirect"),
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
  currentTitle = "",
  guestToken = null,
  onStop = null,
}) {
  const { shellRef, expanded, toggleExpanded } = useExpandableBrowser();
  if (streamId && streamOpen && jobId) {
    return h(LiveVideo, {
      streamId, jobId, liveFrameUrl, steps, onStreamEnded,
      agentState, pendingAction, currentAction, currentUrl, currentTitle, guestToken, fallbackScreenshot, onStop,
    });
  }
  const fallbackError = connectionError || (streamId && streamOpen && !jobId
    ? "Missing jobId; the live viewer cannot be authenticated to this chat job."
    : null);
  if (!fallbackScreenshot && !fallbackError) return null;

  return h(
    "section",
    { ref: shellRef, "aria-label": "Biz Computer screenshot", className: `biz-browser-shell mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80 ${expanded ? "biz-browser-shell--expanded" : ""}` },
    h("div", { className: "flex items-center gap-2 bg-[#35363a] px-3 py-1.5 text-[11px] text-white/90" },
      h("span", { className: "min-w-0 flex-1 truncate" }, currentUrl ? `🔒 ${currentUrl}` : "Biz Computer"),
      fallbackScreenshot && h(ExpandBrowserButton, { expanded, onToggle: toggleExpanded }),
      onStop && h("button", {
        type: "button",
        className: "shrink-0 rounded-md border border-destructive/50 px-2.5 py-1 text-[11px] font-medium text-destructive",
        onClick: () => { void onStop(); },
      }, "Stop")),
    fallbackScreenshot && h("div", { className: "biz-live-frame biz-live-frame--browser bg-[#202124]" },
      h("img", {
        src: fallbackScreenshot,
        alt: "Screenshot of Biz Computer",
        decoding: "async",
        draggable: false,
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
