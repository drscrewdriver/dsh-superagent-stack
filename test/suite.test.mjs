import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSuite, classifyMember, summarize } from '../lib/suite.js'
import { DEFAULT_MEMBERS } from '../lib/members.js'

const spec = { name: 'dsh-im-union', pin: '^0.6.0-rc.0', role: 'inbound' }

function classify(overrides = {}) {
  return classifyMember({
    spec,
    installed: { installed: true, version: '0.6.0-rc.0' },
    enabled: true,
    activated: true,
    latest: { latest: '0.6.0-rc.0' },
    ...overrides,
  })
}

test('installed + active + current is ok', () => {
  const row = classify()
  assert.equal(row.tier, 'ok')
  assert.equal(row.action, '')
  assert.deepEqual(row.notes, [])
})

test('missing install fails with an install action', () => {
  const row = classify({ installed: { installed: false, note: 'not installed in this profile' } })
  assert.equal(row.tier, 'fail')
  assert.equal(row.action, 'install dsh-im-union')
})

test('installed but not enabled warns and asks for enable', () => {
  const row = classify({ enabled: false, activated: false })
  assert.equal(row.tier, 'warn')
  assert.equal(row.action, 'enable dsh-im-union')
})

test('enabled but not active in this process warns about restart, not failure', () => {
  const row = classify({ activated: false })
  assert.equal(row.tier, 'warn')
  assert.equal(row.action, 'restart the host')
})

test('outdated member warns with both versions in the note', () => {
  const row = classify({ latest: { latest: '0.6.0' } })
  assert.equal(row.tier, 'warn')
  assert.equal(row.action, 'update dsh-im-union')
  assert.match(row.notes[0], /0\.6\.0-rc\.0 → 0\.6\.0/)
})

test('an unreachable registry keeps the row ok and states the unknown', () => {
  const row = classify({ latest: { error: 'registry answered HTTP 503' } })
  assert.equal(row.tier, 'ok')
  assert.match(row.notes[0], /registry answered HTTP 503/)
})

test('summarize counts only clean rows as ready', () => {
  const summary = summarize([
    { tier: 'ok' }, { tier: 'warn' }, { tier: 'fail' }, { tier: 'skipped' },
  ])
  assert.deepEqual(summary, { total: 4, ok: 1, warn: 1, fail: 1, skipped: 1, readyText: '1/4' })
})

test('checkSuite keeps membership order and marks a disabled member', async () => {
  const report = await checkSuite(DEFAULT_MEMBERS, {
    profileName: 'desktop',
    profileDir: '/profile',
    startedBundles: ['dsh-im-union'],
    readEnabled: async () => ['dsh-im-union', 'dsh-union-taskboard'],
    readInstalled: async (name) => (name === 'dsh-im-union' ? { installed: true, version: '0.6.0-rc.0' } : { installed: false }),
    latest: async () => ({ error: 'offline' }),
    now: () => new Date('2026-12-09T00:00:00.000Z'),
  })
  assert.deepEqual(report.members.map(member => member.name), DEFAULT_MEMBERS.map(member => member.name))
  assert.equal(report.members[0].tier, 'ok')
  // Enabled in the manifest but absent from node_modules is a failure, not a warning:
  // installing is the precondition for activating.
  assert.equal(report.members[1].tier, 'fail')
  assert.equal(report.members[1].enabled, true)
  assert.equal(report.members[2].tier, 'fail')
  assert.equal(report.summary.readyText, '1/4')
  assert.equal(report.checkedAt, '2026-12-09T00:00:00.000Z')
})
