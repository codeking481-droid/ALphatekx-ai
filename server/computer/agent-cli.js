import { randomBytes } from 'node:crypto'
import { createLocalComputerAgent } from './local-agent.js'
import { createNutDriver } from './nut-driver.js'

if (process.platform !== 'win32') {
  console.error('Computer Use needs local Biz agent running on your Windows PC - not available on server.')
  process.exitCode = 1
} else {
  const start = async () => {
    try {
      const token = randomBytes(32).toString('base64url')
      const apiBase = process.env.BIZ_COMPUTER_API_URL ||
        (process.env.NODE_ENV === 'production' ? 'https://alphatekx-ai.pages.dev' : 'http://localhost:3001')
      const apiUrl = new URL(apiBase)
      if (!['http:', 'https:'].includes(apiUrl.protocol) || apiUrl.username || apiUrl.password ||
        apiUrl.search || apiUrl.hash) {
        throw new Error('BIZ_COMPUTER_API_URL must be an HTTP(S) API origin without credentials or query parameters.')
      }
      const response = await fetch(new URL('/api/computer/signing-key', apiUrl), {
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`Could not load Biz computer approval key (HTTP ${response.status}).`)
      const { public_key: publicKey } = await response.json()
      if (typeof publicKey !== 'string' || !publicKey.includes('BEGIN PUBLIC KEY')) {
        throw new Error('Biz returned an invalid computer approval key.')
      }
      const extraOrigin = process.env.BIZ_COMPUTER_ALLOWED_ORIGIN
      const allowedOrigins = [
        'https://alphatekx-ai.pages.dev',
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        ...(extraOrigin ? [extraOrigin] : []),
      ]
      const agent = createLocalComputerAgent({
        token,
        publicKey,
        driver: createNutDriver(),
        allowedOrigins,
      })
      agent.server.on('listening', () => {
        console.log('Biz local computer agent listening at ws://127.0.0.1:3002')
        console.log(`Pairing token (keep private): ${token}`)
        console.log(`Allowed origins: ${allowedOrigins.join(', ')}`)
      })
      agent.server.on('error', (error) => {
        console.error(`Computer agent failed: ${error.message}`)
        process.exitCode = 1
      })
    } catch (error) {
      console.error(`Computer agent failed: ${error.message}`)
      process.exitCode = 1
    }
  }
  void start()
}
