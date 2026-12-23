import React, { useEffect, useState } from "react";
import { bizAvatarMotionPreference } from "./biz-avatar-motion";

const VERSION = "hero-video-v1";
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
 * Biz — one character: cream robot, sage cap, holding its phone.
 * Hero (home centre) plays the owner-uploaded animated loop; avatar and
 * favicon stay still. Reduced-motion / data-saver / slow-link users get
 * the poster still instead of video bytes. Fixed square box, no shift.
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
        {variant === "hero" && motion ? (
          <video
            className="biz-character__layer biz-character__video is-current"
            poster={`/images/biz-hero-poster.webp?${VERSION}`}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            width="480"
            height="480"
            aria-hidden="true"
            tabIndex={-1}
          >
            <source src={`/images/biz-hero-loop.webm?${VERSION}`} type="video/webm" />
            <source src={`/images/biz-hero-loop.mp4?${VERSION}`} type="video/mp4" />
          </video>
        ) : (
          <img
            src={variant === "hero" ? `/images/biz-hero-poster.webp?${VERSION}` : `/images/biz-character.webp?${VERSION}`}
            alt=""
            width="768"
            height="768"
            draggable="false"
            className="biz-character__layer is-current"
          />
        )}
        <span className="biz-character__phone-glow" aria-hidden="true" />
        <span className="biz-character__thought" aria-hidden="true"><i /><i /><i /></span>
        <span className="biz-character__spark biz-character__spark--one" />
        <span className="biz-character__spark biz-character__spark--two" />
      </span>
    </span>
  );
}
