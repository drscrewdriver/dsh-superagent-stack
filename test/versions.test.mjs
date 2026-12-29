import test from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions, isOutdated, parseVersion } from '../lib/versions.js'

test('parseVersion accepts plain and pre-release triples, rejects ranges', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3, pre: [] })
  assert.deepEqual(parseVersion('0.6.0-rc.0'), { major: 0, minor: 6, patch: 0, pre: ['rc', '0'] })
  assert.equal(parseVersion('^1.2.3'), undefined)
  assert.equal(parseVersion(undefined), undefined)
})

test('compareVersions orders numeric and pre-release parts', () => {
  assert.equal(compareVersions('1.2.3', '1.2.4'), -1)
  assert.equal(compareVersions('0.6.0', '0.6.0-rc.0'), 1)
  assert.equal(compareVersions('0.6.0-rc.0', '0.6.0-rc.1'), -1)
  assert.equal(compareVersions('0.6.0-rc', '0.6.0-rc.1'), -1)
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0)
  assert.equal(compareVersions('not-a-version', '1.0.0'), undefined)
})

test('isOutdated never reports an unparseable pair as current', () => {
  assert.equal(isOutdated('0.5.13', '0.6.0'), true)
  assert.equal(isOutdated('0.6.0', '0.6.0'), false)
  assert.equal(isOutdated('0.7.0', '0.6.0'), false)
  assert.equal(isOutdated(undefined, '0.6.0'), false)
  assert.equal(isOutdated('0.5.0', undefined), false)
})
