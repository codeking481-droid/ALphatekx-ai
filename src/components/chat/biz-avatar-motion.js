// Whether Biz's animated avatar may play. The robot typing loop is pure
// decoration, so it must never fight the user: reduced-motion, data-saver,
// and very slow connections all get the still poster instead of video bytes.
export function shouldAnimateBizAvatar({
  reducedMotion = false,
  saveData = false,
  effectiveType = "",
} = {}) {
  if (reducedMotion) return false;
  if (saveData) return false;
  if (effectiveType === "slow-2g" || effectiveType === "2g") return false;
  return true;
}

export function bizAvatarMotionPreference() {
  if (typeof window === "undefined") return false;
  const connection =
    typeof navigator !== "undefined"
      ? /** @type {any} */ (navigator).connection
      : undefined;
  return shouldAnimateBizAvatar({
    reducedMotion:
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    saveData: Boolean(connection?.saveData),
    effectiveType: connection?.effectiveType || "",
  });
}
