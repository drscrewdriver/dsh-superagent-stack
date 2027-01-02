# @drscrewdriver/dsh-superagent-stack

**DeepSeek Harness 的 super agent 套件管理器。** 一行声明自研 super agent 插件集，逐成员报告
已安装 / 已激活 / 是否有新版，预览运行时 dist-tag 更新计划，通过宿主包管理器事务化执行，
可从快照回滚，并可选启用带发布龄门禁的自动更新。它不是 agent 编排器，也不改成员插件代码。

## 成员与基线（0.2.1-2）

| 包 | 角色 | 依赖上限 | 运行时解析通道 |
| --- | --- | --- | --- |
| `dsh-im-union` | inbound | `^0.6.65` | `latest`（可用 `perMemberChannel` 覆盖） |
| `dsh-union-taskboard` | board | `^0.16.4` | `latest`（拓扑上先 progress-union） |
| `dsh-brief-sidebar` | brief | `^0.9.90` | `latest` |
| `dsh-progress-union` | progress | `^0.26.53` | `latest` |

pin 是上限/基线，不是强制降级目标。更新器在运行时逐包解析 dist-tag，只选择严格高于已装的版本，
且候选 `engines.dsh` 必须接受当前宿主。`next`/`beta` 可能反而低于 `latest`，因此不写死。
`dsh-superagent-governance` 仍通过 `includeGovernance` 选择性加入。

## 安装与升级

```console
dsh plugin --profile <profile> add @drscrewdriver/dsh-superagent-stack
```

包将四个成员声明为依赖。装上不等于激活：只有名字位于
`<profile>/package.json → dsh.profile.bundles` 时宿主才引导该成员；状态中的
`enabled/restart` 正是这个差异。

## 工具（全部有门控）

| 工具 | 默认 | 作用 |
| --- | --- | --- |
| `sa_suite_status` | 开 | 只读逐成员 installed / active / latest / tier / action 报告。 |
| `sa_suite_repair` | 关 | 旧修复路径：安装、按 pin 更新或启用成员。 |
| `sa_suite_plan` | 开 | 只读更新计划：拓扑顺序、dist-tag 目标、发布龄与 engines 门禁、integrity pin、跳过原因；配置 `DSH_MARKET_ORIGIN` 时附加非约束市场线索。 |
| `sa_suite_apply` | 关 | 通过宿主 `packageManager` 事务化执行计划；除非显式 false，`dryRun` 仍为 true。 |
| `sa_suite_downgrade` | 关 | 显式精确版本降级；跨大版本需要 `allowMajor: true`（自动计划还需配置 `allowMajor`）。 |
| `sa_suite_rollback` | 关 | 恢复最近/指定快照：重装记录的版本并恢复 `dsh.profile.bundles`。 |
| `sa_suite_auto_update` | 关 | 查看/修改持久化自动更新策略（opt-in 开关、间隔、发布龄、空闲窗、dryRun）。 |

每个写工具都在各自的 `expose*Tool` 设置后 fail-closed。工具/路由仅在宿主提供对应服务时注册。

## 计划门禁与发布龄

- **运行时 dist-tag**：每包询问注册表配置的通道，不烘死目标版本。
- **必须严格更新**：等于或低于已装的候选跳过；已装高于 tag 目标时报告
  `INSTALLED_BEYOND_TAG`，绝不自动降级。
- **发布龄**：默认 24 小时。tag 目标太新时选择高于已装的最高且合格旧候选；不存在则跳过
  （`RELEASE_TOO_FRESH`）。
- **宿主兼容**：候选 `engines.dsh` 必须满足配置/探测到的宿主版本；拿不到宿主版本即拒绝猜测
  （`HOST_VERSION_UNKNOWN`）。
- **跨大版本**：默认关闭，需显式授权。
- **pin**：仅作上限。已装高于 pin 只报告 `PIN_DRIFT`。
- **完整性**：默认要求注册表 `dist.integrity` pin；缺失/畸形在任何写入前拒绝。provenance
  缺失只记录 tier，设 `verifyProvenance: true` 才升级为拒绝。

## 事务与纯委派决议

包写入使用启动器传入的 `ctx.profileContext.packageManager`，`shell: false`、数组 argv、
带超时。选择的**纯委派**路线表示宿主包管理器持有 `<profile>/package.json.lock` 并负责下载
完整性，stack 不创建竞争锁。没有宿主包管理器时包写入以 `DELEGATION_REQUIRED` 拒绝。

阶段：**proof**（来源/integrity/provenance 预检）→ **storage**（在
`$DSH_HOME/dsh-superagent-stack/<profile>/snapshots` 原子记录各成员版本与 bundle 列表）→ **live**（有序步骤并
从磁盘读回版本）。任何失败写入隔离日志（`$DSH_HOME/dsh-superagent-stack/<profile>/transactions`）、从快照
状态原先位于 `<profile>/.dsh-superagent-stack`，首次访问时原子迁到 `$DSH_HOME/dsh-superagent-stack/<profile>`（写入 `.migrated-from-legacy` 标记）；迁移无法完成时旧快照仍可只读回退。
回滚，绝不谎报成功。读回区分 `DOWNGRADE_DETECTED`（低于操作前版本）与
`RESOLVED_VERSION_MISMATCH`（低于请求目标）。隔离记录可由 `recoverQuarantined` 恢复。
`file:`、`link:`、`workspace:`、本地路径与 URL 来源一律拒绝。

## 自动更新

默认关闭（opt-in）：关闭时没有定时器也没有请求。打开后启动 30 秒首查，随后按
`checkIntervalMinutes`。必须静默 `idleWindowMinutes` 才运行，沿用发布龄/engines 门禁，且
`dryRun` 默认 true。失败退避持久化：30m → 1h → 2h → 4h → 6h → 6h。只自动处理四个合格成员；
状态在 `$DSH_HOME/dsh-superagent-stack/<profile>/auto-update.json`，策略在 `auto-policy.json`，修改后重启调度器。

## 市场只是可选只读线索

不声明也不 import 任何市场包。仅当设置 `DSH_MARKET_ORIGIN` 时，`src/market-bridge.ts`
才读取同源市场的 `GET capabilities` 与 `GET updates/summary`，把稳定且符合 schema 的答案
映射为非约束线索。未装、401/403、beta、schema 漂移、超时或 5xx 全部退回 registry-only。
它从不调用市场写接口；npm registry 永远是版本与 integrity 的唯一权威。

## 设置卡

客户端在 `plugins.bundle.config` 渲染插件自身页面的健康卡：`N/M ready` 头部、成员行
（tier 徽标、安装/激活/版本/操作）与修复按钮。当前同源路由：

| 路由 | 方法 | 应答 |
| --- | --- | --- |
| `/dsh-superagent/status` | GET | `{ ok, report, repairEnabled }` |
| `/dsh-superagent/repair` | POST `{ "members": [] }` | `{ ok, results, restartRequired }` |

修复路由服从 `exposeRepairTool`（关时 403）。宿主半还保留最近五个快照及策略状态供诊断。

## 配置

全部字段 volatile；`resolveConfig` 拒绝未知键并在错误里点名。

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `profileDir` | `''` | 显式 profile；否则经 context / DSH_HOME 发现。 |
| `registry` / `registryUrl` | `npm` / `''` | 主注册表（npmmirror 自动兜底）与可选端点覆盖。 |
| `hostVersion` | `''` | engines 门禁用宿主版本；空时也查 `DSH_HOST_VERSION`/context；未知拒绝猜。 |
| `probeTimeoutMs` / `cacheTtlMs` | `8000` / `300000` | 注册表超时与缓存；错误最多缓存 15 秒。 |
| `members` / `includeGovernance` | `[]` / `false` | 额外可观测名称与治理成员开关。 |
| `exposeStatusTool` / `exposePlanTool` | `true` / `true` | 只读工具。 |
| `exposeRepairTool` / `exposeApplyTool` / `exposeDowngradeTool` / `exposeRollbackTool` / `exposeAutoUpdateTool` | `false` | 写入门控。 |
| `installTimeoutMs` | `180000` | 单次包管理器超时。 |
| `allowAutoUpdate` / `checkIntervalMinutes` | `false` / `1440` | opt-in 调度器与间隔（1–1440）。 |
| `minimumReleaseAgeHours` / `idleWindowMinutes` | `24` / `5` | 发布龄与空闲门禁。 |
| `dryRun` / `allowMajor` | `true` / `false` | 安全执行默认与跨大版本授权。 |
| `perMemberChannel` / `perMemberPin` | `{}` / `{}` | 逐成员运行时通道与可选精确上限。 |
| `requireIntegrity` / `verifyProvenance` | `true` / `false` | 强制 integrity pin；provenance 缺失只在 true 时致命。 |

## 开发

```console
npm run typecheck
npm run build
npm test
npm run verify
```

布局：`src/index.ts`（接线）、`members.ts`、`versions.ts`、`registry.ts`、`plan.ts`、
`snapshot.ts`、`transaction.ts`、`repair.ts`、`autoUpdate.ts`、`market-bridge.ts`、`log.ts`、
`config.ts`、`tools.ts`、`routes.ts`、`client/index.ts`。

## License

MIT
