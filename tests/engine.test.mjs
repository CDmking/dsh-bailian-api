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

import { BailianAdapter } from '../src/adapter.js'
import { Config, normalizeConfig } from '../src/config.js'

/** Start a local server for one request and remember the JSON body it received. */
async function fakeBailian(handler) {
  const seen = { body: undefined, headers: undefined, url: undefined }
  const server = http.createServer((request, response) => {
    let raw = ''
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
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
function adapterFor(baseURL, overrides = {}) {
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
    service: name => name === 'credentials' ? { resolve: async () => ({ value: 'test-key' }) } : undefined,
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
        assert.match(error.message, /InvalidApiKey/)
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
    assert.equal(body.enable_thinking, undefined)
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
