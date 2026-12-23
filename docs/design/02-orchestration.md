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
  正在 `activating` 的条目不能被取消：记下请求，激活一落定就立刻 teardown、不进入 `active`。
- `deactivate(id)`：仅对 `active` 生效。
- `unregister(id)`：先按需 `teardown`，再从注册表删除该条目，使同一个 id 可以再次注册
  （factory 的注册 disposer 用的就是它）。激活途中被 `unregister` 的条目同样在激活落定后立即 teardown。
  同一 entry 的并发 teardown 合并为一次。
- `CreatorDescriptor.host?`：每个 Creator 可以带自己的 `HostServices`（工具/事件/日志/服务/能力），
  省略时用 registry 的 host。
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

## 4. 双路径：defineCreatorPlugin（托管 / 本地降级，可随 factory 出现/消失切换）

SDK 根入口导出：

```ts
function defineCreatorPlugin(
  manifest: CreatorManifest,
  activate: ActivateFn,
  options?: { fallback?: boolean }, // default true
): CreatorPluginModule
```

Creator 作者写：

```ts
export const { name, Config, inject, apply } = defineCreatorPlugin(creatorManifest, activate)
```

模块的三个面按 Cordis 的真实要求生成：

- `name` = `manifest.id`。
- `Config` 是 **Standard Schema 透传**（`{ '~standard': { version: 1, vendor, validate: v => ({ value: v }) } }`）：
  Cordis 在 apply 前用 `Config['~standard'].validate` 读配置；直接挂 callable 的 `configSchema` 会在真实宿主里报
  `Cannot read properties of undefined (reading 'validate')`。真正的校验/归一化只由 core 的 `manifest.configSchema`
  在激活前做一次（托管 / 本地同一条路）。
- `inject`：`manifest.requires` 含 `tools` 时为 `['tools']`，Cordis 会等到 tools 服务就绪才调用 `apply`。
  **导出时要把 `inject` 一起重新导出**（如上式解构）。万一作者没导出，`apply` 内还有兜底：requires 含 tools 且此刻
  `ctx.get('tools')` 为空时，用 `ctx.inject(['tools'], …)` 把整个启动体推迟到 tools 就绪。

`apply` 内的双路径（启动体 `run`）：

1. `creatorHost = createLocalHostServices(ctx, manifest, config)`：从 Creator 自己的 Cordis 作用域推导
   能力 / 工具 / 事件 / 日志 / getService。**能力是实时视图**：`capabilities.has('tools')` 每次采样
   `ctx.get('tools')?.register`，不冻结在 apply 那一刻。
2. **有 factory（托管模式）**：`ctx.inject(['dsh-factory'], cb)` 的回调里先 `setLocal(false)` 停掉本地运行时，再
   `factory.register({ manifest, activate, config, host: creatorHost })`；回调 fiber 的 `effect` 在 factory 消失时注销注册，
   并在 Creator 插件仍 ACTIVE 时重新起本地运行时。激活、共享队列、Registry 和 CreatorContext 全部由 factory 提供。
   ```ts
   interface FactoryService {
     readonly contractVersion: string
     register(registration: {
       manifest; activate; config?;
       /** 这个 Creator 自己作用域的 transport（工具/事件/日志/getService/能力） */
       host?: HostServices
     }): () => void | Promise<void>
   }
   ```
3. **无 factory（本地降级）**：`new CreatorRegistry({ host: creatorHost })`（自带本地 `ResourceQueue`）→
   `register` → `activateAll()`；用串行化的 `setLocal(true/false)` 状态机管理启停，避免切换竞态。
   激活失败通过 `ctx.logger` 报错。
4. `options.fallback === false` 且无 factory：打 warn 跳过，**不**起本地；factory 之后出现时仍会经 inject 回调注册。

**切换语义**（靠 Cordis `ctx.inject`：服务出现时跑回调、消失时跑 cleanup、再次出现再跑）：

- Creator 先加载、factory 后装 → factory 一出现，本地运行时被 dispose（工具/事件回收），改注册进共享 Registry，`activate` 重新执行。
- factory 卸载而 Creator 仍在 → 注销 registration，本地运行时重新激活。
- Creator 自己卸载（parent fiber state ≠ ACTIVE）→ 只清理，不重启本地。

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

`src/dsh/host-services.ts` 的 `createContextHostServices(ctx, configFor)` 是唯一适配器，
降级路径（`createLocalHostServices`）与工厂路径共用它：

- **能力实时采样**：`resources` / `services` / `config` 恒有；`tools` 看 `ctx.get('tools')?.register` 是否为函数；
  `events` 看 `ctx.on` 是否为函数。返回实现 `has / size / 迭代 / forEach` 的实时 `ReadonlySet` 视图，不是启动时的快照。
- **tools 转发**：`register(definition)` 调用时才 `ctx.get('tools').register(definition)`；服务不在 → `CAPABILITY_UNAVAILABLE`。
  通过 Creator 自己的 ctx 去 `get('tools')`，DSH 才会把工具注册到 Creator 所在作用域（preset），而不是 Host 根作用域。
- **events**：`ctx.on(...)`，返回的 disposer 由 CreatorContext 记账并回收。
- **log**：`ctx.logger[level]`（带 `[creatorId]` 前缀），没有 logger 时回落 console。
- **config**：由调用方的 `configFor(creatorId)` 提供；工厂侧绑定
  `config: () => asCreatorConfig(registration.config)`，一个 registration 一份。

**root bundle（`@morning-start/dsh-factory`）**：`index.js` 只有 `export const name = 'dsh-factory'` 与
`apply(ctx) { ctx.provide('dsh-factory', createFactoryService(ctx)) }`。SDK 的 `createFactoryService(ctx)` 返回：

- `contractVersion: CONTRACT_VERSION`、`register(registration)`；
- `list()`（`{id, status, error?}` 诊断快照）、`whenIdle()`（等当前激活轮结束）、`disposeAll()`（逆序停掉所有 active）；
- 内部：`baseHost = createContextHostServices(ctx, () => ({}))`（无 `registration.host` 时的兜底），
  `registry = new CreatorRegistry({ host: baseHost })`，`ctx.effect(() => () => service.disposeAll())`。

`register(registration)`：

1. `registry.register({ manifest, activate, host: boundHost })`；manifest 不合法 / id 重复 → 记一条
   `registration rejected: …` 并返回 no-op disposer（不影响已有条目）。
2. 成功 → `schedulePump()`：`registry.activateAll()` 按 `(priority, id)` 顺序激活新 `discovered` 的条目；
   串行、可合并（激活途中新注册会再跑一轮）；失败只记在该 entry，由工厂用 `baseHost.log(id, 'error', …)` 报一次。
3. 返回异步 disposer → `registry.unregister(id)`（先 teardown 再删；同一 id 可再注册）。

**加载顺序（已解决，批次 3 spike 结论）**：factory 晚于 Creator 出现或消失由 `ctx.inject(['dsh-factory'])` 处理（见 §4）。

已核实的宿主事实（本机 DSH 0.3.0-rc.4 / Cordis 4.2.1）：

- `ctx.get(name)` 可不经 inject 读取，但只返回提供者 fiber 处于 ACTIVE 的实现；`tools` 等服务的就绪晚于 Host 行
  `apply` 的开始，所以能力必须实时采样，并用 `inject` / `ctx.inject` 等待 `tools`。
- `ctx.provide(name, value)` 返回注销函数，服务随 fiber 卸载移除；同一隔离作用域同名服务重复 provide 抛错。
- Cordis 插件 `Config` 走 Standard Schema：`Config['~standard'].validate(config)`，不是直接调用函数。
- `ctx.on(...)` 返回 disposer；`ctx.effect(() => cleanup)` 随 fiber 回收；`ctx.fiber.state` 的 2 是 ACTIVE。
- `ctx.inject(deps, cb)`：服务可用时执行 cb，某个服务消失时卸载回调，再次出现时重新执行。

**真实宿主验证**（2026-12-23，临时环境不入库）：本机 DSH 0.3.0-rc.4 的隔离 sandbox，装本仓库 bundle 与一个临时 smoke
Creator（`defineCreatorPlugin` + 一个 `dsh.smoke.echo.echo` 工具）后重启 host：
`[smoke] apply invoked … tools=true inject=['tools']` → `recorded activate`（greeting 经 config 传入、
`factorySeen: true`）→ `factory.list()` 显示 `active`。去掉 `export const inject` 再跑一遍：`apply` 在 tools 未就绪时就进入
（tools=false），由 apply 内的 `ctx.inject(['tools'])` 兜底延迟，之后仍看到 activate 与 `active`。
真实 Cordis 4.2.1 的 lab（`tmp/cordis-lab`，不入库）验证了 Creator 先于 factory：本地 activate → 装 factory 后
deactivate + 托管 activate → 卸 factory 后 deactivate + 本地 activate → 卸 Creator 后 deactivate 的完整序列。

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

`packages/sdk/test/`（`node --test`，共 62 项）：manifest 6 + testing 6 + queue 8 + registry 22 +
plugin 7 + plugin-reactive 6 + factory 6 + root-plugin 1。除 root-plugin 加载根 `index.js` 外，测试用内存假宿主 /
假 Cordis ctx，不启动 DSH。
