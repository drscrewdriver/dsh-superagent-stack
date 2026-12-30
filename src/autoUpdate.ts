/**
 * Opt-in automatic update scheduling and durable failure backoff.
 *
 * Disabled means no timers and no registry calls. When enabled, the first check runs after
 * 30s and later checks follow checkIntervalMinutes. Automatic runs only when the caller has
 * been idle for at least idleWindowMinutes and apply dryRun by default. Failures back off
 * 30m → 1h → 2h → 4h → 6h (six tracked attempts), persisted atomically in the profile.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { stateDir } from './snapshot.js'
import { redactText } from './log.js'

export const INITIAL_DELAY_MS = 30_000
export const MAX_BACKOFF_FAILURES = 6

export interface AutoUpdateState {
  readonly schema: 1
  readonly failures: number
  readonly nextAllowedAt?: string
  readonly lastAttemptAt?: string
  readonly lastOutcome?: string
  readonly lastError?: string
}

export function defaultAutoUpdateState(): AutoUpdateState {
  return { schema: 1, failures: 0 }
}

/** 30m, 1h, 2h, 4h, 6h, 6h for failures 1..6+. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0
  const index = Math.min(Math.max(failures, 1), MAX_BACKOFF_FAILURES) - 1
  return Math.min(30 * 60_000 * (2 ** index), 6 * 60 * 60_000)
}

export function autoUpdateStatePath(profileDir: string): string {
  return join(stateDir(profileDir), 'auto-update.json')
}

export async function loadAutoUpdateState(profileDir: string): Promise<AutoUpdateState> {
  try {
    const raw = JSON.parse(await readFile(autoUpdateStatePath(profileDir), 'utf8')) as Partial<AutoUpdateState>
    if (raw.schema === 1 && typeof raw.failures === 'number' && raw.failures >= 0) {
      return { ...defaultAutoUpdateState(), ...raw, failures: Math.min(Math.floor(raw.failures), MAX_BACKOFF_FAILURES) }
    }
  } catch { /* missing or malformed falls back to clean state */ }
  return defaultAutoUpdateState()
}

async function writeAutoUpdateState(profileDir: string, state: AutoUpdateState): Promise<void> {
  await mkdir(stateDir(profileDir), { recursive: true })
  const final = autoUpdateStatePath(profileDir)
  const temp = `${final}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(temp, final)
}

export interface AutoUpdateAttempt {
  readonly now: number
  readonly dryRun: boolean
  readonly plan: unknown
}

export interface AutoUpdateRunResult {
  readonly ok: boolean
  readonly plan?: unknown
  readonly error?: string
  readonly summary?: unknown
}

export interface AutoUpdateSchedulerOptions {
  profileDir: string
  allow: boolean
  intervalMinutes: number
  idleWindowMinutes: number
  dryRun: boolean
  /** Injected clock (ms). */
  now?: () => number
  /** Runs one probe/plan/apply pass. Only called when all gates allow it. */
  run: (attempt: AutoUpdateAttempt) => Promise<AutoUpdateRunResult>
  initialState?: AutoUpdateState
}

export interface AutoUpdateTickResult {
  readonly attempted: boolean
  readonly reason: 'disabled' | 'backoff' | 'busy' | 'ran' | 'running'
  readonly ok?: boolean
  readonly nextAllowedAt?: string
  readonly failures?: number
}

/** In-process scheduler. One instance per host application. */
export class AutoUpdateScheduler {
  private state: AutoUpdateState
  private lastActivityAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private running = false
  private readonly options: AutoUpdateSchedulerOptions
  private readonly now: () => number

  constructor(options: AutoUpdateSchedulerOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.state = options.initialState ?? defaultAutoUpdateState()
  }

  getState(): AutoUpdateState { return this.state }

  /** Record user/agent activity; automatic runs wait for the full idle window afterwards. */
  markActivity(at = this.now()): void { this.lastActivityAt = at }

  /** Start timers only when opt-in is enabled. Disabled performs zero I/O. */
  async start(): Promise<boolean> {
    if (!this.options.allow) return false
    this.state = await loadAutoUpdateState(this.options.profileDir)
    this.markActivity(this.now())
    this.arm(INITIAL_DELAY_MS)
    return true
  }

  stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private arm(delayMs: number): void {
    this.stop()
    this.timer = setTimeout(() => { void this.tick().then(() => this.rearm()) }, Math.max(1, delayMs))
    this.timer.unref?.()
  }

  private rearm(): void {
    if (!this.options.allow) return
    const now = this.now()
    const next = this.state.nextAllowedAt === undefined ? 0 : Date.parse(this.state.nextAllowedAt)
    const interval = Math.max(1, Math.floor(this.options.intervalMinutes)) * 60_000
    this.arm(Math.max(1000, Number.isFinite(next) ? next - now : interval))
  }

  /**
   * Run one deterministic scheduler step. Does not throw; failures persist backoff.
   * @param nowMs - current time, injected by tests.
   */
  async tick(nowMs = this.now()): Promise<AutoUpdateTickResult> {
    if (!this.options.allow) return { attempted: false, reason: 'disabled' }
    if (this.running) return { attempted: false, reason: 'running' }
    const next = this.state.nextAllowedAt === undefined ? 0 : Date.parse(this.state.nextAllowedAt)
    if (Number.isFinite(next) && nowMs < next) return { attempted: false, reason: 'backoff', nextAllowedAt: this.state.nextAllowedAt, failures: this.state.failures }
    const idleMs = nowMs - this.lastActivityAt
    if (idleMs < Math.max(0, this.options.idleWindowMinutes) * 60_000) return { attempted: false, reason: 'busy', failures: this.state.failures }
    this.running = true
    try {
      const result = await this.options.run({ now: nowMs, dryRun: this.options.dryRun, plan: undefined })
      const attemptAt = new Date(nowMs).toISOString()
      if (result.ok) {
        const nextAt = new Date(nowMs + Math.max(1, Math.floor(this.options.intervalMinutes)) * 60_000).toISOString()
        this.state = { schema: 1, failures: 0, lastAttemptAt: attemptAt, lastOutcome: 'ok', nextAllowedAt: nextAt }
        await writeAutoUpdateState(this.options.profileDir, this.state)
        return { attempted: true, reason: 'ran', ok: true, nextAllowedAt: nextAt, failures: 0 }
      }
      const failures = Math.min(MAX_BACKOFF_FAILURES, this.state.failures + 1)
      const nextAt = new Date(nowMs + backoffMs(failures)).toISOString()
      this.state = { schema: 1, failures, lastAttemptAt: attemptAt, lastOutcome: 'failed', lastError: redactText(result.error ?? 'unknown error', 300), nextAllowedAt: nextAt }
      await writeAutoUpdateState(this.options.profileDir, this.state)
      return { attempted: true, reason: 'ran', ok: false, nextAllowedAt: nextAt, failures }
    } catch (error) {
      const failures = Math.min(MAX_BACKOFF_FAILURES, this.state.failures + 1)
      const nextAt = new Date(nowMs + backoffMs(failures)).toISOString()
      this.state = { schema: 1, failures, lastAttemptAt: new Date(nowMs).toISOString(), lastOutcome: 'failed', lastError: redactText((error as Error).message, 300), nextAllowedAt: nextAt }
      await writeAutoUpdateState(this.options.profileDir, this.state)
      return { attempted: true, reason: 'ran', ok: false, nextAllowedAt: nextAt, failures }
    } finally {
      this.running = false
    }
  }
}
