import { createHash, createHmac, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

const PRIVATE_KEY_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

export function getComputerSigningPublicKey(secret) {
  return createPublicKey(createSigningPrivateKey(secret)).export({ type: 'spki', format: 'pem' })
}

export function createComputerAuthorization({
  userId,
  agentId,
  agentNonce,
  commandId,
  toolId,
  input,
  approvalId,
  expiresAt,
}, secret) {
  const payload = {
    userId,
    agentId,
    agentNonce,
    commandId,
    toolId,
    inputHash: hashComputerInput(input),
    approvalId: approvalId || null,
    expiresAt: new Date(expiresAt).getTime(),
  }
  const serialized = stableJson(payload)
  const signature = sign(null, Buffer.from(serialized), createSigningPrivateKey(secret)).toString('base64url')
  return { payload, signature }
}

export function verifyComputerAuthorization({
  authorization,
  publicKey,
  agentId,
  agentNonce,
  commandId,
  toolId,
  input,
  now = Date.now(),
}) {
  const payload = authorization?.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
    typeof authorization.signature !== 'string' || typeof publicKey !== 'string' ||
    payload.agentId !== agentId || payload.agentNonce !== agentNonce ||
    payload.commandId !== commandId || payload.toolId !== toolId ||
    (toolId !== 'computer_screenshot' && !payload.approvalId) ||
    payload.inputHash !== hashComputerInput(input) ||
    !Number.isInteger(payload.expiresAt) || payload.expiresAt <= now ||
    payload.expiresAt > now + 60_000 || typeof payload.userId !== 'string' || !payload.userId) {
    return false
  }
  try {
    return verify(
      null,
      Buffer.from(stableJson(payload)),
      publicKey,
      Buffer.from(authorization.signature, 'base64url'),
    )
  } catch {
    return false
  }
}

export function hashComputerInput(input) {
  return createHash('sha256').update(stableJson(input)).digest('hex')
}

function createSigningPrivateKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('Computer action signing requires BETTER_AUTH_SECRET to be configured.')
  }
  const seed = createHmac('sha256', secret)
    .update('alphatekx-computer-agent-authorization-v1')
    .digest()
  return createPrivateKey({
    key: Buffer.concat([PRIVATE_KEY_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  })
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
