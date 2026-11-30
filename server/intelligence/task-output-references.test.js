import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectTaskOutputReferences,
  resolveTaskOutputReferences,
} from './task-output-references.js'

test('task-output references resolve a JSON Pointer only from a verified dependency output', () => {
  const input = {
    libraryId: '{{task-output:resolve-library#/content/0/text}}',
    options: ['{{task-output:normalize-query#}}'],
  }
  const dependencies = ['resolve-library', 'normalize-query']
  const dependencyOutputs = {
    'resolve-library': { content: [{ text: '/facebook/react' }] },
    'normalize-query': 'useState',
  }

  assert.deepEqual(collectTaskOutputReferences(input).map(({ taskId, pointer, targetPath }) => ({
    taskId, pointer, targetPath,
  })), [
    { taskId: 'resolve-library', pointer: '/content/0/text', targetPath: ['libraryId'] },
    { taskId: 'normalize-query', pointer: '', targetPath: ['options', '0'] },
  ])
  assert.deepEqual(resolveTaskOutputReferences(input, { dependencyOutputs, dependencies }), {
    libraryId: '/facebook/react',
    options: ['useState'],
  })
})

test('task-output references reject malformed markers, undeclared dependencies, and missing paths', () => {
  assert.throws(() => collectTaskOutputReferences({
    value: 'prefix {{task-output:source#/value}}',
  }), /complete tool-input value/)
  assert.throws(() => resolveTaskOutputReferences({
    value: '{{task-output:source#/value}}',
  }, {
    dependencyOutputs: { source: { value: 'x' } },
    dependencies: [],
  }), /not a declared dependency/)
  assert.throws(() => resolveTaskOutputReferences({
    value: '{{task-output:source#/missing}}',
  }, {
    dependencyOutputs: { source: { value: 'x' } },
    dependencies: ['source'],
  }), /points to a missing value/)
})
