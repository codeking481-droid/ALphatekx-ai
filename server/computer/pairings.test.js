import test from 'node:test'
import assert from 'node:assert/strict'
import {
  authorizeComputerPairing,
  claimComputerPairing,
  createComputerPairing,
} from './pairings.js'

function createDatabase({ expired = false } = {}) {
  const state = { pairing: null }
  return {
    state,
    async query(sql, values = []) {
      if (sql.includes('UPDATE computer_agent_pairings SET status = \'expired\'')) {
        return { rowCount: 0, rows: [] }
      }
      if (sql.includes('INSERT INTO computer_agent_pairings')) {
        state.pairing = {
          id: values[0],
          user_id: values[1],
          agent_id: values[2],
          code_hash: values[3],
          token_hash: values[4],
          status: 'pending',
          laptop_name: 'Laptop',
          expires_at: new Date(Date.now() + (expired ? -1000 : 60_000)),
        }
        return { rowCount: 1, rows: [{ expires_at: state.pairing.expires_at }] }
      }
      if (sql.includes("SET status = 'authorized'")) {
        const pairing = state.pairing
        if (pairing?.code_hash === values[0] && pairing.status === 'pending' &&
          pairing.expires_at > new Date()) {
          pairing.status = 'authorized'
          pairing.laptop_name = values[1]
          return { rowCount: 1, rows: [{
            id: pairing.id,
            agent_id: pairing.agent_id,
            status: pairing.status,
            laptop_name: pairing.laptop_name,
            token_hash: pairing.token_hash,
          }] }
        }
        return { rowCount: 0, rows: [] }
      }
      if (sql.includes('SELECT id, agent_id, status, laptop_name, token_hash, expires_at')) {
        const pairing = state.pairing?.code_hash === values[0] ? state.pairing : null
        return { rowCount: pairing ? 1 : 0, rows: pairing ? [pairing] : [] }
      }
      if (sql.includes('SELECT id, agent_id, token_hash, laptop_name, status, expires_at')) {
        const pairing = state.pairing?.code_hash === values[0] ? state.pairing : null
        return { rowCount: pairing ? 1 : 0, rows: pairing ? [pairing] : [] }
      }
      if (sql.includes("SET status = 'paired'")) {
        const pairing = state.pairing
        if (pairing?.code_hash === values[0] && pairing.status === 'authorized' &&
          pairing.expires_at > new Date()) {
          pairing.status = 'paired'
          pairing.laptop_name = values[1]
          return { rowCount: 1, rows: [{
            id: pairing.id,
            agent_id: pairing.agent_id,
            token_hash: pairing.token_hash,
            laptop_name: pairing.laptop_name,
          }] }
        }
        return { rowCount: 0, rows: [] }
      }
      assert.fail(`Unexpected pairing query: ${sql}`)
    },
  }
}

test('pairing code is six digits and token is stored only as a hash', async () => {
  const database = createDatabase()
  const pairing = await createComputerPairing({
    userId: 'user-1',
    database,
    secret: 'pairing-test-secret',
    makeCode: () => '012345',
  })

  assert.equal(pairing.code, '012345')
  assert.equal(pairing.token.length, 43)
  assert.notEqual(database.state.pairing.code_hash, pairing.code)
  assert.notEqual(database.state.pairing.token_hash, pairing.token)
  assert.match(database.state.pairing.expires_at.toISOString(), /^\d{4}-/)
})

test('laptop approval unlocks one-time CLI claim with the persistent browser token', async () => {
  const database = createDatabase()
  const created = await createComputerPairing({
    userId: 'user-1',
    database,
    secret: 'pairing-test-secret',
    makeCode: () => '123456',
  })
  const authorized = await authorizeComputerPairing({
    code: created.code,
    laptopName: 'Laptop',
    database,
    secret: 'pairing-test-secret',
  })
  const claimed = await claimComputerPairing({
    code: created.code,
    laptopName: 'User Laptop',
    database,
    secret: 'pairing-test-secret',
  })

  assert.equal(authorized.status, 'authorized')
  assert.equal(authorized.token, created.token)
  assert.equal(claimed.token, created.token)
  assert.equal(claimed.agent_id, created.agent_id)
  assert.equal(database.state.pairing.status, 'paired')
  const retriedClaim = await claimComputerPairing({
    code: created.code,
    laptopName: 'User Laptop',
    database,
    secret: 'pairing-test-secret',
  })
  assert.equal(retriedClaim.token, created.token)
  assert.equal(retriedClaim.pairing_id, created.id)
})

test('expired and malformed pairing codes fail clearly', async () => {
  const database = createDatabase({ expired: true })
  const created = await createComputerPairing({
    userId: 'user-1',
    database,
    makeCode: () => '654321',
  })
  await assert.rejects(
    authorizeComputerPairing({ code: created.code, database }),
    (error) => error.status === 410 && /expired/.test(error.message),
  )
  await assert.rejects(
    claimComputerPairing({ code: 'bad', database }),
    (error) => error.status === 400 && /six digits/.test(error.message),
  )
})

