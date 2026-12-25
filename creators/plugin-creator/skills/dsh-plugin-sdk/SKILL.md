---
name: dsh-plugin-sdk
description: "给一个要支持第三方接入的 DSH 插件设计 SDK 与官方实现：SDK 是面向「一类实现」的服务中间层（不是当前内置实现的封装，也不是宿主接口的镜像），重点是定义这一类实现的通用契约、端口、编排、流程、生命周期、基础设施与验收套件；与实现类无关的通用操作（npm 发包、建仓库、市场条目、隐私扫描、检查引擎等）抽成独立的公共能力层，类 SDK 与产品共用、它不依赖类契约；契约按领域流程分层（纯函数 run + 会话对象 SessionContext + Injection 注入契约）；怎么让第三方不装宿主也能独立用基础流程、装了宿主一小段注册就接入；官方实现吃自己的狗粮；未来才有人用的契约能力怎么保留、当前实现用不上不等于该删；版本号与闭集、import 边界、wiring 可达、conformance 与各形态示例如何守门。当用户说「给这个插件做 SDK」「让别人能接我的插件」「设计扩展 / Provider / 算法插件契约」「官方实现和第三方走两条路」「把内置实现搬进 SDK」「SDK 里为什么有内置算法」「SDK 面向谁」「这一类实现 / 未来算法」「要不要加契约版本号」「npm 发包 / 发布能力怎么放」「提取公共能力」「会话对象 / 注入 / 生命周期契约怎么设计」时用它。"
---

# 给插件做 SDK：为「一类实现」做服务中间层

先把判据摆在最前：**SDK 面向「一类实现」——例如所有压缩算法、所有记忆算法、所有提取算法——为这一类提供契约、端口、编排、流程、生命周期、基础设施与验收套件；它不是当前几个内置实现的通用包装，也不是宿主接口的镜像。当前内置实现只是这一类的第一个样本和第一个用户，永远在产品层。**

此外，与「哪一类实现」无关、但每个实现类 / 产品都需要的通用操作（npm 发包、建仓库、市场条目生成、隐私扫描、检查引擎、通用 exec / fs 等）单独抽成**公共能力层**：类 SDK 与产品都可以依赖它，但公共能力不依赖任何类契约、宿主或产品默认值（见 §2）。

## 0. 先分清五样东西

| 东西 | 是什么 | 放哪 |
|---|---|---|
| **SDK 独立半（kit）** | 第三方不装你的宿主也能用的东西：契约类型、端口、流程、生命周期原语、基础设施、测试套件 | SDK 的 `./kit`（或按域分 subpath） |
| **接入半（integration）** | 第三方插件「接入你的系统」要满足的握手：`defineXxxPlugin/Pack`、注册、校验、状态/就绪句柄 | SDK 的 `./contract` / `./integration` |
| **公共能力（common）** | 与实现类无关、跨类复用的通用操作：npm 发包（版本 / 就绪检查 / pack / publish / verify / 发布流水线）、建仓库、市场条目、隐私扫描、检查 / 规则引擎、通用 exec / fs / 原子写 | SDK 的 `./common`（或独立包） |
| **宿主运行时** | 真正把东西跑起来：队列、注册表、hub、作用域策略、HTTP、命令 | 宿主包；可以在同一仓库，但不是第三方要 import 的部分 |
| **内置实现 + 产品装配** | 官方 Provider / 算法、模板、skill、错误卡片、预设、UI、默认开关 | 根 bundle / 产品层 |

最常见的错法有六种，都真实发生过：

1. **把内置实现塞进 SDK**（×）。SDK 应该只有契约 + 编排 + 生命周期；内置算法 / 内置 Provider 是产品内容 → 移回根包。第三方要的是规则，不是你的实现。
2. **SDK 只有契约或接口，没有能跑的东西**（×）。「如果只是单纯的契约，开发者很难用」——SDK 必须附带可独立使用的流程与默认实现（内存版 / 文件版）。
3. **所谓独立半绑死了宿主**（×）。runner 默认读内置定义、ledger 要 DSH 的 `storageDomain`、hub 直接摸 `ctx.mcpManager` → 抽端口 + 把 DSH 适配放进接入层。
4. **把宿主的插件 / 事件接口整体包装成契约**（×）。契约要封装的是**你这两套领域流程本身**（需要什么数据、按什么阶段发生、每一步产出什么、状态归谁管、怎么注入/清理），不是 DSH 的事件名和 payload。宿主事件只是**触发源**，由适配层翻译成领域方法调用。
5. **把 SDK 做成「当前内置实现的包装层」**（×）。契约照着眼前的实现长：换一种实现就得改 SDK 或绕路；当前内置用不上的能力就被删掉。SDK 要先定义「一类实现」的共性，再让当前实现去满足它（见 §1）。
6. **把公共操作混进类 SDK / 类契约**（×）。npm 发布、建仓库、市场条目、隐私扫描跟「压缩算法」还是「记忆算法」没关系；塞进类 SDK 会把实现类与发布工具绑在一起，换个类就得重写。抽成公共能力，类 SDK 与产品都依赖它（见 §2）。

## 1. 先定义「一类实现」，SDK 的实现围绕这一类展开

SDK 是**面向一类实现的服务中间层**：先把「这一类」说清楚，再决定契约、端口、流程与验收。以压缩 / 记忆 / 提取为例：

| 问题 | 要写出来的答案 |
|---|---|
| 这一类是什么 | 「所有压缩算法」「所有记忆写入/召回实现」「所有提取实现」——不是 FFE / UCF 这些具体名字 |
| 这一类共同要什么数据 | 输入数据、用量 / 压力、范围 / 作用域、预算、配置 |
| 这一类共同经历哪些阶段 | 观察事件 → 步前 → 轮次收尾 → 空闲提交 → 归档 → 销毁 / 重置 |
| 这一类每步产出什么 | 统一的领域结果形状（Digest / Recall / claims），不造平行形状 |
| 这一类状态归谁管 | 引擎状态与实现自己的命名空间分开；重置 / 销毁的统一语义 |
| 这一类怎么和外面交互 | 注入契约（slot / priority / budget）、可选端口（clock / state / store / jobs） |
| 这一类怎么被判合格 | 校验器、一致性套件、可独立运行的示例 |

**用「未来的实现样本」检验契约**：至少设想 3 个当前不存在的实现（纯函数实现、有跨步状态的对象会话实现、未来的 LLM 摘要或存储治理实现），逐个问「它能不能只靠公开契约实现，而不用改 SDK？」不能 → 契约缺的是这一类的通用能力，补契约；不是让那个实现绕路，也不是把它的专属做法塞进契约。

**三条判据（取代「眼前用不用得上」）**：

1. **这一类实现普遍需要（或这一类里可选）？** → 进契约。
2. **只是某一个实现 / 当前官方实现的策略？** → 留在该实现（产品层 / 插件层）。包括：算法参数、阈值、摘要 / 折叠策略、存储治理链、状态文件布局、DSH 事件、UI、工具壳。
3. **它只是一个宿主事实？** → 适配层 / 宿主，不进契约。

**「当前没有消费者」≠「不该存在」**：

- 面向这一类未来能力的可选钩子与协议（如 `refresh` / `consolidate`、预留的 roots / settled / budget、commit / version 有效性类型）**保留在契约里**，不因当前内置算法用不上而删除。
- 但**声明了就必须可调用、可验收**：可选钩子要有统一入口（没实现就返回 `{ok:true, called:false, skipped:"no-xxx"}`），校验器 / conformance 要能覆盖它；只在类型里写、运行期永远调不到，是「契约承诺大于实现」，要补入口而不是删能力。
- 消费时机可以由插件实现决定（例如宿主何时触发 refresh），SDK 只保证「入口在、语义清、可验收」。

**保持服务面窄**：这个中间层只服务这一类。注册面只收这一类的描述符（压缩 / 记忆 / 提取 provider 及其能力元数据），不要扩成通用 capability 总线；某实现需要宿主别的东西，走宿主自己的 API。

**多种实现形态并存**：同一类允许简单 `run` 与对象 `createSession` 两种形态；某一边（如提取）暂时只有一种形态，是**显式边界**，要在文档标注，而不是默认另一形态永远不存在。

## 2. 公共能力：与实现类无关的通用操作，单独抽一层

不是所有能力都属于「这一类实现」。**跨实现类的公共操作**应该单独抽成**公共能力（common）**，而不是塞进某个类的 SDK 或契约：

- **判据**：「换一个实现类（压缩 → 记忆、DSH 插件 → 别的插件生态、某个 Creator → 另一个 Creator），这个操作的含义会变吗？」不变 → 公共能力；会变 → 类 SDK / 实现。
- **典型内容**：npm 发包（版本、就绪检查、`npm pack` 包面、publish / verify、发布流水线）、GitHub 仓库创建 / 对齐、市场条目生成与校验、隐私扫描、通用检查 / 规则引擎、exec / fs / 原子写 / 路径守卫、通用报告形状。
- **不属于它**：某个类的契约（压缩 / 记忆 provider 形状）、宿主事件映射、DSH bundle 模板 / 标准 / 脚手架、产品 skill / 模板 / 错误卡片 / 预设、类特有的规则与默认值。这些留类 SDK  / 产品或实现层。
- **依赖方向**：类 SDK / 产品 → 公共能力；公共能力**不能** import 类契约、宿主 / Cordis / DSH、产品或第三方包（只用 Node 内建，或它自己的纯 JS 依赖）。公共能力不知道「压缩」「记忆」或某个商店的名字。
- **没有产品默认值**：包名、tag 模板、仓库名、workflow 模板路径、topic、作者邮箱、默认目录……全部由调用方注入；公共能力只做机制，例如版本校验、就绪检查步骤、pack 包面、publish 调用、结构化报告。
- **输入输出**：路径 / 选项 / 端口（exec、fs、env、clock、registry）进，结构化报告 `{ok, steps, findings}` 出；不写 `console`；不读全局环境做决定；import 无副作用；失败能注入假 exec / 假 registry 单测。
- **打包**：先放同一个 SDK 包的 `./common/*`（或 `./ops/*`）子路径，用 import 边界测试保证不反向依赖；当另一个不相关的 SDK / 产品也要它时，再拆成独立包（先有第二个消费者再拆，不要为了「规范」提前拆）。类 SDK 可以重导出自己常用的公共能力入口，但依赖图里公共能力是叶子。
- **验收**：公共能力有自己的边界测试（不 import 类 / 宿主 / 产品）与独立用例（普通 Node 能跑，不装宿主）；不靠产品测试顺带覆盖。
- **不要过度抽象**：只抽「机制稳定、跨类复用」的操作；一个类独有的脚手架模板、规则、标准、错误卡片、skill、UI 仍留在产品或类层。

**例子**：`npm 发布`、`建仓库`、`市场条目`、`隐私扫描` 都不该写进压缩 / 记忆算法契约；它们放进公共能力，压缩插件产品包只注入自己的包名 / 模板 / 默认值，第三方任意包也能用同一套发布能力。反过来，`session.memory.refresh` 只对记忆这一类有意义 → 它是类 SDK 的可选契约能力，不是公共能力。

## 3. 契约先按领域流程分层，不是按宿主接口分层

契约从「一类实现」的共性抽象出来，按领域流程分层，**纯算法层保持不变**：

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

## 4. 每层放什么（按什么判）

| 层 | 回答什么 | 例子 | 不属于它 |
|---|---|---|---|
| 契约 | 数据长什么样、什么叫合法 | `defineXxx` / `validateXxx`、清单字段、错误码、版本 | 业务实现 |
| 端口 | 核心和宿主之间只认什么 | `ExecPort`、`KvStore`、`Clock`、`Logger`、`Questioner`、`HostPorts`、`JobsPort` | DSH / Cordis 对象 |
| 编排 | **一次动作**怎么跑完 | 队列、单飞、重试、状态转移、attempt*（超时 → 校验 → 判定 → 落盘） | 「哪些 Provider 默认开启」 |
| 流程 | 多步、跨事件、有顺序 / 幂等 / 失败隔离 | `beforeModelStep`、`afterTurn`、`ensureSetup`、`shipRelease`、`openSession`、`beforeStep` | 单个 if/else |
| 生命周期 | 注册 → 运行 → 迁移 → 清理 → 注销 | 幂等的 unregister / deactivate、状态 version + migration、health、cancel、dispose/reset | DSH 的事件绑定 |
| 基础设施 | 纯机械件 | exec / which、超时 / 中止、原子写、文件锁、KV、路径、redact、semver、pack | 产品文案 |
| 公共能力 | 与实现类无关的通用操作 | npm 发包 / 发布流水线、建仓库、市场条目、隐私扫描、检查引擎 | 类契约、宿主事件、产品默认值 |
| 测试支撑 | 别人不装宿主也能验 | fake host / ports、conformance 套件、fixtures | 只有官方测试才用的工具 |
| 报告 / 结果 | 流程、工具、CLI 说同一种话 | `{ok, reason, steps}`、`{pass, warn, fail, findings}` | 用户可读文案（由调用方渲染） |

三个判定问题：

1. **这一类的任意实现都会要它（或这一类里可选）？** 是 → 候选进 SDK；只是当前这一个实现要 → 留在实现层。
2. **不装你的系统、在普通 Node 里能跑吗？** 能 → 独立半；不能但只是编码你宿主的事实 → 接入层 / 适配。
3. **它是机制 / 契约，还是某个产品的默认实现或策略？** 机制进 SDK；默认实现进产品层（**官方实现是公开契约的第一个消费者**）。

**铁律**：`kit` 不能 import 接入半 / 宿主运行时 / Cordis / DSH / 任何产品模块或第三方包，只用 Node 内建模块。反过来允许：接入半 import kit；宿主 import 两边。

```
第三方插件 ──(可选)──> 接入半 ──> 宿主运行时
     └───────────────> kit（独立可用）
官方内置实现 ──走同一条公开契约──> 接入半 / kit
```

**编排原语进 SDK，产品编排器不进 SDK**：队列、单飞、注册表、状态机、作用域、jobs 袋是原语；「默认启用哪些、何时触发、怎么回收」是宿主运行时。第三方接入时调宿主已有的服务，不要在 SDK 里再造第二个 hub。

## 5. Provider 两种形态（同一份描述符）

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
- **可选钩子要有可调用入口**：如 `session.memory.refresh(input?)` / `consolidate(input?)` 显式调用对象 provider 的同名钩子；provider 没实现 → `{ok:true, called:false, skipped:"no-refresh" | "no-consolidate"}`，抛错 → `{ok:false, error}`。SDK 不自动触发它们；「何时触发」是插件实现的策略。
- **一致性验收覆盖所有形态**：conformance 对简单 `run` 与对象 `createSession` 各跑一遍（对象会话新建 → 调用 → `dispose`；缺必需方法 / `createSession` 抛错 / 异步 compress 等按错误码判），第三方用 CLI 对自己的模块跑，不依赖官方 provider。
- **每种形态有一份可照抄的公开示例**：简单形态与对象形态各一份，且示例被 conformance CLI 跑过——这是面向未来实现者的可达性证据，不是可选项。

## 6. Injection 契约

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

## 7. 两种接入深度（给第三方扩展的形态）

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

## 8. 宿主适配层只做翻译，越薄越好

- **一个会话一份共享 `SessionContext`**：压缩适配器与召回适配器共用，不要各建一个。按 `sessionId + 会话对象` 缓存，会话对象变化就重建，超限淘汰时 `dispose`。
- 事件 → 领域方法映射只写在适配层：`session/event → observe`、`agent/pre-step → beforeStep`、`agent/turn-stopping → turnEnd`、`agent/status idle → idle`、`agent/disposed → dispose`、`agent/created: clear` / 复位命令 → `reset`。
- **归档信号按宿主真实行为接**：GUI 归档往往不发 `session/disposed`；真正的信号可能是 workspace 域的全局状态变更（如 `domain/changed` 里 `archivedSessionIds` 新增）。只对已有上下文的会话调 `archive()`；重复广播去重；取消归档后再归档可再次触发；**归档后不 evict**（取消归档会话还能继续）。
- **状态端口把 SDK 命名空间映射回宿主原有文件布局**，旧文件布局保持不变；兼容期旧导出保留为转发 shim，宿主已复验后再删。
- 适配层里一旦长出领域策略（阈值、去重、游标、分批），说明它该下沉到 engine / flows —— 适配层只留「提取 payload、插入消息、写诊断、映射路径」。
- 迁移顺序：先让适配层**改调公开流程**、旧导出仍可用，再（宿主复验后）删重复实现；不要一步推翻。

## 9. 官方实现怎么「吃自己的狗粮」

- 内置 Provider / 内置算法 / 官方 creator，一律改走**同一个公开契约**（同一个 `define*`、同一个注册面、同一条引擎/流程）。内置算法可以只 import SDK 的 `contract/*` 子路径。
- 第三方接入和内置实现**代码路径必须只有一条**；如果只有内置能走通、第三方要绕路 → 契约还没对。
- 产品包可以加一个 `./contract` shim 指向 SDK 契约子路径，让第三方依赖「产品包」就能拿到稳定契约；SDK 本身仍可独立消费。
- 用三件事验收：
  1. 卸载宿主后，独立示例 / kit 流程照跑（并断言宿主未加载，如 `dshLoaded:false`）；
  2. 装回宿主，第三方样例只加一段注册就出现、参与流程、进入状态 / UI；
  3. 把内置实现临时替换成第三方样例，行为不变。

## 10. 打包、导出与版本

- 一个包、多个入口（subpath）：`./contract`、`./infra`、`./engine`、`./ports`、`./flows`、`./testing`、接入半 `./service.mjs` / `./authoring.mjs`；根 `.` 只留稳定子集，内部模块不导出。
- 独立半入口不依赖任何 peer / 第三方包；宿主 SDK 只出现在接入半的适配器里（作为可选 peer 或完全由宿主注入）。
- 跨类公共操作放 `./common/*`（或 `./ops/*`）；类 SDK 可以依赖公共能力，公共能力不依赖类契约（边界测试守着）；产品包 / 类 SDK 只注入自己的默认值与模板路径。
- **不要维护第三个「契约版本」常量**。只保留两个版本：**产品（插件）包版本**与 **SDK 包版本**。
  - 契约变化随 **SDK semver** 发布：破坏性 → major，新增 → minor；兼容策略写进文档，不再有 `CONTRACT_VERSION`。
  - 小步提交不逐个升包版本，只在真正发版时统一升这两个版本。
  - 需要机器可校验的契约面时，用**从单一源头生成的闭集**，不是手写版本号：错误码 / 名称（`names.mjs`）→ `closed-set.json`，提供 `--write` 与 `--check` 两个模式（生成器必须能「只生成不检查」，否则第一次生成前门禁永远红）；生成物不许手改。契约报告（`contract-report` 之类）列出当前公开面，便于对账。
- `sideEffects: false` 不够——**import 时不许读路径、读 env、起单例、改全局**；一切从参数 / 端口进。
- 产品默认值可以留（topic、marker、路径、env 名），但必须可覆盖。

## 11. 结构化返回，不要散字符串

- 结果统一形状：`{ ok, reason?, steps: [{step, ok, detail}], findings?: [{id, status, message, file?, line?}] }`；原因（timeout、duplicate、no-events、capped、suspended、session disposed…）进枚举，错误码走闭集。
- 面向人的文案由工具 / CLI 渲染；核心只返回结构，不写 `console`。
- 事件 / 日志走可选 `onEvent` / `logger`，默认 no-op。
- 任何报告里的敏感值统一 `redact`。

## 12. 门禁：让边界能被机器抓住

- **import 边界测试**：扫描 kit 目录的 import 说明符，出现宿主运行时 / DSH / Cordis / 第三方包就失败；顺带断言 `exports` 映射与目录形状（例如 SDK 里不再有 `algorithms/`）。
- **可达性门禁（wiring）**：每个生产文件必须从入口 / 测试 / 脚本可达 —— 防止孤儿模块留在仓库里「看起来在、其实没人用」。独立示例、conformance CLI 也纳入门禁。
- **闭集漂移检查**：`--check` 对账生成物与源头。
- **conformance 套件 + 独立示例**：别人不装宿主也能跑；断言「未加载宿主」而不只是「没报错」。
- **验收面向「这一类」而不是内置实现**：conformance 覆盖本类所有形态（简单 `run` 与对象 `createSession`），每种形态都有公开示例且能被 CLI 跑过；套件换成第三方实现也照样过。
- **未来能力可调用**：可选钩子 / 预留协议的入口有测试（未实现返回 skipped，而不是只声明从不接）。
- **公共能力边界**：公共能力的 import 闭包里没有类契约 / 宿主 / 产品模块；公共能力在普通 Node 里可独立跑；npm 发布 / 仓库 / 市场这类流程用假 exec、假 registry、fixture 项目测。
- **迁移验收**：旧导出、旧状态文件布局在迁移后行为不变；宿主里真实验一遍。
- 版本面检查：仓库里不出现第三套契约版本号；只有 product / SDK 两个版本且仅发版时变。

## 13. 动手顺序（每步都先有判据）

1. **先写 `docs/SDK.md`**：定义「这一类实现」及其共性（数据 / 阶段 / 产出 / 状态 / 注入 / 验收）；用 2–3 个未来实现样本过一遍契约；两个目标；分层；逐文件归属表（kit / integration / runtime / adapter / builtin / content）；「不进 SDK」清单（含参考项目的专有概念）；允许的 import 方向；公开契约面。
2. **打地基**：ports + 默认实现（内存 / 文件）、结果与原因枚举（单一源头 → 生成闭集）、testing（fake host + conformance）、import 边界测试、wiring 门禁。
3. **抽公共能力**：把跨类通用操作（npm 发包 / 仓库 / 市场 / 隐私 / 检查引擎 / exec / fs）提到 `./common`（或独立包），不放进类契约；默认值由产品注入；公共能力只依赖 Node 内建。
4. **切第一块独立半**：挑最完整的一条纵切（如 setup 流程 / release 流程），engine/flows 与测试先到位；旧导出保留为兼容包装，行为不变。
5. **有状态就加领域服务层**：`SessionContext` + 对象形态 provider + Injection 契约 + 生命周期阶段（observe / beforeStep / turnEnd / idle / archive / dispose / reset）+ 状态命名空间 + JobsPort；可选钩子有统一调用入口（未实现返回 skipped）；简单 `run` 路径继续可用；宿主事件映射只放适配层。
6. **内置改走公开面**：内置 Provider / 官方 creator import SDK 流程，删重复实现；适配层变薄；共享同一会话上下文缓存。
7. **独立验证 + 宿主验证**：`examples/standalone-*` 在**不装 DSH、不装宿主、不跑任何宿主进程**的普通 Node 里跑通，断言宿主未加载；conformance 覆盖所有形态并通过 CLI，每种形态都有公开示例；再装回宿主验注册 / 生命周期 / 状态映射。
8. **之后只加不特例**：新流程 / 新 Provider 一律作为契约之上的一层加，不再往核心塞 if。

## 14. 验收清单

- [ ] 契约从「一类实现」的共性出发，不是照当前内置实现抄的；能说出 2–3 个未来实现样本并只靠公开契约实现
- [ ] 当前内置用不上的能力：属于这一类通用需求 → 保留且可调用、可验收；不属于 → 没被塞进契约
- [ ] 可选钩子（如 `refresh` / `consolidate`）有统一调用入口与 skipped 语义；预留协议（roots / settled / budget、commit / version）没被当垃圾删掉
- [ ] conformance 覆盖本类所有形态，且每种形态都有公开示例并通过 CLI；服务面保持窄（只注册这一类 provider，未扩成通用 capability 总线）
- [ ] 公共能力（npm 发包 / 仓库 / 市场 / 隐私 / 检查引擎…）独立成层：不 import 类契约 / 宿主 / 产品，不读产品默认路径；产品只注入包名 / 模板 / 默认值
- [ ] 依赖方向正确：类 SDK / 产品可依赖公共能力，公共能力不反向依赖；公共能力在普通 Node 独立可测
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

## 15. 几个常见反问道

- 「SDK 只有契约不够吗？」——对，开发者要的是**拿起来就能跑的流程**；契约单独放着他们很难用。
- 「把官方实现放进 SDK 不是更省事？」——那 SDK 就长成了产品，第三方被迫跟产品版本走；内置实现是产品内容，不是 SDK。
- 「独立半是不是要单独发一个 npm 包？」——不一定。先一个包多个 subpath，用 import 边界测试保证独立；将来真要拆再拆。
- 「宿主不在怎么办？」——用可选注入 / `ctx.inject` + 独立路径兜底；宿主是加分项，不是运行前提。
- 「为什么不直接把 DSH 事件 / payload 包进契约，非要搞会话对象？」——绑定宿主接口 = 第三方和你的宿主版本绑死，且没法在普通 Node 里用；领域阶段 + 适配层翻译，才能一鱼两吃、也才换得动宿主。
- 「要不要加 `CONTRACT_VERSION`？不写它怎么知道兼容？」——第三个版本号只会和包版本打架；契约兼容随 SDK semver 发布，机器可校验面用生成的闭集来对账。
- 「归档收到事件就 dispose 吗？」——不是。先按宿主真实行为确认真实信号（常见是 workspace 域变更里的归档集合），归档是收尾阶段，不销毁会话、不 evict；`session/disposed` 才是 dispose。
- 「参考项目里那套高级实现要不要一起搬进契约？」——它专有的概念不进契约；只吸收通用的阶段、数据、注入与状态模型。
- 「SDK 是给当前这些内置算法做的抽象吗？」——不是。SDK 面向「一类实现」；当前内置只是第一个样本 / 第一个用户。先定义这一类的共性，再用未来样本检验；当前用不上不代表契约不该有。
- 「契约里那些现在没人调用的可选钩子 / 预留协议，要不要删掉？」——只要属于这一类的通用需求就留着；但必须可调用、可验收（可选钩子有入口和 skipped 语义，校验 / conformance 覆盖）。只在类型里声明、运行期从不接才是问题，补入口而不是删能力。
- 「某个实现特有的做法（折叠策略、治理链、UI、事件）要不要进契约？」——不进；那是实现 / 插件层，SDK 只给这一类通用的阶段、数据、注入、状态与验收。
- 「npm 发布这种操作放 SDK 里不行吗？」——放可以，但放**公共能力**层，不放类契约 / 类 SDK 核心；它跨实现类、跨产品复用，产品只注入包名、模板、默认值。
- 「公共能力要单独一个 npm 包吗？」——先放同一个 SDK 包的 `./common/*` 子路径并用边界测试守住；出现第二个不相关的 SDK / 产品消费者再拆独立包。
