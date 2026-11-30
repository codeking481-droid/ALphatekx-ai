import { getIntegrationCredentials, revokeIntegration, storeIntegrationCredentials } from '../integrations/service.js'

const GITHUB_API = 'https://api.github.com'
const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'
const CREDENTIAL_PROVIDERS = new Set(['github', 'cloudflare'])

export async function listCoderCredentialStatus({ userId, database } = {}) {
  const [github, cloudflare] = await Promise.all([
    getIntegrationCredentials({ userId, providerId: 'github', database }),
    getIntegrationCredentials({ userId, providerId: 'cloudflare', database }),
  ])
  return {
    github: {
      configured: Boolean(github?.token),
      account: github?.login || null,
      key_suffix: github?.token_suffix || null,
    },
    cloudflare: {
      configured: Boolean(cloudflare?.token),
      account_id: cloudflare?.account_id || null,
      key_suffix: cloudflare?.token_suffix || null,
    },
  }
}

export async function saveCoderCredential({
  userId,
  providerId,
  token,
  accountId = null,
  database,
  fetchImpl = fetch,
} = {}) {
  if (!CREDENTIAL_PROVIDERS.has(providerId)) throw Object.assign(new Error('Unsupported coder credential provider.'), { status: 400 })
  if (typeof token !== 'string' || token.trim().length < 20 || token.length > 500) {
    throw Object.assign(new Error('The access token is invalid.'), { status: 400 })
  }
  const cleanToken = token.trim()
  let credentials
  if (providerId === 'github') {
    const response = await fetchImpl(`${GITHUB_API}/user`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${cleanToken}`, 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(10_000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || typeof data.login !== 'string') {
      throw Object.assign(new Error(`GitHub token test failed (HTTP ${response.status}). Check the token and grant repository Contents: Read and write; repository creation also needs account repository access.`), { status: 400 })
    }
    credentials = { token: cleanToken, login: data.login, token_suffix: cleanToken.slice(-4) }
  } else {
    if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId)) {
      throw Object.assign(new Error('Cloudflare Account ID must be a 32-character hexadecimal ID.'), { status: 400 })
    }
    const response = await fetchImpl(`${CLOUDFLARE_API}/accounts/${accountId}`, {
      headers: { Authorization: `Bearer ${cleanToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data.success !== true) {
      throw Object.assign(new Error(`Cloudflare token test failed (HTTP ${response.status}). Grant Account Read and Cloudflare Pages:Edit for this account.`), { status: 400 })
    }
    credentials = {
      token: cleanToken,
      account_id: accountId,
      account_name: data.result?.name || null,
      token_suffix: cleanToken.slice(-4),
    }
  }
  await storeIntegrationCredentials({ userId, providerId, credentials, database })
  return { configured: true, account: credentials.login || credentials.account_name || null, account_id: credentials.account_id || null, key_suffix: credentials.token_suffix }
}

export async function removeCoderCredential({ userId, providerId, database } = {}) {
  if (!CREDENTIAL_PROVIDERS.has(providerId)) throw Object.assign(new Error('Unsupported coder credential provider.'), { status: 400 })
  await revokeIntegration({ userId, providerId, database })
}
