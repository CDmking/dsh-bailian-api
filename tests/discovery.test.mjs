/**
 * Model discovery against a scripted fetch.
 *
 * The tests pin the native Bailian catalog shape (pagination, chat filtering,
 * capacities) and the credential rules without touching the network.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Config, normalizeConfig } from '../src/config.js'
import { discoverBailianModels } from '../src/discovery.js'

/** A normalized profile for a discovery call. */
function profile(overrides = {}) {
  return normalizeConfig(Config({
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKeyEnv: 'BAILIAN_API_KEY',
    ...overrides,
  }))
}

/** One native catalog row. */
function chatModel(index) {
  return {
    model: `qwen-chat-${index}`,
    name: `Qwen Chat ${index}`,
    capabilities: index % 2 === 0 ? ['TG'] : ['Reasoning', 'VU', 'TG'],
    inference_metadata: { request_modality: index % 2 === 0 ? ['Text'] : ['Text', 'Image'] },
    model_info: {
      context_window: 1000 + index,
      max_output_tokens: 100 + index,
      max_reasoning_tokens: 5000 + index,
    },
  }
}

/** Replace global fetch for one test, restoring it afterwards. */
async function withFetch(handler, run) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

test('reads and paginates the native catalog, keeping only chat models', async () => {
  const chat = Array.from({ length: 150 }, (_, index) => chatModel(index))
  const embedding = {
    model: 'text-embedding-v4',
    name: 'Text Embedding v4',
    capabilities: ['TR'],
    model_info: { context_window: 8192 },
  }
  const requests = []
  const result = await withFetch(async (url, init) => {
    requests.push({ url: String(url), headers: init.headers })
    const page = Number(new URL(String(url)).searchParams.get('page_no'))
    const body = {
      success: true,
      output: {
        total: 151,
        page_no: page,
        page_size: 100,
        models: page === 1 ? [...chat.slice(0, 100), chat[0]] : [...chat.slice(100), embedding],
      },
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }, () => discoverBailianModels(
    { provider: 'bailian', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { profile: () => profile(), resolveCredential: async () => 'stored-key' },
  ))

  assert.equal(requests.length, 2)
  assert.match(requests[0].url, /^https:\/\/dashscope\.aliyuncs\.com\/api\/v1\/models\?/)
  assert.equal(requests[0].headers.authorization, 'Bearer stored-key')
  assert.equal(result.length, 150, 'duplicate and embedding rows are dropped')
  assert.equal(result[0].id, 'qwen-chat-0')
  assert.equal(result[0].name, 'Qwen Chat 0')
  assert.equal(result[0].contextWindow, 1000)
  assert.equal(result[0].maxTokens, 100)
  assert.equal(result[0].maxReasoningTokens, 5000)
  assert.deepEqual(result[0].inputModalities, ['text'])
  assert.deepEqual(result[1].inputModalities, ['text', 'image'])
})

test('reports an absent native catalog without a fallback', async () => {
  const requests = []
  await withFetch(async (url) => {
    requests.push(String(url))
    return new Response('not found', { status: 404 })
  }, async () => {
    await assert.rejects(
      discoverBailianModels(
        { provider: 'bailian', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
        { profile: () => profile(), resolveCredential: async () => 'stored-key' },
      ),
      (error) => {
        assert.equal(error.code, 'HTTP_404')
        assert.match(error.message, /no \/api\/v1\/models listing/)
        return true
      },
    )
  })
  assert.equal(requests.length, 1)
  assert.match(requests[0], /\/api\/v1\/models/)
})

test('rejects a custom gateway endpoint', async () => {
  await assert.rejects(
    discoverBailianModels(
      { provider: 'bailian', baseURL: 'https://gateway.example/v1' },
      { profile: () => profile({ baseURL: 'https://gateway.example/v1' }), resolveCredential: async () => 'stored-key' },
    ),
    (error) => {
      assert.equal(error.code, 'INVALID_REQUEST')
      assert.match(error.message, /Aliyun Bailian compatible-mode endpoint/)
      return true
    },
  )
})

test('a key typed in the form wins over the stored credential', async () => {
  let authorization
  await withFetch(async (_url, init) => {
    authorization = init.headers.authorization
    return new Response(JSON.stringify({ success: true, output: { total: 0, models: [] } }), { status: 200 })
  }, () => discoverBailianModels(
    { provider: 'bailian', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'draft-key' },
    { profile: () => profile(), resolveCredential: async () => 'stored-key' },
  ))
  assert.equal(authorization, 'Bearer draft-key')
})

test('refuses to probe the native catalog without a credential', async () => {
  let called = false
  await withFetch(async () => {
    called = true
    return new Response('{}', { status: 200 })
  }, async () => {
    await assert.rejects(
      discoverBailianModels(
        { provider: 'bailian', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
        { profile: () => profile(), resolveCredential: async () => undefined },
      ),
      (error) => {
        assert.equal(error.code, 'MISSING_CREDENTIAL')
        assert.match(error.message, /BAILIAN_API_KEY/)
        return true
      },
    )
  })
  assert.equal(called, false, 'no request is spent on a known-missing key')
})

test('reports an authentication refusal without falling back', async () => {
  const requests = []
  await withFetch(async (url) => {
    requests.push(String(url))
    return new Response(JSON.stringify({ error: { message: 'InvalidApiKey' } }), { status: 401 })
  }, async () => {
    await assert.rejects(
      discoverBailianModels(
        { provider: 'bailian', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
        { profile: () => profile(), resolveCredential: async () => 'bad-key' },
      ),
      (error) => {
        assert.equal(error.code, 'AUTH')
        assert.match(error.message, /rejected the API key/)
        return true
      },
    )
  })
  assert.equal(requests.length, 1)
})

test('keeps only models whose capabilities include TG', async () => {
  const rows = [
    { model: 'qwen-text', capabilities: ['TG', 'Reasoning'] },
    { model: 'qwen-realtime-only', capabilities: ['Realtime-Chatting'] },
    { model: 'qwen-both', capabilities: ['TG', 'Realtime-Chatting'] },
    { model: 'qwen-omni', capabilities: ['Multimodal-Omni'] },
    { model: 'qwen-no-caps', model_info: { context_window: 8192 } },
    { model: 'qwen-vu', capabilities: ['VU'] },
  ]
  const result = await withFetch(async () => new Response(JSON.stringify({
    success: true,
    output: { total: rows.length, models: rows },
  }), { status: 200 }), () => discoverBailianModels(
    { provider: 'bailian', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { profile: () => profile(), resolveCredential: async () => 'stored-key' },
  ))
  assert.deepEqual(result.map(model => model.id), ['qwen-text', 'qwen-both'])
})

test('accepts workspace and dashscope hosts, rejects other aliyun hosts', async () => {
  const urls = []
  const fetchOnce = async url => {
    urls.push(String(url))
    return new Response(JSON.stringify({ success: true, output: { total: 0, models: [] } }), { status: 200 })
  }
  await withFetch(fetchOnce, async () => {
    await discoverBailianModels(
      { provider: 'bailian', baseURL: 'https://llm-abc.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' },
      { profile: () => profile(), resolveCredential: async () => 'stored-key' },
    )
    await discoverBailianModels(
      { provider: 'bailian', baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
      { profile: () => profile(), resolveCredential: async () => 'stored-key' },
    )
  })
  assert.equal(urls[0], 'https://llm-abc.cn-beijing.maas.aliyuncs.com/api/v1/models?page_no=1&page_size=100&language=zh-CN')
  assert.match(urls[1], /^https:\/\/dashscope-intl\.aliyuncs\.com\/api\/v1\/models\?/)

  await assert.rejects(
    discoverBailianModels(
      { provider: 'bailian', baseURL: 'https://gateway.aliyuncs.com/compatible-mode/v1' },
      { profile: () => profile(), resolveCredential: async () => 'stored-key' },
    ),
    { code: 'INVALID_REQUEST' },
  )
})
