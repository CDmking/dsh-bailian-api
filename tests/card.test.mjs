/**
 * Pure Settings-card logic, evaluated from the block the shipped `client.js`
 * actually runs (from `#region card-logic` to `#endregion card-logic`).
 *
 * The card itself needs a browser and the DSH slot runtime; this suite pins the
 * deterministic parts the plan calls out: capacity validation, selector
 * filtering/keyboard movement, catalog host detection, edit tracking, and the
 * form signature behind the dirty marker.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const start = clientSource.indexOf('// #region card-logic')
const end = clientSource.indexOf('// #endregion card-logic')
assert.ok(start >= 0 && end > start, 'client.js keeps the card-logic region markers')

const exported = [
  'validateModels',
  'validateThinkingBudget',
  'filterCatalog',
  'highlightParts',
  'moveHighlight',
  'isNativeCatalogHost',
  'catalogFingerprint',
  'isModelEdited',
  'capacityProblems',
  'formSignature',
  'effortBudget',
]
const block = clientSource.slice(start, end)
// eslint-disable-next-line no-new-func
const logic = new Function(`${block}\nreturn { ${exported.join(', ')} }`)()

/** One editable model draft. */
function draft(overrides = {}) {
  return {
    id: 'qwen-test',
    name: 'Qwen Test',
    contextWindow: '131072',
    maxTokens: '8192',
    input: ['text', 'image'],
    thinking: true,
    custom: false,
    contextSource: 'declared',
    maxSource: 'declared',
    ...overrides,
  }
}

test('normalizes a valid model list and keeps provenance', () => {
  const result = logic.validateModels([
    draft({
      reasoningEfforts: [{ id: 'low', name: '' }, { id: 'high', name: 'High' }],
      defaultEffort: 'high',
      maxReasoningTokens: 4096,
      thinkingOffUnsupported: true,
    }),
    draft({ id: 'qwen-text', name: '', contextWindow: '32768', maxTokens: '1024', custom: true, contextSource: 'default', maxSource: 'default' }),
  ])
  assert.equal(result.top, undefined)
  assert.deepEqual(result.errors, {})
  assert.equal(result.models.length, 2)
  assert.deepEqual(result.models[0].reasoningEfforts, [{ id: 'low', name: 'low' }, { id: 'high', name: 'High' }])
  assert.equal(result.models[0].defaultEffort, 'high')
  assert.equal(result.models[0].maxReasoningTokens, 4096)
  assert.equal(result.models[0].thinkingOffUnsupported, true)
  assert.equal(result.models[1].name, 'qwen-text', 'a blank display name falls back to the id')
  assert.equal(result.models[1].custom, true)
  assert.equal(result.models[1].contextSource, 'default')
})

test('requires max output to fit inside the context window', () => {
  const result = logic.validateModels([draft({ contextWindow: '8192', maxTokens: '16384' })])
  assert.equal(result.models, null)
  assert.equal(result.errors[0].maxTokens.key, 'maxExceedsContext')
  assert.deepEqual(result.errors[0].maxTokens.params, { max: 16384, context: 8192 })
})

test('rejects empty and duplicate model ids', () => {
  const empty = logic.validateModels([draft({ id: '   ' })])
  assert.equal(empty.errors[0].id.key, 'modelIdEmpty')
  const duplicate = logic.validateModels([draft(), draft({ id: ' qwen-test ' })])
  assert.equal(duplicate.errors[1].id.key, 'modelIdDuplicate')
  assert.deepEqual(duplicate.errors[1].id.params, { id: 'qwen-test' })
})

test('flags non-positive capacities but only warns about extreme values', () => {
  const invalid = logic.validateModels([draft({ contextWindow: '0', maxTokens: '0' })])
  assert.equal(invalid.errors[0].contextWindow.key, 'capacityPositive')
  assert.equal(invalid.errors[0].maxTokens.key, 'capacityPositive')

  const extreme = logic.validateModels([draft({ contextWindow: '512', maxTokens: '128' })])
  assert.deepEqual(extreme.errors, {}, 'an unusual context is not an error')
  assert.equal(extreme.warnings[0].key, 'capacityExtreme')
  assert.deepEqual(extreme.warnings[0].params, { value: 512 })
  assert.ok(extreme.models !== null, 'the extreme value remains saveable')
})

test('validates reasoning levels and the selected default', () => {
  const duplicate = logic.validateModels([draft({
    reasoningEfforts: [{ id: 'low' }, { id: 'low' }],
  })])
  assert.equal(duplicate.errors[0].reasoningEfforts.key, 'effortIdDuplicate')

  const missingDefault = logic.validateModels([draft({
    reasoningEfforts: [{ id: 'low' }],
    defaultEffort: 'high',
  })])
  assert.equal(missingDefault.errors[0].reasoningEfforts.key, 'defaultEffortMissing')

  const emptyId = logic.validateModels([draft({ reasoningEfforts: [{ id: '  ' }] })])
  assert.equal(emptyId.errors[0].reasoningEfforts.key, 'effortIdEmpty')
})

test('rejects an empty model list with a top-level error', () => {
  assert.deepEqual(logic.validateModels([]).top, { key: 'modelsEmpty' })
})

test('filters the catalog case-insensitively and tags added rows', () => {
  const catalog = [
    { id: 'qwen3.5-plus', name: 'Qwen3.5-Plus' },
    { id: 'qwen-max', name: 'Qwen Max' },
    { id: 'deepseek-v3', name: 'DeepSeek V3' },
  ]
  const added = new Set(['qwen-max'])
  assert.deepEqual(logic.filterCatalog(catalog, 'QWEN', added).map(row => row.id), ['qwen3.5-plus', 'qwen-max'])
  assert.deepEqual(logic.filterCatalog(catalog, 'v3', added).map(row => row.id), ['deepseek-v3'])
  assert.equal(logic.filterCatalog(catalog, '', added).length, 3, 'an empty query lists everything')
  assert.equal(logic.filterCatalog(catalog, 'qwen', added).find(row => row.id === 'qwen-max').added, true)
  assert.deepEqual(logic.filterCatalog([], 'qwen', added), [])
})

test('splits labels for match highlighting', () => {
  assert.deepEqual(logic.highlightParts('Qwen Max', 'max'), [
    { text: 'Qwen ', match: false },
    { text: 'Max', match: true },
  ])
  assert.deepEqual(logic.highlightParts('Qwen Max', ''), [{ text: 'Qwen Max', match: false }])
  assert.deepEqual(logic.highlightParts('aaa', 'a'), [
    { text: 'a', match: true },
    { text: 'a', match: true },
    { text: 'a', match: true },
  ])
})

test('moves the listbox highlight with wrapping', () => {
  assert.equal(logic.moveHighlight(-1, 1, 3), 0)
  assert.equal(logic.moveHighlight(-1, -1, 3), 2)
  assert.equal(logic.moveHighlight(2, 1, 3), 0)
  assert.equal(logic.moveHighlight(0, -1, 3), 2)
  assert.equal(logic.moveHighlight(0, 1, 0), -1)
})

test('detects the native catalog hosts only', () => {
  assert.equal(logic.isNativeCatalogHost('https://dashscope.aliyuncs.com/compatible-mode/v1'), true)
  assert.equal(logic.isNativeCatalogHost('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'), true)
  assert.equal(logic.isNativeCatalogHost('https://llm-abc.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'), true)
  assert.equal(logic.isNativeCatalogHost('https://gateway.example/v1'), false)
  assert.equal(logic.isNativeCatalogHost('https://gateway.aliyuncs.com/v1'), false)
  assert.equal(logic.isNativeCatalogHost('not a url'), false)
})

test('builds a stable catalog fingerprint that never carries the key', () => {
  const first = logic.catalogFingerprint('https://dashscope.aliyuncs.com/compatible-mode/v1', 'sk-secret')
  const same = logic.catalogFingerprint('https://dashscope.aliyuncs.com/compatible-mode/v1', 'sk-secret')
  const otherKey = logic.catalogFingerprint('https://dashscope.aliyuncs.com/compatible-mode/v1', 'sk-other')
  assert.equal(first, same)
  assert.notEqual(first, otherKey)
  assert.doesNotMatch(first, /sk-secret/)
})

test('tracks whether a model row was edited since it was added', () => {
  const origin = draft({ reasoningEfforts: [{ id: 'low', name: 'Low' }] })
  assert.equal(logic.isModelEdited(origin, origin), false)
  assert.equal(logic.isModelEdited({ ...origin, name: 'Renamed' }, origin), true)
  assert.equal(logic.isModelEdited({ ...origin, maxTokens: '4096' }, origin), true)
  assert.equal(logic.isModelEdited({ ...origin, thinking: false }, origin), true)
  assert.equal(logic.isModelEdited({ ...origin, input: ['image', 'text'] }, origin), false, 'modality order is irrelevant')
  assert.equal(logic.isModelEdited({ ...origin, reasoningEfforts: [{ id: 'low', name: 'Low', extra: true }] }, origin), false)
})

test('counts legacy capacity problems without rewriting them', () => {
  assert.equal(logic.capacityProblems([draft(), draft({ id: 'b', maxTokens: '999999' })]), 1)
  assert.equal(logic.capacityProblems([draft({ contextWindow: 'x' })]), 1)
  assert.equal(logic.capacityProblems([]), 0)
})

test('the form signature ignores transient fields but catches real edits', () => {
  const base = {
    mode: 'custom',
    workspace: '',
    customUrl: 'https://gateway.example/v1',
    thinkingMode: 'auto',
    budget: '8192',
    replay: false,
    preserve: false,
    models: [{ ...draft(), origin: { id: 'origin' }, missing: true, contextSource: 'manual' }],
    apiKey: '',
  }
  assert.equal(logic.formSignature(base), logic.formSignature({ ...base, models: [{ ...base.models[0], missing: false, origin: undefined }] }))
  assert.notEqual(logic.formSignature(base), logic.formSignature({ ...base, apiKey: 'sk-typed' }))
  assert.notEqual(logic.formSignature(base), logic.formSignature({ ...base, budget: '4096' }))
  assert.notEqual(logic.formSignature(base), logic.formSignature({ ...base, thinkingMode: 'off' }))
})

test('validates the default thinking budget', () => {
  assert.equal(logic.validateThinkingBudget('8192'), 8192)
  assert.equal(logic.validateThinkingBudget('0'), undefined)
  assert.equal(logic.validateThinkingBudget('1.5'), undefined)
  assert.equal(logic.validateThinkingBudget(''), undefined)
  assert.equal(logic.effortBudget('high'), 16384)
  assert.equal(logic.effortBudget('custom'), undefined)
})
