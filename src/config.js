/**
 * The provider profile this engine runs on.
 *
 * Every value is a default: the row's config in `cordis.patch.yml` and the
 * Settings > Models card both override it, so nothing account-specific ships
 * in this file. The model list has no built-in catalog: the card discovers the
 * endpoint's models and stores the ones the user picks.
 */

import Schema from '@deepseek-ai/schemastery'
import { isVolatile } from '@deepseek-ai/cosmokit'

/** Public Beijing endpoint; needs no business workspace id. */
export const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
/** Credential reference the Settings card writes. */
export const DEFAULT_API_KEY_ENV = 'BAILIAN_API_KEY'

/** Thinking budgets used when a model exposes the default `low`/`medium`/`high` levels. */
export const EFFORT_BUDGETS = { low: 2048, medium: 8192, high: 16384 }

/** Levels advertised when the profile declares none of its own. */
export const DEFAULT_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
]

const ModelEntry = Schema.object({
  id: Schema.string().required(),
  name: Schema.string(),
  contextWindow: Schema.number().default(131072),
  maxTokens: Schema.number().default(8192),
  input: Schema.array(Schema.string()).default(['text']),
  thinking: Schema.boolean().default(false),
  reasoningEfforts: Schema.array(Schema.object({
    id: Schema.string().required(),
    name: Schema.string(),
  })).default([]),
  defaultEffort: Schema.string(),
  /**
   * Endpoint-disclosed cap on reasoning tokens (`model_info.max_reasoning_tokens`).
   * Absent when the listing discloses none; the thinking budget is clamped to it.
   */
  maxReasoningTokens: Schema.number(),
  /**
   * The endpoint rejects `enable_thinking: false` for this model. Learned from a
   * refused request or marked by hand; while true, requests follow the model
   * default instead of asking for thinking off.
   */
  thinkingOffUnsupported: Schema.boolean().default(false),
  /**
   * The row was typed by hand rather than added from the catalog. A hand-typed
   * id is not expected to appear in a later catalog refresh, so UX-15's
   * "no longer listed" warning skips it.
   */
  custom: Schema.boolean().default(false),
  /** Where the card took the capacity from, so it can label the value after a reload. */
  contextSource: Schema.string().default('manual'),
  maxSource: Schema.string().default('manual'),
})

/**
 * The row's Config schema.
 *
 * The `volatile()` mark is load-bearing: DSH's Settings service publishes a
 * namespace only when at least one live field exists, and Settings > Models
 * lists a provider only while its namespace is published. A schema with no
 * live field therefore hides the whole route from Settings. Only the fields a
 * live edit may touch are marked; `provider` stays a restart-only patch value.
 */
export const Config = Schema.object({
  provider: Schema.string().default('bailian'),
  displayName: Schema.string().default('Aliyun Bailian').volatile(),
  baseURL: Schema.string().default(DEFAULT_BASE_URL).volatile(),
  apiKeyEnv: Schema.string().default(DEFAULT_API_KEY_ENV).volatile(),
  /**
   * Models the user picked from the endpoint's live listing, or entered by
   * hand. Empty until the card saves a selection; `normalizeConfig` re-reads
   * it on every request.
   */
  models: Schema.array(ModelEntry).default([]).volatile(),
  thinking: Schema.object({
    /** `auto` follows each model's `thinking` flag; `on` forces it; `off` never sends it. */
    mode: Schema.string().default('auto').volatile(),
    /**
     * The three advanced fields are volatile because Settings accepts writes
     * only to live paths; the card edits them, and they apply from the next
     * request without a restart.
     */
    /** Budget used when no reasoning effort was selected. */
    budget: Schema.number().default(8192).volatile(),
    /** Replay stored reasoning to the provider as `reasoning_content`. */
    replay: Schema.boolean().default(false).volatile(),
    /** Ask the provider to preserve thinking across turns. */
    preserve: Schema.boolean().default(false).volatile(),
  }).default({}),
})

/** One model entry after defaults. */
function modelEntry(entry) {
  const input = Array.isArray(entry.input) ? entry.input.filter(value => value === 'text' || value === 'image') : []
  const reasoningCap = Number(entry.maxReasoningTokens)
  return {
    id: entry.id,
    name: typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : entry.id,
    contextWindow: Number.isFinite(entry.contextWindow) && entry.contextWindow > 0 ? entry.contextWindow : 131072,
    maxTokens: Number.isFinite(entry.maxTokens) && entry.maxTokens > 0 ? entry.maxTokens : 8192,
    input: input.length > 0 ? input : ['text'],
    thinking: entry.thinking === true,
    reasoningEfforts: Array.isArray(entry.reasoningEfforts)
      ? entry.reasoningEfforts.filter(item => typeof item?.id === 'string' && item.id.length > 0)
      : [],
    defaultEffort: typeof entry.defaultEffort === 'string' && entry.defaultEffort.length > 0 ? entry.defaultEffort : undefined,
    maxReasoningTokens: Number.isFinite(reasoningCap) && reasoningCap > 0 ? Math.floor(reasoningCap) : undefined,
    thinkingOffUnsupported: entry.thinkingOffUnsupported === true,
    custom: entry.custom === true,
    contextSource: entry.contextSource === 'declared' || entry.contextSource === 'default' ? entry.contextSource : 'manual',
    maxSource: entry.maxSource === 'declared' || entry.maxSource === 'default' ? entry.maxSource : 'manual',
  }
}

/** Read the current value behind a Config field, volatile reference or plain. */
function current(field, fallback) {
  const value = isVolatile(field) ? field.get() : field
  return value === undefined ? fallback : value
}

/**
 * Detach the row config the Loader already validated.
 *
 * Cordis passes the parsed Config to `apply`, so the live fields arrive as
 * volatile references rather than plain data: reading them here (instead of
 * re-parsing) is what makes a Settings > Models edit visible to the next
 * request. Do not call `Config()` on this value — the schema rejects its own
 * references.
 * @param {unknown} config - parsed Config as the Loader composed it.
 * @returns {{provider: string, displayName: string, baseURL: string, apiKeyEnv: string, models: object[], thinking: object}} the usable profile.
 */
export function normalizeConfig(config) {
  const parsed = config ?? {}
  const models = current(parsed.models, []).map(modelEntry).filter(entry => entry.id.length > 0)
  const thinking = current(parsed.thinking, {})
  const selectedMode = current(thinking.mode, 'auto')
  const mode = selectedMode === 'on' || selectedMode === 'off' ? selectedMode : 'auto'
  // Each child is read through `current`: a nested volatile field is a
  // reference on the parsed object, so reading it directly would pin it.
  const selectedBudget = current(thinking.budget, 8192)
  return {
    provider: current(parsed.provider, 'bailian'),
    displayName: current(parsed.displayName, 'Aliyun Bailian'),
    baseURL: current(parsed.baseURL, DEFAULT_BASE_URL).replace(/\/+$/, ''),
    apiKeyEnv: current(parsed.apiKeyEnv, DEFAULT_API_KEY_ENV),
    models,
    thinking: {
      mode,
      budget: Number.isFinite(selectedBudget) && selectedBudget > 0 ? selectedBudget : 8192,
      replay: current(thinking.replay, false) === true,
      preserve: current(thinking.preserve, false) === true,
    },
  }
}

/**
 * Whether this model requests thinking in the current profile.
 * @param {object} profile - normalized profile.
 * @param {object} entry - normalized model entry.
 * @returns {boolean} true when `enable_thinking` should be sent.
 */
export function thinkingEnabled(profile, entry) {
  if (profile.thinking.mode === 'off') return false
  if (profile.thinking.mode === 'on') return true
  return entry.thinking
}

/**
 * How one request should express its thinking setting.
 *
 * Bailian's mixed-thinking models default to thinking ON, so "off" has to be
 * stated explicitly (`enable_thinking: false`). A few models only accept
 * `true` and answer 400 to `false`; those may be marked (or learnt at runtime)
 * as `thinkingOffUnsupported`, in which case the field is omitted and the
 * request follows the model's own default.
 * @param {object} profile - normalized profile.
 * @param {object} entry - normalized model entry.
 * @param {boolean} [unsupported] - the runtime also knows this model refuses `false`.
 * @returns {'on'|'off'|'follow'} wire policy for `enable_thinking`.
 */
export function thinkingPolicy(profile, entry, unsupported) {
  if (thinkingEnabled(profile, entry)) return 'on'
  if (unsupported === true || entry.thinkingOffUnsupported === true) return 'follow'
  return 'off'
}

/**
 * The thinking budget for one request.
 * @param {object} profile - normalized profile.
 * @param {object} entry - normalized model entry.
 * @param {string|undefined} effort - selected reasoning effort.
 * @returns {number} budget in tokens, clamped to the model's disclosed reasoning cap.
 */
export function thinkingBudget(profile, entry, effort) {
  const selected = typeof effort === 'string' && Number.isFinite(EFFORT_BUDGETS[effort])
    ? EFFORT_BUDGETS[effort]
    : profile.thinking.budget
  const cap = entry.maxReasoningTokens
  return Number.isFinite(cap) && cap > 0 ? Math.min(selected, cap) : selected
}
