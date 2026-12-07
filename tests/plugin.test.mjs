/**
 * Host wiring of the plugin entry against a recording context.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply, Config } from '../index.js'

/** A context that records what the entry registers. */
function recordingContext(providers = []) {
  const recorded = {
    routes: undefined,
    adapter: undefined,
    directory: undefined,
    settings: undefined,
    discoveryNs: undefined,
    discovery: undefined,
    listeners: [],
    replacements: [],
    directoryReplacements: [],
  }
  const ctx = {
    fiber: { id: 'test' },
    logger: { warn() {} },
    effect(setup) {
      return setup()
    },
    llm: {
      listProviders: () => providers,
      registerAdapter(routes, adapter) {
        recorded.routes = routes
        recorded.adapter = adapter
        return {
          replace(next) {
            recorded.replacements.push([...next])
            recorded.routes = next
          },
        }
      },
      registerConfigurableProviders(entries) {
        recorded.directory = entries
        return {
          replace(next) {
            recorded.directoryReplacements.push(next)
            recorded.directory = next
          },
        }
      },
      registerModelDiscovery(namespace, discover) {
        recorded.discoveryNs = namespace
        recorded.discovery = discover
        return () => {}
      },
    },
    inject(services, callback) {
      assert.deepEqual(services, ['settings'])
      callback({ effect: run => run(), settings: { configure(options) { recorded.settings = options } } })
    },
    on(event, listener) {
      recorded.listeners.push([event, listener])
    },
    get() {
      return undefined
    },
  }
  return { ctx, recorded }
}

const CONFIG = {
  provider: 'bailian',
  displayName: 'Aliyun Bailian',
  apiKeyEnv: 'BAILIAN_API_KEY',
  baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  models: [{ id: 'qwen4-max', name: 'Qwen4-Max', contextWindow: 1000000, maxTokens: 256000, input: ['text', 'image'] }],
}

test('registers the route, the directory entry, and the settings posture', () => {
  const { ctx, recorded } = recordingContext()
  apply(ctx, Config(CONFIG))

  assert.deepEqual(recorded.routes, ['bailian'])
  assert.equal(recorded.adapter.providerInfo('bailian').name, 'Aliyun Bailian')
  assert.deepEqual(recorded.directory, [{
    provider: 'bailian',
    displayName: 'Aliyun Bailian',
    settingsNs: 'bailian',
    settingsPath: [],
    defaultBaseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    nativeAuth: { env: ['BAILIAN_API_KEY'], oauth: false },
  }])
  assert.deepEqual(recorded.settings, { auto: false })
  assert.equal(recorded.discoveryNs, 'bailian')
  assert.equal(typeof recorded.discovery, 'function')
  assert.deepEqual(recorded.listeners.map(([event]) => event), ['loader/volatile-update'])
  assert.equal(Config({}).baseURL.get(), 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.deepEqual(Config({}).models.get(), [], 'no model catalog ships with the plugin')
})

test('stays dormant when another adapter already serves the route', () => {
  const { ctx, recorded } = recordingContext([{ id: 'bailian', name: 'Aliyun Bailian' }])
  apply(ctx, Config(CONFIG))
  assert.equal(recorded.routes, undefined)
  assert.equal(recorded.directory, undefined)
  assert.equal(recorded.discovery, undefined)
})

/**
 * Settings > Models resolves a provider row through the settings namespace of
 * its `settingsNs`, and the Settings service publishes that namespace only
 * while the Config schema has at least one live (`volatile`) field. A schema
 * without one hides the provider from the page even though the route works, so
 * the fields the card writes must stay live.
 */
test('publishes a live settings namespace for the models card', () => {
  const live = Object.entries(Config.dict)
    .filter(([, node]) => node.meta.volatile === true)
    .map(([key]) => key)
  assert.ok(live.length > 0, 'at least one live field keeps the settings namespace published')
  for (const field of ['baseURL', 'apiKeyEnv', 'displayName']) {
    assert.equal(Config.dict[field].meta.volatile, true, `${field} must be editable live`)
  }
  // The route id is the Loader entry id; renaming it live would orphan the row.
  assert.notEqual(Config.dict.provider.meta.volatile, true)
  assert.equal(Config.dict.thinking.dict.mode.meta.volatile, true, 'the card writes thinking.mode live')
  assert.equal(Config.dict.models.meta.volatile, true, 'the card writes the model catalog live')
  assert.equal(Config.dict.thinking.dict.budget.meta.volatile, true, 'the card edits the default budget live')
  assert.equal(Config.dict.thinking.dict.replay.meta.volatile, true)
  assert.equal(Config.dict.thinking.dict.preserve.meta.volatile, true)
})

test('reads live field references after a settings write', async () => {
  const { updateVolatile } = await import('@deepseek-ai/cosmokit')
  const { normalizeConfig } = await import('../src/config.js')
  const config = Config({ baseURL: 'https://first.example/v1' })
  assert.equal(normalizeConfig(config).baseURL, 'https://first.example/v1')
  assert.equal(normalizeConfig(config).thinking.mode, 'auto')

  // A settings write replaces the reference's snapshot in place; the adapter
  // re-reads the same references on every request.
  updateVolatile(config.baseURL, Config({ baseURL: 'https://second.example/v1' }).baseURL)
  updateVolatile(config.thinking.mode, Config({ thinking: { mode: 'on' } }).thinking.mode)
  updateVolatile(config.thinking.budget, Config({ thinking: { budget: 4096 } }).thinking.budget)
  updateVolatile(config.thinking.replay, Config({ thinking: { replay: true } }).thinking.replay)
  updateVolatile(config.models, Config({ models: [{ id: 'qwen3.5-plus', name: 'Qwen3.5-Plus' }] }).models)
  assert.equal(normalizeConfig(config).baseURL, 'https://second.example/v1')
  assert.equal(normalizeConfig(config).thinking.mode, 'on')
  assert.equal(normalizeConfig(config).thinking.budget, 4096, 'nested volatile fields read through their reference')
  assert.equal(normalizeConfig(config).thinking.replay, true)
  assert.deepEqual(normalizeConfig(config).models.map(model => model.id), ['qwen3.5-plus'])
})

test('accepts the model rows the card writes back', () => {
  const config = Config({
    models: [{
      id: 'qwen3.5-plus',
      name: 'Qwen3.5-Plus',
      contextWindow: 131072,
      maxTokens: 8192,
      input: ['text'],
      thinking: false,
    }],
  })
  assert.deepEqual(config.models.get(), [{
    id: 'qwen3.5-plus',
    name: 'Qwen3.5-Plus',
    contextWindow: 131072,
    maxTokens: 8192,
    input: ['text'],
    thinking: false,
    reasoningEfforts: [],
    thinkingOffUnsupported: false,
    custom: false,
    contextSource: 'manual',
    maxSource: 'manual',
  }])
})

test('announces a live model-list change so the picker refreshes', async () => {
  const { updateVolatile } = await import('@deepseek-ai/cosmokit')
  const { ctx, recorded } = recordingContext()
  const config = Config(CONFIG)
  apply(ctx, config)
  const listener = recorded.listeners.find(([event]) => event === 'loader/volatile-update')[1]

  // A live thinking-mode edit changes no advertised model metadata.
  updateVolatile(config.thinking.mode, Config({ thinking: { mode: 'on' } }).thinking.mode)
  listener()
  assert.equal(recorded.replacements.length, 0)

  // A new model list does, and announces it through the adapter registration.
  updateVolatile(config.models, Config({ models: [{ id: 'qwen-new', name: 'Qwen New' }] }).models)
  listener()
  assert.deepEqual(recorded.replacements, [['bailian']])

  // A display-name edit also refreshes the directory row the page renders.
  updateVolatile(config.displayName, Config({ displayName: 'Bailian 2' }).displayName)
  listener()
  assert.equal(recorded.replacements.length, 2)
  assert.equal(recorded.directory.at(-1).displayName, 'Bailian 2')
})
