# @morning-start/dsh-factory-contract

The Creator contract for DSH Factory: the types a Creator author codes against,
pure validation, and the in-memory mock context for unit tests.

- No `dsh.bundle` — this package is a library dependency, never an activated plugin.
- No runtime dependency and no state: types, constants, and pure functions only.
- `@morning-start/dsh-factory-core` is the reference implementation of the host side.

```ts
import { CONTRACT_VERSION, validateManifest, type CreatorManifest } from '@morning-start/dsh-factory-contract'

export const creatorManifest: CreatorManifest = {
  id: 'dsh.example.my-creator',
  version: '0.1.0',
  displayName: 'My Creator',
  requires: ['tools', 'config'],
  configSchema: (raw) => raw as Record<string, unknown>,
  contractVersion: CONTRACT_VERSION,
}

if (!validateManifest(creatorManifest).ok) {
  throw new Error('invalid creator manifest')
}
```

Testing helper:

```ts
import { createMockContext } from '@morning-start/dsh-factory-contract/testing'

const ctx = createMockContext(creatorManifest)
await activate(ctx, {})
console.log([...ctx.mock.tools.keys()])
```

Full contract details live in `docs/design/01-contract.md` in the repository.
