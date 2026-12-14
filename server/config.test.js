import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function readConfigHost(env) {
  const { stdout } = await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    "import { config } from './server/config.js'; console.log(config.host)",
  ], { cwd: new URL('..', import.meta.url), env: { ...process.env, ...env } })
  return stdout.trim()
}

test('API bind host defaults to localhost, never all interfaces', async () => {
  assert.equal(await readConfigHost({ HOST: '' }), '127.0.0.1')
})

test('API bind host is explicitly configurable via HOST', async () => {
  assert.equal(await readConfigHost({ HOST: '127.0.0.1' }), '127.0.0.1')
  assert.equal(await readConfigHost({ HOST: '0.0.0.0' }), '0.0.0.0')
})

test('Biz Computer daemon binds localhost by default', async () => {
  const { createBizComputerDaemon } = await import('./biz-computer.js')
  const daemon = createBizComputerDaemon({
    controller: { status: async () => ({ ok: true }) },
    port: 0,
    token: 'test-secret',
  })
  assert.equal(daemon.host, '127.0.0.1')
  await daemon.listen()
  try {
    assert.equal(daemon.server.address().address, '127.0.0.1')
  } finally {
    await new Promise((resolve) => daemon.server.close(resolve))
  }
})
