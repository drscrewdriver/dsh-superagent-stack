import test from 'node:test'
import assert from 'node:assert/strict'
import { createSuiteTools } from '../lib/tools.js'

function base(overrides = {}) {
  const calls = []
  const deps = {
    status: async () => ({ summary: {}, members: [] }),
    repair: async () => ({ results: [], restartRequired: false }),
    repairEnabled: () => false,
    plan: async (args) => { calls.push(['plan', args]); return { steps: [{ member: 'dsh-progress-union' }], skipped: [] } },
    planEnabled: () => true,
    apply: async (args) => { calls.push(['apply', args]); return { ok: true, state: args.dryRun === false ? 'applied' : 'dry-run' } },
    applyEnabled: () => true,
    downgrade: async (args) => { calls.push(['downgrade', args]); return { ok: true } },
    downgradeEnabled: () => true,
    rollback: async (args) => { calls.push(['rollback', args]); return { ok: true } },
    rollbackEnabled: () => true,
    autoUpdate: async (args) => { calls.push(['auto_update', args]); return { ok: true, policy: {} } },
    autoUpdateEnabled: () => true,
    ...overrides,
  }
  return { deps, calls, tools: createSuiteTools(deps), byName: Object.fromEntries(createSuiteTools(deps).map(tool => [tool.name, tool])) }
}

test('new stack tools are created only when their callbacks are supplied, in stable order', () => {
  const { tools, byName } = base()
  assert.deepEqual(Object.keys(byName), [
    'sa_suite_status', 'sa_suite_repair', 'sa_suite_plan', 'sa_suite_apply',
    'sa_suite_downgrade', 'sa_suite_rollback', 'sa_suite_auto_update',
  ])
  const minimal = createSuiteTools({ status: async () => ({}), repair: async () => ({}), repairEnabled: () => false })
  assert.deepEqual(minimal.map(tool => tool.name), ['sa_suite_status', 'sa_suite_repair'])
  assert.equal(tools.length, 7)
})

test('plan preview forwards filters and renders readable JSON', async () => {
  const { byName, calls } = base()
  const value = await byName.sa_suite_plan.execute({ members: ['dsh-progress-union'] })
  assert.equal(calls[0][0], 'plan')
  assert.deepEqual(value.steps[0], { member: 'dsh-progress-union' })
  const blocks = byName.sa_suite_plan.output.render({}, value)
  assert.match(blocks[0].text, /dsh-progress-union/)
})

test('apply tool refuses when gate is off and defaults to not overriding dryRun', async () => {
  const off = base({ applyEnabled: () => false })
  const refused = await off.byName.sa_suite_apply.execute({ dryRun: false })
  assert.equal(refused.state, 'refused')
  assert.match(refused.refused, /disabled/)
  assert.equal(off.calls.length, 0)

  const on = base()
  await on.byName.sa_suite_apply.execute({ members: ['dsh-progress-union', 4, 'x'] })
  assert.deepEqual(on.calls[0], ['apply', { dryRun: undefined, members: ['dsh-progress-union', 'x'] }])
  await on.byName.sa_suite_apply.execute({ dryRun: false })
  assert.equal(on.calls[1][1].dryRun, false)
  await on.byName.sa_suite_apply.execute({ dryRun: 'false' })
  assert.equal(on.calls[2][1].dryRun, undefined, 'a non-boolean dryRun must not accidentally enable writes')
})

test('downgrade requires member+version and only passes allowMajor when literally true', async () => {
  const { byName, calls } = base()
  const missing = await byName.sa_suite_downgrade.execute({ member: 'dsh-progress-union' })
  assert.equal(missing.ok, false)
  const value = await byName.sa_suite_downgrade.execute({ member: 'dsh-progress-union', version: '0.26.53', allowMajor: 'yes' })
  assert.equal(value.ok, true)
  assert.deepEqual(calls[0], ['downgrade', { member: 'dsh-progress-union', version: '0.26.53', allowMajor: false }])
  const off = base({ downgradeEnabled: () => false })
  assert.match((await off.byName.sa_suite_downgrade.execute({ member: 'x', version: '1.0.0' })).refused, /disabled/)
})

test('rollback and auto_update honor their gates and pass narrow payloads', async () => {
  const { byName, calls } = base()
  await byName.sa_suite_rollback.execute({ snapshotId: 'snap-1' })
  await byName.sa_suite_rollback.execute({})
  await byName.sa_suite_auto_update.execute({ policy: { dryRun: false, bogus: true } })
  assert.deepEqual(calls[0], ['rollback', { snapshotId: 'snap-1' }])
  assert.deepEqual(calls[1], ['rollback', { snapshotId: undefined }])
  assert.deepEqual(calls[2], ['auto_update', { policy: { dryRun: false, bogus: true } }])
  const offR = base({ rollbackEnabled: () => false })
  assert.match((await offR.byName.sa_suite_rollback.execute({})).refused, /disabled/)
  const offA = base({ autoUpdateEnabled: () => false })
  assert.match((await offA.byName.sa_suite_auto_update.execute({})).refused, /disabled/)
})
