// Visible-heading extraction fountain.
//
// Heading text is page evidence: Biz must never report a heading a
// person cannot actually see. `innerText` alone is not proof —
// opacity:0, transparent colour, 1px/screen-reader-only boxes,
// aria-hidden subtrees and off-canvas clones all survive it, and a
// hidden first <h1> used to win over the real visible headline.
// Every browser road (snapshot, agent observation, deterministic
// report) extracts headings through this one predicate instead of
// re-deriving "visible" per lane.
//
// Self-contained on purpose: page.evaluate serialises only this
// function, so it may reference page globals only
// (document/window/getComputedStyle), never module scope.

export function extractVisibleHeadingsInPage({ selector = 'h1,h2,h3', limit = 40 } = {}) {
  const isVisiblyRendered = (el) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false
    if (el.closest?.('[hidden], [aria-hidden="true"], template, noscript')) return false
    const rect = el.getBoundingClientRect()
    // A rendered heading has a real box. Screen-reader-only headings
    // are clipped to ~1px; collapsed/hidden ones have no box at all.
    if (!(rect.width > 1 && rect.height > 1)) return false
    // Off-canvas clones (left:-9999px drawers/menus) are not visible
    // evidence even though they have size. Below-the-fold headings
    // still count: they are on the page a person can scroll to.
    const pageWidth = Math.max(
      document.documentElement?.scrollWidth || 0,
      window.innerWidth || 0,
    )
    if (rect.right <= 0 || rect.left >= pageWidth + 1) return false
    if (rect.bottom <= -(window.scrollY || 0) - 1) return false
    // Ancestor chain: display/visibility/opacity on any parent hides
    // the heading just as surely as on the heading itself.
    let node = el
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node)
      if (style.display === 'none' || style.visibility === 'hidden' ||
          style.visibility === 'collapse' || Number(style.opacity) === 0 ||
          style.contentVisibility === 'hidden') return false
      if (node === el) {
        if (parseFloat(style.fontSize) <= 1) return false
        if (style.color === 'transparent' ||
            /rgba\([^)]*,\s*0\s*\)$/.test(style.color || '')) return false
        // clip/clip-path screen-reader-only pattern.
        if (/rect\(0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\)/.test(style.clip || '')) return false
        if (/inset\(100%\)/.test(style.clipPath || '')) return false
      }
      node = node.parentElement
    }
    return true
  }
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()
  const headings = []
  let h1 = ''
  for (const node of document.querySelectorAll(selector)) {
    if (!isVisiblyRendered(node)) continue
    const text = clean(node.innerText).slice(0, 200)
    if (!text) continue
    if (!h1 && node.tagName === 'H1') h1 = text
    if (headings.length < limit) headings.push(text)
  }
  if (!h1 && selector !== 'h1') {
    for (const node of document.querySelectorAll('h1')) {
      if (!isVisiblyRendered(node)) continue
      const text = clean(node.innerText).slice(0, 200)
      if (text) { h1 = text; break }
    }
  }
  return { headings, h1 }
}

// Node-side helper: run the extractor on a Playwright page. Returns
// null when the page cannot be evaluated (unit fakes, closed page)
// so callers can keep their existing snapshot instead of inventing
// an empty heading list.
export async function readVisibleHeadings(page, options = {}) {
  if (typeof page?.evaluate !== 'function') return null
  const result = await page
    .evaluate(extractVisibleHeadingsInPage, options)
    .catch(() => null)
  if (!result || !Array.isArray(result.headings) || typeof result.h1 !== 'string') return null
  return {
    headings: result.headings.filter((text) => typeof text === 'string' && text),
    h1: typeof result.h1 === 'string' ? result.h1 : '',
  }
}

// Source form for embedding in an existing page.evaluate callback
// (one round-trip, no snapshot-sequence disturbance in callers).
export const EXTRACT_VISIBLE_HEADINGS_SOURCE = extractVisibleHeadingsInPage.toString()
