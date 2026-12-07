/**
 * SSE decoding and DSH chunk translation for one chat-completions stream.
 */

import { failure } from './errors.js'

/**
 * Decode complete SSE frames from a response body.
 * @param {ReadableStream<Uint8Array>} body - provider response bytes.
 * @param {AbortSignal|undefined} signal - caller cancellation.
 * @returns {AsyncGenerator<object>} parsed JSON events, ending at `[DONE]`.
 */
export async function* parseSse(body, signal) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      if (signal?.aborted === true) throw failure('ABORTED', 'Aliyun Bailian request aborted')
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        const parsed = parseLine(line)
        if (parsed === 'done') return
        if (parsed !== undefined) yield parsed
        newline = buffer.indexOf('\n')
      }
    }
    const tail = buffer.trim()
    if (tail.length > 0) {
      const parsed = parseLine(tail)
      if (parsed !== undefined && parsed !== 'done') yield parsed
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

/** Parse one SSE line into a payload, `'done'`, or undefined. */
function parseLine(line) {
  if (!line.startsWith('data:')) return undefined
  const payload = line.slice(5).trim()
  if (payload.length === 0) return undefined
  if (payload === '[DONE]') return 'done'
  try {
    return JSON.parse(payload)
  } catch (_invalidSseJson) {
    throw failure('MALFORMED_RESPONSE', 'Aliyun Bailian stream contains invalid JSON')
  }
}

/** Map one OpenAI usage object onto the harness' disjoint token counts. */
export function toUsage(usage) {
  if (usage === null || typeof usage !== 'object') return undefined
  const prompt = Number(usage.prompt_tokens)
  const completion = Number(usage.completion_tokens)
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return undefined
  const cached = Number(usage.prompt_tokens_details?.cached_tokens)
  const cacheRead = Number.isFinite(cached) && cached > 0 ? cached : 0
  const reasoning = Number(usage.completion_tokens_details?.reasoning_tokens)
  const tokenUsage = {
    inputTokens: Math.max(0, prompt - cacheRead),
    outputTokens: completion,
  }
  if (cacheRead > 0) tokenUsage.cacheReadTokens = cacheRead
  if (Number.isFinite(reasoning) && reasoning > 0) tokenUsage.reasoningTokens = reasoning
  const total = Number(usage.total_tokens)
  if (Number.isFinite(total) && total > 0) tokenUsage.totalTokens = total
  return tokenUsage
}

/** OpenAI finish reason to the harness' finish vocabulary. */
function finishOf(reason, sawTool) {
  if (reason === 'length') return { kind: 'max-tokens' }
  if (reason === 'tool_calls' || reason === 'function_call') return { kind: 'tool-calls' }
  if (sawTool) return { kind: 'tool-calls' }
  return { kind: 'stop' }
}

/**
 * Translate chat-completions events into harness stream chunks.
 * @param {AsyncIterable<object>} events - parsed SSE events.
 * @returns {AsyncGenerator<object>} block/text/reasoning/tool/usage/finish chunks.
 */
export async function* translate(events) {
  let nextIndex = 0
  let reasoning = null
  let text = null
  const calls = new Map()
  let usage
  let finishReason
  let sawTool = false
  /** Whether any content block ever opened: a zero-block completion is degenerate. */
  let produced = false

  const closeReasoning = function* () {
    if (reasoning === null) return
    yield { type: 'block-end', index: reasoning.index, block: { type: 'reasoning', text: reasoning.text } }
    reasoning = null
  }
  const closeText = function* () {
    if (text === null) return
    yield { type: 'block-end', index: text.index, block: { type: 'text', text: text.text } }
    text = null
  }

  for await (const event of events) {
    if (event?.error !== undefined) {
      const message = typeof event.error?.message === 'string' ? event.error.message : 'Aliyun Bailian stream reported an error'
      throw failure('INVALID_REQUEST', message)
    }
    const choice = Array.isArray(event.choices) ? event.choices[0] : undefined
    if (choice !== undefined && typeof choice.finish_reason === 'string') finishReason = choice.finish_reason
    const nextUsage = toUsage(event.usage)
    if (nextUsage !== undefined) usage = nextUsage
    const delta = choice?.delta
    if (delta === null || typeof delta !== 'object') continue

    const reasoningText = typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string' ? delta.reasoning : ''
    if (reasoningText.length > 0) {
      yield* closeText()
      if (reasoning === null) {
        reasoning = { index: nextIndex++, text: '' }
        produced = true
        yield { type: 'block-start', index: reasoning.index, blockType: 'reasoning' }
      }
      reasoning.text += reasoningText
      yield { type: 'reasoning-delta', index: reasoning.index, text: reasoningText }
    }

    const content = delta.content
    const textDelta = typeof content === 'string'
      ? content
      : Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('') : ''
    if (textDelta.length > 0) {
      yield* closeReasoning()
      if (text === null) {
        text = { index: nextIndex++, text: '' }
        produced = true
        yield { type: 'block-start', index: text.index, blockType: 'text' }
      }
      text.text += textDelta
      yield { type: 'text-delta', index: text.index, text: textDelta }
    }

    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
      yield* closeReasoning()
      yield* closeText()
      sawTool = true
      for (const call of delta.tool_calls) {
        const key = typeof call?.index === 'number' ? call.index : 0
        const rawId = typeof call?.id === 'string' && call.id.length > 0 ? call.id : undefined
        const name = typeof call?.function?.name === 'string' && call.function.name.length > 0 ? call.function.name : undefined
        const args = typeof call?.function?.arguments === 'string' ? call.function.arguments : ''
        let open = calls.get(key)
        if (open === undefined) {
          open = { index: nextIndex++, id: rawId ?? `call_${key}`, name: name ?? '', arguments: '' }
          calls.set(key, open)
          produced = true
          yield { type: 'block-start', index: open.index, blockType: 'tool-call' }
        } else {
          if (rawId !== undefined) open.id = rawId
          if (name !== undefined && open.name.length === 0) open.name = name
        }
        open.arguments += args
        if (args.length > 0 || name !== undefined) {
          yield {
            type: 'tool-call-delta',
            index: open.index,
            id: open.id,
            ...name === undefined ? {} : { name },
            argumentsDelta: args,
          }
        }
      }
    }
  }

  yield* closeReasoning()
  yield* closeText()
  // Bailian reports a moderated completion as a normal terminal stop; the
  // harness has a dedicated code for it, and content the filter removed must
  // not look like an ordinary empty turn.
  if (finishReason === 'content_filter') {
    throw failure(
      'CONTENT_REFUSED',
      'Aliyun Bailian blocked this response with its content filter. Rephrase the request or switch models.',
    )
  }
  // A terminal stop with no block at all is the degenerate completion the
  // harness asks adapters to raise as EMPTY_RESPONSE: it is retryable, while an
  // empty assistant message would silently end the turn. A `length` stop is
  // left alone because the caller asked for a bounded (possibly zero-token) answer.
  if (produced === false && finishReason !== 'length') {
    throw failure('EMPTY_RESPONSE', 'Aliyun Bailian returned no content. Retry, or switch models.')
  }
  for (const open of [...calls.values()].sort((left, right) => left.index - right.index)) {
    yield {
      type: 'block-end',
      index: open.index,
      block: {
        type: 'tool-call',
        id: open.id,
        name: open.name,
        arguments: open.arguments.length > 0 ? open.arguments : '{}',
      },
    }
  }
  if (usage !== undefined) yield { type: 'usage', usage }
  yield { type: 'finish', reason: finishOf(finishReason, sawTool) }
}
