// Actual sourced weather (Open-Meteo, no key): geocode the place the
// user named, fetch current conditions + today's range, and render
// only numbers the source returned, with the source and observation
// time named. Never model-guessed weather, never search-snippet
// weather. If the source is unreachable the reply says so plainly
// instead of inventing a temperature.

const WEATHER_WORD = /\b(?:weather|temperature|forecast|rain(?:ing)?|sunny|cloudy|humidity|how\s+hot|how\s+cold)\b/i
const NOT_WEATHER_ASK = /\b(?:write|draft|compose|poem|song|story|essay|explain|teach|what\s+is\s+(?:the\s+)?(?:meaning|definition)|history\s+of|metaphor)\b/i

export function parseWeatherRequest(message) {
  const text = String(message || '').trim()
  if (!text || !WEATHER_WORD.test(text) || NOT_WEATHER_ASK.test(text)) return null
  // "That tool returned garbage ... about Lagos weather" is handled by
  // the garbage lane, which calls fetchWeather for the topic itself.
  if (/\btool\b/i.test(text) && /\b(?:garbage|empty|broken|failed)\b/i.test(text)) return null
  const location = extractLocation(text)
  if (!location) {
    // Weather ask with no place: only answer for the owner's home
    // default when the phrasing is plainly "the weather today/now".
    if (/\bweather\s+(?:today|now|outside)\b|\bhow(?:'s| is)\s+the\s+weather\b/i.test(text)) {
      return { kind: 'weather', location: 'Lagos, Nigeria', assumed: true }
    }
    return null
  }
  return { kind: 'weather', location, assumed: false }
}

export function extractLocation(text) {
  const patterns = [
    /\bweather\s+(?:in|at|for|of)\s+([A-Za-z][A-Za-z\s,'-]{1,60}?)(?:\s+(?:today|now|tomorrow|tonight|please)\b|[?.!]|$)/i,
    /\b(?:in|at|for)\s+([A-Za-z][A-Za-z\s,'-]{1,60}?)\s+(?:weather|temperature|forecast)\b/i,
    /\b([A-Za-z][A-Za-z\s,'-]{1,60}?)\s+weather\b/i,
    /\btemperature\s+(?:in|at)\s+([A-Za-z][A-Za-z\s,'-]{1,60}?)(?:[?.!]|$)/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    const place = match?.[1]?.replace(/\s+/g, ' ').trim().replace(/^(?:the|a|an)\s+/i, '')
    if (place && place.length >= 2 && !/^(?:today|now|tomorrow|outside|like)$/i.test(place) &&
        !/^(?:how|what|why|when|where|who|is|are|was|were|the|a|an|it|this|that)\b/i.test(place)) {
      return place.slice(0, 80)
    }
  }
  return null
}

const WEATHER_CODES = new Map([
  [0, 'clear sky'], [1, 'mainly clear'], [2, 'partly cloudy'], [3, 'overcast'],
  [45, 'fog'], [48, 'depositing rime fog'],
  [51, 'light drizzle'], [53, 'moderate drizzle'], [55, 'dense drizzle'],
  [56, 'light freezing drizzle'], [57, 'dense freezing drizzle'],
  [61, 'slight rain'], [63, 'moderate rain'], [65, 'heavy rain'],
  [66, 'light freezing rain'], [67, 'heavy freezing rain'],
  [71, 'slight snow'], [73, 'moderate snow'], [75, 'heavy snow'], [77, 'snow grains'],
  [80, 'slight rain showers'], [81, 'moderate rain showers'], [82, 'violent rain showers'],
  [85, 'slight snow showers'], [86, 'heavy snow showers'],
  [95, 'thunderstorm'], [96, 'thunderstorm with slight hail'], [99, 'thunderstorm with heavy hail'],
])

export function weatherCodeLabel(code) {
  return WEATHER_CODES.get(Number(code)) || 'conditions reported by the source'
}

async function fetchJson(fetchImpl, url, signal) {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json' },
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000),
  })
  if (!response?.ok) throw new Error(`Weather source answered ${response?.status || 'no response'}.`)
  return response.json()
}

export async function fetchWeather({ location, fetchImpl = fetch, signal = null } = {}) {
  const query = String(location || '').trim()
  if (!query) throw new Error('A weather location is required.')
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`
  const geo = await fetchJson(fetchImpl, geoUrl, signal)
  const place = Array.isArray(geo?.results) ? geo.results[0] : null
  if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) {
    return { found: false, query }
  }
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'auto',
    forecast_days: '1',
  })
  const forecast = await fetchJson(fetchImpl, `https://api.open-meteo.com/v1/forecast?${params}`, signal)
  const current = forecast?.current || {}
  if (!Number.isFinite(current.temperature_2m)) {
    throw new Error('Weather source returned no current temperature.')
  }
  return {
    found: true,
    query,
    place: {
      name: place.name,
      admin1: place.admin1 || null,
      country: place.country || null,
      latitude: place.latitude,
      longitude: place.longitude,
    },
    timezone: forecast.timezone || place.timezone || null,
    observedAt: current.time || null,
    temperatureC: current.temperature_2m,
    feelsLikeC: Number.isFinite(current.apparent_temperature) ? current.apparent_temperature : null,
    humidityPercent: Number.isFinite(current.relative_humidity_2m) ? current.relative_humidity_2m : null,
    precipitationMm: Number.isFinite(current.precipitation) ? current.precipitation : null,
    windKmh: Number.isFinite(current.wind_speed_10m) ? current.wind_speed_10m : null,
    condition: weatherCodeLabel(current.weather_code),
    todayHighC: Number.isFinite(forecast?.daily?.temperature_2m_max?.[0]) ? forecast.daily.temperature_2m_max[0] : null,
    todayLowC: Number.isFinite(forecast?.daily?.temperature_2m_min?.[0]) ? forecast.daily.temperature_2m_min[0] : null,
    rainChancePercent: Number.isFinite(forecast?.daily?.precipitation_probability_max?.[0])
      ? forecast.daily.precipitation_probability_max[0] : null,
    sourceName: 'Open-Meteo',
    sourceUrl: 'https://open-meteo.com/',
  }
}

const round = (value) => Math.round(value * 10) / 10

export function renderWeather(weather, { assumed = false } = {}) {
  if (!weather?.found) {
    return `I checked the weather source but could not find a place matching “${weather?.query || 'that location'}”, so I won't guess a temperature. Tell me the city (and country if it is a common name) and I will check again.`
  }
  const placeLabel = [weather.place.name, weather.place.admin1, weather.place.country]
    .filter(Boolean).filter((part, index, parts) => parts.indexOf(part) === index).join(', ')
  const lines = [
    `## Weather in ${placeLabel}`,
    '',
    `Right now: **${round(weather.temperatureC)}°C, ${weather.condition}**` +
      (weather.feelsLikeC !== null ? ` (feels like ${round(weather.feelsLikeC)}°C)` : '') + '.',
  ]
  const details = []
  if (weather.humidityPercent !== null) details.push(`humidity ${Math.round(weather.humidityPercent)}%`)
  if (weather.windKmh !== null) details.push(`wind ${round(weather.windKmh)} km/h`)
  if (weather.precipitationMm !== null) details.push(`precipitation ${round(weather.precipitationMm)} mm`)
  if (details.length) lines.push(`- ${details.join(' · ')}`)
  if (weather.todayHighC !== null && weather.todayLowC !== null) {
    lines.push(`- Today: high ${round(weather.todayHighC)}°C, low ${round(weather.todayLowC)}°C` +
      (weather.rainChancePercent !== null ? `, rain chance up to ${Math.round(weather.rainChancePercent)}%` : '') + '.')
  }
  if (assumed) lines.push('', 'You did not name a place, so I checked Lagos — tell me another city and I will check that instead.')
  lines.push('', `Source: [${weather.sourceName}](${weather.sourceUrl})` +
    (weather.observedAt ? `, observed ${weather.observedAt}${weather.timezone ? ` (${weather.timezone})` : ''}` : '') + '.')
  return lines.join('\n')
}

export async function answerWeatherRequest(intent, { fetchImpl = fetch, signal = null } = {}) {
  try {
    const weather = await fetchWeather({ location: intent.location, fetchImpl, signal })
    return renderWeather(weather, { assumed: intent.assumed === true })
  } catch (error) {
    if (signal?.aborted) throw error
    return `I tried to check the actual weather for ${intent.location} from Open-Meteo, but the source did not answer (${String(error?.message || 'network error').slice(0, 120)}), so I won't invent a temperature. Ask again in a bit and I will re-check the source.`
  }
}
