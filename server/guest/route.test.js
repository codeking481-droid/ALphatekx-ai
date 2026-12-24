import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import app from '../http/app.js'

test('guest chat endpoint is public and validates input without requiring authentication', async (t) => {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))

  const address = server.address()
  const response = await fetch(`http://127.0.0.1:${address.port}/api/guest/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ message: 17, timezone: 'UTC' }),
  })
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.match(body.error, /Enter a message/)
})

test('guest file endpoint does not expose unknown or expired artifacts', async (t) => {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))

  const address = server.address()
  const response = await fetch(`http://127.0.0.1:${address.port}/api/guest/files/00000000-0000-4000-8000-000000000001`, {
    headers: { connection: 'close' },
  })

  assert.equal(response.status, 404)
  assert.match((await response.json()).error, /not found or expired/i)
})

test('guest deterministic blocks are decided before the guest rate limiter', async () => {
  const source = await readFile(new URL('../http/app.js', import.meta.url), 'utf8')
  const routeStart = source.indexOf("app.post('/api/guest/chat'")
  assert.ok(routeStart >= 0)
  const route = source.slice(routeStart, source.indexOf("app.get('/api/guest/jobs/:jobId'", routeStart))
  // The limiter is not route middleware ahead of validation/blocking;
  // it is invoked only after the deterministic-block branch returns.
  assert.doesNotMatch(route.split('\n')[0], /guestChatRateLimit/)
  const blockCheck = route.indexOf('guestDeterministicBlock(message)')
  const limiter = route.indexOf('guestChatRateLimit(req, res')
  assert.ok(blockCheck >= 0 && limiter > blockCheck, route)
  assert.match(route, /submitCompletedGuestJob/)
})
