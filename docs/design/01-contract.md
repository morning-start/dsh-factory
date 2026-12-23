# 01 · Creator 契约（@morning-start/dsh-factory-sdk/contract）

契约是 SDK 包里的 `./contract` 子路径，只放**类型、常量与纯函数**：没有 DSH 运行时 import、
没有 `dsh.bundle`、没有单例与状态。同一个 SDK 包还带编排核心与 `defineCreatorPlugin`
（见 [02-orchestration](02-orchestration.md)）；契约子路径保持零副作用，第三方可只从它
`import type`，不会被迫在运行时引入编排实现。

## 1. 协议版本

- `CONTRACT_VERSION = '1.0'`（`as const`），`ContractVersion` 即字面量 `'1.0'`。
- `isContractVersionSupported(v)` 按**主版本**判断：`1.0`、`1.3` 都被 1.x 宿主接受，`2.0` 不接受。
- 协议版本看 `CONTRACT_VERSION`（当前 `1.0`）。SDK 包处于 0.x 开发期、尚未正式发布；
  npm semver 与协议主版本的联动方式待首次正式发布时定（见决策 D-003）。

## 2. CreatorManifest

宿主只读、不修改。必填与校验规则（`validateManifest` 一次返回全部错误，不遇到第一个就停）：

| 字段 | 类型 | 规则 |
|---|---|---|
| `id` | `string` | 必填；小写命名空间形式 `dsh.<domain>.<name>`，至少一个点；字母、数字、连字符；段首为字母或数字 |
| `version` | `string` | 必填；semver（可带 prerelease / build） |
| `displayName` | `string` | 必填；trim 后非空 |
| `description` | `string?` | 可选的说明 |
| `outputKind` | `CreatorOutputKind?` | `tool \| client \| preset \| skill \| config \| bundle`；可省略 |
| `requires` | `CapabilityName[]` | 必填；来自封闭能力集，不得重复；缺宿主能力则不激活 |
| `optional` | `CapabilityName[]?` | 不得重复；不得与 `requires` 重叠；缺失时 Creator 必须静默降级 |
| `shared` | `string[]?` | 持有的 `shared:<name>` 资源名；名称为 `[a-z0-9][a-z0-9._-]*`，不重复，不带 `shared:` 前缀 |
| `configSchema` | 可调用 schema | 必填；调用 `schema(rawConfig)` 校验并归一化配置（Schemastery schema 满足此形状） |
| `priority` | `number?` | 有限数字；越小越先激活；默认 100；同优先级按 `id` 升序 |
| `contractVersion` | `ContractVersion` | 必填；必须被当前宿主支持（见第 1 节） |

### 能力集（`CAPABILITIES`）

| 能力名 | 含义 | 未在 requires/optional 中声明的后果 |
|---|---|---|
| `tools` | 用 `ctx.tools.register/unregister` | 调用 promise reject `CAPABILITY_NOT_DECLARED` |
| `events` | 用 `ctx.on` | 同步抛 `CAPABILITY_NOT_DECLARED` |
| `resources` | 用 `ctx.resources.read/write` | promise reject `CAPABILITY_NOT_DECLARED` |
| `services` | 用 `ctx.getService(name)` | 同步抛 `CAPABILITY_NOT_DECLARED` |
| `config` | 宿主总是通过 `ctx.config` / 第二个参数传入校验后的配置；声明它表达"依赖配置" | 访问 config 不做门禁（它总是存在） |

`log` 不属于能力：任何 Creator 都可以 `ctx.log(level, message, ...details)`。

## 3. 资源 key 规则

`qualifyKey(creatorId, key)`：

- 私有 key `config` → `<creatorId>:config`；Creator 只传裸 key，宿主拼接命名空间。
- `shared:<name>` **原样返回**；真实访问前宿主检查 `manifest.shared` 是否包含 `<name>`，不在则拒绝
  `SHARED_RESOURCE_NOT_ALLOWED`。`shared:` 后为空 → `INVALID_KEY`。
- `creatorId` 为空 → `INVALID_CREATOR_ID`；key 为空 → `INVALID_KEY`。

辅助纯函数：`isSharedKey(key)`、`sharedKeyName(key)`（非 shared 或名称为空返回 undefined）、`SHARED_PREFIX = 'shared:'`。

## 4. CreatorContext

| 成员 | 签名 | 说明 |
|---|---|---|
| `creatorId` | `readonly string` | 即 manifest.id |
| `resources.read/write<T>` | `(key, run: () => T \| Promise<T>, opts?: TaskOptions) => Promise<T>` | 进入宿主队列；`opts.timeoutMs`、`opts.priority` |
| `tools.register` | `(definition) => Promise<void>` | 传**裸工具名**（`[A-Za-z0-9_-]+`，不含 `.`）；宿主注册为 `<creatorId>.<name>`；走 `tools` 队列 |
| `tools.unregister` | `(name) => Promise<void>` | 同样传裸名；未注册 → `TOOL_NOT_REGISTERED` |
| `on` | `(event, handler) => void` | 宿主登记 disposer，deactivate 时批量回收 |
| `config` | `Readonly<CreatorConfig>` | 仅属于本 Creator 的已校验配置 |
| `log` | `(level: 'info'\|'warn'\|'error', message, ...details) => void` | 宿主负责加 `[creatorId]` 前缀/字段 |
| `getService<T>` | `(name) => T \| undefined` | 可选探测宿主服务；需声明 `services` |

`TaskOptions = { timeoutMs?: number; priority?: number }`。
`CreatorToolDefinition = { name: string; description?: string; [key: string]: unknown }` —
工具定义其余字段原样转发给宿主工具注册表（例如 DSH 的 `execute`、`parameters`、`output`）。

## 5. 生命周期与返回

```ts
export type CreatorActivation = CreatorHandle | void
export type ActivateFn = (ctx: CreatorContext, config: CreatorConfig)
  => CreatorActivation | Promise<CreatorActivation>

export interface CreatorHandle {
  deactivate(): void | Promise<void>   // 必须幂等
  health?(): { ok: boolean; message?: string }
}
```

- `activate` 可以返回 `void`（没有额外清理时）；空 handle 由 core 统一处理。
- `deactivate` 由 core 在 `disposeAll()`（逆激活顺序）或单条 `deactivate(id)` 时调用；
  之后 core 还会执行 `CreatorContext` 级别的清理（注销本 Creator 的工具、事件监听），即使 `deactivate` 抛错也继续。

## 6. 错误码

契约子路径的 `ContractError`：`INVALID_MANIFEST`、`INVALID_KEY`、`INVALID_CREATOR_ID`、`UNSUPPORTED_CONTRACT_VERSION`。

core 的 `FactoryError` 码见 [02-orchestration](02-orchestration.md#错误码)。

## 7. testing 子路径

`@morning-start/dsh-factory-sdk/testing` 导出：

- `validateManifest`（与主入口同一个函数，方便 CI 只引 testing）。
- `createMockContext(manifest, options?)` → `MockContext`（`CreatorContext` + `mock` 状态）：
  - 与真实 context 一致的规则：工具名自动加前缀、重复注册/未注册报错、资源 key 校验、
    `shared:` 需 `manifest.shared` 声明、未声明能力调用报错、config 冻结拷贝；
  - 简单的内存实现：`resources.read/write` 立即执行回调；事件与日志记录在 `ctx.mock.events` / `ctx.mock.logs`；
  - `ctx.mock.tools` 是 `Map<qualifiedName, definition>`；`ctx.mock.config` 是冻结构型后的配置。

单测位于 `packages/sdk/test/`。
