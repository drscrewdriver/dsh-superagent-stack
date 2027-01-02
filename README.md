# @drscrewdriver/dsh-superagent-stack

**Super agent suite manager for DeepSeek Harness.** One row that declares the self-hosted
super agent plugin set, reports installed / active / up-to-date per member, previews a
runtime-dist-tag update plan, applies it through the host package manager, rolls back from
snapshots, and can optionally run age-gated automatic updates. It is not an agent orchestrator
and never modifies member plugin code.

## Membership and baselines (0.2.1-2)

| Package | Role | Dependency ceiling | Channel resolved at runtime |
| --- | --- | --- | --- |
| `dsh-im-union` | inbound | `^0.6.65` | `latest` (override with `perMemberChannel`) |
| `dsh-union-taskboard` | board | `^0.16.4` | `latest` (depends on progress-union first) |
| `dsh-brief-sidebar` | brief | `^0.9.90` | `latest` |
| `dsh-progress-union` | progress | `^0.26.53` | `latest` |

Pins are ceilings/baselines, not forced downgrade targets. The updater resolves each member's
dist-tag at runtime; it only selects a version strictly newer than installed and only when the
published `engines.dsh` accepts the current host. `next`/`beta` are not hard-coded because
they can point below `latest`. `dsh-superagent-governance` remains opt-in via
`includeGovernance`.

## Install and upgrade

```console
dsh plugin --profile <profile> add @drscrewdriver/dsh-superagent-stack
```

The package declares the four members as dependencies. Being installed is not the same as being
active: the launcher boots a member only when its name is in
`<profile>/package.json → dsh.profile.bundles`. The status report exposes that difference as
`enabled/restart`.

## Tools (all gated)

| Tool | Default | What it does |
| --- | --- | --- |
| `sa_suite_status` | on | Read-only per-member installed / active / latest / tier / action report. |
| `sa_suite_repair` | off | Legacy repair: install, update to the pin, or enable a member. |
| `sa_suite_plan` | on | Read-only update plan: topology order, dist-tag target, release-age and engines gates, integrity pins, skipped reasons; attaches non-binding market hints when `DSH_MARKET_ORIGIN` is configured. |
| `sa_suite_apply` | off | Applies a plan transactionally through the host `packageManager`. `dryRun` is still true unless explicitly set to false. |
| `sa_suite_downgrade` | off | Explicit exact-version downgrade; crossing a major needs `allowMajor: true` (and config `allowMajor` for auto plans). |
| `sa_suite_rollback` | off | Restore the latest or named snapshot: reinstall recorded versions and restore `dsh.profile.bundles`. |
| `sa_suite_auto_update` | off | View/modify the persisted auto-update policy (opt-in switch, interval, release age, idle window, dryRun). |

Every write is fail-closed behind its own `expose*Tool` setting. Tool and settings routes are
registered only when the host provides those services.

## Plan gates and release age

- **Runtime dist-tag**: each package asks the registry for its configured tag, not a baked target.
- **Strictly newer**: equal or older targets are skipped; a member newer than the tag is reported
  (`INSTALLED_BEYOND_TAG`), never auto-downgraded.
- **Release age**: default 24h. If the tag target is too fresh, the highest older eligible
  candidate above installed is chosen; if none exists the member is skipped (`RELEASE_TOO_FRESH`).
- **Host compatibility**: candidate `engines.dsh` must satisfy the configured/detected host
  version; without a host version selection is refused (`HOST_VERSION_UNKNOWN`).
- **Major changes**: off by default; require explicit authorization.
- **Pins**: act as an upper ceiling. Installed above pin is reported as `PIN_DRIFT` only.
- **Integrity**: default requires a registry `dist.integrity` pin. Missing/malformed pins are
  refused before any write. Provenance absence is recorded as a tier; set
  `verifyProvenance: true` to make it fatal.

## Transaction and pure-delegation decision

Package writes use the launcher's `ctx.profileContext.packageManager` and run with
`shell: false`, array argv and a timeout. The chosen **pure-delegation** lane means the host
package manager owns `<profile>/package.json.lock` and download integrity enforcement; the stack
does not create a competing lock. Without a host package manager, package writes refuse with
`DELEGATION_REQUIRED`.

Phases: **proof** (source/integrity/provenance preflight) → **storage** (atomic snapshot of each
member version and bundle list under `$DSH_HOME/dsh-superagent-stack/<profile>/snapshots`) → **live** (ordered
steps and on-disk version read-back). Any failure writes a quarantine journal
State used to live at `<profile>/.dsh-superagent-stack`; on first access it is atomically moved to `$DSH_HOME/dsh-superagent-stack/<profile>` (writing a `.migrated-from-legacy` marker). If the move cannot complete, legacy snapshots stay readable.
(`$DSH_HOME/dsh-superagent-stack/<profile>/transactions`), restores from the snapshot, and never reports success.
Read-back distinguishes `DOWNGRADE_DETECTED` (below pre-operation version) from
`RESOLVED_VERSION_MISMATCH` (below requested target). Quarantined entries can be recovered
through `recoverQuarantined`. Source forms `file:`, `link:`, `workspace:`, local paths and URLs
are rejected.

## Automatic updates

Opt-in: `allowAutoUpdate` defaults to false and issues no timer/request in that state. When on,
the first check runs 30s after start, then every `checkIntervalMinutes`. It runs only after
`idleWindowMinutes` without activity, applies the same release-age/engine gates, and keeps
`dryRun: true` by default. Failures persist exponential backoff: 30m → 1h → 2h → 4h → 6h → 6h.
Only the four eligible stack members are auto-updated; state lives in
`$DSH_HOME/dsh-superagent-stack/<profile>/auto-update.json`. Policy changes via `sa_suite_auto_update` or the
settings surface persist in `$DSH_HOME/dsh-superagent-stack/<profile>/auto-policy.json` and restart the scheduler.

## Market is an optional read-only hint

No market package is declared or imported. `src/market-bridge.ts` probes a supplied same-origin
market only when `DSH_MARKET_ORIGIN` is set, reads `GET capabilities` and
`GET updates/summary`, and maps valid stable answers to non-binding hints. Missing plugin,
401/403, beta stability, schema drift, timeout or 5xx all degrade to registry-only. It never
calls market write routes; npm registry remains the sole version/integrity authority.

## Settings card

The client half renders a card in `plugins.bundle.config` keyed by the package name: header
`N/M ready`, member rows (tier badge, installed/activation/versions/action), and repair controls.
Routes:

| Route | Method | Answer |
| --- | --- | --- |
| `/dsh-superagent/status` | GET | `{ ok, report, repairEnabled }` |
| `/dsh-superagent/repair` | POST `{ "members": [] }` | `{ ok, results, restartRequired }` |

The repair route honours `exposeRepairTool` (403 when off). The host half also retains the last
five snapshots/policy state for operational diagnostics.

## Config

All fields are volatile. Unknown keys are rejected by `resolveConfig` and named in the error.

| Key | Default | Meaning |
| --- | --- | --- |
| `profileDir` | `''` | Explicit profile; otherwise discover via context / DSH_HOME. |
| `registry` / `registryUrl` | `npm` / `''` | Primary registry (npmmirror is automatic fallback); optional endpoint override. |
| `hostVersion` | `''` | Host version for engines gates; empty also checks `DSH_HOST_VERSION`/context. Unknown refuses guesses. |
| `probeTimeoutMs` / `cacheTtlMs` | `8000` / `300000` | Registry deadline and cache TTL; failures cache at most 15s. |
| `members` / `includeGovernance` | `[]` / `false` | Extra observable names and opt-in governance member. |
| `exposeStatusTool` / `exposePlanTool` | `true` / `true` | Read-only tools. |
| `exposeRepairTool` / `exposeApplyTool` / `exposeDowngradeTool` / `exposeRollbackTool` / `exposeAutoUpdateTool` | `false` | Write gates. |
| `installTimeoutMs` | `180000` | One package-manager run's deadline. |
| `allowAutoUpdate` / `checkIntervalMinutes` | `false` / `1440` | Opt-in scheduler and interval (1–1440). |
| `minimumReleaseAgeHours` / `idleWindowMinutes` | `24` / `5` | Release-age guard and idle gate. |
| `dryRun` / `allowMajor` | `true` / `false` | Safe apply default and major-change authorization. |
| `perMemberChannel` / `perMemberPin` | `{}` / `{}` | Runtime dist-tag per member and optional exact upper ceiling. |
| `requireIntegrity` / `verifyProvenance` | `true` / `false` | Registry integrity pin required; provenance absence fatal only when true. |

## Development

```console
npm run typecheck
npm run build
npm test
npm run verify
```

Layout: `src/index.ts` (wiring), `members.ts`, `versions.ts`, `registry.ts`, `plan.ts`,
`snapshot.ts`, `transaction.ts`, `repair.ts`, `autoUpdate.ts`, `market-bridge.ts`, `log.ts`,
`config.ts`, `tools.ts`, `routes.ts`, `client/index.ts`. Tests cover registry resolution,
planner gates, snapshots/transactions/rollback/recovery, redaction, scheduler backoff, market
degradation, tool gates and the card bundle.

## License

MIT
