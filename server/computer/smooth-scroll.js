// Eased wheel scrolling for the live Biz Browser. One 600px wheel
// event teleports the page and, at live-frame rates, reads as shaking.
// Split the same total distance into small ease-in-out steps paced to
// the frame stream so the owner sees continuous motion. The deltas
// always sum exactly to the requested distance.
export function smoothScrollSteps(dx = 0, dy = 0) {
  const totalX = Math.round(Number(dx) || 0)
  const totalY = Math.round(Number(dy) || 0)
  const distance = Math.max(Math.abs(totalX), Math.abs(totalY))
  if (!distance) return []
  const count = Math.max(2, Math.min(18, Math.round(distance / 45)))
  const steps = []
  let sentX = 0
  let sentY = 0
  for (let index = 1; index <= count; index += 1) {
    const t = index / count
    const eased = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2
    const targetX = Math.round(totalX * eased)
    const targetY = Math.round(totalY * eased)
    steps.push({ dx: targetX - sentX, dy: targetY - sentY })
    sentX = targetX
    sentY = targetY
  }
  return steps.filter((step) => step.dx || step.dy)
}

export async function smoothWheel(page, dx = 0, dy = 0, {
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stepDelayMs = 18,
} = {}) {
  const steps = smoothScrollSteps(dx, dy)
  for (const [index, step] of steps.entries()) {
    await page.mouse.wheel(step.dx, step.dy)
    if (index < steps.length - 1) await sleep(stepDelayMs)
  }
  return steps.length
}
