import test from 'node:test'
import assert from 'node:assert/strict'
import { readMarketHints, hintFor } from '../lib/market-bridge.js'

const ok = value => ({ ok: true, status: 200, json: async () => value })

test('without a market origin the bridge is registry-only and makes zero requests', async () => {
  let calls = 0
  const result = await readMarketHints({ fetchImpl: async () => { calls += 1; return ok({}) } })
  assert.equal(result.tier, 'registry-only')
  assert.deepEqual(result.hints, [])
  assert.equal(calls, 0)
})

test('stable market returns read-only hints and panel entry; every request is GET', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method })
    if (url.endsWith('/capabilities')) return ok({ stability: 'stable', updates: true })
    return ok({ checked: 2, updatable: 1, packages: [{ name: 'dsh-progress-union', latestVersion: '0.26.54', channel: 'latest', publishedAt: '2026-12-20T00:00:00Z', provenanceTier: 'verified' }] })
  }
  const result = await readMarketHints({ origin: 'http://127.0.0.1:9999/', fetchImpl })
  assert.equal(result.tier, 'market-hints')
  assert.equal(result.hints.length, 1)
  assert.equal(hintFor(result, 'dsh-progress-union').version, '0.26.54')
  assert.deepEqual(result.panel, { label: 'Plugin Market', href: '/dsh-market' })
  assert.deepEqual(calls.map(call => call.method), ['GET', 'GET'])
  assert.ok(calls.every(call => call.method !== 'POST'))
  assert.equal(calls[0].url, 'http://127.0.0.1:9999/dsh-market/api/v1/capabilities')
})

test('401/403 capability responses degrade silently to registry-only', async () => {
  for (const status of [401, 403]) {
    const result = await readMarketHints({ origin: 'http://127.0.0.1:9', fetchImpl: async () => ({ ok: false, status, json: async () => ({}) }) })
    assert.equal(result.tier, 'registry-only')
    assert.match(result.reason, new RegExp(String(status)))
  }
})

test('beta stability degrades to registry-only without reading updates', async () => {
  let calls = 0
  const result = await readMarketHints({ origin: 'http://127.0.0.1:9', fetchImpl: async () => { calls += 1; return ok({ stability: 'beta' }) } })
  assert.equal(result.tier, 'registry-only')
  assert.match(result.reason, /beta/)
  assert.equal(calls, 1)
})

test('schema drift degrades cleanly at both capabilities and summary', async () => {
  const cap = await readMarketHints({ origin: 'http://127.0.0.1:9', fetchImpl: async () => ok({ stability: 'stable', updates: true }) })
  assert.equal(cap.tier, 'registry-only')
  assert.match(cap.reason, /schema drift/)

  let calls = 0
  const summary = await readMarketHints({ origin: 'http://127.0.0.1:9', fetchImpl: async () => {
    calls += 1
    return calls === 1 ? ok({ stability: 'stable', updates: true }) : ok({ checked: 'nope', packages: [] })
  } })
  assert.equal(summary.tier, 'registry-only')
  assert.match(summary.reason, /schema drift/)
})

test('timeout, thrown errors and 5xx never throw and always fall back', async () => {
  const thrown = await readMarketHints({ origin: 'http://127.0.0.1:9', fetchImpl: async () => { throw new Error('timeout') } })
  assert.equal(thrown.tier, 'registry-only')
  assert.match(thrown.reason, /timeout/)
  const server = await readMarketHints({ origin: 'http://127.0.0.1:9', fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) })
  assert.equal(server.tier, 'registry-only')
  assert.match(server.reason, /503/)
})
