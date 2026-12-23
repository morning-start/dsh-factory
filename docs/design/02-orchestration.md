# 02 · 队列、生命周期与双路径（@morning-start/dsh-factory-sdk）

SDK 里的 core 与 `./contract` 同属一个包。core 不 import Cordis/DSH 运行时，
它与 DSH 的耦合经由 `HostServices` 适配器，所以状态机与队列可以在纯 Node 下用假宿主完整测试。

## 1. ResourceQueue

按资源 key 分桶：**同 key 串行，不同 key 并发**。

```ts
queue.enqueue(key, { creatorId, run, timeoutMs?, priority? }): Promise<T>
```

语义：

| 规则 | 行为 |
|---|---|
| 顺序 | 同 key 内 `priority` 小的先跑（默认 100）；同 priority FIFO（新任务插在最后一个同优先级之后） |
| 并发 | 每个 key 同时只跑一个任务；不同 key 各自独立推进 |
| 异常 | `run` 同步抛或返回 rejected promise → 只 reject 该任务；队列槽位释放、后续任务继续 |
| 超时 | `timeoutMs` 从任务**开始执行**起计时（排队等待不计）。到期 reject `QUEUE_TIMEOUT`；底层 `run` 不会被强制取消，槽位在 `run` 真正 settle 后释放，期间后一个任务继续等 |
| 嵌套 | 在任务执行上下文内（含 await 之后）再调 `enqueue` → reject `QUEUE_NESTED`，不论同 key 还是跨 key（v1 无事务 API，直接关闭死锁面） |
| 诊断 | `whoHolds(key)`、`queued(key)`、`holders()`、`isIdle()` |

实现要点：

- 每个 key 一个待执行数组（`pending`）+ 一个运行中条目；插入时按 priority 找到第一个更大者之前插入（稳定）。
- 嵌套检测用 `AsyncLocalStorage` 携带 `{ key, creatorId }` 执行上下文。
- 任务 settle 时先释放槽位并 `drain(key)`，再 resolve/reject 调用方，因此 `await` 返回时 `isIdle()/whoHolds()` 已反映交接后的状态。
- 入参非法（空 key、没有 `run`、priority 非有限数、`timeoutMs <= 0`）→ reject `TypeError`，不同步抛。

**v1 不做**：RWLock/读并发、同优先级按 Creator 轮转、任务取消（AbortSignal）、跨 key 事务。

## 2. CreatorRegistry 状态机

```
register() ──▶ discovered ──activateEntry()──▶ activating ──成功──▶ active ──teardown()──▶ disposed
                    │                              │
                    └─ requires 缺能力 ──▶ failed ◀┘  activate/configSchema 抛错（并清理已注册上下文）
```

- `register({ manifest, activate })`：`validateManifest` 不过 → `{ ok: false, errors }` 不入册；
  **重复 id** → `{ ok: false, errors: ['creator id "..." is already registered'] }`，原条目不变；
  `activate` 不是函数 → 拒绝。
- `activateAll()`：只处理 `discovered`，按 `(priority ?? 100, id)` 升序**顺序**激活（前一个 settle 后才下一个）。
- `activate(id)`：激活单个；不存在或非 `discovered` 返回当前条目/undefined，不重复激活。
- 缺 `manifest.requires` 中的能力 → `failed`，`error.code = 'CAPABILITY_UNAVAILABLE'`，不调用 `activate`。
- 配置：`rawConfig = host.config(id)` → `config = manifest.configSchema(rawConfig)`；抛错 → `failed`。
- 激活时 `entry.context = createCreatorContext(...)`；`activate` 抛错也保留 `context` 清理（注销已注册工具/事件）。
- `disposeAll()`：按激活顺序的**逆序**对 `active` 条目执行 `teardown`；重复调用幂等（已 disposed 的跳过）。
- `deactivate(id)`：仅对 `active` 生效。
- `teardown`：`handle.deactivate()`（抛错记录到 `entry.error` 并 `host.log(error)`）→ `context.dispose()` → `status = 'disposed'`。
- `entry` 字段：`manifest`、`activate`、`status`、`error?`、`handle?`、`context?`、`activationOrder?`。
  可通过 `registry.get(id)` / `registry.list()` 读取。

## 3. CreatorContext 工厂（core 侧）

`createCreatorContext(manifest, { queue, host, config }) → { ctx, dispose }`：

- **能力门禁**：`tools` / `events` / `resources` / `services` 必须在 `requires` 或 `optional` 中声明，
  否则抛 `FactoryError('CAPABILITY_NOT_DECLARED')`（异步方法表现成 rejected promise）。
- **资源**：`qualifyKey` + `shared:` 的 `manifest.shared` 检查 → `queue.enqueue(qualified, { creatorId, run, timeoutMs, priority })`。
- **工具**：`register` 先校验裸名（`[A-Za-z0-9_-]+`，否则 `TOOL_NAME_INVALID`），
  再经 key `'tools'` 入队 → `host.tools.register({ ...definition, name: '<creatorId>.<name>' })`；
  disposer 记在 context 内，`unregister` 取出并调用（没有则 `TOOL_NOT_REGISTERED`）。
- **事件**：`host.events.on(event, handler)`；返回函数当 disposer；否则退回 `host.events.off(event, handler)`；
  两者都没有 → `HOST_CONTRACT`。
- **配置 / 日志 / getService**：config 直接来自 `deps.config`；日志转发 `host.log(creatorId, level, message, ...details)`；
  `getService` 能力校验后调用 `host.getService`。
- **dispose**：幂等；同步逐个调用工具 disposer、事件 disposer（不排队，避免卡在业务队列后面）；
  清理抛错只 `host.log(..., 'error', ...)` 不中断。

## 4. 双路径：defineCreatorPlugin（托管 / 本地降级）

SDK 根入口导出：

```ts
function defineCreatorPlugin(
  manifest: CreatorManifest,
  activate: ActivateFn,
  options?: { fallback?: boolean }, // default true
): { name: string; Config: CreatorManifest['configSchema']; apply(ctx, config?): Promise<void> }
```

Creator 作者只写 `defineCreatorPlugin(creatorManifest, activate)` 并导出返回的三面。
`apply` 内部（见 `src/dsh/plugin.ts`）：

1. `const factory = asFactoryService(ctx.get('dsh-factory'))` —— 结构检查，只要有 `register` 函数即认为是 factory 服务。
2. **有 factory（托管模式）**：`factory.register({ manifest, activate, config })`，并用
   `ctx.effect(() => disposer)` 在插件卸载时注销。激活、共享队列、Registry 和 CreatorContext 全部由 factory 提供。
   ```ts
   interface FactoryService {
     readonly contractVersion: string
     register(registration: { manifest; activate; config? }): () => void | Promise<void>
   }
   ```
3. **无 factory（本地降级）**：`createLocalHostServices(ctx, manifest, config)` 把当前 Cordis ctx 适配成
   `HostServices`；`new CreatorRegistry({ host })`（自带本地 `ResourceQueue`）；`register` →
   `ctx.effect(() => () => registry.disposeAll())` → `await registry.activateAll()`。激活失败通过
   `ctx.logger` 报错。适配器按 ctx 实际有的服务推导能力：`tools`（`ctx.get('tools')?.register` 可用）、
   `events`（`ctx.on` 存在），以及总是有的 `resources` / `services` / `config`；tools / events / 日志 / getService
   分别转交 `ctx.get('tools').register`、`ctx.on`、`ctx.logger`、`ctx.get`。
4. `options.fallback === false` 且无 factory：warn 并跳过（强依赖 factory 的 Creator 用）。

**边界**：本地降级只保证**这个 Creator 自己**的编排（自己的队列、能力检查、生命周期）；
没有跨 Creator 的共享队列与统一 Registry、统一激活顺序。跨 Creator 协调必须以 `dsh-factory` 宿主存在为前提。

## 5. HostServices 适配（DSH 侧）

```ts
interface HostServices {
  capabilities: ReadonlySet<CapabilityName>
  tools: { register(definition: CreatorToolDefinition): () => void }
  events: { on(event, handler): (() => void) | void; off?(event, handler): void }
  config(creatorId: string): CreatorConfig
  log(creatorId, level, message, ...details): void
  getService?<T>(name: string): T | undefined
}
```

本地降级用的适配器已实现：`src/dsh/host-services.ts` 的 `createLocalHostServices`。
factory 宿主侧的服务实现（共享 Registry + Queue、`dsh-factory` 服务、托管注册）在批次 3 完成，
但它复用同一个 `HostServices` 形状与同一份 core。

已在本机 DSH 安装包源码里核过的事实（供下一批接线使用）：

- `ctx.get(name)` 可不经 inject 读取服务，不存在返回 `undefined`；`ctx.provide(name, value)` 返回注销函数，
  同一隔离作用域内同名服务重复 provide 会抛错。
- `ctx.tools.register(definition)` 返回注销函数；工具定义要求 `output: { schema, render }` 等完整形状（DSH 的 `defineTool` 可产出）。
- `ctx.on(...)` 返回 disposer；插件卸载时效果、监听器、服务都随 fiber 回收。

由此得到的设计约束 / 待办：

1. **文档原方案"每个 Creator `ctx.provide('creator', ...)`"已废弃**（Cordis 同名服务在同一作用域只能有一份）。
   现行方案：`defineCreatorPlugin` 在 apply 时 `ctx.get('dsh-factory')` → 有则 `factory.register`，无则本地降级。
2. **仍未解决：factory 晚于 Creator 加载**。Creator 的 `apply` 先跑时会走本地降级；之后 factory 出现不会自动升级到托管。
   批次 3 做 spike 定案：用 Cordis 的 `ctx.inject(['dsh-factory'], …)` / 服务事件在 factory 到达时从本地切换到托管
   （并考虑 factory 卸载时是否切回）；在此之前这是一个已知限制。
3. Host 宿主侧的 `HostServices`：`capabilities` 由宿主实际可用的服务决定；`events.on` 的 disposer 来自 `ctx.on`；
   `tools.register` 转交 `ctx.tools.register`。托管 `factory.register` 收到 Creator 传来的 `config`，按 creatorId 分区保存，
   由 `host.config(id)` 取出交给 `CreatorRegistry` 做 `configSchema` 校验。

## 6. 错误码

`FactoryError.code` 封闭集：

| 码 | 触发 |
|---|---|
| `QUEUE_TIMEOUT` | 队列任务执行超时 |
| `QUEUE_NESTED` | 任务内嵌套入队 |
| `CAPABILITY_NOT_DECLARED` | 使用未在 requires/optional 声明的能力 |
| `CAPABILITY_UNAVAILABLE` | 宿主缺 `requires` 中的能力（Registry 标记 failed） |
| `SHARED_RESOURCE_NOT_ALLOWED` | 访问未在 `manifest.shared` 声明的 `shared:` key |
| `TOOL_NAME_INVALID` | 工具名不是裸名（含 `.`/空等） |
| `TOOL_NOT_REGISTERED` | 注销未注册的裸工具名 |
| `HOST_CONTRACT` | 宿主事件总线既没有返回 disposer 也没有 `off` |

## 7. 测试

`packages/sdk/test/`：契约 12（manifest 6 + testing 6）+ 编排 24（queue 8 + registry/context 16）+
双路径插件 5 = 41 项（`node --test`）。测试使用内存假宿主/假 Cordis ctx，不启动 DSH。
