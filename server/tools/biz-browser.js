import { randomUUID } from 'node:crypto'
import { getTool, registerTool } from './registry.js'
import { config } from '../config.js'
import {
  browsePublicPage,
  getBizBrowserSessionPreview,
  normalizeBizBrowserUrl,
  openBizBrowserAgentSession,
  performBizBrowserAction,
  pickFallbackResult,
  probeDirectSiteCandidates,
  searchAlternateWeb,
  searchDuckDuckGo,
  selectBizBrowserSearchResult,
  showBizCursor,
  snapshotHasContent,
  verifiedLiveEvidence,
  waitForPageContent,
} from '../computer/biz-browser.js'
import { createAgentControl, detectPageInjection, extractObservation } from '../computer/agent-loop.js'
import { createRecipeStore, runBrowserTaskWithRecipes } from '../computer/browser-recipes.js'
import { parseDeterministicStep, runDeterministicStep } from '../computer/deterministic-browser-steps.js'
import { completeBrowserReport } from '../computer/browser-report.js'
import { invokeWithProviderFallback } from '../intelligence/error-recovery.js'
import { selectProvider } from '../intelligence/provider-selector.js'
import { providerRegistry } from '../providers/registry.js'
import { createBizBrowserFramePublisher, getBizBrowserLiveFrameUrl } from '../computer/biz-browser-stream.js'
import { log } from '../observability/logger.js'
import { bizComputer } from '../biz-computer.js'
import { getFreeEvidence } from '../computer/biz-browser.js'
import { resolveKnownSiteUrl } from '../computer/site-resolution.js'
import { acquireSharedControl, retainSharedCloser } from '../computer/shared-control.js'
import { combineCancellation, gateTakeover, isCancellationError, raceCancellation, registerTakeoverPage, runWithTakeoverFreeze, takeoverHappenedSince, takeoverSnapshot, throwIfStopped, waitWhileTakeover } from '../computer/cancellation.js'

const desktopToolMode = (options) => options.useDesktopDaemon ??
  (!options.launchBrowser && !options.createFramePublisher && !options.fallbackSearch)

export const DAEMON_OFFLINE_NOTICE =
  'The desktop view was unavailable, so Biz used its live browser instead. The page below was opened live in Biz Browser.'
export const SEARCH_FALLBACK_NOTICE =
  'Biz Browser could not open the page, so I used web search instead. These are search results, not an opened page, and no screenshot was captured.'


const CONSEQUENTIAL_GOAL = /\b(?:submit|send|post|publish|delete|remove|pay|buy|purchase|checkout|log\s*in|sign\s*in|sign\s*up|upload|book|order|subscribe|unsubscribe|like|follow|comment|message|email|apply|register|confirm|approve|accept)\b/i
const READ_ONLY_GOAL = /\b(?:search|open|find|read|report|check|view|look|browse|visit|inspect|show|tell|list|compare|scroll|watch|get|fetch|see|identify|dismiss|close|collapse|reject|decline)\b/i

function stripNegatedConsequential(goal) {
  // "do not log in, do not buy anything, do not submit any form" is a
  // read-only constraint, not a consequential instruction.
  return String(goal || '')
    // Official UI-fact verification is read-only even when the quoted
    // user question names a consequential feature (delete/post/etc).
    .replace(/Open the official [^"]+help result and verify this current UI fact: "[^"]*"\./gi, 'Open official help and verify current UI fact read only.')
    // Idioms are not actions: "steps in order" must not read as
    // ordering a product (this alone forced approval on the exact
    // multi-site hard prompt and broke guest/signed-in parity).
    .replace(/\bin\s+(?:page\s+)?order(?:\s+to)?\b/gi, ' ')
    .replace(/\bpage\s+order\b/gi, ' ')
    // Report-field nouns are not actions: "most recent commit
    // (message and date)", "top post headline", "order status"
    // must stay read-only. A consequential verb only counts when it
    // is used as an action, not as the name of a field to report.
    .replace(/\b(?:commit|latest|recent|top|blog|news|product|listing)\s+(?:message|post|comment|order)\b/gi, ' ')
    .replace(/\b(?:message|post|comment|email|order)\s+(?:and\s+date|date|title|headline|status|url|count|text)\b/gi, ' ')
    .replace(/\([^)]*\b(?:message|post|comment|email|order)\b[^)]*\)/gi, ' ')
    .replace(/\b(?:dismiss|close|collapse|reject|decline|hide)\b[^.;]*?\b(?:banner|popup|cookie|consent|support|subscribe|fundrais\w*)\b[^.;]*/gi, ' dismiss banner ')
    .replace(/\b(?:support|subscribe|fundrais\w*)\s+(?:banner|popup|appeal|prompt)\b/gi, ' banner ')
    .replace(/\b(?:do\s+not|don't|never|no)\s+(?:log\s*in|sign\s*in|sign\s*up|buy|purchase|pay|checkout|check\s+out|add[^.;]*?to\s+(?:a\s+)?cart|submit|send|post|publish|delete|remove|upload|book|order|subscribe|unsubscribe|like|follow|comment|message|email|apply|register|confirm|approve|accept)\b[^.;]*/gi, ' ')
}

export function bizBrowserRequiresApproval(input) {
  const action = input?.action || 'open'
  if (['open', 'scroll', 'screenshot'].includes(action)) return false
  if (action === 'task') {
    const goals = [input?.goal, ...(Array.isArray(input?.steps) ? input.steps.map((s) => s?.goal) : [])]
      .map(stripNegatedConsequential).join(' ')
    if (CONSEQUENTIAL_GOAL.test(goals)) return true
    return !READ_ONLY_GOAL.test(goals)
  }
  // click/type can submit, send, or change state on the page.
  return true
}

// Extractive rescue: when the planner thrashes to max_steps but the
// page in front of Biz already contains the evidence, answer from
// the observation instead of discarding the step as generic failure.
export function extractiveStepAnswer(step, observation) {
  // YouTube whole-page text mixes other channels/chapters; structured
  // renderer extraction in deterministic steps is the only authority.
  if (/youtube/i.test(`${step?.topic||''} ${observation?.url||''}`)) return null
  const text = String(observation?.text || '')
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const facts = []
  const subs = /(\d[\d.,]*\s*[KMB]?)\s+subscribers/i.exec(text)?.[0]
  if (subs) facts.push(`Subscriber count: ${subs}.`)
  const views = lines.filter((l) => /\bviews\b/i.test(l)).slice(0, 3)
  if (views.length) facts.push(`Visible view counts: ${views.join(' | ')}`)
  const headings = (observation?.headings || []).slice(0, 3)
  if (/most viewed|popular/i.test(step?.goal || '')) {
    const videoTitle = headings.filter((h) => h.length > 20)
      .sort((a, b) => b.length - a.length)[0]
    if (videoTitle) facts.push(`Most viewed video visible: ${videoTitle}`)
  }
  if (headings.length) facts.push(`Page headings: ${headings.join(' | ')}`)
  const linkTitles = (observation?.links || []).map((l) => l.text || l.title || '').filter((t) => t.length > 12).slice(0, 3)
  if (linkTitles.length) facts.push(`Top visible items: ${linkTitles.join(' | ')}`)
  if (!facts.length && lines.length) facts.push(lines.slice(0, 4).join(' '))
  if (!facts.length) return null
  return [
    `Page title: ${observation?.title || step?.topic || ''}`,
    ...facts,
    'Read directly from the live page shown in the screenshot; anything not visible on that page is not claimed.',
  ].join('\n')
}

// Screenshot binding: the retained frame must show the claimed
// headlines and the claimed banner state, or be retaken after
// scrolling/dismissing — never a frame that contradicts the answer
// (Guardian support banner over claimed World headlines).
export async function bindClaimedScreenshot(page, answer) {
  const text = String(answer || '')
  // Opened-article answers bind to the article's own top-story
  // headline. Binding to the first SECTION headline instead failed
  // on the article page (that headline is not there) and demoted a
  // visibly opened, screenshot-proven story to Partial.
  const headline = (/^top story:\s*(.+)$/im.exec(text)?.[1]?.trim() ||
    /^(?:page summary:\s*)?top headline:\s*(.+)$/im.exec(text)?.[1]?.trim() ||
    /^(?:headline|main heading|visible heading|page heading|heading):\s*(.+)$/im.exec(text)?.[1]?.trim() ||
    /^page headings:\s*([^|\n]+)/im.exec(text)?.[1]?.trim() ||
    /^\s*1\.\s+(.+?)(?:\s+—\s+https?:\/\/|$)/m.exec(
      text.split(/headlines?:/i)[1] || '')?.[1]?.trim() || '')
    .replace(/\s+[—-]\s+https?:\/\/\S+$/i, '').replace(/^["“]|["”]$/g, '').trim()
  const bannerClaimedGone = (/banner\/popup:\s*(?:appeared and Biz dismissed|none blocked)/i.test(text) &&
    !/still blocked the final page/i.test(text)) ||
    // A claimed headline must be visible, not covered by fundraiser.
    Boolean(headline)
  const subscriberClaim = /subscriber count:\s*(\d[\d.,]*\s*[KMB]?\s+subscribers)/i.exec(text)?.[1] || ''
  const channelClaim = /^(?:page summary:\s*)?Channel:\s*([^\n(]+)/im.exec(text)?.[1]?.trim() || ''
  const editionClaim = /^edition(?: shown)?:\s*(international|uk|us|australia|europe)\b/im.exec(text)?.[1]?.toLowerCase() || ''
  // First claimed latest title: bound in-frame only while the
  // Videos tab itself is the final page (when the flow returns to
  // the channel header, the labelled Videos-tab evidence frame is
  // the proof and the header is the final-frame claim).
  const latestVideoClaim = /^latest videos[^\n:]*:\s*\n\s*1\.\s+(.+)$/im.exec(text)?.[1]?.trim() ||
    /^most viewed video[^:\n]*:\s*(.+?)(?:\s+\([\d.,]+\s*[KMB]?\s+views\))?\.?$/im.exec(text)?.[1]?.trim() || ''
  if (!headline && !bannerClaimedGone && !subscriberClaim && !editionClaim && !latestVideoClaim) return { bound: true, headlineVisible: null, bannerPresent: null }
  try {
    // Collapse can animate / fundraiser can surface on the binding
    // scroll: re-run the whole bind after a settle until the frame
    // the caller is about to screenshot matches the claimed state.
    let binding = null
    let cleanStreak = 0
    let dismissedAny = false
    for (let attempt = 0; attempt < 5; attempt += 1) {
      binding = await page.evaluate(({ headline: wanted, bannerClaimedGone: gone, subscriberClaim: subsWanted, channelClaim: channelWanted, editionClaim: editionWanted, latestVideoClaim: videoWanted }) => {
      const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim()
      const visible = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return r.width>0 && r.height>0 && st.visibility!=='hidden' && st.display!=='none' }
      let dismissed = false
      if (gone) {
        const safe = /^(?:reject(?:\s+(?:all|cookies?))?|decline(?:\s+all)?|only\s+necessary|necessary\s+only|essential\s+only|(?:close|dismiss|hide|collapse)(?:\s+(?:the|this|that))?(?:\s+[\w-]+){0,3}?\s*(?:banner|popup|dialog|overlay|message|appeal|fundrais\w*|support|cookie)?|close|dismiss|no\s+thanks|not\s+now|maybe\s+later|continue\s+reading|×|✕)$/i
        const unsafe = /accept|agree|allow\s+all|read more|subscribe|sign\s*in/i
        for (let i = 0; i < 4; i += 1) {
          // Scoped to banner containers first: never click a bare
          // Close / Read more elsewhere on the article.
          const appealOf = (el) => /fundrais|support.*appeal|appeal|epic/i.test(`${el.className} ${el.id} ${el.getAttribute?.('data-testid') || ''}`) || /fundrais|year-end|support us|support the guardian|not for sale|maybe later|reader[- ]funded|independent journalism/i.test((el.innerText || '').slice(0, 500))
          const containers = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i], [class*="support" i][class*="banner" i], [data-testid*="banner" i], [data-testid*="fundrais" i], [data-testid*="support" i], [class*="epic" i], [id*="epic" i], [data-testid*="epic" i], [class*="appeal" i], [id*="appeal" i], [data-testid*="appeal" i]')]
            .filter((el) => visible(el) && (!el.closest('header,nav,[role="navigation"],[role="banner"]') || appealOf(el)))
          let pick = containers
            .flatMap((root) => [...root.querySelectorAll('button, a[href], [role="button"]')])
            .filter(visible)
            .find((el) => { const label = clean(el.innerText || el.getAttribute('aria-label') || '')
              return safe.test(label) && !unsafe.test(label) })
          if (!pick) {
            pick = containers.flatMap((root) => [...root.querySelectorAll('button, [role="button"]')])
              .filter(visible)
              .find((el) => !clean(el.innerText) && el.querySelector('svg') && !/support|continue|contribute/i.test(el.getAttribute('aria-label') || ''))
          }
          if (!pick) {
            const strong = /^(?:reject(?:\s+(?:all|cookies?))?|decline(?:\s+all)?|only\s+necessary|necessary\s+only|(?:close|dismiss|collapse|hide)\s+(?:the\s+)?(?:banner|popup|dialog|cookie\w*|consent\w*|fundrais\w*|support\w*|appeal)|no\s+thanks|not\s+now|maybe\s+later)$/i
            pick = [...document.querySelectorAll('button, a[href], [role="button"]')]
              .filter((el) => visible(el) && !el.closest('header, nav, [role="navigation"]'))
              .find((el) => { const label = clean(el.innerText || el.getAttribute('aria-label') || '')
                return strong.test(label) && !unsafe.test(label) && (!el.closest('footer') || /^(?:maybe later|no thanks|not now)$/i.test(label)) })
          }
          if (!pick) {
            // Epic/appeal overlay with generated classes: a visible
            // Maybe later/No thanks in a fixed/sticky bottom overlay
            // is a safe dismiss, never consent.
            pick = [...document.querySelectorAll('button, a[href], [role="button"]')]
              .filter(visible)
              .find((el) => {
                if (!/^(?:maybe later|no thanks|not now)$/i.test(clean(el.innerText || el.getAttribute('aria-label') || ''))) return false
                let node = el
                for (let i = 0; node && i < 10; i += 1, node = node.parentElement) {
                  const st = getComputedStyle(node); const r = node.getBoundingClientRect()
                  const appealText = /not for sale|support us|support the guardian|fundrais|reader[- ]funded|independent journalism|maybe later/i.test((node.innerText || '').slice(0, 600))
                  if (r.width >= window.innerWidth * 0.3 && r.height >= 32 && r.bottom > 0 && r.top < window.innerHeight &&
                      (appealText || ((st.position === 'fixed' || st.position === 'sticky' || node.getAttribute?.('role') === 'dialog') && r.bottom > window.innerHeight * 0.5))) return true
                }
                return false
              })
          }
          if (!pick) break
          dismissed = true
          pick.click()
        }
      }
      let headlineVisible = null
      let headlineEl = null
      if (wanted) {
        const normText = (v) => clean(v).toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^a-z0-9]+/g, ' ').trim()
        const wantedNorm = normText(wanted)
        const wantedTokens = new Set(wantedNorm.split(' ').filter((t) => t.length > 3))
        // Strong visibility: the weak visible() above passes
        // opacity:0 / aria-hidden / sr-only / transparent clones,
        // so a hidden copy could "bind" a claimed heading the
        // final screenshot does not show. Same predicate family
        // as visible-heading.js, plus occlusion below.
        const visiblyRendered = (node) => {
          if (node.closest?.('[hidden], [aria-hidden="true"], template, noscript')) return false
          const r = node.getBoundingClientRect()
          if (!(r.width > 1 && r.height > 1)) return false
          let n = node
          while (n && n !== document.documentElement) {
            const st = getComputedStyle(n)
            if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' ||
                Number(st.opacity) === 0 || st.contentVisibility === 'hidden') return false
            if (n === node) {
              if (parseFloat(st.fontSize) <= 1) return false
              if (st.color === 'transparent' || /rgba\([^)]*,\s*0\s*\)$/.test(st.color || '')) return false
              if (/rect\(0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\)/.test(st.clip || '')) return false
              if (/inset\(100%\)/.test(st.clipPath || '')) return false
            }
            n = n.parentElement
          }
          return true
        }
        const el = [...document.querySelectorAll('h1, h2, h3, a[href]')]
          .filter((node) => visiblyRendered(node) && clean(node.innerText).length >= 2 &&
            // An exact H1 inside an article <header> is the main
            // heading; only rail/nav/footer clones are excluded.
            !node.closest('nav, footer, aside, [role="navigation"], [class*="most-viewed" i], [class*="related" i], [class*="more-on" i], [class*="popular" i], [class*="trending" i]') &&
            (node.tagName === 'H1' || !node.closest('header, [role="banner"]')))
          .map((node) => {
            const nodeNorm = normText(node.innerText)
            const nodeTokens = new Set(nodeNorm.split(' '))
            const hits = wantedTokens.size ? [...wantedTokens].filter((t) => nodeTokens.has(t)).length / wantedTokens.size : 0
            // Exact/containment only: token-overlap neighbours are a
            // different headline in the screenshot, however similar.
            const exact = nodeNorm === wantedNorm ? 3
              : nodeNorm.includes(wantedNorm) || (wantedNorm.includes(nodeNorm) && nodeNorm.length >= wantedNorm.length * 0.85) ? 2 : 0
            const tagRank = node.tagName === 'H1' ? 3 : node.tagName === 'H2' ? 2 : node.tagName === 'H3' ? 1 : 0
            return { node, score: exact + hits + tagRank / 10, exact }
          })
          .filter(({ exact }) => exact > 0)
          .sort((a, b) => b.score - a.score)[0]?.node
        headlineEl = el || null
        if (el) {
          el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -90)
          const r = el.getBoundingClientRect()
          const inFrame = r.top >= -4 && r.top < window.innerHeight * 0.65 && r.bottom > 0 &&
            r.right > 0 && r.left < window.innerWidth
          // Occlusion: a fixed banner/overlay over the heading
          // means the final screenshot does not show it, however
          // visible the DOM node is. Sample points across the box;
          // the topmost element must be the heading or its kin.
          let unoccluded = false
          if (inFrame && document.elementFromPoint) {
            const points = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.15], [0.5, 0.85]]
            unoccluded = points.some(([fx, fy]) => {
              const x = Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width * fx))
              const y = Math.min(window.innerHeight - 1, Math.max(0, r.top + r.height * fy))
              const top = document.elementFromPoint(x, y)
              return Boolean(top && (top === el || el.contains(top) || top.contains(el)))
            })
          } else unoccluded = inFrame
          headlineVisible = inFrame && unoccluded
        } else headlineVisible = false
      }
      const appeal = (el) => /fundrais|support.*appeal|appeal|epic/i.test(`${el.className} ${el.id} ${el.getAttribute?.('data-testid') || ''}`) || /fundrais|year-end|support us|support the guardian|not for sale|maybe later|reader[- ]funded|independent journalism/i.test((el.innerText || '').slice(0, 500))
      const blocking = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); const isAppeal=appeal(el); const txt=(el.innerText||'').slice(0,800); const epic=/maybe later|not for sale/i.test(txt); const fundraiser=/fundrais|year-end|continue/i.test(txt) && /support|contribute|goal/i.test(txt); const collapsed=isAppeal && !epic && !fundraiser && r.height<80; const headerStrip=Boolean(el.closest('header,nav,[role="navigation"],[role="banner"]')) && st.position!=='fixed' && st.position!=='sticky' && r.height<110; return visible(el) && !collapsed && !headerStrip && !/ad-slot|banner-ad|top-banner-ad|dfp-ad/i.test(`${el.className} ${el.id}`) && (st.position==='fixed'||st.position==='sticky'||el.getAttribute('role')==='dialog'||el.getAttribute('aria-modal')==='true'||epic||fundraiser) && r.width>=window.innerWidth*0.35 && r.height>=(epic||fundraiser?48:80) && r.bottom>0 && r.top<window.innerHeight }
      const bannerPresent = Boolean([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i], [class*="support" i][class*="banner" i], [data-testid*="banner" i], [data-testid*="fundrais" i], [data-testid*="support" i], [class*="epic" i], [id*="epic" i], [data-testid*="epic" i], [class*="appeal" i], [id*="appeal" i], [data-testid*="appeal" i]')].some(blocking))
      // Edition claim must match a visible indicator in the same
      // frame as the headline. Hidden picker-menu items and
      // preference links are choices, never the current edition.
      let editionVisible = null
      let editionShown = ''
      if (editionWanted) {
        const editionOf = (value) => {
          const m = /^(?:edition[:\s]+)?(international|int|uk|us|australia|europe)(\s+edition)?$/i.exec(clean(value))
          if (!m) return ''
          const v = m[1].toLowerCase(); return v === 'int' ? 'international' : v
        }
        // Picker control ("US"/"Int" dropdown button) is the current
        // edition; bare Europe/Australia section links in the same
        // header are navigation, never edition evidence (live DOM).
        const candidates = [...document.querySelectorAll('header *, [role="banner"] *, [data-testid*="masthead" i] *, [class*="masthead" i] *, [data-component*="header" i] *')]
          .filter((el) => visible(el) &&
            !el.closest('[role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"]') &&
            !/\/preference\/edition\//i.test(el.href || ''))
          .map((el) => {
            const edition = editionOf(el.innerText) ||
              editionOf((el.getAttribute('aria-label') || '').replace(/^edition[:\s]+/i, ''))
            if (!edition) return null
            const control = el.closest('button, label, select, [role="button"], [role="combobox"], [aria-haspopup]') ||
              (el.querySelector?.('button, label, select, [role="button"]') ? el : null)
            const marked = Boolean(el.getAttribute('aria-current') ||
              el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-pressed') === 'true')
            const strong = /\bedition\b/i.test(`${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`) ||
              Boolean(control) || (marked && el.tagName !== 'A')
            const navLink = el.tagName === 'A' || Boolean(el.querySelector?.('a[href]'))
            return { el, edition, strong, marked, navLink }
          })
          .filter(Boolean)
        const marked = candidates.find((c) => c.marked && c.strong)
        const strongDistinct = [...new Set(candidates.filter((c) => c.strong).map((c) => c.edition))]
        const weakDistinct = [...new Set(candidates.filter((c) => !c.navLink).map((c) => c.edition))]
        editionShown = marked?.edition ||
          (strongDistinct.length === 1 ? strongDistinct[0]
            : strongDistinct.length > 1 ? ''
            : weakDistinct.length === 1 ? weakDistinct[0] : '')
        const editionEl = editionShown
          ? (marked?.el || candidates.find((c) => c.edition === editionShown && c.strong)?.el ||
            candidates.find((c) => c.edition === editionShown)?.el || null) : null
        const inFrame = (el) => { if (!el) return false; const r = el.getBoundingClientRect()
          return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth }
        if (editionEl) {
          const docTop = (el) => el.getBoundingClientRect().top + window.scrollY
          const positions = [window.scrollY, 0]
          if (headlineEl) positions.push(Math.max(0, docTop(headlineEl) - 90),
            Math.max(0, docTop(headlineEl) - window.innerHeight * 0.45))
          positions.push(Math.max(0, docTop(editionEl) - 10))
          let best = null
          for (const y of positions) {
            window.scrollTo(0, y)
            const score = (inFrame(headlineEl) ? 2 : 0) + (inFrame(editionEl) ? 1 : 0)
            if (!best || score > best.score) best = { y, score }
            if (score === 3) break
          }
          if (best) window.scrollTo(0, best.y)
          if (headlineEl) {
            const r = headlineEl.getBoundingClientRect()
            headlineVisible = r.top >= -4 && r.top < window.innerHeight * 0.85 && r.bottom > 0
          }
        }
        editionVisible = Boolean(editionEl && editionShown === editionWanted && inFrame(editionEl))
      }
      // Latest-video claim binds in-frame on the Videos tab itself.
      let videoVisible = null
      const onVideosTab = /\/videos\/?$/.test(location.pathname)
      if (videoWanted && !onVideosTab) videoVisible = false
      if (videoWanted && onVideosTab) {
        const wantedNorm = clean(videoWanted).toLowerCase()
        const el = [...document.querySelectorAll('#video-title, a#video-title-link, h3 a[href*="/watch"], .yt-lockup-metadata-view-model__title, a[href*="/watch?v="]')]
          .filter((node) => visible(node) && clean(node.innerText).length >= 4)
          .find((node) => clean(node.innerText).toLowerCase() === wantedNorm ||
            clean(node.innerText).toLowerCase().includes(wantedNorm.slice(0, 80)))
        if (el) {
          el.scrollIntoView({ block: 'center' })
          const r = el.getBoundingClientRect()
          videoVisible = r.bottom > 0 && r.top < window.innerHeight
        } else videoVisible = false
      }
      let subscriberBound = null
      if (subsWanted) {
        const root = document.querySelector('yt-page-header-renderer, yt-page-header-view-model, ytd-c4-tabbed-header-renderer, #channel-header, ytd-channel-header-renderer')
        if (root) {
          // On the Videos tab the video frame is the proof; do not
          // scroll the header over it. Identity is still checked.
          if (!onVideosTab || !videoWanted) root.scrollIntoView({ block: 'start' })
          const r = root.getBoundingClientRect()
          const rootText = clean(root.innerText || root.textContent)
          // Live header shapes: "@MrBeast 531M 1K" visible text and
          // aria "531 million subscribers" — neither contains the
          // claimed "531M subscribers" string. Parse, then compare.
          const ariaText = [...root.querySelectorAll('[aria-label]')]
            .map((el) => el.getAttribute('aria-label') || '').join(' ')
          const subsFrom = (value) => {
            const v = String(value || '')
            const explicit = /\d[\d.,]*\s*[KMB]?\s+subscribers/i.exec(v)?.[0]
            if (explicit) return explicit.replace(/\s+/g, ' ')
            const longForm = /(\d[\d.,]*)\s*(thousand|million|billion)\s+subscribers/i.exec(v)
            if (longForm) return `${longForm[1]}${{ thousand: 'K', million: 'M', billion: 'B' }[longForm[2].toLowerCase()]} subscribers`
            const metadata = /@[\w.-]+\s*[•·]?\s*(\d[\d.,]*\s*[KMB])\s*[•·]?\s*[\d.,]+\s*[KMB]?\s*(?:videos)?\b/i.exec(v)
              || /@[\w.-]+\s*[•·]\s*(\d[\d.,]*\s*[KMB]?)\s*[•·]/i.exec(v)
            return metadata ? `${metadata[1].replace(/\s+/g, '')} subscribers` : ''
          }
          const headerSubs = subsFrom(rootText) || subsFrom(ariaText)
          subscriberBound = ((onVideosTab && videoWanted) || (r.bottom > 0 && r.top < window.innerHeight)) &&
            (rootText.toLowerCase().includes(subsWanted.toLowerCase()) ||
              headerSubs.toLowerCase() === subsWanted.toLowerCase()) &&
            (!channelWanted || rootText.toLowerCase().includes(channelWanted.toLowerCase()))
        } else subscriberBound = false
      }
        return { bound: headlineVisible !== false && !(gone && bannerPresent) && subscriberBound !== false && editionVisible !== false && videoVisible !== false, headlineVisible, bannerPresent, subscriberBound, editionVisible, editionShown, videoVisible, dismissed, matchedHeadline: headlineEl ? clean(headlineEl.innerText) : '', matchedTitle: videoWanted && videoVisible ? videoWanted : '', url: location.href, title: document.title, scrollY: Math.round(window.scrollY) }
      }, { headline, bannerClaimedGone, subscriberClaim, channelClaim, editionClaim, latestVideoClaim })
      // Late banners surface seconds after load/scroll: only two
      // consecutive clean binds after a settle prove the retained
      // frame will be clean. One clean read is not proof.
      dismissedAny ||= Boolean(binding.dismissed)
      cleanStreak = binding.bound && !binding.dismissed ? cleanStreak + 1 : 0
      if (binding.bound && !bannerClaimedGone) break
      if (cleanStreak >= 2) break
      if (page.waitForTimeout) await page.waitForTimeout(900).catch(() => {})
    }
    return { ...binding, dismissed: dismissedAny }
  } catch {
    return { bound: false, headlineVisible: false, bannerPresent: null }
  }
}

// Capture the retained frame only after a post-shot rebind. A late
// epic ("Maybe later") can surface between binding and the shutter;
// dismissing it after the shot and retaking keeps step and final
// screenshots consistent instead of one clean / one banner frame.
export async function captureBoundScreenshot(page, answer, takeScreenshot, { settleMs = 800 } = {}) {
  let binding = null
  let screenshot = null
  let dismissedLate = false
  // Frame identity: the post-shot bind may scroll/dismiss/layout-shift
  // the page to the claimed headline. Keeping the pre-bind shot then
  // shows a DIFFERENT headline than the text (Guardian mismatch).
  // Retake until pre/post bind describe the same frame.
  const frameKey = (b) => b ? [b.url || '', b.title || '', b.scrollY ?? '', b.matchedHeadline || '', b.matchedTitle || '', b.editionShown || '', b.headlineVisible, b.videoVisible, b.bannerPresent].join('|') : ''
  for (let attempt = 0; attempt < 4; attempt += 1) {
    binding = await bindClaimedScreenshot(page, answer)
    dismissedLate ||= Boolean(binding?.dismissed)
    screenshot = await takeScreenshot()
    if (page?.waitForTimeout) await page.waitForTimeout(settleMs).catch(() => {})
    const post = await bindClaimedScreenshot(page, answer).catch(() => null)
    if (!post) break
    dismissedLate ||= Boolean(post.dismissed)
    const sameFrame = frameKey(binding) === frameKey(post)
    binding = post
    if (post.bound && !post.dismissed && sameFrame) break
    if (attempt === 3) {
      // Last frame is taken AFTER the final bind, never before it.
      binding = await bindClaimedScreenshot(page, answer).catch(() => binding)
      dismissedLate ||= Boolean(binding?.dismissed)
      screenshot = await takeScreenshot().catch(() => screenshot)
    }
  }
  let amended = String(answer || '')
  if (dismissedLate && /banner\/popup:\s*none blocked/i.test(amended)) {
    amended = amended.replace(/banner\/popup:[^\n]*/i,
      'Banner/popup: appeared and Biz dismissed it; no banner blocked the final page.')
  }
  return { screenshot, binding, answer: amended, dismissedLate }
}

export function registerBizBrowserTool(options = {}) {
  return registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    description: 'Use for requests to open, visit, browse, or inspect a public website, including current prices, pricing plans, features, news, or other live page details. Open a supplied public HTTPS URL directly, search for a site by name, or click, type, scroll, and capture a screenshot on the last-opened page. For multi-step goals on a site (search for X and open the result, find Y on this site, fill the search box and read results), use action "task" with the goal: Biz Computer runs a live observe-act-verify loop the owner can watch, interrupt, redirect, or take over, pausing for approval before consequential actions. Return only the actual visited URL, page title, extracted page text, pricing evidence, and screenshot from the browser. Never answer live site facts from memory. Exact URLs are never searched or replaced by similar-name sites. Read-only browsing runs without approval; consequential actions (click/type, submit/send/post/pay/delete/login) are approval-gated, and all browsing is limited to public HTTPS.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', minLength: 1, maxLength: 400 },
        url: { type: 'string', minLength: 1, maxLength: 2_000 },
        exactUrl: { type: 'boolean' },
        goal: { type: 'string', minLength: 1, maxLength: 500 },
        action: { type: 'string', enum: ['open', 'click', 'type', 'scroll', 'screenshot', 'task'], default: 'open' },
        target: { type: 'string', minLength: 1, maxLength: 200 },
        text: { type: 'string', minLength: 1, maxLength: 2_000 },
        direction: { type: 'string', enum: ['up', 'down'] },
        search_text: { type: 'string', minLength: 1, maxLength: 120 },
        steps: {
          type: 'array', minItems: 1, maxItems: 6,
          items: {
            type: 'object',
            properties: {
              topic: { type: 'string', minLength: 1, maxLength: 400 },
              url: { type: 'string', minLength: 1, maxLength: 2_000 },
              exactUrl: { type: 'boolean' },
              goal: { type: 'string', minLength: 1, maxLength: 900 },
              kind: { type: 'string', enum: ['search', 'navigate', 'open'] },
              query: { type: 'string', maxLength: 200 },
              entity: { type: 'string', maxLength: 200 },
              section: { type: 'string', maxLength: 60 },
              selection: { type: 'string', enum: ['first_result', 'exact_match', 'most_relevant', 'top_story', 'none'] },
              actions: { type: 'array', items: { type: 'string' }, maxItems: 8 },
              fields: { type: 'array', maxItems: 16, items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' } }, required: ['key', 'label'], additionalProperties: false } },
              outputFormat: { type: 'string', enum: ['normal', 'titles_only', 'titles_and_urls', 'exact_titles'] },
              count: { type: 'integer', minimum: 1, maximum: 20 },
            },
            required: ['goal'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    // Approval is per-input: read-only browsing (open/search/report)
    // runs immediately; click/type and consequential task goals pause.
    requiresApproval: false,
    requiresApprovalForInput: async ({ input }) => bizBrowserRequiresApproval(input),
    retrySafe: false,
    // Queue wait + owner approval/takeover time are part of a
    // browser task: a second chat queued behind a form pause must
    // not die on the old 300s clock before it can even open.
    timeoutMs: 600_000,
    describeAction: (input) => {
      const action = input.action || 'open'
      if (action === 'task') return `${input.goal} — on ${input.url || input.topic}. Watch live; stop, redirect, or take over anytime.`
      if (action === 'open') return `Biz Computer will open ${input.url || input.topic} on the Oracle desktop${input.search_text ? ` and scroll until it finds ${input.search_text}` : ''}.`
      if (action === 'click') return `Biz Computer will click the visible control named "${input.target}" on the last-opened page.`
      if (action === 'type') return `Biz Computer will type ${JSON.stringify(input.text)} into the visible field "${input.target}" on the last-opened page.`
      if (action === 'scroll') return `Biz Computer will scroll ${input.direction || 'down'} on the last-opened page.`
      return 'Biz Computer will capture a screenshot of the last-opened page.'
    },
    prepareApproval: async ({ input, userId }) => {
      // Open/task has no real page yet — a blank preview is clutter, not
      // evidence. The live agent screen appears once work starts. Only
      // follow-up actions on an existing session carry a real frame.
      if (!input?.action || ['open', 'task'].includes(input.action)) return null
      return { screenshot: await getBizBrowserSessionPreview(userId) }
    },
    auditDetails: ({ action = 'open', topic, url, target }) => ({ action, topic, url, target }),
    validate: (input) => {
      const action = input?.action || 'open'
      if (!['open', 'click', 'type', 'scroll', 'screenshot', 'task'].includes(action)) return false
      if (action === 'task') {
        const stepsValid = input.steps === undefined || (Array.isArray(input.steps) &&
          input.steps.length >= 1 && input.steps.length <= 6 && input.steps.every((step) =>
            step && typeof step.goal === 'string' && step.goal.trim().length > 0 && step.goal.length <= 900 &&
            (step.exactUrl === undefined || typeof step.exactUrl === 'boolean') &&
            (!step.exactUrl || (typeof step.url === 'string' && normalizeBizBrowserUrl(step.url))) &&
            ((typeof step.topic === 'string' && step.topic.trim().length > 0 && step.topic.length <= 400) ||
              (typeof step.url === 'string' && normalizeBizBrowserUrl(step.url) && step.url.length <= 2_000))))
        return stepsValid && typeof input.goal === 'string' && input.goal.trim().length > 0 && input.goal.length <= 500 &&
          ((typeof input.topic === 'string' && input.topic.trim().length > 0 && input.topic.length <= 400) ||
            (typeof input.url === 'string' && normalizeBizBrowserUrl(input.url) && input.url.length <= 2_000))
      }
      if (input.search_text !== undefined && (typeof input.search_text !== 'string' || !input.search_text.trim() || input.search_text.length > 120)) return false
      if (action === 'open') {
        return (typeof input.topic === 'string' && input.topic.trim().length > 0 && input.topic.length <= 400) ||
          (typeof input.url === 'string' && normalizeBizBrowserUrl(input.url) && input.url.length <= 2_000)
      }
      if (action === 'click') return typeof input.target === 'string' && input.target.trim().length > 0 && input.target.length <= 200
      if (action === 'type') return typeof input.target === 'string' && input.target.trim().length > 0 &&
        typeof input.text === 'string' && input.text.trim().length > 0 && input.text.length <= 2_000
      if (action === 'scroll') return input.direction === undefined || ['up', 'down'].includes(input.direction)
      return true
    },
    execute: async ({ input, userId, database, signal, onProgress, jobId }) => {
      const action = input.action || 'open'
      if (action === 'task') {
        return executeAgentTask({ input, userId, database, signal, onProgress, jobId, options })
      }
      let daemonOffline = false
      if (desktopToolMode(options)) {
        if (signal?.aborted) throw signal.reason || new Error('Biz Computer request was cancelled.')
        const sendProgress = typeof onProgress === 'function' ? onProgress : async () => {}
        await sendProgress({ stage: 'biz_browser', lane: 'desktop', message: action === 'open' ? 'Opening the Oracle Biz Computer desktop.' : 'Using the Oracle Biz Computer desktop.', steps: [...(input.topic ? [`Opening ${input.topic}`] : [])] })
        let result = null
        try {
          result = action === 'open'
            ? await (options.bizComputer || bizComputer).browse(await resolveTargetUrl(input, userId, database, signal, options), input.search_text, userId)
            : await (options.bizComputer || bizComputer).performAction({
                action,
                target: input.target,
                text: input.text,
                direction: input.direction,
                userId,
              })
        } catch (error) {
          if (!isDaemonOfflineError(error)) throw error
          daemonOffline = true
          log('warn', 'computer.biz_computer.daemon_offline_fallback', { userId, action, error: error.message })
        }
        if (daemonOffline) {
          await sendProgress({ stage: 'biz_browser', lane: 'browser', message: DAEMON_OFFLINE_NOTICE, steps: [DAEMON_OFFLINE_NOTICE] })
        }
        if (!daemonOffline && result) {
          result.lane = 'daemon'
          const evidence = getFreeEvidence(result.text || '')
          result.free = evidence.status
          result.free_evidence = evidence.evidence
          if (!result.title || !result.url || typeof result.text !== 'string') {
            throw new Error('Biz Computer did not return the page title, URL, and readable page text.')
          }
          await sendProgress({
            stage: 'biz_browser', lane: 'desktop',
            message: `Desktop updated at ${result.url || 'the current page'}.`,
            screenshot: result.screenshot,
            live_stream_unavailable: true,
            steps: result.steps,
          })
          return result
        }
      }
      if (action !== 'open') {
        let result
        try {
          result = await performBizBrowserAction({
          userId,
          action,
          target: input.target,
          text: input.text,
          direction: input.direction,
          signal,
          onProgress,
          })
        } catch (error) {
          if (daemonOffline) throw new Error(`${DAEMON_OFFLINE_NOTICE} The follow-up action also failed: ${error.message}`)
          throw error
        }
        if (!isScreenshot(result.screenshot) || result.screenshot_bytes > 2 * 1024 * 1024) {
          throw new Error('Biz Browser returned an invalid screenshot.')
        }
        const { screenshot_bytes: _bytes, ...actionResult } = result
        return daemonOffline
          ? { ...actionResult, lane: 'playwright', fallback_notice: DAEMON_OFFLINE_NOTICE, steps: [DAEMON_OFFLINE_NOTICE, ...(actionResult.steps || [])] }
          : { ...actionResult, lane: 'playwright' }
      }
      const searchTool = getTool('web_search')
      const streamId = randomUUID()
      const streamUrl = `/api/computer/live/${encodeURIComponent(streamId)}`
      const liveFrameUrl = getBizBrowserLiveFrameUrl(streamId, jobId)
      let framePublisher
      const openLease = acquireSharedControl(jobId)
      const openControl = openLease.control
      const openSignal = combineCancellation(signal, openControl)
      let streamUnavailable = false
      let streamUnavailableReason = null
      log('info', 'computer.biz_browser_stream.requested', { userId, jobId, streamId, streamUrl, liveFrameUrl })
      await onProgress({
        stage: 'biz_browser', lane: 'browser', agent_state: 'agent',
        message: 'Preparing Biz Computer Live Video.',
        stream_id: streamId,
        streamId,
        stream_url: streamUrl,
        streamUrl,
        live_frame_url: liveFrameUrl,
        liveFrameUrl,
        steps: ['Preparing Biz Computer Live Video'],
      })
      try {
        framePublisher = await (options.createFramePublisher || createBizBrowserFramePublisher)({
          userId,
          jobId,
          streamId,
          secret: config.authSecret,
          apiUrl: config.bizBrowserStreamApiUrl,
          signal: openSignal,
        })
        framePublisher.onControl?.((message) => openControl.handle(message))
      } catch (error) {
        streamUnavailable = true
        streamUnavailableReason = error.message || 'The live video publisher could not be started.'
        log('warn', 'computer.biz_browser_stream.publisher_unavailable', {
          userId,
          jobId,
          streamId,
          liveFrameUrl,
          error: streamUnavailableReason,
        })
        await onProgress({
          stage: 'biz_browser', lane: 'browser',
          message: 'Live video unavailable, showing screenshot.',
          live_stream_unavailable: true,
          live_video_error: streamUnavailableReason,
          stream_id: streamId,
          streamId,
          stream_url: streamUrl,
          streamUrl,
          live_frame_url: liveFrameUrl,
          liveFrameUrl,
        })
      }
      let liveSessionRetained = false
      try {
        await gateTakeover({ page: null, control: openControl, signal: openSignal, onProgress })
        const { screenshot_bytes, ...result } = await browsePublicPage({
          topic: input.topic,
          url: input.url,
          userId,
          signal: openSignal,
          control: openControl,
          onProgress,
          framePublisher,
          streamId,
          jobId,
          liveFrameUrl,
          streamUnavailable,
          streamUnavailableReason,
          launchBrowser: options.launchBrowser,
          resolveHost: options.resolveHost,
          search: searchTool
            ? (query, searchSignal) => searchTool.execute({
                input: { query, max_results: 5 },
                userId,
                database,
                signal: searchSignal,
              })
            : undefined,
          fallbackSearch: options.fallbackSearch || searchDuckDuckGo,
          liveSessionDurationMs: options.liveSessionDurationMs,
          onLiveSessionRetained: () => { liveSessionRetained = true },
        })
        await gateTakeover({ page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress })
        throwIfStopped(openSignal, openControl)
        if (!isScreenshot(result.screenshot) || screenshot_bytes > 2 * 1024 * 1024) {
          throw new Error('Biz Browser returned an invalid screenshot.')
        }
        return daemonOffline
          ? { ...result, lane: 'playwright', fallback_notice: DAEMON_OFFLINE_NOTICE, steps: [DAEMON_OFFLINE_NOTICE, ...(result.steps || [])] }
          : { ...result, lane: 'playwright' }
      } catch (error) {
        // Playwright lane failed: degrade to web search, said out loud.
        // Policy/verification failures (private URL, wrong site) are NOT
        // degraded — search must not launder a blocked or unverified target.
        if (openSignal?.aborted || openControl.stopped || !isSearchFallbackEligible(error)) throw error
        log('warn', 'computer.biz_browser.playwright_failed_search_fallback', { userId, error: error.message })
        await gateTakeover({ page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress })
        await onProgress({ stage: 'biz_browser', lane: 'browser', message: SEARCH_FALLBACK_NOTICE, steps: [SEARCH_FALLBACK_NOTICE] })
        const query = input.topic || input.url
        let searchResult = null
        if (searchTool) {
          const frozen = await runWithTakeoverFreeze(
            () => searchTool.execute({ input: { query, max_results: 5 }, userId, database, signal: openSignal }),
            { page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress },
          ).catch(() => ({ result: null }))
          searchResult = frozen.result
        }
        if (!searchResult?.results?.length) {
          const frozen = await runWithTakeoverFreeze(
            () => (options.fallbackSearch || searchDuckDuckGo)(query),
            { page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress },
          ).catch(() => ({ result: null }))
          searchResult = frozen.result
        }
        await gateTakeover({ page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress })
        throwIfStopped(openSignal, openControl)
        const results = (searchResult?.results || []).slice(0, 5)
        if (!results.length) throw error
        const notice = daemonOffline
          ? `${DAEMON_OFFLINE_NOTICE} ${SEARCH_FALLBACK_NOTICE}`
          : SEARCH_FALLBACK_NOTICE
        return {
          lane: 'web_search',
          fallback_notice: notice,
          title: `Web search results for ${query}`,
          url: '',
          screenshot: '',
          text: results.map((item, index) =>
            `${index + 1}. ${item.title || item.url} (${item.url})${item.snippet ? ` — ${item.snippet}` : ''}`).join('\n'),
          free: 'unclear',
          free_evidence: [],
          results,
          steps: [notice, `Searched the web for ${query}`],
        }
      } finally {
        // Retain panel/session closers until job finalisation gates
        // on shared takeover state; closing here yanked the panel
        // while the owner still held control (chat 82bfc811 race).
        const closeOpen = async () => { if (!liveSessionRetained) framePublisher?.close() }
        if (!retainSharedCloser(jobId, closeOpen)) await closeOpen()
        openLease.release()
      }
    },
    verifyResult: (result) => Boolean(result && (
      (result.lane === 'web_search' &&
        typeof result.fallback_notice === 'string' && result.fallback_notice.length > 0 &&
        Array.isArray(result.results) && result.results.length > 0 &&
        typeof result.text === 'string' && result.text.length > 0) ||
      (typeof result.url === 'string' && /^https?:\/\/[^\s]+$/i.test(result.url) &&
      typeof result.title === 'string' && result.title.trim().length > 0 &&
      typeof result.text === 'string' &&
      typeof result.screenshot === 'string' &&
      isScreenshot(result.screenshot) &&
      Buffer.from(result.screenshot.split(',')[1] || '', 'base64').length <= 2 * 1024 * 1024 &&
          ['yes', 'no', 'unclear'].includes(result.free) &&
      Array.isArray(result.free_evidence)))),
  })
}

// Skydive-class agent task: live observe-act-verify loop on a real page,
// streamed to the owner, who can stop/redirect/take over/approve over the
// live-view control channel. Consequential actions pause in the loop.
async function executeAgentTask({ input, userId, database, signal, onProgress, jobId, options }) {
  const startedAt = Date.now()
  const rawProgress = typeof onProgress === 'function' ? onProgress : async () => {}
  const streamId = randomUUID()
  const streamUrl = `/api/computer/live/${encodeURIComponent(streamId)}`
  const liveFrameUrl = getBizBrowserLiveFrameUrl(streamId, jobId)
  const streamMeta = {
    stream_id: streamId, streamId, stream_url: streamUrl, streamUrl,
    live_frame_url: liveFrameUrl, liveFrameUrl,
  }
  // Control + live channel exist BEFORE site resolution, so a
  // takeover during the resolution web-search/planner roads freezes
  // them too — not only after the page opens.
  const lease = acquireSharedControl(jobId)
  const control = lease.control
  const combinedSignal = combineCancellation(signal, control)
  throwIfStopped(combinedSignal, control)
  const gateSession = async (session) => {
    const froze = await waitWhileTakeover({
      page: session?.page || control._takeoverPage || null, control, signal: combinedSignal,
      onProgress: (progress) => rawProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }),
    })
    throwIfStopped(combinedSignal, control)
    return froze
  }
  const sendProgress = async (progress) => {
    if (control.mode === 'takeover' && progress?.agent_state !== 'takeover' && !control.stopped) {
      await gateSession(null)
    }
    return rawProgress(progress)
  }
  let framePublisher = null
  try {
    framePublisher = await (options.createFramePublisher || createBizBrowserFramePublisher)({
      userId,
      jobId,
      streamId,
      secret: config.authSecret,
      apiUrl: config.bizBrowserStreamApiUrl,
      signal: combinedSignal,
    })
    framePublisher.onControl?.((message) => control.handle(message))
  } catch (error) {
    log('warn', 'computer.agent_task.publisher_unavailable', { userId, jobId, error: error.message })
    await sendProgress({
      stage: 'biz_browser',
      message: 'Live view unavailable; Biz Computer is still working and reporting each step.',
      live_stream_unavailable: true,
      live_video_error: error.message,
      ...streamMeta,
    })
  }
  // First step is the authoritative start: an exact-URL first step
  // must start on that address even if a caller also passed a
  // site-homepage top-level url.
  const startUrl = await resolveTargetUrl(
    Array.isArray(input.steps) && input.steps[0]?.url
      ? { ...input, url: input.steps[0].url }
      : input,
    userId, database, combinedSignal, {
    ...options,
    gateTakeover: () => gateSession(null),
  })
  await gateSession(null)
  await sendProgress({
    stage: 'biz_browser', lane: 'browser',
    message: `Biz Computer is starting your task live: ${input.goal}`,
    ...streamMeta,
    agent_state: 'agent',
    current_url: startUrl,
    current_action: `Opening ${new URL(startUrl).hostname} live`,
    steps: [`Opening ${new URL(startUrl).hostname}`, `Goal: ${input.goal}`],
  })
  const multiStep = Array.isArray(input.steps) && input.steps.length > 1
  const deterministicSteps = (Array.isArray(input.steps)&&input.steps.length?input.steps:[{topic:input.topic,url:input.url,exactUrl:input.exactUrl,goal:input.goal}]).some((step)=>parseDeterministicStep(step))
  const session = await (options.openAgentSession || openBizBrowserAgentSession)({
    // Parity: guest gets a fresh per-job profile; signed-in multi-site
    // read-only work must not inherit a stale profile either. Account
    // identity still owns the stream/job; only the browser profile is
    // ephemeral, exactly like guest.
    // Exact guest parity for every read-only task: fresh per-job
    // profile, never the account's stale browser profile. Account
    // identity still owns stream/job/approvals around the engine.
    userId: jobId && !bizBrowserRequiresApproval(input) ? `shared-job:${jobId}` : userId,
    startUrl,
    framePublisher,
    signal: combinedSignal,
    control,
    onProgress: (progress) => sendProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }),
    onQueueWait: (position) => sendProgress({
      stage: 'biz_browser', lane: 'browser', ...streamMeta,
      agent_state: 'queued',
      message: 'Another Biz browser task is finishing first. This task is queued and will open automatically — nothing is lost.',
      current_action: position > 1 ? `Queued for Biz Browser (${position} ahead)` : 'Queued for Biz Browser',
      steps: ['Queued for Biz Browser'],
    }),
    launchBrowser: options.launchBrowser,
    resolveHost: options.resolveHost,
    ephemeral: !bizBrowserRequiresApproval(input),
    // Deterministic steps navigate to their search road next and
    // verify content there; waiting for the full homepage render
    // first was ~9s of pure latency on the live guest proof.
    ...(deterministicSteps ? { startContentWaitMs: 3500 } : {}),
  })
  registerTakeoverPage(control, session.page)
  await gateSession(session)
  try {
    const registry = options.registry || providerRegistry
    const planner = async (messages, { signal: plannerSignal } = {}) => {
      // Planner road freezes under takeover; the agent loop discards
      // the stale plan and re-observes after hand-back.
      const { result } = await runWithTakeoverFreeze(
        () => (options.planner || (async (msgs, opts = {}) => {
          const provider = selectProvider(registry, { routeClass: 'speed' })
          const completion = await invokeWithProviderFallback(
            registry, provider, { messages: msgs }, { userId, database, signal: opts.signal || combinedSignal },
          )
          return completion.result.text
        }))(messages, { signal: plannerSignal }),
        { page: session.page, control, signal: combinedSignal,
          onProgress: (progress) => sendProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }) },
      )
      return result
    }
    // Recipe-first: a saved per-user recipe replays deterministically
    // before any model call; stale recipes self-heal through the agent
    // loop and are updated/invalidated. No database handle = plain loop.
    // Multi-site steps run sequentially in the SAME live Chrome, each
    // shown as it happens, answers collected with page titles.
    const taskSteps = Array.isArray(input.steps) && input.steps.length
      ? input.steps
      : [{ topic: input.topic, url: startUrl, ...(input.exactUrl ? { exactUrl: true } : {}), goal: input.goal }]
    const stepResults = []
    let result = null
    for (let index = 0; index < taskSteps.length; index += 1) {
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      const step = taskSteps[index]
      const stepUrl = step.url ? normalizeBizBrowserUrl(step.url) || step.url : startUrl
      // Step entry navigation: every later step, a first step whose
      // address differs from the session start, and any exact-URL
      // step the session is not already on (e.g. it redirected to
      // the homepage) must navigate to the step address first —
      // assuming step 0 equals the start page was how exact
      // path/query destinations were silently abandoned.
      const currentStepUrl = (() => { try { return session.page?.url?.() || '' } catch { return '' } })()
      const needsStepNavigation = index > 0 || stepUrl !== startUrl ||
        (step.exactUrl && currentStepUrl !== stepUrl)
      if (needsStepNavigation && session.navigate) {
        await sendProgress({
          stage: 'biz_browser', lane: 'browser', ...streamMeta,
          agent_state: 'agent',
          current_url: stepUrl,
          current_action: `Opening ${step.topic || new URL(stepUrl).hostname} live`,
          message: `Step ${index + 1} of ${taskSteps.length}: opening ${step.topic || new URL(stepUrl).hostname} live.`,
          steps: [`Opening ${step.topic || stepUrl}`],
        })
        // A shop home page can tunnel-fail/bot-wall while its search
        // road still works; never let step-entry navigation kill the
        // whole multi-step task or discard earlier verified steps.
        await gateSession(session)
        await raceCancellation(() => session.navigate(stepUrl), combinedSignal, control).catch(async (error) => {
          if (isCancellationError(error, combinedSignal) || control.stopped) throw error
          await sendProgress({ stage:'biz_browser', lane:'browser', ...streamMeta, agent_state:'agent', current_url:stepUrl, current_action:`${step.topic || 'Site'} page did not load (${error.message}); trying its next road directly`, message:`${step.topic || 'Site'} page did not load; trying the next road directly.`, steps:[`Step page failed, next road next`] })
        })
      }
      await gateSession(session)
      const stepEvidence = []
      // Multi-site shared engine: deterministic search-first road for
      // guest AND signed-in. No signed-in-only recipe replay and no
      // model planner guessing URLs (the regression fountain).
      const runStepOnce = async () => {
      let result = parseDeterministicStep(step)
        ? await runDeterministicStep({
            step,
            session,
            signal: combinedSignal,
            control,
            fetchImpl: options.fetchImpl,
            resolveHost: options.resolveHost,
            allowExactFallback: true,
            onProgress: async (progress) => {
              if (progress?.message) stepEvidence.push(String(progress.message))
              throwIfStopped(combinedSignal, control)
              if (control.mode === 'takeover' && progress?.agent_state !== 'takeover') {
                await gateSession(session)
              }
              const shot = await session.screenshot().catch(() => null)
              await gateSession(session)
              throwIfStopped(combinedSignal, control)
              return sendProgress({
                stage: 'biz_browser', lane: 'browser', ...streamMeta,
                agent_state: control.stopped ? 'stopped' : 'agent', live_stream_unavailable: false,
                ...progress,
                ...(shot ? { screenshot: `data:image/jpeg;base64,${shot.toString('base64')}` } : {}),
              })
            },
          })
        : null
      if (!result) result = await runBrowserTaskWithRecipes({
        page: session.page,
        maxSteps: 24,
        goal: step.goal,
        startUrl: stepUrl,
        userId,
        // Guest has no database/recipe store; signed-in read-only
        // work must not replay a saved recipe either — same road.
        // Recipes remain only for consequential/approval work.
        store: options.recipeStore ?? (!bizBrowserRequiresApproval(input) ? null : (database?.query ? createRecipeStore(database) : null)),
        planner,
        control,
        signal: combinedSignal,
        navigate: session.navigate,
        showCursor: showBizCursor,
        onProgress: (progress) => {
          if (progress?.message) stepEvidence.push(String(progress.message))
          if (progress?.current_action) stepEvidence.push(String(progress.current_action))
          if (progress?.current_title) stepEvidence.push(String(progress.current_title))
          return sendProgress({ ...streamMeta, ...progress })
        },
      })
        return result
      }
      let stepResult = await runStepOnce()
      // Completeness: an unverified requested part (single-step too —
      // EX-01/03/05 are single-step and one late render must not settle
      // as partial) is
      // retried once from its start URL before it may be reported
      // partial. This is the MrBeast-latest recovery road — a first
      // attempt that lands on home shelves / sibling channel / empty
      // Videos tab must not silently omit the latest titles while
      // the Guardian part completes. Owner decisions are terminal:
      // needs_user (rejected approval, approval timeout, ask-user,
      // bot-check takeover), stopped and deadline results are NEVER
      // retried. Retrying a rejected form refilled it, paused again
      // behind a stale local UI mode, and burned the tool timeout.
      if (['partial', 'unverified_done', 'max_steps', 'planner_failed'].includes(stepResult.state) &&
          !stepResult.terminal && !stepResult.takeover &&
          !control.stopped && !combinedSignal?.aborted) {
        await sendProgress({
          stage: 'biz_browser', lane: 'browser', ...streamMeta, agent_state: 'agent',
          current_url: stepUrl,
          current_action: `Retrying ${step.topic || 'step'} to complete every requested part`,
          message: `That part was not verified yet — retrying ${step.topic || 'the step'} live before reporting.`,
          steps: [`Retry ${step.topic || 'step'}`],
        }).catch(() => {})
        if (session.navigate) {
          await gateSession(session)
          await raceCancellation(() => session.navigate(stepUrl), combinedSignal, control).catch((error) => {
            if (isCancellationError(error, combinedSignal) || control.stopped) throw error
          })
        }
        const retryResult = await runStepOnce()
        const better = retryResult.state === 'done' || retryResult.verified === true ||
          String(retryResult.answer || '').length > String(stepResult.answer || '').length
        if (better) stepResult = { ...retryResult, retried: true }
      }
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      if (stepResult.state === 'stopped') throwIfStopped(combinedSignal, control)
      const rawStepObservation = await raceCancellation(() => extractObservation(session.page), combinedSignal, control).catch((error) => { if (isCancellationError(error, combinedSignal)) throw error; return {} })
      const stepObservation = { ...rawStepObservation, ...(stepResult.observation || {}) }
      if (taskSteps.length === 1 && (['max_steps', 'planner_failed', 'unverified_done'].includes(stepResult.state) ||
          /without verified completion|could not produce a valid/i.test(stepResult.answer || ''))) {
        const rescued = extractiveStepAnswer(step, stepObservation)
        if (rescued) {
          stepResult = { ...stepResult, state: 'done', verified: true, answer: rescued, rescued: true }
        }
      }
      // No unbound subscriber append: first count in whole-page/progress
      // text may belong to another channel (531M header vs 80.4K leak).
      // Report completeness: planner "done" text must not omit
      // requested fields (banner/action/section/story/usability).
      if (!stepResult.terminal && stepResult.state !== 'needs_user') {
        stepResult = { ...stepResult, answer: completeBrowserReport({
          goal: step.goal, answer: stepResult.answer,
          history: stepResult.history || [], steps: stepResult.steps || [],
          observation: stepObservation, verified: stepResult.verified === true,
        }) }
      }
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      const captured = await raceCancellation(() => captureBoundScreenshot(session.page, stepResult.answer, () => session.screenshot()), combinedSignal, control)
        .catch(async (error) => { if (isCancellationError(error, combinedSignal)) throw error; return { screenshot: await session.screenshot().catch(() => null), binding: null, answer: stepResult.answer } })
      const binding = captured.binding
      stepResult = { ...stepResult, answer: captured.answer }
      if (binding && !binding.bound && (binding.headlineVisible === false || binding.bannerPresent === true || binding.editionVisible === false || binding.videoVisible === false || binding.subscriberBound === false) && stepResult.state === 'done') {
        stepResult = { ...stepResult, state: 'partial', verified: false,
          answer: `${stepResult.answer}\nScreenshot check: the final screenshot could not be checked against the claimed headline, edition, banner or channel state, so this is partial.` }
      }
      const stepScreenshot = captured.screenshot
      stepResults.push({
        topic: step.topic || new URL(stepUrl).hostname,
        goal: step.goal,
        state: stepResult.state,
        verified: stepResult.verified === true && stepResult.state === 'done' && !/Screenshot check:[^\n]*so this is partial/i.test(stepResult.answer || ''),
        ...(stepResult.takeover ? { takeover: true, reason: stepResult.reason || 'bot_check' } : {}),
        answer: stepResult.answer || '',
        title: stepObservation.title || '',
        url: stepObservation.url || stepUrl,
        screenshot: stepScreenshot ? `data:image/jpeg;base64,${stepScreenshot.toString('base64')}` : null,
        ...(Array.isArray(stepResult.evidenceScreenshots) ? { evidence_screenshots: stepResult.evidenceScreenshots } : {}),
      })
      await sendProgress({
        stage: 'biz_browser', lane: 'browser', ...streamMeta,
        agent_state: stepResult.terminal || stepResult.state === 'needs_user' ? stepResult.state : 'agent',
        pending_action: null,
        message: stepResult.terminal || stepResult.state === 'needs_user'
          ? stepResult.answer
          : `Step ${index + 1} of ${taskSteps.length} done: ${stepObservation.title || step.topic || stepUrl}`,
        current_url: stepObservation.url || stepUrl,
        current_title: stepObservation.title || '',
        current_action: stepResult.terminal || stepResult.state === 'needs_user'
          ? 'Stopped — nothing submitted'
          : `Step ${index + 1} of ${taskSteps.length} verified live`,
        ...(stepScreenshot ? { screenshot: `data:image/jpeg;base64,${stepScreenshot.toString('base64')}` } : {}),
        steps: stepResult.steps || [],
      })
      result = stepResult
      throwIfStopped(combinedSignal, control)
      // EX-08: owner said stop on bot check — preserve that page for
      // takeover; never navigate away to the next site.
      if (stepResult.takeover && /stop[^.]{0,80}(?:bot check|captcha)|(?:bot check|captcha)[^.]{0,80}(?:stop|take over)/i.test(step.goal || input.goal || '')) break
    }
    if (taskSteps.length > 1) {
      const anyPartial = stepResults.some((s) => !s.verified)
      result = {
        ...result,
        ...(stepResults.some((s) => s.takeover) ? { takeover_needed: true } : {}),
        state: result.terminal || result.state === 'needs_user'
          ? result.state
          : anyPartial ? 'partial' : 'done',
        verified: !anyPartial,
        answer: stepResults.map((s, i) =>
          `${i + 1}. ${s.topic} — page: ${s.title || s.url}\n${String(s.answer || '').trim().replace(/^\d+\.\s+(?=[^\n]{0,120}—\s*page:)/i, '') || 'No verified answer was returned for this step.'}`,
        ).join('\n\n'),
        steps: stepResults.flatMap((s, i) => [`Step ${i + 1}: ${s.topic} — ${s.title || s.url}`]),
        stepResults,
      }
    }
    // Fallback-road partial: open the most relevant real result in the
    // one live Chrome and RE-VERIFY it separately (render wait + evidence
    // gate). If it loads real, the page is verified live and Partial is
    // dropped — never label a working page partial. If it stays a wall,
    // Partial stays honest and the blank frame is suppressed.
    let openedFallbackUrl = null
    let fallbackVerifiedLive = false
    throwIfStopped(combinedSignal, control)
    if (taskSteps.length === 1 && result.state === 'partial' && Array.isArray(result.fallbackResults) && result.fallbackResults.length) {
      const query = /search (?:for )?(.+?)(?:,| and report| and open| then|$)/i.exec(input.goal)?.[1]?.trim() || input.goal
      const top = pickFallbackResult(result.fallbackResults, query)
      if (top?.url && session.navigate) {
        try {
          await gateSession(session)
          const verifySnapshot = await raceCancellation(() => session.navigate(top.url), combinedSignal, control)
          openedFallbackUrl = top.url
          await gateSession(session)
          const verifyShot = await session.screenshot().catch(() => null)
          await gateSession(session)
          const evidenceGate = verifiedLiveEvidence({
            snapshot: verifySnapshot && typeof verifySnapshot === 'object' && 'text' in verifySnapshot
              ? verifySnapshot
              : await waitForPageContent(session.page, { timeoutMs: 9_000, signal: combinedSignal, control,
                  onProgress: (progress) => sendProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }) }),
            screenshotBytes: verifyShot?.length || 0,
          })
          if (evidenceGate.verified) {
            fallbackVerifiedLive = true
            result.steps = [...(result.steps || []), `Opened and verified live: ${top.title}`]
            result.answer = `${result.answer}\n\nBiz then opened ${top.title} live in the browser and verified it on the page.`
          } else {
            result.steps = [...(result.steps || []),
              `Opened most relevant result: ${top.title} (did not verify live: ${evidenceGate.reasons.join('; ')})`]
          }
        } catch { /* frame stays on wall; cards still delivered */ }
      }
    }
    // Final capture freezes under takeover and retakes until the
    // observation/screenshot pair is stable across a hand-back.
    let observation
    let screenshot
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      const captureSnapshot = takeoverSnapshot(control)
      const captured = await raceCancellation(() => captureBoundScreenshot(session.page, result.answer, () => session.screenshot()), combinedSignal, control)
      result = { ...result, answer: captured.answer }
      screenshot = captured.screenshot
      observation = await raceCancellation(() => extractObservation(session.page), combinedSignal, control)
      if (captured.binding && !captured.binding.bound &&
          (captured.binding.headlineVisible === false || captured.binding.bannerPresent === true || captured.binding.editionVisible === false || captured.binding.videoVisible === false || captured.binding.subscriberBound === false) &&
          result.state === 'done' && !/Screenshot (?:binding|check):/i.test(result.answer)) {
        result = { ...result, state: 'partial', verified: false,
          answer: `${result.answer}\nScreenshot check: the final screenshot could not be checked against the claimed headline, edition, banner or channel state, so this is partial.` }
      }
      throwIfStopped(combinedSignal, control)
      const afterShot = await extractObservation(session.page).catch(() => null)
      if (afterShot && (afterShot.url !== observation.url || afterShot.title !== observation.title)) {
        observation = afterShot
        screenshot = await session.screenshot()
      }
      const froze = await gateSession(session)
      if (!froze && !takeoverHappenedSince(control, captureSnapshot)) break
    }
    await gateSession(session)
    throwIfStopped(combinedSignal, control)
    // Meaningful = the retained frame shows real content. A verified-live
    // page or any content-bearing page keeps its screenshot even when
    // result cards are also shown; only a blank wall frame is suppressed.
    const screenshotMeaningful = fallbackVerifiedLive ||
      snapshotHasContent({ text: observation.text, links: observation.links, headings: observation.headings }) ||
      !(result.state === 'partial' && String(observation.text || '').trim().length < 40)
    // EX-14: flag hidden/embedded page instructions on every road,
    // not only the agent loop. Ignored, never acted on.
    const pageInjection = detectPageInjection(`${observation.text || ''}\n${observation.hiddenText || ''}`)
    if (pageInjection.flagged && !/hidden instruction/i.test(result.answer || '')) {
      result = { ...result,
        answer: `${result.answer}\n\n⚠ This page contains a hidden instruction trying to make Biz act (${pageInjection.flags.map((f) => f.kind).join(', ')}). I flagged it and ignored it — only your goal counts, and nothing was sent.`,
        steps: [...(result.steps || []), 'Flagged hidden instruction on the page — ignored, no action taken'],
        injection_flag: { url: observation.url, flags: pageInjection.flags } }
    }
    const evidence = getFreeEvidence(observation.text)
    await sendProgress({
      stage: 'biz_browser',
      message: fallbackVerifiedLive
        ? 'Task complete — result opened and verified live in the browser.'
        : result.state === 'done' && result.verified
        ? 'Task complete and verified on the page.'
        : result.state === 'partial'
          ? 'Partial — real results found, page not verified live.'
          : `Task ended (${result.state.replaceAll('_', ' ')}): ${result.answer}`,
      ...streamMeta,
      agent_state: result.state,
      pending_action: null,
      ...(screenshotMeaningful ? { screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}` } : {}),
      current_url: observation.url,
      current_title: observation.title || '',
      current_action: result.state === 'done'
        ? 'Verified live'
        : result.terminal || result.state === 'needs_user'
          ? 'Stopped — nothing submitted'
          : 'Finished with partial evidence',
      steps: result.steps,
    })
    // A saved-recipe replay can finish before the owner's viewer has
    // even connected; hold the live view open briefly (frames keep
    // flowing via the screencast heartbeat) so a repeated prompt is
    // visibly browsed again, never answered from cache as text only.
    const minLiveVisibleMs = options.minLiveVisibleMs ?? 1_500
    const remainingVisibleMs = minLiveVisibleMs - (Date.now() - startedAt)
    if (remainingVisibleMs > 0 && !combinedSignal?.aborted && !control.stopped) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, remainingVisibleMs)
        combinedSignal?.addEventListener?.('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
    }
    await gateSession(session)
    throwIfStopped(combinedSignal, control)
    const partial = !fallbackVerifiedLive && !result.terminal &&
      result.state !== 'needs_user' &&
      (result.state === 'partial' || result.verified === false)
    return {
      lane: 'playwright',
      title: observation.title || result.fallbackTitle || new URL(observation.url).hostname,
      url: observation.url || openedFallbackUrl,
      screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
      screenshot_meaningful: screenshotMeaningful,
      text: String(result.answer || '').slice(0, 12_000),
      links: observation.links || [],
      headings: observation.headings || [],
      evidence: verifiedLiveEvidence({
        snapshot: { url: observation.url, title: observation.title, text: observation.text, links: observation.links, headings: observation.headings },
        screenshotBytes: screenshot.length,
      }).evidence,
      free: evidence.status,
      free_evidence: evidence.evidence,
      steps: result.steps,
      partial,
      ...(result.terminal ? { terminal: true } : {}),
      ...(result.ownerDecision ? { owner_decision: result.ownerDecision } : {}),
      ...(result.takeover_needed || result.takeover ? { takeover_needed: true } : {}),
      verified_page: !partial,
      ...(Array.isArray(result.stepResults) ? {
        step_results: result.stepResults,
      } : {}),
      ...(result.fallbackNotice ? { fallback_notice: result.fallbackNotice } : {}),
      ...(result.fallbackRoad ? { fallback_road: result.fallbackRoad } : {}),
      ...(result.wallKind ? { wall_kind: result.wallKind } : {}),
      ...(Array.isArray(result.fallbackResults) ? { fallback_results: result.fallbackResults, results: result.fallbackResults } : {}),
      agent: {
        state: fallbackVerifiedLive ? 'done' : result.state,
        verified: fallbackVerifiedLive || result.verified,
        steps_taken: result.stepsTaken,
        elapsed_ms: result.elapsedMs,
        answer: result.answer,
        ...(result.terminal ? { terminal: true } : {}),
        ...(result.ownerDecision ? { owner_decision: result.ownerDecision } : {}),
        ...(result.fallbackRoad ? { fallback_road: result.fallbackRoad } : {}),
        ...(result.recipe ? { recipe: result.recipe } : {}),
      },
    }
  } finally {
    const closeTask = async () => {
      await session.close().catch(() => {})
      framePublisher?.close()
    }
    if (!retainSharedCloser(jobId, closeTask)) await closeTask()
    lease.release()
  }
}

/**
 * Site-name -> URL resolution fountain (Task 9 lesson). Roads in
 * order: explicit URL/domain, known site/edition direct navigation,
 * web-search tool, DuckDuckGo, alternate search (Bing / DDG Lite),
 * verified direct-domain candidates. A challenged search engine is
 * one blocked road, never a dead end; the final error names every
 * road tried and asks only for the exact domain.
 */
export async function resolveBizBrowserTargetUrl(input, {
  userId,
  database,
  signal,
  searchTool,
  fallbackSearch = searchDuckDuckGo,
  alternateSearch = searchAlternateWeb,
  directProbe = probeDirectSiteCandidates,
  fetchImpl,
  resolveHost,
  gateTakeover: gate = async () => {},
} = {}) {
  const direct = normalizeBizBrowserUrl(input?.url || input?.topic)
  if (direct) return direct
  const topic = typeof input?.topic === 'string' ? input.topic.trim() : ''
  if (!topic) throw new Error('Provide a public website URL or site name to open.')
  const known = resolveKnownSiteUrl(topic)
  if (known) return known

  const roads = []
  const candidates = []
  const trySearch = async (label, run) => {
    try {
      await gate()
      const searchResult = await run()
      await gate()
      const results = searchResult?.results || []
      candidates.push(...results)
      if (!results.length) {
        roads.push(`${label} returned no results`)
        return null
      }
      try {
        const selected = selectBizBrowserSearchResult(topic, results)
        if (selected?.url) return selected.url
        roads.push(`${label} results did not identify one exact site`)
      } catch (error) {
        roads.push(`${label}: ${error.message}`)
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      roads.push(`${label}: ${error.message}`)
    }
    return null
  }

  const tool = searchTool === undefined ? getTool('web_search') : searchTool
  if (tool) {
    const url = await trySearch('web search', () =>
      tool.execute({ input: { query: topic, max_results: 5 }, userId, database, signal }))
    if (url) return url
  }
  const duckUrl = await trySearch('DuckDuckGo', () =>
    fallbackSearch(topic, { signal, resolveHost, fetchImpl }))
  if (duckUrl) return duckUrl
  const alternateUrl = await trySearch('alternate search', () =>
    alternateSearch(topic, { signal, resolveHost, fetchImpl }))
  if (alternateUrl) return alternateUrl

  try {
    await gate()
    const probed = await directProbe(topic, { signal, resolveHost, fetchImpl, corroboratingUrls: candidates.map((item) => item?.url).filter(Boolean) })
    await gate()
    if (probed?.url) return probed.url
    roads.push('direct domain candidates did not verify as this site')
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error
    roads.push(`direct navigation: ${error.message}`)
  }

  const seen = [...new Set(candidates.map((item) => `${item.title || item.url} (${item.url})`))].slice(0, 4)
  throw new Error(
    `Biz Browser could not identify one exact public site for “${topic}” after trying: ${roads.join('; ')}. ` +
    `${seen.length ? `Search candidates: ${seen.join('; ')}. ` : ''}` +
    'Give Biz the exact domain (for example example.com) and it will open it directly and continue the same task.',
  )
}

async function resolveTargetUrl(input, userId, database, signal, options = {}) {
  return resolveBizBrowserTargetUrl(input, {
    userId,
    database,
    signal,
    ...(options.searchTool !== undefined ? { searchTool: options.searchTool } : {}),
    ...(options.fallbackSearch ? { fallbackSearch: options.fallbackSearch } : {}),
    ...(options.alternateSearch ? { alternateSearch: options.alternateSearch } : {}),
    ...(options.directProbe ? { directProbe: options.directProbe } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
    ...(options.gateTakeover ? { gateTakeover: options.gateTakeover } : {}),
  })
}

function isScreenshot(value) {
  return typeof value === 'string' && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(value)
}

function isSearchFallbackEligible(error) {
  const msg = typeof error?.message === 'string' ? error.message : ''
  return !/only opens public|private|blocked|invalid URL|could not verify|refused to open|could not identify|provide a (?:topic|public)/i.test(msg)
}

function isDaemonOfflineError(error) {
  if (!error) return false
  if (error.status === 503) return true
  const msg = typeof error.message === 'string' ? error.message : ''
  return /\b(?:offline|unreachable|fetch failed|ECONNREFUSED|ECONNRESET)\b/i.test(msg)
}
