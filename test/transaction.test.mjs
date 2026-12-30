import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPlan, rollbackSnapshot, recoverQuarantined, LOCK_DECISION } from '../lib/transaction.js'
import { createSnapshot, writeSnapshot, listSnapshots, latestSnapshot, snapshotsDir } from '../lib/snapshot.js'
import { redactText, sanitizeLogValue, operationsLogPath } from '../lib/log.js'

const PROGRESS = 'dsh-progress-union'
const BOARD = 'dsh-union-taskboard'

async function writeInstalled(dir, name, version) {
  const pkgDir = join(dir, 'node_modules', ...name.split('/'))
  await mkdir(pkgDir, { recursive: true })
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name, version }))
}

async function makeProfile(t, { versions = { [PROGRESS]: '0.26.53' }, bundles = [PROGRESS] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sa-stack-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'test-profile', dsh: { profile: { bundles } } }, null, 2))
  for (const [name, version] of Object.entries(versions)) await writeInstalled(dir, name, version)
  return dir
}

function fakeRunner(dir, behavior) {
  const calls = []
  let index = 0
  return {
    calls,
    runner: {
      async run(command, args) {
        const target = args.at(-1)
        const at = target.lastIndexOf('@')
        const name = target.slice(0, at)
        const version = target.slice(at + 1)
        const call = { command, args: [...args], name, version }
        calls.push(call)
        const mode = typeof behavior === 'function' ? behavior(call, index) : behavior
        index += 1
        if (mode === 'fail') return { code: 1, stdout: '', stderr: 'simulated failure token=npm_secretvalue' }
        if (mode === 'no-change') return { code: 0, stdout: 'ok', stderr: '' }
        if (mode === 'corrupt-downgrade') { await writeInstalled(dir, name, '0.9.0'); return { code: 0, stdout: 'ok', stderr: '' } }
        await writeInstalled(dir, name, version)
        return { code: 0, stdout: 'installed', stderr: '' }
      },
    },
  }
}

function upgradePlan(to = '0.26.54', extra = {}) {
  return {
    hostVersion: '0.3.0-rc.4', dryRun: true, skipped: [], createdAt: '2026-12-30T00:00:00.000Z',
    steps: [{ action: 'upgrade', member: PROGRESS, from: '0.26.53', to, integrity: `sha512-${to}`, provenanceTier: 'unavailable', requiresMajorAuthorization: false, reason: `upgrade ${PROGRESS}`, ...extra }],
  }
}

const pm = { command: 'pnpm', args: ['--dir', 'profile'] }
const noNow = () => new Date('2026-12-30T00:00:00.000Z')

test('dry-run is the default and performs no package-manager call or profile write', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'ok')
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, upgradePlan(), { snapshotId: 'snap-1' })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.state, 'dry-run')
  assert.equal(outcome.dryRun, true)
  assert.equal(fake.calls.length, 0)
  assert.equal(await latestSnapshot(dir), undefined)
})

test('pure-delegation refuses package writes without a host packageManager (never creates a competing lock)', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'ok')
  const outcome = await applyPlan({ profileDir: dir, runner: fake.runner, installTimeoutMs: 5000 }, upgradePlan(), { dryRun: false })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.error.code, 'DELEGATION_REQUIRED')
  assert.equal(fake.calls.length, 0)
  assert.equal(LOCK_DECISION, 'pure-delegation')
})

test('missing registry integrity is refused before any write', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'ok')
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, upgradePlan('0.26.54', { integrity: undefined }), { dryRun: false })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.error.code, 'INTEGRITY_REQUIRED')
  assert.equal(fake.calls.length, 0)
})

test('a malformed integrity pin and required provenance gate are refused before any write', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'ok')
  const bad = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, upgradePlan('0.26.54', { integrity: 'sha512-' }), { dryRun: false })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'INTEGRITY_INVALID')
  const provenance = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, upgradePlan(), { dryRun: false, verifyProvenance: true })
  assert.equal(provenance.ok, false)
  assert.equal(provenance.error.code, 'PROVENANCE_REQUIRED')
  assert.equal(fake.calls.length, 0)
})

test('file/link/workspace targets are rejected before building argv', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'ok')
  for (const bad of ['file:../local', 'link:/tmp/x', 'workspace:*']) {
    const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, upgradePlan(bad), { dryRun: false })
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.code, 'SOURCE_REJECTED')
  }
  assert.equal(fake.calls.length, 0)
})

test('successful apply snapshots first, runs exact pnpm add, and verifies the version on disk', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'ok')
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, upgradePlan(), { dryRun: false, snapshotId: 'snap-ok' })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.state, 'applied')
  assert.equal(outcome.restartRequired, true)
  assert.equal(outcome.snapshotId, 'snap-ok')
  assert.deepEqual(fake.calls[0].args, ['--dir', 'profile', 'add', `${PROGRESS}@0.26.54`])
  assert.equal(JSON.parse(await readFile(join(dir, 'node_modules', PROGRESS, 'package.json'), 'utf8')).version, '0.26.54')
  const snapshot = await latestSnapshot(dir)
  assert.equal(snapshot.id, 'snap-ok')
  assert.equal(snapshot.members[PROGRESS], '0.26.53')
  assert.deepEqual(snapshot.bundles, [PROGRESS])
  const log = await readFile(operationsLogPath(dir), 'utf8')
  assert.match(log, /"state":"applied"/)
})

test('a reported success with unchanged disk is a failure, quarantined and rolled back from snapshot', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'no-change')
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, upgradePlan(), { dryRun: false, snapshotId: 'snap-unchanged' })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.state, 'quarantined')
  assert.equal(outcome.error.code, 'RESOLVED_VERSION_MISMATCH')
  assert.equal(outcome.rolledBack, true)
  assert.ok(outcome.quarantinePath)
  assert.ok((await stat(outcome.quarantinePath)).isFile())
  assert.equal(JSON.parse(await readFile(join(dir, 'node_modules', PROGRESS, 'package.json'), 'utf8')).version, '0.26.53')
  const journal = JSON.parse(await readFile(outcome.quarantinePath, 'utf8'))
  assert.equal(journal.state, 'quarantined')
})

test('a package manager that installs below the pre-operation version yields DOWNGRADE_DETECTED and restores', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, (call, index) => index === 0 ? 'corrupt-downgrade' : 'ok')
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, upgradePlan(), { dryRun: false, snapshotId: 'snap-downgrade' })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.error.code, 'DOWNGRADE_DETECTED')
  assert.equal(outcome.rolledBack, true)
  assert.equal(fake.calls.length, 2)
  assert.equal(fake.calls[1].version, '0.26.53')
  assert.equal(JSON.parse(await readFile(join(dir, 'node_modules', PROGRESS, 'package.json'), 'utf8')).version, '0.26.53')
})

test('install failure keeps earlier failed result, skips remaining steps, and logs redacted tail', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'fail')
  const plan = upgradePlan()
  plan.steps.push({ action: 'enable', member: BOARD, requiresMajorAuthorization: false, reason: 'enable' })
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, plan, { dryRun: false, snapshotId: 'snap-fail' })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.steps.length, 2)
  assert.equal(outcome.steps[0].code, 'INSTALL_FAILED')
  assert.equal(outcome.steps[1].code, 'SKIPPED_AFTER_FAILURE')
  const log = await readFile(operationsLogPath(dir), 'utf8')
  assert.equal(log.includes('npm_secretvalue'), false)
  assert.match(log, /[REDACTED]/)
})

test('enable steps append to bundles and report restart without touching packages', async (t) => {
  const dir = await makeProfile(t, { bundles: [] })
  const fake = fakeRunner(dir, 'ok')
  const plan = { ...upgradePlan(), steps: [{ action: 'enable', member: PROGRESS, requiresMajorAuthorization: false, reason: 'enable' }] }
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, plan, { dryRun: false, snapshotId: 'snap-enable' })
  assert.equal(outcome.ok, true)
  assert.equal(fake.calls.length, 0)
  assert.equal(outcome.restartRequired, true)
})

test('snapshot round-trip is atomic, enumerable, ordered, and ignores temp/malformed files', async (t) => {
  const dir = await makeProfile(t)
  const first = await createSnapshot({ profileDir: dir, members: [PROGRESS], now: () => new Date('2026-12-30T01:00:00Z'), id: 'b-first' })
  await writeSnapshot(dir, first)
  const second = await createSnapshot({ profileDir: dir, members: [PROGRESS], now: () => new Date('2026-12-30T02:00:00Z'), id: 'a-second' })
  await writeSnapshot(dir, second)
  await writeFile(join(snapshotsDir(dir), 'broken.json'), '{not json')
  await writeFile(join(snapshotsDir(dir), 'third.json.tmp'), 'partial')
  const all = await listSnapshots(dir)
  assert.deepEqual(all.map(item => item.id), ['b-first', 'a-second'])
  assert.equal((await latestSnapshot(dir)).id, 'a-second')
  assert.equal(all[0].members[PROGRESS], '0.26.53')
})

test('rollback reinstalls snapshot versions and restores the persisted bundle list', async (t) => {
  const dir = await makeProfile(t, { versions: { [PROGRESS]: '0.26.53' }, bundles: [PROGRESS, BOARD] })
  const snapshot = await createSnapshot({ profileDir: dir, members: [PROGRESS], now: noNow, id: 'snap-manual' })
  await writeSnapshot(dir, snapshot)
  await writeInstalled(dir, PROGRESS, '0.26.54')
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  manifest.dsh.profile.bundles = []
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  const fake = fakeRunner(dir, 'ok')
  const outcome = await rollbackSnapshot({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, 'snap-manual')
  assert.equal(outcome.ok, true)
  assert.equal(outcome.restartRequired, true)
  assert.equal(fake.calls[0].version, '0.26.53')
  assert.equal(JSON.parse(await readFile(join(dir, 'node_modules', PROGRESS, 'package.json'), 'utf8')).version, '0.26.53')
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles, [PROGRESS, BOARD])
})

test('bundle-only rollback works without a packageManager when installed versions already match', async (t) => {
  const dir = await makeProfile(t, { versions: { [PROGRESS]: '0.26.53' }, bundles: [PROGRESS, BOARD] })
  const snapshot = await createSnapshot({ profileDir: dir, members: [PROGRESS], now: noNow, id: 'snap-bundles-only' })
  await writeSnapshot(dir, snapshot)
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  manifest.dsh.profile.bundles = []
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  const outcome = await rollbackSnapshot({ profileDir: dir, runner: { async run() { throw new Error('must not spawn') } }, installTimeoutMs: 5000 }, 'snap-bundles-only')
  assert.equal(outcome.ok, true)
  assert.equal(outcome.restartRequired, true)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles, [PROGRESS, BOARD])
})

test('rollback of an idempotent snapshot makes no package call and reports missing snapshot', async (t) => {
  const dir = await makeProfile(t)
  const snapshot = await createSnapshot({ profileDir: dir, members: [PROGRESS], now: noNow, id: 'snap-same' })
  await writeSnapshot(dir, snapshot)
  const fake = fakeRunner(dir, 'ok')
  const same = await rollbackSnapshot({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, 'snap-same')
  assert.equal(same.ok, true)
  assert.equal(fake.calls.length, 0)
  assert.equal(same.restartRequired, false)
  const missing = await rollbackSnapshot({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 }, 'missing')
  assert.equal(missing.ok, false)
})

test('quarantined transactions can be recovered explicitly and become recovered', async (t) => {
  const dir = await makeProfile(t)
  const fake = fakeRunner(dir, 'fail')
  const outcome = await applyPlan({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000, now: noNow }, upgradePlan(), { dryRun: false, snapshotId: 'snap-recover', rollbackOnFailure: false })
  assert.equal(outcome.ok, false)
  const recovered = await recoverQuarantined({ profileDir: dir, packageManager: pm, runner: fake.runner, installTimeoutMs: 5000 })
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].ok, true)
  const journal = JSON.parse(await readFile(outcome.quarantinePath, 'utf8'))
  assert.equal(journal.state, 'recovered')
})

test('redaction removes bearer tokens, URL credentials, query secrets and secret object keys; text is capped', () => {
  const text = redactText('Authorization: Bearer abc.def_123 https://user:pass@example.test/x?token=topsecret npm_abcdef extra', 80)
  assert.equal(text.includes('abc.def_123'), false)
  assert.equal(text.includes('user:pass'), false)
  assert.equal(text.includes('topsecret'), false)
  assert.equal(text.includes('npm_abcdef'), false)
  assert.ok(text.length <= 80)
  const clean = sanitizeLogValue({ token: 'literal-secret', nested: { password: 'p', note: 'Bearer xyz', list: ['ghp_12345'] } })
  assert.equal(clean.token, '[REDACTED]')
  assert.equal(clean.nested.password, '[REDACTED]')
  assert.equal(clean.nested.note.includes('xyz'), false)
  assert.equal(clean.nested.list[0], '[REDACTED]')
})
