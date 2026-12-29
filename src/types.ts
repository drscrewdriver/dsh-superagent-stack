/**
 * Shared shapes for the suite manager. Domain types only: no host imports, so every
 * module here (and every test) runs under plain Node with no profile mounted.
 */

/** Four-value health tier used by every surface (tool output, settings card, log line). */
export type Tier = 'ok' | 'warn' | 'fail' | 'skipped'

/** Dist-tag channels the resolver may ask for. Unknown tags are simply not found. */
export type DistTag = string

/** One declared suite member: the npm package name is the identity, everything else is display. */
export interface MemberSpec {
  /** npm package name, exactly as it appears in the profile's dependency list and bundle list. */
  readonly name: string
  /** Bounded dependency range kept at the baseline; it is a ceiling, not a forced target. */
  readonly pin: string
  /** One-line role inside the suite. Shown in the table so a red row explains itself. */
  readonly role: string
  /** Default npm dist-tag resolved at runtime (never a baked target version). */
  readonly distTag: DistTag
  /** Where the member is developed, for diagnostics and the settings card. */
  readonly repoUrl: string
  /** Members that must be installed before this one (topological ordering). */
  readonly dependsOn: readonly string[]
  /** Lowest DSH version accepted by this member, used for preflight diagnostics. */
  readonly enginesFloor: string
  /** Whether opt-in automatic updates may touch this member. */
  readonly autoUpdateEligible: boolean
}

/** Installed-version probe result; `version` is absent when the package is not in the profile. */
export interface InstalledProbe {
  readonly installed: boolean
  readonly version?: string
  /** Why the probe could not read a version (missing manifest, unreadable JSON, ...). */
  readonly note?: string
}

/** Registry candidate published metadata. */
export interface ReleaseCandidate {
  readonly version: string
  readonly publishedAt?: string
  readonly integrity?: string
  readonly shasum?: string
  readonly enginesDsh?: string
  /** `verified` when registry provenance metadata was present, `unavailable` otherwise. */
  readonly provenanceTier?: 'verified' | 'unavailable'
  readonly deprecated?: string
}

/** One resolver answer for a member. `latest` is kept as the compatibility face. */
export interface LatestProbe {
  readonly latest?: string
  readonly error?: string
  readonly target?: string
  readonly distTag?: string
  readonly publishedAt?: string
  readonly integrity?: string
  readonly provenanceTier?: 'verified' | 'unavailable'
  /** All published versions, newest first, for the release-age guard and downgrades. */
  readonly candidates?: readonly ReleaseCandidate[]
}

/** Per-member health row. */
export interface MemberHealth {
  readonly name: string
  readonly role: string
  readonly pin: string
  /** Package directory exists in the profile's node_modules. */
  readonly installed: boolean
  readonly installedVersion?: string
  /** Listed in the profile's `dsh.profile.bundles` (persisted intent). */
  readonly enabled: boolean
  /** Part of the bundle list this process actually booted with (live truth). */
  readonly activated: boolean
  readonly latest?: string
  readonly tier: Tier
  /** Human-readable reasons, in the order they were established. Empty for a clean `ok` row. */
  readonly notes: readonly string[]
  /** What the repair path would do for this row, empty when nothing needs doing. */
  readonly action: string
}

/** Whole-suite report returned by `sa_suite_status` and consumed by the settings card. */
export interface SuiteReport {
  readonly profileName: string
  readonly profileDir: string
  readonly checkedAt: string
  readonly members: readonly MemberHealth[]
  readonly summary: SuiteSummary
}

/** Aggregate counters. `ready` counts `ok` rows only, so "4/4 就绪" cannot be faked by warnings. */
export interface SuiteSummary {
  readonly total: number
  readonly ok: number
  readonly warn: number
  readonly fail: number
  readonly skipped: number
  readonly readyText: string
}

/** One repair step's outcome. */
export interface RepairResult {
  readonly member: string
  /** Whether anything was attempted. A clean member returns `changed: false` with a reason. */
  readonly changed: boolean
  readonly ok: boolean
  readonly action: string
  readonly detail: string
}
