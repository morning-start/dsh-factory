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
  Creator 作者只依赖这一个包，写 `defineCreatorPlugin(creatorManifest, activate)` 并导出 `{ name, Config, inject, apply }`
  （`inject` 的加入见 D-010）。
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

## D-010 宿主接线按真实 Cordis / DSH 契约校准（批次 3）

- **定案**：`defineCreatorPlugin` 返回的模块按 Cordis 真实要求生成：
  - `Config` 是 **Standard Schema 透传**（`'~standard'.validate` 原样返回 `value`）。Cordis 用 Standard Schema 校验
    插件配置，直接挂可调用的 `manifest.configSchema` 会在真实宿主里报
    `Cannot read properties of undefined (reading 'validate')`。真正的配置校验/归一化仍只由 core 的
    `manifest.configSchema` 在激活前做一次，托管与本地同一条路。
  - `inject`：`requires` 含 `tools` 时导出 `['tools']`，使用方要把它和 `name / Config / apply` 一起重新导出；
    `apply` 内另有 `ctx.get('tools') === undefined` 时用 `ctx.inject(['tools'], …)` 延迟整个启动体的兜底。
  - 能力改为**实时视图**（每次采样 `ctx.get('tools')?.register` 与 `ctx.on`），不再在 apply 时冻结；
    DSH 的 `tools` 服务就绪晚于 Host 行 apply 开始，冻结会误判 `CAPABILITY_UNAVAILABLE`。
- **每 Creator 的 HostServices 绑定**：`defineCreatorPlugin` 把由 Creator 自己 Cordis ctx 派生的 `host` 随
  registration 交给 factory；`CreatorDescriptor.host` 覆盖 registry 默认 host。工具的注册、事件、日志、
  getService 留在 Creator 作用域（preset），共享的只有 `ResourceQueue`、`CreatorRegistry`、配置与生命周期。
- **注册可撤销**：factory 的注册 disposer 走 `registry.unregister(id)`（先 teardown 再删，id 可重注册）；
  `unregister` / `disposeAll` 遇到正在 `activating` 的条目时记下请求，激活落定即 teardown，不进入 active；
  同一 entry 的并发 teardown 合并。
- **加载顺序（原“已知限制”关闭）**：`defineCreatorPlugin` 用 `ctx.inject(['dsh-factory'], …)` 反应式切换：
  factory 后到 → 停本地运行时并注册进工厂；factory 卸载而 Creator 仍 ACTIVE → 注销后重新起本地；
  Creator 自身卸载（parent fiber state ≠ ACTIVE）→ 只清理不重启本地。`createFactoryService` 自带
  `ctx.effect(() => () => service.disposeAll())`，并提供 `list()` / `whenIdle()` / `disposeAll()` 诊断/测试用方法。
- **验证**：真实 Cordis 4.2.1 lab（本地抽出安装包源码，不入库）验证本地↔托管↔本地的完整 activate/deactivate 序列；
  本机 DSH 0.3.0-rc.4 隔离 sandbox 装本 bundle + 临时 smoke Creator，重启后看到 `factory.list()` 为 `active`、
  greeting 经 config 传入、工具注册成功；去掉模块 `inject` 导出再跑，由 apply 内兜底仍激活成功。

## D-011 两个参考 Creator 拆进根插件，各自一个 preset；SDK 与插件同仓

- **定案**：`@morning-start/dsh-plugin-creator`（原 0.9.0 @ `59a7af8`）与 `@morning-start/dsh-magpie-creator`
  （原 0.5.2 @ `b854da0`）整体复制进根 bundle 的 `creators/plugin-creator`、`creators/magpie-creator`，
  **不再作为独立 workspace 包**（`packages/` 下只留 `sdk`）。两者都用 `defineCreatorPlugin`，经根包的 SDK 依赖
  （`workspace:^` → `packages/sdk`）解析；`tmp/refs/` 的克隆已删除（原克隆是 `--depth 1`，未带入 git 历史）。
- **一个插件、两个自己的 preset**：根 `@morning-start/dsh-factory` 是唯一发布的插件——Host 行 `dsh-factory` 之外，
  根 `cordis.patch.yml` 声明两个 preset：`preset-plugin-creator`（config.id `plugin-creator`，模式名「DSH Creator」）与
  `preset-magpie`（config.id `magpie`，模式名「Magpie Creator」）。两个 preset 都以 shipped `preset-cordis` 的插件列表为底、
  追加自己的工具行与 skill 行（preset 的 plugins 是整体替换），**不覆盖任何官方 preset**（`创造模式` / `preset-cordis` 保持 shipped 原样）。
- **为什么**：用户不想"一个仓库里管多个插件"，而是照 `dsh-context-lighten` 的做法：根 bundle 是插件本身，`packages/sdk` 是
  唯一库包，内置扩展放在根包目录里（类似对方的 `providers/`）。每个 Creator 用自己的 preset，而不是塞进官方创造模式。
- **配套**：根 `package.json` 加 exports `./plugin-creator/tools`、`./magpie-creator` 与 `files: ["creators"]`；
  `pnpm run test` = SDK 62 项 + `node --test "creators/magpie-creator/test/*.test.mjs"`（179 项）；plugin-creator 的门禁仍从
  `creators/plugin-creator/scripts/` 跑（`check-project` 18 pass、`try-tool` smoke ok）。根 `checks.json` 把 `^creators/` 排除在
  只针对根包源码的规则外（每个工具包保留自己的 `checks.json`）。
- **取代**：当天早些时候"迁入 `packages/dsh-plugin-creator`、`packages/dsh-magpie-creator` 成为 workspace 一等包"的做法（`0581f8c`）——
  那是"一仓多插件"，不符合目标。
- **验证**（真实 DSH 0.3.0-rc.4 sandbox `factory-merged`，只 link 根 bundle）：模式列表含 `DSH Creator` 与 `Magpie Creator`；
  官方 `创造模式` 会话里问 `dsh.plugin-creator.` 前缀工具 → 答"没有"；`DSH Creator` 会话 → 8 个 `dsh.plugin-creator.*`；
  `Magpie Creator` 会话 → 7 个 `dsh.magpie-creator.*`。
- **遗留**：工具包目录里的旧 `package.json` / `cordis.patch.yml` / `.github/workflows/` / README 等是它们独立项目时期的脚手架，
  随目录保留（各自的 check-project 还能跑），但不再是发布单位；原来的两个 npm 包名（`@morning-start/dsh-plugin-creator`、
  `@morning-start/dsh-magpie-creator`）今后如何处置（停更/deprecate）待定。工具名带 `<creatorId>.` 前缀，skill 文档里的旧裸名未改。

## D-012 SDK 拆出「独立半」：workflow / infra / report

- **定案**：`@morning-start/dsh-factory-sdk` 分成互为单向依赖的两半：
  - **托管半**（已有）：`contract/`、`core/`、`dsh/`（宿主适配与 factory 服务）、`testing.ts`；
  - **独立半**（新）：`workflow/*`、`infra/*`、`report.ts`。
  `workflow/*`：`bundle-check`、`checks`、`errors-card`、`generate`、`market`、`release`、`repo`、`rule-types`、`rules`、`sandbox`、`ship`、`test-model`、`ui`；
  `infra/*`：`fs-walk`、`path-guard`；`report.ts`：`Finding` / `Report` / `StepResult` 与纯函数。
  实现从 `creators/plugin-creator/lib/` 搬进 SDK；creator 的 `lib/*.js` 除四个 DSH bundle scheme 模块外变成 re-export shim。
- **不进 SDK 的**：`scaffold.js` / `standard.js` / `conform.js` / `adopt.js` 留在 `creators/plugin-creator/lib/`——它们绑定 DSH bundle 模板、`cordis.patch.yml` 与 shipped preset 块，是产品内容；`templates/`、`skills/`、`errors/`、`market.json`、预设声明同样留 creator/根 bundle。magpie 自己的 check/load/registry/accept/doctor/magpie/sandbox 仍在 magpie creator（领域规则）。
- **边界**：`workflow` / `infra` / `report` 只 import Node built-ins 和彼此；不得 import `contract` / `core` / `dsh`、Cordis、DSH、任何三方包。`packages/sdk/test/boundary.test.mjs` 扫依赖图强制这条规则。
- **配套**：`tsconfig` 开 `allowJs`（迁移期 JS 模块原样经 tsc 输出到 dist + 生成 d.ts，不强制大规模 TS 重写）；`package.json` 加 `./workflow/*`、`./infra/*`、`./report` exports；`testing` 加 `checkCreatorConformance`（validateManifest + mock 激活 + deactivate 幂等两次）。
- **验证**：SDK 测试 71 pass（原 62 + boundary 1 + report 4 + conformance 4）；`pnpm run check` 通过（SDK 71 + Magpie 179）；plugin-creator 14 个 `try-*` 全绿、`check-project` 18/18、`check-skills` 通过。`try-market` 的「this repository」检查改为给真实 package 拷贝挂夹具 remote（本 monorepo 无 GitHub origin）。
- **后续**：等 DSH bundle scheme（scaffold / standard / conform / adopt）的模板来源与标准路径参数化后，再决定要不要也下沉；magpie 的 repo / privacy 与 SDK 版合并；Report 类型接入各工具输出。

## D-013 两个 creator 的预设显示名改为 dsh creator / magpie creator（显示名后来定为 DSH Creator / Magpie Creator，见 D-017）

- **定案**（只改用户可见的预设／模式显示名）：
  - `preset-plugin-creator`（config.id `plugin-creator`）：`插件开发模式` → `dsh creator`；
  - `preset-magpie`（config.id `magpie`）：`magpie 模式` → `magpie creator`。
- **不变**：preset id、preset 行 id、creator id（`dsh.plugin-creator` / `dsh.magpie-creator`）、工具前缀、目录名（`creators/plugin-creator` / `creators/magpie-creator`）、包名都不动——只改显示名。
- **同步**：根 `cordis.patch.yml`（生效的预设声明）+ `creators/magpie-creator/cordis.patch.yml`（历史留存副本）、两个 README、magpie 的 `package.json` / `market.json` 文案、`docs/design/*` 里的模式名引用。
- **验证**：重启 sandbox 后，新会话模式选择器显示 `dsh creator` 与 `magpie creator`；工具前缀仍为 `dsh.plugin-creator.*` / `dsh.magpie-creator.*`。

## D-014 bundle scheme 参数化下沉；magpie repo/privacy 并入；report 与 conformance 接入工具

- **bundle scheme 参数化**：`scaffold` / `standard` / `conform` / `adopt` 的实现搬进 `packages/sdk/src/workflow/`（creator 的 `lib/*.js` 全部是 wrapper / shim）。SDK 不再从 `import.meta.url` 推产品路径：
  - `scaffold(options)` 必传 `options.recipe`；preset 变体必传 `options.presetSource`（`cordis.patch.yml`）；`bundleRecipe(directory)` 必传目录；`shippedPresetBlock` 以闭包读取调用方传入的 preset 源。
  - `auditConformance(directory, { workflowTemplate, workflowMarker })`；`applyConformance(plan, { templateDir, presetSource, workflowTemplate, workflowMarker })`；`renderWorkflow(templatePath)` 必传模板路径；`renderTemplate` 调 `scaffold({ …, recipe, presetSource })`。
  - `adopt` 的四个入口把 options 透传给 conform。
  - 产品资产路径集中在 `creators/plugin-creator/lib/bundle-assets.js`；`lib/scaffold|conform|adopt.js` 是注入这些默认值的 wrapper，`lib/standard.js` 是 shim。生成 `checks.json` 的 description 改为不含具体包名的通用措辞。
- **magpie 并入**：`creators/magpie-creator/lib/privacy.mjs` → SDK `workflow/privacy.js`（原路径变 shim）；`repo.mjs` 的 `githubSlug` / `handleRepo` 移入 SDK `workflow/repo.js`，`handleRepo` 的 `topic` 可配置（默认 `dsh-plugin`）；magpie 的 `lib/repo.mjs` 变成包装，传入 `TOPIC='magpie-plugin'`。
- **report / conformance 接入工具**：`dsh_project_check` 的 `execute` 用 `createReport` 得到 `ok/summary/checks`，`renderProjectChecks` 用 `formatFindings` 渲染；`dsh_plugin_check` 追加 `creator:conformance`（`checkCreatorPackage`：只看声明 SDK 依赖的包，扫 exports / main 的候选模块，文本同时提到 `manifest` 与 `activateCreator` 才 import；通过则 pass，问题并入 fail），并通过 `createReport` 重算 summary；工具描述与 `docs/contracts/tools.json` 同步重生成。
- **测试**：SDK 测试 71 → 80（新增 `checkCreatorPackage` 5 项、workflow 参数化 / handleRepo 4 项）；`try-conform` / `try-adopt` / `try-generate` / `try-tool` 全绿；magpie 179 项全绿；plugin-creator 14 个 `try-*` 全绿、`check-project` 18/18。
- **注意**：`dsh_plugin_check` 的 conformance 步骤会 import 并激活 Creator（mock 上下文），不再纯静态；只对声明 SDK 依赖且导出 Creator 的包发生。

## D-015 公共能力层（common）：与实现类无关的通用操作独立成层

- **定案**：`@morning-start/dsh-factory-sdk` 在原有托管半 / 独立半之间插入一个**公共能力层** `./common/*`，
  放「换一个实现类语义也不变」的操作：npm 发包机制（semver、就绪检查、`npm pack` 面、publish、registry 核对、
  GitHub Release）、发布流水线 `ship`、GitHub 仓库创建/对齐、市场条目机制（URL → 文件名、YAML 渲染）、隐私扫描、
  通用规则引擎与 `checks.json` 运行器、模板引擎、git 远端工具、fs / 路径守卫。
- **依赖方向**：类 SDK / 产品 → 公共能力；公共能力只依赖 Node 内建，不 import `contract` / `core` / `dsh` /
  `workflow` / `infra` / `report`，不读产品默认路径、不写死产品 topic 或仓库名。
- **产品默认值由调用方注入**：
  - 仓库 topic：公共 `handleRepo` / `planRepository` 不再有默认值，缺 topic 直接拒绝；`workflow/repo.js` 作为
    DSH wrapper 注入 `dsh-plugin`，magpie 的 `lib/repo.mjs` 直接依赖 `common/repo` 并注入 `magpie-plugin`。
  - npm 发布兜底：公共 `resolvePublisher` 只探测 npm 与调用方传入的 `pnpmPaths`；DSH 的 runtime pnpm 路径与
    `dshVersion` / `dsh.bundle.patch` / `engines.dsh` 兼容性检查、sandbox `rehearseRelease` 留在 `workflow/release.js`。
  - 发布就绪检查：公共 `inspectRelease` 是通用 npm 检查（`requiredFiles` 默认 manifest + README，`extraChecks`
    可追加），DSH 的 `icon.svg` / patch / 兼容性作为 wrapper 的额外检查注入。
  - 市场条目：公共层只放 `entrySlug` / `renderEntry` / YAML 引号规则；分类表、字段顺序、校验规则、`dsh-plugin`
    topic 检查仍属 `workflow/market.js`。
  - 规则引擎：公共层实现通用规则类型（file-exists、doc-links、locale-parity、import-boundary、no-console、
    placeholder-free、files-listed、json-field、frontmatter-name、contract-drift 等）并接受 `options.handlers`；
    DSH 规则处理器（session-message-identity、undeclared-inject、bare-name-dependency、manifest-shape、
    custom-session-event、errors-card、template-variants、release-pipeline、module-shape、sandbox-conflation）
    移到 `workflow/rules.js`，由 `workflow/checks.js` 连同 `checks.json` / `dsh-checks.json` 配置名一起注入。
- **兼容**：`workflow/release|ship|repo|market|checks|rules` 与 `infra/fs-walk|path-guard`、
  `workflow/generate|privacy` 保留旧子路径（wrapper 或 re-export shim）；`package.json` 新增 `./common`、
  `./common/*` exports。
- **门禁**：`test/boundary.test.mjs` 断言公共层的 import 闭包只在 Node 内建与 `common/` 内，且公共层源码不出现
  产品名（dsh / deepseek / magpie）；`test/common.test.mjs` 在普通 Node 里独立验证 release / repo / market /
  规则引擎 / checks。
- **验证**：SDK 测试 87 pass（新增 common 5 项 + boundary 公共层 2 项）；magpie 179 项全绿；plugin-creator 14 个
  `try-*` 全绿、`check-project` 18/18。

## D-016 SDK 边界校正：creator 专属工具回到 creator，SDK 只留契约 + 公共能力

- **背景**：D-015 抽出了 `common/*`，但仍把 DSH 专属的 `workflow/*`（DSH bundle scheme、DSH 规则处理器、
  DSH 市场校验、DSH 发布就绪 / 沙盒演练、sandbox / test-model / ui）留在 SDK。这个仓库是**多个 creator 的集合**
  （`creators/plugin-creator`、`creators/magpie-creator`），SDK 若继续承载某个生态的工具，就会变成
  “plugin-creator 的 SDK”，而不是所有 creator 的 SDK。
- **定案**：SDK 源码只保留 `contract/`、`core/`、`dsh/`、`testing.ts`、`report.ts` 与 `common/`。
  - SDK 不再有 `src/workflow`、`src/infra`，`exports` 去掉 `./workflow/*`、`./infra/*`（保留 `./common`、
    `./common/*`）；`build` 先清 `dist` 再编译，避免旧产物被发布。
  - DSH 专属实现全部回到 `creators/plugin-creator/lib/`：`release.js`（DSH 就绪 + sandbox 演练）、`ship.js`、
    `repo.js`（注入 `dsh-plugin`）、`market.js`、`checks.js`、`rules.js`、`rule-types.js`、`bundle-check.js`、
    `errors-card.js`、`standard.js`、`sandbox.js`、`test-model.js`、`ui.js`；bundle scheme 引擎放在
    `scaffold-engine.js` / `conform-engine.js` / `adopt-engine.js`，`scaffold.js` / `conform.js` / `adopt.js`
    仍是注入产品资产路径的 wrapper。
  - 通用能力仍从 SDK `common/*` import：npm 发布机制、仓库、隐私、规则引擎、模板引擎、fs / path guard。magpie
    只依赖 SDK 根（Creator 契约）与 `common/privacy`、`common/repo`（注入 `magpie-plugin` topic）。
- **门禁**：`test/boundary.test.mjs` 断言 SDK 不存在 `workflow/` / `infra/` 源目录、common 是叶子、common 源码
  不含 `dsh` / `deepseek` / `magpie` 产品标记；bundle scheme 的必传参数测试移到 plugin-creator 的
  `try-conform`（直接调用 `scaffold-engine` / `conform-engine`）。
- **验证**：`pnpm run check`（SDK 83 + magpie 179）通过；plugin-creator 14 个 `try-*` 全绿、
  `check-project` 18/18。

## D-017 两个 preset 的显示名定为 DSH Creator / Magpie Creator

- **定案**（只改用户可见的预设／模式显示名）：
  - `preset-plugin-creator`（config.id `plugin-creator`）：`dsh creator` → `DSH Creator`；
  - `preset-magpie`（config.id `magpie`）：`magpie creator` → `Magpie Creator`。
- **不变**：preset id、preset 行 id、creator id（`dsh.plugin-creator` / `dsh.magpie-creator`）、工具前缀、目录名（`creators/plugin-creator` / `creators/magpie-creator`）、包名都不动——只改显示名。
- **同步**：根 `cordis.patch.yml`（生效的预设声明）+ `creators/magpie-creator/cordis.patch.yml`（历史留存副本）、两个 README、magpie 的 `package.json` / `market.json` 文案、`docs/design/*` 里的当前模式名引用。
- **验证**：YAML 解析确认根 `cordis.patch.yml` 的两个 preset 的 `config.name` 分别为 `DSH Creator` 与 `Magpie Creator`；根项目 `docs:links`、`locale:parity` 等相关检查通过。

## D-018 只发布插件：SDK 保持两层但改为 private，随插件 tarball 内置

- **背景**：此前计划把 `@morning-start/dsh-factory-sdk` 与 `@morning-start/dsh-factory` 作为两个独立版本、两个 tag 分别发布（D-002，以及提交 `733a99c` 的 `sdk-v*` / `publish-sdk` job）。现在先不单独发布 SDK，只发布插件；但 SDK 仍保留为独立 workspace 包，源码、边界与测试结构不变，后续需要时再拆出去发布。
- **定案**：
  - `packages/sdk/package.json` 标 `"private": true`；不监听 `sdk-v*` tag，删除 `publish-sdk` job，CI 只由 `v*` tag 发布根插件。
  - 根 `package.json` 保留 `"@morning-start/dsh-factory-sdk": "workspace:^"` 依赖，并把它列入 `bundleDependencies`。CI 先 `pnpm install --frozen-lockfile`、`pnpm run build`，再用 pnpm 12 的 `pnpm pack`；私有 SDK 的构建产物会进入插件 tarball 的 `node_modules/@morning-start/dsh-factory-sdk/`，安装插件无需从 registry 取 SDK。
  - release job 的 Pack 之后新增校验：tarball 必须含 SDK 的 `dist/index.js` 与 `package.json`，打包后的 `dependencies` 不能残留 `workspace:` 协议，且 `bundleDependencies` 要列出 SDK。
- **不变**：两层源码结构、SDK 自己的版本号、根插件对外入口/预设/creator 均不动；`packages/sdk` 仍是独立 workspace 包，SDK 代码仍不内联进根包源码。
- **后续**：若要单独发布 SDK，移除 `private`，恢复独立的 SDK tag/job，并把根插件的依赖改为正常 registry 版本、去掉内置打包；在此之前第三方拿不到独立 SDK，只能装本插件。
- **验证**：本地 `pnpm build` 后 `pnpm pack` 产出插件 tarball 含私有 SDK 的 `dist`；在空目录安装该 tarball 后可直接 import 根插件。CI 的 release workflow 用同样两条检查守住这一点。
