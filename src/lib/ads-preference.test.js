import test from 'node:test'
import assert from 'node:assert/strict'
import { ADS_OPT_OUT_KEY, getAdsOptOut, setAdsOptOut } from './ads-preference.js'

function fakeStorage() {
  const map = new Map()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  }
}

test('ads opt-out persists locally and can be turned back on free', () => {
  const storage = fakeStorage()
  assert.equal(getAdsOptOut(storage), false)
  setAdsOptOut(true, storage)
  assert.equal(storage.getItem(ADS_OPT_OUT_KEY), 'yes')
  assert.equal(getAdsOptOut(storage), true)
  setAdsOptOut(false, storage)
  assert.equal(getAdsOptOut(storage), false)
})

test('ads opt-out survives broken storage', () => {
  const broken = { getItem() { throw new Error('no') }, setItem() { throw new Error('no') }, removeItem() { throw new Error('no') } }
  assert.equal(getAdsOptOut(broken), false)
  assert.equal(setAdsOptOut(true, broken), true)
})
