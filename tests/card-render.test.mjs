/**
 * Settings-card render smoke test.
 *
 * `client.js` is an unbundled browser module: it registers through
 * `window.__ModuleLoader__` and receives React through the loader's `require`.
 * This test evaluates the shipped file in a VM with a stub window, then renders
 * the card with `react-test-renderer` against fake settings/credentials/llm
 * faces. It exercises the paths Node cannot otherwise reach: initial host read,
 * capacity validation blocking a write, a successful save with the thinking
 * fields, and the searchable selector adding a row with Enter.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import React from 'react'
import TestRenderer from 'react-test-renderer'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** Collect visible text from a rendered tree (input values are props, not text). */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

test('renders, validates, saves, and adds a catalog model', async () => {
  let registration
  const sandboxWindow = {
    __ModuleLoader__: { load: value => { registration = value } },
    addEventListener() {},
    removeEventListener() {},
  }
  const context = vm.createContext({
    window: sandboxWindow,
    console,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    queueMicrotask,
  })
  vm.runInContext(source, context)
  assert.notEqual(registration, undefined, 'client.js registers a module')

  const mod = registration.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })

  let Card
  let meta
  const remoteServices = {
    settings: {},
    credentials: {},
    llm: {},
    $on() { return () => {} },
  }
  const ctx = {
    locale: { register() {} },
    effect: run => run(),
    slots: {
      inject(_name, register) { register() },
      register(registrationMeta, component) {
        meta = registrationMeta
        Card = component
        return { dispose() {} }
      },
    },
  }
  // Cordis resolves `ctx.remote` only for a client plugin that declares the
  // service in its inject list. Reproduce that gate: without `remote` the
  // slot's inject face throws, the keyed entry abdicates, and the card seat
  // renders nothing in Settings > Models.
  Object.defineProperty(ctx, 'remote', {
    get() {
      if (!mod.inject.includes('remote')) throw new Error('cannot get property "remote" without inject')
      return remoteServices
    },
  })
  mod.apply(ctx)
  // The card's registration face reads `ctx.remote`; a client plugin must
  // declare the parent service in its own inject list, not only the
  // namespaces, or Cordis refuses the access and the slot renders nothing.
  assert.ok(mod.inject.includes('remote'), 'the client injects the remote service it reads')
  assert.equal(typeof meta.inject, 'function', 'the registration declares an inject face')
  assert.equal(typeof Card, 'function', 'the card registers into the provider-card slot')

  let mutateCalls = 0
  let discoverCalls = 0
  const settings = {
    describe: async () => ({
      ok: true,
      value: {
        namespaces: [{
          ns: 'bailian',
          revision: 7,
          value: {
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            apiKeyEnv: 'BAILIAN_API_KEY',
            thinking: { mode: 'auto', budget: 8192, replay: false, preserve: false },
            models: [{
              id: 'qwen3.5-plus',
              name: 'Qwen 3.5 Plus',
              contextWindow: 131072,
              maxTokens: 8192,
              input: ['text', 'image'],
              thinking: true,
            }],
          },
        }],
      },
    }),
    mutate: async (_ns, _ops, revision) => {
      mutateCalls += 1
      return { ok: true, value: { revision: revision + 1 } }
    },
  }
  const credentials = {
    describe: async () => ({ ok: true, value: { BAILIAN_API_KEY: { configured: true } } }),
    set: async () => ({ ok: true }),
  }
  const llm = {
    discoverModels: async () => {
      discoverCalls += 1
      return {
        ok: true,
        value: [
          { id: 'qwen3.5-plus', name: 'Qwen 3.5 Plus', contextWindow: 131072, maxTokens: 8192, inputModalities: ['text', 'image'] },
          { id: 'qwen-max', name: 'Qwen Max', contextWindow: 32768, maxTokens: 8192, inputModalities: ['text'] },
        ],
      }
    },
  }
  remoteServices.settings = settings
  remoteServices.credentials = credentials
  remoteServices.llm = llm
  const props = {
    ...meta.inject(),
    t: key => String(key),
    provider: { provider: 'bailian' },
  }

  let renderer
  try {
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(React.createElement(Card, props))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    const treeText = () => textOf(renderer.toJSON())
    assert.match(treeText(), /Qwen 3\.5 Plus/, 'the stored model renders after the host read')

    // An invalid capacity blocks the write and reports the field error.
    const numberInputs = renderer.root.findAll(node => node.type === 'input' && node.props.type === 'number')
    assert.ok(numberInputs.length > 0, 'capacity inputs render')
    await TestRenderer.act(async () => {
      numberInputs[0].props.onChange({ target: { value: '0' } })
    })
    const saveButton = () => renderer.root.findAll(node => node.type === 'button')
      .find(button => textOf(button.props.children) === 'save')
    assert.notEqual(saveButton(), undefined, 'a save button renders')
    await TestRenderer.act(async () => {
      saveButton().props.onClick()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.match(textOf(renderer.toJSON()), /fixErrors/, 'validation blocks the save with a summary')
    assert.equal(mutateCalls, 0, 'a refused field never writes settings')

    // A valid capacity saves the whole profile, including the thinking fields.
    await TestRenderer.act(async () => {
      numberInputs[0].props.onChange({ target: { value: '131072' } })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await TestRenderer.act(async () => {
      saveButton().props.onClick()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(mutateCalls, 1, 'one settings write lands')

    // The selector fetches once, filters, and Enter adds the highlighted row.
    const combobox = renderer.root.find(node => node.type === 'input' && node.props.role === 'combobox')
    await TestRenderer.act(async () => {
      combobox.props.onFocus()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(discoverCalls, 1, 'focus fetches the catalog once')
    await TestRenderer.act(async () => {
      combobox.props.onChange({ target: { value: 'qwen-max' } })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    const typedCombobox = renderer.root.find(node => node.type === 'input' && node.props.role === 'combobox')
    await TestRenderer.act(async () => {
      typedCombobox.props.onKeyDown({ key: 'Enter', preventDefault() {} })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.match(textOf(renderer.toJSON()), /Qwen Max/, 'Enter adds the highlighted catalog row')
  } finally {
    if (renderer !== undefined) TestRenderer.act(() => renderer.unmount())
  }
})
