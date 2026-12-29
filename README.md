# @drscrewdriver/dsh-superagent

**Super agent suite manager for DeepSeek Harness.** One row that declares the self-hosted
super agent plugin set as hard dependencies, tells you *per member* whether it is installed,
active in the running host, and up to date — and repairs the gaps on request.

It is not an orchestrator. There is no routing, no port contract, no executor: every member
keeps its own runtime, and this plugin never touches a member's code.

## Membership

| Package | Role | Declared range |
| --- | --- | --- |
| `dsh-im-union` | inbound | `^0.5.13` |
| `dsh-union-taskboard` | board | `^0.6.0` |
| `dsh-brief-sidebar` | brief | `^0.9.32` |
| `dsh-progress-union` | progress | `^0.11.2` |

`dsh-superagent-governance` is **not** a member right now. Its `engines.dsh` enumerates
`0.2.1-rc.1 .. 0.2.1-rc.5` exactly, so the compatibility preflight refuses it on a newer
host; declaring it would make every fresh install start red. Flip
`includeGovernance: true` once its range is widened, and it becomes the fifth member.

## Install

```console
dsh plugin --profile <profile> add @drscrewdriver/dsh-superagent
```

The package depends on the members, so they arrive with it. Being installed is **not** the
same as being active: the launcher activates a bundle only when its name is in
`<profile>/package.json → dsh.profile.bundles`. `sa_suite_status` reports that difference
as `enabled/restart` instead of claiming success.

## Tools

| Tool | Default | What it does |
| --- | --- | --- |
| `sa_suite_status` | on | Read-only report: one row per member (installed / active / latest / action) plus `ok|warn|fail|skipped` and an `N/M ready` header. Never writes. |
| `sa_suite_repair` | **off** | Installs a missing member, updates an outdated one, or enables an inactive one. Accepts `members: string[]` (empty = all). Off by default because writing into a profile is a decision the user should make. |

Both tools are gated: on a host without a `tools` service the row still loads and simply
registers nothing.

## Settings card

The browser half renders one card on this plugin's own page in the Plugins manager
(`plugins.bundle.config`, keyed by the package name): a header with `N/M ready`, then one row per
member - tier badge, name and role, installed version, activation, installed to latest - with a
**Repair** button on `warn`/`fail` rows and one **Repair all** control.

The card holds no state of its own. It asks the host half over two same-origin routes:

| Route | Method | Answer |
| --- | --- | --- |
| `/dsh-superagent/status` | GET | `{ ok, report, repairEnabled }` |
| `/dsh-superagent/repair` | POST `{ "members": [] }` | `{ ok, results, restartRequired }` |

Both routes exist only while the host's web-server service is present; without it the card says
so in one line instead of drawing an empty table that would read as all clear. The repair route
obeys the same switch as the tool: `exposeRepairTool: false` answers 403, and the card disables
its buttons and names the switch. A repair that changed the profile reports `restartRequired`,
and the card repeats the restart notice - the host is never told a change took effect when it
has not.
## How the three verdicts are read

| Verdict | Source | Why that source |
| --- | --- | --- |
| installed | `<profile>/node_modules/<pkg>/package.json` | The only thing that proves the code is on disk, without importing it. |
| activated | `ctx.profileContext.startedBundles` | The live truth: what this process actually booted. Enabled-but-not-started is reported as "restart the host". |
| enabled | `<profile>/package.json → dsh.profile.bundles` | Persisted intent; the launcher reads exactly this list, which is why repair writes exactly this list. |
| up to date | `https://registry.npmjs.org/<pkg>/latest` | Official registry by default (npmmirror lags). Unreachable registry degrades to "unknown" in the note, never to a red row. |

## Repair semantics

* Package work is delegated to the invocation the launcher supplied
  (`ctx.profileContext.packageManager`), run inside the profile directory — the same code
  path the official CLI uses, not a private install.
* Enabling appends to `dsh.profile.bundles` and is idempotent, so a second run changes nothing.
* Every effective change sets `restartRequired`; nothing pretends to hot-load a bundle.
* Repairs run sequentially: two package-manager runs against one profile would race its
  lockfile.

## Config

All fields are volatile (live-editable from the settings surface):

| Key | Default | Meaning |
| --- | --- | --- |
| `profileDir` | `''` | Explicit profile; empty = discover via `ctx.profileContext`, then `DSH_HOME/profiles/<DSH_PROFILE>`, then the only profile that declares bundles. |
| `registry` / `registryUrl` | `npm` / `''` | Version-comparison source, with an endpoint override for mirrors. |
| `probeTimeoutMs` / `cacheTtlMs` | `8000` / `300000` | Per-request deadline and answer reuse; a stalled registry degrades, it never hangs the check. |
| `members` | `[]` | Extra member names, appended after the built-in four. An unknown name becomes a red row. |
| `includeGovernance` | `false` | Re-add the governance preset as a fifth member. |
| `exposeStatusTool` / `exposeRepairTool` | `true` / `false` | Tool exposure. |
| `installTimeoutMs` | `180000` | One package-manager run's deadline. |

## Development

```console
npm run typecheck   # tsc --noEmit
npm run build       # src/ -> lib/
npm test            # node --test test/*.test.mjs
npm run verify      # build + test
```

Layout: `src/index.ts` (entry + wiring), `src/suite.ts` (tier rules, pure), `src/profile.ts`
(manifest + installed reads, no host imports), `src/registry.ts` (cached, deadline-bounded
probe), `src/repair.ts` (package-manager + bundle enable), `src/tools.ts` (definitions),
`src/members.ts` (membership), `src/versions.ts` (SemVer subset), `src/config.ts` (schema),
`src/routes.ts` (the card's two routes), `src/client/index.ts` (the card bundle).

## Roadmap

* **Real-machine smoke** — install the suite into a profile, open the card, repair a member,
  restart, and confirm the row turns `ok`.
* **Governance re-admission** — once `dsh-superagent-governance` widens `engines.dsh`.

## License

MIT
