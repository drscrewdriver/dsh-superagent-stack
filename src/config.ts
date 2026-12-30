/**
 * Config for the super-agent stack manager.
 *
 * Every leaf carries .volatile() so the host's settings form can render and hot-reload it.
 * Validation: enums/numeric bounds are enforced by schemastery; unknown keys are rejected by
 * resolveConfig with the offending key named (a typo must never silently switch a feature off).
 */
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  /** Explicit profile directory. Empty = discover it (ctx.profileContext → DSH_HOME). */
  profileDir: z.string().default('').volatile(),
  /** Primary registry. npmmirror is always the fallback when npm fails. */
  registry: z.union(['npm', 'npmmirror']).default('npm').volatile(),
  /** DSH host version used by engines.dsh gates. Empty = explicit runtime detection; unknown skips auto-selection. */
  hostVersion: z.string().default('').volatile(),
  registryUrl: z.string().default('').volatile(),
  probeTimeoutMs: z.number().step(1000).min(1000).default(8000).volatile(),
  cacheTtlMs: z.number().step(1000).min(0).default(300000).volatile(),
  members: z.array(z.string()).default([]).volatile(),
  autoRepair: z.boolean().default(false).volatile(),
  includeGovernance: z.boolean().default(false).volatile(),
  exposeStatusTool: z.boolean().default(true).volatile(),
  /** Legacy repair tool and its route. Off by default. */
  exposeRepairTool: z.boolean().default(false).volatile(),
  /** Read-only plan preview tool. */
  exposePlanTool: z.boolean().default(true).volatile(),
  /** Transactional apply tool; dry-run still defaults to true. */
  exposeApplyTool: z.boolean().default(false).volatile(),
  exposeDowngradeTool: z.boolean().default(false).volatile(),
  exposeRollbackTool: z.boolean().default(false).volatile(),
  exposeAutoUpdateTool: z.boolean().default(false).volatile(),
  installTimeoutMs: z.number().step(1000).min(10000).default(180000).volatile(),
  /** Automatic updates are opt-in, default off. */
  allowAutoUpdate: z.boolean().default(false).volatile(),
  checkIntervalMinutes: z.number().step(1).min(1).max(1440).default(1440).volatile(),
  minimumReleaseAgeHours: z.number().step(1).min(0).max(8760).default(24).volatile(),
  idleWindowMinutes: z.number().step(1).min(1).max(1440).default(5).volatile(),
  /** Automatic apply defaults to a plan-only dry run. */
  dryRun: z.boolean().default(true).volatile(),
  allowMajor: z.boolean().default(false).volatile(),
  perMemberChannel: z.dict(z.string()).default({}).volatile(),
  perMemberPin: z.dict(z.string()).default({}).volatile(),
  requireIntegrity: z.boolean().default(true).volatile(),
  verifyProvenance: z.boolean().default(false).volatile(),
})

export type SuagentConfig = {
  profileDir: string
  registry: 'npm' | 'npmmirror'
  hostVersion: string
  registryUrl: string
  probeTimeoutMs: number
  cacheTtlMs: number
  members: string[]
  autoRepair: boolean
  includeGovernance: boolean
  exposeStatusTool: boolean
  exposeRepairTool: boolean
  exposePlanTool: boolean
  exposeApplyTool: boolean
  exposeDowngradeTool: boolean
  exposeRollbackTool: boolean
  exposeAutoUpdateTool: boolean
  installTimeoutMs: number
  allowAutoUpdate: boolean
  checkIntervalMinutes: number
  minimumReleaseAgeHours: number
  idleWindowMinutes: number
  dryRun: boolean
  allowMajor: boolean
  perMemberChannel: Record<string, string>
  perMemberPin: Record<string, string>
  requireIntegrity: boolean
  verifyProvenance: boolean
}
