---
id: page-opaque-origin-cors
name: 沙盒页面调用本地服务被 CORS 拦下
title: magpie 页面是 opaque origin，fetch 本地服务需要 Origin: null 的 CORS
cause: 页面在 sandbox="allow-scripts" 的 iframe 里，没有 allow-same-origin，origin 是不透明的（null）；带 JSON / 自定义 token 头的请求先发预检，服务没处理 OPTIONS 或不回 Access-Control-Allow-Origin: null
matches:
  - Access to fetch at 'http://127.0.0.1:3491/api/models' from origin 'null' has been blocked by CORS policy: Response to preflight request doesn't pass access control check: No 'Access-Control-Allow-Origin' header is present on the requested resource.
  - Access to fetch at 'http://127.0.0.1:3491/api/models' from origin 'null' has been blocked by CORS policy: Response to preflight request doesn't pass access control check
location: 本地服务对 OPTIONS 预检和 /api 响应头的处理
consequence: 页面能显示出来，但模型列表、翻译或保存请求全部失败；只测 curl（没有 Origin 头）看不出问题
fix: 在鉴权之前处理 OPTIONS 并回 204；Origin 为 null 时回 Access-Control-Allow-Origin: null、Access-Control-Allow-Headers（content-type 与自定义 token 头）、Access-Control-Allow-Methods: GET, POST, OPTIONS、Vary: Origin；其它 Origin 回 403；真正挡外人的是每进程随机 token
severity: broken
check: none
applies-to: [plugin]
---

# 沙盒页面调用本地服务被 CORS 拦下

## 什么时候会踩

页面由本地服务提供，界面里用 `fetch('api/models')` 取数据。直接打开 `http://127.0.0.1:3491/` 时一切正常；在 magpie 里打开就失败，控制台是：

```text
Access to fetch at 'http://127.0.0.1:3491/api/models' from origin 'null' has been blocked by CORS policy:
Response to preflight request doesn't pass access control check: No 'Access-Control-Allow-Origin' header is present on the requested resource.
```

## 为什么会是 origin 'null'

magpie 的页面 iframe 是 `sandbox="allow-scripts"`，故意没有 `allow-same-origin`。这个文档的 origin 是不透明的（opaque），所以：

- 从它发出的 `fetch` 一律算跨域，带 `Origin: null`；
- `content-type: application/json` 和自定义头（比如页面 token 头）会触发 **OPTIONS 预检**，预检**不带** token。

服务端的 `curl` 自测没有 `Origin` 头，也不会发预检，所以「curl 200」证明不了页面能用。

## 怎么修

在服务里按顺序：

1. 校验 `Host` 是本服务的回环地址（防 DNS rebinding）；
2. 对 `Origin` 做白名单：没有 Origin、`null`、或服务自己的 origin 放行，其它 403；
3. 对 `Origin: null` 回 `Access-Control-Allow-Origin: null`、`Access-Control-Allow-Headers: content-type, <token 头>`、`Access-Control-Allow-Methods: GET, POST, OPTIONS`、`Vary: Origin`；
4. `OPTIONS` **在 token 检查之前**回 204；
5. 其它 `/api/*` 请求仍要带每进程随机 token，并用常量时间比较——CORS 不是访问控制。

```js
function applyCors(req, res) {
  const origin = req.headers.origin
  if (origin !== undefined && origin !== 'null' && origin !== `http://${req.headers.host}`) return false
  if (origin === 'null') {
    res.setHeader('access-control-allow-origin', 'null')
    res.setHeader('access-control-allow-headers', `content-type, ${TOKEN_HEADER}`)
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    res.setHeader('vary', 'Origin')
  }
  return true
}
```

注意通过 `magpie web` 代理时，magpie 自己只放行 `Origin: null`（或没有 Origin）的请求，其它来源直接 403；所以不要在服务里把 `null` 拒掉。

## 怎么验证

```js
// 预检
await fetch('/api/models', {
  method: 'OPTIONS',
  headers: { origin: 'null', 'access-control-request-method': 'GET', 'access-control-request-headers': TOKEN_HEADER },
}) // 期望 204，且 Access-Control-Allow-Origin: null

// 真实请求
await fetch('/api/models', { headers: { origin: 'null', [TOKEN_HEADER]: token } }) // 200 + ACAO: null

// 不该放行的
await fetch('/api/models') // 401（没 token）
await fetch('/api/models', { headers: { origin: 'http://evil.example' } }) // 403
```
