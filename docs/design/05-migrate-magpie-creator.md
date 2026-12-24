# 05 · dsh-magpie-creator 迁入并接入 Creator 契约

`@morning-start/dsh-magpie-creator`（原 v0.5.2，上游 `b854da0`）与 `dsh-plugin-creator` 一并拆进根插件
`@morning-start/dsh-factory`（`creators/magpie-creator`），并和 `dsh-plugin-creator` 一样改成 `defineCreatorPlugin` 的 Creator；
它保留原来的独立预设 `magpie creator`（见根 `cordis.patch.yml` 的 `preset-magpie`），不碰官方预设。

## 改了什么

| 文件 | 改动 | 为什么 |
|---|---|---|
| `index.js` | 新增 `manifest`、`activateCreator`；用 `defineCreatorPlugin(manifest, activateCreator)` 导出 `{ name, Config, inject, apply }` | 原来 `apply(ctx)` 直接 `ctx.tools.register(...)` 注册 7 个工具；现在通过 `creatorCtx.tools.register(...)`（返回的 Promise 收集后 `Promise.all` 等注册完） |
| `test/tools.test.mjs` | 不再用假 `apply({ tools })` 挂载；改用 SDK 的 `createMockContext(manifest)` + `activateCreator`，工具按裸名重新建索引 | 契约的 `activate` 是异步的，工具名带 `<creatorId>.` 前缀 |
| `package.json` | `dependencies` 加 `"@morning-start/dsh-factory-sdk": "workspace:^"` | 裸名 import 必须声明依赖 |
| 其余 | 与 `dsh-plugin-creator` 一样整体复制目录（不含 `.git`/`tmp`/`node_modules`） | 迁移 |

`manifest`：

```js
{
  id: 'dsh.magpie-creator', version: '0.5.2', displayName: 'Magpie Creator',
  outputKind: 'bundle', requires: ['tools', 'config'],
  configSchema: value => value ?? {}, contractVersion: '1.0',
}
```

- `name` 由 `magpie-tools` 变为 `dsh.magpie-creator`；`inject` 仍为 `['tools']`（`defineCreatorPlugin` 按 `requires` 生成）。
- 这个 Creator 原本就只用 `ctx.tools.register`，没有 guard、没有 `ctx.get(...)` 服务查询；所以改造只动了注册方式。
- 7 个工具对模型可见的名字变成 `dsh.magpie-creator.magpie_doctor`、`…magpie_plugin_new`、`…magpie_plugin_check`、
  `…magpie_plugin_accept`、`…magpie_sandbox`、`…magpie_templates`、`…magpie_registry_entry`。
  上游 skill/docs 里的旧裸名（`magpie_doctor` 等）未改，和 plugin-creator 是同一个待办。

## 验证

- 根 `pnpm run check`（build + SDK tests + `node --test "creators/magpie-creator/test/*.test.mjs"`）：SDK **62 pass**，Magpie **179 pass, 0 fail**。
- 在 `creators/magpie-creator` 下 `node scripts/check-project.mjs .`：**179 tests pass，ready to install**（0 fail）。
- `dsh_plugin_check` 单独跑该目录（当时还在 `packages/`）：**0 fail, 22 pass, 1 warn**（`security:capabilities`：这包会写文件/跑命令，
  是它原本的静态提示，不是本次引入）。
- 真实 DSH 0.3.0-rc.4 sandbox `factory-magpie`（装本仓库 `@morning-start/dsh-factory` + `link:` 这个 Creator）：
  - host 启动无报错；UI 模式选择里出现 **magpie creator**（`preset-magpie`，被本包的 `cordis.patch.yml` 声明）。
- 在该模式的会话里让模型列出 `dsh.magpie-creator.` 前缀的工具：返回上面 7 个限定名，确认 Creator 经 factory 激活、
    工具注册在 magpie 预设作用域里。
  - 期间网关侧出现过 2 次与插件无关的模型调用报错（`AutoClaw (Zhipu) … 400 1210`、`not_found_error`）；重试后同一会话
    正常回复并列出 7 个工具，插件侧无报错。
- 拆进根插件后（sandbox `factory-merged`，只 `link:` 根 bundle）：模式列表仍有 `magpie creator`；该模式会话问
  `dsh.magpie-creator.` 前缀工具 → 同样 7 个；同一次 sandbox 里 `dsh creator` → 8 个 plugin-creator 工具，官方 `创造模式` → "没有"。

## 遗留

- 两个工具包自带的 `.github/workflows/` 留在 `creators/*/` 子目录里（GitHub 只认根 `.github/workflows/`，所以不会触发）→
  发布流水线统一留到批次 5；它们各自的 `package.json`/`cordis.patch.yml` 仅作历史脚手架保留。
- skill / README / docs 里的工具裸名没改（见上）。
- Magpie Creator 没有 guard 类需求；`plugin-creator` 的 guard 仍走 `getService('tools')` 逃生口（见 04 的待决 1）。
