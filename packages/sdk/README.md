# @morning-start/dsh-factory-sdk

One package for Creator authors, factory hosts, and plugin developers who want
the reusable development workflows without installing any host. It has two
halves with a one-way dependency between them:

- the **hosted half** — the Creator contract, lifecycle/orchestration, the DSH
  adapter and the factory service;
- the **standalone half** — workflow engines, infrastructure and report shapes
  that run in a plain Node process (Node built-ins only; no host, no Cordis,
  no DSH runtime).

## Entry points

| Subpath | What it is |
|---|---|
| `.` (root) | everything from the hosted half (`contract`, `core`, `dsh`) |
| `./contract` | manifest and `CreatorContext` types, `validateManifest`, resource-key rules, error codes, protocol version |
| `./core` | `ResourceQueue`, `CreatorRegistry`, `createCreatorContext` — for someone embedding their own host |
| `./testing` | `createMockContext`, `validateManifest`, `checkCreatorConformance` |
| `./report` | `Finding` / `Report` / `StepResult` types and pure helpers (`createReport`, `summarizeFindings`, `failuresOf`, `formatFinding`, `formatFindings`) |
| `./workflow/*` | the development workflow modules (see below) |
| `./infra/*` | low-level helpers shared by workflow modules (`fs-walk`, `path-guard`) |

`./workflow/*` currently ships:

| Module | What it does |
|---|---|
| `release` | npm release readiness, version bump, `npm pack` surface, publish, verify, GitHub Release, rehearse |
| `ship` | the ordered post-push pipeline: check → pack → publish → release → verify |
| `repo` | GitHub repository setup/alignment (`gh repo create/edit`, topic, visibility, `repository` field) |
| `market` | DSH plugin-market entry: build, validate, render, repository checks |
| `checks` | `checks.json` project-check runner |
| `rules` | the rule engine + the domain rule implementations |
| `rule-types` | the rule-type vocabulary |
| `bundle-check` | read-only structural check of a DSH bundle (manifest, patch, locale/icon exports, skills, privacy, capabilities) |
| `errors-card` | parse and validate the `errors/` card format |
| `generate` | recipe-driven template generator (the generic engine) |
| `sandbox` | isolated DSH sandbox lifecycle (create/start/stop/status/doctor/update/rename/remove/http/seed/model) |
| `test-model` | capture the user's test model once and apply it to new sandboxes |
| `ui` | headless-browser (CDP) screenshots, assertions and real input for a sandbox page |

`./infra/fs-walk` and `./infra/path-guard` are the shared low-level helpers the
workflow modules import.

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
import { inspectRelease, packRelease } from '@morning-start/dsh-factory-sdk/workflow/release'

const report = await inspectRelease('/path/to/plugin')
if (report.ok) {
  const packed = packRelease('/path/to/plugin', '/tmp/out')
}
```

These modules do not import `contract`, `core`, `dsh`, Cordis, DSH or any
third-party package (a test — `test/boundary.test.mjs` — scans the import
graph and fails when that boundary is crossed). They do not do anything at
import time and take all paths/options as arguments; product-specific template
and preset files stay in the product package, not here. The DSH bundle
"scheme" itself (`scaffold`, `standard`, `conform`, `adopt`) remains in
`creators/plugin-creator/lib` because it is tied to the shipped DSH preset
block and templates; it calls into these SDK modules through thin wrappers.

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

The full design is in `docs/design/` in the repository.
