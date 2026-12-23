/**
 * DSH Factory
 *
 * Contract and orchestration host for DSH Creator plugins: creators are declared by a versioned manifest, activated under a controlled lifecycle, isolated by creatorId, and scheduled through a per-resource read/write queue. Third-party creators depend only on the SDK package — if this factory is installed they share its queue and registry, otherwise the SDK runs a local runtime for them. Install it to provide the factory service that creator plugins register with.
 *
 * This Host row registers nothing yet — it is the same plugin shape as the
 * generated tool variant (`index.js` when a tool was requested), minus the
 * registration. Keep the two in step: the name and the `apply` signature are
 * the contract, only what you register differs.
 *
 * When you add something, wrap it in `ctx.effect(...)` so unloading the bundle
 * removes it, and declare the service before touching it:
 *
 *   export const inject = ['tools']
 *   ctx.effect(() => ctx.tools.register(myTool), 'dsh-factory/my_tool')
 *
 * An undeclared `ctx.<service>` is refused by the context Proxy, and declaring a
 * service you never use leaves the plugin waiting for it forever.
 */

export const name = 'dsh-factory'

export function apply(ctx) {
  // Nothing to register yet.
  void ctx
}
