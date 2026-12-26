---
id: page-frame-ancestors
name: 页面被窗口拒绝嵌入
title: 页面服务只写 frame-ancestors 'self'，桌面上显示 127.0.0.1 拒绝连接
cause: 本地服务返回的 CSP 只允许自己的 origin 作为父级，而嵌入它的 magpie 窗口是 http://wails.localhost（Windows）或 wails://localhost（macOS/Linux），WebView2 于是拒绝显示这个 frame
matches:
  - Refused to frame 'http://127.0.0.1:3491/' because an ancestor violates the following Content Security Policy directive: "frame-ancestors 'self'"
  - 127.0.0.1 refused to connect
  - ERR_CONNECTION_REFUSED
location: 插件自己的本地服务返回 HTML 时设置的 Content-Security-Policy（frame-ancestors）
consequence: 页面在 magpie 窗口里显示「127.0.0.1 拒绝连接」或空白，看起来像服务没启动；直接在浏览器打开 127.0.0.1:端口 却完全正常
fix: frame-ancestors 里加入 'self' wails: http://wails.localhost http://wails.localhost:* http://127.0.0.1:* http://localhost:* http://[::1]:*；改完重启 magpie 或等旧 frame 释放（隐藏的页面 frame 会保留一段时间）
severity: broken
check: none
applies-to: [plugin]
---

# 页面被窗口拒绝嵌入

## 什么时候会踩

插件页面通过 `magpie.page.service` 跳到自己的本地 HTTP 服务（`http://127.0.0.1:3491/`），服务返回的 HTML 带着一条很正常的 CSP：

```text
Content-Security-Policy: default-src 'self'; frame-ancestors 'self'
```

## 为什么是这句报错

magpie 把页面放在 `sandbox="allow-scripts"` 的 iframe 里，**父窗口**是 magpie 自己：

| 平台 | 父窗口的 origin |
|---|---|
| Windows（WebView2） | `http://wails.localhost` |
| macOS / Linux | `wails://localhost` |

`frame-ancestors 'self'` 只允许服务自己的 origin 当父级，于是 WebView2 / WebKit 拒绝嵌入。Chromium 把这种拒绝画成连接错误页，文案恰好是 **“127.0.0.1 refused to connect”**——所以很容易误判成端口没监听。真正的证据在窗口控制台：

```text
Refused to frame 'http://127.0.0.1:3491/' because an ancestor violates the following Content Security Policy directive: "frame-ancestors 'self'"
```

自检顺序：`curl -I http://127.0.0.1:3491/` 是 200 → 服务活着；再看响应头的 `content-security-policy` 有没有 `wails.localhost`。

## 怎么修

把 magpie 窗口的来源写进 `frame-ancestors`，连同本机来源（magpie web 会在自己的地址上代理这个服务）：

```js
const LOCAL_SOURCES = 'http://127.0.0.1:* http://localhost:* http://[::1]:*'
const HTML_CSP = [
  `default-src 'self' ${LOCAL_SOURCES}`,
  `script-src 'self' ${LOCAL_SOURCES}`,
  `style-src 'self' 'unsafe-inline' ${LOCAL_SOURCES}`,
  `img-src 'self' data: ${LOCAL_SOURCES}`,
  `connect-src 'self' ${LOCAL_SOURCES}`,
  "base-uri 'none'",
  "form-action 'none'",
  `frame-ancestors 'self' wails: http://wails.localhost http://wails.localhost:* ${LOCAL_SOURCES}`,
].join('; ')
```

- `wails:` 覆盖 macOS/Linux 的 `wails://localhost`；`http://wails.localhost` 覆盖 Windows。
- 通过 `magpie web` 访问时，magpie 会把服务放在自己的代理路径下，并在响应上再追加一条 `sandbox allow-scripts; frame-ancestors 'self'`；保留原来的 `'self'` 不会冲突。
- `magpie_plugin_check` 的 `page-ancestors` 规则会在一份带 `frame-ancestors` 却完全没提 `wails` 的包里报 warn。

## 怎么验证

1. `curl -sI http://127.0.0.1:<端口>/ | grep -i content-security-policy`，确认有 `wails:` 和 `wails.localhost`。
2. 有浏览器时，用父页面 `http://wails.localhost` + `<iframe sandbox="allow-scripts" src="http://127.0.0.1:<端口>/">` 加载一次（无头 Edge 即可），比只看服务 200 更接近真实窗口。
3. 已经打开过的旧 frame 不会自动换成新代码：重启 magpie，或等页面空闲约 10 分钟被释放后重新打开。
