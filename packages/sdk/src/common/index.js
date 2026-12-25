/**
 * Common capability layer: operations that are the same across implementation
 * classes and products — npm release mechanics, repository setup, market-entry
 * rendering, privacy scanning, the generic rule engine, template generation and
 * filesystem helpers.
 *
 * It depends only on Node built-ins. Class SDKs and products depend on it, never
 * the other way around; every product default (a topic, a required file, a
 * runtime-bundled package manager) is injected by the caller.
 */

export * from './release.js'
export * from './npm-account.js'
export * from './ship.js'
export * from './repo.js'
export * from './market.js'
export * from './privacy.js'
export * from './checks.js'
export * from './rules.js'
export * from './generate.js'
export * from './git.js'
