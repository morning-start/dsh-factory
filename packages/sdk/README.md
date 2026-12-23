# @morning-start/dsh-factory-sdk

One package for Creator authors and factory hosts. It combines:

- `./contract` — the Creator contract: manifest and `CreatorContext` types,
  `validateManifest`, resource-key rules, error codes, protocol version.
- `.` (root) — everything, including the orchestration core: `ResourceQueue`,
  `CreatorRegistry`, `createCreatorContext`, and `defineCreatorPlugin`.
- `./core` — the orchestration part alone, for someone embedding their own host.
- `./testing` — `validateManifest` and `createMockContext` for Creator unit tests.

## A Creator uses one helper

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

## Host side

`createFactoryService(ctx)` is what the `@morning-start/dsh-factory` bundle
mounts as the `dsh-factory` service. It owns one shared `ResourceQueue` and
`CreatorRegistry`, binds each registration to that Creator's HostServices,
activates in `(priority, id)` order, logs activation failures once, and exposes
`list()`, `whenIdle()` and `disposeAll()` for diagnostics and tests.

The full design is in `docs/design/` in the repository.
