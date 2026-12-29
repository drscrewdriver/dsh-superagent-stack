/**
 * The health check itself: pure composition of three probes into one report.
 *
 * No filesystem or network call lives here — every external read is a dependency — which is
 * what makes the tier rules unit-testable without a profile, a registry or a host.
 */
import { isOutdated } from './versions.js'
import type { LatestProbe, MemberHealth, MemberSpec, SuiteReport, SuiteSummary, Tier } from './types.js'

/** External readers the check needs. Injection keeps this module host-free and testable. */
export interface SuiteProbeSet {
  readonly profileName: string
  readonly profileDir: string
  /** Bundle list the running process booted with (`ctx.profileContext.startedBundles`). */
  readonly startedBundles: readonly string[]
  /** Bundle list persisted in the profile manifest. */
  readEnabled: () => Promise<readonly string[]>
  /** Installed version from the profile's node_modules. */
  readInstalled: (packageName: string) => Promise<{ installed: boolean; version?: string; note?: string }>
  /** Latest published version. */
  latest: (packageName: string) => Promise<LatestProbe>
  /** Clock for the report timestamp; injected so tests are deterministic. */
  now?: () => Date
}

/**
 * Classify one member.
 *
 * The ordering matters: "not installed" outranks "not enabled", because installing is the
 * precondition for enabling. An enabled-but-inactive member is a `warn` (persisted intent,
 * restart pending) rather than a `fail`: the configuration is right, the process is stale.
 */
export function classifyMember(input: {
  spec: MemberSpec
  installed: { installed: boolean; version?: string; note?: string }
  enabled: boolean
  activated: boolean
  latest: LatestProbe
}): MemberHealth {
  const { spec, installed, enabled, activated, latest } = input
  const notes: string[] = []
  let tier: Tier
  let action = ''

  if (!installed.installed) {
    tier = 'fail'
    notes.push(installed.note ?? 'not installed in this profile')
    action = `install ${spec.name}`
  } else if (!enabled) {
    tier = 'warn'
    notes.push('installed but not enabled in the profile bundle list')
    action = `enable ${spec.name}`
  } else if (!activated) {
    tier = 'warn'
    notes.push('enabled in the profile but not active in this process — restart the host')
    action = 'restart the host'
  } else if (latest.error !== undefined) {
    // Installation and activation are healthy; only the version comparison is unknown.
    // Reporting `warn` here would turn a flaky network into a permanent red row, so the
    // tier stays `ok` and the unknown is stated in the note instead.
    tier = 'ok'
    notes.push(`version comparison skipped: ${latest.error}`)
  } else if (isOutdated(installed.version, latest.latest)) {
    tier = 'warn'
    notes.push(`update available: ${installed.version ?? '?'} → ${latest.latest ?? '?'}`)
    action = `update ${spec.name}`
  } else if (latest.latest === undefined) {
    tier = 'ok'
    notes.push('installed version is not comparable with the registry answer')
  } else {
    tier = 'ok'
  }

  return {
    name: spec.name,
    role: spec.role,
    pin: spec.pin,
    installed: installed.installed,
    installedVersion: installed.version,
    enabled,
    activated,
    latest: latest.latest,
    tier,
    notes,
    action,
  }
}

/** Counters for the card header. */
export function summarize(members: readonly MemberHealth[]): SuiteSummary {
  const count = (tier: Tier): number => members.filter(member => member.tier === tier).length
  const ok = count('ok')
  const warn = count('warn')
  const fail = count('fail')
  const skipped = count('skipped')
  const total = members.length
  // "N/total 就绪" counts clean rows only; a warning is still an action item, so it must not
  // be folded into readiness the user reads as "done".
  const readyText = `${ok}/${total}`
  return { total, ok, warn, fail, skipped, readyText }
}

/**
 * Run the whole check.
 *
 * @param specs - membership in display order.
 * @param probes - injected readers.
 * @returns a report whose member order matches `specs`.
 */
export async function checkSuite(specs: readonly MemberSpec[], probes: SuiteProbeSet): Promise<SuiteReport> {
  const enabled = await probes.readEnabled()
  const members = await Promise.all(specs.map(async (spec): Promise<MemberHealth> => {
    const [installed, latest] = await Promise.all([
      probes.readInstalled(spec.name),
      probes.latest(spec.name),
    ])
    return classifyMember({
      spec,
      installed,
      enabled: enabled.includes(spec.name),
      activated: probes.startedBundles.includes(spec.name),
      latest,
    })
  }))
  return {
    profileName: probes.profileName,
    profileDir: probes.profileDir,
    checkedAt: (probes.now?.() ?? new Date()).toISOString(),
    members,
    summary: summarize(members),
  }
}
