# DSH Factory 基本设计

依据 2026-12-23 的《多Creator契约设计》，把设计收敛成当前可落地的第一版：
两个可独立发布的库包（contract / core）+ 一个可安装的 DSH Host 插件（根包）。

## 目标

**北极星**：第三方 Creator 只依赖契约包，就能被装了 factory 的 DSH 发现、校验、
按优先级激活，并在同一资源上排队执行；没有装 factory 时，它仍能当普通 DSH 插件使用。

角色与边界：

| 角色 | 是谁 | 入口 | 能做什么 | 不能做什么 |
|---|---|---|---|---|
| Factory 用户 | 装插件的人 | `dsh plugin install` / Plugin Manager | 安装/卸载 bundle；通过配置启用 Creator | 不需要写 Creator 代码 |
| Creator 作者 | 第三方或自己 | 依赖 contract 包 | 声明 `creatorManifest`、实现 `activate`、只通过 `CreatorContext` 操作资源 | 拿不到 Cordis `Context`、队列实例、其他 Creator 的配置或命名空间 |
| Host 插件 | 根包 `@morning-start/dsh-factory` | DSH Host 行 `dsh-factory` | 发现/注册、校验、排序、激活、逆序回收；把 DSH 能力适配成 `HostServices` | 不直接实现队列与状态机（在 core 里） |
| Core | `@morning-start/dsh-factory-core` | 被 Host 插件 import | ResourceQueue、CreatorRegistry、CreatorContext 工厂 | 不 import Cordis/DSH；不启动进程、不写磁盘 |

## 包与依赖方向

```
@morning-start/dsh-factory               根包，DSH bundle，Host 行 `dsh-factory`
   ├── @morning-start/dsh-factory-core         队列 / Registry / Context 工厂
   │      └── @morning-start/dsh-factory-contract
   └── @morning-start/dsh-factory-contract     类型 + 纯函数 + testing

第三方 Creator  ──依赖──▶  @morning-start/dsh-factory-contract   （只依赖契约，不依赖 core）
```

- `contract` 没有 `dsh.bundle`、零运行时依赖、零状态；第三方放进 `dependencies` 不会被 `dsh plugin` 当成可激活插件。
- `core` 是纯 Node 库，通过 `HostServices` 适配器与 DSH 解耦；单测不需要启动 DSH。
- 根包是唯一面向用户的 bundle（当前 `index.js` 仍是空壳，Host 接线在下一批）。

## 主流程

1. 发现 / 注册：`registry.register({ manifest, activate })` → `validateManifest` → 状态 `discovered`。
2. 激活：`activateAll()` 按 `(priority ?? 100, id)` 排序；`requires` 缺宿主能力 → `failed(CAPABILITY_UNAVAILABLE)`；
   `configSchema(rawConfig)` 校验配置 → 构造 `CreatorContext` → 调用 `activate(ctx, config)`。
3. 运行：Creator 通过 `ctx.resources.read/write` 进入按 key 分桶的串行队列；
   `ctx.tools.register` 走 `tools` 队列并自动加 `<creatorId>.` 前缀；`ctx.on` 由宿主登记并自动回收。
4. 回收：`disposeAll()` 按激活的逆序调用 `handle.deactivate()`，随后释放该 Creator 的工具与事件监听。
   单个 Creator 抛错只记在它自己的状态上，不影响其他 Creator；重复调用幂等。

## 批次与状态

| 批次 | 内容 | 状态 |
|---|---|---|
| 0 | 项目初始化（bundle 骨架、locale、market、README、checks） | 完成 |
| 1 | workspace + `@morning-start/dsh-factory-contract`：类型、校验、key 规则、testing mock + 单测 | 完成（12 项测试） |
| 2 | `@morning-start/dsh-factory-core`：ResourceQueue、CreatorRegistry、createCreatorContext + 单测 | 完成（24 项测试；纯库，未接 DSH） |
| 3 | 根包接 DSH：HostServices 适配器、`dsh-factory` 服务、发现/注册两条路径、真实 Creator 冒烟 | 未开始 |
| 4 | 一个现有 Creator 试点 + 无 factory 降级路径 | 未开始 |
| 5 | 发布 contract → core → factory（本次不发布） | 未开始 |

## v1 明确不做

- 跨 key 事务（`resources.transaction`）与锁排序：先禁止嵌套入队（`QUEUE_NESTED`），把死锁面关掉。
- 读并发 / RWLock：v1 所有资源任务按 key 串行。
- 同优先级跨 Creator 轮转（公平性）：v1 同优先级 FIFO，按 `creatorId` 诊断可见即可。
- 运行中任务强制取消：`timeoutMs` 只拒绝调用方，队列槽位要等 `run` 真正结束才释放。
- 设置页 / Client 半边、热重载里的运行时重放、多 profile 共享状态。

## 文档索引

- [Creator 契约（01-contract）](01-contract.md)：manifest 字段、能力集、CreatorContext、key 规则、错误码、版本策略、testing。
- [队列与生命周期（02-orchestration）](02-orchestration.md)：ResourceQueue 语义、Registry 状态机、HostServices 适配、发现路径与待验证项。
- [决策记录（03-decisions）](03-decisions.md)：包名、pnpm workspace（不用 Turborepo）、契约版本等。

## 相关文件

- 设计来源：对话导出 `.dsh-chat/exports/多Creator契约设计-20261223-2122.md`（不入库，仅本机参考）
- 实现：`packages/contract/src/`、`packages/core/src/`
