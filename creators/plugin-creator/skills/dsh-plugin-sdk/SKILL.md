---
name: dsh-plugin-sdk
description: >-
  给一个要支持第三方接入的 DSH 插件设计 SDK 与官方实现：什么该进 SDK、什么留产品层，
  契约 / 端口 / 编排 / 流程 / 生命周期 / 基础设施怎么分，怎么让第三方插件不装宿主也能独立用基础流程、
  装了宿主时一小段注册就能接入；什么时候把官方实现改走同一套公开契约（吃自己的狗粮），
  以及怎么用 import 边界检查、conformance 套件、独立示例守住边界。
  当用户说「给这个插件做 SDK」「让别人能接我的插件」「设计扩展 / Provider / 算法插件契约」
  「官方实现和第三方走两条路」「把内置实现搬进 SDK」「SDK 里为什么有内置算法」时用它。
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

最常见的错法有三种，都真实发生过：

1. **把内置实现塞进 SDK**（×）。SDK 应该只有契约 + 编排 + 生命周期；内置算法 / 内置 Provider 是产品内容 → 移回根包。第三方要的是规则，不是你的实现。
2. **SDK 只有契约或接口，没有能跑的东西**（×）。「如果只是单纯的契约，开发者很难用」——SDK 必须附带可独立使用的流程与默认实现（内存版 / 文件版）。
3. **所谓独立半绑死了宿主**（×）。runner 默认读内置定义、ledger 要 DSH 的 `storageDomain`、hub 直接摸 `ctx.mcpManager` → 抽端口 + 把 DSH 适配放进接入层。

## 1. 两个目标决定依赖方向

- **目标 A：第三方插件快速接入你的系统**（可选）。装了就通过一小段注册代码被看见、被调度、出现在状态 / UI 里。
- **目标 B：不接你的系统也能用**。开发者只 import SDK 的流程 / 工具，用自己的宿主、存储、端口。

**铁律**：`kit` 不能 import 接入半 / 宿主运行时 / Cordis / DSH / 任何产品模块。只能用 Node 内建模块。反过来允许：接入半 import kit；宿主 import 两边。

```
第三方插件 ──(可选)──> 接入半 ──> 宿主运行时
     └───────────────> kit（独立可用）
官方内置实现 ──走同一条公开契约──> 接入半 / kit
```

用 **import 边界测试** 守住（kit 的依赖闭包里出现宿主模块 / 运行时 / 第三方包就失败），不要靠自觉。

## 2. 每层放什么（按什么判）

| 层 | 回答什么 | 例子 | 不属于它 |
|---|---|---|---|
| 契约 | 数据长什么样、什么叫合法 | `defineXxx` / `validateXxx`、清单字段、错误码、版本 | 业务实现 |
| 端口 | 核心和宿主之间只认什么 | `ExecPort`、`KvStore`、`Clock`、`Logger`、`Questioner`、`HostPorts` | DSH / Cordis 对象 |
| 编排 | **一次动作**怎么跑完 | 队列、单飞、重试、状态转移、attempt*（超时 → 校验 → 判定 → 落盘） | 「哪些 Provider 默认开启」 |
| 流程 | 多步、跨事件、有顺序 / 幂等 / 失败隔离 | `beforeModelStep`、`afterTurn`、`ensureSetup`、`shipRelease`、`createRepo`、`sandbox` | 单个 if/else |
| 生命周期 | 注册 → 运行 → 迁移 → 清理 → 注销 | 幂等的 unregister / deactivate、状态 version + migration、health、cancel | DSH 的事件绑定 |
| 基础设施 | 纯机械件 | exec / which、超时 / 中止、原子写、文件锁、KV、路径、redact、semver、pack | 产品文案 |
| 测试支撑 | 别人不装宿主也能验 | fake host / ports、conformance 套件、fixtures | 只有官方测试才用的工具 |
| 报告 / 结果 | 流程、工具、CLI 说同一种话 | `{ok, reason, steps}`、`{pass, warn, fail, findings}` | 用户可读文案（由调用方渲染） |

三个判定问题：

1. **两个以上的插件会要它，或任何新插件都会要？** 是 → 候选进 SDK。
2. **不装你的系统、在普通 Node 里能跑吗？** 能 → 独立半；不能但只是编码你宿主的事实 → 接入层 / 适配。
3. **它是机制 / 契约，还是某个产品的默认实现或策略？** 机制进 SDK；默认实现进产品层（**官方实现是公开契约的第一个消费者**）。

**编排原语进 SDK，产品编排器不进 SDK**：队列、单飞、注册表、状态机、作用域是原语；「默认启用哪些、何时触发、怎么回收」是宿主运行时。第三方接入时调宿主已有的服务，不要在 SDK 里再造第二个 hub。

## 3. 两种接入深度（给第三方扩展的形态）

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

## 4. 官方实现怎么「吃自己的狗粮」

- 内置 Provider / 内置算法 / 两个官方 creator，一律改走**同一个公开契约**（同一个 `define*`、同一个注册面、同一条引擎）。
- 第三方接入和内置实现**代码路径必须只有一条**；如果只有内置能走通、第三方要绕路 → 契约还没对。
- 用三件事验收：
  1. 卸载宿主后，独立示例 / kit 流程照跑；
  2. 装回宿主，第三方样例只加一段注册就出现、参与流程、进入状态 / UI；
  3. 把内置实现临时替换成第三方样例，行为不变。

## 5. 打包与导出

- 一个包、多个入口（subpath）：`./kit`（或 `./workflow`、`./infra`）、`./contract`、`./integration`、`./testing`；根 `.` 只留稳定子集，内部模块不导出。
- 独立半入口不依赖任何 peer / 第三方包；宿主 SDK 只出现在接入半的适配器里（作为可选 peer 或完全由宿主注入）。
- 类型：TypeScript 或 JSDoc `.d.ts`；`CONTRACT_VERSION` / `apiVersion` 与兼容策略写进契约。
- `sideEffects: false` 不够——**import 时不许读路径、读 env、起单例、改全局**；一切从参数 / 端口进。
- 产品默认值可以留（topic、marker、路径、env 名），但必须可覆盖。

## 6. 结构化返回，不要散字符串

- 结果统一形状：`{ ok, reason?, steps: [{step, ok, detail}], findings?: [{id, status, message, file?, line?}] }`；原因（timeout、duplicate、no-events、capped、suspended…）进枚举。
- 面向人的文案由工具 / CLI 渲染；核心只返回结构，不写 `console`。
- 事件 / 日志走可选 `onEvent` / `logger`，默认 no-op。
- 任何报告里的敏感值统一 `redact`。

## 7. 动手顺序（每步都先有判据）

1. **先写 `docs/SDK.md`**：两个目标；分层；逐文件归属表（kit / integration / runtime / adapter / builtin / content）；「不进 SDK」清单；允许的 import 方向。
2. **打地基**：ports + 默认实现（内存 / 文件）、结果与原因枚举、testing（fake host + conformance）、import 边界检查。
3. **切第一块独立半**：挑最完整的一条纵切（如 setup 流程 / release 流程），测试先到位；旧导出保留为兼容包装，行为不变。
4. **内置改走公开面**：内置 Provider / 两个 creator import SDK 流程，删重复实现。
5. **独立验证**：`examples/standalone-*` 在**不装 DSH、不装宿主、不跑任何宿主进程**的普通 Node 里跑通；import 闭包无宿主；conformance 过一遍。
6. **之后只加不特例**：新流程 / 新 Provider 一律作为契约之上的一层加，不再往核心塞 if。

## 8. 验收清单

- [ ] 只读 SDK 文档与示例的第三方：不装宿主能跑通独立半 + conformance
- [ ] 装了宿主：只加一段注册就出现在状态 / UI / 流程里
- [ ] 内置实现、第三方实现、测试走同一套公开契约
- [ ] kit 的 import 闭包里没有宿主运行时 / DSH / Cordis / 第三方依赖（有测试守着）
- [ ] SDK 里搜不到内置算法 / 内置配方 / 模板 / UI / 某个商店的规则
- [ ] 产品默认值可覆盖；import 无副作用；无全局单例
- [ ] 返回结构 + 原因码 + `CONTRACT_VERSION` 齐备
- [ ] 旧导出还在（或宿主已复验后删除）；原测试与真宿主验证都绿

## 9. 几个常见反问道

- 「SDK 只有契约不够吗？」——对，开发者要的是**拿起来就能跑的流程**；契约单独放着他们很难用。
- 「把官方实现放进 SDK 不是更省事？」——那 SDK 就长成了产品，第三方被迫跟产品版本走；内置实现是产品内容，不是 SDK。
- 「独立半是不是要单独发一个 npm 包？」——不一定。先一个包多个 subpath，用 import 边界测试保证独立；将来真要拆再拆。
- 「宿主不在怎么办？」——用可选注入 / `ctx.inject` + 独立路径兜底；宿主是加分项，不是运行前提。
