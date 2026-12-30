/**
 * Transactional application of a suite plan under the chosen pure-delegation lane.
 *
 * DECISION (2026-12-26 review): package writes are delegated to the launcher's
 * packageManager, which owns the shared <profile>/package.json.lock and performs the
 * download/integrity enforcement. The stack never creates a competing lock and performs a
 * metadata preflight + post-install disk verification, snapshot and rollback. Without a
 * packageManager, package steps are refused with DELEGATION_REQUIRED (fail-closed).
 *
 * Phases: proof (read-only gates) -> storage (atomic snapshot) -> live (ordered steps,
 * disk read-back). Any failure is written to a quarantine journal and rolled back from the
 * snapshot; the returned outcome never claims complete success after a failure.
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanStep, SuitePlan } from './plan.js'
import { compareVersions } from './versions.js'
import { readInstalledVersion, setBundles } from './profile.js'
import type { PackageManagerInvocation } from './repair.js'
import type { CommandRunner } from './repair.js'
import { installExact, isRejectedSource, memberTarget } from './repair.js'
import { readSnapshot, stateDir, type SuiteSnapshot } from './snapshot.js'
import { appendOperationLog, redactText } from './log.js'

export const LOCK_DECISION = 'pure-delegation' as const

export interface TransactionDeps {
  readonly profileDir: string
  /** Launcher-provided package manager. Required for any package step. */
  readonly packageManager?: PackageManagerInvocation
  readonly runner: CommandRunner
  readonly installTimeoutMs: number
  readonly now?: () => Date
}

export interface ApplyOptions {
  /** Default true: prepare only. A false value is required to touch the profile. */
  readonly dryRun?: boolean
  /** Default true: package steps must carry a registry integrity pin. */
  readonly requireIntegrity?: boolean
  /** Default true: failed live steps attempt snapshot rollback. */
  readonly rollbackOnFailure?: boolean
  /** Default false: missing provenance metadata is recorded but not fatal. */
  readonly verifyProvenance?: boolean
  /** Optional snapshot id for the storage phase; tests inject a stable id. */
  readonly snapshotId?: string
}

export interface StepResult {
  readonly action: string
  readonly member: string
  readonly ok: boolean
  readonly code?: string
  readonly detail: string
  readonly target?: string
  readonly actual?: string
  readonly changed?: boolean
}

export type ApplyState = 'noop' | 'dry-run' | 'applied' | 'refused' | 'quarantined'

export interface ApplyOutcome {
  readonly ok: boolean
  readonly state: ApplyState
  readonly dryRun: boolean
  readonly snapshotId?: string
  readonly restartRequired: boolean
  readonly steps: readonly StepResult[]
  readonly error?: { readonly code: string; readonly message: string }
  readonly rolledBack?: boolean
  readonly rollbackDetail?: string
  readonly quarantinePath?: string
}

function tail(text: string, limit = 400): string {
  const trimmed = text.trim()
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(-limit)}`
}

async function writeQuarantine(profileDir: string, id: string, record: Record<string, unknown>): Promise<string> {
  const dir = join(stateDir(profileDir), 'transactions')
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`)
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return path
}

export async function rollbackSnapshot(
  deps: TransactionDeps,
  snapshotId: string,
): Promise<{ ok: boolean; snapshotId: string; results: StepResult[]; restartRequired: boolean; detail: string }> {
  const snapshot = await readSnapshot(deps.profileDir, snapshotId)
  if (snapshot === undefined) return { ok: false, snapshotId, results: [], restartRequired: false, detail: 'snapshot not found or malformed' }
  const results: StepResult[] = []
  const wanted = Object.entries(snapshot.members).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  if (wanted.length > 0 && deps.packageManager === undefined) {
    // Bundle-only rollback needs no package manager. Fail closed only when an installed
    // version actually differs from the snapshot and a real reinstall is required.
    let needsInstall = false
    for (const [member, version] of wanted) {
      const current = await readInstalledVersion(deps.profileDir, member)
      if (!current.installed || current.version !== version) { needsInstall = true; break }
    }
    if (needsInstall) {
      return { ok: false, snapshotId, results: [{ action: 'rollback', member: '*', ok: false, code: 'DELEGATION_REQUIRED', detail: 'host packageManager is required for version rollback' }], restartRequired: false, detail: 'host packageManager is required for version rollback' }
    }
  }
  let ok = true
  let restartRequired = false
  for (const [member, version] of wanted) {
    try {
      const current = await readInstalledVersion(deps.profileDir, member)
      if (current.installed && current.version === version) {
        results.push({ action: 'rollback', member, ok: true, detail: `already at snapshot version ${version}`, target: version, actual: version, changed: false })
        continue
      }
      const installed = await installExact(deps, member, version)
      if (!installed.ok) {
        ok = false
        results.push({ action: 'rollback', member, ok: false, code: 'ROLLBACK_INSTALL_FAILED', detail: redactText(`${installed.command} ${installed.argv.join(' ')} exited ${installed.outcome.code}: ${tail(installed.outcome.stderr || installed.outcome.stdout)}`), target: version })
        break
      }
      const actual = await readInstalledVersion(deps.profileDir, member)
      if (actual.installed && actual.version === version) {
        restartRequired = true
        results.push({ action: 'rollback', member, ok: true, detail: `restored ${version}`, target: version, actual: actual.version, changed: true })
      } else {
        ok = false
        results.push({ action: 'rollback', member, ok: false, code: 'ROLLBACK_VERSION_MISMATCH', detail: `expected ${version} on disk, read ${actual.version ?? 'missing'}`, target: version, actual: actual.version, changed: true })
        break
      }
    } catch (error) {
      ok = false
      results.push({ action: 'rollback', member, ok: false, code: 'ROLLBACK_REJECTED', detail: (error as Error).message, target: version })
      break
    }
  }
  try {
    const bundlesChanged = await setBundles(deps.profileDir, snapshot.bundles)
    if (bundlesChanged) restartRequired = true
    results.push({ action: 'rollback', member: '*', ok: true, detail: bundlesChanged ? 'profile bundles restored from snapshot' : 'profile bundles already match snapshot', changed: bundlesChanged })
  } catch (error) {
    ok = false
    results.push({ action: 'rollback', member: '*', ok: false, code: 'ROLLBACK_BUNDLES_FAILED', detail: (error as Error).message })
  }
  return { ok, snapshotId, results, restartRequired, detail: ok ? 'restored snapshot' : 'rollback incomplete' }
}

/** Apply (or dry-run) a suite plan. Never throws for domain failures. */
export async function applyPlan(deps: TransactionDeps, plan: SuitePlan, options: ApplyOptions = {}): Promise<ApplyOutcome> {
  const dryRun = options.dryRun ?? true
  const requireIntegrity = options.requireIntegrity ?? true
  const rollbackOnFailure = options.rollbackOnFailure ?? true
  const txId = options.snapshotId ?? `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const steps: StepResult[] = plan.steps.map(step => ({
    action: step.action, member: step.member, ok: true, detail: `planned: ${step.reason}`, target: step.to,
  }))
  if (plan.steps.length === 0) {
    await appendOperationLog(deps.profileDir, 'apply', { state: 'noop', steps: 0 })
    return { ok: true, state: 'noop', dryRun, restartRequired: false, steps: plan.steps.map(step => ({ action: step.action, member: step.member, ok: true, detail: 'nothing to do', target: step.to })) }
  }

  // proof: reject unsafe sources and missing integrity before any profile write.
  for (const step of plan.steps) {
    if (step.action === 'enable') continue
    if (step.to === undefined || isRejectedSource(step.to) || isRejectedSource(step.member)) {
      return { ok: false, state: 'refused', dryRun, restartRequired: false, steps, error: { code: 'SOURCE_REJECTED', message: `rejected package source for ${step.member}` } }
    }
    try { memberTarget(step.member, step.to) } catch (error) {
      return { ok: false, state: 'refused', dryRun, restartRequired: false, steps, error: { code: 'SOURCE_REJECTED', message: (error as Error).message } }
    }
    if (requireIntegrity && step.integrity === undefined) {
      return { ok: false, state: 'refused', dryRun, restartRequired: false, steps, error: { code: 'INTEGRITY_REQUIRED', message: `${step.member}@${step.to} has no registry integrity pin; pass requireIntegrity=false only for an explicitly unsigned preflight` } }
    }
    if (requireIntegrity && step.integrity !== undefined && !/^(sha512|sha256|sha1)-[A-Za-z0-9+/=._-]+$/.test(step.integrity)) {
      return { ok: false, state: 'refused', dryRun, restartRequired: false, steps, error: { code: 'INTEGRITY_INVALID', message: `${step.member}@${step.to} carries a malformed integrity pin` } }
    }
    if (options.verifyProvenance === true && step.provenanceTier !== 'verified') {
      return { ok: false, state: 'refused', dryRun, restartRequired: false, steps, error: { code: 'PROVENANCE_REQUIRED', message: `${step.member}@${step.to} has no verifiable provenance` } }
    }
  }
  const hasPackageStep = plan.steps.some(step => step.action !== 'enable')
  if (!dryRun && hasPackageStep && deps.packageManager === undefined) {
    return { ok: false, state: 'refused', dryRun, restartRequired: false, steps, error: { code: 'DELEGATION_REQUIRED', message: 'host packageManager is required (pure-delegation lane owns package.json.lock)' } }
  }
  if (dryRun) {
    await appendOperationLog(deps.profileDir, 'apply', { state: 'dry-run', steps: plan.steps.map(step => step.reason), lockDecision: LOCK_DECISION })
    return { ok: true, state: 'dry-run', dryRun: true, restartRequired: false, steps }
  }

  // storage: snapshot before any mutation.
  const { createSnapshot, writeSnapshot } = await import('./snapshot.js')
  const snapshot = await createSnapshot({ profileDir: deps.profileDir, members: [...new Set(plan.steps.map(step => step.member))], now: deps.now, id: txId })
  await writeSnapshot(deps.profileDir, snapshot)
  let changed = false
  let failedAt = -1
  const executed: StepResult[] = []
  for (let index = 0; index < plan.steps.length; index += 1) {
    const step = plan.steps[index] as PlanStep
    if (step.action === 'enable') {
      const before = await readInstalledVersion(deps.profileDir, step.member)
      try {
        const { enableBundles } = await import('./profile.js')
        const outcome = await enableBundles(deps.profileDir, [step.member])
        if (outcome === undefined) {
          executed.push({ action: step.action, member: step.member, ok: false, code: 'PROFILE_UNREADABLE', detail: 'profile manifest missing or unreadable' })
          failedAt = index; break
        }
        const didChange = outcome.added.includes(step.member)
        if (didChange) changed = true
        executed.push({ action: step.action, member: step.member, ok: true, detail: didChange ? 'added to dsh.profile.bundles — restart required' : 'already enabled', changed: didChange })
      } catch (error) {
        executed.push({ action: step.action, member: step.member, ok: false, code: 'ENABLE_FAILED', detail: (error as Error).message, actual: before.version })
        failedAt = index; break
      }
      continue
    }
    const target = step.to as string
    try {
      const installed = await installExact(deps, step.member, target)
      if (!installed.ok) {
        executed.push({ action: step.action, member: step.member, ok: false, code: 'INSTALL_FAILED', detail: redactText(`${installed.command} ${installed.argv.join(' ')} exited ${installed.outcome.code}: ${tail(installed.outcome.stderr || installed.outcome.stdout)}`), target })
        failedAt = index; break
      }
      const read = await readInstalledVersion(deps.profileDir, step.member)
      const actual = read.installed ? read.version : undefined
      if (actual === undefined || compareVersions(actual, actual) === undefined) {
        executed.push({ action: step.action, member: step.member, ok: false, code: 'RESOLVED_VERSION_MISMATCH', detail: `cannot read installed version after install (expected ${target}, read ${actual ?? 'missing'})`, target, actual })
        failedAt = index; break
      }
      const cmp = compareVersions(actual, target)
      if (cmp === undefined || cmp < 0) {
        const fromCmp = step.from === undefined ? undefined : compareVersions(actual, step.from)
        const downgraded = step.action !== 'downgrade' && fromCmp !== undefined && fromCmp < 0
        executed.push({ action: step.action, member: step.member, ok: false, code: downgraded ? 'DOWNGRADE_DETECTED' : 'RESOLVED_VERSION_MISMATCH', detail: downgraded ? `disk version ${actual} fell below pre-operation ${step.from}` : `expected at least ${target}, disk has ${actual}`, target, actual })
        failedAt = index; break
      }
      changed = true
      executed.push({ action: step.action, member: step.member, ok: true, detail: cmp > 0 ? `installed ${actual} is newer than target ${target}; accepted` : `installed ${target} and verified on disk`, target, actual, changed: true })
    } catch (error) {
      executed.push({ action: step.action, member: step.member, ok: false, code: 'INSTALL_REJECTED', detail: (error as Error).message, target })
      failedAt = index; break
    }
  }
  if (failedAt === -1) {
    await appendOperationLog(deps.profileDir, 'apply', { state: 'applied', snapshotId: snapshot.id, steps: executed, lockDecision: LOCK_DECISION })
    return { ok: true, state: 'applied', dryRun: false, snapshotId: snapshot.id, restartRequired: changed, steps: executed }
  }
  const failed = executed.at(-1) as StepResult
  const remaining = plan.steps.slice(failedAt + 1).map(step => ({ action: step.action, member: step.member, ok: false, code: 'SKIPPED_AFTER_FAILURE', detail: 'not attempted', target: step.to }))
  const preliminary: ApplyOutcome = { ok: false, state: 'quarantined', dryRun: false, snapshotId: snapshot.id, restartRequired: changed, steps: [...executed, ...remaining], error: { code: failed.code ?? 'APPLY_FAILED', message: failed.detail }, rolledBack: false }
  const quarantinePath = await writeQuarantine(deps.profileDir, txId, { schema: 1, id: txId, createdAt: new Date().toISOString(), state: 'quarantined', snapshotId: snapshot.id, outcome: preliminary })
  let rolledBack = false
  let rollbackDetail = 'rollback disabled'
  if (rollbackOnFailure) {
    const rollback = await rollbackSnapshot(deps, snapshot.id)
    rolledBack = rollback.ok
    rollbackDetail = rollback.detail
  }
  const outcome: ApplyOutcome = { ...preliminary, rolledBack, rollbackDetail, quarantinePath }
  await appendOperationLog(deps.profileDir, 'apply', { state: 'quarantined', snapshotId: snapshot.id, error: outcome.error, rolledBack, lockDecision: LOCK_DECISION, steps: outcome.steps })
  return outcome
}

/** Recover quarantined transactions by rolling each back to its recorded snapshot. */
export async function recoverQuarantined(deps: TransactionDeps): Promise<Array<{ id: string; ok: boolean; detail: string }>> {
  const dir = join(stateDir(deps.profileDir), 'transactions')
  let files: string[]
  try { files = (await readdir(dir)).filter(name => name.endsWith('.json')) } catch { return [] }
  const recovered: Array<{ id: string; ok: boolean; detail: string }> = []
  for (const file of files) {
    let record: Record<string, unknown>
    try { record = JSON.parse(await readFile(join(dir, file), 'utf8')) as Record<string, unknown> } catch { continue }
    if (record['state'] !== 'quarantined' || typeof record['id'] !== 'string' || typeof record['snapshotId'] !== 'string') continue
    const rollback = await rollbackSnapshot(deps, record['snapshotId'])
    record['state'] = rollback.ok ? 'recovered' : 'rollback-failed'
    record['recoveredAt'] = new Date().toISOString()
    await writeFile(join(dir, file), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
    recovered.push({ id: record['id'], ok: rollback.ok, detail: rollback.detail })
  }
  return recovered
}
