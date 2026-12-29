# @morning-start/dsh-factory

Contract and orchestration host for DSH Creator plugins: creators are declared by a versioned manifest, activated under a controlled lifecycle, isolated by creatorId, and scheduled through a per-resource read/write queue. Third-party creators depend only on the SDK package — if this factory is installed they share its queue and registry, otherwise the SDK runs a local runtime for them. Install it to provide the factory service that creator plugins register with.

Generated from the `@morning-start/dsh-plugin-creator` bundle template.

## What it adds

One Host plugin row (`dsh-factory`) that provides the `dsh-factory` Cordis service: one shared ResourceQueue and
CreatorRegistry for every Creator plugin that registers through the SDK, with each Creator's tools, events, logging
and config kept in that Creator's own Cordis scope.

The same bundle ships two built-in Creator toolkits, each mounted in **its own preset**. Shipped presets
(`创造模式`, `标准模式`, …) are not patched:

- **`DSH Creator`** (preset id `plugin-creator`) — the DSH plugin-development toolkit: 8 tools, 5 skills,
  bundle templates, from [`creators/plugin-creator`](creators/plugin-creator) (originally
  `@morning-start/dsh-plugin-creator` 0.9.0).
- **`Magpie Creator`** (preset id `magpie`) — the Magpie plugin-development toolkit: 7 tools, 9 skills, templates,
  from [`creators/magpie-creator`](creators/magpie-creator) (originally `@morning-start/dsh-magpie-creator` 0.5.2).

Both toolkits register through `defineCreatorPlugin`: with this bundle installed they share the factory's queue and
registry; without it each runs its own local runtime.

## Repository layout (design docs inside)

This repository is a pnpm workspace: the DSH factory bundle is the root package (the single plugin),
`packages/sdk` is the shared library, and the built-in Creator toolkits live inside the root bundle under
`creators/`. The SDK stays a separate workspace package at the source level, but it is currently **private**:
the release builds it and packs it inside the plugin tarball instead of publishing it on its own.

- root — `@morning-start/dsh-factory`: `index.js` (Host plugin, mounts the `dsh-factory` service),
  `cordis.patch.yml` (the Host row + the two preset declarations `DSH Creator` and `Magpie Creator`),
  `creators/plugin-creator` and `creators/magpie-creator` (tools, skills, templates, lib, tests, docs),
  and `skills/` (the shared public `npm-publish` skill used by both presets).
- `packages/sdk` — `@morning-start/dsh-factory-sdk`: one package with a hosted
  half and a class-agnostic common capability layer. It contains no
  creator-specific tooling.
  - Hosted half: `./contract` (manifest and CreatorContext types,
    `validateManifest`, resource-key rules), `./core` (`ResourceQueue`,
    `CreatorRegistry`, `createCreatorContext`), `defineCreatorPlugin`
    (registers into an installed `dsh-factory` service or runs a local runtime
    when the factory is absent, switching reactively as the service appears or
    disappears), `createFactoryService` (the host service mounted by
    `index.js`), and `./testing` (`createMockContext`, `validateManifest`,
    `checkCreatorConformance`, `checkCreatorPackage`).
  - Common capability layer: `./common/*` — `release` (npm readiness, version
    bump, pack/publish/verify, GitHub Release), `npm-account` (npm web login,
    npmrc token, web-2FA challenge, Trusted Publisher create/list/revoke),
    `ship`, `repo` (topic injected
    by the caller), `market` (entry mechanics), `privacy`, `checks`, `rules`
    (generic engine + `handlers`), `rule-types`, `generate`, `git` and
    `infra/*` (`common/infra/fs-walk`, `common/infra/path-guard`). It imports only Node built-ins and its
    own files; no class contract, host or product default.
  - `./report`, `./testing` — generic report shapes and Creator conformance helpers.
  - The DSH plugin-creation tooling (bundle scheme, DSH rule handlers, sandbox
    lifecycle, DSH market schema — formerly the SDK `workflow/` half) lives in
    `creators/plugin-creator/lib/` as that creator's own product code; magpie
    imports `common/privacy` and `common/repo` directly. A boundary test
    (`test/boundary.test.mjs`) guards that the SDK has no creator-specific
    `workflow/` layer and that `common/*` has no product defaults.
- `docs/design/` — the basic design: [overview](docs/design/README.md),
  [contract](docs/design/01-contract.md),
  [queue and lifecycle](docs/design/02-orchestration.md),
  [decisions](docs/design/03-decisions.md),
  [pilot](docs/design/04-pilot-plugin-creator.md),
  [magpie toolkit](docs/design/05-migrate-magpie-creator.md).

Checks: `pnpm run check` (build + `node --test`: SDK 89 + Magpie 179 + npm-publish 6), `dsh_plugin_check` and `dsh_project_check`.
The toolkit subfolders keep their own suites: `creators/plugin-creator` (`scripts/check-project.mjs`,
`scripts/try-tool.mjs`) and `creators/magpie-creator` (`scripts/check-project.mjs`).

## Creator plugin shape

```ts
import { defineCreatorPlugin } from '@morning-start/dsh-factory-sdk'

export const { name, Config, inject, apply } = defineCreatorPlugin(manifest, activate)
```

`Config` is a pass-through Standard Schema for Cordis (the core validates
through `manifest.configSchema`), and `inject` is `['tools']` when the manifest
requires `tools`. Re-export `inject` together with the other faces; if it is
lost, the helper still defers activation until the tools service exists.

## Checks

`checks.json` ships with this project so the rules it should not have to rediscover are already declared: relative documentation links resolve, the locale files carry the same keys, the entry and patch exist, every file in the tree is inside `package.json` `files`, and `tools/index.js` is still a module of its own rather than a barrel that a running host cannot follow.

Run them with the `dsh_project_check` tool (it is mounted in DSH mode), or with the same check from the toolkit's own script:

```
node <toolkit>/scripts/check-project.mjs .
```

`<toolkit>` is wherever `@morning-start/dsh-plugin-creator` lives: the checkout you generated from, or `<profile>/node_modules/@morning-start/dsh-plugin-creator` when it is installed as a bundle. The script ships inside the package, so either works. Without the tool and without the script, nothing enforces `checks.json` — the file alone does not run itself.

Add your own rules as the project grows — architecture boundaries are the usual next one; the rule reference is `@morning-start/dsh-plugin-creator`'s `docs/CHECKS.md`.

## Install

**This bundle is under development, so it goes into a sandbox first.** Installing a
local bundle into the environment you actually work in risks a host that boots with a
broken composition; a sandbox makes that cost nothing.

With `@morning-start/dsh-plugin-creator` installed, ask the agent in DSH mode to:

```
dsh_sandbox { action: 'create', name: 'dev', plugin: '<this directory>' }
dsh_sandbox { action: 'start', name: 'dev' }
```

Then add a model once in the page (Settings → Models); the sandbox keeps it, so later
runs are just `start dev`.

Installing into the current environment is a deliberate step, not the default:

- publish it and install by registry spec, or
- the user explicitly decides to link it here, and sets `DSH_ALLOW_LOCAL_PLUGIN_INSTALL=1`
  for the host before restarting (the install guard in `@morning-start/dsh-plugin-creator` refuses a
  local bundle install otherwise).

A local directory install links this checkout, so later edits are picked up without
reinstalling — **with one exception that costs hours if you do not know it.** The link
resolves through the profile's `node_modules`, and the host's HMR deliberately does not
watch `node_modules`. Editing a function body is safe. Changing what a module *imports
or re-exports* is not: if you split `tools/index.js` into a barrel plus child modules, an
already-running host keeps the bindings it evaluated earlier, and your tools stop
appearing with no error anywhere. The fix is always the same — restart the host, or
check a fresh instance in a sandbox first. The `tools:module-shape` rule in
`checks.json` reports that barrel shape when it appears.

## Verify

1. `dsh --profile <profile> --dump-config` shows the `dsh-factory` row.
2. The capability is actually there: the row is active and the plugin loads without a diagnostic (nothing is user-visible yet)

If a capability that used to work has gone missing, suspect a stale module generation
before suspecting the code: restart the host, then re-check. Verify structure changes in
a sandbox (`dsh_sandbox`) — it starts a new process, so an old binding set cannot hide
there.

## Releasing

The flow is fixed, and the workflow that implements it ships in this project:

This repository keeps two layers, but currently publishes only the plugin: `@morning-start/dsh-factory`.
`@morning-start/dsh-factory-sdk` is marked `private: true` and never appears on npm by itself. The root manifest
still depends on the workspace SDK and lists it in `bundleDependencies`; `pnpm pack` therefore puts the private,
built SDK under `node_modules/` inside the plugin tarball. Installing the plugin needs no separately published SDK.

1. **Move the version** in the plugin (`package.json`). With `@morning-start/dsh-plugin-creator` installed,
   `dsh_plugin_release { action: 'version', path: '<this directory>', part: 'patch' }`
   bumps it and prints the rest, so the JSON shape stays npm's.
2. **Commit** the version change.
3. **Tag it**: `git tag v<plugin version>`.
4. **Push**: `git push origin HEAD && git push origin <tag>`.
5. **CI publishes**: `.github/workflows/release.yml` checks the tag against `package.json`, installs dependencies,
   builds the private SDK, packs the plugin, verifies the SDK is in the tarball, publishes the plugin to npm and
   creates the GitHub Release.

The SDK keeps its own version in `packages/sdk/package.json` for development, but while it is private there is no
SDK tag or publish job. Publishing the SDK later is a separate decision: remove `private`, add a dedicated tag/job,
and move plugin consumers back to a normal registry dependency.

Nothing is published from your machine, so there is no `npm publish` to
misremember and no local build to reproduce.

**The credential is either a token or OIDC.** If the repository has an
`NPM_TOKEN` secret the workflow uses it; with no secret it exchanges the job's
OIDC identity for a short-lived credential (trusted publishing), so nothing
long-lived has to live in the repository. A missing token never skips the
publish — the step always runs and picks whichever credential exists.

For the tokenless path, one-time setup: npmjs.com → this package → Settings →
**Trusted Publisher** → GitHub Actions, workflow filename `release.yml`. Until
that is saved, a tokenless publish **fails to authenticate** rather than
silently succeeding.

**The very first publish has to be local.** A Trusted Publisher can only be
configured on a package that already exists, so for a brand-new name this flow
starts one step earlier — once:

```
npm login                                            # or NODE_AUTH_TOKEN in the environment
pnpm install && pnpm run build                       # make the private SDK's built dist available to the pack
node <@morning-start/dsh-plugin-creator>/scripts/release.mjs check .
node <@morning-start/dsh-plugin-creator>/scripts/release.mjs publish . --yes   # no provenance; unavoidable
# then: npmjs.com -> Settings -> Trusted Publisher, workflow filename release.yml
```

After that, either keep the token (CI uses it every time) or delete it (CI
switches to OIDC on its own) — both work, and neither can silently skip a
publish.
`npm view <name> version` answering means the package exists and you are past the
bootstrap; a 404 means you have not bootstrapped yet.

`checks.json` guards the pipeline itself (`release:pipeline`): a workflow that
loses the tag trigger, the version reconciliation, the concurrency group, or
that starts reading a stored registry token fails the check — so the standard
cannot quietly erode.

## Next steps

- Replace the placeholder icon (`icon.svg`). Plugin Manager draws default
  artwork when the icon is missing or does not decode.
- Fill in `locale/en.json`'s `meta.description`: it is the text users read in
  Plugin Manager, and it should say what the plugin does and how to trigger it.
- Read `market.json`. Its `description.en` is the **first sentence** of the
  description, because a marketplace line is one sentence — it is what the entry
  is generated from, and what a maintainer checks the code against.
- Run the structural check before publishing:
  `dsh_plugin_check` with this directory, or `node scripts/new-bundle.mjs --help`
  from the toolkit that generated this bundle.
