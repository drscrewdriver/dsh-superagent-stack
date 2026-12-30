import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDowngradePlan, buildPlan, satisfiesDsh } from '../lib/plan.js'
import { parsePackument } from '../lib/registry.js'
import { DEFAULT_MEMBERS, topoOrder } from '../lib/members.js'

const spec = name => DEFAULT_MEMBERS.find(member => member.name === name)
const now = Date.parse('2026-12-30T10:00:00.000Z')

function doc(target, versions, times = {}) {
  const out = { 'dist-tags': { latest: target }, time: {}, versions: {} }
  for (const [version, extra = {}] of Object.entries(versions)) {
    out.time[version] = times[version] ?? '2026-12-20T00:00:00.000Z'
    out.versions[version] = {
      version,
      engines: { dsh: extra.engines ?? '>=0.2.0-0 <0.4.0-0' },
      dist: { integrity: extra.integrity ?? `sha512-${version}` },
      ...(extra.deprecated === undefined ? {} : { deprecated: extra.deprecated }),
    }
  }
  return out
}
const probe = (target, versions, times) => parsePackument(doc(target, versions, times), 'latest')
const member = (name, installedVersion, enabled = true) => ({ spec: spec(name), installedVersion, enabled })
function policy(extra = {}) {
  return { hostVersion: '0.3.0-rc.4', now, minimumReleaseAgeMs: 24 * 3600_000, ...extra }
}

test('satisfiesDsh handles comparators, caret, tilde, unions and refuses malformed ranges', () => {
  assert.equal(satisfiesDsh('0.3.0-rc.4', '>=0.2.0-0 <0.4.0-0'), true)
  assert.equal(satisfiesDsh('0.4.0-rc.1', '>=0.2.0-0 <0.4.0-0'), false)
  assert.equal(satisfiesDsh('0.2.5', '^0.2.0-0'), true)
  assert.equal(satisfiesDsh('0.3.0', '^0.2.0-0'), false)
  assert.equal(satisfiesDsh('1.4.0', '^1.2.0'), true)
  assert.equal(satisfiesDsh('2.0.0', '^1.2.0'), false)
  assert.equal(satisfiesDsh('1.2.9', '~1.2.3'), true)
  assert.equal(satisfiesDsh('1.3.0', '~1.2.3'), false)
  assert.equal(satisfiesDsh('0.3.0', '<0.2.0 || >=0.3.0'), true)
  assert.equal(satisfiesDsh('0.2.5', 'not-a-range'), false)
})

test('topological order places progress-union before taskboard', () => {
  const names = topoOrder(DEFAULT_MEMBERS).map(member => member.name)
  assert.ok(names.indexOf('dsh-progress-union') < names.indexOf('dsh-union-taskboard'))
})

test('buildPlan emits upgrades in dependency order with integrity pins', () => {
  const targets = {
    'dsh-union-taskboard': probe('0.16.5', { '0.16.5': {} }),
    'dsh-progress-union': probe('0.26.54', { '0.26.54': {} }),
  }
  const plan = buildPlan([
    member('dsh-union-taskboard', '0.16.4'),
    member('dsh-progress-union', '0.26.53'),
  ], targets, policy())
  assert.deepEqual(plan.steps.map(step => step.member), ['dsh-progress-union', 'dsh-union-taskboard'])
  assert.ok(plan.steps.every(step => step.action === 'upgrade'))
  assert.equal(plan.steps[1].integrity, 'sha512-0.16.5')
})

test('the release-age guard skips a too-fresh target and selects the next newest eligible version', () => {
  const targets = {
    'dsh-progress-union': probe('0.26.56', { '0.26.56': {}, '0.26.55': {}, '0.26.54': {} }, {
      '0.26.56': '2026-12-30T09:00:00.000Z',
      '0.26.55': '2026-12-20T00:00:00.000Z',
      '0.26.54': '2026-12-19T00:00:00.000Z',
    }),
  }
  const plan = buildPlan([member('dsh-progress-union', '0.26.53')], targets, policy())
  assert.equal(plan.steps.length, 1)
  assert.equal(plan.steps[0].to, '0.26.55')
  assert.match(plan.steps[0].reason, /upgrade/)
})

test('a target with no aged eligible version is reported as RELEASE_TOO_FRESH', () => {
  const targets = { 'dsh-progress-union': probe('0.26.56', { '0.26.56': {} }, { '0.26.56': '2026-12-30T09:00:00.000Z' }) }
  const plan = buildPlan([member('dsh-progress-union', '0.26.53')], targets, policy())
  assert.equal(plan.steps.length, 0)
  assert.equal(plan.skipped.find(skip => skip.member === 'dsh-progress-union').code, 'RELEASE_TOO_FRESH')
})

test('engines.dsh excludes an incompatible target and major updates need explicit authorization', () => {
  const incompatible = { 'dsh-progress-union': probe('0.26.60', { '0.26.60': { engines: '>=0.4.0-0 <0.5.0-0' } }) }
  const a = buildPlan([member('dsh-progress-union', '0.26.53')], incompatible, policy())
  assert.equal(a.steps.length, 0)
  assert.equal(a.skipped[0].code, 'ENGINE_INCOMPATIBLE')

  const major = { 'dsh-progress-union': probe('1.0.0', { '1.0.0': {} }) }
  const b = buildPlan([member('dsh-progress-union', '0.26.53')], major, policy())
  assert.equal(b.steps.length, 0)
  assert.equal(b.skipped[0].code, 'MAJOR_NOT_AUTHORIZED')
  const c = buildPlan([member('dsh-progress-union', '0.26.53')], major, policy({ allowMajor: true }))
  assert.equal(c.steps.length, 1)
  assert.equal(c.steps[0].requiresMajorAuthorization, true)
})

test('pins act only as an upper bound: drift is reported, never auto-downgraded', () => {
  const targets = { 'dsh-progress-union': probe('0.27.1', { '0.27.1': {} }) }
  const drifted = buildPlan([member('dsh-progress-union', '0.27.0')], targets, policy({ pins: { 'dsh-progress-union': '0.26.53' } }))
  assert.equal(drifted.steps.length, 0)
  assert.equal(drifted.skipped[0].code, 'PIN_DRIFT')
  assert.match(drifted.skipped[0].reason, /never auto-downgraded/)

  const ceiling = probe('0.26.60', { '0.26.60': {}, '0.26.55': {}, '0.26.54': {} })
  const capped = buildPlan([member('dsh-progress-union', '0.26.53')], { 'dsh-progress-union': ceiling }, policy({ pins: { 'dsh-progress-union': '0.26.55' } }))
  assert.equal(capped.steps.length, 1)
  assert.equal(capped.steps[0].to, '0.26.55')
})

test('installed already at or newer than the tag target produces no upgrade; disabled members get enable', () => {
  const targets = { 'dsh-progress-union': probe('0.26.53', { '0.26.53': {} }) }
  const at = buildPlan([member('dsh-progress-union', '0.26.53', false)], targets, policy())
  assert.deepEqual(at.steps.map(step => step.action), ['enable'])
  assert.equal(at.skipped.find(skip => skip.member === 'dsh-progress-union').code, 'ALREADY_AT_TAG')
  const newer = buildPlan([member('dsh-progress-union', '0.27.0')], { 'dsh-progress-union': probe('0.26.53', { '0.26.53': {} }) }, policy())
  assert.equal(newer.steps.length, 0)
  assert.equal(newer.skipped[0].code, 'INSTALLED_BEYOND_TAG')
})

test('a missing host version refuses engine guesses instead of pretending compatibility', () => {
  const targets = { 'dsh-progress-union': probe('0.26.54', { '0.26.54': {} }) }
  const plan = buildPlan([member('dsh-progress-union', '0.26.53')], targets, { now, minimumReleaseAgeMs: 0 })
  assert.equal(plan.steps.length, 0)
  assert.equal(plan.skipped[0].code, 'HOST_VERSION_UNKNOWN')
})

test('explicit downgrade uses the named target and cross-major needs authorization', () => {
  const info = probe('0.26.60', { '0.26.60': {}, '0.26.53': {} })
  const current = [member('dsh-progress-union', '0.26.60')]
  const plan = buildDowngradePlan(current, [{ name: 'dsh-progress-union', version: '0.26.53' }], { 'dsh-progress-union': info }, policy())
  assert.equal(plan.steps.length, 1)
  assert.equal(plan.steps[0].action, 'downgrade')
  assert.equal(plan.steps[0].to, '0.26.53')
  assert.equal(plan.steps[0].integrity, 'sha512-0.26.53')

  const cross = buildDowngradePlan([member('dsh-progress-union', '1.0.0')], [{ name: 'dsh-progress-union', version: '0.26.53' }], { 'dsh-progress-union': info }, policy())
  assert.equal(cross.steps.length, 0)
  assert.equal(cross.skipped[0].code, 'MAJOR_NOT_AUTHORIZED')
  const upward = buildDowngradePlan(current, [{ name: 'dsh-progress-union', version: '0.26.60' }], { 'dsh-progress-union': info }, policy())
  assert.equal(upward.skipped[0].code, 'NOT_A_DOWNGRADE')
})
