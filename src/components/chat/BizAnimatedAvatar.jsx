import React from "react";
import BizCharacter from "./BizCharacter";

// Compatibility wrapper: every existing Biz presence surface now renders
// the single Biz pose in the same fixed box, with state-driven CSS motion.
export default function BizAnimatedAvatar({ variant = "typing", className = "", active = false, state = undefined }) {
  return (
    <BizCharacter
      variant={variant === "hero" ? "hero" : "avatar"}
      active={active}
      state={state}
      className={className}
    />
  );
}
