import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { config } from '../config.js'

const algorithm = 'aes-256-gcm'

function key() {
  if (typeof config.authSecret !== 'string' || config.authSecret.length < 32) {
    throw new Error('BETTER_AUTH_SECRET must be set to at least 32 characters before credentials can be encrypted or decrypted.')
  }
  return createHash('sha256').update(config.authSecret).digest()
}

export function encryptCredential(plaintext) {
  if (typeof plaintext !== 'string') throw new TypeError('Only string credentials can be encrypted.')
  const iv = randomBytes(12)
  const cipher = createCipheriv(algorithm, key(), iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return {
    version: 'v1',
    value: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]),
  }
}

export function decryptCredential(encrypted) {
  if (!encrypted || encrypted.version !== 'v1' || !Buffer.isBuffer(encrypted.value) || encrypted.value.length < 29) {
    throw new Error('Unsupported encrypted credential format.')
  }
  const iv = encrypted.value.subarray(0, 12)
  const tag = encrypted.value.subarray(12, 28)
  const ciphertext = encrypted.value.subarray(28)
  const decipher = createDecipheriv(algorithm, key(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}
