// Model preset slots (AgentZero transplant, descriptor only).
// AgentZero exposes chat/utility/embedding slots in one preset file.
// Biz routing/fallback is already stronger, so this is a read-only
// view of the existing route classes — zero routing change. The
// embedding slot is deliberately local (hashing vectors, no quota).
import { providerOrderForRoute } from './provider-routing.js'
import { LOCAL_EMBEDDING_DIMENSIONS } from '../memory/local-embedding.js'

const SLOT_ROUTES = [
  ['chat', 'main'],
  ['conversation', 'conversation'],
  ['utility', 'speed'],
  ['heavy', 'heavy'],
  ['vision', 'vision'],
  ['private', 'private'],
]

export function modelPresetSlots(providerList = []) {
  const byId = new Map((Array.isArray(providerList) ? providerList : [])
    .map((provider) => [provider.id || provider.provider, provider]))
  const slots = {}
  for (const [slot, route] of SLOT_ROUTES) {
    slots[slot] = {
      route,
      providers: providerOrderForRoute(route).map((id) => {
        const provider = byId.get(id) || {}
        return {
          id,
          model: provider.model || null,
          configured: provider.configured === true,
          available: provider.available === true,
          keysCount: Number.isInteger(provider.keysCount) ? provider.keysCount : 0,
          healthyKeysCount: Number.isInteger(provider.healthyKeysCount)
            ? provider.healthyKeysCount : 0,
          capabilityOverrides: provider.capabilityOverrides || null,
        }
      }),
    }
  }
  slots.embedding = {
    route: 'local',
    provider: 'local-hashing',
    dimensions: LOCAL_EMBEDDING_DIMENSIONS,
    providers: [],
  }
  return slots
}
