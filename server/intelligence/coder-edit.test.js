import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCodingEditPatch, evaluateCodingEditLedger, parseCodingEdit, renderCodingEditReply } from './coder-edit.js'

const ENTRIES = [
  { path: 'package.json', kind: 'file' },
  { path: 'src/index.js', kind: 'file' },
  { path: 'test/index.test.js', kind: 'file' },
  { path: 'README.md', kind: 'file' },
]
const READS = {
  'src/index.js': 'export function add(a, b) {\n  return a + b;\n}\n',
  'test/index.test.js': "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { add } from '../src/index.js';\n\ntest('add works', () => {\n  assert.equal(add(2, 3), 5);\n});\n",
}

test('exact owner edit prompt parses deterministically', () => {
  const intent = parseCodingEdit('In biz-coding-test, add a multiply(a,b) function and a test for it, run tests, show changed files.')
  assert.equal(intent.projectName, 'biz-coding-test')
  assert.equal(intent.function.name, 'multiply')
  assert.deepEqual(intent.function.params, ['a', 'b'])
  assert.equal(intent.addTest, true)
  assert.equal(intent.runTest, true)
  assert.equal(intent.showFiles, true)
})

test('creation, exploration, chat and linkedin shapes are not captured', () => {
  assert.equal(parseCodingEdit('Create a small JavaScript project called biz-coding-test with a function add(a,b), a test for it, run the test, and show me the files.'), null)
  assert.equal(parseCodingEdit('Look at my ALphatekx-ai repository, find where browser tasks are routed, and explain the files involved. Do not change code.'), null)
  assert.equal(parseCodingEdit('add a multiply function'), null)
  assert.equal(parseCodingEdit('Write a LinkedIn post about multiply functions'), null)
  assert.equal(parseCodingEdit('Generate an image of a red car at night.'), null)
})

test('patch appends function + test preserving existing code', () => {
  const intent = parseCodingEdit('In biz-coding-test, add a multiply(a,b) function and a test for it, run tests, show changed files.')
  const patch = buildCodingEditPatch(intent, ENTRIES, READS)
  assert.equal(patch.alreadyDone, false)
  assert.equal(patch.ops.length, 2)
  const [sourceOp, testOp] = patch.ops
  assert.match(sourceOp.new_text, /export function add/)
  assert.match(sourceOp.new_text, /export function multiply\(a, b\) \{\n  return a \* b;\n\}/)
  assert.match(testOp.new_text, /import \{ add, multiply \} from '\.\.\/src\/index\.js'/)
  assert.match(testOp.new_text, /assert\.equal\(multiply\(3, 4\), 12\);/)
  assert.match(testOp.new_text, /assert\.equal\(add\(2, 3\), 5\);/)
})

test('already-done project produces no ops (idempotent)', () => {
  const intent = parseCodingEdit('In biz-coding-test, add a multiply(a,b) function and a test for it, run tests, show changed files.')
  const reads = {
    'src/index.js': `${READS['src/index.js']}\nexport function multiply(a, b) {\n  return a * b;\n}\n`,
    'test/index.test.js': `${READS['test/index.test.js']}\ntest('multiply works', () => { assert.equal(multiply(3, 4), 12); });\n`,
  }
  const patch = buildCodingEditPatch(intent, ENTRIES, reads)
  assert.equal(patch.alreadyDone, true)
  assert.equal(patch.ops.length, 0)
})

test('missing test file is created with a correct relative import', () => {
  const intent = parseCodingEdit('In biz-coding-test, add a square(value) function and a test for it, run tests, show changed files.')
  const patch = buildCodingEditPatch(intent, ENTRIES.filter((e) => !e.path.startsWith('test/')), { 'src/index.js': READS['src/index.js'] })
  const create = patch.ops.find((op) => op.op === 'create')
  assert.equal(create.path, 'test/index.test.js')
  assert.match(create.content, /from '\.\.\/src\/index\.js'/)
  assert.match(create.content, /square\(5\), 25/)
})

test('ledger: awaiting approval is not complete; applied + tests passed is', () => {
  const intent = parseCodingEdit('In biz-coding-test, add a multiply(a,b) function and a test for it, run tests, show changed files.')
  const plan = { tasks: [{ id: 'prepare-patch', toolInput: { ops: [{ path: 'src/index.js', new_text: 'x' }] } }] }
  const awaiting = {
    status: 'awaiting_approval',
    tasks: [
      { taskId: 'prepare-patch', status: 'verified', output: { diff: '+multiply', checks: { ran: 1, passed: true, checks: [{ name: 'test', status: 'passed' }] } } },
      { taskId: 'apply-patch', status: 'awaiting_approval' },
    ],
  }
  const ledger1 = evaluateCodingEditLedger(intent, plan, awaiting)
  assert.equal(ledger1.complete, false)
  assert.equal(ledger1.awaitingApproval, true)
  assert.match(renderCodingEditReply(intent, ledger1, plan, awaiting), /Nothing is applied yet/)
  const done = {
    status: 'completed',
    tasks: [
      ...awaiting.tasks.slice(0, 1),
      { taskId: 'apply-patch', status: 'verified', output: { status: 'applied', files: [{ path: 'src/index.js' }] } },
      { taskId: 'run-project-test', status: 'verified', output: { passed: true, ran: 1, checks: [{ name: 'test', status: 'passed' }] } },
    ],
  }
  const ledger2 = evaluateCodingEditLedger(intent, plan, done)
  assert.equal(ledger2.complete, true)
  assert.match(renderCodingEditReply(intent, ledger2, plan, done), /tests passed/)
})
