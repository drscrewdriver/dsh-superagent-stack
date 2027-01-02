import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { stateDir } from '../lib/snapshot.js'

const MEMBERS = ['dsh-im-union', 'dsh-union-taskboard', 'dsh-brief-sidebar', 'dsh-progress-union']
const BASE = { 'dsh-im-union': '0.6.65', 'dsh-union-taskboard': '0.16.4', 'dsh-brief-sidebar': '0.9.90', 'dsh-progress-union': '0.26.53' }

function makeHost(config) {
  const routes = []
  const tools = []
  const disposers = []
  const ctx = {
    inject(deps, callback) {
      if (deps.includes('webServer')) return callback({ get: name => name === 'webServer' ? { register(def) { routes.push(def); return () => {} } } : undefined })
      if (deps.includes('tools')) return callback({ get: name => name === 'tools' ? { register(def) { tools.push(def); return () => {} } } : undefined })
    },
    effect(fn) { const off = fn(); if (typeof off !== 'function') throw new TypeError('effect must return disposer'); return off },
  }
  apply(ctx, config)
  return { routes, tools }
}

function req(method, body, contentType = 'application/json') {
  const listeners = new Map()
  return { method, headers: { 'content-type': contentType }, on(ev, fn) { const l = listeners.get(ev) || []; l.push(fn); listeners.set(ev, l); return this }, emit(ev, v) { for (const fn of listeners.get(ev) || []) fn(v) } }
}
function res() { return { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = body === undefined ? '' : String(body) }, json() { return JSON.parse(this.body || '{}') } } }
async function call(route, method, body) {
  const r = req(method, body); const s = res(); const pending = route.handler(r, s); if (body !== undefined) r.emit('data', JSON.stringify(body)); r.emit('end'); await pending; return s
}

function packument(name, tags) {
  const versions = {}
  const time = {}
  for (const version of ['0.1.0', ...Object.values(tags)]) {
    if (versions[version]) continue
    versions[version] = { version, engines: { dsh: '>=0.2.0-0 <0.4.0-0' }, dist: { integrity: 'sha512-' + name + '-' + version } }
    time[version] = '2026-01-01T00:00:00.000Z'
  }
  return { 'dist-tags': tags, versions, time }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sa-settings-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: MEMBERS } } }, null, 2))
  for (const name of MEMBERS) {
    const pkg = join(dir, 'node_modules', ...name.split('/'))
    await mkdir(pkg, { recursive: true })
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ name, version: BASE[name] }))
  }
  const realFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async url => {
    const name = String(url).split('/').pop()
    requests.push(name)
    const tags = name === 'dsh-progress-union' ? { latest: '0.26.54', next: '0.26.55' } : { latest: nextVersion(name) }
    return { ok: true, status: 200, json: async () => packument(name, tags) }
  }
  t.after(() => { globalThis.fetch = realFetch })
  const host = makeHost({ profileDir: dir, hostVersion: '0.3.0-rc.4', exposeRollbackTool: true })
  return { dir, host, requests }
}

function nextVersion(name) {
  return { 'dsh-im-union': '0.6.66', 'dsh-union-taskboard': '0.16.5', 'dsh-brief-sidebar': '0.9.91' }[name]
}

test('settings card routes hot-apply overrides and persist auto policy inside the isolated profile', async (t) => {
  const { dir, host } = await fixture(t)
  const statusRoute = host.routes.find(route => route.path === '/dsh-superagent/status')
  const autoRoute = host.routes.find(route => route.path === '/dsh-superagent/auto-update')
  const roundRoute = host.routes.find(route => route.path === '/dsh-superagent/overrides')
  const rollbackRoute = host.routes.find(route => route.path === '/dsh-superagent/rollback')
  assert.ok(statusRoute && autoRoute && roundRoute && rollbackRoute)

  let body = (await call(statusRoute, 'GET')).json()
  assert.equal(body.ok, true)
  assert.equal(body.report.members.find(member => member.name === 'dsh-progress-union').latest, '0.26.54')
  assert.deepEqual(body.overrides, { perMemberChannel: {}, perMemberPin: {} })
  assert.equal(body.autoUpdate.policy.allowAutoUpdate, false)
  assert.equal(body.rollbackEnabled, true)

  // channel override affects the very next status read without a host restart
  let response = await call(roundRoute, 'POST', { perMemberChannel: { 'dsh-progress-union': 'next' } })
  assert.equal(response.status, 200)
  body = (await call(statusRoute, 'GET')).json()
  assert.equal(body.overrides.perMemberChannel['dsh-progress-union'], 'next')
  assert.equal(body.report.members.find(member => member.name === 'dsh-progress-union').latest, '0.26.55')
  const saved = JSON.parse(await readFile(join(stateDir(dir), 'overrides.json'), 'utf8'))
  assert.equal(saved.overrides.perMemberChannel['dsh-progress-union'], 'next')

  // pin acts as a ceiling in the next planner call (hot, same process)
  response = await call(roundRoute, 'POST', { perMemberChannel: { 'dsh-progress-union': 'next' }, perMemberPin: { 'dsh-progress-union': '0.26.54' } })
  assert.equal(response.status, 200)
  const planTool = host.tools.find(tool => tool.name === 'sa_suite_plan')
  assert.ok(planTool)
  const plan = await planTool.execute({ members: ['dsh-progress-union'] })
  assert.equal(plan.steps.find(step => step.member === 'dsh-progress-union').to, '0.26.54')

  // validation rejects unknown keys / bad tags without writing
  response = await call(roundRoute, 'POST', { perMemberChannel: { 'dsh-progress-union': 'bad tag!' } })
  assert.equal(response.status, 400)
  assert.match(response.json().refused, /invalid dist-tag/)
  response = await call(roundRoute, 'POST', { nope: {} })
  assert.equal(response.status, 400)
  assert.match(response.json().refused, /unknown overrides key/)

  // auto policy toggles restart the scheduler and persist
  response = await call(autoRoute, 'POST', { policy: { allowAutoUpdate: true, checkIntervalMinutes: 15, minimumReleaseAgeHours: 48, idleWindowMinutes: 3, dryRun: false } })
  assert.equal(response.status, 200)
  assert.equal(response.json().ok, true)
  assert.equal(response.json().schedulerActive, true)
  body = (await call(statusRoute, 'GET')).json()
  assert.equal(body.autoUpdate.policy.allowAutoUpdate, true)
  assert.equal(body.autoUpdate.policy.checkIntervalMinutes, 15)
  const policyFile = JSON.parse(await readFile(join(stateDir(dir), 'auto-policy.json'), 'utf8'))
  assert.equal(policyFile.policy.dryRun, false)
  response = await call(autoRoute, 'POST', { policy: { allowAutoUpdate: false } })
  assert.equal(response.status, 200)
  assert.equal(response.json().schedulerActive, false)
  response = await call(autoRoute, 'POST', { policy: { bogus: 1 } })
  assert.equal(response.status, 400)
  assert.match(response.json().refused, /unknown auto-update policy key/)

  // rollback with no snapshot reports the domain error instead of pretending success
  response = await call(rollbackRoute, 'POST', {})
  assert.equal(response.status, 200)
  assert.equal(response.json().ok, false)
  assert.equal(response.json().error.code, 'NO_SNAPSHOT')
})

test('rollback settings route is refused before reading when its gate is off', async (t) => {
  const { host } = await fixture(t)
  // This host enabled the gate above; build a second one with default exposeRollbackTool=false.
  const off = makeHost({ profileDir: join(tmpdir(), 'missing-not-used') })
  // Real off-host needs its own profile for the route to exist; entry tests already cover registration.
  const offRoute = off.routes.find(route => route.path === '/dsh-superagent/rollback')
  assert.ok(offRoute)
  const response = await call(offRoute, 'POST', { snapshotId: 'x' })
  assert.equal(response.status, 403)
})
