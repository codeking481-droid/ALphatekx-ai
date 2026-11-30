import React from "react";
import "./BizBuddy.css";

const h = React.createElement;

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

  return h(
    "div",
    {
      className: `biz-buddy-wrap${hero ? " biz-buddy-wrap--hero" : ""}`,
      role: "status",
      "aria-label": label,
      "aria-live": "polite",
      "aria-atomic": "true",
    },
    h(
      "svg",
      {
        className: `biz-buddy${hero ? " biz-buddy--hero" : " biz-buddy--compact"}`,
        viewBox: "0 0 64 64",
        "aria-hidden": "true",
        focusable: "false",
        "data-state": state,
      },
      h("ellipse", { cx: "32", cy: "60", rx: "19", ry: "2.5", fill: "#101c18", opacity: ".1" }),
      h("path", {
        d: "M32 5C18.7 5 9 15 9 28v21c0 3.2 3.6 5 6.3 3.1l4.4-3 5.2 3.4c2.1 1.4 4.8 1.1 6.5-.6l.6-.6.7.6c1.7 1.7 4.4 2 6.5.6l5.2-3.4 4.4 3c2.7 1.9 6.3.1 6.3-3.1V28C55 15 45.3 5 32 5z",
        fill: "#10b981",
        className: "biz-buddy__body",
      }),
      h("path", {
        d: "M12 38C5 37 2 41 3 46c1 5 6 6 13 3m32-11c7-1 10 3 9 8-1 5-6 6-13 3",
        fill: "none",
        stroke: "#065f46",
        strokeWidth: "5",
        strokeLinecap: "round",
        className: "biz-buddy__hands",
      }),
      h("path", { d: "M20 17c3-4 7-6 12-6", fill: "none", stroke: "#6ee7b7", strokeWidth: "3", strokeLinecap: "round", opacity: ".75" }),
      h("circle", { cx: "24", cy: "28", r: "3.3", fill: "#12352a", className: "biz-buddy__eye" }),
      h("circle", { cx: "40", cy: "28", r: "3.3", fill: "#12352a", className: "biz-buddy__eye" }),
      h("circle", { cx: "18", cy: "34", r: "2", fill: "#6ee7b7", opacity: ".8" }),
      h("circle", { cx: "46", cy: "34", r: "2", fill: "#6ee7b7", opacity: ".8" }),
      state === "done"
        ? h("path", {
            d: "M25 37c3.5 5 10.5 5 14 0",
            fill: "none",
            stroke: "#12352a",
            strokeWidth: "2.8",
            strokeLinecap: "round",
            className: "biz-buddy__smile",
          })
        : h("path", {
            d: "M28 37c2.5 1.5 5.5 1.5 8 0",
            fill: "none",
            stroke: "#12352a",
            strokeWidth: "2.5",
            strokeLinecap: "round",
            className: "biz-buddy__mouth",
          }),
    ),
    state === "thinking" && h(
      "span",
      { className: "biz-buddy-dots", "aria-hidden": "true" },
      h("i"),
      h("i"),
      h("i"),
    ),
    showBrandPill && h("span", { className: "biz-buddy-pill", "aria-hidden": "true" }, "Biz"),
    VISIBLE_STATUS_STATES.has(state) && h("span", { className: "biz-buddy-caption", "aria-hidden": "true" }, label),
    h("span", { className: "sr-only" }, label),
  );
}
