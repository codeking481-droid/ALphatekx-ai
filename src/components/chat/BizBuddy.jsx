import React from "react";
import "./BizBuddy.css";

const h = React.createElement;

const STATUS_LABELS = {
  idle: "Biz is here",
  typing: "You're typing",
  thinking: "Biz is thinking",
  responding: "Biz is responding",
  working: "Biz is working",
  done: "Done",
};

export default function BizBuddy({ state = "idle", avatarOnly = false }) {
  if (!state) return null;
  const label = STATUS_LABELS[state] || STATUS_LABELS.idle;

  return h(
    "div",
    {
      className: `biz-buddy-row${avatarOnly ? " biz-buddy-row--avatar-only" : ""}`,
      "aria-label": label,
      role: avatarOnly ? "img" : "status",
      "aria-live": avatarOnly ? undefined : "polite",
      "aria-atomic": avatarOnly ? undefined : "true",
    },
    h(
      "svg",
      {
        className: "biz-buddy",
        viewBox: "0 0 64 64",
        "aria-hidden": "true",
        focusable: "false",
        "data-state": state,
      },
      h("ellipse", { cx: "32", cy: "57", rx: "22", ry: "3.5", fill: "#101c18", opacity: ".16" }),
      h("path", {
        d: "M14 43c0-4 3-7 7-7h22c4 0 7 3 7 7v5H14z",
        fill: "#087f5b",
      }),
      h("path", {
        d: "M18 45c-3-1-5-3-6-6m34 6c3-1 5-3 6-6",
        fill: "none",
        stroke: "#10b981",
        strokeWidth: "4",
        strokeLinecap: "round",
        className: "biz-buddy__arms",
      }),
      h("path", {
        d: "M16 25c-3-2-3-7 1-9 3-1 6 1 6 4m25 5c3-2 3-7-1-9-3-1-6 1-6 4",
        fill: "#10b981",
      }),
      h("circle", { cx: "32", cy: "27", r: "18", fill: "#10b981" }),
      h("path", { d: "M20 17c3-5 8-8 14-8", fill: "none", stroke: "#6ee7b7", strokeWidth: "3", strokeLinecap: "round", opacity: ".8" }),
      h("circle", { cx: "26", cy: "27", r: "2.1", fill: "#12352a", className: "biz-buddy__eye" }),
      h("circle", { cx: "38", cy: "27", r: "2.1", fill: "#12352a", className: "biz-buddy__eye" }),
      state === "done"
        ? h("path", {
            d: "M27 33c2 3 8 3 10 0",
            fill: "none",
            stroke: "#12352a",
            strokeWidth: "2",
            strokeLinecap: "round",
          })
        : h("path", {
            d: "M29 33h6",
            fill: "none",
            stroke: "#12352a",
            strokeWidth: "2",
            strokeLinecap: "round",
            className: "biz-buddy__mouth",
          }),
      h("rect", {
        x: "20",
        y: "39",
        width: "24",
        height: "15",
        rx: "3",
        fill: "#20332d",
        stroke: "#40574e",
        strokeWidth: "1.5",
        className: "biz-buddy__laptop-screen",
      }),
      h("path", { d: "M17 55h30l4 3H13z", fill: "#364b43" }),
      h("path", {
        d: "M28 46h8m-8 3h5",
        fill: "none",
        stroke: "#34d399",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        className: "biz-buddy__code",
      }),
    ),
    !avatarOnly && h(
      "span",
      { className: "biz-buddy-label" },
      label,
      (state === "thinking" || state === "responding") && h(
        "span",
        { className: "biz-buddy-dots", "aria-hidden": "true" },
        h("i"),
        h("i"),
        h("i"),
      ),
    ),
  );
}
