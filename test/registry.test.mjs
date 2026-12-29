import test from 'node:test'
import assert from 'node:assert/strict'
import { RegistryProbe } from '../lib/registry.js'

function probe(overrides = {}) {
  return new RegistryProbe({
    registry: 'npm',
    probeTimeoutMs: 1000,
    cacheTtlMs: 60_000,
    ...overrides,
  })
}

test('latest reads the version out of a registry answer', async () => {
  const calls = []
  const instance = probe({
    fetchImpl: async (url) => {
      calls.push(url)
      return { ok: true, status: 200, json: async () => ({ version: '1.4.0' }) }
    },
  })
  assert.deepEqual(await instance.latest('pkg'), { latest: '1.4.0' })
  assert.equal(calls[0], 'https://registry.npmjs.org/pkg/latest')
})

test('a non-2xx answer is an error, never a version', async () => {
  const instance = probe({ fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) })
  const result = await instance.latest('pkg')
  assert.equal(result.latest, undefined)
  assert.match(result.error, /404/)
})

test('a throwing fetch is reported, not propagated', async () => {
  const instance = probe({ fetchImpl: async () => { throw new Error('dns failure') } })
  assert.deepEqual(await instance.latest('pkg'), { error: 'dns failure' })
})

test('answers are cached within the TTL and dropped after it', async () => {
  let clock = 0
  let calls = 0
  const instance = probe({
    now: () => clock,
    cacheTtlMs: 1000,
    fetchImpl: async () => {
      calls += 1
      return { ok: true, status: 200, json: async () => ({ version: '2.0.0' }) }
    },
  })
  await instance.latest('pkg')
  clock = 500
  await instance.latest('pkg')
  assert.equal(calls, 1)
  clock = 1001
  await instance.latest('pkg')
  assert.equal(calls, 2)
  instance.clear()
  await instance.latest('pkg')
  assert.equal(calls, 3)
})

test('the npmmirror base and an explicit override are both honoured', async () => {
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(url)
    return { ok: true, status: 200, json: async () => ({ version: '1.0.0' }) }
  }
  await probe({ registry: 'npmmirror', fetchImpl }).latest('pkg')
  await probe({ registryUrl: 'https://mirror.local/', fetchImpl }).latest('pkg')
  assert.deepEqual(urls, ['https://registry.npmmirror.com/pkg/latest', 'https://mirror.local/pkg/latest'])
})
