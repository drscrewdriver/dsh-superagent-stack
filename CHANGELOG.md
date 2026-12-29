# Changelog

## [Unreleased]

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
