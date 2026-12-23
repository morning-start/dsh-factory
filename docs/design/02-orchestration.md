# 02 · 队列与生命周期（@morning-start/dsh-factory-core）

core 不 import Cordis/DSH。它与 DSH 的全部耦合都经由 `HostServices` 适配器，
所以状态机与队列可以先在纯 Node 下用假宿主完整测试。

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

## 4. HostServices 适配（DSH 侧，下一批实现）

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

已在本机 DSH 安装包源码里核过的事实（供下一批接线使用）：

- `ctx.get(name)` 可不经 inject 读取服务，不存在返回 `undefined`；`ctx.provide(name, value)` 返回注销函数，
  同一隔离作用域内同名服务重复 provide 会抛错。
- `ctx.tools.register(definition)` 返回注销函数；工具定义要求 `output: { schema, render }` 等完整形状（DSH 的 `defineTool` 可产出）。
- `ctx.on(...)` 返回 disposer；插件卸载时效果、监听器、服务都随 fiber 回收。

由此得到的设计约束 / 待办：

1. **发现不能照抄文档里"每个 Creator `ctx.provide('creator', ...)`"** —— Cordis 同名服务在同一作用域只能有一份。
   待验证的替代方案：每个 Creator 用唯一服务名（如 `dsh-factory:creator:<id>`）provide 自己的 `{ manifest, activate }`，
   Host 插件启动时扫描 `ctx.reflect.store` / 用 Host 侧注册表汇总；或 Creator 在 `ctx.get('dsh-factory')` 存在时直接 `register()`。
   两条路径（factory 先到 / creator 先到）都要成立，具体形态在批次 3 落地前先做 spike 定案。
2. Host 适配器的 `capabilities` 由可用服务决定（例如有 `ctx.tools` 才有 `tools` 能力）；
   `events.on` 的 disposer 来自 `ctx.on`；`tools.register` 转交 `ctx.tools.register`。
3. Creator 的配置分区由 Host 读取 profile 配置后按 creatorId 取出交给 `host.config(id)`；细节见批次 3。

## 5. 错误码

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

## 6. 测试

`packages/core/test/`：queue 8 项 + registry/context 16 项（`node --test`）。
测试使用 `helpers.mjs` 的内存假宿主（工具 Map、监听器 Map、日志数组、可配置 capabilities/config/services），不启动 DSH。
