import test from 'node:test'
import assert from 'node:assert/strict'

process.env.BETTER_AUTH_SECRET ||= 'test-secret-that-is-never-used-outside-tests'
const { encryptCredential, decryptCredential } = await import('./credential-vault.js')

test('integration credentials encrypt, decrypt, and authenticate ciphertext', () => {
  const encrypted = encryptCredential('provider-token')
  assert.notEqual(encrypted.value.toString('utf8'), 'provider-token')
  assert.equal(decryptCredential(encrypted), 'provider-token')
  const modified = Buffer.from(encrypted.value)
  modified[modified.length - 1] ^= 1
  assert.throws(() => decryptCredential({ ...encrypted, value: modified }))
})

test('missing or short auth secret fails with a clear error, not a TypeError', async () => {
  const { config } = await import('../config.js')
  const original = config.authSecret
  try {
    for (const badSecret of [undefined, '', 'too-short']) {
      config.authSecret = badSecret
      assert.throws(
        () => encryptCredential('provider-token'),
        (error) => !(error instanceof TypeError) && /BETTER_AUTH_SECRET/.test(error.message),
      )
      assert.throws(
        () => decryptCredential({ version: 'v1', value: Buffer.alloc(40) }),
        (error) => !(error instanceof TypeError) && /BETTER_AUTH_SECRET/.test(error.message),
      )
    }
  } finally {
    config.authSecret = original
  }
  assert.equal(decryptCredential(encryptCredential('provider-token')), 'provider-token')
})

test('malformed ciphertext is rejected with a clear format error', () => {
  for (const bad of [null, undefined, {}, { version: 'v2', value: Buffer.alloc(40) },
    { version: 'v1', value: 'plaintext' }, { version: 'v1', value: Buffer.alloc(10) }]) {
    assert.throws(() => decryptCredential(bad), /Unsupported encrypted credential format/)
  }
  assert.throws(() => encryptCredential(42), TypeError)
})
