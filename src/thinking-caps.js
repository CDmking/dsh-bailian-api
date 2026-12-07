/**
 * Internal seam for the community's "this model refuses `enable_thinking:
 * false`" knowledge.
 *
 * The Bailian catalog does not disclose whether thinking can be switched off,
 * so the plugin can only learn it from a refused request (in memory) or from a
 * durable mark on the model entry (what the card writes). This module is where
 * an optional, cached community list would plug in later; today it returns no
 * overrides, exposes no schema or UI field, and performs no network I/O. No
 * model name is hard-coded anywhere.
 */

/** @typedef {{ thinkingOffUnsupported?: boolean }} ThinkingOverride */

/**
 * The override table, keyed by `"provider:model"`.
 * @returns {Readonly<Record<string, ThinkingOverride>>} an empty table today.
 */
export function loadOverrides() {
  return Object.freeze({})
}

/**
 * The override for one route and model, when one exists.
 * @param {string} provider - route id.
 * @param {string} model - exact model id.
 * @returns {ThinkingOverride|undefined} the override, or undefined.
 */
export function overrideFor(provider, model) {
  const table = loadOverrides()
  return Object.hasOwn(table, `${provider}:${model}`) ? table[`${provider}:${model}`] : undefined
}
