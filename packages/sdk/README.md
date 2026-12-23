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

export const { name, Config, apply } = defineCreatorPlugin(creatorManifest, activate)
```

At apply time the helper decides:

- `ctx.get('dsh-factory')` answers → hand `{ manifest, activate, config }` to the
  installed factory, which owns the shared queue, registry and context.
- No factory → build a local `ResourceQueue` + `CreatorRegistry` from this same
  package, adapt the current Cordis context to `HostServices`, activate the
  Creator, and dispose in reverse order when the plugin unloads.

The Creator code is identical in both modes. Cross-Creator coordination needs
the installed factory; without it every Creator gets its own local runtime.

The full design is in `docs/design/` in the repository.
