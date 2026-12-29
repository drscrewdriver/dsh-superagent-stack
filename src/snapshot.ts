/**
 * Change-point snapshots: installed versions per suite member plus the profile bundle list.
 *
 * Snapshots live inside the profile tree (`.dsh-superagent-stack/snapshots`) so the stack
 * never writes outside the profile. Writing is tmp+rename; an interrupted write leaves the
 * previous snapshots intact and never exposes a half-written JSON file under the final name.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readInstalledVersion, readProfileManifest } from './profile.js'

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

/** State directory used by snapshots, transactions and logs inside one profile. */
export function stateDir(profileDir: string): string {
  return join(profileDir, STORE_DIRNAME)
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
export async function readSnapshot(profileDir: string, id: string): Promise<SuiteSnapshot | undefined> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(snapshotsDir(profileDir), `${safeId(id)}.json`), 'utf8'))
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null) return undefined
  const value = raw as Partial<SuiteSnapshot>
  if (value.schema !== 1 || typeof value.id !== 'string' || typeof value.createdAt !== 'string') return undefined
  if (typeof value.members !== 'object' || value.members === null || !Array.isArray(value.bundles)) return undefined
  return value as SuiteSnapshot
}

/** List snapshots oldest → newest. Malformed files are skipped, never guessed at. */
export async function listSnapshots(profileDir: string): Promise<SuiteSnapshot[]> {
  let entries: string[]
  try {
    entries = (await readdir(snapshotsDir(profileDir))).filter(name => name.endsWith('.json'))
  } catch {
    return []
  }
  const snapshots: SuiteSnapshot[] = []
  for (const entry of entries) {
    const snapshot = await readSnapshot(profileDir, entry.slice(0, -'.json'.length))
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
