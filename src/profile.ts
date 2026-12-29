/**
 * Profile facts: which directory the running host boots from, which bundles it declared,
 * and which member versions are actually on disk.
 *
 * Everything here reads files. There is deliberately no import of `@deepseek-ai/dsh-app-boot`:
 * a plugin that pulls the launcher into its own module graph pins itself to one host build,
 * and the launcher's profile readers are thinner than the three functions needed here.
 * The live boot list arrives as plain data through `ctx.profileContext`, which is the one
 * host fact this module trusts.
 */
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Structural view of `ctx.profileContext`; only the fields the suite reads. */
export interface ProfileContextFacts {
  readonly name: string
  readonly dir: string
  readonly home?: string
  readonly startedBundles?: readonly string[]
  readonly packageManager?: { readonly command: string; readonly args: readonly string[]; readonly env?: Record<string, string> }
}

/** Resolved profile for the suite, with the boot-time bundle list. */
export interface ProfileFacts {
  readonly name: string
  readonly dir: string
  readonly startedBundles: readonly string[]
  /** Package-manager invocation supplied by the launcher, when this host provides one. */
  readonly packageManager?: { readonly command: string; readonly args: readonly string[]; readonly env?: Record<string, string> }
}

/** The profile's `package.json` fields this module cares about. */
export interface ProfileManifest {
  readonly bundles: readonly string[]
  /** Raw parsed manifest, so a caller can preserve unrelated fields when writing back. */
  readonly raw: Record<string, unknown>
}

const PROFILES_DIRNAME = 'profiles'

/**
 * Read `ctx.profileContext` without importing the host module that declares it.
 *
 * @param ctx - the plugin context, typed loosely on purpose.
 * @returns the profile facts, or undefined when this process was not launched by a profile
 *   (tests, a bare `node` script), in which case discovery falls back to `DSH_HOME`.
 */
export function profileFromContext(ctx: unknown): ProfileFacts | undefined {
  if (typeof ctx !== 'object' || ctx === null) return undefined
  const raw = (ctx as { profileContext?: Partial<ProfileContextFacts> }).profileContext
  if (raw === undefined || typeof raw !== 'object') return undefined
  const dir = typeof raw.dir === 'string' ? raw.dir : undefined
  if (dir === undefined || dir === '') return undefined
  return {
    name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : 'profile',
    dir,
    startedBundles: Array.isArray(raw.startedBundles) ? raw.startedBundles.filter((item): item is string => typeof item === 'string') : [],
    packageManager: raw.packageManager,
  }
}

/**
 * Discover the profile directory when no context is available.
 *
 * Precedence: explicit config path, then `DSH_HOME/profiles/<DSH_PROFILE>`, then the only
 * profile under `DSH_HOME/profiles` that declares bundles. The last step refuses to guess
 * between several candidates: picking the wrong profile would report health for a profile
 * the user is not running.
 *
 * @param options - explicit directory and the process environment.
 * @returns the profile, or undefined with a reason.
 */
export async function discoverProfile(options: {
  profileDir?: string
  env?: Record<string, string | undefined>
}): Promise<{ profile?: ProfileFacts; reason?: string }> {
  const env = options.env ?? process.env
  if (options.profileDir !== undefined && options.profileDir !== '') {
    return { profile: { name: 'explicit', dir: options.profileDir, startedBundles: [] } } }

  const home = env['DSH_HOME']
  if (home === undefined || home === '') return { reason: 'DSH_HOME is not set and no profileDir is configured' }
  const root = join(home, PROFILES_DIRNAME)
  const selected = env['DSH_PROFILE']
  if (selected !== undefined && selected !== '') {
    return { profile: { name: selected, dir: join(root, selected), startedBundles: [] } }
  }

  let candidates: string[]
  try {
    candidates = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch (error) {
    return { reason: `cannot list ${root}: ${(error as Error).message}` }
  }
  const withBundles: string[] = []
  for (const candidate of candidates) {
    const manifest = await readProfileManifest(join(root, candidate))
    if (manifest !== undefined && manifest.bundles.length > 0) withBundles.push(candidate)
  }
  if (withBundles.length === 1) {
    const only = withBundles[0] as string
    return { profile: { name: only, dir: join(root, only), startedBundles: [] } }
  }
  if (withBundles.length === 0) return { reason: `no profile under ${root} declares dsh.profile.bundles` }
  return { reason: `several profiles declare bundles (${withBundles.join(', ')}); set profileDir or DSH_PROFILE` }
}

/**
 * Read the profile manifest.
 *
 * @param dir - profile directory.
 * @returns the bundle list, or undefined when the manifest is absent or malformed.
 */
export async function readProfileManifest(dir: string): Promise<ProfileManifest | undefined> {
  let text: string
  try {
    text = await readFile(join(dir, 'package.json'), 'utf8')
  } catch {
    return undefined
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const dsh = record['dsh']
  const profile = typeof dsh === 'object' && dsh !== null ? (dsh as Record<string, unknown>)['profile'] : undefined
  const bundles = typeof profile === 'object' && profile !== null ? (profile as Record<string, unknown>)['bundles'] : undefined
  return {
    bundles: Array.isArray(bundles) ? bundles.filter((item): item is string => typeof item === 'string') : [],
    raw: record,
  }
}

/**
 * Read one member's installed version from the profile's `node_modules`.
 *
 * @param profileDir - profile directory.
 * @param packageName - npm package name (scoped names map to a nested directory).
 * @returns the probe; `note` explains a missing or unreadable manifest.
 */
export async function readInstalledVersion(profileDir: string, packageName: string): Promise<{ installed: boolean; version?: string; note?: string }> {
  const dir = join(profileDir, 'node_modules', ...packageName.split('/'))
  try {
    await stat(dir)
  } catch {
    return { installed: false, note: 'not installed in this profile' }
  }
  try {
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { version?: unknown }
    if (typeof manifest.version === 'string' && manifest.version !== '') return { installed: true, version: manifest.version }
    return { installed: true, note: 'installed package declares no version' }
  } catch (error) {
    return { installed: true, note: `unreadable manifest: ${(error as Error).message}` }
  }
}

/**
 * Add member names to the profile's bundle list, preserving everything else in the manifest.
 *
 * This is the surface the launcher actually reads (`<profile>/package.json → dsh.profile.bundles`),
 * and it de-duplicates by construction, which is what makes the repair path safe to run twice.
 *
 * @param dir - profile directory.
 * @param add - member names to enable.
 * @returns the newly added names (empty when every member was already enabled) and the
 *   resulting bundle list.
 */
export async function enableBundles(dir: string, add: readonly string[]): Promise<{ added: readonly string[]; bundles: readonly string[] } | undefined> {
  const manifest = await readProfileManifest(dir)
  if (manifest === undefined) return undefined
  const added = add.filter(name => !manifest.bundles.includes(name))
  if (added.length === 0) return { added, bundles: manifest.bundles }
  const nextBundles = [...manifest.bundles, ...added]
  const raw = manifest.raw
  const dsh = typeof raw['dsh'] === 'object' && raw['dsh'] !== null ? (raw['dsh'] as Record<string, unknown>) : {}
  const profile = typeof dsh['profile'] === 'object' && dsh['profile'] !== null ? (dsh['profile'] as Record<string, unknown>) : {}
  const nextRaw = { ...raw, dsh: { ...dsh, profile: { ...profile, bundles: nextBundles } } }
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(nextRaw, null, 2)}\n`, 'utf8')
  return { added, bundles: nextBundles }
}

/**
 * Replace the persisted bundle list exactly (used by snapshot rollback). Returns true when
 * the manifest changed. Unrelated profile fields are preserved.
 */
export async function setBundles(dir: string, bundles: readonly string[]): Promise<boolean> {
  const manifest = await readProfileManifest(dir)
  if (manifest === undefined) return false
  const unique = [...new Set(bundles)]
  if (unique.length === manifest.bundles.length && unique.every((name, index) => manifest.bundles[index] === name)) return false
  const raw = manifest.raw
  const dsh = typeof raw['dsh'] === 'object' && raw['dsh'] !== null ? (raw['dsh'] as Record<string, unknown>) : {}
  const profile = typeof dsh['profile'] === 'object' && dsh['profile'] !== null ? (dsh['profile'] as Record<string, unknown>) : {}
  const nextRaw = { ...raw, dsh: { ...dsh, profile: { ...profile, bundles: unique } } }
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(nextRaw, null, 2)}\n`, 'utf8')
  return true
}
