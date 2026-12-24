---
name: dsh-plugin-sdk
description: "给一个要支持第三方接入的 DSH 插件设计 SDK 与官方实现：什么该进 SDK、什么留产品层；契约 / 端口 / 编排 / 流程 / 生命周期 / 基础设施怎么分；契约按领域流程分层（纯函数 run + 会话对象 SessionContext + Injection 注入契约），如何让第三方不装宿主也能独立用基础流程、装了宿主一小段注册就接入；官方实现吃自己的狗粮；版本号与闭集、import 边界、wiring 可达、conformance 与独立示例如何守门。当用户说「给这个插件做 SDK」「让别人能接我的插件」「设计扩展 / Provider / 算法插件契约」「官方实现和第三方走两条路」「把内置实现搬进 SDK」「SDK 里为什么有内置算法」「要不要加契约版本号」「会话对象 / 注入 / 生命周期契约怎么设计」时用它。"
---

# 给插件做 SDK：独立可用的工具包 + 可选的接入层

先把判据摆在最前：**SDK = 可执行的契约 + 可独立运行的基础流程 + 明确边界的宿主接入面；内置实现和产品策略永远在外面，并且是它的第一个用户。**

## 0. 先分清四样东西

| 东西 | 是什么 | 放哪 |
|---|---|---|
| **SDK 独立半（kit）** | 第三方不装你的宿主也能用的东西：契约类型、端口、流程、生命周期原语、基础设施、测试套件 | SDK 的 `./kit`（或按域分 subpath） |
| **接入半（integration）** | 第三方插件「接入你的系统」要满足的握手：`defineXxxPlugin/Pack`、注册、校验、状态/就绪句柄 | SDK 的 `./contract` / `./integration` |
| **宿主运行时** | 真正把东西跑起来：队列、注册表、hub、作用域策略、HTTP、命令 | 宿主包；可以在同一仓库，但不是第三方要 import 的部分 |
| **内置实现 + 产品装配** | 官方 Provider / 算法、模板、skill、错误卡片、预设、UI、默认开关 | 根 bundle / 产品层 |

最常见的错法有四种，都真实发生过：

1. **把内置实现塞进 SDK**（×）。SDK 应该只有契约 + 编排 + 生命周期；内置算法 / 内置 Provider 是产品内容 → 移回根包。第三方要的是规则，不是你的实现。
2. **SDK 只有契约或接口，没有能跑的东西**（×）。「如果只是单纯的契约，开发者很难用」——SDK 必须附带可独立使用的流程与默认实现（内存版 / 文件版）。
3. **所谓独立半绑死了宿主**（×）。runner 默认读内置定义、ledger 要 DSH 的 `storageDomain`、hub 直接摸 `ctx.mcpManager` → 抽端口 + 把 DSH 适配放进接入层。
4. **把宿主的插件 / 事件接口整体包装成契约**（×）。契约要封装的是**你这两套领域流程本身**（需要什么数据、按什么阶段发生、每一步产出什么、状态归谁管、怎么注入/清理），不是 DSH 的事件名和 payload。宿主事件只是**触发源**，由适配层翻译成领域方法调用。

## 1. 契约先按领域流程分层，不是按宿主接口分层

契约分两层，**纯算法层保持不变**：

1. **算法层（已有）**：`run(input) → output` 的纯函数（如 compression / memory / extraction）——简单、可测、可并发。
2. **领域服务层（可选）**：对外主入口是**会话对象** `SessionContext`（`openSession({sessionId, scopeKey, episode, ...})` → `.compression` / `.memory`），把事件、用量、范围、状态、存储、注入、生命周期收进一个对象；需要跨步状态或自身生命周期的算法提供**对象形态 provider**：`createSession(context)` 返回会话对象。

领域阶段用**领域语义**命名，宿主映射只出现在适配层：

| 阶段 | 契约方法 | 语义 |
|---|---|---|
| 观察 | `observe(event \| events)` | 增量事件进入上下文（按 `seq` 去重合并），转发给对象 provider 的 `observe` |
| 步前 | `beforeStep({ usage, query?, ... })` | 压缩一步 → 压缩重注入 → 记忆召回 → 记忆注入 → 合并注入 |
| 收尾 | `turnEnd({ events? })` | 轮次收尾钩子（增量刷新 / 落账） |
| 空闲 | `idle({...})` | 空闲 / **提交点**：落盘、补账、回收 |
| 归档 | `archive({...})` | 归档收尾（收尾压缩 / 结算）；**归档 ≠ 销毁**，不要因为它 evict 会话 |
| 销毁 | `dispose()` | 会话结束：释放对象 provider 与后台资源；之后调用返回 `{ok:false, error:"session disposed"}` |
| 重置 | `reset()` | 清本会话状态并重建对象会话 |

> `snapshot()` 这类只读视图留给诊断 / 测试。**宿主事件名不进公共契约**；如果第三方算法需要更底层的 DSH 能力，它自己走 `ctx` API，SDK 不包。
> 参考项目只当领域启发：它们**专有的**概念（DAG、定式、热清单、替换引擎等）**不进契约**，契约只收通用生命周期、数据与注入形态。
> 不新增平行形状：召回仍是 `Recall`、摘要仍是 Digest、提取仍是 claims；新层复用它们，不另造一套。

**两个目标怎么落地**：

- **目标 A：第三方插件快速接入你的系统**（可选）。装了就通过一小段注册代码被看见、被调度、出现在状态 / UI 里。
- **目标 B：不接你的系统也能用**。开发者只 import SDK 的流程 / 工具，用自己的宿主、存储、端口。
- 目标 B **不是另一套 fork**：同一套 `engine/flows` + 可注入 ports 既给宿主适配层用，也给独立示例用；只是默认端口是内存实现 / 无副作用。

## 2. 每层放什么（按什么判）

| 层 | 回答什么 | 例子 | 不属于它 |
|---|---|---|---|
| 契约 | 数据长什么样、什么叫合法 | `defineXxx` / `validateXxx`、清单字段、错误码、版本 | 业务实现 |
| 端口 | 核心和宿主之间只认什么 | `ExecPort`、`KvStore`、`Clock`、`Logger`、`Questioner`、`HostPorts`、`JobsPort` | DSH / Cordis 对象 |
| 编排 | **一次动作**怎么跑完 | 队列、单飞、重试、状态转移、attempt*（超时 → 校验 → 判定 → 落盘） | 「哪些 Provider 默认开启」 |
| 流程 | 多步、跨事件、有顺序 / 幂等 / 失败隔离 | `beforeModelStep`、`afterTurn`、`ensureSetup`、`shipRelease`、`openSession`、`beforeStep` | 单个 if/else |
| 生命周期 | 注册 → 运行 → 迁移 → 清理 → 注销 | 幂等的 unregister / deactivate、状态 version + migration、health、cancel、dispose/reset | DSH 的事件绑定 |
| 基础设施 | 纯机械件 | exec / which、超时 / 中止、原子写、文件锁、KV、路径、redact、semver、pack | 产品文案 |
| 测试支撑 | 别人不装宿主也能验 | fake host / ports、conformance 套件、fixtures | 只有官方测试才用的工具 |
| 报告 / 结果 | 流程、工具、CLI 说同一种话 | `{ok, reason, steps}`、`{pass, warn, fail, findings}` | 用户可读文案（由调用方渲染） |

三个判定问题：

1. **两个以上的插件会要它，或任何新插件都会要？** 是 → 候选进 SDK。
2. **不装你的系统、在普通 Node 里能跑吗？** 能 → 独立半；不能但只是编码你宿主的事实 → 接入层 / 适配。
3. **它是机制 / 契约，还是某个产品的默认实现或策略？** 机制进 SDK；默认实现进产品层（**官方实现是公开契约的第一个消费者**）。

**铁律**：`kit` 不能 import 接入半 / 宿主运行时 / Cordis / DSH / 任何产品模块或第三方包，只用 Node 内建模块。反过来允许：接入半 import kit；宿主 import 两边。

```
第三方插件 ──(可选)──> 接入半 ──> 宿主运行时
     └───────────────> kit（独立可用）
官方内置实现 ──走同一条公开契约──> 接入半 / kit
```

**编排原语进 SDK，产品编排器不进 SDK**：队列、单飞、注册表、状态机、作用域、jobs 袋是原语；「默认启用哪些、何时触发、怎么回收」是宿主运行时。第三方接入时调宿主已有的服务，不要在 SDK 里再造第二个 hub。

## 3. Provider 两种形态（同一份描述符）

| 形态 | 描述符 | 适用 |
|---|---|---|
| 简单 | `run(input) → output` | 纯函数算法；无跨步状态、无生命周期需求 |
| 对象 | `createSession(context) → session` | 需要 `observe` 跨步状态、`shouldCompress` 自定义判定、`reinject` / `inject`、`turnEnd / idle / archive / dispose` |

- 描述符**至少给 `run` 或 `createSession` 之一**；两者都给时对象会话优先（engine 侧把对象会话包装成 `run`）。
- 对象会话必需方法：`compress(input) → digest` / `recall(input) → Recall`；可选：`observe`、`shouldCompress`、`reinject`、`inject`、`turnEnd`、`idle`、`archive`、`dispose`、`refresh`、`consolidate`。
- **校验到字段**：`validateProviderSession(kind, session)` → 缺必需方法 / 可选方法不是函数 → 错误码 `provider/invalid`，path 指到 `session.<method>`。
- `context` 交给 `createSession`：`{ sessionId, scopeKey, episode, settings, config, clock, now, logger, state, store, session, jobs }`。
- **失败隔离**：所有 provider hook 都 try/catch；失败只 warn + 写结构化错误，不阻塞会话。`shouldCompress` 失败退回 engine 策略判定。
- **状态命名空间**：engine 自己的状态用 `auto:<sid>` / `recall:<sid>` / `memory:<sid>`；对象 provider 用 `cap:<kind>:<id>:<sid>:<key>`，互不污染。`reset()` 清 engine 三类 +（state 端口有 `keys()` 时）清该会话的 `cap:` 状态。**清命名空间依赖端口能力，能力要显式（`keys()`）**。
- **后台任务**：`ports` 提供 `createJobBag()`（JobsPort：`after / every / cancel / clear / pending`），`context.jobs` 就是 provider 的任务袋；`dispose()` / `reset()` / 选择切换时由 SessionContext 统一清理。provider 自己创建的裸定时器仍需自己清理。

## 4. Injection 契约

```
Injection = {
  slot: string,                  // 本步内唯一槽（如 "compression:hot" / "memory:recall"）
  priority: number,              // 整数，大的先注入
  placement: "append" | "prepend" | "after-claimed",
  tokens: number,                // 估算 token（缺省 estimateTokens(text)）
  message: { role, id?, content: [{type:"text", text}], source: { kind, form?, ... } }
}
```

- `makeInjection(contribution)` 从贡献形状 `{slot, kind, form?, text, role?, id?, priority?, tokens?, placement?, source?}` 构造并校验；`validateInjection` / `validateInjections` 的错误码 `injection/invalid`，path 指到字段。
- `mergeInjections(list, { budgetTokens })`：**priority 降序（稳定）→ slot 去重（先到先得）→ 共享预算截断（整条丢弃）**，返回 `{ok, injections, dropped: [{slot, reason}], tokensEstimate, errors}`。
- `source.kind` 是来源身份（标记消息是谁注入的），`source.form` 是形状；**跨步 / 跨重启的幂等由 provider 状态或宿主 slot 账本负责**，不在单步合并里。`placement` 的插入语义留给宿主适配层。

## 5. 两种接入深度（给第三方扩展的形态）

- **`managed`（全托管）**：第三方只声明清单 + 生命周期 + runtime 描述；宿主负责开关、技能注册、MCP 实例（global / project / session 作用域、懒启动、回收）。等价于内置 Provider 的路径。
- **`external`（轻接入）**：插件保留自己的运行时 / 开关 / MCP，只把「前置安装 + 项目初始化」交给你；宿主把它列进状态 / 设置页，提供 `ensureReady(root)` / `setupStatus(root)` 这类句柄。

```js
const pack = defineProviderPack({
  id: 'my-tool',
  manifest: { name, description, requirements, category, risks },
  lifecycle,                   // kit 里的 defineToolLifecycle，独立用时也用同一个
  runtime: { kind: 'managed' /* 或 'external' */, scope: 'global' /* 或 'project' | 'session' */, mcp, skills },
  presentation,                // 可选；不写有默认卡片文案
})
```

**注册方式**（建议运行时服务注册，天然可选）：

```js
ctx.inject(['yourHostService'], host => host.registerProvider(pack))
```

`register` 返回注销函数；宿主没装，回调不触发，插件继续用 kit 的独立流程。想少写一套「宿主不在」的分支，就给一个 `connectProvider(ctx, pack, { standalone })` 之类的便捷函数：宿主在就注册，不在就跑自己的 flow。

## 6. 宿主适配层只做翻译，越薄越好

- **一个会话一份共享 `SessionContext`**：压缩适配器与召回适配器共用，不要各建一个。按 `sessionId + 会话对象` 缓存，会话对象变化就重建，超限淘汰时 `dispose`。
- 事件 → 领域方法映射只写在适配层：`session/event → observe`、`agent/pre-step → beforeStep`、`agent/turn-stopping → turnEnd`、`agent/status idle → idle`、`agent/disposed → dispose`、`agent/created: clear` / 复位命令 → `reset`。
- **归档信号按宿主真实行为接**：GUI 归档往往不发 `session/disposed`；真正的信号可能是 workspace 域的全局状态变更（如 `domain/changed` 里 `archivedSessionIds` 新增）。只对已有上下文的会话调 `archive()`；重复广播去重；取消归档后再归档可再次触发；**归档后不 evict**（取消归档会话还能继续）。
- **状态端口把 SDK 命名空间映射回宿主原有文件布局**，旧文件布局保持不变；兼容期旧导出保留为转发 shim，宿主已复验后再删。
- 适配层里一旦长出领域策略（阈值、去重、游标、分批），说明它该下沉到 engine / flows —— 适配层只留「提取 payload、插入消息、写诊断、映射路径」。
- 迁移顺序：先让适配层**改调公开流程**、旧导出仍可用，再（宿主复验后）删重复实现；不要一步推翻。

## 7. 官方实现怎么「吃自己的狗粮」

- 内置 Provider / 内置算法 / 官方 creator，一律改走**同一个公开契约**（同一个 `define*`、同一个注册面、同一条引擎/流程）。内置算法可以只 import SDK 的 `contract/*` 子路径。
- 第三方接入和内置实现**代码路径必须只有一条**；如果只有内置能走通、第三方要绕路 → 契约还没对。
- 产品包可以加一个 `./contract` shim 指向 SDK 契约子路径，让第三方依赖「产品包」就能拿到稳定契约；SDK 本身仍可独立消费。
- 用三件事验收：
  1. 卸载宿主后，独立示例 / kit 流程照跑（并断言宿主未加载，如 `dshLoaded:false`）；
  2. 装回宿主，第三方样例只加一段注册就出现、参与流程、进入状态 / UI；
  3. 把内置实现临时替换成第三方样例，行为不变。

## 8. 打包、导出与版本

- 一个包、多个入口（subpath）：`./contract`、`./infra`、`./engine`、`./ports`、`./flows`、`./testing`、接入半 `./service.mjs` / `./authoring.mjs`；根 `.` 只留稳定子集，内部模块不导出。
- 独立半入口不依赖任何 peer / 第三方包；宿主 SDK 只出现在接入半的适配器里（作为可选 peer 或完全由宿主注入）。
- **不要维护第三个「契约版本」常量**。只保留两个版本：**产品（插件）包版本**与 **SDK 包版本**。
  - 契约变化随 **SDK semver** 发布：破坏性 → major，新增 → minor；兼容策略写进文档，不再有 `CONTRACT_VERSION`。
  - 小步提交不逐个升包版本，只在真正发版时统一升这两个版本。
  - 需要机器可校验的契约面时，用**从单一源头生成的闭集**，不是手写版本号：错误码 / 名称（`names.mjs`）→ `closed-set.json`，提供 `--write` 与 `--check` 两个模式（生成器必须能「只生成不检查」，否则第一次生成前门禁永远红）；生成物不许手改。契约报告（`contract-report` 之类）列出当前公开面，便于对账。
- `sideEffects: false` 不够——**import 时不许读路径、读 env、起单例、改全局**；一切从参数 / 端口进。
- 产品默认值可以留（topic、marker、路径、env 名），但必须可覆盖。

## 9. 结构化返回，不要散字符串

- 结果统一形状：`{ ok, reason?, steps: [{step, ok, detail}], findings?: [{id, status, message, file?, line?}] }`；原因（timeout、duplicate、no-events、capped、suspended、session disposed…）进枚举，错误码走闭集。
- 面向人的文案由工具 / CLI 渲染；核心只返回结构，不写 `console`。
- 事件 / 日志走可选 `onEvent` / `logger`，默认 no-op。
- 任何报告里的敏感值统一 `redact`。

## 10. 门禁：让边界能被机器抓住

- **import 边界测试**：扫描 kit 目录的 import 说明符，出现宿主运行时 / DSH / Cordis / 第三方包就失败；顺带断言 `exports` 映射与目录形状（例如 SDK 里不再有 `algorithms/`）。
- **可达性门禁（wiring）**：每个生产文件必须从入口 / 测试 / 脚本可达 —— 防止孤儿模块留在仓库里「看起来在、其实没人用」。独立示例、conformance CLI 也纳入门禁。
- **闭集漂移检查**：`--check` 对账生成物与源头。
- **conformance 套件 + 独立示例**：别人不装宿主也能跑；断言「未加载宿主」而不只是「没报错」。
- **迁移验收**：旧导出、旧状态文件布局在迁移后行为不变；宿主里真实验一遍。
- 版本面检查：仓库里不出现第三套契约版本号；只有 product / SDK 两个版本且仅发版时变。

## 11. 动手顺序（每步都先有判据）

1. **先写 `docs/SDK.md`**：两个目标；分层；逐文件归属表（kit / integration / runtime / adapter / builtin / content）；「不进 SDK」清单（含参考项目的专有概念）；允许的 import 方向；公开契约面。
2. **打地基**：ports + 默认实现（内存 / 文件）、结果与原因枚举（单一源头 → 生成闭集）、testing（fake host + conformance）、import 边界测试、wiring 门禁。
3. **切第一块独立半**：挑最完整的一条纵切（如 setup 流程 / release 流程），engine/flows 与测试先到位；旧导出保留为兼容包装，行为不变。
4. **有状态就加领域服务层**：`SessionContext` + 对象形态 provider + Injection 契约 + 生命周期阶段（observe / beforeStep / turnEnd / idle / archive / dispose / reset）+ 状态命名空间 + JobsPort；简单 `run` 路径继续可用；宿主事件映射只放适配层。
5. **内置改走公开面**：内置 Provider / 官方 creator import SDK 流程，删重复实现；适配层变薄；共享同一会话上下文缓存。
6. **独立验证 + 宿主验证**：`examples/standalone-*` 在**不装 DSH、不装宿主、不跑任何宿主进程**的普通 Node 里跑通，断言宿主未加载；conformance 过一遍；再装回宿主验注册 / 生命周期 / 状态映射。
7. **之后只加不特例**：新流程 / 新 Provider 一律作为契约之上的一层加，不再往核心塞 if。

## 12. 验收清单

- [ ] 只读 SDK 文档与示例的第三方：不装宿主能跑通独立半 + conformance
- [ ] 装了宿主：只加一段注册就出现在状态 / UI / 流程里
- [ ] 内置实现、第三方实现、测试走同一套公开契约
- [ ] kit 的 import 闭包里没有宿主运行时 / DSH / Cordis / 第三方依赖（有测试守着）
- [ ] SDK 里搜不到内置算法 / 内置配方 / 模板 / UI / 某个商店的规则
- [ ] 契约按领域阶段分层；公共契约里没有宿主事件名；参考项目的专有概念没被吸收
- [ ] 简单 `run` 与对象 `createSession` 两种 provider 都能跑；hook 失败不阻塞会话
- [ ] Injection 合并规则（priority → slot 去重 → 预算截断）被测试守着；跨步幂等在 provider 状态 / 宿主账本
- [ ] 状态命名空间互不污染；`reset()` 能清干净；`dispose()` / `reset()` 清理 jobs
- [ ] 会话上下文按会话共享、变化重建、淘汰 dispose；归档不 evict
- [ ] 产品默认值可覆盖；import 无副作用；无全局单例
- [ ] 返回结构 + 原因码 + 错误码闭集齐备；**没有第三套契约版本号**，只有产品包与 SDK 包两个版本且仅发版时升
- [ ] 闭集可 `--write` 生成、`--check` 对账；生成物未手改
- [ ] 旧导出还在（或宿主已复验后删除）；旧状态布局不变；原测试与真宿主验证都绿
- [ ] wiring / 可达性门禁、import 边界门禁、独立示例（断言宿主未加载）都绿

## 13. 几个常见反问道

- 「SDK 只有契约不够吗？」——对，开发者要的是**拿起来就能跑的流程**；契约单独放着他们很难用。
- 「把官方实现放进 SDK 不是更省事？」——那 SDK 就长成了产品，第三方被迫跟产品版本走；内置实现是产品内容，不是 SDK。
- 「独立半是不是要单独发一个 npm 包？」——不一定。先一个包多个 subpath，用 import 边界测试保证独立；将来真要拆再拆。
- 「宿主不在怎么办？」——用可选注入 / `ctx.inject` + 独立路径兜底；宿主是加分项，不是运行前提。
- 「为什么不直接把 DSH 事件 / payload 包进契约，非要搞会话对象？」——绑定宿主接口 = 第三方和你的宿主版本绑死，且没法在普通 Node 里用；领域阶段 + 适配层翻译，才能一鱼两吃、也才换得动宿主。
- 「要不要加 `CONTRACT_VERSION`？不写它怎么知道兼容？」——第三个版本号只会和包版本打架；契约兼容随 SDK semver 发布，机器可校验面用生成的闭集来对账。
- 「归档收到事件就 dispose 吗？」——不是。先按宿主真实行为确认真实信号（常见是 workspace 域变更里的归档集合），归档是收尾阶段，不销毁会话、不 evict；`session/disposed` 才是 dispose。
- 「参考项目里那套高级实现要不要一起搬进契约？」——它专有的概念不进契约；只吸收通用的阶段、数据、注入与状态模型。
