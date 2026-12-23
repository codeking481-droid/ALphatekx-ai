// Scroll-stability foundation for chat + Biz live Chrome.
//
// Owner bug: while Biz was browsing, scrolling up to watch made the
// chat shake. Root cause: every progress poll (250ms during browsing)
// re-ran a smooth scroll-to-bottom, fighting the user's finger, and
// the live canvas changed height as frames arrived.
//
// Rule: auto-follow ONLY while the user is pinned to the bottom.
// The moment they scroll up, their position is theirs — new progress,
// frames, and replies must never yank it. A "Jump to live" affordance
// appears instead, and tapping it (or scrolling back to the bottom,
// or sending a new message) re-pins.

export const NEAR_BOTTOM_PX = 96;

export function distanceFromBottom({ scrollTop, scrollHeight, clientHeight }) {
  return Math.max(0, scrollHeight - scrollTop - clientHeight);
}

export function isNearBottom(metrics, threshold = NEAR_BOTTOM_PX) {
  return distanceFromBottom(metrics) <= threshold;
}

/**
 * Next pinned state after a scroll event.
 * - Near the bottom always re-pins (user returned, or follow landed).
 * - Moving up away from the bottom unpins immediately.
 * - Content growing below (scrollTop unchanged, distance grows) keeps
 *   the previous state: pinned stays pinned so follow can catch up,
 *   unpinned stays unpinned so the user is never yanked.
 */
export function nextPinnedState({ pinned, metrics, lastScrollTop }) {
  // Moving up unpins immediately, even within the near-bottom band:
  // a short scroll-up to read must never be yanked back (EX-10).
  if (metrics.scrollTop < lastScrollTop - 1) return false;
  if (isNearBottom(metrics)) return true;
  return pinned;
}

/** Show the jump affordance only when unpinned and there is somewhere to jump to. */
export function shouldShowJump({ pinned, metrics }) {
  return !pinned && distanceFromBottom(metrics) > 2;
}

/**
 * Wheel/touch intent to scroll up (toward older messages / the live
 * view above). Used to cancel an in-flight programmatic scroll before
 * it fights the gesture.
 */
export function isScrollUpGesture({ deltaY = 0, touchDeltaY = 0 } = {}) {
  return deltaY < 0 || touchDeltaY > 8;
}

/**
 * Touch scroll-up detection with a moving anchor. The anchor is the
 * finger Y where the current direction started: a slow drag still
 * accumulates past the threshold, but once scroll-up fires (or the
 * finger reverses toward the bottom) the anchor resets to the
 * current Y. Without this, measuring from touch-start meant every
 * later touchmove in the same gesture re-fired scroll-up — unpinning
 * again even while the user dragged back to the bottom (EX-10).
 */
export function touchScrollUp({ anchorY, currentY }) {
  if (anchorY === null || anchorY === undefined) {
    return { scrollUp: false, anchorY: currentY };
  }
  const deltaY = currentY - anchorY;
  if (deltaY > 8) return { scrollUp: true, anchorY: currentY };
  if (deltaY < 0) return { scrollUp: false, anchorY: currentY };
  return { scrollUp: false, anchorY };
}
