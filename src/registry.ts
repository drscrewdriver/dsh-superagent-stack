/**
 * Registry access: legacy latest-version checks plus runtime dist-tag resolution.
 *
 * A resolved answer carries every published version's metadata so the planner can apply the
 * release-age guard without another network round trip. npm is authoritative; a failed
 * primary (HTTP error, timeout, malformed payload) falls back to npmmirror. Successful
 * answers cache for cacheTtlMs, failures for at most 15s, and concurrent calls share one
 * in-flight request (single-flight).
 */
import { compareVersions } from './versions.js'
import type { LatestProbe, ReleaseCandidate } from './types.js'

/** Registry bases keyed by the user-facing name in Config.registry. */
export const REGISTRY_BASES = {
  npm: 'https://registry.npmjs.org',
  npmmirror: 'https://registry.npmmirror.com',
} as const

export type RegistryName = keyof typeof REGISTRY_BASES

export interface RegistryProbeOptions {
  registry: RegistryName
  registryUrl?: string
  probeTimeoutMs: number
  cacheTtlMs: number
  fetchImpl?: typeof fetch
  now?: () => number
}

interface CacheEntry {
  readonly value: LatestProbe
  readonly expiresAt: number
}

interface PackumentVersion {
  version?: unknown
  deprecated?: unknown
  engines?: { dsh?: unknown }
  dist?: { integrity?: unknown; shasum?: unknown; attestations?: { provenance?: unknown } }
}

interface Packument {
  'dist-tags'?: Record<string, unknown>
  versions?: Record<string, PackumentVersion>
  time?: Record<string, unknown>
}

interface ResolveCacheEntry {
  readonly value: LatestProbe
  readonly expiresAt: number
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message === '' ? 'registry request failed' : message
}

/** Extract and validate one packument into the resolver answer shape. */
export function parsePackument(payload: unknown, distTag: string): LatestProbe {
  if (typeof payload !== 'object' || payload === null) return { error: 'registry answer is not an object' }
  const doc = payload as Packument
  const tags = doc['dist-tags']
  const versions = doc.versions
  if (typeof tags !== 'object' || tags === null || tags === undefined || typeof versions !== 'object' || versions === null) {
    return { error: 'registry answer carries no dist-tags/versions map' }
  }
  const tagValue = tags[distTag]
  if (typeof tagValue !== 'string' || tagValue === '') return { error: `dist-tag ${distTag} not found in registry answer` }
  const rawTarget = versions[tagValue]
  if (typeof rawTarget !== 'object' || rawTarget === null) return { error: `dist-tag ${distTag} not found (target ${tagValue} missing from versions)` }
  const times = typeof doc.time === 'object' && doc.time !== null ? doc.time : {}
  const candidates: ReleaseCandidate[] = []
  for (const [version, raw] of Object.entries(versions)) {
    if (typeof raw !== 'object' || raw === null) continue
    if (compareVersions(version, version) === undefined) continue
    const meta = raw as PackumentVersion
    const publishedAt = typeof times[version] === 'string' ? String(times[version]) : undefined
    const integrity = typeof meta.dist?.integrity === 'string' ? meta.dist.integrity : undefined
    const shasum = typeof meta.dist?.shasum === 'string' ? meta.dist.shasum : undefined
    const enginesDsh = typeof meta.engines?.dsh === 'string' ? meta.engines.dsh : undefined
    const provenanceTier = meta.dist?.attestations?.provenance !== undefined ? 'verified' as const : 'unavailable' as const
    const deprecated = typeof meta.deprecated === 'string' ? meta.deprecated : undefined
    candidates.push({ version, publishedAt, integrity, shasum, enginesDsh, provenanceTier, deprecated })
  }
  candidates.sort((left, right) => (compareVersions(right.version, left.version) ?? 0))
  const target = candidates.find(candidate => candidate.version === tagValue)
  return {
    latest: tagValue,
    target: tagValue,
    distTag,
    publishedAt: target?.publishedAt ?? (typeof times[tagValue] === 'string' ? String(times[tagValue]) : undefined),
    integrity: target?.integrity,
    provenanceTier: target?.provenanceTier ?? 'unavailable',
    candidates,
  }
}

/** Cached, deadline-bounded registry reader. */
export class RegistryProbe {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly resolveCache = new Map<string, ResolveCacheEntry>()
  private readonly inflight = new Map<string, Promise<LatestProbe>>()
  private readonly options: RegistryProbeOptions

  constructor(options: RegistryProbeOptions) {
    this.options = options
  }

  /** The configured primary base URL, for diagnostics and legacy latest(). */
  get baseUrl(): string {
    const override = this.options.registryUrl ?? ''
    return override === '' ? REGISTRY_BASES[this.options.registry] : override.replace(/\/+$/, '')
  }

  /** Bases in authority order: configured primary, then the public mirror unless already used. */
  private bases(): string[] {
    const primary = this.baseUrl
    const fallback = REGISTRY_BASES.npmmirror
    return primary === fallback ? [primary] : [primary, fallback]
  }

  /** Legacy endpoint: read the version behind the latest dist-tag. */
  async latest(packageName: string): Promise<LatestProbe> {
    const now = this.options.now?.() ?? Date.now()
    const cached = this.cache.get(packageName)
    if (cached !== undefined && cached.expiresAt > now) return cached.value

    const value = await this.fetchLatest(packageName)
    const ttl = value.error === undefined ? this.options.cacheTtlMs : Math.min(this.options.cacheTtlMs, 15_000)
    if (ttl > 0) this.cache.set(packageName, { value, expiresAt: now + ttl })
    return value
  }

  /**
   * Resolve one runtime dist-tag to a version plus all candidate metadata.
   * Concurrent calls for the same package and tag share one registry request.
   */
  async resolve(packageName: string, distTag = 'latest'): Promise<LatestProbe> {
    const key = `${packageName}@${distTag}`
    const now = this.options.now?.() ?? Date.now()
    const cached = this.resolveCache.get(key)
    if (cached !== undefined && cached.expiresAt > now) return cached.value
    const running = this.inflight.get(key)
    if (running !== undefined) return running
    const work = this.fetchResolved(packageName, distTag).then(value => {
      const stamp = this.options.now?.() ?? Date.now()
      const ttl = value.error === undefined ? this.options.cacheTtlMs : Math.min(this.options.cacheTtlMs, 15_000)
      if (ttl > 0) this.resolveCache.set(key, { value, expiresAt: stamp + ttl })
      return value
    }).finally(() => { this.inflight.delete(key) })
    this.inflight.set(key, work)
    return work
  }

  /** Drop every cached answer (called when registry settings change). */
  clear(): void {
    this.cache.clear()
    this.resolveCache.clear()
  }

  private async fetchLatest(packageName: string): Promise<LatestProbe> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') return { error: 'this host exposes no fetch implementation' }
    const url = `${this.baseUrl}/${encodeURIComponent(packageName)}/latest`
    try {
      const response = await fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.probeTimeoutMs),
      })
      if (!response.ok) return { error: `registry answered HTTP ${response.status}` }
      const payload = (await response.json()) as { version?: unknown }
      if (typeof payload.version !== 'string' || payload.version === '') return { error: 'registry answer carries no version' }
      return { latest: payload.version }
    } catch (error) {
      return { error: errorMessage(error) }
    }
  }

  private async fetchResolved(packageName: string, distTag: string): Promise<LatestProbe> {
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') return { error: 'this host exposes no fetch implementation' }
    const errors: string[] = []
    for (const base of this.bases()) {
      const url = `${base}/${encodeURIComponent(packageName)}`
      try {
        const response = await fetchImpl(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(this.options.probeTimeoutMs),
        })
        if (!response.ok) { errors.push(`${base} HTTP ${response.status}`); continue }
        const parsed = parsePackument(await response.json(), distTag)
        if (parsed.error === undefined) return parsed
        errors.push(`${base} ${parsed.error}`)
      } catch (error) {
        errors.push(`${base} ${errorMessage(error)}`)
      }
    }
    return { error: errors.join('; ') || 'registry request failed' }
  }
}
