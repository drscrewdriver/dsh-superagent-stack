import test from 'node:test'
import assert from 'node:assert/strict'
import { ROUTE_STATUS, ROUTE_REPAIR, ROUTE_AUTO_UPDATE, ROUTE_OVERRIDES, ROUTE_ROLLBACK, registerSuiteRoutes } from '../lib/routes.js'

const report = { profileName: 'desktop', profileDir: 'C:/profile', checkedAt: '2026-01-01T00:00:00.000Z', members: [], summary: { total: 0, ok: 0, warn: 0, fail: 0, skipped: 0, readyText: '0/0' } }

function server() {
  const registered = []
  return { registered, register(options) { registered.push(options); return () => { registered.splice(registered.indexOf(options), 1) } } }
}
function request(method = 'POST', contentType = 'application/json') {
  const listeners = new Map()
  return {
    method, headers: { 'content-type': contentType },
    on(event, listener) { const list = listeners.get(event) || []; list.push(listener); listeners.set(event, list); return this },
    emit(event, value) { for (const listener of listeners.get(event) || []) listener(value) },
  }
}
function response() { return { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = body === undefined ? '' : String(body) }, json() { return JSON.parse(this.body || '{}') } } }
async function call(handler, { method = 'POST', contentType = 'application/json', body } = {}) {
  const req = request(method, contentType); const res = response(); const pending = handler(req, res)
  if (body !== undefined) req.emit('data', JSON.stringify(body)); req.emit('end'); await pending; return res
}

function deps(overrides = {}) {
  const calls = []
  return {
    calls,
    status: async () => report,
    repair: async () => ({ results: [], restartRequired: false }),
    repairEnabled: () => false,
    extraStatus: async () => ({ autoUpdate: { policy: { allowAutoUpdate: false } }, overrides: { perMemberChannel: {}, perMemberPin: {} }, rollbackEnabled: true }),
    autoUpdate: async policy => { calls.push(['auto', policy]); return policy.allowAutoUpdate === 'bad' ? { ok: false, refused: 'must be boolean' } : { ok: true, policy } },
    setOverrides: async input => { calls.push(['overrides', input]); return input.perMemberChannel?.bad === true ? { ok: false, refused: 'invalid dist-tag' } : { ok: true, overrides: input } },
    rollback: async id => { calls.push(['rollback', id]); return { ok: true, snapshotId: id || 'latest' } },
    rollbackEnabled: () => true,
    ...overrides,
  }
}

test('optional settings routes register only when callbacks exist and preserve the legacy two otherwise', () => {
  const web = server(); const d = deps()
  const ds = registerSuiteRoutes(web, d)
  assert.deepEqual(web.registered.map(entry => entry.path), [ROUTE_STATUS, ROUTE_REPAIR, ROUTE_AUTO_UPDATE, ROUTE_OVERRIDES, ROUTE_ROLLBACK])
  assert.ok(web.registered.every(entry => entry.kind === 'exact'))
  assert.equal(ds.length, 5)
  const legacy = server(); registerSuiteRoutes(legacy, deps({ extraStatus: undefined, autoUpdate: undefined, setOverrides: undefined, rollback: undefined, rollbackEnabled: undefined }))
  assert.deepEqual(legacy.registered.map(entry => entry.path), [ROUTE_STATUS, ROUTE_REPAIR])
})

test('status payload merges settings extras without losing report or switch', async () => {
  const web = server(); registerSuiteRoutes(web, deps())
  const res = await call(web.registered[0].handler, { method: 'GET' })
  const body = res.json()
  assert.equal(res.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.report.profileName, 'desktop')
  assert.equal(body.repairEnabled, false)
  assert.equal(body.autoUpdate.policy.allowAutoUpdate, false)
  assert.equal(body.rollbackEnabled, true)
})

test('auto-update route requires JSON/object policy and returns rejection as 400', async () => {
  const web = server(); const d = deps(); registerSuiteRoutes(web, d)
  const route = web.registered.find(entry => entry.path === ROUTE_AUTO_UPDATE)
  assert.equal((await call(route.handler, { method: 'GET' })).status, 405)
  assert.equal((await call(route.handler, { contentType: 'text/plain', body: {} })).status, 415)
  assert.equal((await call(route.handler, { body: { policy: [] } })).status, 400)
  const ok = await call(route.handler, { body: { policy: { dryRun: false } } })
  assert.equal(ok.status, 200); assert.equal(ok.json().ok, true)
  assert.deepEqual(d.calls[0], ['auto', { dryRun: false }])
  const bad = await call(route.handler, { body: { policy: { allowAutoUpdate: 'bad' } } })
  assert.equal(bad.status, 400); assert.match(bad.json().refused, /boolean/)
})

test('overrides route passes the object through and rejects malformed/rejected input', async () => {
  const web = server(); const d = deps(); registerSuiteRoutes(web, d)
  const route = web.registered.find(entry => entry.path === ROUTE_OVERRIDES)
  assert.equal((await call(route.handler, { body: [] })).status, 400)
  const ok = await call(route.handler, { body: { perMemberChannel: { 'dsh-progress-union': 'latest' } } })
  assert.equal(ok.status, 200); assert.equal(d.calls[0][0], 'overrides')
  const bad = await call(route.handler, { body: { perMemberChannel: { bad: true } } })
  assert.equal(bad.status, 400); assert.match(bad.json().refused, /invalid dist-tag/)
})

test('rollback route checks the gate before reading body, validates snapshotId type and calls callback', async () => {
  const off = deps({ rollbackEnabled: () => false }); const web = server(); registerSuiteRoutes(web, off)
  const route = web.registered.find(entry => entry.path === ROUTE_ROLLBACK)
  assert.equal((await call(route.handler, { body: { snapshotId: 'x' } })).status, 403)
  assert.equal(off.calls.length, 0)
  const on = deps(); const web2 = server(); registerSuiteRoutes(web2, on)
  const route2 = web2.registered.find(entry => entry.path === ROUTE_ROLLBACK)
  assert.equal((await call(route2.handler, { body: { snapshotId: 4 } })).status, 400)
  const ok = await call(route2.handler, { body: { snapshotId: 'snap-1' } })
  assert.equal(ok.status, 200); assert.equal(ok.json().ok, true)
  assert.deepEqual(on.calls[0], ['rollback', 'snap-1'])
  const latest = await call(route2.handler, { body: {} })
  assert.equal(latest.json().snapshotId, 'latest')
})
