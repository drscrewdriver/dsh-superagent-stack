import test from 'node:test'
import assert from 'node:assert/strict'
import { createSuiteTools, renderStatus } from '../lib/tools.js'

const report = {
  profileName: 'desktop',
  profileDir: '/profile',
  checkedAt: '2026-12-09T00:00:00.000Z',
  members: [
    { name: 'dsh-im-union', role: 'inbound', pin: '^0.6.0-rc.0', installed: true, installedVersion: '0.6.0-rc.0', enabled: true, activated: true, latest: '0.6.0-rc.0', tier: 'ok', notes: [], action: '' },
    { name: 'dsh-progress-union', role: 'progress', pin: '^0.11.2', installed: false, enabled: false, activated: false, latest: '0.11.2', tier: 'fail', notes: ['not installed'], action: 'install dsh-progress-union' },
  ],
  summary: { total: 2, ok: 1, warn: 0, fail: 1, skipped: 0, readyText: '1/2' },
}

function deps(overrides = {}) {
  return {
    status: async () => report,
    repair: async () => ({ results: [], restartRequired: false }),
    repairEnabled: () => true,
    ...overrides,
  }
}

test('both tools are defined with the sa_ prefix and JSON schemas', () => {
  const tools = createSuiteTools(deps())
  assert.deepEqual(tools.map(tool => tool.name), ['sa_suite_status', 'sa_suite_repair'])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string')
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
  }
})

test('status tool returns schema-shaped rows and omits absent versions', async () => {
  const [status] = createSuiteTools(deps())
  const value = await status.execute({})
  assert.equal(value.readyText, '1/2')
  assert.equal(value.members.length, 2)
  assert.equal('installedVersion' in value.members[1], false)
  assert.equal(value.members[1].tier, 'fail')
  const text = status.output.render({}, value)[0].text
  assert.match(text, /1\/2 ready/)
  assert.match(text, /FAIL dsh-progress-union/)
})

test('status render keeps one line per member plus its action', () => {
  const text = renderStatus(report)
  assert.equal(text.split('\n').filter(line => line.includes('dsh-im-union')).length, 1)
  assert.match(text, /→ install dsh-progress-union/)
})

test('repair tool refuses when the settings disable it', async () => {
  const [, repair] = createSuiteTools(deps({ repairEnabled: () => false }))
  const value = await repair.execute({ members: ['dsh-im-union'] })
  assert.equal(value.ok, false)
  assert.match(value.refused, /disabled/)
  assert.deepEqual(value.results, [])
})

test('repair tool forwards the member filter and reports the restart', async () => {
  let seen
  const [, repair] = createSuiteTools(deps({
    repair: async (names) => {
      seen = names
      return { results: [{ member: 'dsh-im-union', changed: true, ok: true, action: 'install', detail: 'done' }], restartRequired: true }
    },
  }))
  const value = await repair.execute({ members: ['dsh-im-union', 7, null] })
  assert.deepEqual(seen, ['dsh-im-union'])
  assert.equal(value.ok, true)
  assert.equal(value.restartRequired, true)
  assert.match(repair.output.render({}, value)[0].text, /Restart the host/)
})
