# @morning-start/dsh-factory-sdk

One package for Creator authors, factory hosts, and plugin developers who want
the reusable development workflows without installing any host. It has three
layers with a one-way dependency between them:

- the **hosted half** — the Creator contract, lifecycle/orchestration, the DSH
  adapter and the factory service;
- the **common capability layer** (`./common/*`) — operations that are the same
  across implementation classes and products: npm release mechanics, repository
  setup, market-entry mechanics, privacy scanning, the generic rule engine,
  template generation and filesystem helpers. Node built-ins only; no class
  contract, host, or product default;
- the **DSH workflow half** (`./workflow/*`) — the DSH bundle/creator scheme and
  the DSH-specific wrappers over common (DSH readiness checks, sandbox
  rehearsal, the DSH rule vocabulary/handlers, DSH market schema).

## Entry points

| Subpath | What it is |
|---|---|
| `.` (root) | everything from the hosted half (`contract`, `core`, `dsh`) |
| `./contract` | manifest and `CreatorContext` types, `validateManifest`, resource-key rules, error codes, protocol version |
| `./core` | `ResourceQueue`, `CreatorRegistry`, `createCreatorContext` — for someone embedding their own host |
| `./testing` | `createMockContext`, `validateManifest`, `checkCreatorConformance`, `checkCreatorPackage` |
| `./report` | `Finding` / `Report` / `StepResult` types and pure helpers (`createReport`, `summarizeFindings`, `failuresOf`, `formatFinding`, `formatFindings`) |
| `./common`, `./common/*` | the class-agnostic common capability layer (see below) |
| `./workflow/*` | the DSH workflow modules: DSH scheme engines + DSH wrappers over common |
| `./infra/*` | compatibility forwarders into `./common/infra/*` (`fs-walk`, `path-guard`) |

`./common/*` currently ships:

| Module | What it does |
|---|---|
| `release` | npm release readiness (generic), semver subset, version bump, `npm pack` surface, publish, verify, GitHub Release |
| `ship` | the ordered post-push pipeline: check → pack → publish → release → verify (readiness is injectable; defaults to the generic `inspectRelease`) |
| `repo` | GitHub repository setup/alignment: `planRepository` / `createRepository` / `updateRepository` + `handleRepo` / `githubSlug`; the discovery `topic` is required caller data, never defaulted |
| `market` | market-entry mechanics: URL → filename (`entrySlug`, `renderEntry` YAML, quoting); market schemas stay in the class layer |
| `privacy` | `scanPrivacy(root, { authorEmails, include })` — credential, home-path and author-email scan with redacted findings |
| `checks` | generic `checks.json` project-check runner (`configNames`, `ruleTypes`, `handlers` injectable) |
| `rules` | generic rule engine + class-agnostic rule types; `options.handlers` adds class-specific types |
| `rule-types` | the common rule-type vocabulary |
| `generate` | the generic recipe-driven template engine |
| `git` | git remote helpers (`run`, `readRemote`) |
| `infra/fs-walk`, `infra/path-guard` | the shared low-level filesystem helpers |

`./workflow/*` currently ships:

| Module | What it does |
|---|---|
| `release` | DSH readiness (bundle patch + running-DSH compatibility), runtime-pnpm publisher fallback, `rehearseRelease` in a DSH sandbox; re-exports the common npm mechanics |
| `ship` | `shipRelease` with DSH readiness as the default first step |
| `repo` | DSH repository setup with the `dsh-plugin` topic as the product default |
| `market` | DSH plugin-market entry: build, validate, repository checks (uses the common entry mechanics) |
| `checks` | DSH project-check runner over the common engine with the DSH rule vocabulary/handlers |
| `rules` | the DSH rule handlers (`session-message-identity`, `undeclared-inject`, `manifest-shape`, `errors-card`, `template-variants`, `release-pipeline`, …) and the existing `runRules` / `maskSource` / `offsetOfLine` exports |
| `rule-types` | the DSH rule-type vocabulary |
| `bundle-check` | read-only structural check of a DSH bundle (manifest, patch, locale/icon exports, skills, privacy, capabilities) |
| `errors-card` | parse and validate the `errors/` card format |
| `scaffold` | the DSH bundle scheme: recipe-driven bundle generation; callers pass `recipe` and (for preset scope) `presetSource` — no product path is baked in |
| `standard` | the DSH bundle standard data: required files, rules, standard version, manifest items |
| `conform` | audit a project against the DSH bundle standard, plan and apply normalisation; callers inject `templateDir`, `workflowTemplate`, `workflowMarker` and `presetSource` |
| `adopt` | the adoption vocabulary over `conform`: `auditProject`, `planAdoption`, `applyAdoption`, `adopt` |
| `sandbox` | isolated DSH sandbox lifecycle (create/start/stop/status/doctor/update/rename/remove/http/seed/model) |
| `test-model` | capture the user's test model once and apply it to new sandboxes |
| `ui` | headless-browser (CDP) screenshots, assertions and real input for a sandbox page |

`workflow/generate`, `workflow/privacy`, `workflow/release` (the generic half),
`workflow/ship`, `workflow/repo`, `workflow/market`, `workflow/checks` and
`workflow/rules` keep their old import paths as thin wrappers or re-exports over
`common/*`, so existing callers keep working.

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
`workflow/*` and `infra/*` stay independent of `contract`/`core`/`dsh` as well,
and may depend on `common/*` in one direction only. Nothing does work at import
time, every path/option is an argument, and product-specific template, preset
and schema data stay in the product package.

That includes the DSH bundle scheme (`scaffold` / `standard` / `conform` /
`adopt`): the engines live here but take the product assets as options —
`recipe` (the recipe directory), `presetSource` (the cordis.patch.yml holding
the shipped preset block), `templateDir`, `workflowTemplate` and
`workflowMarker`. `creators/plugin-creator/lib/bundle-assets.js` names those
files, and the creator's `lib/` modules are thin wrappers over this SDK.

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
