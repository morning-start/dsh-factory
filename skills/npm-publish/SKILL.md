---
name: npm-publish
description: "把包发到 npm 上，以及发完之后账号与 registry 侧怎么管。发初版 = 先走 npm 发包（本地首版、--access public、--provenance=false、2FA 授权），再配 Trusted Publisher（每包一份、权限、repo/workflow、201/409 处理）；发新版 / 发版 = 正常发布流程（改版本 → 提交 → 打 tag → 推送 → CI OIDC → verify）。还包含网页登录、workspace 包的打包改写、latest 与预发布 dist-tag、发错了用 deprecate 不用 unpublish、撤销和核对信任，以及 E403 / EUSAGE provenance / EOTP / 0.0.0-stage / 404 / 版本端点 200 但根文档 404 这些报错的真实含义。自带 scripts/npm-publish.mjs。当你要「发初版」「发新版」「发版」「登录 npm」「配 trusted publisher」「npm 上版本不对」「dist-tag 指错了」「撤销信任」「deprecate」「npm 报 403/404/需要 2FA」时用它。产品特有的就绪检查、打包策略、沙盒演练仍走各自 creator 的 release 工具或 scripts/release.mjs。"
---

# npm 发布与 registry 账号侧

先分清两种流程：

- **发初版**：这个包名还没在 npm 上——必须本地 `npm publish` 一次，然后立刻配 **Trusted Publisher**。两部分都做完才算发完初版。
- **发新版 / 发版**：包已经存在——走**正常发布流程**：改版本 → 提交 → 打 tag → 推送 → CI 用 OIDC 发布。

产品特有的就绪检查、打包策略和沙盒演练由各 creator 的 release 工具或 `scripts/release.mjs` 负责；账号、registry、npm 发布和 trust 由这个技能负责。

本技能自带脚本（路径相对本 skill 目录）：

```bash
node scripts/npm-publish.mjs login [--no-save] [--npmrc <path>]   # 网页登录，写会话 token
node scripts/npm-publish.mjs state <name> [version]               # 只看 registry JSON 判断状态
node scripts/npm-publish.mjs check <dir>                          # 通用发布就绪检查
node scripts/npm-publish.mjs first-release <dir> --yes --file <workflow.yml> [--repo owner/repo] [--tarball <tgz>] [--dry-run] # 发初版：发包 + trust
node scripts/npm-publish.mjs version <dir> <part|version>         # patch / minor / major / x.y.z
node scripts/npm-publish.mjs pack <dir> [--out <dir>]
node scripts/npm-publish.mjs verify <name> <version> [--tag latest] [--attempts 20]
node scripts/npm-publish.mjs trust plan <dir> --file <workflow.yml>
node scripts/npm-publish.mjs trust apply <dir> --file <workflow.yml>
node scripts/npm-publish.mjs trust list <name>
node scripts/npm-publish.mjs trust revoke <name> --id=<id>
```

脚本只依赖本仓库 SDK 的 `common/*`（随根 bundle 安装时已满足），不依赖某个 creator。npm 账号流程的 registry 请求、轮询和重试已经在 `@morning-start/dsh-factory-sdk/common/npm-account` 里实现，**不要自己手写 curl 或依赖 TTY**。

**长命令要以后台任务运行。** `login`、`first-release` 以及需要 2FA 的 `trust apply` 会先打印授权链接，再等用户打开链接；在 agent 里用后台任务启动，读到 `auth-url:`（或 npm 打印的 `Authenticate your account at:`）后把链接交给用户，任务会在用户授权后自己继续。不要用 `| tee` 或等命令结束才去读输出。

## 一、先判断：发初版，还是发新版 / 发版

| 你在哪 | 判据（只认 registry 的产物） | 走哪 |
|---|---|---|
| **发初版**：包名在 npm 上还不存在 | 版本端点 404，且 registry 根文档也 404 | 「发初版」：npm 发包 + trust 配置 |
| **发新版 / 发版**：包已存在 | 版本端点 200 | 「发新版 / 发版」：正常发布流程 |
| 还没有登录凭据 | `readNpmToken` 找不到 token，或请求返回 401/ENEEDAUTH | 「登录」 |
| 只是补/查/改信任 | —— | 「Trusted Publisher 管理」 |
| 发了但别人装不到 | 版本端点 200 但**根文档** 404 | 等副本追平，别重发 |

判断发布状态只认 `registry.npmjs.org` 的 JSON：

```bash
curl -s https://registry.npmjs.org/<name>/<version> | jq '.version, ._npmUser'
```

或直接：

```bash
node scripts/npm-publish.mjs state <name> <version>
```

本机 `npm view` 走的是 `.npmrc` 里的 registry（国内常被镜像接管），**它会骗人**：包已经发了，它还显示旧版本。判断发布状态只认 `registry.npmjs.org` 的 JSON。

## 二、登录：先拿到 npm 会话 token

```bash
node scripts/npm-publish.mjs login
```

脚本会：

1. `POST https://registry.npmjs.org/-/v1/login`（带 `npm-auth-type: web`）；
2. 打印 `auth-url: https://www.npmjs.com/login?...`，等用户在浏览器里完成登录；
3. 轮询 `doneUrl`（202 继续等，200 拿到 token），把 token 写入 npm 用户的 `.npmrc`，键是 `//registry.npmjs.org/:_authToken`。

`--no-save` 不写 `.npmrc`；`NODE_AUTH_TOKEN` / `NPM_TOKEN` 环境变量优先于 `.npmrc`。脚本不打印 token。

**token 的取舍**：

- 网页登录得到的**会话 token**可以用于 `trust` 和账号操作；它可能需要当场完成 2FA，脚本会处理这个挑战。
- CI 常用的 `npm_` 开头、勾了 bypass 2FA 的 granular token，**不能**改信任 / 账号设置；这类请求会 `403`：
  ```
  E403  Granular access tokens that bypass two-factor authentication
        may not perform this action.
  ```
- npm 11 已开始限制 bypass-2FA token 用于账号修改和直接发布；能走网页登录 / OIDC 就不要依赖这类长期 token。

## 三、包名：scope 一旦加上，模块说明符会断

从裸包名改成 `@scope/pkg` 不是改一行 `package.json`：

| 位置 | 为什么必须改 |
|---|---|
| `package.json` 的 `name` | 发布名 |
| 配置里引用该包作为**模块说明符**的位置（`@scope/pkg`、`@scope/pkg/tools` 等） | 漏一处，包装得上但入口或资源加载不出来 |
| `createRequire(...).resolve('<pkg>/package.json')` 等解析包资源路径的地方 | 同上，漏了依赖目录就指空 |

凡是把包名当**模块说明符**的地方都要跟着改；只当稳定标识的（工具 id、沙箱目录名、仓库 URL、release 资产名）不要乱改。改完先跑项目自己的全量检查，让它告诉你漏了哪里。

## 四、发初版：npm 发包 + Trusted Publisher 配置

**发初版不是只发包。** Trusted Publisher 只能配在已经存在的包上，所以顺序固定为：

1. 本地 npm 发包一次（无 provenance）；
2. 给这个包配置 Trusted Publisher。

一条命令完成两半：

```bash
node scripts/npm-publish.mjs login
node scripts/npm-publish.mjs check .
node scripts/npm-publish.mjs first-release . --yes --file release.yml --repo owner/repo
```

`first-release` 会先校验 trust 参数（`--file`/`repo`），再执行发包，**发包成功后自动调用 trust apply**。`--dry-run` 只演练发包并打印 trust plan，不提交任何配置。若 package.json 里已有 `repository`，`--repo` 可以省略。

### 4.1 发包部分

`first-release` 的发包等价于：

```bash
npm publish --access public --provenance=false --registry https://registry.npmjs.org
```

两条参数是硬要求，少一条就发不出去：

- 不写 `--access public` → 403（scope 下默认私有）
- 不写 `--provenance=false` → `EUSAGE: Automatic provenance generation not supported for provider: null`

**2FA 怎么办**：npm 自己的 `otplease()` 在非 TTY 下会直接抛 `EOTP`，并且不打印完整链接。`first-release` 用 `scripts/npm-tty.cjs` 预加载 npm，让 npm 认为 stdin/stdout 是 TTY，并以 `npm_config_browser=false`（等价 `--browser=false`）运行；npm 会打印 `Authenticate your account at:` 的完整 URL 并轮询 `doneUrl`。用户打开链接完成 2FA 后，npm 带着 OTP 重试发布。**2FA 仍然必须真人完成**，脚本不会绕过。

**一条命令会有两次授权**：第一次是 npm 发布的 2FA（npm 打印 `Authenticate your account at:`），发布成功后第二次是 trust 的 2FA（脚本打印 `auth-url:`）。以后台任务运行时，读到第一个链接就交给用户；用户批准后任务继续，再读输出拿第二个链接。

**代价要认**：这样发出来的版本 `_npmUser` 是你本人，**没有 provenance**，且补不回来；后续新版走 CI/OIDC 才有 provenance。

**workspace 依赖必须先打包**：如果 `package.json` 的依赖里还有 `workspace:` 协议，直接 `npm publish` / `npm pack` 会把它原样带进 registry，装包会失败。先在目录里用 `pnpm pack --pack-destination <tmp>`，检查 tarball 里的依赖已经变成 `^X.Y.Z`，再：

```bash
node scripts/npm-publish.mjs first-release <dir> --yes --file release.yml \
  --repo owner/repo --tarball <tmp>/<name>-X.Y.Z.tgz
```

**如果发包成功但 trust 失败**：不要重新跑 `first-release`（会尝试重发同一个版本）。直接用 `trust apply` 重试；包已经在 npm 上，trust 可以单独补。

### 4.2 Trusted Publisher：发初版必做，后续可管理

```bash
node scripts/npm-publish.mjs trust plan . --file release.yml    # 先看配置，不联网
node scripts/npm-publish.mjs trust apply . --file release.yml   # 单独补/重配
node scripts/npm-publish.mjs trust list <name>                  # 核对，记下 id
node scripts/npm-publish.mjs trust revoke <name> --id=<id>      # 轮换/改名时用
```

脚本直接实现 npm 的 trust registry API，不再依赖交互式 `npm trust`：

- `trust apply` 发 `POST /-/package/<escapedName>/trust`；
- registry 返回 `401 { authUrl, doneUrl }` 时打印 `auth-url:`，轮询 `doneUrl` 拿到 OTP，再用 `npm-otp` 重发；
- 成功返回 **201 Created**（脚本接受所有 2xx，不把 200 写死）；
- 已有配置时返回 **409**：先 `trust list` 看现有配置是否与 `--file`/`--repo` 一致，一致就保留，不一致才 `trust revoke` 后重建，不要盲目覆盖。

`--file` 填仓库真实那个工作流文件名（例如 `.github/workflows/release.yml` 就写 `release.yml`）；改文件名就必须 revoke 旧的、配新的。`--repo` 默认从 `package.json` 的 `repository` 推 `owner/repo`；没有 `repository` 才必须显式给。

规则：

- `--file` **只是文件名**，必须 `.yml`/`.yaml`；
- **至少一个权限**：默认 `--allow-publish`；需要暂存发布时加 `--allow-stage-publish`；只给 stage 用 `--stage-only`；
- 需要**账号 2FA + 对包有写权限**，并且必须在 `registry.npmjs.org` 上操作；
- **信任是 per-package 的**：改名后新名字要重新配，旧信任不会跟过来；
- `trust list/apply` 的 registry 认证请求需要网页会话 token；如果 token 只有 bypass-2FA 权限，会得到 403，先重新 `login`。

**不要用 `npm trust` 的非交互输出当授权链接。** 直接运行 npm CLI 时，非 TTY 下 `otplease()` 会抛 `EOTP` 且不显示完整 URL；本 skill 的 `trust` 脚本走 registry 的 web-2FA 流程，不需要 TTY，也不依赖 npm 的脱敏输出。

## 五、发新版 / 发版：正常发布流程

包已经在 npm 上之后，**发新版和发版都是这条正常流程**，不再走本地的 `first-release`。顺序固定：

```bash
# 1. 改版本（只改 package.json，不改 git）
node scripts/npm-publish.mjs version . patch

# 2. 提交
git add package.json
git commit -m "chore(release): X.Y.Z"

# 3. 打 tag（必须在提交之后）
git tag vX.Y.Z

# 4. 推送提交和 tag
git push origin HEAD
git push origin vX.Y.Z
```

如果仓库有多个 package（例如根包和 SDK），每个包的版本在自己的 `package.json` 里维护，不要求一致；改哪个包就 bump 哪个目录，改完一起提交后再按各包的 tag 约定打 tag。`version` 脚本一次只改一个目录，多包时对每个要改的目录分别运行。

如果仓库给多个包约定了不同的 tag 前缀（例如插件用 `vX.Y.Z`、SDK 用 `sdk-vX.Y.Z`），按仓库约定分别打 tag，并让每个 tag 只触发对应包的发布 job；不要用根包的 tag 去发 SDK，也不要用 SDK tag 去发根包。

之后交给 CI：tag 触发 release workflow，校验 tag 与 `package.json` 版本一致，用 OIDC 发布（Trusted Publisher 对应的 `release.yml`）。**不要在本地 npm publish 新版本**；本地发布只属于发初版，而且没有 provenance。

判断成功看 registry，不看 CI 的绿勾：

```bash
node scripts/npm-publish.mjs verify <name> <version>
```

或手工：

```bash
curl -s https://registry.npmjs.org/<name>/<version> | jq '{user: ._npmUser, att: .dist.attestations}'
# 走 OIDC 时应为：
# {"user":{"name":"GitHub Actions","trustedPublisher":{"oidcConfigId":"<trust list 里的 id>"}}, "att": {...}}
```

`oidcConfigId` 与 `trust list` 的 `id` 对得上，才是真的走了 OIDC。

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
| 信任配错了 | `trust revoke` 再重配 | 留着旧条目 |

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
| `E403 ... bypass two-factor authentication may not perform this action` | 用了 bypass-2FA token 改信任/账号 | 用 `login` 拿网页会话 token，或去浏览器操作 |
| `EUSAGE: Automatic provenance generation not supported for provider: null` | 本地发布却要生成 provenance | 加 `--provenance=false`（`first-release` 已带） |
| `404 Not Found - PUT .../<pkg>`（publish 时） | **不是包不存在**，是匿名发布 | 先 `login`，或配 Trusted Publisher |
| `cannot publish over the previously published versions` | 版本已在 registry | 改版本号发新的；别动旧 tag |
| `EOTP` + `auth/cli/***` | 直接跑 npm CLI 时非 TTY，npm 把链接脱敏了 | 用本 skill 的 `login` / `first-release` / `trust`，或真终端 |
| `trust apply` 返回 409 | 该包已有 Trusted Publisher 配置 | 先 `trust list`，一致就保留；不一致再 revoke |
| 版本端点 200 但根文档 404 | registry 副本延迟 | 等；用版本端点核对 |
| `404 Unpublished on <日期>` | 包被整包下架（不是弃用） | 见七；新名字重发 |
| `0.0.0-stage` 占位出现 | npm 11 暂存发布的中转状态 | 等真版本落地，别重发 |
| `publish` 成功但 npm 上查不到 | 输出被管道吞了退出码（`npm publish \| tee`） | 看产物：版本端点 |

## 不要做

- 不要本地 `npm publish` 新版本——新版本走正常发布流程；本地发布只属于发初版，且没有 provenance。
- 不要把发布/登录命令接进管道；`npm publish | tee log` 的退出码是 `tee` 的，失败也会「成功」，登录链接也可能被吞掉。
- 不要只发初版不配 trust——发初版必须完成 npm 发包和 Trusted Publisher 配置两半。
- 不要跳过「提交」直接打 tag 或推送——tag 必须指向包含版本改动的提交。
- 不要随手 `deprecate` 一个还有人在装的包——本仓库账号上它把整包带走过。
- 不要用 `unpublish` 修内容问题；用 `deprecate` + 新版本。
- 不要在镜像 registry 上配 Trusted Publisher。
- 不要只信 CI 的绿勾；看 registry 的 `_npmUser` 与 `attestations`。
- 不要移动一个**已经被消费**的 tag。
- 不要把程序自动点击当成 2FA；真人必须完成授权。
