import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoUpdateScheduler, INITIAL_DELAY_MS, MAX_BACKOFF_FAILURES, backoffMs, defaultAutoUpdateState, autoUpdateStatePath, loadAutoUpdateState } from '../lib/autoUpdate.js'

async function tmp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sa-auto-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('disabled scheduler performs zero registry work and start() arms no timer', async (t) => {
  const dir = await tmp(t)
  let runs = 0
  const scheduler = new AutoUpdateScheduler({ profileDir: dir, allow: false, intervalMinutes: 60, idleWindowMinutes: 5, dryRun: true, run: async () => { runs += 1; return { ok: true } } })
  assert.equal(await scheduler.start(), false)
  assert.deepEqual(await scheduler.tick(Date.now() + 9_999_999), { attempted: false, reason: 'disabled' })
  assert.equal(runs, 0)
  assert.equal(INITIAL_DELAY_MS, 30_000)
})

test('idle window blocks a busy host until the full idle duration has elapsed', async (t) => {
  const dir = await tmp(t)
  const runs = []
  const base = Date.parse('2026-12-30T10:00:00.000Z')
  const scheduler = new AutoUpdateScheduler({ profileDir: dir, allow: true, intervalMinutes: 15, idleWindowMinutes: 5, dryRun: true, now: () => base, run: async (attempt) => { runs.push(attempt); return { ok: true } } })
  scheduler.markActivity(base)
  const busy = await scheduler.tick(base + 4 * 60_000)
  assert.equal(busy.reason, 'busy')
  assert.equal(runs.length, 0)
  const ran = await scheduler.tick(base + 5 * 60_000)
  assert.equal(ran.attempted, true)
  assert.equal(ran.reason, 'ran')
  assert.equal(ran.ok, true)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].dryRun, true)
})

test('success resets failures and schedules the next run after the configured interval', async (t) => {
  const dir = await tmp(t)
  const base = Date.parse('2026-12-30T10:00:00.000Z')
  let fail = true
  const scheduler = new AutoUpdateScheduler({ profileDir: dir, allow: true, intervalMinutes: 17, idleWindowMinutes: 1, dryRun: false, initialState: { schema: 1, failures: 2 }, run: async () => fail ? { ok: false, error: 'boom' } : { ok: true } })
  const first = await scheduler.tick(base)
  assert.equal(first.failures, 3)
  fail = false
  const second = await scheduler.tick(Date.parse(first.nextAllowedAt))
  assert.equal(second.ok, true)
  assert.equal(second.failures, 0)
  assert.equal(Date.parse(second.nextAllowedAt), Date.parse(first.nextAllowedAt) + 17 * 60_000)
  const persisted = await loadAutoUpdateState(dir)
  assert.equal(persisted.failures, 0)
  assert.equal(persisted.lastOutcome, 'ok')
})

test('failure backoff grows 30m→1h→2h→4h→6h (capped for six tracked attempts) and persists', async (t) => {
  const dir = await tmp(t)
  let now = Date.parse('2026-12-30T10:00:00.000Z')
  let runs = 0
  const scheduler = new AutoUpdateScheduler({ profileDir: dir, allow: true, intervalMinutes: 10, idleWindowMinutes: 1, dryRun: true, run: async () => { runs += 1; return { ok: false, error: 'registry down token=abc' } } })
  const delays = [30 * 60_000, 60 * 60_000, 120 * 60_000, 240 * 60_000, 360 * 60_000, 360 * 60_000]
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const result = await scheduler.tick(now)
    assert.equal(result.attempted, true)
    assert.equal(result.ok, false)
    assert.equal(result.failures, attempt + 1)
    const next = Date.parse(result.nextAllowedAt)
    assert.equal(next - now, delays[attempt], `attempt ${attempt + 1} delay`)
    const early = await scheduler.tick(next - 1)
    assert.equal(early.reason, 'backoff')
    now = next
  }
  assert.equal(runs, 6)
  assert.equal(MAX_BACKOFF_FAILURES, 6)
  assert.equal(backoffMs(1), 30 * 60_000)
  assert.equal(backoffMs(4), 4 * 60 * 60_000)
  assert.equal(backoffMs(5), 6 * 60 * 60_000)
  assert.equal(backoffMs(99), 6 * 60 * 60_000)
  const raw = await readFile(autoUpdateStatePath(dir), 'utf8')
  assert.equal(raw.includes('token=abc'), false, 'auto-update state must not carry raw error secrets')
  const persisted = await loadAutoUpdateState(dir)
  assert.equal(persisted.failures, 6)
  assert.equal(persisted.lastOutcome, 'failed')
})

test('malformed persisted state falls back to clean state', async (t) => {
  const dir = await tmp(t)
  const path = autoUpdateStatePath(dir)
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(dir, '.dsh-superagent-stack'), { recursive: true })
  await (await import('node:fs/promises')).writeFile(path, '{bad')
  assert.deepEqual(await loadAutoUpdateState(dir), defaultAutoUpdateState())
})

test('start() loads persisted failures and stop() clears the timer', async (t) => {
  const dir = await tmp(t)
  const scheduler = new AutoUpdateScheduler({ profileDir: dir, allow: true, intervalMinutes: 60, idleWindowMinutes: 5, dryRun: true, initialState: { schema: 1, failures: 4 }, run: async () => ({ ok: true }) })
  assert.equal(await scheduler.start(), true)
  assert.equal(scheduler.getState().failures, 0, 'start loads persisted state (none yet) rather than caller-only initial state')
  scheduler.stop()
})
