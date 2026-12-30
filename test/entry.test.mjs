import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, resolveConfig, skippedReport } from '../lib/index.js'
import { DEFAULT_MEMBERS } from '../lib/members.js'

/**
 * Host one plugin row over a recording context.
 *
 * The entry injects two services in this order: `webServer` (the settings card's routes) and
 * `tools` (the model tools). Both are optional, so the fake must answer by dependency name
 * rather than assume one.
 *
 * @param config - raw config handed to `apply`.
 * @param options - `noTools` / `noWebServer` drop a service; `routes` collects registrations.
 * @returns registered tool names and route definitions.
 */
function host(config = {}, options = {}) {
  const tools = []
  const routes = options.routes === undefined ? [] : options.routes
  const disposers = []
  const ctx = {
    inject: (deps, callback) => {
      if (deps.includes('webServer')) {
        if (options.noWebServer === true) return
        callback({ get: name => (name === 'webServer' ? { register: definition => { routes.push(definition); disposers.push(definition.path); return () => {} } } : undefined) })
        return
      }
      if (deps.includes('tools')) {
        if (options.noTools === true) return
        callback({ get: name => (name === 'tools' ? { register: definition => { tools.push(definition.name); return () => {} } } : undefined) })
      }
    },
    effect: fn => {
      const disposer = fn()
      if (typeof disposer !== 'function') throw new TypeError('effect body must return a disposer')
      return disposer
    },
    ...(options.profileContext === undefined ? {} : { profileContext: options.profileContext }),
  }
  apply(ctx, config)
  return { tools, routes, disposers }
}

test('default config registers status and the read-only plan tool', () => {
  assert.deepEqual(host().tools, ['sa_suite_status', 'sa_suite_plan'])
})

test('the repair tool stays unregistered until the setting enables it', () => {
  assert.deepEqual(host({ exposeRepairTool: true }).tools, ['sa_suite_status', 'sa_suite_repair', 'sa_suite_plan'])
  assert.deepEqual(host({ exposeStatusTool: true, exposeRepairTool: false }).tools, ['sa_suite_status', 'sa_suite_plan'])
})

test('every stack write tool stays behind its own fail-closed gate', () => {
  const all = host({
    exposeRepairTool: true, exposeApplyTool: true, exposeDowngradeTool: true,
    exposeRollbackTool: true, exposeAutoUpdateTool: true,
  }).tools
  assert.deepEqual(all, [
    'sa_suite_status', 'sa_suite_repair', 'sa_suite_plan', 'sa_suite_apply',
    'sa_suite_downgrade', 'sa_suite_rollback', 'sa_suite_auto_update',
  ])
  assert.deepEqual(host().tools, ['sa_suite_status', 'sa_suite_plan'])
  assert.deepEqual(host({ exposePlanTool: false }).tools, ['sa_suite_status'])
})

test('turning both off registers nothing (zero-footprint degradation)', () => {
  assert.deepEqual(host({ exposeStatusTool: false, exposePlanTool: false }).tools, [])
})

test('a composition without the tools service loads and registers nothing', () => {
  assert.deepEqual(host({}, { noTools: true }).tools, [])
})

test('the card routes are registered on a host that has a web server', () => {
  const { routes, disposers } = host()
  assert.deepEqual(routes.map(route => route.path), [
    '/dsh-superagent/status', '/dsh-superagent/repair', '/dsh-superagent/auto-update',
    '/dsh-superagent/overrides', '/dsh-superagent/rollback',
  ])
  assert.ok(routes.every(route => route.kind === 'exact'))
  assert.equal(disposers.length, 5)
})

test('without a web server the row still loads and registers no route', () => {
  const { routes, tools } = host({}, { noWebServer: true })
  assert.deepEqual(routes, [])
  assert.deepEqual(tools, ['sa_suite_status', 'sa_suite_plan'])
})

test('the repair route follows the repair switch, not the tool list', async () => {
  const off = host({ exposeRepairTool: false })
  const repairRoute = off.routes[1]
  const response = recorder()
  await repairRoute.handler({ method: 'POST', headers: { 'content-type': 'application/json' }, on: () => {} }, response)
  assert.equal(response.status, 403)
})

test('without a profile the report degrades to skipped rows, never to healthy ones', () => {
  const report = skippedReport('DSH_HOME is not set', DEFAULT_MEMBERS, '')
  assert.equal(report.members.length, DEFAULT_MEMBERS.length)
  assert.ok(report.members.every(member => member.tier === 'skipped'))
  assert.equal(report.summary.readyText, '0/4')
})

test('the status route answers the shape the card draws', async () => {
  // The report itself is environment-dependent (this machine has a real profile), so the
  // route contract is asserted on the shape: an ok envelope, one row per member, a summary,
  // and the repair switch as its own field.
  const { routes } = host()
  const response = recorder()
  await routes[0].handler({ method: 'GET', headers: {} }, response)
  const value = JSON.parse(response.body)
  assert.equal(value.ok, true)
  assert.equal(typeof value.repairEnabled, 'boolean')
  assert.equal(value.report.members.length, 4)
  assert.equal(typeof value.report.summary.readyText, 'string')
  assert.equal(typeof value.report.profileDir, 'string')
})

/** Minimal response recorder: status, headers and the JSON body as text. */
function recorder() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers || {} },
    end(body) { this.body = body === undefined ? '' : String(body) },
  }
}

test('resolveConfig fills every default and copies the member array', () => {
  const resolved = resolveConfig(undefined)
  assert.equal(resolved.registry, 'npm')
  assert.deepEqual(resolved.members, [])
  const raw = { members: ['x'] }
  const copied = resolveConfig(raw)
  copied.members.push('y')
  assert.deepEqual(raw.members, ['x'])
})
