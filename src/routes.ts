/**
 * HTTP routes for the settings card.
 *
 * The browser half cannot read the profile directory or reach a registry, so the card asks
 * the host half over two same-origin routes. Both are exact-path registrations on the host's
 * own web server; when that service is absent this module is never called and the card
 * degrades to its 'unavailable' line instead of showing an empty table.
 *
 * The routes expose exactly what the card draws and nothing else: one health report, one
 * repair request. Neither touches a package manager on GET, and the POST path refuses when
 * the repair switch is off, so a card click can never do more than the configured surface.
 */
import type { RepairOutcome } from './repair.js'
import type { SuiteReport } from './types.js'

/** Status route the card probes on mount. */
export const ROUTE_STATUS = '/dsh-superagent/status'

/** Repair route the card posts `{ members: string[] }` to (empty array = every actionable member). */
export const ROUTE_REPAIR = '/dsh-superagent/repair'

/** Upper bound on the repair request body; the only accepted payload is a name list. */
export const MAX_BODY_BYTES = 64 * 1024

/** Structural view of the host web-server service: one exact registration, one disposer. */
export interface WebServerLike {
  register(options: {
    kind: 'exact'
    path: string
    handler: (request: unknown, response: unknown) => void | Promise<void>
  }): () => void
}

/** Host-side work the two routes expose. */
export interface SuiteRouteDeps {
  /** Run the health check (never throws: probe failures come back as rows). */
  status: () => Promise<SuiteReport>
  /** Repair the named members (empty = every actionable member). */
  repair: (names: readonly string[]) => Promise<RepairOutcome>
  /** Whether the repair switch allows a change right now. */
  repairEnabled: () => boolean
}

/** The two services the card reads; exported so a test can assert the exact payloads. */
export interface StatusPayload {
  readonly ok: true
  readonly report: SuiteReport
  readonly repairEnabled: boolean
}

/** Minimal response face: the host hands a Node response, and tests hand a recorder. */
interface ResponseLike {
  writeHead: (status: number, headers?: Record<string, string>) => unknown
  end: (body?: string) => unknown
}

/** Minimal request face: only what these two handlers read. */
interface RequestLike {
  method?: string
  headers: Record<string, string | string[] | undefined>
  on: (event: string, listener: (chunk?: unknown) => void) => unknown
  resume?: () => void
}

/** Write one JSON answer with the headers a same-origin fetch needs. */
function sendJson(response: ResponseLike, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

/** Read the request body with a hard size cap, so a card click cannot buffer a large upload. */
async function readJsonBody(request: RequestLike): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = []
    let size = 0
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    request.on('data', chunk => {
      if (settled) return
      const text = typeof chunk === 'string' ? chunk : String(chunk ?? '')
      size += text.length
      if (size > MAX_BODY_BYTES) {
        fail(new Error('request body too large'))
        return
      }
      chunks.push(text)
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      const raw = chunks.join('')
      if (raw.trim() === '') { resolve({}); return }
      try { resolve(JSON.parse(raw)) } catch { reject(new Error('request body is not valid JSON')) }
    })
    request.on('error', () => fail(new Error('request stream failed')))
  })
}

/**
 * Register the two routes and return their disposers.
 *
 * @param server - the host web-server service (the caller has already checked it is usable).
 * @param deps - status/repair/enabled readers owned by the plugin entry.
 * @returns one disposer per registered route, in registration order.
 */
export function registerSuiteRoutes(server: WebServerLike, deps: SuiteRouteDeps): Array<() => void> {
  const disposers: Array<() => void> = []

  disposers.push(server.register({
    kind: 'exact',
    path: ROUTE_STATUS,
    handler: async (rawRequest, rawResponse) => {
      const request = rawRequest as RequestLike
      const response = rawResponse as ResponseLike
      if (request.method !== 'GET') {
        response.writeHead(405, { allow: 'GET' })
        response.end()
        return
      }
      try {
        const payload: StatusPayload = { ok: true, report: await deps.status(), repairEnabled: deps.repairEnabled() }
        sendJson(response, 200, payload)
      } catch (error) {
        sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))

  disposers.push(server.register({
    kind: 'exact',
    path: ROUTE_REPAIR,
    handler: async (rawRequest, rawResponse) => {
      const request = rawRequest as RequestLike
      const response = rawResponse as ResponseLike
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const contentType = String(request.headers['content-type'] ?? '').toLowerCase()
      if (!contentType.startsWith('application/json')) {
        sendJson(response, 415, { ok: false, error: 'content-type must be application/json' })
        return
      }
      if (!deps.repairEnabled()) {
        sendJson(response, 403, { ok: false, error: 'repair is switched off (exposeRepairTool: false)' })
        return
      }
      let body: unknown
      try {
        body = await readJsonBody(request)
      } catch (error) {
        sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
        return
      }
      const names = readMemberList(body)
      if (names === undefined) {
        sendJson(response, 400, { ok: false, error: 'members must be an array of package names' })
        return
      }
      try {
        const outcome = await deps.repair(names)
        sendJson(response, 200, { ok: true, ...outcome })
      } catch (error) {
        sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))

  return disposers
}

/**
 * Narrow the request body to a member list.
 *
 * @param body - parsed JSON body.
 * @returns the names (empty array = all actionable members), or undefined when the shape is wrong.
 */
export function readMemberList(body: unknown): string[] | undefined {
  if (body === null || typeof body !== 'object') return []
  const value = (body as { members?: unknown }).members
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const names: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') return undefined
    const name = entry.trim()
    if (name !== '') names.push(name)
  }
  return names
}
