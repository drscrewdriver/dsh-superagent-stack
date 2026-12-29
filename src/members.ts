/**
 * The suite membership, baselines and dependency edges, pinned here and nowhere else.
 *
 * Pins are the published dependency ranges and only act as compatibility baselines/ceilings.
 * Update targets are resolved from npm dist-tags at runtime; a stale next/beta tag can never
 * make the updater silently go backwards (see the 2026-12-26 review in the plan).
 */
import type { MemberSpec } from './types.js'

/** Built-in membership, in display order (inbound → board → brief → progress). */
export const DEFAULT_MEMBERS: readonly MemberSpec[] = [
  {
    name: 'dsh-im-union', pin: '^0.6.65', role: 'inbound', distTag: 'latest',
    repoUrl: 'https://github.com/drscrewdriver/dsh-im-union', dependsOn: [],
    enginesFloor: '0.1.2-rc.1', autoUpdateEligible: true,
  },
  {
    name: 'dsh-union-taskboard', pin: '^0.16.4', role: 'board', distTag: 'latest',
    repoUrl: 'https://github.com/drscrewdriver/dsh-union-taskboard', dependsOn: ['dsh-progress-union'],
    enginesFloor: '0.2.0-0', autoUpdateEligible: true,
  },
  {
    name: 'dsh-brief-sidebar', pin: '^0.9.90', role: 'brief', distTag: 'latest',
    repoUrl: 'https://github.com/drscrewdriver/dsh-brief-sidebar', dependsOn: [],
    enginesFloor: '0.1.0-rc.2', autoUpdateEligible: true,
  },
  {
    name: 'dsh-progress-union', pin: '^0.26.53', role: 'progress', distTag: 'latest',
    repoUrl: 'https://github.com/drscrewdriver/dsh-progress-union', dependsOn: [],
    enginesFloor: '0.2.0-0', autoUpdateEligible: true,
  },
] as const

/**
 * The governance preset is a member in waiting, not a member.
 *
 * Its engines.dsh enumerates 0.2.1-rc.1 .. 0.2.1-rc.5 exactly, so a compatibility preflight
 * refuses it on a newer host. It stays addressable by name but is skipped unless enabled.
 */
export const GOVERNANCE_MEMBER: MemberSpec = {
  name: 'dsh-superagent-governance', pin: '^0.0.2', role: 'governance', distTag: 'latest',
  repoUrl: 'https://github.com/drscrewdriver/dsh-superagent-governance', dependsOn: [],
  enginesFloor: '0.2.1-rc.1', autoUpdateEligible: false,
}

/** Resolve the effective membership. */
export function resolveMembers(declared: readonly string[], includeGovernance: boolean): readonly MemberSpec[] {
  const base = [...DEFAULT_MEMBERS]
  if (includeGovernance && !base.some(member => member.name === GOVERNANCE_MEMBER.name)) base.push(GOVERNANCE_MEMBER)
  for (const name of declared) {
    if (base.some(member => member.name === name)) continue
    base.push({
      name, pin: 'latest', role: 'extra', distTag: 'latest',
      repoUrl: '', dependsOn: [], enginesFloor: '0.0.0-0', autoUpdateEligible: false,
    })
  }
  return base
}

/** Names only, for the repair API and for manifest cross-checks. */
export function memberNames(members: readonly MemberSpec[]): string[] {
  return members.map(member => member.name)
}

/** Find one member by npm package name. */
export function memberByName(members: readonly MemberSpec[], name: string): MemberSpec | undefined {
  return members.find(member => member.name === name)
}

/** Stable topological order for members, preserving display order among independent nodes. */
export function topoOrder(members: readonly MemberSpec[]): MemberSpec[] {
  const byName = new Map(members.map(member => [member.name, member]))
  const placed = new Set<string>()
  const visiting = new Set<string>()
  const result: MemberSpec[] = []
  const visit = (member: MemberSpec): void => {
    if (placed.has(member.name)) return
    if (visiting.has(member.name)) return
    visiting.add(member.name)
    for (const dep of member.dependsOn) {
      const target = byName.get(dep)
      if (target !== undefined) visit(target)
    }
    visiting.delete(member.name)
    placed.add(member.name)
    result.push(member)
  }
  for (const member of members) visit(member)
  return result
}
