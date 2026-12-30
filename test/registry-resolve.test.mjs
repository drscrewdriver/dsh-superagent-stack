import test from 'node:test'
import assert from 'node:assert/strict'
import { RegistryProbe, parsePackument } from '../lib/registry.js'

function packument(overrides = {}) {
  return {
    'dist-tags': { latest: '2.0.0', next: '1.5.0', beta: '1.2.0' },
    time: { '1.0.0': '2026-01-01T00:00:00.000Z', '1.5.0': '2026-02-01T00:00:00.000Z', '2.0.0': '2026-03-01T00:00:00.000Z' },
    versions: {
      '1.0.0': { version: '1.0.0', engines: { dsh: '>=0.2.0-0 <0.4.0-0' }, dist: { integrity: 'sha512-old', shasum: 'a' } },
      '1.5.0': { version: '1.5.0', engines: { dsh: '>=0.2.0-0 <0.4.0-0' }, dist: { integrity: 'sha512-mid', shasum: 'b' }, deprecated: 'broken' },
      '2.0.0': { version: '2.0.0', engines: { dsh: '>=0.2.0-0 <0.4.0-0' }, dist: { integrity: 'sha512-new', shasum: 'c', attestations: { provenance: { url: 'https://example.test/prov' } } } },
    },
    ...overrides,
  }
}

function probe(options = {}) {
  return new RegistryProbe({ registry: 'npm', probeTimeoutMs: 1000, cacheTtlMs: 60_000, ...options })
}

test('resolve reads the requested runtime dist-tag and exposes all candidates newest first', async () => {
  const urls = []
  const instance = probe({ fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => packument() } } })
  const answer = await instance.resolve('dsh-progress-union', 'latest')
  assert.equal(answer.latest, '2.0.0')
  assert.equal(answer.distTag, 'latest')
  assert.equal(answer.integrity, 'sha512-new')
  assert.equal(answer.provenanceTier, 'verified')
  assert.deepEqual(answer.candidates.map(item => item.version), ['2.0.0', '1.5.0', '1.0.0'])
  assert.equal(urls[0], 'https://registry.npmjs.org/dsh-progress-union')
  const beta = await instance.resolve('dsh-progress-union', 'beta')
  assert.equal(beta.latest, undefined, 'beta target is missing from versions, so resolver must say error rather than reuse latest')
  assert.match(beta.error, /dist-tag beta not found/)
})

test('a valid tag pointing at an older prerelease is returned as that version', async () => {
  const doc = packument()
  doc['dist-tags'].beta = '1.5.0'
  const instance = probe({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => doc }) })
  const answer = await instance.resolve('pkg', 'beta')
  assert.equal(answer.latest, '1.5.0')
  assert.equal(answer.provenanceTier, 'unavailable')
})

test('failed primary falls back to npmmirror and caches an error only briefly', async () => {
  let calls = 0
  const instance = probe({
    fetchImpl: async (url) => {
      calls += 1
      if (url.startsWith('https://registry.npmjs.org')) return { ok: false, status: 500, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => packument() }
    },
  })
  const answer = await instance.resolve('pkg', 'latest')
  assert.equal(answer.latest, '2.0.0')
  assert.equal(calls, 2)
  await instance.resolve('pkg', 'latest')
  assert.equal(calls, 2, 'successful fallback answer must be cached')
})

test('both registries failing yields an error naming both and no invented version', async () => {
  const instance = probe({ fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) })
  const answer = await instance.resolve('pkg', 'latest')
  assert.equal(answer.latest, undefined)
  assert.match(answer.error, /npmjs.*404/)
  assert.match(answer.error, /npmmirror.*404/)
})

test('concurrent resolve calls are single-flight', async () => {
  let calls = 0
  const instance = probe({
    fetchImpl: async () => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 5))
      return { ok: true, status: 200, json: async () => packument() }
    },
  })
  const [a, b, c] = await Promise.all([instance.resolve('pkg', 'latest'), instance.resolve('pkg', 'latest'), instance.resolve('pkg', 'latest')])
  assert.equal(calls, 1)
  assert.equal(a, b)
  assert.equal(b, c)
})

test('cache TTL is honored and clear drops both caches', async () => {
  let clock = 0
  let calls = 0
  const instance = probe({ now: () => clock, cacheTtlMs: 1000, fetchImpl: async () => { calls += 1; return { ok: true, status: 200, json: async () => packument() } } })
  await instance.resolve('pkg', 'latest')
  clock = 500
  await instance.resolve('pkg', 'latest')
  assert.equal(calls, 1)
  clock = 1001
  await instance.resolve('pkg', 'latest')
  assert.equal(calls, 2)
  instance.clear()
  await instance.resolve('pkg', 'latest')
  assert.equal(calls, 3)
})

test('parsePackument rejects malformed answers instead of returning a version', () => {
  assert.match(parsePackument({}, 'latest').error, /dist-tags\/versions/)
  assert.match(parsePackument({ 'dist-tags': { latest: '1.0.0' }, versions: {} }, 'latest').error, /not found/)
})

test('legacy latest keeps its /latest endpoint and cache contract', async () => {
  const urls = []
  const instance = probe({ fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ version: '3.0.0' }) } } })
  assert.deepEqual(await instance.latest('pkg'), { latest: '3.0.0' })
  assert.equal(urls[0], 'https://registry.npmjs.org/pkg/latest')
})
