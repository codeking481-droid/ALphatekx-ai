import test from 'node:test'
import assert from 'node:assert/strict'
import { extractVisibleHeadingsInPage, readVisibleHeadings } from './visible-heading.js'

function heading(text, {
  tag = 'H1', rect = { width: 600, height: 40, left: 0, right: 600, top: 0, bottom: 40 },
  style = {}, hiddenAncestor = false, parentStyle = null,
} = {}) {
  const parent = parentStyle
    ? { parentElement: null, style: parentStyle }
    : null
  return {
    tagName: tag,
    innerText: text,
    parentElement: parent,
    style: {
      display: 'block', visibility: 'visible', opacity: '1',
      fontSize: '32px', color: 'rgb(0, 0, 0)', clip: 'auto', clipPath: 'none',
      contentVisibility: 'visible', ...style,
    },
    getBoundingClientRect: () => rect,
    closest: () => (hiddenAncestor ? {} : null),
  }
}

function installPage(nodes) {
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    getComputedStyle: globalThis.getComputedStyle,
  }
  globalThis.document = {
    documentElement: { scrollWidth: 1200 },
    querySelectorAll: (selector) => nodes.filter((node) =>
      selector.split(',').map((part) => part.trim().toUpperCase()).includes(node.tagName)),
  }
  globalThis.window = { innerWidth: 1200, innerHeight: 800, scrollY: 0 }
  globalThis.getComputedStyle = (node) => node.style
  return () => Object.assign(globalThis, previous)
}

test('visible heading extraction excludes hidden clones and picks first visible h1', () => {
  const restore = installPage([
    heading('Hidden SEO headline', { style: { display: 'none' } }),
    heading('Opacity headline', { style: { opacity: '0' } }),
    heading('Aria hidden headline', { hiddenAncestor: true }),
    heading('Screen reader only', {
      rect: { width: 1, height: 1, left: 0, right: 1, top: 0, bottom: 1 },
    }),
    heading('Off canvas clone', {
      rect: { width: 600, height: 40, left: -9999, right: -9399, top: 0, bottom: 40 },
    }),
    heading('Transparent headline', { style: { color: 'transparent' } }),
    heading('Parent hidden headline', {
      parentStyle: {
        display: 'block', visibility: 'hidden', opacity: '1',
        fontSize: '16px', color: 'rgb(0,0,0)',
      },
    }),
    heading('Real visible headline'),
    heading('Visible section', { tag: 'H2' }),
    heading('Below the fold section', {
      tag: 'H2',
      rect: { width: 600, height: 30, left: 0, right: 600, top: 2400, bottom: 2430 },
    }),
  ])
  try {
    const result = extractVisibleHeadingsInPage({})
    assert.equal(result.h1, 'Real visible headline')
    assert.deepEqual(result.headings, [
      'Real visible headline',
      'Visible section',
      'Below the fold section',
    ])
  } finally {
    restore()
  }
})

test('readVisibleHeadings returns null for non-page fakes instead of inventing headings', async () => {
  assert.equal(await readVisibleHeadings(null), null)
  assert.equal(await readVisibleHeadings({ evaluate: async () => ({ text: 'x' }) }), null)
  assert.deepEqual(
    await readVisibleHeadings({ evaluate: async () => ({ headings: ['A'], h1: 'A' }) }),
    { headings: ['A'], h1: 'A' },
  )
})
