import test from 'node:test'
import assert from 'node:assert/strict'
import { broadenWebSearchQueries, mergeWebSearchResults, filterWebSearchResults, parseWebSearchOutputRequest, normalizeWebSearchQuery } from './web-search-recovery.js'

test('broadening removes phrase quotes and restrictive operators, keeps apostrophes', () => {
  assert.deepEqual(broadenWebSearchQueries('"deep sea volcanoes"'), ['"deep sea volcanoes"', 'deep sea volcanoes'])
  assert.deepEqual(broadenWebSearchQueries(`site:example.org "children's tides" filetype:pdf`),
    [`site:example.org "children's tides" filetype:pdf`, `site:example.org children's tides filetype:pdf`, `children's tides`])
  assert.deepEqual(broadenWebSearchQueries('plain query'), ['plain query'])
})

test('merge dedupes by normalised title and canonical URL', () => {
  const merged = mergeWebSearchResults(
    [{ title: 'A Title!', url: 'https://www.example.org/a?utm_source=x' }],
    [
      { title: 'a title', url: 'https://other.example/a' },
      { title: 'Retitled', url: 'https://example.org/a/' },
      { title: 'Second', href: 'https://example.org/b?id=2' },
      { title: 'Third', href: 'https://example.org/b?id=3' },
    ], 10)
  assert.deepEqual(merged.map((r) => r.title), ['A Title!', 'Second', 'Third'])
})

test('relevance requires head term and most significant terms, not one-word brands', () => {
  const results = filterWebSearchResults([
    { title: 'DeepL Translator', url: 'https://www.deepl.com/', snippet: 'Deep learning translation' },
    { title: 'Deep sea fishing', url: 'https://example.org/fishing', snippet: 'Deep sea trips' },
    { title: 'Submarine volcano', url: 'https://example.org/submarine-volcano', snippet: 'Ocean floor volcano' },
    { title: 'Deep-sea volcanoes', url: 'https://example.org/deep-sea-volcanoes', snippet: 'NOAA' },
  ], 'deep sea volcanoes', 10)
  assert.deepEqual(results.map((r) => r.title), ['Submarine volcano', 'Deep-sea volcanoes'])
  assert.deepEqual(parseWebSearchOutputRequest('list exact titles first five URLs'),
    { requestedCount: 5, includeUrls: true, includeSnippets: false, exactTitles: true, titlesOnly: false })
  assert.deepEqual(broadenWebSearchQueries('"deep sea volcanoes" -spam site:example.org'),
    ['"deep sea volcanoes" -spam site:example.org', 'deep sea volcanoes -spam site:example.org', 'deep sea volcanoes'])
})

test('merge recovery appends after first engine without reranking it', () => {
  const first = [
    { title: 'Submarine volcano', url: 'https://example.org/submarine-volcano', snippet: 'Ocean floor volcano' },
    { title: 'Deep-sea volcanoes', url: 'https://example.org/deep-sea-volcanoes', snippet: 'NOAA' },
  ]
  const recovery = [
    { title: 'Deep sea volcanoes exact phrase', url: 'https://example.org/exact', snippet: 'Deep sea volcanoes' },
    { title: 'Underwater volcanoes', url: 'https://example.org/underwater', snippet: 'Deep sea volcanoes' },
  ]
  assert.deepEqual(
    mergeWebSearchResults(first, recovery, 5, 'deep sea volcanoes').map((r) => r.title),
    ['Submarine volcano', 'Deep-sea volcanoes', 'Deep sea volcanoes exact phrase', 'Underwater volcanoes'],
  )
  assert.equal(parseWebSearchOutputRequest('first five titles and URLs with snippets').includeSnippets, true)
  assert.equal(parseWebSearchOutputRequest('first five titles and URLs, no snippets').includeSnippets, false)
})

test('brand near-spellings stay relevant for single-term search', () => {
  const results = [
    { title: 'CNC Machines | AlphaTek Automation', href: 'https://example.com/a' },
    { title: 'Make progress visible | Alphatek', href: 'https://example.com/b' },
    { title: 'Totally unrelated page', href: 'https://example.com/c' },
  ]
  assert.deepEqual(filterWebSearchResults(results, 'alphatekx', 10).map((r) => r.title), [results[0].title, results[1].title])
})

test('quoted exact term inclusion excludes near-spellings', () => {
  const results = [
    { title: 'AlphaTek Automation', href: 'https://example.com/a' },
    { title: 'Alphatekx AI', href: 'https://example.com/b' },
    { title: 'Biz', href: 'https://alphatekx-ai.pages.dev/' },
  ]
  assert.deepEqual(filterWebSearchResults(results, '"alphatekx"', 10).map((r) => r.title), ['Alphatekx AI', 'Biz'])
})

test('exact-word descriptor never pollutes query or relevance filter', () => {
  assert.equal(normalizeWebSearchQuery('the exact word alphatekx'), '"alphatekx"')
  assert.equal(normalizeWebSearchQuery('the exact word alphatekx only'), '"alphatekx"')
  assert.equal(normalizeWebSearchQuery('the exact word alphatekx only, list the first five result titles'), '"alphatekx"')
  assert.equal(normalizeWebSearchQuery('the exact word alphatekx only, first five titles only'), '"alphatekx"')
  assert.equal(normalizeWebSearchQuery('members only jackets'), 'members only jackets')
  assert.deepEqual(broadenWebSearchQueries('the exact word alphatekx'), ['"alphatekx"', 'alphatekx'])
  const results = [
    { title: 'AlphaTek Automation', href: 'https://example.com/a', snippet: 'exact word' },
    { title: 'Alphatekx AI', href: 'https://example.com/b', snippet: 'Biz' },
    { title: 'Biz', href: 'https://alphatekx-ai.pages.dev/', snippet: 'alphatekx' },
  ]
  assert.deepEqual(filterWebSearchResults(results, 'the exact word alphatekx', 10).map((r) => r.title),
    ['Alphatekx AI', 'Biz'])
  assert.equal(mergeWebSearchResults([], results, 10, 'the exact word alphatekx').length, 2)
})
