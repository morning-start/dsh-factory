# 03 · 决策记录

每条：编号 / 定案 / 影响面 / 被取代的方案。数字越小越早确定。

## D-001 不用 Turborepo；用 pnpm workspace + Node 测试运行器

- **定案**：根 `pnpm-workspace.yaml` 只包含 `packages/*`；根脚本 `build` / `test` 用
  `pnpm --filter "./packages/*" run …`；SDK 库包用 `tsc` 编译到 `dist/`，测试用 `node --test`。
- **为什么**：当前只有 1 个很小的库包（SDK，内含 contract + core）+ 1 个根 bundle，没有多阶段构建图或长耗时任务；
  Turborepo 的增量缓存/任务图现在换不来可见收益，反而多一层配置与远程缓存话题。
- **何时重看**：包数量明显变多（例如 ≥5 个可发布包）、出现多阶段构建 / 代码生成 / 较长测试，
  或者需要按变更范围只跑受影响包时，再引入；届时迁移成本很低（保留同样的 `build`/`test` 脚本契约即可）。

## D-002 子包命名与发布物：SDK 一个库包 + 根 bundle

- **定案**：所有包在 `@morning-start` scope 下。发布物两个：
  `@morning-start/dsh-factory-sdk`（契约 + 核心 + 双路径胶水）与 `@morning-start/dsh-factory`（Host 插件 bundle，依赖 SDK）。
- **背景**：设计文档写的是 `@dsh-factory/contract`、`@dsh-factory/core`；npm 上 `dsh-factory` 已被占用，作者其余插件都在 `@morning-start` scope 下。
  随后讨论决定把契约与核心合并为一个 SDK 包（见 D-009），取代了先前的 contract/core 两个独立库包（见 D-008）。
- **影响**：第三方 Creator 在 `dependencies` 里只写 `@morning-start/dsh-factory-sdk`；`@dsh-factory/*` scope 留作以后再说。

## D-003 契约协议版本从 `1.0` 起步；SDK 包暂为 `0.1.0`

- **定案**：`CONTRACT_VERSION = '1.0'`；`isContractVersionSupported` 按主版本比较；协议版本与 npm 包版本暂不强制联动。
  SDK 包（合并后）`version: 0.1.0`，尚未正式发布；首次正式发布时再定 semver 策略（0.x 期间只承诺当前开发语义）。
- **影响**：`manifest.contractVersion` 的协商看 `CONTRACT_VERSION`；创建者依赖 SDK 的版本范围在发布前再敲定。
- **替代**：把 contract 独立为 1.0.0 包并让 core 独立 0.1.0（被 D-009 的合并取代）。

## D-004 契约层零运行时依赖，`configSchema` 用结构化的可调用类型

- **定案**：contract 不依赖 `@deepseek-ai/schemastery` 的类型；`CreatorConfigSchema` 定义为 `(value: unknown) => T`
  的可调用接口，Schemastery schema 天然满足（已在本机 Schemastery 源码确认 Schema 是函数）。
- **为什么**：契约子路径不被迫拉入宿主 SDK 的类型依赖；也避免版本漂移。
- **影响**：失去 Schemastery 的静态泛型推导；需要的话由 Creator 自己声明 `CreatorManifest` 并标注自己的 schema 类型。

## D-005 队列 v1：同 key 严格串行 + 优先级 FIFO，禁止嵌套入队

- **定案**：`ResourceQueue` 不做 RWLock/读并发；同优先级按 FIFO；嵌套 `enqueue` 直接 reject `QUEUE_NESTED`；
  无事务 API；`timeoutMs` 只拒绝调用方不抢跑槽位。
- **为什么**：先关掉死锁与复杂锁语义，把多 Creator 冲突（写写）解决掉；读并发与公平轮转等真实瓶颈出现再加。

## D-006 生命周期由 Registry 统一持有；context 的清理与 `handle.deactivate` 分开

- **定案**：`activate` 返回的 handle 由 Creator 自己实现；CreatorContext 强制回收它登记的工具与事件监听
  （即使 handle 缺失/抛错也执行）；`disposeAll` 逆序且幂等。
- **为什么**：防止 Creator 忘记清理导致工具/监听泄漏；也允许 `deactivate` 失败不阻断其他 Creator 回收。

## D-007 资源 key 的 shared 准入与命名空间

- **定案**：私有 key 由 core 加 `<creatorId>:` 前缀；`shared:<name>` 原样进同一个 `shared:<name>` 桶，
  但需要 `manifest.shared` 白名单；Creator 不能传已带自己前缀的 key 来绕过（私有 key 再嵌套也不会撞别人的命名空间）。
- **为什么**：文档要求显式 shared 声明；共享 key 需要被不同 Creator 命中同一队列才能串行。

## D-008 先做可测试的库，根包最后接线（原「分两包」被 D-009 取代）

- **定案**：先把契约、核心与双路径 helper 作为 SDK 完成并用假宿主测试通过，再写 DSH Host 的
  `dsh-factory` 服务、共享 Registry/Queue 接线与真实 Creator 冒烟。
- **为什么**：设计文档对 Cordis 的若干假设（`ctx.provide('creator', …)` 每 Creator 一份、`ctx.get`/`ctx.tools.register` 契约）
  与当前 DSH 实现并非逐字成立（已发现同名服务唯一）；库先行可以把接口定死，宿主接线在批次 3 做 spike。

## D-009 契约 + 核心合并为一个 SDK 包；`defineCreatorPlugin` 统一托管与本地降级

- **定案**：`@morning-start/dsh-factory-sdk` = `./contract` + `./core` + `./testing` + `defineCreatorPlugin`。
  Creator 作者只依赖这一个包，写 `defineCreatorPlugin(creatorManifest, activate)` 并导出 `{ name, Config, apply }`。
  `apply` 在运行时自己判断：`ctx.get('dsh-factory')` 存在 → 交 `factory.register`（共享 Queue/Registry/Context）；
  不存在 → 用同一个 core 在本地起 `ResourceQueue` + `CreatorRegistry`（`createLocalHostServices` 适配 Cordis ctx）。
- **为什么**：开发者无法预知用户装没装 factory，这个不确定性应由我们自己的入口函数吸收，
  而不是让每个 Creator 写“探测 + 降级”的分支；core 与契约如果分成两个包，Creator 只依赖契约时
  拿到的是空壳，依赖 core 又要处理两套版本/发布——合并成一个包让“自己也能跑”成立，同时让装了 factory 的用户
  自动复用共享实例。
- **影响 / 边界**：本地降级只保证单个 Creator 自己的编排（能力检查、命名空间、工具/事件回收、生命周期）；
  跨 Creator 的队列与统一 Registry 仍必须有 `dsh-factory` 宿主。契约仍是 `./contract` 子路径（零副作用），
  core 仍以 `HostServices` 与 Cordis 解耦；`./core` 子路径可用于别人自己造宿主。
- **取代**：D-008 的“契约/核心分两包”以及先前“core 不必独立发、放主包”的过渡讨论。
