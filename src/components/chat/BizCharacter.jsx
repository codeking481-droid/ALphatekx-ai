import React, { useEffect, useState } from "react";
import { bizAvatarMotionPreference } from "./biz-avatar-motion";

const VERSION = "char3-v1";
const IMAGES = {
  idle: `/images/biz-character.webp?${VERSION}`,
  thinking: `/images/biz-thinking.webp?${VERSION}`,
  typing: `/images/biz-character.webp?${VERSION}`,
  working: `/images/biz-thinking.webp?${VERSION}`,
  success: `/images/biz-done.webp?${VERSION}`,
  done: `/images/biz-done.webp?${VERSION}`,
  loading: `/images/biz-sleepy.webp?${VERSION}`,
  happy: `/images/biz-happy.webp?${VERSION}`,
};

export function normalizeBizCharacterState(state, active) {
  if (state && IMAGES[state]) return state;
  return active ? "typing" : "idle";
}

/**
 * Biz character 3 — mint spirit, leaf cap and phone glow.
 * One fixed square box for every state: images crossfade in place, so
 * idle/thinking/typing/success never shift layout. Motion is CSS-only
 * (breathing, blink, cap bounce, phone glow) and stops completely for
 * reduced-motion / data-saver / slow-link users.
 */
export default function BizCharacter({
  state,
  active = false,
  variant = "avatar",
  className = "",
  label,
}) {
  const resolved = normalizeBizCharacterState(state, active);
  const [motion, setMotion] = useState(true);

  useEffect(() => {
    const update = () => setMotion(bizAvatarMotionPreference());
    update();
    const media = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    media?.addEventListener?.("change", update);
    const connection = typeof navigator !== "undefined" ? navigator.connection : undefined;
    connection?.addEventListener?.("change", update);
    return () => {
      media?.removeEventListener?.("change", update);
      connection?.removeEventListener?.("change", update);
    };
  }, []);

  const showPhone = variant === "hero" || ["typing", "working", "success", "done"].includes(resolved);

  return (
    <span
      className={`biz-character biz-character--${variant} biz-character--${resolved}${motion ? "" : " biz-character--still"} ${className}`.trim()}
      data-biz-character-state={resolved}
      data-biz-avatar-state={resolved === "idle" ? "idle" : resolved}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : "true"}
    >
      <span className="biz-character__stage">
        {Object.entries(IMAGES).map(([name, src]) => (
          <img
            key={name}
            src={src}
            alt=""
            width="512"
            height="512"
            draggable="false"
            className={`biz-character__layer${name === resolved ? " is-current" : ""}`}
          />
        ))}
        <img
          src={`/images/biz-cap.webp?${VERSION}`}
          alt=""
          width="420"
          height="190"
          draggable="false"
          className="biz-character__cap"
        />
        <span className="biz-character__eyelid biz-character__eyelid--left" />
        <span className="biz-character__eyelid biz-character__eyelid--right" />
        {showPhone && (
          <span className="biz-character__phone" aria-hidden="true">
            <i /><i /><i />
          </span>
        )}
        <span className="biz-character__spark biz-character__spark--one" />
        <span className="biz-character__spark biz-character__spark--two" />
      </span>
    </span>
  );
}
