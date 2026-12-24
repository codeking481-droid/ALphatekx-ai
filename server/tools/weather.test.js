import test from 'node:test'
import assert from 'node:assert/strict'
import { answerWeatherRequest, extractLocation, fetchWeather, parseWeatherRequest, renderWeather } from './weather.js'

test('weather asks parse with their place, non-weather does not', () => {
  assert.deepEqual(parseWeatherRequest('What is the weather in Lagos today?'), { kind: 'weather', location: 'Lagos', assumed: false })
  assert.equal(parseWeatherRequest('Lagos weather').location, 'Lagos')
  assert.equal(parseWeatherRequest('How is the weather today?').location, 'Lagos, Nigeria')
  assert.equal(parseWeatherRequest('Write a poem about weather'), null)
  assert.equal(parseWeatherRequest('That tool returned garbage and empty results about Lagos weather'), null)
  assert.equal(extractLocation('Lagos weather'), 'Lagos')
})

function fakeFetch(urls) {
  return async (url) => {
    urls.push(String(url))
    if (String(url).includes('geocoding-api')) {
      return { ok: true, json: async () => ({ results: [{ name: 'Lagos', admin1: 'Lagos', country: 'Nigeria', latitude: 6.45, longitude: 3.4, timezone: 'Africa/Lagos' }] }) }
    }
    return {
      ok: true,
      json: async () => ({
        timezone: 'Africa/Lagos',
        current: { time: '2026-12-24T00:15', temperature_2m: 27.4, apparent_temperature: 31.2, relative_humidity_2m: 82, precipitation: 0, weather_code: 2, wind_speed_10m: 11.5 },
        daily: { temperature_2m_max: [31.1], temperature_2m_min: [25.3], precipitation_probability_max: [40] },
      }),
    }
  }
}

test('fetchWeather returns actual sourced conditions and renders them', async () => {
  const urls = []
  const weather = await fetchWeather({ location: 'Lagos', fetchImpl: fakeFetch(urls) })
  assert.equal(weather.found, true)
  assert.equal(weather.temperatureC, 27.4)
  assert.equal(weather.condition, 'partly cloudy')
  const reply = renderWeather(weather)
  assert.match(reply, /Weather in Lagos, Nigeria/)
  assert.match(reply, /27\.4°C, partly cloudy/)
  assert.match(reply, /humidity 82%/)
  assert.match(reply, /Source: \[Open-Meteo\]\(https:\/\/open-meteo\.com\/\), observed 2026-12-24T00:15 \(Africa\/Lagos\)/)
  assert.equal(urls.length, 2)
})

test('unknown place and source failure never invent a temperature', async () => {
  const notFound = await fetchWeather({
    location: 'Nowhereville',
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [] }) }),
  })
  assert.equal(notFound.found, false)
  assert.match(renderWeather(notFound), /won't guess/)
  const reply = await answerWeatherRequest(
    { location: 'Lagos', assumed: false },
    { fetchImpl: async () => { throw new Error('network down') } },
  )
  assert.match(reply, /won't invent a temperature/)
  assert.doesNotMatch(reply, /\d+°C/)
})
