# 04 · 批次 4 试点：dsh-plugin-creator 接入 Creator 契约

把现有的 `@morning-start/dsh-plugin-creator`（v0.9.0，上游 `59a7af8`）当作第一个真实 Creator 试点。
试点改动先在克隆仓库 `tmp/refs/dsh-plugin-creator` 的 `33e4ad2`（`pilot(dsh-factory): run the tools row on the Creator contract`）上提交验证，
随后整体拆进根插件的 **`creators/plugin-creator`**（见文末"迁移"）。

## 改了什么（5 个文件）

| 文件 | 改动 | 为什么 |
|---|---|---|
| `tools/index.js` | 导出 `manifest` 与 `activateCreator`；用 `defineCreatorPlugin(manifest, activateCreator)` 导出 `{ name, Config, inject, apply }` | 旧版是 preset 行里的 Cordis 插件：`apply(ctx)` 里直接 `ctx.tools.register(...)` + `ctx.tools.guard(...)`。现在走 Creator 契约，`inject=['tools']` 由 `defineCreatorPlugin` 生成并重新导出 |
| `scripts/gen-tools-contract.mjs` | 不再用 Cordis stub 调 `apply(ctx)`；改用 SDK 的 `createMockContext(manifest)` 调 `activateCreator` | 旧 stub 里 `apply(ctx)` 是"同步注册"，新 `apply` 是异步的 Creator 启动，且依赖 `tools` 服务就绪；不改造会生成 0 个工具 |
| `scripts/try-tool.mjs` | 同样的 mock 挂载；`getService('tools')` 被 stub 成收集 guard | 让仓库自带的 smoke 在无宿主时也能测到 8 个工具和 guard |
| `package.json` | `dependencies` 加 SDK：试点期 `^0.1.0`，迁移后改为 `"workspace:^"` | 裸名 import 必须声明依赖（该仓库 `depends:bare-name` 规则）；SDK 尚未发布，见"待决 4" |
| `docs/contracts/tools.json` | 重新生成（8 个条目，工具名为限定名） | 契约漂移检查 |

关键实现（`tools/index.js`）：

```js
const manifest = {
  id: 'dsh.plugin-creator', version: '0.9.0', displayName: 'DSH Plugin Creator',
  outputKind: 'bundle', requires: ['tools', 'services', 'config'],
  configSchema: value => value ?? {}, contractVersion: '1.0',
}

export async function activateCreator(creatorCtx) {
  const lookup = { get: name => creatorCtx.getService?.(name) }
  for (const definition of [/* 8 个工具，同上，sessionDirectory(lookup) */]) {
    await creatorCtx.tools.register(definition)
  }
  const disposeGuard = creatorCtx.getService?.('tools')?.guard?.(localInstallGuard)
  return { deactivate() { disposeGuard?.() } }
}

export const { name, Config, inject, apply } = defineCreatorPlugin(manifest, activateCreator)
```

- 原来 `ctx.get('workingDirectory')` 只有一处（`sessionDirectory(ctx)`）；现在经 `creatorCtx.getService('workingDirectory')`。
- `ctx.tools.guard(...)` 不在 CreatorContext 里：经 `services` 能力 `getService('tools')` 拿 DSH tools 服务再 `guard(...)`，
  交给返回的 `deactivate` 释放。
- 工具仍以裸名注册进 `CreatorContext.tools.register`，由 core 加前缀：见下面"名字变化"。

## 名字变化（契约的命名空间后果）

Creator id 为 `dsh.plugin-creator`，8 个工具对模型可见的名字变成：

```
dsh.plugin-creator.dsh_plugin_adopt      dsh.plugin-creator.dsh_plugin_check
dsh.plugin-creator.dsh_plugin_new        dsh.plugin-creator.dsh_plugin_release
dsh.plugin-creator.dsh_plugin_ui         dsh.plugin-creator.dsh_project_check
dsh.plugin-creator.dsh_repo              dsh.plugin-creator.dsh_sandbox
```

**试点没有改 skill / docs 里的旧裸名引用**（`skills/*/SKILL.md` 38 处、`README.md` + `docs/*.md` 39 处）——那是上游做真实发布前必须一起改的文案；
DSH 仍把技能挂载为独立的 `dsh-skill-filesystem` 行（`cordis.patch.yml` 未动），只是文本里提到的工具名对不上。

## 验证（2026-12-24，真实 DSH 0.3.0-rc.4）

该 Creator 包自带门禁（迁移后从 `creators/plugin-creator` 运行，结果不变）：

- `node scripts/check-project.mjs .` → **18 pass, 0 warn, 0 fail**（含 `contract:tools`、`depends:bare-name`）
- `node scripts/try-tool.mjs` → `smoke ok`；guard 13/13 个环境用例、sandbox host 2 个、override 1 个；生成的 bundle 32 pass / 1 个预期 warn

真实宿主 sandbox（模型 `glm-5.3-flash · routing group`）。试点当时沿用原项目做法（patch 覆盖 `preset-cordis`，即官方创造模式）；
合并进根插件后已改为它自己的 preset `plugin-creator` /「DSH Creator」，不再碰官方预设（见 D-011）：

1. **有 factory**（sandbox `factory-pilot`：装本仓库 `@morning-start/dsh-factory` + `link:` 这个 Creator）：
   - host 启动、preset 挂载时 `factory.list()` 显示 `dsh.plugin-creator` 为 `activating` → 8 个工具注册成功、guard 返回函数（当时用临时 console.log 观测，已移除）。
   - 在 UI 里让模型列出以 `dsh.plugin-creator.` 开头的工具：返回上面 8 个名字。重启 sandbox 后再问一次，仍返回 8 个。
2. **无 factory 降级**（sandbox `factory-pilot-solo`：只装这个 Creator 的 `link:`，不装 factory）：
   - 启动日志：`[pilot] activate dsh.plugin-creator factory: null`、8 个工具、guard 函数（SDK 走本地 `CreatorRegistry`）。
   - 同样在创造模式会话里问模型：返回同样 8 个名字。重启后再问，仍返回 8 个。

## 观察与待决（给上游 / 下一代契约）

1. **guard 是契约外逃生口。** `CreatorContext` 没有 guard 概念；试点通过 `getService('tools')` 拿到真实 DSH tools 服务注册。
   如果要让"约束第三方 Creator 只能用 CreatorContext"成立，可考虑：在 contract 增加 `guards` 能力（或者明确 `getService`
   允许触碰的 DSH 服务白名单），否则第三方仍可能借 `tools` 句柄绕过命名空间/清理规则。
2. **工具名统一加 `<creatorId>.` 前缀**改动了对外可见的工具名（8 个全部变化）。这符合当前契约，但会连带改 skill 文案/用户习惯；
   要不要允许 manifest 声明工具短名/别名，等你拍板。
3. **仓库自带的测试/生成脚本依赖旧的 Cordis `apply(ctx)` 形态**；凡是 Creator 迁移，这类脚本必须同步改成 mock CreatorContext（本次已改 `gen-tools-contract.mjs` 和 `try-tool.mjs`）。
4. **SDK 保持私有。** 试点把依赖写成 `^0.1.0` 只为过 `depends:bare-name`；现在工具包是根 bundle 的一部分，
   由根 `package.json` 的 `workspace:^` 依赖 `packages/sdk` 解析。SDK 不单独发布，构建后通过
   根包的 `bundleDependencies` 打进插件 tarball，所以从 npm 安装这个 Creator 不再需要先发 SDK（见 D-018）。
5. 只用了 `getService('workingDirectory')` 一处原 ctx 能力；没有更多把 Cordis Context 泄进 Creator 的需求。

## 迁移（2026-12-24）

- 整个目录拆进根 bundle 的 `creators/plugin-creator`（不含克隆的 `.git`；克隆是 `--depth 1`，未带入 git 历史）。
- 根 `package.json` 的 `exports` 加 `./plugin-creator/tools`，`files` 加 `creators`；SDK 依赖是根包的 `workspace:^` → `packages/sdk`，
  子目录里的裸名 import 经根 `node_modules` 解析（不再有独立的 `node_modules` 或依赖声明）。
- 从 `packages/dsh-plugin-creator` 的过渡布局（`0581f8c`）改为根包内目录；`tmp/refs/dsh-plugin-creator` 删除（不再有第二份可编辑副本）。
- 迁移后从新位置重跑：`check-project` 18 pass / 0 fail，`try-tool` smoke ok，根 `pnpm run check` 通过。
- preset：原来 `creators/plugin-creator/cordis.patch.yml` 是覆盖官方 `preset-cordis`；根 `cordis.patch.yml` 现在只**声明自己的**
  `preset-plugin-creator`（模式名「DSH Creator」），不碰官方预设；该子目录里的旧 patch 文件仅作历史留存。
