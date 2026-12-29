/**
 * Host half of the super agent suite manager.
 *
 * Three responsibilities, in order of importance:
 *
 * 1. **Declare the suite.** Membership and version pins live in `members.ts`; the package
 *    manifest carries the same names as dependencies so a plain `npm install` brings the
 *    set along. This half never installs at load time — a profile row is instantiated on
 *    the boot path, so the suite is checked and repaired on request, never on import.
 * 2. **Answer the health question.** `status()` composes the profile manifest, the profile's
 *    `node_modules` and one registry probe per member into a report; that report is the only
 *    thing the tools and (later) the settings card consume.
 * 3. **Repair on request.** Package-manager work is delegated to the invocation the launcher
 *    supplied; enabling a member writes the bundle list the launcher reads. Both need a
 *    restart to take effect, which the tool output states instead of pretending otherwise.
 *
 * Nothing here reaches outside the profile directory. There is no import of a host package
 * at load time beyond `@deepseek-ai/schemastery`'s types: this plugin must load on every
 * host in `engines.dsh`, including hosts whose tool registry differs.
 */
import type { Context } from '@deepseek-ai/cordis'
import { Config } from './config.js'
import { resolveMembers } from './members.js'
import { discoverProfile, enableBundles, profileFromContext, readInstalledVersion, readProfileManifest } from './profile.js'
import { RegistryProbe } from './registry.js'
import { checkSuite } from './suite.js'
import { repairSuite, spawnRunner } from './repair.js'
import { createSuiteTools } from './tools.js'
import { registerSuiteRoutes } from './routes.js'
import type { WebServerLike } from './routes.js'
import type { MemberHealth, MemberSpec, SuiteReport, SuiteSummary } from './types.js'
import type { ProfileFacts } from './profile.js'

export { Config }

/** Profile row identity: the package name, so the loader's row and npm agree. */
export const name = '@drscrewdriver/dsh-superagent-stack'

/** Raw config as it arrives from `cordis.patch.yml` / the settings surface (every field optional). */
export interface RawConfig {
  profileDir?: string
  registry?: 'npm' | 'npmmirror'
  registryUrl?: string
  probeTimeoutMs?: number
  cacheTtlMs?: number
  members?: string[]
  autoRepair?: boolean
  includeGovernance?: boolean
  exposeStatusTool?: boolean
  exposeRepairTool?: boolean
  installTimeoutMs?: number
}

/** Fully resolved config; defaults mirror `config.ts` exactly. */
export interface ResolvedConfig extends Required<Omit<RawConfig, 'members'>> {
  members: string[]
}

/**
 * Normalize a raw config.
 *
 * @param raw - partial config, possibly undefined when the loader mounts the row bare.
 * @returns every field filled, arrays copied so a caller's mutation cannot change behaviour.
 */
export function resolveConfig(raw: RawConfig | undefined): ResolvedConfig {
  return {
    profileDir: raw?.profileDir ?? '',
    registry: raw?.registry ?? 'npm',
    registryUrl: raw?.registryUrl ?? '',
    probeTimeoutMs: raw?.probeTimeoutMs ?? 8000,
    cacheTtlMs: raw?.cacheTtlMs ?? 300_000,
    members: [...(raw?.members ?? [])],
    autoRepair: raw?.autoRepair ?? false,
    includeGovernance: raw?.includeGovernance ?? false,
    exposeStatusTool: raw?.exposeStatusTool ?? true,
    exposeRepairTool: raw?.exposeRepairTool ?? false,
    installTimeoutMs: raw?.installTimeoutMs ?? 180_000,
  }
}

/** A report that says "I could not find the profile" without pretending the members are healthy. */
export function skippedReport(reason: string, members: readonly MemberSpec[], profileDir: string): SuiteReport {
  const rows: MemberHealth[] = members.map(spec => ({
    name: spec.name,
    role: spec.role,
    pin: spec.pin,
    installed: false,
    enabled: false,
    activated: false,
    tier: 'skipped',
    notes: [reason],
    action: '',
  }))
  const summary: SuiteSummary = {
    total: rows.length,
    ok: 0,
    warn: 0,
    fail: 0,
    skipped: rows.length,
    readyText: `0/${rows.length}`,
  }
  return { profileName: 'unknown', profileDir, checkedAt: new Date().toISOString(), members: rows, summary }
}

/**
 * Wire the suite into a host context.
 *
 * @param ctx - host context of this profile row.
 * @param rawConfig - config resolved by the loader.
 */
export function apply(ctx: Context, rawConfig?: RawConfig): void {
  const config = resolveConfig(rawConfig)
  const members = resolveMembers(config.members, config.includeGovernance)
  const registry = new RegistryProbe({
    registry: config.registry,
    registryUrl: config.registryUrl,
    probeTimeoutMs: config.probeTimeoutMs,
    cacheTtlMs: config.cacheTtlMs,
  })

  let profile: ProfileFacts | undefined
  const resolveProfile = async (): Promise<ProfileFacts> => {
    if (profile !== undefined) return profile
    const fromContext = profileFromContext(ctx)
    if (fromContext !== undefined) {
      profile = fromContext
      return profile
    }
    const found = await discoverProfile({ profileDir: config.profileDir })
    if (found.profile === undefined) throw new Error(found.reason ?? 'no profile found')
    profile = found.profile
    return profile
  }

  const status = async (): Promise<SuiteReport> => {
    let facts: ProfileFacts
    try {
      facts = await resolveProfile()
    } catch (error) {
      return skippedReport((error as Error).message, members, config.profileDir)
    }
    const manifest = await readProfileManifest(facts.dir)
    return checkSuite(members, {
      profileName: facts.name,
      profileDir: facts.dir,
      startedBundles: facts.startedBundles,
      readEnabled: async () => manifest?.bundles ?? [],
      readInstalled: packageName => readInstalledVersion(facts.dir, packageName),
      latest: packageName => registry.latest(packageName),
    })
  }

  const repair = async (names: readonly string[]) => {
    const facts = await resolveProfile()
    const report = await status()
    return repairSuite(
      {
        profileDir: facts.dir,
        packageManager: facts.packageManager,
        runner: spawnRunner,
        installTimeoutMs: config.installTimeoutMs,
        enable: enableBundles,
      },
      report.members,
      names,
    )
  }

  // The settings card asks this half for the health report over a same-origin route. The web
  // server is optional for the same reason the tool registry is: a composition without it still
  // loads the row, and the card renders its "unavailable" line instead of an empty table.
  ctx.inject(['webServer'], (scope) => {
    const server = scope.get('webServer') as WebServerLike | undefined
    if (server === undefined || typeof server.register !== 'function') return
    const disposers = registerSuiteRoutes(server, {
      status,
      repair,
      repairEnabled: () => config.exposeRepairTool,
    })
    ctx.effect(() => () => { for (const dispose of disposers) dispose() }, 'superagent: suite routes')
  })

  // The tools service is optional: a composition without it loads this row and registers
  // nothing, which is the documented degradation for hosts that ship no tool registry.
  ctx.inject(['tools'], (scope) => {
    const service = scope.get('tools') as { register?: (definition: unknown) => unknown } | undefined
    if (service === undefined || typeof service.register !== 'function') return
    const definitions = createSuiteTools({
      status,
      repair,
      repairEnabled: () => config.exposeRepairTool,
    })
    for (const definition of definitions) {
      const exposed = definition.name === 'sa_suite_status' ? config.exposeStatusTool : config.exposeRepairTool
      if (!exposed) continue
      service.register(definition)
    }
  })
}
