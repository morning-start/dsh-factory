# @morning-start/dsh-factory-sdk

One package for Creator authors, factory hosts, and plugin developers who want
the reusable development workflows without installing any host. It has two
layers with a one-way dependency between them:

- the **hosted half** — the Creator contract, lifecycle/orchestration, the DSH
  adapter and the factory service;
- the **common capability layer** (`./common/*`) — operations that are the same
  across implementation classes and products: npm release mechanics, npm account
  login/trust flows, repository setup, market-entry mechanics, privacy scanning,
  the generic rule engine, template generation and filesystem helpers. Node
  built-ins only; no class contract, host, or product default.

The SDK is currently **private**: it remains a separate workspace package for source,
tests and a possible future release, but it is not published to npm on its own. The root
plugin builds it and packs it inside the plugin tarball through `bundleDependencies`.

Creator-specific tooling is **not** SDK content. This repository is a collection
of creators (`creators/plugin-creator`, `creators/magpie-creator`, ...); the DSH
bundle scheme, DSH rule handlers, sandbox lifecycle, DSH market schema and each
creator's presets/templates/skills/error cards live in that creator's own
package. A creator may depend on the SDK contract and on `common/*`, but the SDK
never depends on a creator and `common/*` never learns an ecosystem's name.

## Entry points

| Subpath | What it is |
|---|---|
| `.` (root) | everything from the hosted half (`contract`, `core`, `dsh`) |
| `./contract` | manifest and `CreatorContext` types, `validateManifest`, resource-key rules, error codes, protocol version |
| `./core` | `ResourceQueue`, `CreatorRegistry`, `createCreatorContext` — for someone embedding their own host |
| `./testing` | `createMockContext`, `validateManifest`, `checkCreatorConformance`, `checkCreatorPackage` |
| `./report` | `Finding` / `Report` / `StepResult` types and pure helpers (`createReport`, `summarizeFindings`, `failuresOf`, `formatFinding`, `formatFindings`) |
| `./common`, `./common/*` | the class-agnostic common capability layer (see below) |

`./common/*` currently ships:

| Module | What it does |
|---|---|
| `release` | npm release readiness (generic), semver subset, version bump, `npm pack` surface, publish, verify, GitHub Release |
| `npm-account` | npm web login, npmrc token read/write, web-2FA challenge polling, Trusted Publisher create/list/revoke, GitHub trust body construction; fetch/sleep/URL callback injectable |
| `ship` | the ordered post-push pipeline: check → pack → publish → release → verify (readiness is injectable; defaults to the generic `inspectRelease`) |
| `repo` | GitHub repository setup/alignment: `planRepository` / `createRepository` / `updateRepository` + `handleRepo` / `githubSlug`; the discovery `topic` is required caller data, never defaulted |
| `market` | market-entry mechanics: URL → filename (`entrySlug`, `renderEntry` YAML, quoting); market schemas stay in the class layer |
| `privacy` | `scanPrivacy(root, { authorEmails, include })` — credential, home-path and author-email scan with redacted findings |
| `checks` | generic `checks.json` project-check runner (`configNames`, `ruleTypes`, `handlers` injectable) |
| `rules` | generic rule engine + class-agnostic rule types; `options.handlers` adds class-specific types |
| `rule-types` | the common rule-type vocabulary |
| `generate` | the generic recipe-driven template engine |
| `git` | git remote helpers (`run`, `readRemote`) |
| `common/infra/fs-walk`, `common/infra/path-guard` | the shared low-level filesystem helpers |

## Creator uses one helper

```ts
import { defineCreatorPlugin } from '@morning-start/dsh-factory-sdk'
import { creatorManifest } from './manifest.js'
import { activate } from './activate.js'

export const { name, Config, inject, apply } = defineCreatorPlugin(creatorManifest, activate)
```

`Config` is a Standard Schema pass-through so Cordis can load the plugin; the
core still validates and normalises through `manifest.configSchema` once before
`activate`. `inject` is `['tools']` when the manifest requires `tools`: keep it
in the re-export so Cordis waits for the tools service before calling `apply`
(if it is lost, the helper defers activation itself until tools exists).

At apply time the helper decides, and switches reactively through
`ctx.inject(['dsh-factory'], …)`:

- `ctx.get('dsh-factory')` answers → hand
  `{ manifest, activate, config, host }` to the installed factory, which owns
  the shared queue and registry. `host` is the Creator's own Cordis scope
  (tools, events, logging, config), so its tools register in its own preset
  scope instead of the Host root.
- No factory → build a local `ResourceQueue` + `CreatorRegistry` from this same
  package, adapt the current Cordis context to `HostServices`, activate the
  Creator, and dispose in reverse order when the plugin unloads. If the factory
  appears later, the local runtime is stopped and the Creator registers with
  the factory; if the factory goes away while the Creator is still active, a
  fresh local runtime is started.

The Creator code is identical in both modes. Cross-Creator coordination needs
the installed factory; without it every Creator gets its own local runtime.

## Standalone workflows

```ts
import { inspectRelease, packRelease } from '@morning-start/dsh-factory-sdk/common/release'

const report = await inspectRelease('/path/to/plugin')
if (report.ok) {
  const packed = packRelease('/path/to/plugin', '/tmp/out')
}
```

`common/*` imports only Node built-ins and its own files — a test
(`test/boundary.test.mjs`) scans the import graph and fails when a common module
reaches a class contract, host, product module, or third-party package, and
also fails if the common source names a product (`dsh`, `deepseek`, `magpie`).
The test also asserts the SDK has no creator-specific `workflow/` or `infra/`
source tree. Nothing does work at import time, every path/option is an argument,
and product-specific template, preset and schema data stay in the product
package.

The built-in DSH creator is the reference consumer of this boundary:
`creators/plugin-creator/lib/` holds its own DSH bundle scheme engines
(`scaffold-engine.js`, `conform-engine.js`, `adopt-engine.js`), DSH wrappers
over `common/*` (`release.js`, `ship.js`, `repo.js`, `market.js`, `checks.js`,
`rules.js`), and product assets (`bundle-assets.js`); `creators/magpie-creator/`
imports `common/privacy` and `common/repo` directly. Neither is SDK content.

## Host side

`createFactoryService(ctx)` is what the `@morning-start/dsh-factory` bundle
mounts as the `dsh-factory` service. It owns one shared `ResourceQueue` and
`CreatorRegistry`, binds each registration to that Creator's HostServices,
activates in `(priority, id)` order, logs activation failures once, and exposes
`list()`, `whenIdle()` and `disposeAll()` for diagnostics and tests.

## Testing a Creator without a host

`checkCreatorConformance({ manifest, activate, config })` validates the
manifest, activates the Creator on a mock context, checks the returned handle
is well-formed, and calls `deactivate` twice (the contract requires it to be
idempotent). It returns `{ ok, problems, tools }` as data.

`checkCreatorPackage(directory)` does the same for a package on disk: only
packages that declare `@morning-start/dsh-factory-sdk` are considered; it scans
the package's `exports` (plus `main`) cheaply first and imports only a module
whose text mentions both `manifest` and `activateCreator`. The result is
`{ applicable, ok, problems, tools, entry? }`; `applicable: false` means the
package is not a factory Creator. `dsh_plugin_check` uses it to append a
`creator:conformance` check, and `dsh_project_check` builds its `ok` / `summary`
/ `checks` through `createReport` from `./report`.

The full design is in `docs/design/` in the repository.
