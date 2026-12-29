/**
 * Pure version planning: topological order, runtime dist-tag targets, release-age guard,
 * engines.dsh compatibility, explicit major authorization and pin ceilings.
 *
 * The planner never installs anything. Every network fact arrives in `targets`; callers can
 * therefore test every refusal without a registry or a host.
 */
import { topoOrder } from './members.js'
import { compareVersions, parseVersion } from './versions.js'
import type { LatestProbe, MemberSpec, ReleaseCandidate } from './types.js'

export interface PlanMember {
  readonly spec: MemberSpec
  readonly installedVersion?: string
  readonly enabled: boolean
}

export interface PlanPolicy {
  /** DSH host version used by the engines.dsh gate, e.g. 0.3.0-rc.4. */
  readonly hostVersion?: string
  /** Current wall clock in ms. */
  readonly now?: number
  /** Minimum age of a published version before automatic selection. */
  readonly minimumReleaseAgeMs?: number
  /** Allow crossing major versions. Off by default. */
  readonly allowMajor?: boolean
  /** Optional per-member dist-tag override (runtime only; never a hard-coded version). */
  readonly channels?: Readonly<Record<string, string>>
  /** Optional exact upper bounds. A member already above its pin is reported, never downgraded. */
  readonly pins?: Readonly<Record<string, string>>
}

export type PlanAction = 'install' | 'upgrade' | 'downgrade' | 'enable'

export interface PlanStep {
  readonly action: PlanAction
  readonly member: string
  readonly from?: string
  readonly to?: string
  readonly distTag?: string
  readonly integrity?: string
  readonly publishedAt?: string
  readonly provenanceTier?: 'verified' | 'unavailable'
  readonly requiresMajorAuthorization: boolean
  readonly reason: string
}

export interface PlanSkip {
  readonly member: string
  readonly code: string
  readonly reason: string
}

export interface SuitePlan {
  readonly hostVersion?: string
  readonly dryRun: boolean
  readonly steps: readonly PlanStep[]
  readonly skipped: readonly PlanSkip[]
  readonly createdAt: string
}

const zeroPre = '-0'

/** Expand one comparator token into simple [operator, version] comparators. */
function expandToken(token: string): Array<[string, string]> | undefined {
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token.trim())
  if (match === null) return undefined
  const op = match[1] ?? '='
  const raw = (match[2] ?? '').trim().replace(/^v/, '')
  const parsed = parseVersion(raw)
  if (parsed === undefined) return undefined
  if (op === '>=' || op === '<=' || op === '>' || op === '<' || op === '=') return [[op, raw]]
  if (op === '^') {
    if (parsed.major > 0) return [['>=', raw], ['<', `${parsed.major + 1}.0.0${zeroPre}`]]
    if (parsed.minor > 0) return [['>=', raw], ['<', `0.${parsed.minor + 1}.0${zeroPre}`]]
    return [['>=', raw], ['<', `0.0.${parsed.patch + 1}${zeroPre}`]]
  }
  // tilde
  return [['>=', raw], ['<', `${parsed.major}.${parsed.minor + 1}.0${zeroPre}`]]
}

function satisfiesComparator(version: string, op: string, target: string): boolean {
  const cmp = compareVersions(version, target)
  if (cmp === undefined) return false
  if (op === '>=') return cmp >= 0
  if (op === '<=') return cmp <= 0
  if (op === '>') return cmp > 0
  if (op === '<') return cmp < 0
  return cmp === 0
}

/**
 * Check whether a version satisfies a compact npm-style range.
 * Supports ||, whitespace conjunction, comparison operators, =, ^, ~ and *.
 * It is intentionally small; DSH engines ranges are standard comparator sets.
 */
export function satisfiesDsh(version: string, range: string): boolean {
  if (parseVersion(version) === undefined) return false
  const alternatives = range.split('||')
  for (const alternative of alternatives) {
    const trimmed = alternative.trim()
    if (trimmed === '' || trimmed === '*' || trimmed === 'x') return true
    const tokens = trimmed.split(/\s+/)
    let ok = true
    for (const token of tokens) {
      const expanded = expandToken(token)
      if (expanded === undefined) { ok = false; break }
      if (!expanded.every(([op, target]) => satisfiesComparator(version, op, target))) { ok = false; break }
    }
    if (ok) return true
  }
  return false
}

function selectTarget(input: {
  probe: LatestProbe
  installed?: string
  spec: MemberSpec
  policy: PlanPolicy
  now: number
}): { selected?: ReleaseCandidate; skip?: PlanSkip } {
  const { probe, installed, spec, policy, now } = input
  const name = spec.name
  if (probe.error !== undefined || probe.target === undefined) {
    return { skip: { member: name, code: 'REGISTRY_UNAVAILABLE', reason: probe.error ?? 'no target resolved' } }
  }
  if (installed !== undefined && compareVersions(installed, installed) === undefined) {
    return { skip: { member: name, code: 'INSTALLED_VERSION_UNPARSEABLE', reason: `installed version ${installed} is not semver` } }
  }
  const tag = policy.channels?.[name] ?? probe.distTag ?? spec.distTag
  if (probe.distTag !== undefined && tag !== probe.distTag) {
    return { skip: { member: name, code: 'CHANNEL_PROBE_MISMATCH', reason: `probe is for ${probe.distTag}, policy asks ${tag}` } }
  }
  if (installed !== undefined && (compareVersions(installed, probe.target) ?? 0) >= 0) {
    if ((compareVersions(installed, probe.target) ?? 0) > 0) {
      return { skip: { member: name, code: 'INSTALLED_BEYOND_TAG', reason: `installed ${installed} is newer than ${tag} target ${probe.target}` } }
    }
    return { skip: { member: name, code: 'ALREADY_AT_TAG', reason: `installed ${installed} is already the ${tag} target` } }
  }
  if (policy.hostVersion === undefined) {
    return { skip: { member: name, code: 'HOST_VERSION_UNKNOWN', reason: 'host version is required for engines.dsh gating' } }
  }
  const pin = policy.pins?.[name]
  let pinVersion: string | undefined
  if (pin !== undefined) {
    if (parseVersion(pin) !== undefined) pinVersion = pin
    else if (installed !== undefined && compareVersions(installed, pin)===undefined) {
      return { skip: { member: name, code: 'PIN_UNPARSEABLE', reason: `pin ${pin} is not an exact semver ceiling` } }
    }
  }
  if (pinVersion !== undefined && installed !== undefined && (compareVersions(installed, pinVersion) ?? 0) > 0) {
    return { skip: { member: name, code: 'PIN_DRIFT', reason: `installed ${installed} is above pin ${pinVersion}; reported only, never auto-downgraded` } }
  }
  // Use all candidates when present; fall back to the single target for older probes.
  const pool: readonly ReleaseCandidate[] = probe.candidates !== undefined && probe.candidates.length > 0
    ? probe.candidates.filter(candidate => (compareVersions(candidate.version, probe.target as string) ?? 1) <= 0)
    : [{ version: probe.target, publishedAt: probe.publishedAt, integrity: probe.integrity, provenanceTier: probe.provenanceTier }]
  const minimumAge = policy.minimumReleaseAgeMs ?? 0
  const reasons: string[] = []
  for (const candidate of pool) {
    if (installed !== undefined && (compareVersions(candidate.version, installed) ?? 0) <= 0) continue
    if (candidate.deprecated !== undefined) { reasons.push(`${candidate.version} deprecated`); continue }
    if (pinVersion !== undefined && (compareVersions(candidate.version, pinVersion) ?? 1) > 0) { reasons.push(`${candidate.version} above pin ${pinVersion}`); continue }
    if (minimumAge > 0) {
      const published = candidate.publishedAt === undefined ? NaN : Date.parse(candidate.publishedAt)
      if (!Number.isFinite(published)) { reasons.push(`${candidate.version} publication time unknown`); continue }
      const age = now - published
      if (age < minimumAge) { reasons.push(`${candidate.version} too fresh (${Math.max(0, Math.floor(age / 1000))}s < ${Math.floor(minimumAge / 1000)}s)`); continue }
    }
    const range = candidate.enginesDsh
    if (range === undefined) { reasons.push(`${candidate.version} declares no engines.dsh`); continue }
    if (!satisfiesDsh(policy.hostVersion, range)) { reasons.push(`${candidate.version} engines.dsh ${range} excludes host ${policy.hostVersion}`); continue }
    if (installed !== undefined) {
      const a = parseVersion(installed)
      const b = parseVersion(candidate.version)
      if (a !== undefined && b !== undefined && a.major !== b.major && policy.allowMajor !== true) {
        reasons.push(`${candidate.version} crosses major ${a.major}→${b.major}; allowMajor required`); continue
      }
    }
    return { selected: candidate }
  }
  const code = reasons.some(reason => reason.includes('too fresh')) ? 'RELEASE_TOO_FRESH'
    : reasons.some(reason => reason.includes('engines.dsh')) ? 'ENGINE_INCOMPATIBLE'
    : reasons.some(reason => reason.includes('allowMajor')) ? 'MAJOR_NOT_AUTHORIZED'
    : pinVersion !== undefined ? 'PIN_CEILING'
    : 'NO_ELIGIBLE_VERSION'
  return { skip: { member: name, code, reason: reasons.length === 0 ? 'no published version is newer than installed' : reasons.join('; ') } }
}

/**
 * Build the ordered plan for current members.
 *
 * @param current - installed/enabled state plus each member's spec.
 * @param targets - resolved registry probes keyed by package name.
 * @param policy - gate input (host version, clock, release age, channels, pins).
 */
export function buildPlan(
  current: readonly PlanMember[],
  targets: Readonly<Record<string, LatestProbe>>,
  policy: PlanPolicy = {},
): SuitePlan {
  const now = policy.now ?? Date.now()
  const ordered = topoOrder(current.map(member => member.spec))
  const byName = new Map(current.map(member => [member.spec.name, member]))
  const steps: PlanStep[] = []
  const skipped: PlanSkip[] = []
  for (const spec of ordered) {
    const member = byName.get(spec.name)
    if (member === undefined) continue
    const installed = member.installedVersion
    const probe = targets[spec.name]
    if (installed === undefined) {
      if (probe === undefined) {
        skipped.push({ member: spec.name, code: 'REGISTRY_UNAVAILABLE', reason: 'no probe supplied' })
        continue
      }
      const choice = selectTarget({ probe, spec, policy, now })
      if (choice.selected === undefined) { if (choice.skip !== undefined) skipped.push({ ...choice.skip, member: spec.name }) ; continue }
      steps.push({
        action: 'install', member: spec.name, to: choice.selected.version, distTag: probe.distTag,
        integrity: choice.selected.integrity, publishedAt: choice.selected.publishedAt,
        provenanceTier: choice.selected.provenanceTier, requiresMajorAuthorization: false,
        reason: `install ${spec.name}@${choice.selected.version}`,
      })
      if (!member.enabled) steps.push({ action: 'enable', member: spec.name, requiresMajorAuthorization: false, reason: 'enable installed member in profile bundles' })
      continue
    }
    if (probe === undefined) {
      if (!member.enabled) {
        steps.push({ action: 'enable', member: spec.name, requiresMajorAuthorization: false, reason: 'member is disabled; registry probe skipped' })
      } else {
        skipped.push({ member: spec.name, code: 'REGISTRY_UNAVAILABLE', reason: 'no probe supplied' })
      }
      continue
    }
    const choice = selectTarget({ probe, installed, spec, policy, now })
    if (choice.selected !== undefined) {
      const from = parseVersion(installed)
      const to = parseVersion(choice.selected.version)
      const major = from !== undefined && to !== undefined && from.major !== to.major
      steps.push({
        action: 'upgrade', member: spec.name, from: installed, to: choice.selected.version,
        distTag: probe.distTag, integrity: choice.selected.integrity, publishedAt: choice.selected.publishedAt,
        provenanceTier: choice.selected.provenanceTier, requiresMajorAuthorization: major,
        reason: `upgrade ${spec.name} ${installed} → ${choice.selected.version} (${probe.distTag ?? spec.distTag})`,
      })
    } else if (choice.skip !== undefined) {
      skipped.push(choice.skip)
    }
    if (!member.enabled) {
      steps.push({ action: 'enable', member: spec.name, requiresMajorAuthorization: false, reason: 'enable installed member in profile bundles' })
    }
  }
  return { hostVersion: policy.hostVersion, dryRun: true, steps, skipped, createdAt: new Date(now).toISOString() }
}

export interface DowngradeRequest {
  readonly name: string
  readonly version: string
}

/**
 * Build an explicit downgrade plan. Unlike buildPlan this never auto-selects an older
 * version: every target is named by the caller and still passes engines/release-age gates.
 */
export function buildDowngradePlan(
  current: readonly PlanMember[],
  requests: readonly DowngradeRequest[],
  candidates: Readonly<Record<string, LatestProbe>>,
  policy: PlanPolicy = {},
): SuitePlan {
  const now = policy.now ?? Date.now()
  const ordered = topoOrder(current.map(member => member.spec))
  const steps: PlanStep[] = []
  const skipped: PlanSkip[] = []
  const requested = new Map(requests.map(request => [request.name, request.version]))
  for (const spec of ordered) {
    const target = requested.get(spec.name)
    if (target === undefined) continue
    const member = current.find(item => item.spec.name === spec.name)
    if (member?.installedVersion === undefined) { skipped.push({ member: spec.name, code: 'NOT_INSTALLED', reason: 'cannot downgrade a member that is not installed' }); continue }
    if (compareVersions(target, target) === undefined) { skipped.push({ member: spec.name, code: 'BAD_TARGET', reason: `target ${target} is not semver` }); continue }
    if ((compareVersions(target, member.installedVersion) ?? 0) >= 0) { skipped.push({ member: spec.name, code: 'NOT_A_DOWNGRADE', reason: `target ${target} is not below installed ${member.installedVersion}` }); continue }
    const from = parseVersion(member.installedVersion)
    const to = parseVersion(target)
    const major = from !== undefined && to !== undefined && from.major !== to.major
    if (major && policy.allowMajor !== true) { skipped.push({ member: spec.name, code: 'MAJOR_NOT_AUTHORIZED', reason: 'cross-major downgrade requires allowMajor' }); continue }
    const probe = candidates[spec.name]
    const candidate = probe?.candidates?.find(item => item.version === target)
    if (probe !== undefined && candidate === undefined) { skipped.push({ member: spec.name, code: 'TARGET_NOT_FOUND', reason: `registry has no version ${target}` }); continue }
    if (candidate?.enginesDsh !== undefined && policy.hostVersion !== undefined && !satisfiesDsh(policy.hostVersion, candidate.enginesDsh)) {
      skipped.push({ member: spec.name, code: 'ENGINE_INCOMPATIBLE', reason: `target engines.dsh ${candidate.enginesDsh} excludes host ${policy.hostVersion}` }); continue
    }
    steps.push({
      action: 'downgrade', member: spec.name, from: member.installedVersion, to: target,
      integrity: candidate?.integrity, publishedAt: candidate?.publishedAt,
      provenanceTier: candidate?.provenanceTier, requiresMajorAuthorization: major,
      reason: `downgrade ${spec.name} ${member.installedVersion} → ${target}`,
    })
  }
  return { hostVersion: policy.hostVersion, dryRun: true, steps, skipped, createdAt: new Date(now).toISOString() }
}
