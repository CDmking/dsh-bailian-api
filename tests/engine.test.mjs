/**
 * The conversion engine against a local fake Bailian endpoint.
 *
 * No DSH runtime and no network are involved: the adapter talks to a throwaway
 * HTTP server, so these tests pin the wire body, the chunk translation, and the
 * failure mapping.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { BailianAdapter, attributionHeaders } from '../src/adapter.js'
import { Config, normalizeConfig } from '../src/config.js'

/** Start a local server for one request and remember the JSON body it received. */
async function fakeBailian(handler) {
  const seen = { body: undefined, headers: undefined, url: undefined, calls: 0 }
  const server = http.createServer((request, response) => {
    let raw = ''
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      seen.calls += 1
      seen.body = raw.length > 0 ? JSON.parse(raw) : undefined
      seen.headers = request.headers
      seen.url = request.url
      handler(response, seen)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    seen,
    baseURL: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

/** Build an adapter whose credential and profile come from memory. */
function adapterFor(baseURL, overrides = {}, options = {}) {
  // Cordis hands a plugin the parsed Config, whose live fields are volatile
  // references; normalizeConfig reads through them.
  const profile = normalizeConfig(Config({
    baseURL,
    apiKeyEnv: 'BAILIAN_API_KEY',
    models: [
      { id: 'qwen-test', name: 'Qwen Test', contextWindow: 32768, maxTokens: 4096, input: ['text', 'image'], thinking: true },
    ],
    ...overrides,
  }))
  return new BailianAdapter({
    config: () => profile,
    service: name => name === 'credentials'
      ? { resolve: async () => ({ value: 'test-key' }) }
      : options.services?.[name],
    ...options.logger === undefined ? {} : { logger: options.logger },
  })
}

/** Feed one SSE response. */
function sse(response, frames) {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const frame of frames) response.write(`data: ${JSON.stringify(frame)}\n\n`)
  response.write('data: [DONE]\n\n')
  response.end()
}

/** Collect every chunk of one stream. */
async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test('translates reasoning, text, tool calls, usage, and finish', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { reasoning_content: 'think-' } }] },
    { choices: [{ delta: { reasoning_content: 'more' } }] },
    { choices: [{ delta: { content: 'Hello' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'weather', arguments: '{"city"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"Paris"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    {
      choices: [],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 40 },
        completion_tokens_details: { reasoning_tokens: 7 },
      },
    },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL)
    const chunks = await collect(adapter.stream({
      provider: 'bailian',
      model: 'qwen-test',
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'sys prompt' }] },
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      ],
      tools: [{ name: 'weather', description: 'Weather', parameters: { type: 'object', properties: {} } }],
      maxTokens: 1024,
      reasoningEffort: 'low',
      temperature: 2.5,
    }))

    assert.equal(fake.seen.url, '/v1/chat/completions')
    assert.equal(fake.seen.headers.authorization, 'Bearer test-key')
    assert.match(String(fake.seen.headers['user-agent']), /^deepseek-harness\//)

    const body = fake.seen.body
    assert.equal(body.model, 'qwen-test')
    assert.equal(body.stream, true)
    assert.equal(body.max_completion_tokens, 1024)
    assert.equal(body.max_tokens, undefined)
    assert.equal(body.temperature, 1.99, 'temperature is clamped into [0, 2)')
    assert.deepEqual(body.stream_options, { include_usage: true })
    assert.equal(body.enable_thinking, true)
    assert.equal(body.thinking_budget, 2048)
    assert.equal(body.reasoning_effort, undefined, 'reasoning_effort is never sent')
    assert.equal(body.parallel_tool_calls, undefined)
    assert.deepEqual(body.messages[0], { role: 'system', content: 'sys prompt' })
    assert.deepEqual(body.tools[0], {
      type: 'function',
      function: { name: 'weather', description: 'Weather', parameters: { type: 'object', properties: {} } },
    })

    const kinds = chunks.map(chunk => chunk.type)
    assert.deepEqual(kinds.filter(kind => kind === 'block-start'), ['block-start', 'block-start', 'block-start'])
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-start').map(chunk => chunk.blockType), ['reasoning', 'text', 'tool-call'])

    const reasoning = chunks.filter(chunk => chunk.type === 'reasoning-delta').map(chunk => chunk.text).join('')
    assert.equal(reasoning, 'think-more')
    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    assert.equal(text, 'Hello')

    const callEnd = chunks.find(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    assert.deepEqual(callEnd.block, {
      type: 'tool-call',
      id: 'call_1',
      name: 'weather',
      arguments: '{"city":"Paris"}',
    })

    const usage = chunks.find(chunk => chunk.type === 'usage')
    assert.deepEqual(usage.usage, {
      inputTokens: 60,
      outputTokens: 20,
      cacheReadTokens: 40,
      reasoningTokens: 7,
      totalTokens: 120,
    })
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
  } finally {
    await fake.close()
  }
})

test('maps a refused request onto a classified failure', async () => {
  const fake = await fakeBailian(response => {
    response.writeHead(401, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'InvalidApiKey', code: 'InvalidApiKey' } }))
  })
  try {
    const adapter = adapterFor(fake.baseURL)
    await assert.rejects(
      collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] })),
      (error) => {
        assert.equal(error.code, 'AUTH')
        assert.equal(error.failure.status, 401)
        assert.match(error.message, /rejected the API key/)
        return true
      },
    )
  } finally {
    await fake.close()
  }
})

test('fixes the wire behavior for every request', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL, { thinking: { mode: 'off' } })
    const chunks = await collect(adapter.stream({
      provider: 'bailian',
      model: 'qwen-test',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      tools: [{ name: 't', description: 'd', parameters: { type: 'object' } }],
      temperature: 2.5,
    }))
    const body = fake.seen.body
    assert.equal(body.max_completion_tokens, 4096)
    assert.equal(body.max_tokens, undefined)
    assert.equal(body.enable_thinking, false, 'off is stated explicitly')
    assert.equal(body.thinking_budget, undefined, 'no budget while thinking is off')
    assert.equal(body.parallel_tool_calls, undefined)
    assert.equal(body.temperature, 1.99)
    assert.deepEqual(body.stream_options, { include_usage: true })
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
  } finally {
    await fake.close()
  }
})

test('reports a missing credential without reaching the endpoint', async () => {
  const adapter = new BailianAdapter({
    config: () => normalizeConfig(Config({
      apiKeyEnv: 'BAILIAN_API_KEY_DEFINITELY_UNSET',
      models: [{ id: 'qwen-test', name: 'Qwen Test' }],
    })),
    service: () => undefined,
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] })),
    (error) => {
      assert.equal(error.code, 'MISSING_CREDENTIAL')
      return true
    },
  )
})

test('declares the adapter optional image projections', () => {
  const adapter = adapterFor('http://127.0.0.1:1/v1')
  assert.equal(adapter.imageRequestPricing('bailian', 'qwen-test'), undefined)
  const image = { width: 640, height: 480, bytes: 1234 }
  assert.deepEqual(adapter.imageRequestTarget('bailian', 'qwen-test', image), {
    width: 640,
    height: 480,
    maxImageBytes: 1234,
    imageTargetBytes: 1234,
  })
})

test('clamps the thinking budget to the model reasoning cap', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL, {
      thinking: { mode: 'on' },
      models: [{
        id: 'qwen-test',
        name: 'Qwen Test',
        contextWindow: 32768,
        maxTokens: 4096,
        input: ['text'],
        maxReasoningTokens: 8192,
      }],
    })
    await collect(adapter.stream({
      provider: 'bailian',
      model: 'qwen-test',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      reasoningEffort: 'high',
    }))
    assert.equal(fake.seen.body.enable_thinking, true)
    assert.equal(fake.seen.body.thinking_budget, 8192, 'high (16384) is clamped to the disclosed cap')
  } finally {
    await fake.close()
  }
})

test('follows the model default when thinking off is marked unsupported', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL, {
      thinking: { mode: 'off' },
      models: [{
        id: 'qwen-test',
        name: 'Qwen Test',
        contextWindow: 32768,
        maxTokens: 4096,
        thinkingOffUnsupported: true,
      }],
    })
    await collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] }))
    assert.equal('enable_thinking' in fake.seen.body, false)
    assert.equal('thinking_budget' in fake.seen.body, false)
  } finally {
    await fake.close()
  }
})

test('retries once without enable_thinking and remembers the refusal', async () => {
  const bodies = []
  const warnings = []
  const fake = await fakeBailian((response, seen) => {
    bodies.push(JSON.parse(JSON.stringify(seen.body)))
    if (seen.calls === 1) {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'enable_thinking is not supported' } }))
      return
    }
    sse(response, [
      { choices: [{ delta: { content: 'ok' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ])
  })
  try {
    const adapter = adapterFor(fake.baseURL, { thinking: { mode: 'off' } }, {
      logger: { warn(message) { warnings.push(message) } },
    })
    const first = await collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] }))
    assert.deepEqual(first.at(-1), { type: 'finish', reason: { kind: 'stop' } })
    assert.equal(bodies.length, 2, 'the refused attempt is repeated once')
    assert.equal(bodies[0].enable_thinking, false)
    assert.equal('enable_thinking' in bodies[1], false, 'the retry omits the field')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /qwen-test/)

    await collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] }))
    assert.equal(bodies.length, 3, 'the remembered refusal costs no second attempt')
    assert.equal('enable_thinking' in bodies[2], false)
    assert.equal(warnings.length, 1, 'the warning is logged once')
  } finally {
    await fake.close()
  }
})

test('caps max_completion_tokens at the model entry', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL)
    await collect(adapter.stream({
      provider: 'bailian',
      model: 'qwen-test',
      messages: [],
      maxTokens: 999999,
    }))
    assert.equal(fake.seen.body.max_completion_tokens, 4096)
  } finally {
    await fake.close()
  }
})

test('raises EMPTY_RESPONSE for a terminal stop with no content', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL)
    await assert.rejects(
      collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] })),
      (error) => {
        assert.equal(error.code, 'EMPTY_RESPONSE')
        assert.match(error.message, /no content/)
        return true
      },
    )
  } finally {
    await fake.close()
  }
})

test('keeps a length stop with no content as a bounded empty answer', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: {}, finish_reason: 'length' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL)
    const chunks = await collect(adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] }))
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'max-tokens' } })
  } finally {
    await fake.close()
  }
})

test('classifies a moderated completion as CONTENT_REFUSED', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'partial' } }] },
    { choices: [{ delta: {}, finish_reason: 'content_filter' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL)
    const chunks = []
    await assert.rejects(
      (async () => {
        for await (const chunk of adapter.stream({ provider: 'bailian', model: 'qwen-test', messages: [] })) chunks.push(chunk)
      })(),
      (error) => {
        assert.equal(error.code, 'CONTENT_REFUSED')
        assert.match(error.message, /content filter/)
        return true
      },
    )
    const opens = chunks.filter(chunk => chunk.type === 'block-start')
    const closes = chunks.filter(chunk => chunk.type === 'block-end')
    assert.equal(opens.length, closes.length, 'no block is left open')
  } finally {
    await fake.close()
  }
})

test('resolves an undeclared model to text-only defaults but refuses to dispatch it', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const adapter = adapterFor(fake.baseURL)
    const info = await adapter.resolveModel('bailian', 'qwen-removed')
    assert.equal(info.id, 'qwen-removed')
    assert.equal(info.name, 'qwen-removed')
    assert.deepEqual(info.inputModalities, ['text'])
    assert.equal(info.context.contextWindow, 131072)
    assert.equal(info.defaultMaxTokens, 8192)
    await assert.rejects(adapter.prepareCall('bailian', 'qwen-removed'), { code: 'UNKNOWN_MODEL' })
    assert.equal(fake.seen.calls, 0, 'no request is spent on an undeclared model')
  } finally {
    await fake.close()
  }
})

test('attributes requests with the harness version and the launcher suffix', () => {
  const saved = process.env.DSH_USER_AGENT_SUFFIX
  try {
    delete process.env.DSH_USER_AGENT_SUFFIX
    assert.match(
      attributionHeaders()['user-agent'],
      /^deepseek-harness\/\S+ \(\+https:\/\/github\.com\/deepseek-ai\/deepseek-harness\)$/,
    )
    process.env.DSH_USER_AGENT_SUFFIX = 'dsh-profile/web'
    assert.match(attributionHeaders()['user-agent'], / dsh-profile\/web$/)
    process.env.DSH_USER_AGENT_SUFFIX = 'not a product token'
    assert.doesNotMatch(attributionHeaders()['user-agent'], /not a product token/)
  } finally {
    if (saved === undefined) delete process.env.DSH_USER_AGENT_SUFFIX
    else process.env.DSH_USER_AGENT_SUFFIX = saved
  }
})

test('sends a declared image inline and refuses content the model cannot take', async () => {
  const fake = await fakeBailian(response => sse(response, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]))
  try {
    const image = Buffer.alloc(1024, 1)
    const adapter = adapterFor(fake.baseURL, {}, {
      services: { attachments: { readImage: async () => ({ data: image }) } },
    })
    await collect(adapter.stream({
      provider: 'bailian',
      model: 'qwen-test',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', attachment: { mediaType: 'image/png' } },
        ],
      }],
    }))
    const parts = fake.seen.body.messages.at(-1).content
    assert.equal(parts[1].type, 'image_url')
    assert.match(parts[1].image_url.url, /^data:image\/png;base64,/)

    const textOnly = adapterFor(fake.baseURL, {
      models: [{ id: 'qwen-test', name: 'Qwen Test', contextWindow: 32768, maxTokens: 4096, input: ['text'] }],
    }, { services: { attachments: { readImage: async () => ({ data: image }) } } })
    await assert.rejects(
      collect(textOnly.stream({
        provider: 'bailian',
        model: 'qwen-test',
        messages: [{ role: 'user', content: [{ type: 'image', attachment: { mediaType: 'image/png' } }] }],
      })),
      (error) => {
        assert.equal(error.code, 'UNSUPPORTED_CONTENT')
        assert.match(error.message, /accepts text only/)
        return true
      },
    )
  } finally {
    await fake.close()
  }
})

test('refuses an image above the per-image budget', async () => {
  const fake = await fakeBailian(response => sse(response, [{ choices: [{ delta: {}, finish_reason: 'stop' }] }]))
  try {
    const adapter = adapterFor(fake.baseURL, {}, {
      services: { attachments: { readImage: async () => ({ data: Buffer.alloc(4 * 1024 * 1024 + 1, 1) }) } },
    })
    await assert.rejects(
      collect(adapter.stream({
        provider: 'bailian',
        model: 'qwen-test',
        messages: [{ role: 'user', content: [{ type: 'image', attachment: { mediaType: 'image/png' } }] }],
      })),
      (error) => {
        assert.equal(error.code, 'IMAGE_OFFLOAD_REQUIRED')
        assert.match(error.message, /per image/)
        return true
      },
    )
    assert.equal(fake.seen.calls, 0, 'an over-budget image never reaches the endpoint')
  } finally {
    await fake.close()
  }
})

test('refuses a request body above the overall cap', async () => {
  const fake = await fakeBailian(response => sse(response, [{ choices: [{ delta: {}, finish_reason: 'stop' }] }]))
  try {
    const adapter = adapterFor(fake.baseURL)
    await assert.rejects(
      collect(adapter.stream({
        provider: 'bailian',
        model: 'qwen-test',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(8 * 1024 * 1024 + 64) }] }],
      })),
      (error) => {
        assert.equal(error.code, 'INVALID_REQUEST')
        assert.match(error.message, /byte cap/)
        return true
      },
    )
    assert.equal(fake.seen.calls, 0)
  } finally {
    await fake.close()
  }
})
