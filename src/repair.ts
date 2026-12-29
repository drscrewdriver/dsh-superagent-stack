/**
 * The repair path: make one member installable / installed / enabled.
 *
 * Design decision worth stating because it is the whole safety story of this plugin: the
 * suite never writes into the profile behind the user's back and never edits a member's
 * code. It runs the *same* package-manager invocation the launcher handed it, inside the
 * profile directory, and it enables a member by adding a name to the bundle list the
 * launcher itself reads. Both operations are idempotent, which is what lets a repair run
 * after a partial failure without corrupting anything.
 *
 * Restart semantics are reported, never simulated: a freshly enabled bundle is not loaded
 * by the current process, so every effective change sets `restartRequired`.
 */
import { spawn } from 'node:child_process'
import { enableBundles } from './profile.js'
import type { MemberHealth, RepairResult } from './types.js'

/** Result of one spawned command. */
export interface CommandOutcome {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** Command executor; injected so tests never spawn a package manager. */
export interface CommandRunner {
  run(command: string, args: readonly string[], options: { cwd: string; env?: Record<string, string>; timeoutMs: number }): Promise<CommandOutcome>
}

/** Package-manager invocation as supplied by the launcher (`ctx.profileContext.packageManager`). */
export interface PackageManagerInvocation {
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Record<string, string>
}

/** Everything the repair path needs. */
export interface RepairDeps {
  readonly profileDir: string
  readonly packageManager?: PackageManagerInvocation
  readonly runner: CommandRunner
  /** Timeout for one package-manager run. Installing an IM bridge with native deps is slow. */
  readonly installTimeoutMs: number
  /** Enable members in the profile manifest; injected so tests can assert without a file. */
  enable: (dir: string, names: readonly string[]) => Promise<{ added: readonly string[]; bundles: readonly string[] } | undefined>
}

/** Whole-repair outcome. */
export interface RepairOutcome {
  readonly results: readonly RepairResult[]
  /** True when at least one change only takes effect after a host restart. */
  readonly restartRequired: boolean
}

/** Default runner: one `spawn`, no shell, output capped by the caller's timeout. */
export const spawnRunner: CommandRunner = {
  run(command, args, options) {
    return new Promise<CommandOutcome>((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      const child = spawn(command, [...args], {
        cwd: options.cwd,
        env: options.env === undefined ? process.env : { ...process.env, ...options.env },
        shell: false,
        windowsHide: true,
      })
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill()
        resolve({ code: 124, stdout, stderr: `${stderr}\ntimed out after ${options.timeoutMs} ms` })
      }, options.timeoutMs)
      child.stdout?.on('data', chunk => { stdout += String(chunk) })
      child.stderr?.on('data', chunk => { stderr += String(chunk) })
      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ code: 127, stdout, stderr: `${stderr}\n${error.message}` })
      })
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ code: code ?? 1, stdout, stderr })
      })
    })
  },
}

/**
 * Build the package-manager argv for installing one target.
 *
 * @param invocation - launcher invocation, or undefined to fall back to plain npm.
 * @param target - package spec, e.g. `dsh-im-union@^0.6.0-rc.0`.
 * @returns command plus full argv.
 */
export function installArgv(invocation: PackageManagerInvocation | undefined, target: string): { command: string; args: string[] } {
  if (isRejectedSource(target)) throw new Error(`rejected package source: ${target}`)
  if (invocation === undefined) return { command: 'npm', args: ['install', target] }
  // pnpm spells it `add`, npm spells it `install`; the launcher's argv prefix must stay in
  // front of the subcommand because a packaged app supplies its bundled runtime that way.
  const subcommand = /pnpm/i.test(invocation.command) ? 'add' : 'install'
  return { command: invocation.command, args: [...invocation.args, subcommand, target] }
}

/**
 * Reject source forms that would execute or link local trees. The suite accepts registry
 * packages only: file:, link:, workspace:, filesystem paths and direct URLs are refused
 * before an argv can be built.
 */
export function isRejectedSource(spec: string): boolean {
  const value = spec.trim()
  if (value === '') return true
  if (/(?:^|[@/])(file|link|workspace):/i.test(value)) return true
  if (value.startsWith('.') || value.startsWith('/') || value.startsWith('\\\\')) return true
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  if (/^https?:\/\//i.test(value)) return true
  return false
}

/** Build the exact registry spec for one member, rejecting local/URL sources first. */
export function memberTarget(packageName: string, version: string): string {
  if (isRejectedSource(packageName) || isRejectedSource(version)) throw new Error(`rejected package source: ${packageName}@${version}`)
  return `${packageName}@${version}`
}

/** Run one exact-version package-manager install through the injected launcher invocation. */
export async function installExact(
  deps: Pick<RepairDeps, 'profileDir' | 'packageManager' | 'runner' | 'installTimeoutMs'>,
  packageName: string,
  version: string,
): Promise<{ ok: boolean; outcome: CommandOutcome; target: string; command: string; argv: string[] }> {
  const target = memberTarget(packageName, version)
  const { command, args } = installArgv(deps.packageManager, target)
  const outcome = await deps.runner.run(command, args, { cwd: deps.profileDir, env: deps.packageManager?.env, timeoutMs: deps.installTimeoutMs })
  return { ok: outcome.code === 0, outcome, target, command, argv: args }
}

function tail(text: string, limit = 400): string {
  const trimmed = text.trim()
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(-limit)}`
}

/**
 * Repair one member row.
 *
 * @param deps - profile, runner and timeout.
 * @param member - the health row to act on.
 * @returns the step outcome; `changed` says whether the profile was touched.
 */
export async function repairMember(deps: RepairDeps, member: MemberHealth): Promise<RepairResult> {
  const spec = member.installed ? member.pin : member.pin
  const needsPackage = !member.installed || member.notes.some(note => note.startsWith('update available'))

  if (needsPackage) {
    const target = `${member.name}@${spec === 'latest' ? 'latest' : spec}`
    const { command, args } = installArgv(deps.packageManager, target)
    const outcome = await deps.runner.run(command, args, { cwd: deps.profileDir, env: deps.packageManager?.env, timeoutMs: deps.installTimeoutMs })
    const ok = outcome.code === 0
    return {
      member: member.name,
      changed: ok,
      ok,
      action: member.installed ? `update ${target}` : `install ${target}`,
      detail: ok ? `${command} ${args.join(' ')} succeeded` : `${command} ${args.join(' ')} exited ${outcome.code}: ${tail(outcome.stderr || outcome.stdout)}`,
    }
  }

  if (!member.enabled) {
    const outcome = await deps.enable(deps.profileDir, [member.name])
    if (outcome === undefined) {
      return { member: member.name, changed: false, ok: false, action: `enable ${member.name}`, detail: 'profile manifest is missing or unreadable' }
    }
    const enabled = outcome.added.includes(member.name)
    return {
      member: member.name,
      changed: enabled,
      ok: true,
      action: `enable ${member.name}`,
      detail: enabled ? 'added to dsh.profile.bundles — restart the host' : 'already enabled',
    }
  }

  return {
    member: member.name,
    changed: false,
    ok: member.tier === 'ok',
    action: 'none',
    detail: member.notes.join('; ') === '' ? 'nothing to repair' : member.notes.join('; '),
  }
}

/**
 * Repair the requested members (all of them when `names` is empty).
 *
 * @param deps - repair dependencies.
 * @param members - health rows from the latest report.
 * @param names - member subset; unknown names become a failed row rather than being ignored.
 * @returns per-member outcomes and the restart verdict.
 */
export async function repairSuite(deps: RepairDeps, members: readonly MemberHealth[], names: readonly string[]): Promise<RepairOutcome> {
  const selected = names.length === 0 ? members : members.filter(member => names.includes(member.name))
  const unknown = names.filter(name => !members.some(member => member.name === name))
  const results: RepairResult[] = []
  for (const name of unknown) {
    results.push({ member: name, changed: false, ok: false, action: 'none', detail: 'not a suite member' })
  }
  // Sequential on purpose: two package-manager runs against one profile directory must not
  // race on its lockfile, and four installs are not slow enough to justify the complexity.
  for (const member of selected) {
    results.push(await repairMember(deps, member))
  }
  return { results, restartRequired: results.some(result => result.changed) }
}
