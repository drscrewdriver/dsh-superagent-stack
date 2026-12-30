/**
 * Host half of the super-agent stack manager.
 *
 * Declares the four-member suite, reports health from runtime dist-tags, plans gated
 * upgrades/downgrades, applies them transactionally through the launcher's packageManager
 * (pure-delegation lane: the host owns package.json.lock), restores snapshots, and runs an
 * opt-in auto-update scheduler. Every write path is fail-closed behind a Config gate.
 */
import type { Context } from '@deepseek-ai/cordis'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Config } from './config.js'
import { DEFAULT_MEMBERS, resolveMembers, topoOrder } from './members.js'
import { discoverProfile, enableBundles, profileFromContext, readInstalledVersion, readProfileManifest } from './profile.js'
import { RegistryProbe } from './registry.js'
import { checkSuite } from './suite.js'
import { repairSuite, spawnRunner } from './repair.js'
import { createSuiteTools } from './tools.js'
import { registerSuiteRoutes } from './routes.js'
import type { WebServerLike } from './routes.js'
import type { LatestProbe, MemberHealth, MemberSpec, SuiteReport, SuiteSummary } from './types.js'
import type { ProfileFacts } from './profile.js'
import { buildDowngradePlan, buildPlan, type PlanPolicy, type PlanStep, type PlanMember, type SuitePlan, type DowngradeRequest } from './plan.js'
import { applyPlan as applyTransaction, recoverQuarantined, rollbackSnapshot, type TransactionDeps } from './transaction.js'
import { AutoUpdateScheduler, loadAutoUpdateState, type AutoUpdateState } from './autoUpdate.js'
import { latestSnapshot, listSnapshots, stateDir } from './snapshot.js'
import { readMarketHints } from './market-bridge.js'
import { appendOperationLog, redactText } from './log.js'
import { parseVersion } from './versions.js'

export { Config }

/** Package row identity matches the npm package name. */
export const name = '@drscrewdriver/dsh-superagent-stack'

export interface RawConfig {
  profileDir?: string
  registry?: 'npm' | 'npmmirror'
  hostVersion?: string
  registryUrl?: string
  probeTimeoutMs?: number
  cacheTtlMs?: number
  members?: string[]
  autoRepair?: boolean
  includeGovernance?: boolean
  exposeStatusTool?: boolean
  exposeRepairTool?: boolean
  exposePlanTool?: boolean
  exposeApplyTool?: boolean
  exposeDowngradeTool?: boolean
  exposeRollbackTool?: boolean
  exposeAutoUpdateTool?: boolean
  installTimeoutMs?: number
  allowAutoUpdate?: boolean
  checkIntervalMinutes?: number
  minimumReleaseAgeHours?: number
  idleWindowMinutes?: number
  dryRun?: boolean
  allowMajor?: boolean
  perMemberChannel?: Record<string, string>
  perMemberPin?: Record<string, string>
  requireIntegrity?: boolean
  verifyProvenance?: boolean
}

export interface ResolvedConfig extends Required<Omit<RawConfig, 'members' | 'perMemberChannel' | 'perMemberPin'>> {
  members: string[]
  perMemberChannel: Record<string, string>
  perMemberPin: Record<string, string>
}

const CONFIG_KEYS = new Set<string>([
  'profileDir', 'registry', 'hostVersion', 'registryUrl', 'probeTimeoutMs', 'cacheTtlMs', 'members',
  'autoRepair', 'includeGovernance', 'exposeStatusTool', 'exposeRepairTool', 'exposePlanTool',
  'exposeApplyTool', 'exposeDowngradeTool', 'exposeRollbackTool', 'exposeAutoUpdateTool',
  'installTimeoutMs', 'allowAutoUpdate', 'checkIntervalMinutes', 'minimumReleaseAgeHours',
  'idleWindowMinutes', 'dryRun', 'allowMajor', 'perMemberChannel', 'perMemberPin',
  'requireIntegrity', 'verifyProvenance',
])

/** Normalize a raw config; unknown keys are an explicit error naming the key. */
export function resolveConfig(raw: RawConfig | undefined): ResolvedConfig {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null)) throw new TypeError('config must be an object')
  if (raw !== undefined) {
    for (const key of Object.keys(raw)) {
      if (!CONFIG_KEYS.has(key)) throw new Error(`unknown config key: ${key}`)
    }
  }
  // DSH >= 0.1.7 passes each `.volatile()` leaf as a live ref with .get(); plain values keep
  // working for unit tests and older hosts. Never spread/iterate the ref itself.
  const unwrap = (value: unknown): unknown => {
    if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
      try { return (value as { get: () => unknown }).get() } catch { return undefined }
    }
    return value
  }
  const read = (key: keyof RawConfig, fallback: unknown): unknown => {
    if (raw === undefined) return fallback
    const value = unwrap((raw as Record<string, unknown>)[key as string])
    return value === undefined || value === null ? fallback : value
  }
  const array = (key: keyof RawConfig, fallback: string[]): string[] => {
    const value = read(key, fallback)
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : fallback
  }
  const record = (key: keyof RawConfig): Record<string, string> => {
    const value = read(key, {})
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
    const out: Record<string, string> = {}
    for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
      const unwrapped = unwrap(item)
      if (typeof unwrapped === 'string') out[name] = unwrapped
    }
    return out
  }
  return {
    profileDir: String(read('profileDir', '')),
    registry: read('registry', 'npm') === 'npmmirror' ? 'npmmirror' : 'npm',
    hostVersion: String(read('hostVersion', '')),
    registryUrl: String(read('registryUrl', '')),
    probeTimeoutMs: Number(read('probeTimeoutMs', 8000)),
    cacheTtlMs: Number(read('cacheTtlMs', 300_000)),
    members: array('members', []),
    autoRepair: read('autoRepair', false) === true,
    includeGovernance: read('includeGovernance', false) === true,
    exposeStatusTool: read('exposeStatusTool', true) === true,
    exposeRepairTool: read('exposeRepairTool', false) === true,
    exposePlanTool: read('exposePlanTool', true) === true,
    exposeApplyTool: read('exposeApplyTool', false) === true,
    exposeDowngradeTool: read('exposeDowngradeTool', false) === true,
    exposeRollbackTool: read('exposeRollbackTool', false) === true,
    exposeAutoUpdateTool: read('exposeAutoUpdateTool', false) === true,
    installTimeoutMs: Number(read('installTimeoutMs', 180_000)),
    allowAutoUpdate: read('allowAutoUpdate', false) === true,
    checkIntervalMinutes: Number(read('checkIntervalMinutes', 1440)),
    minimumReleaseAgeHours: Number(read('minimumReleaseAgeHours', 24)),
    idleWindowMinutes: Number(read('idleWindowMinutes', 5)),
    dryRun: read('dryRun', true) === true,
    allowMajor: read('allowMajor', false) === true,
    perMemberChannel: record('perMemberChannel'),
    perMemberPin: record('perMemberPin'),
    requireIntegrity: read('requireIntegrity', true) === true,
    verifyProvenance: read('verifyProvenance', false) === true,
  }
}

/** A report that says "I could not find the profile" without pretending the members are healthy. */
export function skippedReport(reason: string, members: readonly MemberSpec[], profileDir: string): SuiteReport {
  const rows: MemberHealth[] = members.map(spec => ({
    name: spec.name, role: spec.role, pin: spec.pin, installed: false, enabled: false, activated: false,
    tier: 'skipped', notes: [reason], action: '',
  }))
  const summary: SuiteSummary = { total: rows.length, ok: 0, warn: 0, fail: 0, skipped: rows.length, readyText: `0/${rows.length}` }
  return { profileName: 'unknown', profileDir, checkedAt: new Date().toISOString(), members: rows, summary }
}

export interface AutoPolicy {
  allowAutoUpdate: boolean
  checkIntervalMinutes: number
  minimumReleaseAgeHours: number
  idleWindowMinutes: number
  dryRun: boolean
}

interface AutoPolicyFile { schema: 1; policy: AutoPolicy }

function autoPolicyPath(profileDir: string): string {
  return join(stateDir(profileDir), 'auto-policy.json')
}

function validateAutoPolicy(input: unknown, base: AutoPolicy): { ok: true; policy: AutoPolicy } | { ok: false; message: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, message: 'policy must be an object' }
  const allowed = new Set(['allowAutoUpdate', 'checkIntervalMinutes', 'minimumReleaseAgeHours', 'idleWindowMinutes', 'dryRun'])
  const next = { ...base }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!allowed.has(key)) return { ok: false, message: `unknown auto-update policy key: ${key}` }
    if (key === 'allowAutoUpdate' || key === 'dryRun') {
      if (typeof value !== 'boolean') return { ok: false, message: `${key} must be boolean` }
      next[key] = value
    } else if (key === 'minimumReleaseAgeHours') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 8760) return { ok: false, message: 'minimumReleaseAgeHours must be 0..8760' }
      next[key] = value
    } else if (key === 'checkIntervalMinutes') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1440) return { ok: false, message: 'checkIntervalMinutes must be an integer 1..1440' }
      next[key] = value
    } else if (key === 'idleWindowMinutes') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 1440) return { ok: false, message: 'idleWindowMinutes must be 1..1440' }
      next[key] = value
    }
  }
  return { ok: true, policy: next }
}

/** Wire the stack into a host context. */
export function apply(ctx: Context, rawConfig?: RawConfig): void {
  const config = resolveConfig(rawConfig)
  const members = resolveMembers(config.members, config.includeGovernance)
  const registry = new RegistryProbe({
    registry: config.registry, registryUrl: config.registryUrl,
    probeTimeoutMs: config.probeTimeoutMs, cacheTtlMs: config.cacheTtlMs,
  })

  let profile: ProfileFacts | undefined
  let overrides: { perMemberChannel: Record<string, string>; perMemberPin: Record<string, string> } = {
    perMemberChannel: { ...config.perMemberChannel }, perMemberPin: { ...config.perMemberPin },
  }
  const resolveProfile = async (): Promise<ProfileFacts> => {
    if (profile !== undefined) return profile
    const fromContext = profileFromContext(ctx)
    if (fromContext !== undefined) { profile = fromContext; return profile }
    const found = await discoverProfile({ profileDir: config.profileDir })
    if (found.profile === undefined) throw new Error(found.reason ?? 'no profile found')
    profile = found.profile
    return profile
  }

  const detectHostVersion = (): string | undefined => {
    const c = ctx as unknown as { hostVersion?: unknown; profileContext?: { hostVersion?: unknown }; dsh?: { version?: unknown } }
    const candidates = [config.hostVersion, process.env['DSH_HOST_VERSION'], c.hostVersion, c.profileContext?.hostVersion, c.dsh?.version]
    for (const value of candidates) {
      if (typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.test(value.trim())) return value.trim()
    }
    return undefined
  }

  const channelOf = (name: string): string => overrides.perMemberChannel[name] ?? members.find(member => member.name === name)?.distTag ?? 'latest'

  const status = async (): Promise<SuiteReport> => {
    let facts: ProfileFacts
    try { facts = await resolveProfile() } catch (error) { return skippedReport((error as Error).message, members, config.profileDir) }
    const manifest = await readProfileManifest(facts.dir)
    return checkSuite(members, {
      profileName: facts.name,
      profileDir: facts.dir,
      startedBundles: facts.startedBundles,
      readEnabled: async () => manifest?.bundles ?? [],
      readInstalled: packageName => readInstalledVersion(facts.dir, packageName),
      latest: packageName => registry.resolve(packageName, channelOf(packageName)),
    })
  }

  const repair = async (names: readonly string[]) => {
    const facts = await resolveProfile()
    const report = await status()
    return repairSuite({
      profileDir: facts.dir, packageManager: facts.packageManager, runner: spawnRunner,
      installTimeoutMs: config.installTimeoutMs, enable: enableBundles,
    }, report.members, names)
  }

  const managedMembers = (): readonly MemberSpec[] => members.filter(member => member.role !== 'extra')

  const makePlan = async (options: { names?: readonly string[]; now?: number; allowMajor?: boolean; autoOnly?: boolean } = {}): Promise<SuitePlan> => {
    const report = await status()
    if (report.profileName === 'unknown') {
      return { hostVersion: detectHostVersion(), dryRun: true, steps: [], skipped: [{ member: '*', code: 'PROFILE_UNAVAILABLE', reason: report.members[0]?.notes[0] ?? 'profile unavailable' }], createdAt: new Date(options.now ?? Date.now()).toISOString() }
    }
    const wanted = options.names === undefined || options.names.length === 0 ? undefined : new Set(options.names)
    const skipped: Array<{ member: string; code: string; reason: string }> = []
    const current: PlanMember[] = []
    for (const member of managedMembers()) {
      if (wanted !== undefined && !wanted.has(member.name)) continue
      if (options.autoOnly === true && !member.autoUpdateEligible) continue
      const row = report.members.find(item => item.name === member.name)
      current.push({ spec: member, installedVersion: row?.installed === true ? row.installedVersion : undefined, enabled: row?.enabled === true })
    }
    if (wanted !== undefined) {
      const known = new Set(managedMembers().map(member => member.name))
      for (const wantedName of wanted) if (!known.has(wantedName)) skipped.push({ member: wantedName, code: 'NOT_A_MANAGED_MEMBER', reason: 'only the four built-in stack members are managed' })
    }
    const targets = await Promise.all(current.map(async member => [member.spec.name, await registry.resolve(member.spec.name, channelOf(member.spec.name))] as const))
    const targetMap: Record<string, LatestProbe> = {}
    for (const [memberName, probe] of targets) targetMap[memberName] = probe
    const policy: PlanPolicy = {
      hostVersion: detectHostVersion(), now: options.now ?? Date.now(),
      minimumReleaseAgeMs: config.minimumReleaseAgeHours * 3_600_000,
      allowMajor: config.allowMajor || options.allowMajor === true,
      channels: { ...overrides.perMemberChannel }, pins: { ...overrides.perMemberPin },
    }
    const plan = buildPlan(current, targetMap, policy)
    return { ...plan, skipped: [...skipped, ...plan.skipped] }
  }

  const transactionDeps = (facts: ProfileFacts): TransactionDeps => ({
    profileDir: facts.dir, packageManager: facts.packageManager, runner: spawnRunner, installTimeoutMs: config.installTimeoutMs,
  })

  const planAction = async (args: unknown): Promise<unknown> => {
    const raw = (args ?? {}) as { members?: unknown }
    const names = Array.isArray(raw.members) ? raw.members.filter((item): item is string => typeof item === 'string') : undefined
    const plan = await makePlan({ names })
    const market = await readMarketHints({ origin: process.env['DSH_MARKET_ORIGIN'] })
    return { ...plan, market: { tier: market.tier, ...(market.reason === undefined ? {} : { reason: market.reason }), hints: market.hints.filter(hint => plan.steps.some(step => step.member === hint.name)), ...(market.panel === undefined ? {} : { panel: market.panel }) } }
  }

  const runPlan = async (plan: SuitePlan, args: { dryRun?: boolean; allowMajor?: boolean } = {}): Promise<unknown> => {
    let facts: ProfileFacts
    try { facts = await resolveProfile() } catch (error) { return { ok: false, state: 'refused', error: { code: 'PROFILE_UNAVAILABLE', message: (error as Error).message }, steps: [] } }
    const dryRun = args.dryRun ?? config.dryRun
    if (plan.steps.some(step => step.requiresMajorAuthorization) && !(config.allowMajor || args.allowMajor === true)) {
      return { ok: false, state: 'refused', dryRun, error: { code: 'MAJOR_NOT_AUTHORIZED', message: 'cross-major change requires allowMajor explicitly' }, steps: plan.steps }
    }
    const outcome = await applyTransaction(transactionDeps(facts), { ...plan, dryRun }, {
      dryRun, requireIntegrity: config.requireIntegrity, verifyProvenance: config.verifyProvenance,
    })
    return outcome
  }

  const applyAction = async (args: { dryRun?: boolean; members?: string[] }): Promise<unknown> => {
    const plan = await makePlan({ names: args.members, allowMajor: false })
    return runPlan(plan, { dryRun: args.dryRun })
  }

  const downgradeAction = async (args: { member: string; version: string; allowMajor?: boolean; dryRun?: boolean }): Promise<unknown> => {
    const report = await status()
    if (report.profileName === 'unknown') return { ok: false, state: 'refused', error: { code: 'PROFILE_UNAVAILABLE', message: 'profile unavailable' }, steps: [] }
    const spec = managedMembers().find(member => member.name === args.member)
    if (spec === undefined) return { ok: false, state: 'refused', error: { code: 'NOT_A_MANAGED_MEMBER', message: 'only the four built-in stack members are managed' }, steps: [] }
    const row = report.members.find(item => item.name === args.member)
    const current: PlanMember[] = [{ spec, installedVersion: row?.installed === true ? row.installedVersion : undefined, enabled: row?.enabled === true }]
    let probe: LatestProbe
    if (config.registry === 'npm' || true) probe = await registry.resolve(args.member, channelOf(args.member))
    const allowMajor = config.allowMajor || args.allowMajor === true
    const plan = buildDowngradePlan(current, [{ name: args.member, version: args.version }], { [args.member]: probe }, {
      hostVersion: detectHostVersion(), now: Date.now(), allowMajor,
    })
    if (plan.steps.length === 0) {
      return { ok: false, state: 'refused', dryRun: args.dryRun ?? config.dryRun, error: { code: plan.skipped[0]?.code ?? 'NO_DOWNGRADE_PLAN', message: plan.skipped[0]?.reason ?? 'no downgrade plan' }, steps: [], skipped: plan.skipped }
    }
    return runPlan(plan, { dryRun: args.dryRun, allowMajor })
  }

  const rollbackAction = async (args: { snapshotId?: string }): Promise<unknown> => {
    let facts: ProfileFacts
    try { facts = await resolveProfile() } catch (error) { return { ok: false, error: { code: 'PROFILE_UNAVAILABLE', message: (error as Error).message }, results: [] } }
    const snapshot = args.snapshotId === undefined ? await latestSnapshot(facts.dir) : await (await import('./snapshot.js')).readSnapshot(facts.dir, args.snapshotId)
    if (snapshot === undefined) return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'no valid snapshot to restore' }, results: [] }
    if (facts.packageManager === undefined) return { ok: false, error: { code: 'DELEGATION_REQUIRED', message: 'host packageManager is required for rollback' }, snapshotId: snapshot.id, results: [] }
    const outcome = await rollbackSnapshot(transactionDeps(facts), snapshot.id)
    await appendOperationLog(facts.dir, 'rollback', { snapshotId: snapshot.id, ok: outcome.ok, detail: redactText(outcome.detail) })
    return outcome
  }

  let autoPolicy: AutoPolicy = {
    allowAutoUpdate: config.allowAutoUpdate, checkIntervalMinutes: config.checkIntervalMinutes,
    minimumReleaseAgeHours: config.minimumReleaseAgeHours, idleWindowMinutes: config.idleWindowMinutes, dryRun: config.dryRun,
  }
  let scheduler: AutoUpdateScheduler | undefined

  const validateOverrides = (input: unknown): { ok: true; value: typeof overrides } | { ok: false; message: string } => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, message: 'overrides must be an object' }
    const raw = input as Record<string, unknown>
    for (const key of Object.keys(raw)) {
      if (key !== 'perMemberChannel' && key !== 'perMemberPin') return { ok: false, message: `unknown overrides key: ${key}` }
    }
    const managed = new Set(managedMembers().map(member => member.name))
    const next = { perMemberChannel: { ...overrides.perMemberChannel }, perMemberPin: { ...overrides.perMemberPin } }
    for (const field of ['perMemberChannel', 'perMemberPin'] as const) {
      if (raw[field] === undefined) continue
      const map = raw[field]
      if (typeof map !== 'object' || map === null || Array.isArray(map)) return { ok: false, message: `${field} must be an object` }
      const cleaned: Record<string, string> = {}
      for (const [name, value] of Object.entries(map as Record<string, unknown>)) {
        if (!managed.has(name)) return { ok: false, message: `unknown managed member: ${name}` }
        if (typeof value !== 'string') return { ok: false, message: `${name}: value must be a string` }
        const text = value.trim()
        if (text === '') continue
        if (field === 'perMemberChannel') {
          if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(text)) return { ok: false, message: `${name}: invalid dist-tag ${text}` }
        } else if (parseVersion(text) === undefined) {
          return { ok: false, message: `${name}: pin must be an exact semver version` }
        }
        cleaned[name] = text
      }
      next[field] = cleaned
    }
    return { ok: true, value: next }
  }

  const overridesAction = async (input: unknown): Promise<unknown> => {
    const checked = validateOverrides(input)
    if (!checked.ok) return { ok: false, refused: checked.message }
    let facts: ProfileFacts
    try { facts = await resolveProfile() } catch (error) { return { ok: false, refused: (error as Error).message } }
    overrides = checked.value
    await mkdir(stateDir(facts.dir), { recursive: true })
    await writeFile(join(stateDir(facts.dir), 'overrides.json'), `${JSON.stringify({ schema: 1, overrides }, null, 2)}\n`, 'utf8')
    return { ok: true, overrides: { perMemberChannel: { ...overrides.perMemberChannel }, perMemberPin: { ...overrides.perMemberPin } } }
  }

  const loadPersistedOverrides = async (dir: string): Promise<void> => {
    try {
      const raw = JSON.parse(await readFile(join(stateDir(dir), 'overrides.json'), 'utf8')) as { schema?: number; overrides?: unknown }
      if (raw.schema !== 1) return
      const checked = validateOverrides(raw.overrides)
      if (checked.ok) overrides = checked.value
    } catch { /* no persisted overrides yet */ }
  }

  const loadPersistedPolicy = async (dir: string): Promise<void> => {
    try {
      const raw = JSON.parse(await readFile(autoPolicyPath(dir), 'utf8')) as Partial<AutoPolicyFile>
      if (raw.schema === 1 && raw.policy !== undefined) {
        const checked = validateAutoPolicy(raw.policy, autoPolicy)
        if (checked.ok) autoPolicy = checked.policy
      }
    } catch { /* no persisted policy yet */ }
  }
  const savePersistedPolicy = async (dir: string): Promise<void> => {
    await mkdir(stateDir(dir), { recursive: true })
    await writeFile(autoPolicyPath(dir), `${JSON.stringify({ schema: 1, policy: autoPolicy }, null, 2)}\n`, 'utf8')
  }

  const setupScheduler = async (facts: ProfileFacts): Promise<void> => {
    scheduler?.stop()
    scheduler = undefined
    if (!autoPolicy.allowAutoUpdate) return
    const current = new AutoUpdateScheduler({
      profileDir: facts.dir, allow: true, intervalMinutes: autoPolicy.checkIntervalMinutes,
      idleWindowMinutes: autoPolicy.idleWindowMinutes, dryRun: autoPolicy.dryRun,
      run: async ({ now, dryRun }) => {
        const eligible = managedMembers().filter(member => member.autoUpdateEligible).map(member => member.name)
        try {
          const plan = await makePlan({ names: eligible, now, autoOnly: true })
          const outcome = await runPlan(plan, { dryRun }) as { ok?: boolean; error?: { message?: string } }
          return { ok: outcome.ok === true, plan, error: outcome.error?.message }
        } catch (error) { return { ok: false, error: (error as Error).message } }
      },
    })
    scheduler = current
    await current.start()
  }

  const autoUpdateAction = async (args: { policy?: Record<string, unknown> }): Promise<unknown> => {
    let facts: ProfileFacts | undefined
    try { facts = await resolveProfile() } catch { /* view can still show in-memory policy */ }
    if (args.policy === undefined) {
      const state: AutoUpdateState = facts === undefined ? await loadAutoUpdateState(config.profileDir || '.') : await loadAutoUpdateState(facts.dir)
      const snapshots = facts === undefined ? [] : (await listSnapshots(facts.dir)).slice(-5).reverse().map(snapshot => ({ id: snapshot.id, createdAt: snapshot.createdAt }))
      return { ok: true, policy: { ...autoPolicy }, state, snapshots }
    }
    const checked = validateAutoPolicy(args.policy, autoPolicy)
    if (!checked.ok) return { ok: false, refused: checked.message }
    autoPolicy = checked.policy
    if (facts !== undefined) {
      await savePersistedPolicy(facts.dir)
      await setupScheduler(facts)
    }
    return { ok: true, policy: { ...autoPolicy }, schedulerActive: scheduler !== undefined }
  }

  const initialize = async (): Promise<void> => {
    try {
      const facts = await resolveProfile()
      await loadPersistedOverrides(facts.dir)
      await loadPersistedPolicy(facts.dir)
      if (facts.packageManager !== undefined) await recoverQuarantined(transactionDeps(facts)).catch(() => [])
      await setupScheduler(facts)
    } catch { /* lazy profile discovery happens on first tool call */ }
  }
  void initialize()

  // Settings card routes. Optional web server: absent means the card shows unavailable.
  ctx.inject(['webServer'], (scope) => {
    const server = scope.get('webServer') as WebServerLike | undefined
    if (server === undefined || typeof server.register !== 'function') return
    const disposers = registerSuiteRoutes(server, {
      status, repair, repairEnabled: () => config.exposeRepairTool,
      extraStatus: async () => ({
        autoUpdate: await autoUpdateAction({}),
        overrides: { perMemberChannel: { ...overrides.perMemberChannel }, perMemberPin: { ...overrides.perMemberPin } },
        rollbackEnabled: config.exposeRollbackTool,
      }),
      autoUpdate: async (policy) => (await autoUpdateAction({ policy })) as Record<string, unknown>,
      setOverrides: async (input) => (await overridesAction(input)) as Record<string, unknown>,
      rollback: (snapshotId) => rollbackAction({ snapshotId }),
      rollbackEnabled: () => config.exposeRollbackTool,
    })
    ctx.effect(() => () => { for (const dispose of disposers) dispose() }, 'superagent: suite routes')
  })

  // Tools service optional: absent composition registers nothing.
  ctx.inject(['tools'], (scope) => {
    const service = scope.get('tools') as { register?: (definition: unknown) => unknown } | undefined
    if (service === undefined || typeof service.register !== 'function') return
    const definitions = createSuiteTools({
      status, repair, repairEnabled: () => config.exposeRepairTool,
      plan: planAction, planEnabled: () => config.exposePlanTool,
      apply: applyAction, applyEnabled: () => config.exposeApplyTool,
      downgrade: downgradeAction, downgradeEnabled: () => config.exposeDowngradeTool,
      rollback: rollbackAction, rollbackEnabled: () => config.exposeRollbackTool,
      autoUpdate: autoUpdateAction, autoUpdateEnabled: () => config.exposeAutoUpdateTool,
    })
    const gate: Record<string, boolean> = {
      sa_suite_status: config.exposeStatusTool, sa_suite_repair: config.exposeRepairTool,
      sa_suite_plan: config.exposePlanTool, sa_suite_apply: config.exposeApplyTool,
      sa_suite_downgrade: config.exposeDowngradeTool, sa_suite_rollback: config.exposeRollbackTool,
      sa_suite_auto_update: config.exposeAutoUpdateTool,
    }
    for (const definition of definitions) if (gate[definition.name] === true) service.register(definition)
  })
}
