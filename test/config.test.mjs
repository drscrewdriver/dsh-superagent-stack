import test from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../lib/config.js'
import { resolveConfig } from '../lib/index.js'

test('resolveConfig fills every documented default', () => {
  assert.deepEqual(resolveConfig(undefined), {
    profileDir: '',
    registry: 'npm',
    registryUrl: '',
    probeTimeoutMs: 8000,
    cacheTtlMs: 300000,
    members: [],
    autoRepair: false,
    includeGovernance: false,
    exposeStatusTool: true,
    exposeRepairTool: false,
    installTimeoutMs: 180000,
  })
})

test('the config schema enforces enums and numeric bounds at mount', () => {
  assert.throws(() => Config({ registry: 'bad' }), /registry/)
  assert.throws(() => Config({ probeTimeoutMs: 10 }), /probeTimeoutMs/)
})

test('unknown keys are ignored by resolveConfig, so a typo cannot switch a feature on', () => {
  const resolved = resolveConfig({ exposeRepairToolTypo: true })
  assert.equal(resolved.exposeRepairTool, false)
  assert.equal('exposeRepairToolTypo' in resolved, false)
})

test('resolveConfig copies the member array instead of aliasing it', () => {
  const input = { members: ['x'] }
  const first = resolveConfig(input)
  first.members.push('y')
  assert.deepEqual(input.members, ['x'])
})
