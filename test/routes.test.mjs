import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_BODY_BYTES, ROUTE_REPAIR, ROUTE_STATUS, readMemberList, registerSuiteRoutes } from '../lib/routes.js'

const report = {
  profileName: 'desktop',
  profileDir: 'C:/profile',
  checkedAt: '2026-01-01T00:00:00.000Z',
  members: [],
  summary: { total: 0, ok: 0, warn: 0, fail: 0, skipped: 0, readyText: '0/0' },
}

/** A web-server stand-in that records what the routes registered. */
function server() {
  const registered = []
  return {
    registered,
    register(options) {
      registered.push(options)
      return () => { registered.splice(registered.indexOf(options), 1) }
    },
  }
}

/** Request stand-in: the handlers only read method, content-type and the body stream. */
function request(options = {}) {
  const listeners = new Map()
  return {
    method: options.method === undefined ? 'GET' : options.method,
    headers: options.headers === undefined ? {} : options.headers,
    on(event, listener) {
      const bucket = listeners.get(event) === undefined ? [] : listeners.get(event)
      bucket.push(listener)
      listeners.set(event, bucket)
      return this
    },
    emit(event, value) {
      for (const listener of listeners.get(event) === undefined ? [] : listeners.get(event)) listener(value)
    },
  }
}

/** Response recorder. */
function response() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers === undefined ? {} : headers },
    end(body) { this.body = body === undefined ? '' : String(body) },
  }
}

/** Drive one handler with an optional JSON body. */
async function call(handler, options = {}) {
  const req = request(options)
  const res = response()
  const pending = handler(req, res)
  if (options.body !== undefined) req.emit('data', options.body)
  // Always end the stream: a handler that reads no body ignores it, one that does would
  // otherwise wait for a body that never arrives.
  req.emit('end')
  await pending
  return res
}

function deps(overrides = {}) {
  const repairs = []
  return {
    repairs,
    status: async () => report,
    repair: async names => { repairs.push(names); return { results: [], restartRequired: false } },
    repairEnabled: () => true,
    ...overrides,
  }
}

test('both routes register as exact paths', () => {
  const web = server()
  const disposers = registerSuiteRoutes(web, deps())
  assert.deepEqual(web.registered.map(entry => entry.path), [ROUTE_STATUS, ROUTE_REPAIR])
  assert.ok(web.registered.every(entry => entry.kind === 'exact'))
  assert.equal(disposers.length, 2)
  for (const dispose of disposers) dispose()
  assert.deepEqual(web.registered, [])
})

test('GET status answers the report and the repair switch', async () => {
  const web = server()
  registerSuiteRoutes(web, deps())
  const res = await call(web.registered[0].handler)
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, true)
  assert.equal(body.report.profileName, 'desktop')
  assert.equal(body.repairEnabled, true)
})

test('a non-GET status request is refused with 405 and an allow header', async () => {
  const web = server()
  registerSuiteRoutes(web, deps())
  const res = await call(web.registered[0].handler, { method: 'POST' })
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'GET')
})

test('a failing status read answers 500 with the reason, never an empty report', async () => {
  const web = server()
  registerSuiteRoutes(web, deps({ status: async () => { throw new Error('profile gone') } }))
  const res = await call(web.registered[0].handler)
  assert.equal(res.status, 500)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, false)
  assert.equal(body.error, 'profile gone')
})

test('repair refuses when the switch is off, before reading the body', async () => {
  const web = server()
  registerSuiteRoutes(web, deps({ repairEnabled: () => false }))
  const res = await call(web.registered[1].handler, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(res.status, 403)
  assert.match(JSON.parse(res.body).error, /switched off/)
})

test('repair requires JSON content type', async () => {
  const web = server()
  registerSuiteRoutes(web, deps())
  const res = await call(web.registered[1].handler, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(res.status, 415)
})

test('repair forwards the requested member list and echoes the outcome', async () => {
  const web = server()
  const owner = deps()
  registerSuiteRoutes(web, owner)
  const res = await call(web.registered[1].handler, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ members: ['dsh-im-union'] }),
  })
  assert.equal(res.status, 200)
  assert.deepEqual(owner.repairs, [['dsh-im-union']])
  const body = JSON.parse(res.body)
  assert.equal(body.ok, true)
  assert.equal(body.restartRequired, false)
})

test('an empty body means every actionable member', async () => {
  const web = server()
  const owner = deps()
  registerSuiteRoutes(web, owner)
  await call(web.registered[1].handler, { method: 'POST', headers: { 'content-type': 'application/json' } })
  assert.deepEqual(owner.repairs, [[]])
})

test('a malformed member list is refused with 400 instead of repaired', async () => {
  const web = server()
  const owner = deps()
  registerSuiteRoutes(web, owner)
  const res = await call(web.registered[1].handler, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ members: [1] }),
  })
  assert.equal(res.status, 400)
  assert.deepEqual(owner.repairs, [])
})

test('a body over the cap is rejected', async () => {
  const web = server()
  registerSuiteRoutes(web, deps())
  const res = await call(web.registered[1].handler, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'x'.repeat(MAX_BODY_BYTES + 1),
  })
  assert.equal(res.status, 400)
  assert.match(JSON.parse(res.body).error, /too large/)
})

test('readMemberList trims, drops blanks and rejects non-strings', () => {
  assert.deepEqual(readMemberList(undefined), [])
  assert.deepEqual(readMemberList({}), [])
  assert.deepEqual(readMemberList({ members: [' a ', '', 'b'] }), ['a', 'b'])
  assert.equal(readMemberList({ members: 'a' }), undefined)
  assert.equal(readMemberList({ members: [null] }), undefined)
})
