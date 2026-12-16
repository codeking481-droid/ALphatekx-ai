// Notification budget / dispatcher guard (pure decision function).
// Classes: interrupt (approval/failure needing owner), digest (reports),
// silent (stored only). Guard enforces per-day caps, quiet hours, and a
// dedupe window so proactive features cannot spam the owner. Callers pass
// the day's already-sent log; this module owns no state and sends nothing.

export const NOTIFICATION_CLASSES = ['interrupt', 'digest', 'silent']
export const DEFAULT_BUDGET = Object.freeze({
  interruptPerDay: 6,
  digestPushPerDay: 1,
  dedupeWindowMs: 60 * 60 * 1000,
  quietHours: { startHour: 22, endHour: 7 }, // local, wraps midnight
})

export function decideNotification({
  klass = 'digest',
  dedupeKey = null,
  now = new Date(),
  timezone = 'UTC',
  sentToday = [],
  budget = DEFAULT_BUDGET,
  urgent = false,
} = {}) {
  if (!NOTIFICATION_CLASSES.includes(klass)) {
    return { action: 'store_only', reason: `Unknown notification class "${klass}".` }
  }
  if (klass === 'silent') return { action: 'store_only', reason: 'Silent class never pushes.' }
  const at = now instanceof Date ? now : new Date(now)
  if (dedupeKey) {
    const duplicate = sentToday.some((entry) => entry.dedupeKey === dedupeKey &&
      at.getTime() - new Date(entry.at).getTime() < budget.dedupeWindowMs)
    if (duplicate) return { action: 'store_only', reason: 'Duplicate within the dedupe window.' }
  }
  const cap = klass === 'interrupt' ? budget.interruptPerDay : budget.digestPushPerDay
  const sentOfClass = sentToday.filter((entry) => entry.klass === klass && entry.action === 'push').length
  if (sentOfClass >= cap) {
    return {
      action: klass === 'interrupt' ? 'digest' : 'store_only',
      reason: `${klass} push budget for today is used (${sentOfClass}/${cap}); demoted, not dropped.`,
    }
  }
  if (!urgent && inQuietHours(at, timezone, budget.quietHours)) {
    return {
      action: klass === 'interrupt' ? 'digest' : 'store_only',
      reason: 'Quiet hours; held for the next brief/check-in instead of pushing now.',
    }
  }
  return { action: 'push', reason: `Within ${klass} budget (${sentOfClass + 1}/${cap}).` }
}

export function inQuietHours(date, timezone, { startHour, endHour }) {
  let hour
  try {
    hour = Number(new Intl.DateTimeFormat('en', {
      timeZone: timezone, hour: '2-digit', hourCycle: 'h23',
    }).format(date))
  } catch {
    hour = date.getUTCHours()
  }
  if (startHour === endHour) return false
  return startHour < endHour
    ? hour >= startHour && hour < endHour
    : hour >= startHour || hour < endHour
}
