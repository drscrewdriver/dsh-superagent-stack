import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { stateDir, snapshotsDir, legacyStateDir, writeSnapshot, readSnapshot, listSnapshots } from '../lib/snapshot.js'
import { appendOperationLog, operationsLogPath } from '../lib/log.js'
import { autoUpdateStatePath, loadAutoUpdateState } from '../lib/autoUpdate.js'

async function withDshHome(t) {
  const dshHome = await mkdtemp(join(tmpdir(), 'sa-datadir-home-'))
  const profile = await mkdtemp(join(tmpdir(), 'sa-datadir-profile-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  t.after(async () => {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    await rm(dshHome, { recursive: true, force: true })
    await rm(profile, { recursive: true, force: true })
  })
  return { dshHome, profile, next: join(dshHome, 'dsh-superagent-stack', basename(profile)) }
}

test('stateDir migrates legacy profile state into DSH_HOME once', async (t) => {
  const { profile, next } = await withDshHome(t)
  const legacy = legacyStateDir(profile)
  await mkdir(join(legacy, 'snapshots'), { recursive: true })
  const snapshot = { schema: 1, id: 'snap-1', createdAt: '2027-01-02T00:00:00.000Z', members: {}, bundles: [] }
  await writeFile(join(legacy, 'snapshots', 'snap-1.json'), JSON.stringify(snapshot))
  await writeFile(join(legacy, 'operations.jsonl'), '{"at":"x","action":"old"}\n')
  await writeFile(join(legacy, 'overrides.json'), '{"schema":1,"overrides":{}}\n')
  await writeFile(join(legacy, 'auto-policy.json'), '{"schema":1}\n')
  await writeFile(join(legacy, 'auto-update.json'), JSON.stringify({ schema: 1, failures: 2 }))

  assert.equal(stateDir(profile), next)
  assert.equal(existsSync(legacy), false, 'legacy directory was moved')
  assert.equal(snapshotsDir(profile), join(next, 'snapshots'))
  assert.equal(operationsLogPath(profile), join(next, 'operations.jsonl'))
  assert.equal(autoUpdateStatePath(profile), join(next, 'auto-update.json'))
  assert.equal(existsSync(join(next, '.migrated-from-legacy')), true)
  const moved = JSON.parse(await readFile(join(next, 'snapshots', 'snap-1.json'), 'utf8'))
  assert.equal(moved.id, 'snap-1')
  assert.deepEqual(await readSnapshot(profile, 'snap-1'), snapshot)
  assert.equal((await listSnapshots(profile)).length, 1)
  assert.equal((await loadAutoUpdateState(profile)).failures, 2)
  assert.match(await readFile(join(next, 'operations.jsonl'), 'utf8'), /"action":"old"/)

  await appendOperationLog(profile, 'new', { ok: true })
  const log = await readFile(operationsLogPath(profile), 'utf8')
  assert.match(log, /"action":"new"/)
  assert.equal(existsSync(legacy), false, 'writes stay in the new root')
})

test('stateDir without legacy writes only to the new root', async (t) => {
  const { profile, next } = await withDshHome(t)
  assert.equal(stateDir(profile), next)
  assert.equal(existsSync(legacyStateDir(profile)), false)
  const snap = { schema: 1, id: 'new-1', createdAt: '2027-01-02T01:00:00.000Z', members: {}, bundles: [] }
  const file = await writeSnapshot(profile, snap)
  assert.equal(file, join(next, 'snapshots', 'new-1.json'))
  assert.deepEqual(await readSnapshot(profile, 'new-1'), snap)
  await appendOperationLog(profile, 'new', {})
  assert.equal(existsSync(legacyStateDir(profile)), false)
})

test('legacy snapshots stay readable when the move cannot complete', async (t) => {
  const { profile, next } = await withDshHome(t)
  const legacy = legacyStateDir(profile)
  await mkdir(join(legacy, 'snapshots'), { recursive: true })
  const snapshot = { schema: 1, id: 'legacy-1', createdAt: '2027-01-01T00:00:00.000Z', members: {}, bundles: [] }
  await writeFile(join(legacy, 'snapshots', 'legacy-1.json'), JSON.stringify(snapshot))
  await mkdir(dirname(next), { recursive: true })
  await writeFile(next, 'blocker')
  assert.equal(stateDir(profile), next)
  assert.equal(existsSync(legacy), true, 'failed move keeps the legacy tree')
  assert.deepEqual(await readSnapshot(profile, 'legacy-1'), snapshot)
  assert.equal((await listSnapshots(profile)).filter((s) => s.id === 'legacy-1').length, 1)
})
