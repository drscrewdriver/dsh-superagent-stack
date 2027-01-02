/**
 * Change-point snapshots: installed versions per suite member plus the profile bundle list.
 *
 * Snapshots live under `$DSH_HOME/dsh-superagent-stack/<profile>/snapshots`. Legacy state
 * under `<profile>/.dsh-superagent-stack` is migrated once on first access (read-only
 * fallback remains when migration cannot complete). Writing is tmp+rename; an interrupted write leaves the
 * previous snapshots intact and never exposes a half-written JSON file under the final name.
 */
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readInstalledVersion, readProfileManifest } from './profile.js'
import { resolveDshHome } from './home.js'

export interface SuiteSnapshot {
  readonly schema: 1
  readonly id: string
  readonly createdAt: string
  readonly members: Readonly<Record<string, string | undefined>>
  readonly bundles: readonly string[]
}

export interface CreateSnapshotOptions {
  profileDir: string
  /** Suite member package names to record. */
  members: readonly string[]
  now?: () => Date
  id?: string
}

const STORE_DIRNAME = '.dsh-superagent-stack'

/** Legacy per-profile state directory, kept for one-time migration and read-only fallback. */
export function legacyStateDir(profileDir: string): string {
  return join(profileDir, STORE_DIRNAME)
}

function migrateLegacyState(profileDir: string, target: string): void {
  if (existsSync(target)) return
  const legacy = legacyStateDir(profileDir)
  if (!existsSync(legacy)) return
  try {
    mkdirSync(dirname(target), { recursive: true })
    try {
      renameSync(legacy, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      const staging = `${target}.migrating-${process.pid}`
      rmSync(staging, { recursive: true, force: true })
      cpSync(legacy, staging, { recursive: true })
      renameSync(staging, target)
      rmSync(legacy, { recursive: true, force: true })
    }
    writeFileSync(join(target, '.migrated-from-legacy'), `${legacy}\n`, 'utf8')
  } catch {
    // Best effort: a failed move keeps the legacy tree readable and never blocks new writes.
  }
}

/**
 * State directory used by snapshots, transactions and logs for one profile.
 * Lives under `$DSH_HOME/dsh-superagent-stack/<profile basename>`; the legacy
 * in-profile directory is migrated atomically on first access.
 */
export function stateDir(profileDir: string): string {
  const dir = join(resolveDshHome(), 'dsh-superagent-stack', basename(profileDir))
  migrateLegacyState(profileDir, dir)
  return dir
}

export function snapshotsDir(profileDir: string): string {
  return join(stateDir(profileDir), 'snapshots')
}

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_')
}

/** Build a snapshot id from a sortable timestamp plus a short random suffix. */
export function newSnapshotId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:.]/g, '')
  return `${stamp}-${randomUUID().slice(0, 8)}`
}

/** Capture installed member versions and the persisted bundle list. */
export async function createSnapshot(options: CreateSnapshotOptions): Promise<SuiteSnapshot> {
  const now = options.now?.() ?? new Date()
  const id = options.id ?? newSnapshotId(now)
  const manifest = await readProfileManifest(options.profileDir)
  if (manifest === undefined) throw new Error('profile manifest is missing or unreadable')
  const members: Record<string, string | undefined> = {}
  for (const name of options.members) {
    const installed = await readInstalledVersion(options.profileDir, name)
    members[name] = installed.installed ? installed.version : undefined
  }
  return { schema: 1, id, createdAt: now.toISOString(), members, bundles: [...manifest.bundles] }
}

/** Atomically write one snapshot JSON, returning the final path. */
export async function writeSnapshot(profileDir: string, snapshot: SuiteSnapshot): Promise<string> {
  const dir = snapshotsDir(profileDir)
  await mkdir(dir, { recursive: true })
  const final = join(dir, `${safeId(snapshot.id)}.json`)
  const temp = `${final}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`
  await writeFile(temp, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  try {
    await rename(temp, final)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  return final
}

/** Read one snapshot by id. Returns undefined for missing or malformed files. */
function parseSnapshot(raw: unknown): SuiteSnapshot | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const value = raw as Partial<SuiteSnapshot>
  if (value.schema !== 1 || typeof value.id !== 'string' || typeof value.createdAt !== 'string') return undefined
  if (typeof value.members !== 'object' || value.members === null || !Array.isArray(value.bundles)) return undefined
  return value as SuiteSnapshot
}

async function readSnapshotFrom(dir: string, file: string): Promise<SuiteSnapshot | undefined> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(dir, file), 'utf8'))
  } catch {
    return undefined
  }
  return parseSnapshot(raw)
}

export async function readSnapshot(profileDir: string, id: string): Promise<SuiteSnapshot | undefined> {
  const file = `${safeId(id)}.json`
  return (await readSnapshotFrom(snapshotsDir(profileDir), file))
    ?? (await readSnapshotFrom(join(legacyStateDir(profileDir), 'snapshots'), file))
}

/** List snapshots oldest → newest. Malformed files are skipped, never guessed at. */
export async function listSnapshots(profileDir: string): Promise<SuiteSnapshot[]> {
  const primary = snapshotsDir(profileDir)
  const legacy = join(legacyStateDir(profileDir), 'snapshots')
  const entries = new Set<string>()
  for (const dir of [primary, legacy]) {
    try {
      for (const name of await readdir(dir)) if (name.endsWith('.json')) entries.add(name)
    } catch { /* missing directory: nothing to list */ }
  }
  const snapshots: SuiteSnapshot[] = []
  for (const entry of entries) {
    const snapshot = (await readSnapshotFrom(primary, entry)) ?? (await readSnapshotFrom(legacy, entry))
    if (snapshot !== undefined) snapshots.push(snapshot)
  }
  snapshots.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
  return snapshots
}

/** Most recent valid snapshot, if any. */
export async function latestSnapshot(profileDir: string): Promise<SuiteSnapshot | undefined> {
  const all = await listSnapshots(profileDir)
  return all.at(-1)
}
