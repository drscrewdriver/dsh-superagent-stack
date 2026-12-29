/**
 * Minimal SemVer comparison, only as much as the suite needs: "is the installed member
 * older than the registry's latest".
 *
 * Why not a dependency: the comparison is 30 lines of arithmetic, and every published
 * semver package pulls a parser plus range machinery the suite never calls. DSH member
 * versions are plain `x.y.z` with an optional `-rc.N`/beta suffix, which is exactly the
 * subset implemented here. Anything unparseable is treated as "unknown", never as "newer"
 * — a false "up to date" is the one answer this module must not produce.
 */

interface ParsedVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  /** Pre-release identifiers; an empty tuple means a release version, which sorts higher. */
  readonly pre: readonly string[]
}

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** Parse a version string, or return undefined when it is not a plain SemVer triple. */
export function parseVersion(value: string | undefined): ParsedVersion | undefined {
  if (value === undefined) return undefined
  const match = VERSION_PATTERN.exec(value.trim())
  if (match === null) return undefined
  const pre = match[4] === undefined ? [] : match[4].split('.')
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre }
}

function comparePre(left: readonly string[], right: readonly string[]): number {
  // A release outranks any pre-release with the same numeric triple (SemVer 11.3).
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0) return 1
  if (right.length === 0) return -1
  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left[index] as string
    const b = right[index] as string
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) {
      const delta = Number(a) - Number(b)
      if (delta !== 0) return delta < 0 ? -1 : 1
      continue
    }
    // Numeric identifiers always sort below alphanumeric ones.
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    if (a !== b) return a < b ? -1 : 1
  }
  // Shorter set of identifiers sorts lower when all shared ones match (1.0.0-rc < 1.0.0-rc.1).
  if (left.length === right.length) return 0
  return left.length < right.length ? -1 : 1
}

/**
 * Compare two versions.
 *
 * @param left - first version.
 * @param right - second version.
 * @returns -1, 0 or 1; undefined when either side is not parseable, so callers must decide
 *   what "unknown" means instead of inheriting a made-up order.
 */
export function compareVersions(left: string | undefined, right: string | undefined): number | undefined {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === undefined || b === undefined) return undefined
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  return comparePre(a.pre, b.pre)
}

/** True only when both sides parse and `installed` is strictly older than `latest`. */
export function isOutdated(installed: string | undefined, latest: string | undefined): boolean {
  return compareVersions(installed, latest) === -1
}
