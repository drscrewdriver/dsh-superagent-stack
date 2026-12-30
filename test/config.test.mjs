import test from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../lib/config.js'
import { resolveConfig } from '../lib/index.js'

test('resolveConfig fills every documented default', () => {
  assert.deepEqual(resolveConfig(undefined), {
    profileDir: '',
    registry: 'npm',
    hostVersion: '',
    registryUrl: '',
    probeTimeoutMs: 8000,
    cacheTtlMs: 300000,
    members: [],
    autoRepair: false,
    includeGovernance: false,
    exposeStatusTool: true,
    exposeRepairTool: false,
    exposePlanTool: true,
    exposeApplyTool: false,
    exposeDowngradeTool: false,
    exposeRollbackTool: false,
    exposeAutoUpdateTool: false,
    installTimeoutMs: 180000,
    allowAutoUpdate: false,
    checkIntervalMinutes: 1440,
    minimumReleaseAgeHours: 24,
    idleWindowMinutes: 5,
    dryRun: true,
    allowMajor: false,
    perMemberChannel: {},
    perMemberPin: {},
    requireIntegrity: true,
    verifyProvenance: false,
  })
})

test('the config schema enforces enums and numeric bounds at mount', () => {
  assert.throws(() => Config({ registry: 'bad' }), /registry/)
  assert.throws(() => Config({ probeTimeoutMs: 10 }), /probeTimeoutMs/)
})

test('unknown keys are rejected by name, so a typo cannot silently switch a feature on', () => {
  assert.throws(() => resolveConfig({ exposeRepairToolTypo: true }), /unknown config key: exposeRepairToolTypo/)
})

test('resolveConfig copies the member array instead of aliasing it', () => {
  const input = { members: ['x'] }
  const first = resolveConfig(input)
  first.members.push('y')
  assert.deepEqual(input.members, ['x'])
})
