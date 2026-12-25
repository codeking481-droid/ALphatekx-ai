import assert from 'node:assert/strict'
import test from 'node:test'
import { validateJsonSchema } from './schema-validation.js'

test('type unions and nullable fields validate', () => {
  const schema = { type: 'object', properties: { q: { type: ['string', 'null'] } }, required: ['q'] }
  assert.deepEqual(validateJsonSchema(schema, { q: null }), [])
  assert.deepEqual(validateJsonSchema(schema, { q: 'x' }), [])
  assert.equal(validateJsonSchema(schema, { q: 3 }).length, 1)
})

test('anyOf / oneOf / allOf / not / const', () => {
  assert.deepEqual(validateJsonSchema({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, 4), [])
  assert.equal(validateJsonSchema({ anyOf: [{ type: 'string' }] }, 4).length, 1)
  assert.deepEqual(validateJsonSchema({ oneOf: [{ type: 'string' }, { type: 'integer' }] }, 'a'), [])
  assert.equal(validateJsonSchema({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 4).length, 1)
  assert.deepEqual(validateJsonSchema({ allOf: [{ type: 'string' }, { minLength: 2 }] }, 'ab'), [])
  assert.equal(validateJsonSchema({ not: { type: 'string' } }, 'a').length, 1)
  assert.deepEqual(validateJsonSchema({ const: 'fixed' }, 'fixed'), [])
})

test('pattern and format are enforced, unknown format ignored', () => {
  assert.equal(validateJsonSchema({ type: 'string', pattern: '^a+$' }, 'zzz').length, 1)
  assert.deepEqual(validateJsonSchema({ type: 'string', pattern: '^a+$' }, 'aaa'), [])
  assert.equal(validateJsonSchema({ type: 'string', format: 'email' }, 'zzz').length, 1)
  assert.deepEqual(validateJsonSchema({ type: 'string', format: 'email' }, 'a@b.co'), [])
  assert.deepEqual(validateJsonSchema({ type: 'string', format: 'made-up' }, 'zzz'), [])
})

test('numeric and array bounds', () => {
  assert.equal(validateJsonSchema({ type: 'number', exclusiveMinimum: 5 }, 5).length, 1)
  assert.deepEqual(validateJsonSchema({ type: 'number', exclusiveMinimum: 5 }, 6), [])
  assert.equal(validateJsonSchema({ type: 'integer', multipleOf: 3 }, 7).length, 1)
  assert.equal(validateJsonSchema({ type: 'array', minItems: 2 }, [1]).length, 1)
  assert.equal(validateJsonSchema({ type: 'array', uniqueItems: true }, [1, 1]).length, 1)
  assert.deepEqual(validateJsonSchema({ type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'integer' } }, ['a', 2]), [])
  assert.equal(validateJsonSchema({ type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'integer' } }, ['a', 'b']).length, 1)
})

test('no-type schemas with properties still validate', () => {
  const schema = { properties: { n: { type: 'integer' } }, required: ['n'] }
  assert.deepEqual(validateJsonSchema(schema, { n: 1 }), [])
  assert.ok(validateJsonSchema(schema, {}).length >= 1)
  assert.ok(validateJsonSchema(schema, { n: 'x' }).length >= 1)
})

test('boolean schemas and additionalProperties schema', () => {
  assert.deepEqual(validateJsonSchema(true, { anything: 1 }), [])
  assert.equal(validateJsonSchema(false, 1).length, 1)
  const schema = { type: 'object', additionalProperties: { type: 'integer' } }
  assert.deepEqual(validateJsonSchema(schema, { a: 1 }), [])
  assert.equal(validateJsonSchema(schema, { a: 'x' }).length, 1)
})
