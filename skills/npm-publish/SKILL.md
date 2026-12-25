---
name: npm-publish
description: "把包发到 npm 上，以及发完之后账号与 registry 侧怎么管：第一次发布怎么本地引导（scoped 包名、--access public、--provenance=false）、Trusted Publisher 怎么配/查/撤销（每包一份、2FA 只能真人过、非 TTY 拿不到链接怎么办）、tag → CI → OIDC 的日常发版、latest 与预发布 dist-tag、发错了用 deprecate 不用 unpublish，以及 E403 / EUSAGE provenance / EOTP / 0.0.0-stage / 404 / 版本端点 200 但根文档 404 这些报错的真实含义。自带 scripts/npm-publish.mjs 做状态判断、check、version、pack、首版、verify 和 trust 包装。当你要「发版」「首次发布」「改名」「配 trusted publisher」「npm 上版本不对」「dist-tag 指错了」「撤销信任」「deprecate」「npm 报 403/404/需要 2FA」时用它。它管 npm registry 与账号侧；产品特有的就绪检查、打包策略、沙盒演练走各自 creator 的 release 工具或 scripts/release.mjs。"
---

# npm 发布与 registry 账号侧

产品特有的就绪检查、打包策略和沙盒演练由各 creator 的 release 工具或 `scripts/release.mjs` 负责；**再往上是账号与 registry 的事**：信任关系、凭据、名字、标签、弃用、对账——这个技能管这一段，同时附带通用的 check / version / pack / verify 脚本，方便没有 creator 工具时单独使用。

本技能自带脚本（路径相对本 skill 目录）：

```bash
node scripts/npm-publish.mjs state <name> [version]      # 只看 registry JSON 判断状态
node scripts/npm-publish.mjs check <dir>                 # 通用发布就绪检查
node scripts/npm-publish.mjs version <dir> <part|version> # patch / minor / major / x.y.z
node scripts/npm-publish.mjs pack <dir> [--out <dir>]
node scripts/npm-publish.mjs first-publish <dir> --yes   # 本地首版（无 provenance）
node scripts/npm-publish.mjs verify <name> <version> [--tag latest] [--attempts 20]
node scripts/npm-publish.mjs trust plan <dir> --file <workflow.yml>
node scripts/npm-publish.mjs trust apply <dir> --file <workflow.yml>
node scripts/npm-publish.mjs trust list <name>
node scripts/npm-publish.mjs trust revoke <name> --id=<id>
```

脚本只依赖本仓库 SDK 的 `common/*`（随根 bundle 安装时已满足），不依赖某个 creator。`check` 只做通用发布面检查，产品自己的就绪检查（例如 DSH 兼容性、bundle patch）仍要另跑。`trust` 子命令只是把 `npm trust` 的 registry 和参数固定下来；2FA 仍然必须由真人在终端里完成，非 TTY 的走法见第四节。`first-publish` 默认就是 `--access public --provenance=false`，不要把这条本地方案用于日常版本。

## 一、先看清自己在哪一段

| 你在哪 | 判据（只认产物） | 走哪 |
|---|---|---|
| 包名**在 npm 上还不存在** | 版本端点 404，且 registry 的根文档也 404 | 「引导」——只能本地发一次 |
| 包已存在，要发新版 | registry 版本端点 200 | 打 tag，CI 用 OIDC 发 |
| 发了但别人装不到 | 版本端点 200 但**根文档** 404 | 等副本追平，别重发 |
| 只是要查/改信任 | —— | 「Trusted Publisher」 |

**判据只用 registry 的 JSON**：

```bash
curl -s https://registry.npmjs.org/<name>/<version> | jq '.version, ._npmUser'
```

或直接：

```bash
node scripts/npm-publish.mjs state <name> <version>
```

本机 `npm view` 走的是 `.npmrc` 里的 registry（国内常被镜像接管），**它会骗人**：包已经发了，它还显示旧版本。判断发布状态只认 `registry.npmjs.org` 的 JSON。

## 二、包名：scope 一旦加上，模块说明符会断

从裸包名改成 `@scope/pkg` 不是改一行 `package.json`：

| 位置 | 为什么必须改 |
|---|---|
| `package.json` 的 `name` | 发布名 |
| 配置里引用该包作为**模块说明符**的位置（`@scope/pkg`、`@scope/pkg/tools` 等） | 漏一处，包装得上但入口或资源加载不出来 |
| `createRequire(...).resolve('<pkg>/package.json')` 等解析包资源路径的地方 | 同上，漏了依赖目录就指空 |

凡是把包名当**模块说明符**的地方都要跟着改；只当稳定标识的（工具 id、沙箱目录名、仓库 URL、release 资产名）不要乱改。改完先跑项目自己的全量检查，让它告诉你漏了哪里。

## 三、引导：新包名的第一次

Trusted Publisher 只能配在**已经存在**的包上，所以第一次绕不过本地：

```bash
npm login                       # 或环境变量里给 NODE_AUTH_TOKEN
node scripts/npm-publish.mjs check .
node scripts/npm-publish.mjs first-publish . --yes
```

等价的手工命令：

```bash
npm publish --access public --provenance=false
```

两条都是硬要求，少一条就发不出去：

- 不写 `--access public` → 403（scope 下默认私有）
- 不写 `--provenance=false` → `EUSAGE: Automatic provenance generation not supported for provider: null`

**代价要认**：这样发出来的版本 `_npmUser` 是你本人，**没有 provenance**，且补不回来。首版发完立刻配信任（见下）。

## 四、Trusted Publisher：每包一份，2FA 只能真人

```bash
node scripts/npm-publish.mjs trust plan . --file release.yml   # 先看
node scripts/npm-publish.mjs trust apply . --file release.yml  # 真配
node scripts/npm-publish.mjs trust list <name>                 # 核对，记下返回的 id
node scripts/npm-publish.mjs trust revoke <name> --id=<id>     # 轮换/改名时用
```

等价的手工命令（镜像会配错，所以显式指定 registry）：

```bash
npm trust github <包名> --file release.yml --allow-publish --dry-run --registry https://registry.npmjs.org
npm trust github <包名> --file release.yml --allow-publish --registry https://registry.npmjs.org
npm trust list <包名> --registry https://registry.npmjs.org
npm trust revoke <包名> --id=<id> --registry https://registry.npmjs.org
```

`--file` 填仓库真实那个工作流文件名（例如 `.github/workflows/release.yml` 就写 `release.yml`）；改文件名就必须 revoke 旧的、配新的。

规则（逐条实测）：

- `--file` **只是文件名**，必须 `.yml`/`.yaml`；传路径报 `must be just a file not a path`；
- `--repo` **可省**，取自 `package.json` 的 `repository`（不是 git remote），清单里没写才必须给；
- **至少一个权限标志**：`--allow-publish` / `--allow-stage-publish`（别名 `--allow-staged-publish`）；
- 需要**账号 2FA + 对包有写权限**；
- **信任是 per-package 的**：改了名，新名字要**重新配一遍**，旧的信任不会跟过来；
- 成功返回 **201 Created**（不是 200）——脚本只把 200 当成功会误报失败。

**镜像会配错。** 本机 `.npmrc` 指向镜像时 npm 会警告 `may not support trusted publishing`，然后对着镜像配。必须显式 `--registry https://registry.npmjs.org`。

### 坑一：bypass-2FA 的 token 配不了信任

CI 常用的那种 `npm_` 开头、勾了 bypass 2FA 的 token，改信任会 403：

```
E403  Granular access tokens that bypass two-factor authentication
      may not perform this action.
```

它连 `npm trust list` 都读不了。能改信任的只有：网页登录得到的**会话 token**，或不勾 bypass 的 granular token + 当场给码。

### 坑二：非 TTY 拿不到链接

`npm trust` 的 2FA 走 npm 的 `otplease`，第一行是：

```js
if (!process.stdin.isTTY || !process.stdout.isTTY) throw err
```

所以 agent / 脚本里它直接抛 `EOTP`，并把链接**脱敏**成 `auth/cli/***`。`trust apply/list/revoke` 脚本只是透传 `npm trust`，同样受这个限制。

两种做法：

| 环境 | 可行做法 |
|---|---|
| 你本人的真终端 | `npm trust ...`，它打印链接、等你按 ENTER |
| agent / 脚本 | 见下面「非交互环境怎么走完」——**链接是能拿到的** |
| 只想看会配成什么 | `trust plan` / `--dry-run`，不需要 2FA |

**2FA 必须真人。** 安全密钥要插上触摸、指纹要按；程序注入的点击**不算**「用户激活」——页面停在原地，不报错，也不前进。真实记录：两轮注入点击各等 5 分钟超时，换成用户亲手点，同一秒就收到票据。

### 非交互环境怎么走完 2FA

脱敏发生在 **npm 的输出层**，registry 返回的响应体里 `authUrl` 和 `doneUrl` 是完整的。所以照 npm 内部做的三步自己发一遍就行：

1. `POST https://registry.npmjs.org/-/package/<escapedName>/trust`
   - 头：`authorization: Bearer <会话 token>`、`npm-auth-type: web`、`npm-command: trust`、`npm-session: <随机 uuid>`、`content-type: application/json`
   - 体：`[{"type":"github","claims":{"repository":"owner/repo","workflow_ref":{"file":"release.yml"}},"permissions":["createPackage"]}]`
2. 返回 `401` 时**响应体里就有完整 `authUrl`**：把它交给用户，他过 2FA；同时轮询 `doneUrl`
   （`202` 继续等，按 `retry-after`；`200` 拿到 `token`）
3. 带着票据重发第 1 步，加 `npm-otp: <ticket>`；`201` 即成功

三个细节，踩过才知道：

- **`npm-auth-type: web` 不能少**。缺这个头，会话 token 会被当成旧式凭据，直接回 `401 {"message":"Unauthorized"}`，**没有** `authUrl`——看起来像权限问题，其实是头不全。
- **scoped 包名要按 npa 的 `escapedName` 编码**：`@scope/name` → `@scope%2fname`。`encodeURIComponent` 会把 `@` 变成 `%40`，路由就不对。
- **`authUrl` 有效期很短**（分钟级）。等太久 `doneUrl` 会回 `404`，那一轮就废了，重新发一次第 1 步换新链接。

**核对信任时 `npm trust list` 同样要 2FA**，非交互环境一样走不通。改用探测：

```
不带 OTP 发一次第 1 步 → 200 表示已配好（幂等），401 表示还没配
```

## 五、日常发版：tag → CI → OIDC

```bash
node scripts/npm-publish.mjs version . patch    # 只改 package.json，不动 git
git add package.json && git commit -m "chore(release): X.Y.Z"
git tag vX.Y.Z && git push origin HEAD && git push origin vX.Y.Z
```

之后什么都不用跑。判断成功看 registry，不看 CI 的绿勾：

```bash
node scripts/npm-publish.mjs verify <name> <version>
```

或手工：

```bash
curl -s https://registry.npmjs.org/<name>/<version> | jq '{user: ._npmUser, att: .dist.attestations}'
# 走 OIDC 时应为：
# {"user":{"name":"GitHub Actions","trustedPublisher":{"oidcConfigId":"<trust list 里的 id>"}}, "att": {...}}
```

`oidcConfigId` 与 `npm trust list` 的 `id` 对得上，才是真的走了 OIDC。

**移动 tag 的唯一合法时机**：门禁阶段就红了、npm 上没有这个版本、Release 也没建——即「没被任何人拿到」。一旦发布过，只能打新版本。

## 六、版本与标签

- `latest` 是别人 `npm i <name>` 装到的那个。**只有真正的稳定版才推到 `latest`。**
- 预发用 `next`：`npm publish --tag next`，装的人要显式 `@next`。别自造 `beta1` 这类名字。
- 改现成版本的标签：`npm dist-tag add <name>@<ver> latest`。**这一步要登录，CI 的 OIDC 票只覆盖 publish**，覆盖不了 dist-tag。
- 一个版本号**只能发一次**。发出去就改不了，只能发新版本。

## 七、发错了怎么办

| 情况 | 做法 | 不要做 |
|---|---|---|
| 版本内容有错 | 发补丁版本 | `npm unpublish`——会打断所有锁了版本的依赖 |
| 版本不该被安装 | `npm deprecate <name>@<ver> "原因"` | 删包 |
| 改了包名 | 新名字发一版，旧名标弃用 | 以为 npm 支持改名（它不支持） |
| 信任配错了 | `npm trust revoke` 再重配 | 留着旧条目 |

`deprecate` 本该只是**声明**：装着的人仍能用，看到警告而已。**但在本仓库的账号上实测出了意外**——

对旧包执行 `npm deprecate <旧包名> "Renamed to @scope/…"` 之后，整个包变成了墓碑：

```json
{"_id":"<旧包名>","name":"<旧包名>","time":{…},"_rev":"…"}   // 没有 versions / dist-tags
npm error 404 Unpublished on <日期>
```

全部版本 404，`time.modified` 与那次 deprecate 的时刻一致。**所以别把 deprecate 当成「安全无害」的动作**：它可能把整包带走。

- 动手前：确认这个包**还需要被别人安装**吗？不需要才做；需要就先只发新版本，弃用等确认没依赖了再说。
- 动手后：立刻查版本端点 `registry.npmjs.org/<pkg>/<ver>`，别只看根文档（它可能只剩墓碑）。
- 已经被下架：名字 24 小时内不能复用；用新名字继续发即可，已装的人不受影响。

## 八、报错反查

| 系统原文 | 真实原因 | 怎么办 |
|---|---|---|
| `E403 ... bypass two-factor authentication may not perform this action` | 用了 bypass-2FA token 改信任 | 网页会话，或浏览器表单 |
| `EUSAGE: Automatic provenance generation not supported for provider: null` | 本地发布却要生成 provenance | 加 `--provenance=false` |
| `404 Not Found - PUT .../<pkg>`（publish 时） | **不是包不存在**，是匿名发布 | 加 token，或配 Trusted Publisher |
| `cannot publish over the previously published versions` | 版本已在 registry | 改版本号发新的；别动旧 tag |
| `EOTP` + `auth/cli/***` | 非 TTY，npm 不给完整链接 | 真终端，或自己发一遍请求（见四） |
| 版本端点 200 但根文档 404 | registry 副本延迟 | 等；用版本端点核对 |
| `404 Unpublished on <日期>` | 包被整包下架（不是弃用） | 见七；新名字重发 |
| `0.0.0-stage` 占位出现 | npm 11 暂存发布的中转状态 | 等真版本落地，别重发 |
| `publish` 成功但 npm 上查不到 | 输出被管道吞了退出码（`npm publish \| tee`） | 看产物：版本端点 |

## 不要做

- 不要本地 `npm publish` 日常版本——没有 provenance，且版本与 tag 在推 tag 那一刻才对账。
- 不要把发布命令接进管道；`npm publish | tee log` 的退出码是 `tee` 的，失败也会「成功」。
- 不要随手 `deprecate` 一个还有人在装的包——本仓库账号上它把整包带走过。
- 不要用 `unpublish` 修内容问题；用 `deprecate` + 新版本。
- 不要在镜像 registry 上配 Trusted Publisher（npm 会警告 `may not support trusted publishing`）。
- 不要只信 CI 的绿勾；看 registry 的 `_npmUser` 与 `attestations`。
- 不要移动一个**已经被消费**的 tag。
- 不要指望 `npm trust` 在非交互环境里能配成功——它连链接都给不出来。
