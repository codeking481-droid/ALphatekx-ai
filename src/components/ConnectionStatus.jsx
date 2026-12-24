import React, { useEffect, useRef, useState } from "react";

// Smooth, honest connection state: offline never looks like a crash,
// and coming back online confirms Biz reconnected. Drafts and jobs
// are kept either way.
export default function ConnectionStatus() {
  const [state, setState] = useState(() =>
    typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online",
  );
  const timerRef = useRef(null);

  useEffect(() => {
    const goOffline = () => {
      window.clearTimeout(timerRef.current);
      setState("offline");
    };
    const goOnline = () => {
      setState("back");
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setState("online"), 3500);
    };
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
      window.clearTimeout(timerRef.current);
    };
  }, []);

  if (state === "online") return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[max(5.5rem,env(safe-area-inset-bottom))] z-[80] flex justify-center px-4"
    >
      <p className="rounded-full border border-border bg-white/95 px-4 py-2 text-center text-[12.5px] font-medium text-foreground shadow-[0_12px_32px_rgb(0_0_0/0.14)] backdrop-blur">
        {state === "offline"
          ? "You're offline — Biz kept your place and your draft. It will reconnect by itself."
          : "Back online — Biz reconnected. Powered by Alphatekx."}
      </p>
    </div>
  );
}
