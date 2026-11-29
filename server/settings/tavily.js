import { getIntegrationCredentials, revokeIntegration, storeIntegrationCredentials } from '../integrations/service.js'
import { runIsolatedWebSearch } from '../tools/isolated-web-search.js'

const TAVILY_PROVIDER_ID = 'tavily_search'

export async function getTavilySettings({ userId, database }) {
  const credentials = await getIntegrationCredentials({ userId, providerId: TAVILY_PROVIDER_ID, database })
  return {
    configured: Boolean(credentials?.apiKey),
    keySuffix: credentials?.apiKey ? credentials.apiKey.slice(-4) : null,
  }
}

export async function saveTavilyKey({ userId, apiKey, database }) {
  if (typeof apiKey !== 'string' || apiKey.trim().length < 8 || apiKey.length > 2000 ||
    /[\r\n]/.test(apiKey)) {
    throw Object.assign(new Error('Tavily API key must be between 8 and 2000 characters.'), { status: 400 })
  }
  const secret = apiKey.trim()
  await storeIntegrationCredentials({
    userId,
    providerId: TAVILY_PROVIDER_ID,
    credentials: { apiKey: secret },
    database,
  })
  return { configured: true, keySuffix: secret.slice(-4) }
}

export async function removeTavilyKey({ userId, database }) {
  const result = await database.query(
    'DELETE FROM integration_accounts WHERE user_id = $1 AND provider_id = $2',
    [userId, TAVILY_PROVIDER_ID],
  )
  return result.rowCount > 0
}

export async function testTavilyConnection({
  userId,
  database,
  apiKey = null,
  search = runIsolatedWebSearch,
}) {
  const credentials = apiKey
    ? { apiKey }
    : await getIntegrationCredentials({ userId, providerId: TAVILY_PROVIDER_ID, database })
  if (typeof credentials?.apiKey !== 'string' || !credentials.apiKey.trim()) {
    throw Object.assign(new Error('Add a Tavily API key in Settings > Web Search first.'), { status: 400 })
  }
  try {
    const result = await search({
      query: 'AlphaTekx Tavily connection test',
      maxResults: 1,
      apiKey: credentials.apiKey,
    })
    if (!Array.isArray(result?.results) || !result.results.length) {
      throw new Error('Tavily returned no search results.')
    }
    return { connected: true, resultCount: result.results.length }
  } catch (error) {
    const reason = typeof error?.message === 'string'
      ? error.message.replaceAll(credentials.apiKey, '[REDACTED]').slice(0, 200)
      : 'The search request failed.'
    throw new Error(`Tavily connection test failed: ${reason} Check the API key and network, then try again.`)
  }
}
