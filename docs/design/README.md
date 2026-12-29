# DSH Factory 基本设计

依据 2026-12-23 的《多Creator契约设计》，收敛成当前落地的形态：
**一个 SDK 包**（契约 + 编排核心 + 托管/降级胶水）加一个可安装的 DSH Host 插件（根 bundle）。
源码保持这两层；SDK 现阶段是 private 包，不单独发布，随插件 tarball 内置（D-018）。

## 目标

**北极星**：第三方 Creator 只依赖一个 SDK 包，写一次业务代码（manifest + activate），
就能在装了 factory 的 DSH 里被自动接管、共享队列与 Registry；没装 factory 时由 SDK
自己在本地起编排照常运行。Creator 作者不需要判断用户装没装 factory。

## 角色与边界

| 角色 | 是什么 | 入口 | 能做什么 | 不能做什么 |
|---|---|---|---|---|
| Factory 用户 | 装插件的人 | `dsh plugin install` / Plugin Manager | 安装/卸载 bundle | 不需要写 Creator 代码 |
| Creator 作者 | 第三方或自己 | 依赖 SDK 包 | 声明 `creatorManifest`、实现 `activate`、用 `defineCreatorPlugin` 导出插件；只通过 `CreatorContext` 操作资源 | 拿不到 Cordis `Context`、队列实例、其他 Creator 的配置或命名空间 |
| SDK | `@morning-start/dsh-factory-sdk` | Creator 与 Host 插件共同依赖 | `./contract` 协议（类型 + 校验 + testing 规则）；`./core` 编排（ResourceQueue、CreatorRegistry、Context 工厂）；`defineCreatorPlugin` 运行时自动选托管或本地降级；`./common` 与实现类无关的公共能力 | 不自己激活；不 import Cordis 运行时；`common` 不 import 类契约 / 宿主 / 产品 |
| Host 插件 | 根包 `@morning-start/dsh-factory` | DSH Host 行 `dsh-factory` | 提供 `dsh-factory` 服务（共享 Registry + Queue + HostServices 适配）；发现/注册 Creator | 不重复实现队列与状态机（都用 SDK 的 core） |

## 包与依赖方向（2 层，1 个发布物）

```
@morning-start/dsh-factory                根包，DSH bundle，Host 行 `dsh-factory`（接线在批次 3）
   └── @morning-start/dsh-factory-sdk     唯一库包（private，暂不单独发布；构建后随插件 tarball 内置）
         ├─ ./contract   协议：类型 + 纯函数（validateManifest、qualifyKey…）+ 规则
         ├─ ./core       编排：ResourceQueue、CreatorRegistry、createCreatorContext
         ├─ ./testing    createMockContext + validateManifest
         ├─ ./common     公共能力：npm 发布 / 仓库 / 市场机制 / 隐私 / 规则引擎 / 模板 / fs
         └─ 根入口        defineCreatorPlugin（DSH 插件三面：name / Config / apply）

第三方 Creator ──依赖──▶ @morning-start/dsh-factory-sdk（SDK 单独发布后才可从 npm 安装）
```

契约仍是 SDK 里的一条显式子路径：只要协议层的第三方可以 `import type` 自 `./contract`，
不会被编排代码污染；但发布单位是一个包，版本一起走。

## 主流程

1. 注册：`registry.register({ manifest, activate })` → `validateManifest` → 状态 `discovered`。
2. 激活：`activateAll()` 按 `(priority ?? 100, id)` 排序；`requires` 缺宿主能力 → `failed(CAPABILITY_UNAVAILABLE)`；
   `configSchema(rawConfig)` 校验配置 → 构造 `CreatorContext` → 调用 `activate(ctx, config)`。
3. 运行：Creator 通过 `ctx.resources.read/write` 进入按 key 分桶的串行队列；
   `ctx.tools.register` 走 `tools` 队列并自动加 `<creatorId>.` 前缀；`ctx.on` 由宿主登记并自动回收。
4. 回收：`disposeAll()` 按激活的逆序调用 `handle.deactivate()`，随后释放工具与事件监听。
   单个 Creator 抛错只记在它自己的状态上，不影响其他 Creator；重复调用幂等。

### 双路径：`defineCreatorPlugin(manifest, activate)`

Creator 只写：

```ts
export const { name, Config, inject, apply } = defineCreatorPlugin(creatorManifest, activate)
```

`Config` 是按 Cordis 要求包装的 Standard Schema 透传（校验仍由 core 的 `manifest.configSchema` 做一次）；
`inject` 在 `requires` 含 `tools` 时是 `['tools']`，要跟其他三个面一起重新导出（漏了也有 apply 内的
`ctx.inject(['tools'])` 兜底）。`apply(ctx, rawConfig)` 内部自动判断：

- `ctx.get('dsh-factory')` 有服务（用户装了 factory）→ `factory.register({ manifest, activate, config })`，
  用 factory 的共享 Queue / Registry / Context；`ctx.effect` 挂上注销 disposer。
- 没有 → `createLocalHostServices(ctx, manifest, rawConfig)` 把当前 Cordis ctx 适配成 `HostServices`，
  用同一个 core 起本地 `ResourceQueue` + `CreatorRegistry`，`activateAll()` 激活；
  卸载时 `disposeAll()`。仍走同一套工具前缀、事件回收、能力检查、生命周期。
- 两条路通过 Cordis `ctx.inject(['dsh-factory'], …)` **反应式切换**：factory 后出现 → 停本地、注册进工厂；
  factory 消失而 Creator 仍活跃 → 回到本地；Creator 自己卸载 → 只清理。

**边界**：降级模式保证“这个 Creator 自己”的编排；**跨 Creator 的协调（共享队列、统一 Registry、
激活顺序）需要装了 factory**。没装时每个 Creator 各自有本地运行时。`defineCreatorPlugin` 选项
`fallback: false` 可关闭降级（无 factory 时打 warn 并跳过）。

## 批次与状态

| 批次 | 内容 | 状态 |
|---|---|---|
| 0 | 项目初始化（bundle 骨架、locale、market、README、checks） | 完成 |
| 1 | 契约：类型、校验、key 规则、testing mock + 单测（原独立包） | 完成（12 项测试） |
| 2 | 编排：ResourceQueue、CreatorRegistry、createCreatorContext + 单测（原独立包） | 完成（24 项测试） |
| 2.5 | 合并 contract + core 为 `@morning-start/dsh-factory-sdk`；新增 `defineCreatorPlugin` 托管/降级双路径 + 单测 | 完成（+5 项） |
| 3 | 根包接 DSH：`createFactoryService` 提供 `dsh-factory` 服务、per-Creator HostServices、`ctx.inject` 反应式切换、真实 DSH sandbox 冒烟（smoke Creator，含无 `inject` 兜底） | 完成（共 62 项测试） |
| 4 | 现有 Creator 试点：`dsh-plugin-creator` 接入 `defineCreatorPlugin`（工具/guard 改写、契约生成与 smoke 同步改）+ 有/无 factory 两个真实 sandbox 验证 | 完成（改动已并入 `creators/plugin-creator`，见 04） |
| 4.5 | 两个参考 Creator **拆进根插件**：`creators/plugin-creator`、`creators/magpie-creator`，各自挂在自己的 preset（`DSH Creator` / `Magpie Creator`），不覆盖官方预设；均走 `defineCreatorPlugin` 并做真实 sandbox 验证 | 完成（见 05） |
| 4.6 | SDK 拆出独立半：`workflow/*`、`infra/*`、`report` + 边界测试；creator lib 变 shim；`testing` 加 conformance 套件 | 完成（见 D-012） |
| 4.7 | bundle scheme 参数化下沉 SDK（模板/预设/workflow 模板由 wrapper 注入）；magpie repo/privacy 并入 SDK；`dsh_project_check` 走 `createReport`、`dsh_plugin_check` 加 `creator:conformance` | 完成（见 D-014） |
| 4.8 | 抽公共能力层 `common/*`：npm 发布、仓库、市场机制、隐私、规则引擎、模板与 fs；边界测试守公共层为叶子 | 完成（见 D-015） |
| 4.9 | SDK 边界校正：DSH 专属 workflow 工具全部回到 `creators/plugin-creator/lib`，SDK 只留契约 / 编排 / common；删除 `./workflow/*`、`./infra/*` exports，creator 改为从 `common/*` 取通用机制 | 完成（见 D-016） |
| 5 | 发布插件（SDK 保持 private，随插件 tarball 内置；暂不单独发布 SDK） | 未开始 |

## v1 明确不做

- 跨 key 事务（`resources.transaction`）与锁排序：先禁止嵌套入队（`QUEUE_NESTED`），把死锁面关掉。
- 读并发 / RWLock：v1 所有资源任务按 key 串行。
- 同优先级跨 Creator 轮转（公平性）：v1 同优先级 FIFO，按 `creatorId` 诊断可见即可。
- 运行中任务强制取消：`timeoutMs` 只拒绝调用方，队列槽位要等 `run` 真正结束才释放。
- 设置页 / Client 半边、热重载里的运行时重放、多 profile 共享状态。
- 无 factory 时的跨 Creator 共享队列（降级为每个 Creator 本地运行时）。

## 文档索引

- [Creator 契约（01-contract）](01-contract.md)：manifest 字段、能力集、CreatorContext、key 规则、错误码、版本策略、testing。
- [队列、生命周期与双路径（02-orchestration）](02-orchestration.md)：ResourceQueue 语义、Registry 状态机、HostServices 适配、defineCreatorPlugin、发现路径与待验证项。
- [决策记录（03-decisions）](03-decisions.md)：包名与合并、pnpm workspace（不用 Turborepo）、协议版本等。
- [Creator 试点：dsh-plugin-creator（04-pilot）](04-pilot-plugin-creator.md)：改了什么、工具名变化、真实 sandbox 验证、待决问题。
- [Magpie Creator 迁移与接入（05）](05-migrate-magpie-creator.md)：迁入后的 7 个工具、mock 测试改造、真实 sandbox 验证、遗留。

## 相关文件

- 设计来源：对话导出 `.dsh-chat/exports/多Creator契约设计-20261223-2122.md`（不入库，仅本机参考）
- 实现：`packages/sdk/src/`（`contract/`、`core/`、`dsh/`）、`packages/sdk/test/`
- 内置 Creator 工具包在根 bundle 内：`creators/plugin-creator`（原 0.9.0 @ `59a7af8`，含试点 `33e4ad2` 的改动；preset `plugin-creator` / DSH Creator）、`creators/magpie-creator`（原 0.5.2 @ `b854da0`；preset `magpie` / Magpie Creator）；`tmp/refs/` 的克隆已删除
