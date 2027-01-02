# Changelog

## [Unreleased]

## 0.2.1-3 - 2027-01-02

- Move owned state from `<profile>/.dsh-superagent-stack` to `$DSH_HOME/dsh-superagent-stack/<profile basename>` (non-empty trimmed DSH_HOME wins, else `~/.dsh`). First access migrates the legacy tree atomically (rename; EXDEV copies to `.migrating-*` + rename) and writes `.migrated-from-legacy`; legacy snapshots stay readable when migration cannot complete. Adds `test/datadir.test.mjs`; the suite runs with a per-process temporary DSH_HOME (`--import ./test/setup-env.mjs`). 134 tests pass.
- Declare `dsh.dataDirs` v3 area `superagent-stack-state` (root dshHome, path dsh-superagent-stack, role config, credential/log excludes).


## 0.2.1-2 - 2026-12-30

- Rollback drill on the isolated real host showed that a bundle-only rollback refused with
  `DELEGATION_REQUIRED` when the host context supplied no package manager, even though no
  package install was needed. `rollbackSnapshot`/the entry now require a host package manager
  only when an installed version actually differs from the snapshot; restoring bundles alone
  works without it and still reports `restartRequired`. Version-changing rollback remains
  fail-closed. Verified by a new transaction regression (131 tests).

## 0.2.1-1 - 2026-12-30

- Fix real-host boot: `resolveConfig` now unwraps DSH >= 0.1.7 volatile live refs (`.get()`)
  for scalars, arrays and dicts instead of spreading a ref; smoke on isolated 0.3.0-rc.4 found
  the `members is not iterable` boot failure. Adds a live-ref regression test (130 tests).

## 0.2.1-0 - 2026-12-30

- Stack evolution after the 0.2.0 first release: runtime per-package dist-tag resolution with
  npm→npmmirror fallback and single-flight caching; pure planner with release-age, engines.dsh,
  major-change and pin-ceiling gates; atomic snapshots and transactional proof→storage→live
  apply with on-disk read-back, quarantine and rollback recovery; explicit exact downgrade;
  redacted bounded operation logs; opt-in auto-update scheduler with idle gate and persisted
  30m→6h backoff; optional read-only market hints that degrade to registry-only.
- New gated tools `sa_suite_plan`, `sa_suite_apply`, `sa_suite_downgrade`, `sa_suite_rollback`
  and `sa_suite_auto_update` (five new, seven total including status/repair). Unknown config
  keys now fail by name. README/README.zh describe the pure-delegation transaction lane:
  the host package manager owns the profile lock and download integrity; the stack refuses
  package writes without it.

## 0.2.0 - 2026-12-29

- First public release of the super agent suite manager. Declares `engines.dsh` `>=0.2.0-0 <0.5.0-0` in both manifests and publishes to the `latest` tag.

## 0.1.0-rc.1 - 2026-12-09

Client half: the settings card, and the two routes it reads.

### Added
- Browser half (`src/client/index.ts`): one health card in `plugins.bundle.config`, keyed by the
  package name. Header `N/M ready`, one row per member (tier badge, role, installed version,
  activation, installed to latest), a per-row Repair button on `warn`/`fail` and Repair all.
  Ten locale dictionaries (`en zh ja ko fr de it ru es pt`), one stylesheet inserted at apply
  time under `style[data-plugin]`, and three explicit states: `unavailable` (no routes yet),
  `error` (a route failed) and `ready`.
- Host routes (`src/routes.ts`): `GET /dsh-superagent/status` and `POST /dsh-superagent/repair`,
  exact-path registrations on the host web server, disposed with the plugin fiber. The repair
  body is capped at 64 KiB and validated as a name list.
- Tests: `test/routes.test.mjs` (methods, content type, switch, body cap, member list) and
  `test/client.test.mjs` (bundle id, slot key, style insert, ten-language key parity, every class
  defined, no top-level declarations in the bundle).

### Changed
- `apply` injects `webServer` as well as `tools`; either may be absent, and absence registers
  nothing rather than failing the row.
- `exposeRepairTool` now governs both repair surfaces (tool and card), so the two cannot
  disagree about whether a change is allowed.
## 0.1.0-rc.0 - 2026-12-09

First cut of the host half. No client half yet (see Roadmap in the README).

### Added
- Suite membership as code (`src/members.ts`): the four approved members with bounded pins;
  `dsh-superagent-governance` is addressable but skipped until `includeGovernance` is enabled
  (its `engines.dsh` still enumerates 0.2.1-rc.1..rc.5 exactly).
- Health check (`src/suite.ts`): `installed` / `enabled` / `activated` / `up-to-date` per member,
  mapped to `ok|warn|fail|skipped` plus an `N/M ready` summary that counts clean rows only.
- Profile reader (`src/profile.ts`): `ctx.profileContext` first, then `DSH_HOME`/profiles
  discovery that refuses to guess between several candidates; bundle enable is idempotent.
- Registry probe (`src/registry.ts`): per-request deadline, TTL cache, npm default with
  npmmirror/endpoint override; failures degrade to "unknown", never to a red row.
- Repair path (`src/repair.ts`): installs/updates through the launcher's package-manager
  invocation, enables bundles through the manifest the launcher reads, reports
  `restartRequired` instead of simulating a hot reload.
- Tools (`src/tools.ts`): `sa_suite_status` (on) and `sa_suite_repair` (off by default), both
  gated on the `tools` service so hosts without it register nothing.
- Locales (`locale/en.json`, `locale/zh.json`) and bilingual READMEs.

### Notes
- 47 assertions across 9 suites; `npm run verify` = build + test.
- The client settings card is intentionally not in this slice.
