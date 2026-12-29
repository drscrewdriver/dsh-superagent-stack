/**
 * Config for the superagent suite manager.
 *
 * Every leaf carries `.volatile()`: the host builds the settings form from per-leaf
 * volatile markers (a whole-object volatile renders an empty panel) and re-injects the
 * live value into `apply`.
 *
 * Validation scope, stated precisely because the difference is easy to overclaim: enums and
 * numeric bounds are enforced (mounting `registry: 'bad'` throws with the offending path),
 * while unknown keys are *preserved* by schemastery and then ignored by `resolveConfig`.
 * A typo therefore degrades to a default value instead of a crash — acceptable because the
 * effective config is always visible in `sa_suite_status` output, and a lost
 * `exposeRepairTool` means repair stays off rather than silently on.
 *
 * Defaults here must equal the defaults in `resolveConfig` (`src/index.ts`); a mismatch
 * would make the settings card show one value while the code uses another.
 */
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  /** Explicit profile directory. Empty = discover it (ctx.profileContext → DSH_HOME, then the only profile with a bundle list). */
  profileDir: z.string().default('').volatile(),
  /** Registry used for the up-to-date probe. npmmirror lags behind npm, so npm stays the default. */
  registry: z.union(['npm', 'npmmirror']).default('npm').volatile(),
  /** Override the registry endpoint (air-gapped / corporate mirrors). Empty = the provider default. */
  registryUrl: z.string().default('').volatile(),
  /** Per-request timeout for the registry probe. A slow registry must degrade to "unknown", never hang the check. */
  probeTimeoutMs: z.number().step(1000).min(1000).default(8000).volatile(),
  /** How long a registry answer is reused. Keeps the check from hammering npm on every call. */
  cacheTtlMs: z.number().step(1000).min(0).default(300000).volatile(),
  /**
   * Members that take part in the health check, in display order after the built-in four.
   * Names are npm package names; an unknown name becomes a red row, never a silent drop.
   */
  members: z.array(z.string()).default([]).volatile(),
  /** Run the repair path automatically when the health check finds a `fail` member. Off by default: installing into a profile is a real, restart-requiring change. */
  autoRepair: z.boolean().default(false).volatile(),
  /**
   * Whether the governance preset counts as a member. Off right now because its
   * `engines.dsh` enumerates 0.2.1-rc.1..rc.5 exactly, so the compatibility preflight
   * refuses it on a newer host. Turning this on re-adds it as a fifth member.
   */
  includeGovernance: z.boolean().default(false).volatile(),
  /** Expose the `sa_suite_status` tool. Off = zero registrations for that tool. */
  exposeStatusTool: z.boolean().default(true).volatile(),
  /** Expose the `sa_suite_repair` tool. Off by default: a model-driven profile write is a decision the user should opt into. */
  exposeRepairTool: z.boolean().default(false).volatile(),
  /** Timeout for one package-manager run during repair. Installing a member with native deps is slow. */
  installTimeoutMs: z.number().step(1000).min(10000).default(180000).volatile(),
})

export type SuagentConfig = {
  profileDir: string
  registry: 'npm' | 'npmmirror'
  registryUrl: string
  probeTimeoutMs: number
  cacheTtlMs: number
  members: string[]
  autoRepair: boolean
  includeGovernance: boolean
  exposeStatusTool: boolean
  exposeRepairTool: boolean
  installTimeoutMs: number
}
