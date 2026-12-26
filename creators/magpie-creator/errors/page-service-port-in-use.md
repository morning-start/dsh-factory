---
id: page-service-port-in-use
name: 宿主重启后页面服务端口被占
title: 插件宿主重启时旧进程还占着端口，新服务 EADDRINUSE 后放弃就再也没人监听
cause: 新插件宿主启动时旧宿主还没退出；新服务把 EADDRINUSE 当成「已有服务会继续跑」直接返回，随后旧宿主退出，端口再也没人监听
matches:
  - "Error: Failed to start server. Is port 3491 in use?"
  - EADDRINUSE
location: 插件宿主入口里启动 magpie.page.service 本地服务的地方
consequence: 页面显示 127.0.0.1 拒绝连接；重启 magpie 之前一直无法恢复，检查 HTTP 服务也看不到监听者
fix: EADDRINUSE 时不要放弃、也不要阻塞宿主加载；立刻返回并每隔约 300ms 重试绑定，直到旧宿主退出释放端口；日志写清 busy/retrying；补一个「先占端口 → 释放 → 新服务接管」的回归测试
severity: broken
check: none
applies-to: [plugin]
---

# 宿主重启后页面服务端口被占

## 什么时候会踩

`magpie.page.service` 的本地服务由插件宿主启动。更新、开关插件或重启 magpie 时，新宿主会和旧宿主重叠一小段时间：

```text
Error: Failed to start server. Is port 3491 in use?
    at serve (unknown)
```

（Bun 抛出的错误，`code` 是 `EADDRINUSE`。）

旧代码把 `EADDRINUSE` 理解成「旧服务还在，继续用它」，于是 `return` 结束启动。旧宿主随后退出，端口就空了——页面跳到 `127.0.0.1:3491` 只会看到拒绝连接。

## 怎么修

- 绑定时监听 `error`，遇到 `EADDRINUSE`：
  - **不要**让插件加载失败或长时间阻塞——立即 resolve 一个 `{ listening: false, retrying: true }` 之类的状态；
  - 起一个 ~300ms 的定时器重新 `listen`，直到旧宿主释放端口、绑定成功；
  - 打一行清楚的日志（端口忙、正在重试），方便和页面报错对上；
- 记录「已经启动」的 Promise，避免 magpie 多次调用同一个导出函数时重复起服务；
- 提供 `close()`（测试用），便于模拟宿主退出；
- 写一个回归测试：先起服务 A 占住端口，再在同一个端口起服务 B（此时应 resolve 为重试中而非失败），关闭 A，轮询 B 的 `/api/ping` 直到 200。

```js
server.once('error', (err) => {
  if (err.code !== 'EADDRINUSE') return settle({ listening: false, error: err })
  settle({ listening: false, retrying: true })
  retryTimer = setTimeout(bind, 300)
})
server.listen(port, '127.0.0.1', () => settle({ listening: true, port: server.address().port }))
```

## 怎么验证

- 起两个实例：第一个占端口，第二个启动后日志出现 busy/retrying；关闭第一个后，第二个日志出现 `page service ready`，`curl 127.0.0.1:<port>/` 返回 200。
- 真实场景里更新插件后不重启 magpie，直接重开页面也能恢复。

> 端口被两个插件同时声明时是另一回事：给 `magpie.page.service` 配 `option` 并在 `magpie.options` 里声明同名默认值，magpie 会把后起的那个挪到空闲端口，并通过这个 option 同时告诉宿主和页面。
