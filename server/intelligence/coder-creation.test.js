import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCodingCreation, scaffoldCodingProject } from './coder-creation.js'

test('owner exact prompt parses as deterministic JS project creation', () => {
  const intent = parseCodingCreation(
    'Create a small JavaScript project called biz-coding-test with a function add(a,b), a test for it, run the test, and show me the files.',
  )
  assert.equal(intent.projectName, 'biz-coding-test')
  assert.equal(intent.language, 'javascript')
  assert.deepEqual(intent.function, { name: 'add', params: ['a', 'b'], kind: 'add' })
  assert.equal(intent.runTest, true)
  assert.equal(intent.showFiles, true)
  const files = scaffoldCodingProject(intent)
  assert.deepEqual(files.map((f) => f.path), ['package.json', 'src/index.js', 'test/index.test.js', 'README.md'])
  assert.match(files[1].content, /export function add\(a, b\) \{\n  return a \+ b;/)
  assert.match(files[2].content, /assert\.equal\(add\(2, 3\), 5\)/)
  assert.equal(JSON.parse(files[0].content).scripts.test, 'node --test')
})

test('creation inference generalises: language, function phrase, derived name', () => {
  const py = parseCodingCreation('Build a Python library with a function that greets a person, with a test')
  assert.equal(py.language, 'python')
  assert.equal(py.function.kind, 'greet')
  assert.ok(scaffoldCodingProject(py).some((f) => f.path.startsWith('tests/test_')))
  const ts = parseCodingCreation('Make a TypeScript project named math-kit with a multiply(x, y) function and run its test')
  assert.equal(ts.projectName, 'math-kit')
  assert.equal(ts.language, 'typescript')
  assert.match(scaffoldCodingProject(ts)[1].content, /multiply\(x: number, y: number\): number/)
  const derived = parseCodingCreation('Create a JavaScript module with an isEven function and a test for it')
  assert.equal(derived.projectName, 'is-even-utils')
})

test('website, image, exploration and chat requests are not captured', () => {
  assert.equal(parseCodingCreation('Build me a website for my bakery'), null)
  assert.equal(parseCodingCreation('Create an image of a red car'), null)
  assert.equal(parseCodingCreation('Look at my repository and explain the files'), null)
  assert.equal(parseCodingCreation('Create a LinkedIn post about coding'), null)
  assert.equal(parseCodingCreation('What is a JavaScript project?'), null)
})
