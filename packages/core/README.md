# @morning-start/dsh-factory-core

The host-side core of DSH Factory, with no DSH/Cordis dependency:

- `ResourceQueue` — per-key serial queue (priority, FIFO, timeout, nested-call guard)
- `CreatorRegistry` — validate, order, activate, isolate failures, reverse teardown
- `createCreatorContext` — namespaced, capability-checked `CreatorContext`

The DSH host adapter supplies a `HostServices` object (capabilities, a tool
registry, an event bus, per-Creator config, logging, optional service lookup)
and calls the registry. Unit tests use a fake host and never boot DSH.

Design details: `docs/design/02-orchestration.md` in the repository.
