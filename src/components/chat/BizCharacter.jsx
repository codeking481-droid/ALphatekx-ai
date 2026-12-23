import React, { useEffect, useState } from "react";
import { bizAvatarMotionPreference } from "./biz-avatar-motion";

const VERSION = "single-pose-v1";
const STATES = new Set([
  "idle",
  "thinking",
  "typing",
  "working",
  "success",
  "done",
  "loading",
  "happy",
]);

export function normalizeBizCharacterState(state, active) {
  if (state && STATES.has(state)) return state;
  return active ? "typing" : "idle";
}

/**
 * Biz — one character, one pose: cream robot, sage cap, holding its phone.
 * Every state uses that exact uploaded bottom-left pose; CSS motion alone
 * distinguishes idle, thinking, typing/working, success and loading.
 * The fixed square box prevents layout shift, and motion stops completely
 * for reduced-motion / data-saver / slow-link users.
 */
export default function BizCharacter({
  state = undefined,
  active = false,
  variant = "avatar",
  className = "",
  label = undefined,
}) {
  const resolved = normalizeBizCharacterState(state, active);
  const [motion, setMotion] = useState(true);

  useEffect(() => {
    const update = () => setMotion(bizAvatarMotionPreference());
    update();
    const media = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    media?.addEventListener?.("change", update);
    const connection = typeof navigator !== "undefined" ? /** @type {any} */ (navigator).connection : undefined;
    connection?.addEventListener?.("change", update);
    return () => {
      media?.removeEventListener?.("change", update);
      connection?.removeEventListener?.("change", update);
    };
  }, []);

  return (
    <span
      className={`biz-character biz-character--${variant} biz-character--${resolved}${motion ? "" : " biz-character--still"} ${className}`.trim()}
      data-biz-character-state={resolved}
      data-biz-avatar-state={resolved}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : "true"}
    >
      <span className="biz-character__stage">
        <img
          src={`/images/biz-character.webp?${VERSION}`}
          alt=""
          width="768"
          height="768"
          draggable="false"
          className="biz-character__layer is-current"
        />
        <span className="biz-character__phone-glow" aria-hidden="true" />
        <span className="biz-character__thought" aria-hidden="true"><i /><i /><i /></span>
        <span className="biz-character__spark biz-character__spark--one" />
        <span className="biz-character__spark biz-character__spark--two" />
      </span>
    </span>
  );
}
