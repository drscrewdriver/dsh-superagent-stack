/**
 * The two model-facing tools.
 *
 * They are plain definition objects, not `defineTool(...)` calls: `defineTool` lives in
 * `@deepseek-ai/dsh-tools`, and importing it here would make this plugin's module graph
 * require the host's tool package at load time. The registry accepts any object that
 * satisfies the definition contract, so the suite stays loadable on a host that ships a
 * different (or no) tool registry — where, by design, it simply registers nothing.
 *
 * Output shape: one flat row per member with the three verdicts and the action a user would
 * take. Both tools are read-mostly by nature — `sa_suite_status` never writes, and
 * `sa_suite_repair` is off by default in Config.
 */
import type { SuiteReport } from './types.js'
import type { RepairOutcome } from './repair.js'

/** Text content block, the only block kind these tools emit. */
export interface ToolTextBlock {
  readonly type: 'text'
  readonly text: string
}

/** Canonical output contract accepted by the host tool registry. */
export interface SuiteToolOutput {
  readonly schema: Record<string, unknown>
  render(args: unknown, value: unknown): ToolTextBlock[]
}

/** Structural stand-in for the registry's `ToolDefinition`; see the module comment. */
export interface SuiteToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  readonly output: SuiteToolOutput
  execute(args: unknown, exec?: { signal?: AbortSignal }): Promise<unknown>
}

/** Readers the tools depend on. */
export interface SuiteToolDeps {
  /** Run the health check (never throws: probe failures are rows, not exceptions). */
  status: () => Promise<SuiteReport>
  /** Repair the named members (empty = all). */
  repair: (names: readonly string[]) => Promise<RepairOutcome>
  /** Whether the repair tool may act; `false` makes it return a refusal instead of a change. */
  repairEnabled: () => boolean
  /** Read-only planner preview. */
  plan?: (args: unknown) => Promise<unknown>
  planEnabled?: () => boolean
  /** Transactional apply; a false write gate returns a refusal and changes nothing. */
  apply?: (args: { dryRun?: boolean; members?: string[] }) => Promise<unknown>
  applyEnabled?: () => boolean
  downgrade?: (args: { member: string; version: string; allowMajor?: boolean }) => Promise<unknown>
  downgradeEnabled?: () => boolean
  rollback?: (args: { snapshotId?: string }) => Promise<unknown>
  rollbackEnabled?: () => boolean
  autoUpdate?: (args: { policy?: Record<string, unknown> }) => Promise<unknown>
  autoUpdateEnabled?: () => boolean
}

const TIER_MARK = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL', skipped: 'SKIP' } as const

/** Render the report as one aligned block: a header line, then one line per member. */
export function renderStatus(report: SuiteReport): string {
  const lines = [
    `profile ${report.profileName} — ${report.summary.readyText} ready (${report.summary.warn} warn, ${report.summary.fail} fail)`,
  ]
  for (const member of report.members) {
    const version = member.installedVersion === undefined ? '-' : member.installedVersion
    const latest = member.latest === undefined ? '-' : member.latest
    const line = [
      `${TIER_MARK[member.tier]} ${member.name}`,
      `installed ${version}`,
      `${member.activated ? 'active' : member.enabled ? 'enabled/restart' : 'disabled'}`,
      `latest ${latest}`,
    ].join(' | ')
    lines.push(member.notes.length === 0 ? line : `${line} | ${member.notes.join('; ')}`)
    if (member.action !== '') lines.push(`     → ${member.action}`)
  }
  return lines.join('\n')
}

const MEMBER_ROW_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'npm package name' },
    role: { type: 'string', description: 'role inside the suite' },
    tier: { type: 'string', description: 'ok | warn | fail | skipped' },
    installed: { type: 'boolean', description: 'present in the profile node_modules' },
    installedVersion: { type: 'string', description: 'version on disk, omitted when absent' },
    enabled: { type: 'boolean', description: 'listed in dsh.profile.bundles' },
    activated: { type: 'boolean', description: 'active in the running process' },
    latest: { type: 'string', description: 'latest published version, omitted when unknown' },
    action: { type: 'string', description: 'the repair this row needs, empty when clean' },
    notes: { type: 'array', items: { type: 'string' }, description: 'reasons for the tier' },
  },
  additionalProperties: false,
} as const

/**
 * Build both tool definitions.
 *
 * @param deps - readers and the repair switch.
 * @returns the definitions in registration order.
 */
export function createSuiteTools(deps: SuiteToolDeps): SuiteToolDefinition[] {
  const statusTool: SuiteToolDefinition = {
    name: 'sa_suite_status',
    description:
      'Check the super agent suite: for every member report whether it is installed in the profile, ' +
      'active in this process, and up to date with the registry, plus the one action that would fix it. ' +
      'Read-only; never installs or enables anything.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          profileName: { type: 'string', description: 'profile the report was taken in' },
          profileDir: { type: 'string', description: 'absolute profile directory' },
          checkedAt: { type: 'string', description: 'ISO timestamp of the check' },
          readyText: { type: 'string', description: 'clean members over total, e.g. 3/4' },
          summary: {
            type: 'object',
            properties: {
              total: { type: 'number' },
              ok: { type: 'number' },
              warn: { type: 'number' },
              fail: { type: 'number' },
              skipped: { type: 'number' },
            },
            additionalProperties: false,
          },
          members: { type: 'array', items: MEMBER_ROW_SCHEMA, description: 'one row per member, display order' },
        },
        additionalProperties: false,
      },
      render: (_args: unknown, value: unknown) => {
        // The canonical value is flat (the registry's schema shape); renderStatus takes the
        // domain report. Reassemble it here so both shapes stay independently honest.
        const flat = value as { profileName: string; profileDir: string; checkedAt: string; readyText: string; summary: { total: number; ok: number; warn: number; fail: number; skipped: number }; members: SuiteReport['members'] }
        const report: SuiteReport = {
          profileName: flat.profileName,
          profileDir: flat.profileDir,
          checkedAt: flat.checkedAt,
          members: flat.members,
          summary: { ...flat.summary, readyText: flat.readyText },
        }
        return [{ type: 'text' as const, text: renderStatus(report) }]
      },
    },
    execute: async () => {
      const report = await deps.status()
      return {
        profileName: report.profileName,
        profileDir: report.profileDir,
        checkedAt: report.checkedAt,
        readyText: report.summary.readyText,
        summary: {
          total: report.summary.total,
          ok: report.summary.ok,
          warn: report.summary.warn,
          fail: report.summary.fail,
          skipped: report.summary.skipped,
        },
        members: report.members.map(member => {
          const row: Record<string, unknown> = {
            name: member.name,
            role: member.role,
            tier: member.tier,
            installed: member.installed,
            enabled: member.enabled,
            activated: member.activated,
            action: member.action,
            notes: [...member.notes],
          }
          if (member.installedVersion !== undefined) row['installedVersion'] = member.installedVersion
          if (member.latest !== undefined) row['latest'] = member.latest
          return row
        }),
      }
    },
  }

  const repairTool: SuiteToolDefinition = {
    name: 'sa_suite_repair',
    description:
      'Repair super agent suite members: install a missing member, update an outdated one, or enable one that ' +
      'is installed but not active. Pass no members to repair the whole suite. Requires a host restart to take ' +
      'effect, and is disabled unless the plugin settings allow it.',
    parameters: {
      members: {
        type: 'array',
        items: { type: 'string' },
        description: 'npm package names to repair; omit for every member with an action',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', description: 'every attempted repair succeeded' },
          restartRequired: { type: 'boolean', description: 'a change needs a host restart' },
          refused: { type: 'string', description: 'set when repair is disabled in settings' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                member: { type: 'string' },
                changed: { type: 'boolean' },
                ok: { type: 'boolean' },
                action: { type: 'string' },
                detail: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      render: (_args: unknown, value: unknown) => {
        const outcome = value as { ok: boolean; restartRequired: boolean; refused?: string; results: { member: string; ok: boolean; detail: string }[] }
        if (outcome.refused !== undefined) return [{ type: 'text' as const, text: outcome.refused }]
        const lines = outcome.results.map(result => `${result.ok ? 'OK  ' : 'FAIL'} ${result.member}: ${result.detail}`)
        lines.push(outcome.restartRequired ? 'Restart the host to load the changes.' : 'Nothing changed.')
        return [{ type: 'text' as const, text: lines.join('\n') }]
      },
    },
    execute: async (args: unknown) => {
      if (!deps.repairEnabled()) {
        return { ok: false, restartRequired: false, refused: 'repair is disabled: turn on exposeRepairTool in the plugin settings', results: [] }
      }
      const raw = (args ?? {}) as { members?: unknown }
      const names = Array.isArray(raw.members) ? raw.members.filter((item): item is string => typeof item === 'string') : []
      const outcome = await deps.repair(names)
      return {
        ok: outcome.results.every(result => result.ok),
        restartRequired: outcome.restartRequired,
        results: outcome.results.map(result => ({
          member: result.member,
          changed: result.changed,
          ok: result.ok,
          action: result.action,
          detail: result.detail,
        })),
      }
    },
  }

  const definitions: SuiteToolDefinition[] = [statusTool, repairTool]
  const genericOutput: SuiteToolOutput = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  }

  if (deps.plan !== undefined) {
    definitions.push({
      name: 'sa_suite_plan',
      description: 'Preview the runtime-dist-tag update plan for the four-member stack: dependency order, release-age and engines.dsh gates, skipped members and integrity pins. Read-only.',
      parameters: { members: { type: 'array', items: { type: 'string' }, description: 'optional subset of package names' } },
      output: genericOutput,
      execute: async (args: unknown) => {
        if (deps.planEnabled !== undefined && !deps.planEnabled()) return { ok: false, refused: 'plan is disabled in settings' }
        return deps.plan?.(args)
      },
    })
  }
  if (deps.apply !== undefined) {
    definitions.push({
      name: 'sa_suite_apply',
      description: 'Apply a prepared stack plan transactionally through the host packageManager. Requires exposeApplyTool; dryRun defaults to true, so pass dryRun:false deliberately.',
      parameters: {
        dryRun: { type: 'boolean', description: 'default true; false performs the profile write' },
        members: { type: 'array', items: { type: 'string' }, description: 'optional subset' },
      },
      output: genericOutput,
      execute: async (args: unknown) => {
        if (deps.applyEnabled !== undefined && !deps.applyEnabled()) return { ok: false, state: 'refused', refused: 'apply is disabled: turn on exposeApplyTool in the plugin settings' }
        const raw = (args ?? {}) as { dryRun?: unknown; members?: unknown }
        const members = Array.isArray(raw.members) ? raw.members.filter((item): item is string => typeof item === 'string') : undefined
        return deps.apply?.({ dryRun: raw.dryRun === false ? false : raw.dryRun === true ? true : undefined, members })
      },
    })
  }
  if (deps.downgrade !== undefined) {
    definitions.push({
      name: 'sa_suite_downgrade',
      description: 'Explicitly downgrade one member to an exact published version. Cross-major targets require allowMajor:true and the matching settings gate.',
      parameters: {
        member: { type: 'string', description: 'npm package name' },
        version: { type: 'string', description: 'exact target version' },
        allowMajor: { type: 'boolean', description: 'explicitly authorize crossing major versions' },
      },
      output: genericOutput,
      execute: async (args: unknown) => {
        if (deps.downgradeEnabled !== undefined && !deps.downgradeEnabled()) return { ok: false, refused: 'downgrade is disabled: turn on exposeDowngradeTool in the plugin settings' }
        const raw = (args ?? {}) as { member?: unknown; version?: unknown; allowMajor?: unknown }
        if (typeof raw.member !== 'string' || typeof raw.version !== 'string') return { ok: false, refused: 'member and version are required strings' }
        return deps.downgrade?.({ member: raw.member, version: raw.version, allowMajor: raw.allowMajor === true })
      },
    })
  }
  if (deps.rollback !== undefined) {
    definitions.push({
      name: 'sa_suite_rollback',
      description: 'Restore the latest or a named stack snapshot: reinstall recorded member versions through the host packageManager and restore the profile bundle list.',
      parameters: { snapshotId: { type: 'string', description: 'optional snapshot id; default latest' } },
      output: genericOutput,
      execute: async (args: unknown) => {
        if (deps.rollbackEnabled !== undefined && !deps.rollbackEnabled()) return { ok: false, refused: 'rollback is disabled: turn on exposeRollbackTool in the plugin settings' }
        const raw = (args ?? {}) as { snapshotId?: unknown }
        return deps.rollback?.({ snapshotId: typeof raw.snapshotId === 'string' ? raw.snapshotId : undefined })
      },
    })
  }
  if (deps.autoUpdate !== undefined) {
    definitions.push({
      name: 'sa_suite_auto_update',
      description: 'View or update the stack auto-update policy (opt-in, interval, release age, idle window, dryRun). Does not itself install anything.',
      parameters: { policy: { type: 'object', description: 'optional policy patch: allowAutoUpdate/checkIntervalMinutes/minimumReleaseAgeHours/idleWindowMinutes/dryRun' } },
      output: genericOutput,
      execute: async (args: unknown) => {
        if (deps.autoUpdateEnabled !== undefined && !deps.autoUpdateEnabled()) return { ok: false, refused: 'auto-update policy editing is disabled: turn on exposeAutoUpdateTool' }
        const raw = (args ?? {}) as { policy?: unknown }
        const policy = typeof raw.policy === 'object' && raw.policy !== null && !Array.isArray(raw.policy) ? raw.policy as Record<string, unknown> : undefined
        return deps.autoUpdate?.({ policy })
      },
    })
  }

  return definitions
}
