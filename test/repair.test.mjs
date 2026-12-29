import test from 'node:test'
import assert from 'node:assert/strict'
import { installArgv, repairSuite } from '../lib/repair.js'

function row(overrides = {}) {
  return {
    name: 'dsh-im-union',
    role: 'inbound',
    pin: '^0.6.0-rc.0',
    installed: true,
    installedVersion: '0.6.0-rc.0',
    enabled: true,
    activated: true,
    tier: 'ok',
    notes: [],
    action: '',
    ...overrides,
  }
}

test('installArgv keeps the launcher argv prefix in front of the subcommand', () => {
  assert.deepEqual(installArgv({ command: 'pnpm', args: ['--config', 'x'] }, 'p@1'), {
    command: 'pnpm',
    args: ['--config', 'x', 'add', 'p@1'],
  })
  assert.deepEqual(installArgv(undefined, 'p@1'), { command: 'npm', args: ['install', 'p@1'] })
  assert.deepEqual(installArgv({ command: 'npm', args: [] }, 'p@1').args, ['install', 'p@1'])
})

test('a missing member is installed from its bounded pin', async () => {
  const runs = []
  const outcome = await repairSuite(
    {
      profileDir: '/profile',
      packageManager: { command: 'pnpm', args: [] },
      installTimeoutMs: 1000,
      enable: async () => undefined,
      runner: { run: async (command, args) => { runs.push([command, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' } } },
    },
    [row({ installed: false, installedVersion: undefined, enabled: false, activated: false, tier: 'fail', notes: ['not installed'] })],
    [],
  )
  assert.deepEqual(runs, ['pnpm add dsh-im-union@^0.6.0-rc.0'])
  assert.equal(outcome.results[0].changed, true)
  assert.equal(outcome.restartRequired, true)
})

test('an enabled-but-inactive member only reports the restart', async () => {
  const outcome = await repairSuite(
    {
      profileDir: '/profile',
      installTimeoutMs: 1000,
      enable: async () => undefined,
      runner: { run: async () => { throw new Error('must not run') } },
    },
    [row({ activated: false, tier: 'warn', notes: ['enabled but not active'] })],
    [],
  )
  assert.equal(outcome.results[0].changed, false)
  assert.equal(outcome.restartRequired, false)
  assert.match(outcome.results[0].detail, /enabled but not active/)
})

test('a disabled member is enabled through the injected surface', async () => {
  const seen = []
  const outcome = await repairSuite(
    {
      profileDir: '/profile',
      installTimeoutMs: 1000,
      enable: async (dir, names) => { seen.push([dir, names]); return { added: names, bundles: [...names] } },
      runner: { run: async () => { throw new Error('must not run') } },
    },
    [row({ enabled: false, activated: false, tier: 'warn', notes: ['installed but not enabled'] })],
    [],
  )
  assert.deepEqual(seen, [['/profile', ['dsh-im-union']]])
  assert.equal(outcome.restartRequired, true)
})

test('a failing package-manager run is reported with its exit code', async () => {
  const outcome = await repairSuite(
    {
      profileDir: '/profile',
      installTimeoutMs: 1000,
      enable: async () => undefined,
      runner: { run: async () => ({ code: 1, stdout: '', stderr: 'E404 not found' }) },
    },
    [row({ installed: false, enabled: false, activated: false, tier: 'fail', notes: ['not installed'] })],
    [],
  )
  assert.equal(outcome.results[0].ok, false)
  assert.equal(outcome.restartRequired, false)
  assert.match(outcome.results[0].detail, /E404/)
})

test('unknown member names become failed rows instead of being dropped', async () => {
  const outcome = await repairSuite(
    { profileDir: '/p', installTimeoutMs: 1000, enable: async () => undefined, runner: { run: async () => ({ code: 0, stdout: '', stderr: '' }) } },
    [row()],
    ['nope'],
  )
  assert.equal(outcome.results.length, 1)
  assert.equal(outcome.results[0].member, 'nope')
  assert.equal(outcome.results[0].ok, false)
})
