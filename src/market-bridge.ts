/**
 * Optional, read-only market bridge (weak dependency).
 *
 * The npm registry remains the sole authority for version targets and integrity pins.
 * This module only probes market capabilities/summary when explicitly supplied an origin
 * and maps stable, schema-valid answers to non-binding hints. Missing plugin, 401/403,
 * beta stability, schema drift, timeout and 5xx all degrade to registry-only without
 * changing member health. It never imports a market package and never calls POST routes.
 */
export interface MarketHint {
  readonly name: string
  readonly version?: string
  readonly channel?: string
  readonly publishedAt?: string
  readonly deprecated?: boolean
  readonly provenanceTier?: 'verified' | 'unavailable'
}

export type MarketTier = 'market-hints' | 'registry-only'

export interface MarketResult {
  readonly tier: MarketTier
  readonly hints: readonly MarketHint[]
  readonly reason?: string
  /** Read-only panel entry; present only when the market answered a valid stable handshake. */
  readonly panel?: { readonly label: string; readonly href: string }
}

export interface MarketBridgeOptions {
  /** Same-origin base, e.g. http://127.0.0.1:port; absent = capability not attempted. */
  readonly origin?: string
  readonly apiPrefix?: string
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hintFromEntry(raw: unknown): MarketHint | undefined {
  if (!isRecord(raw)) return undefined
  const name = raw['name'] ?? raw['package'] ?? raw['packageName']
  if (typeof name !== 'string' || name === '') return undefined
  const version = raw['latestVersion'] ?? raw['latest'] ?? raw['version'] ?? raw['targetVersion']
  const channel = raw['channel'] ?? raw['distTag'] ?? raw['tag']
  const publishedAt = raw['publishedAt'] ?? raw['published']
  const provenance = raw['provenanceTier']
  return {
    name,
    version: typeof version === 'string' ? version : undefined,
    channel: typeof channel === 'string' ? channel : undefined,
    publishedAt: typeof publishedAt === 'string' ? publishedAt : undefined,
    deprecated: raw['deprecated'] === true,
    provenanceTier: provenance === 'verified' ? 'verified' : 'unavailable',
  }
}

/** Read stable market hints or fall back cleanly. This function never throws. */
export async function readMarketHints(options: MarketBridgeOptions): Promise<MarketResult> {
  const origin = options.origin?.replace(/\/+$/, '')
  if (origin === undefined || origin === '') return { tier: 'registry-only', hints: [], reason: 'market origin not supplied' }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') return { tier: 'registry-only', hints: [], reason: 'this host exposes no fetch' }
  const prefix = `${origin}${options.apiPrefix ?? '/dsh-market/api/v1'}`
  const timeoutMs = options.timeoutMs ?? 2500
  try {
    const capResponse = await fetchImpl(`${prefix}/capabilities`, {
      method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
    })
    if (!capResponse.ok) return { tier: 'registry-only', hints: [], reason: `capabilities HTTP ${capResponse.status}` }
    const capabilities = await capResponse.json() as unknown
    if (!isRecord(capabilities)) return { tier: 'registry-only', hints: [], reason: 'capabilities schema drift' }
    if (capabilities['stability'] !== 'stable') return { tier: 'registry-only', hints: [], reason: `market stability ${String(capabilities['stability'])} is not stable` }
    if (capabilities['updates'] === false) return { tier: 'registry-only', hints: [], reason: 'market reports updates disabled' }
    const summaryResponse = await fetchImpl(`${prefix}/updates/summary`, {
      method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
    })
    if (!summaryResponse.ok) return { tier: 'registry-only', hints: [], reason: `updates/summary HTTP ${summaryResponse.status}` }
    const summary = await summaryResponse.json() as unknown
    if (!isRecord(summary) || !Array.isArray(summary['packages']) || typeof summary['checked'] !== 'number') {
      return { tier: 'registry-only', hints: [], reason: 'updates/summary schema drift' }
    }
    const hints: MarketHint[] = []
    for (const entry of summary['packages']) {
      const hint = hintFromEntry(entry)
      if (hint !== undefined) hints.push(hint)
    }
    return { tier: 'market-hints', hints, panel: { label: 'Plugin Market', href: '/dsh-market' } }
  } catch (error) {
    return { tier: 'registry-only', hints: [], reason: (error as Error).message || 'market request failed' }
  }
}

/** Look up a discovered hint; callers must still gate it with registry metadata. */
export function hintFor(result: MarketResult, name: string): MarketHint | undefined {
  return result.hints.find(hint => hint.name === name)
}
