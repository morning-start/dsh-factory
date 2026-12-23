# 03 · 决策记录

每条：编号 / 定案 / 影响面 / 被取代的方案。数字越小越早确定。

## D-001 不用 Turborepo；用 pnpm workspace + Node 测试运行器

- **定案**：根 `pnpm-workspace.yaml` 只包含 `packages/*`；根脚本 `build` / `test` 用
  `pnpm --filter "./packages/*" run …`；两个库包用 `tsc` 编译到 `dist/`，测试用 `node --test`。
- **为什么**：当前只有 2 个很小的库包（contract、core）+ 1 个根 bundle，没有多阶段构建图或长耗时任务；
  Turborepo 的增量缓存/任务图现在换不来可见收益，反而多一层配置与远程缓存话题。
- **何时重看**：包数量明显变多（例如 ≥5 个可发布包）、出现多阶段构建 / 代码生成 / 较长测试，
  或者需要按变更范围只跑受影响包时，再引入；届时迁移成本很低（保留同样的 `build`/`test` 脚本契约即可）。

## D-002 子包命名跟随主包：`@morning-start/dsh-factory-contract` / `-core`

- **定案**：所有包在 `@morning-start` scope 下；主包 `@morning-start/dsh-factory`。
- **背景**：设计文档写的是 `@dsh-factory/contract`、`@dsh-factory/core`，但本机 npm 上 `dsh-factory` 已被占用，
  且作者其余插件都在 `@morning-start` scope 下。
- **影响**：第三方在 `dependencies` 里写 `@morning-start/dsh-factory-contract`；`@dsh-factory/*` scope 留作以后再说。
- **取代**：设计文档中的泛化 scope 示例。

## D-003 契约协议版本从 `1.0` 起步，契约包版本 `1.0.0`

- **定案**：`CONTRACT_VERSION = '1.0'`；`isContractVersionSupported` 按主版本比较；contract 包 `version: 1.0.0`。
- **影响**：后续破坏性变更需升 major，core 在一段窗口内兼容旧 major；根包/factory 仍按自己的节奏 `0.1.0` 起步。
- **替代**：先从 0.x 试运行再升 1.0（放弃：文档已经按 1.0 写，早定协议边界更省心）。

## D-004 契约包零运行时依赖，`configSchema` 用结构化的可调用类型

- **定案**：contract 不依赖 `@deepseek-ai/schemastery` 的类型；`CreatorConfigSchema` 定义为 `(value: unknown) => T`
  的可调用接口，Schemastery schema 天然满足（已在本机 Schemastery 源码确认 Schema 是函数）。
- **为什么**：第三方只依赖 contract、不被迫拉入宿主 SDK；也避免版本漂移。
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

## D-008 契约/编排分两包，根包最后接线

- **定案**：先做纯库（contract + core）并用假宿主测试通过，再写 DSH Host 适配器与发现机制。
- **为什么**：设计文档对 Cordis 的若干假设（`ctx.provide('creator', …)` 每 Creator 一份、`ctx.get`/`ctx.tools.register` 契约）
  与当前 DSH 实现并非逐字成立（已发现同名服务唯一）；纯库先行可以把接口定死，发现机制在批次 3 做 spike 后接。
