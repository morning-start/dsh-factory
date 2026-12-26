---
name: magpie-plugin-page
description: 给 magpie 窗口做页面、面板和菜单项：页面（侧边栏一个标签）、面板（塞进 Agent / 用量 / 设置 / 供应商编辑页里的一块）、菜单项（供应商或 Agent 右键菜单里的一项），以及替代 magpie 自带的用量、资源库、路由、会话页。页面要联网或调用自己的服务时，用「页面 + 本地服务」（magpie.page.service）的宿主形态。用户说「在 magpie 里加一页」「magpie 页面」「magpie 面板」「magpie 插件界面」「替换 magpie 的用量页」「magpie 页面白屏」「页面连不上本地服务」时用。
---

# magpie 里的页面

页面就是插件文件夹里的 HTML、CSS、JS：没有构建、不启动 Bun 宿主、不需要模型。它跑在 magpie 窗口里一个**只允许脚本的沙盒 iframe** 里：没有 `allow-same-origin`，所以 origin 是不透明的（opaque），既连不了网，也碰不到窗口的 cookie / localStorage。

先读 `magpie_plugin_new` 定形态，再回来做界面。生成页面用：

```
magpie_plugin_new({ kind: 'page', packageName: '@acme/notes', title: 'Notes', titleZh: '笔记', description: '…' })
```

页面要联网、要拿模型列表或读写自己的数据时，不要试图绕开沙盒：加一个**宿主部分**，声明 `magpie.page.service`，由它在本机跑一个只服务这个页面的 HTTP 服务（第 4 节）。

## 1. 三种界面，一个包可以都要

| 形态 | 声明 | 出现在哪 |
|---|---|---|
| 页面 | `magpie.page` | 侧边栏「插件」分组里一个标签 |
| 面板 | `magpie.panels[]` | Agent 页末尾 / 用量概览末尾 / 设置里的「插件」标签 / 供应商编辑页 |
| 菜单项 | `magpie.actions[]` | 供应商右键菜单、Agent 的拖动柄菜单 |

```json
"magpie": {
  "page": { "title": "Notes", "titles": { "zh": "笔记" }, "file": "page/index.html", "icon": "page/icon.svg" },
  "panels": [{ "slot": "provider", "file": "ui/notes.html", "title": "Notes" }],
  "actions": [{ "id": "check", "menu": "provider", "title": "Check balance", "titles": { "zh": "查余额" } }],
  "permissions": ["usage:summary"]
}
```

- 面板 `slot` 只能是 `agents`、`usage`、`settings`、`provider`；一个插件最多 8 个面板；
- 菜单项 `id` 是小写字母、数字、短横线，最长 40；一个插件最多 8 项；没有页面就没有菜单项；
- `page.replaces` 可以取 `sessions`、`library`、`routing`、`usage`，顶替 magpie 自带的那一页（两个插件抢同一页时，插件列表里靠前的赢）；
- `page.keepAlive: true` 在用户切到别的页面时保留这个 frame（默认隐藏一段时间后释放）；
- `page.service` 是页面伴生本地服务（第 4 节），只在包有 `main` 或 `exports` 时生效。

## 2. 页面能拿到什么

```js
await magpie.ready                    // 窗口主题；10 秒内不说就被判为没回应
magpie.theme                          // { dark, lang, tokens }
magpie.onTheme(fn)                    // 主题变化时回调
await magpie.read('usage:summary', { period: 'today' })
await magpie.read('usage:day', { date: '2026-12-26' })
await magpie.options.get()            // 这个插件自己的选项
await magpie.options.set({ ... })     // 每秒最多一次
magpie.openPlugin('some-package')     // 打开 npm 包详情，不安装
magpie.onAction(({ id, provider }) => {})   // 菜单项被点了
magpie.service                        // 有 page.service 时：本地服务的地址（桌面是绝对 URL，magpie web 是相对代理路径）
```

读取只有三种，而且必须在 `magpie.permissions` 里声明：

| 读取 | 给出 |
|---|---|
| `usage:summary` | `period` 为 `today` / `7d` / `30d` 的调用数、错误数、token、费用，和前 20 个模型 |
| `usage:day` | 某一天的用量：`{ date, from, tz }` 都可选（`from: 'all'` 表示全部）；按 agent、模型拆开，带图标（`data:` URL） |
| `providers:list` | 每个供应商的 id 和名字 |

**没有任何读取会给出密钥、账号、登录信息或请求内容。** 页面能读到的都当作公开的。

## 3. 页面不能做什么（做了就白屏）

- 不能联网：`connect-src 'none'`，没有 `fetch`、WebSocket、`sendBeacon`、表单、iframe；
- 不能内联脚本：`<script>` 必须是文件，`<script src="…">`；
- 碰不到窗口、cookie、localStorage；
- 内联样式和 `data:` 图片可以。

样式：bridge 会加一份 magpie 自己的样式表，权重为零（`:where()`），所以页面自己的任何规则都能盖过它。跟着窗口走就用变量：`--magpie-bg`、`--magpie-fg`、`--magpie-accent`、`--magpie-accent-fg`，以及 `<html>` 上的 `data-theme`、`lang`、`color-scheme`。没写样式的地方本来就是 magpie 的样子。

## 4. 页面要联网：页面 + 本地服务（`magpie.page.service`）

```text
侧栏页面 page/index.html（沙盒、不能联网）
  └─ location.replace(magpie.service) → 本地 HTTP 服务（宿主部分启动，只绑 127.0.0.1）
        └─ 网关 / 供应商 / 文件……随便用（它跑在 Bun 插件宿主里）
```

### 4.1 契约

`package.json`：

```json
{
  "main": "./index.mjs",
  "exports": { ".": "./index.mjs" },
  "magpie": {
    "page": {
      "title": "Notes",
      "file": "page/index.html",
      "service": { "port": 3491, "option": "pagePort" }
    },
    "options": { "pagePort": 3491 }
  }
}
```

- `service.port` 是 1–65535 的整数（数字字符串也行）；形状写错时 magpie **静默**当作没有 service；
- `service.option` 可选，写这个插件用来改端口的选项名（并在 `magpie.options` 里给默认值）。两个插件声明了同一个端口时，magpie 会把后启动的那个挪到空闲端口，并通过这个 option 同时告诉宿主和页面——没有 option 的端口是固定的，会撞；
- service 只有包带 `main` 或 `exports` 时才存在：页面自己起不了服务；
- 只提供页面服务、不是供应商/中间件的包，在 `keywords` 里加 `"magpie-page"`；带设置页的供应商/中间件**不要**加（`magpie` 把这个关键词当作「这是一个页面插件」）。

宿主入口 `index.mjs`：导出一个**具名函数**启动服务，并立即 resolve（不要把宿主加载卡在绑定端口上）：

```js
import { startPageServer } from './lib/page-server.mjs'

let started = null
export async function NotesPageServer(_input, options) {
  started ??= startPageServer(options && typeof options === 'object' ? options : {})
  await started
  return {}
}
export const _internal = {}
```

**不要用 `export default { id, server }`**：magpie 遇到这种默认导出时只加载它的 `server`，所有具名导出（包括同一包里的供应商 `auth` 钩子）都会被丢掉。页面服务要具名导出；`{ id, server }` 只在模块**只有** server 时才用。

页面侧（`page/index.html` 引入的 `boot.js`）：不 `fetch`（会被 CSP 挡），直接跳转；`magpie.service` 优先，旧版没有它时回落 `http://127.0.0.1:<option 里的端口>/`：

```js
(async () => {
  var service = ''
  try { await magpie.ready } catch {}
  try {
    var s = magpie.service
    if (typeof s === 'string' && s.trim()) service = /^https?:\/\//.test(s) ? s : new URL(s, location.href).href
  } catch {}
  var o = {}, port = 3491
  try { o = (await magpie.options.get()) || {}; if (Number(o.pagePort) > 0) port = Number(o.pagePort) } catch {}
  location.replace(service || 'http://127.0.0.1:' + port + '/')
})()
```

### 4.2 服务必须做对的事（逐条都能踩坑）

- **只绑 `127.0.0.1`**；校验 `Host` 是本服务的回环地址（防 DNS rebinding）；校验 `Origin` 缺失、为 `null`、或等于本服务自己的 origin，其它 403；
- **页面 token**：每进程生成一个随机 token，注入服务返回的 HTML，`/api/*` 都要求它（常量时间比较）。CORS 不是访问控制，token 才是；
- **CSP 的 `frame-ancestors` 必须放行 magpie 窗口**：Windows 是 `http://wails.localhost`，macOS/Linux 是 `wails://localhost`（来源写 `wails:`）。只写 `'self'` 时，窗口会显示「127.0.0.1 拒绝连接」——看起来像服务没启动，实际是 frame 被 CSP 拒绝（见 `errors/page-frame-ancestors.md`）：

  ```text
  frame-ancestors 'self' wails: http://wails.localhost http://wails.localhost:* http://127.0.0.1:* http://localhost:* http://[::1]:*
  ```

- **CORS 要接受 `Origin: null`**：页面 frame 的 origin 是不透明的，请求带 `Origin: null` 且先发 OPTIONS 预检（预检不带 token）。在 token 检查**之前**回 `204`，并回 `Access-Control-Allow-Origin: null`、`Access-Control-Allow-Headers: content-type, <token 头>`、`Access-Control-Allow-Methods: GET, POST, OPTIONS`、`Vary: Origin`（见 `errors/page-opaque-origin-cors.md`）；
- **资源用相对路径**：服务自己的页面里 `./app.js`、`api/models` 而不是 `/app.js`、`/api/...`，这样经 `magpie web` 的代理路径（`/<token>/_magpie/service/...`）也能用；
- **端口竞态不要放弃**：宿主重启时旧进程可能还占着端口，`EADDRINUSE` 时立即 resolve 并每 ~300ms 重试绑定，直到旧宿主退出（见 `errors/page-service-port-in-use.md`）；
- **失败不拖垮插件**：服务起不来只记日志、返回 `{}`，别让供应商/工具的钩子一起加载失败；日志里写清 `page service ready: http://127.0.0.1:<port>` 或 busy/retrying。

一个可运行的最小实现可以直接参考 `@morning-start/magpie-free-translate` 的 `lib/page-server.mjs`、`page/boot.js`，或社区仓库的 `@magpie-community/page-chat`。

### 4.3 验证

1. `curl -sI http://127.0.0.1:<port>/`：200，响应头带 `content-security-policy`，里面有 `wails:` 与 `wails.localhost`；
2. `OPTIONS /api/...` 带 `Origin: null`：204，`access-control-allow-origin: null`；
3. `GET /api/...` 带 `Origin: null` 和 token：200；不带 token：401；带 `Origin: http://evil.example`：403；
4. 端口竞态：先起两个实例，关闭第一个，第二个接管并返回 200；
5. 浏览器里用父页面 `http://wails.localhost` + `<iframe sandbox="allow-scripts" src="http://127.0.0.1:<port>/">` 加载一次；没看到渲染结果不要说「显示正常」。

## 5. 写页面的顺序

1. `index.html`：先引 `<script src="_magpie/bridge.js"></script>`，再引自己的脚本（`defer`）；
2. `app.js`：第一行 `await magpie.ready`，然后 `magpie.read` 拿数据、`magpie.options` 记住用户的选择；
3. `style.css`：用变量，别写死颜色；深色浅色都要看一眼；
4. 面板：**不要给 `html` 或 `body` 固定高度**，面板按内容撑开（最高 2400px）；
5. 错误：没接住的错误会显示「此页面已停止工作」和「重试」，所以 `read` 失败要自己 catch 并说人话；
6. 要联网：按第 4 节加宿主入口 + `magpie.page.service`，页面只负责跳到 `magpie.service`。

## 6. 验证与生效

```sh
bun test    # 模板自带：读取都声明了、页面不联网、引了 bridge、没有内联脚本
```

真机看：`magpie_plugin_check` 之后在沙箱里装上，然后交给用户开 magpie 窗口看那一页——沙箱里没有模型凭据，界面要用户自己点。**没看到渲染结果就不要说「显示正常」。**

页面自己的脚本错误在页面里只显示「Script error.」，真错误在窗口控制台里；让用户打开控制台看，或者把关键步骤用 `console.log` 打出来。

改完页面/服务后，已经打开的旧 frame 不会自动换成新代码：magpie 会把隐藏的页面 frame 保留一段时间（约 10 分钟，除非 `keepAlive`），让用户完全退出并重开 magpie，或等它被释放后再点开。

## 7. 常见坑

- 忘了 `magpie.ready`：页面 10 秒后显示没回应；
- 在 `package.json` 里声明了 `usage:summary`，代码里读的是 `usage:detail`：被拒；
- 面板里写了 `html, body { height: 100vh }`：面板高度塌掉或撑满；
- 用 `fetch` 去拿自己的数据：沙盒不允许，改成第 4 节的「页面 + 本地服务」（`magpie.page.service` + 宿主**具名**导出），别用 `export default { id, server }` 顶着；
- 本地服务的 HTML 只写 `frame-ancestors 'self'`：窗口里报「127.0.0.1 拒绝连接」，直接打开却正常；
- 服务没处理 `OPTIONS` / 不回 `Access-Control-Allow-Origin: null`：页面能显示，但所有请求被 CORS 拦下；
- `EADDRINUSE` 时当场放弃绑定：旧宿主一退出，页面就再也连不上；
- 服务里把 `/app.js`、`/api/models` 写成绝对路径：magpie web 的代理路径下全部 404；
- 同一个包同时有供应商钩子和 `export default { id, server }`：供应商钩子被静默丢掉；
- 菜单项点了没反应：`magpie.onAction` 要在页面里注册，点之前注册的会等它。
