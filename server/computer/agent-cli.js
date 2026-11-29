import { randomBytes, randomUUID } from 'node:crypto'
import { hostname, homedir } from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  cannotReachBizApiMessage,
  HEADLESS_AGENT_ERROR,
  isSupportedDesktop,
  parseAgentCliArgs,
  resolveBizApiUrl,
} from './agent-cli-utils.js'

const CONFIG_FILE = path.join(homedir(), '.alphatekx', 'computer-agent.json')

export async function startComputerAgent({
  args = process.argv.slice(2),
  env = process.env,
  platform = process.platform,
  fetchImpl = fetch,
  logger = console,
  configFile = CONFIG_FILE,
} = {}) {
  if (!isSupportedDesktop(platform, env)) {
    logger.error(HEADLESS_AGENT_ERROR)
    return null
  }

  let agent
  try {
    const options = parseAgentCliArgs(args)
    const saved = options.code ? null : await readAgentConfig(configFile)
    const apiUrl = resolveBizApiUrl({
      apiUrl: options.apiUrl || env.BIZ_API_URL || env.VITE_API_URL || saved?.api_url,
      env,
    })
    logger.log(`Connecting to ${apiUrl}...`)

    let credentials
    let pairing = null
    if (options.code) {
      pairing = await requestJson({
        apiUrl,
        path: '/api/computer/pairings/claim',
        body: { code: options.code, laptop_name: hostname() || 'Laptop' },
        fetchImpl,
      })
      credentials = {
        token: pairing.token,
        agent_id: pairing.agent_id,
        api_url: apiUrl,
        laptop_name: pairing.laptop_name || hostname() || 'Laptop',
      }
      await writeAgentConfig(configFile, credentials)
    } else if (saved) {
      credentials = saved
    } else {
      credentials = {
        token: randomBytes(32).toString('base64url'),
        agent_id: randomUUID(),
        api_url: apiUrl,
        laptop_name: hostname() || 'Laptop',
      }
    }

    let publicKey = pairing?.public_key
    if (!publicKey) {
      const keyResponse = await requestJson({
        apiUrl,
        path: '/api/computer/signing-key',
        fetchImpl,
      })
      publicKey = keyResponse.public_key
    }
    if (typeof publicKey !== 'string' || !publicKey.includes('BEGIN PUBLIC KEY')) {
      throw new Error('Biz returned an invalid computer approval key.')
    }

    const [{ createLocalComputerAgent }, { createNutDriver }] = await Promise.all([
      import('./local-agent.js'),
      import('./nut-driver.js'),
    ])
    const allowedOrigins = [
      'https://alphatekx-ai.pages.dev',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      ...(env.BIZ_COMPUTER_ALLOWED_ORIGIN ? [env.BIZ_COMPUTER_ALLOWED_ORIGIN] : []),
    ]
    agent = createLocalComputerAgent({
      token: credentials.token,
      publicKey,
      driver: createNutDriver({ platform }),
      allowedOrigins,
    })
    agent.server.on('listening', () => {
      logger.log('Biz local computer agent listening at ws://127.0.0.1:3002')
      if (pairing) logger.log(`Pairing successful for ${credentials.laptop_name}. Biz can now connect to this laptop.`)
      else if (!saved) logger.log(`Legacy pairing token (keep private): ${credentials.token}`)
      logger.log(`Allowed origins: ${allowedOrigins.join(', ')}`)
    })
    agent.server.on('error', (error) => {
      logger.error(`Computer agent failed: ${error.message}`)
      process.exitCode = 1
    })
    return agent
  } catch (error) {
    logger.error(`Computer agent failed: ${error.message}`)
    if (agent) await agent.close().catch(() => {})
    process.exitCode = 1
    return null
  }
}

async function requestJson({ apiUrl, path: requestPath, body, fetchImpl }) {
  let response
  try {
    response = await fetchImpl(new URL(requestPath, apiUrl), {
      method: body ? 'POST' : 'GET',
      ...(body ? {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      } : {}),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (cause) {
    throw new Error(cannotReachBizApiMessage(apiUrl, cause), { cause })
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.error || `Biz API request failed with HTTP ${response.status}.`)
  }
  return data
}

async function readAgentConfig(filePath) {
  let text
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(`Could not read the saved computer-agent pairing: ${error.message}`)
  }
  let config
  try {
    config = JSON.parse(text)
  } catch {
    throw new Error('The saved computer-agent pairing file is invalid. Unpair and pair this laptop again.')
  }
  if (typeof config.token !== 'string' || config.token.length < 32 ||
    typeof config.agent_id !== 'string' || typeof config.api_url !== 'string') {
    throw new Error('The saved computer-agent pairing is incomplete. Unpair and pair this laptop again.')
  }
  return config
}

async function writeAgentConfig(filePath, value) {
  try {
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  } catch (error) {
    throw new Error(`Pairing succeeded, but the laptop credential could not be saved: ${error.message}`)
  }
}

const isDirectExecution = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) void startComputerAgent()
