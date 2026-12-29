# @drscrewdriver/dsh-superagent

**DeepSeek Harness 的 super agent 套装管理器。** 一行配置把自研 super agent 插件集声明为硬依赖，
逐成员回答三件事：**装没装、这个进程里激活没激活、有没有新版**，并按需修复。

它不是编排器：没有工单路由、没有端口契约、没有执行器；每个成员跑自己的运行时，本插件不碰成员代码。

## 成员

| 包 | 角色 | 声明的范围 |
| --- | --- | --- |
| `dsh-im-union` | inbound 入站源 | `^0.5.13` |
| `dsh-union-taskboard` | board 任务看板 | `^0.6.0` |
| `dsh-brief-sidebar` | brief 状态简报 | `^0.9.32` |
| `dsh-progress-union` | progress 进度聚合 | `^0.11.2` |

`dsh-superagent-governance` 目前**不在**成员里：它的 `engines.dsh` 精确枚举
`0.2.1-rc.1 .. 0.2.1-rc.5`，在更新的宿主上会被兼容性预检拒绝，列进来会让每次全新安装都是红的。
范围放宽后把 `includeGovernance` 打开，它就是第五个成员。

## 安装

```console
dsh plugin --profile <profile> add @drscrewdriver/dsh-superagent
```

本包依赖各成员，所以它们会一起装上。**装上 ≠ 激活**：启动器只把名字出现在
`<profile>/package.json → dsh.profile.bundles` 里的 bundle 挂起来。`sa_suite_status` 把这种
落差报成 `enabled/restart`，而不是当成成功。

## 工具

| 工具 | 默认 | 作用 |
| --- | --- | --- |
| `sa_suite_status` | 开 | 只读体检：每成员一行（已装 / 激活 / 最新 / 待办动作），附 `ok|warn|fail|skipped` 与 `N/M ready` 汇总。绝不写盘。 |
| `sa_suite_repair` | **关** | 补装缺失、升级过期、启用未激活。接受 `members: string[]`（空 = 全部）。默认关，因为往 profile 里写是用户该自己拍板的决定。 |

两个工具都带门控：没有 `tools` 服务的组合照样加载本行，只是零注册。

## 设置卡

浏览器半边在插件管理器的本插件页内渲染一张卡（`plugins.bundle.config`，按包名 key）：顶部一行
`N/M 就绪`，下面每个成员一行——档位徽标、名字与角色、已装版本、激活态、已装到最新，`warn`/`fail`
行带一个**修复**按钮，另有一个**全部修复**。

卡片自己不存状态，也不自己读盘：它通过两条同源路由问宿主半边。

| 路由 | 方法 | 回答 |
| --- | --- | --- |
| `/dsh-superagent/status` | GET | `{ ok, report, repairEnabled }` |
| `/dsh-superagent/repair` | POST `{ "members": [] }` | `{ ok, results, restartRequired }` |

两条路由只在宿主的 web server 服务存在时注册；缺席时卡片用一行说明自己降级，而不是画一张空表
让人误读成「全部正常」。修复路由与工具共用同一个开关：`exposeRepairTool: false` 时回答 403，
卡片随之禁用按钮并说明原因。修复改到 profile 时回答 `restartRequired`，卡片照实转述重启提示——
宿主不会被告知一个尚未生效的改动已经生效。
## 三态怎么读出来的

| 判定 | 数据源 | 为什么是这个源 |
| --- | --- | --- |
| installed | `<profile>/node_modules/<pkg>/package.json` | 唯一能在不 import 成员的前提下证明"代码在盘上"的证据。 |
| activated | `ctx.profileContext.startedBundles` | 活事实：这个进程真的挂起了哪些。启用但未挂载 ⇒ 报"重启宿主"。 |
| enabled | `<profile>/package.json → dsh.profile.bundles` | 持久意图；启动器只读这张表，所以修复也只写这张表。 |
| up-to-date | `https://registry.npmjs.org/<pkg>/latest` | 默认官方 registry（npmmirror 有滞后）。registry 不可达时降级成"未知"写在备注里，绝不把一行染红。 |

## 修复语义

* 包操作交给启动器给的调用（`ctx.profileContext.packageManager`），在 profile 目录内执行——
  走的是官方 CLI 同一条路径，不是私装。
* 启用 = 往 `dsh.profile.bundles` 追加，天然去重，跑第二次什么都不会变。
* 任何生效改动都会置 `restartRequired`；不假装能热加载 bundle。
* 逐个串行：两个包管理进程同时写一个 profile 会抢锁文件。

## 配置

字段全是 volatile（设置面可热改）：

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `profileDir` | `''` | 显式 profile；空则依次用 `ctx.profileContext`、`DSH_HOME/profiles/<DSH_PROFILE>`、唯一声明了 bundles 的 profile。 |
| `registry` / `registryUrl` | `npm` / `''` | 版本比对源，可指到镜像。 |
| `probeTimeoutMs` / `cacheTtlMs` | `8000` / `300000` | 单请求超时与答案复用；registry 卡住只会降级，不会把体检挂死。 |
| `members` | `[]` | 追加成员名（接在内置四个之后）。不存在的名字会变成红行而不是被吞掉。 |
| `includeGovernance` | `false` | 把 governance preset 重新算作第五个成员。 |
| `exposeStatusTool` / `exposeRepairTool` | `true` / `false` | 工具暴露开关。 |
| `installTimeoutMs` | `180000` | 单次包管理运行的时限。 |

## 开发

```console
npm run typecheck   # tsc --noEmit
npm run build       # src/ -> lib/
npm test            # node --test test/*.test.mjs
npm run verify      # build + test
```

目录：`src/index.ts`（入口与接线）、`src/suite.ts`（档位规则，纯函数）、`src/profile.ts`
（manifest 与已装版本读取，不 import 宿主）、`src/registry.ts`（带缓存与超时的探测）、
`src/repair.ts`（包管理与启用 bundle）、`src/tools.ts`（工具定义）、`src/members.ts`（成员表）、
`src/versions.ts`（SemVer 子集）、`src/config.ts`（schema）。

## 路线

* **真机冒烟**——把套装装进 profile，打开卡片，修复一个成员，重启，确认该行变成 `ok`。
* **governance 回归**——等 `dsh-superagent-governance` 放宽 `engines.dsh`。

## 许可

MIT
