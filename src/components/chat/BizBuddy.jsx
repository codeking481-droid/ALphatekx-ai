import React from "react";
import "./BizBuddy.css";

const STATUS_LABELS = {
  idle: "Biz is ready",
  typing: "You're typing",
  thinking: "Biz is thinking...",
  responding: "Biz is responding...",
  working: "Biz is working...",
  done: "Biz is done",
};
const VISIBLE_STATUS_STATES = new Set(["thinking", "responding", "working"]);

export default function BizBuddy({ state = "idle", size = "compact", showBrandPill = false }) {
  if (!state) return null;
  const label = STATUS_LABELS[state] || STATUS_LABELS.idle;
  const hero = size === "hero";
  const isTyping = ["responding", "working"].includes(state);
  const isThinking = state === "thinking";

  return (
    <div
      className={`biz-buddy-wrap${hero ? " biz-buddy-wrap--hero" : ""}`}
      role="status"
      aria-label={label}
      aria-live="polite"
      aria-atomic="true"
    >
      <span
        className={`biz-buddy-avatar-frame${hero ? " biz-buddy-avatar-frame--hero" : ""}${isTyping ? " is-typing" : ""}${isThinking ? " is-thinking" : ""}`}
        data-state={state}
      >
        <span className="biz-buddy-character" aria-hidden="true">
          <img className="biz-buddy-avatar" src="/images/biz-avatar.png" alt="" />
          <span className="biz-buddy-eyelids">
            <i />
            <i />
          </span>
        </span>
        {isTyping && (
          <span className="biz-buddy-wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
        )}
      </span>
      {isThinking && (
        <span className="biz-buddy-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      {showBrandPill && <span className="biz-buddy-pill" aria-hidden="true">Biz</span>}
      {VISIBLE_STATUS_STATES.has(state) && <span className="biz-buddy-caption" aria-hidden="true">{label}</span>}
      <span className="sr-only">{label}</span>
    </div>
  );
}
