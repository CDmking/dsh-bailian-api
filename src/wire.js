/**
 * DSH request vocabulary to Bailian's chat-completions wire format.
 *
 * DashScope accepts an OpenAI-shaped body but disagrees with that shape in
 * specific places:
 * thinking is `enable_thinking`/`thinking_budget` rather than `reasoning_effort`,
 * cache and reasoning tokens arrive in `*_details`, tool declarations carry no
 * `strict`, system text must be a single leading turn, and assistant history
 * keeps `reasoning_content` only when the deployment asks for it.
 */

import { DEFAULT_EFFORTS, thinkingBudget, thinkingEnabled, thinkingPolicy } from './config.js'
import { failure } from './errors.js'

/** Bailian's per-image ceiling for inline base64 image parts. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** Overall request-body ceiling; base64 inflates an image by roughly 4/3. */
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024

/** Join the text blocks of one content list, preserving order. */
export function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks.filter(block => block.type === 'text').map(block => block.text).join('')
}

/** Read one image block as a data URL through the attachment service. */
async function imageDataUrl(block, context) {
  const ref = block.attachment
  if (context.model.input.includes('image') === false) {
    // The model was declared text-only: silently replacing the image would let a
    // non-DSH caller believe the model saw it. DSH itself refuses such a request
    // before dispatch (localized toast); this covers other callers.
    throw failure(
      'UNSUPPORTED_CONTENT',
      `model "${context.model.id}" accepts text only; remove the image or choose a vision model`,
    )
  }
  const attachments = context.attachments
  if (attachments === undefined || ref === undefined) {
    return { type: 'text', text: '[image omitted: the attachment service is unavailable]' }
  }
  try {
    const stored = await attachments.readImage(ref, context.signal)
    if (stored.data.byteLength > MAX_IMAGE_BYTES) {
      throw failure(
        'IMAGE_OFFLOAD_REQUIRED',
        `image is ${stored.data.byteLength} bytes; Aliyun Bailian accepts at most ${MAX_IMAGE_BYTES} bytes per image. Remove or compress it.`,
      )
    }
    const base64 = Buffer.from(stored.data).toString('base64')
    context.images.encoded += base64.length
    if (context.images.encoded > MAX_REQUEST_BYTES) {
      throw failure(
        'IMAGE_OFFLOAD_REQUIRED',
        `images total more than ${MAX_REQUEST_BYTES} bytes in this request; remove or compress one.`,
      )
    }
    return { type: 'image_url', image_url: { url: `data:${ref.mediaType};base64,${base64}` } }
  } catch (error) {
    // Classification failures raised above are terminal; a failed attachment
    // read still falls back to a placeholder that names the read error.
    if (error instanceof Error && error.name === 'BailianError') throw error
    return { type: 'text', text: `[image omitted: ${error instanceof Error ? error.message : String(error)}]` }
  }
}

/** Map one user message's blocks to a string or an OpenAI content-part array. */
async function userContent(blocks, context) {
  const parts = []
  let hasImage = false
  for (const block of blocks) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text })
      continue
    }
    if (block.type === 'image') {
      if (block.offloaded === true) {
        parts.push({ type: 'text', text: '[image omitted to fit request limits]' })
        continue
      }
      hasImage = true
      parts.push(await imageDataUrl(block, context))
    }
    // Files and tool-change blocks never reach a provider natively; request
    // assembly already projects them to text or removes them.
  }
  if (!hasImage) {
    const text = parts.map(part => part.text).join('')
    return text.length > 0 ? text : undefined
  }
  const kept = parts.filter(part => part.type !== 'text' || part.text.length > 0)
  return kept.length > 0 ? kept : undefined
}

/** Map one assistant message, including its tool calls and optional reasoning. */
function assistantMessage(message, profile) {
  const text = textOf(message.content)
  const calls = message.content.filter(block => block.type === 'tool-call')
  const reasoning = profile.thinking.replay
    ? message.content.filter(block => block.type === 'reasoning').map(block => block.text).join('')
    : ''
  if (calls.length === 0 && text.length === 0) return undefined
  const wire = { role: 'assistant', content: text }
  if (calls.length > 0) {
    wire.tool_calls = calls.map(call => ({
      id: String(call.id),
      type: 'function',
      function: {
        name: call.name,
        arguments: call.arguments.length > 0 ? call.arguments : '{}',
      },
    }))
  }
  if (reasoning.length > 0) wire.reasoning_content = reasoning
  return wire
}

/** Map one tool-result message. */
function toolMessage(message) {
  const text = textOf(message.content)
  return {
    role: 'tool',
    tool_call_id: String(message.toolCallId),
    content: text.length > 0 ? text : message.isError === true ? 'Tool call failed.' : '',
  }
}

/**
 * Build the chat-completions body for one request.
 * @param {object} options - the harness' GenerateOptions.
 * @param {object} context - resolved profile, model entry, services, signal.
 * @returns {Promise<object>} the JSON body to POST.
 */
export async function buildRequestBody(options, context) {
  const { profile, model } = context
  const wireContext = { ...context, images: { encoded: 0 } }
  const systemParts = []
  if (typeof options.system === 'string' && options.system.trim().length > 0) systemParts.push(options.system)
  const turns = []
  for (const message of options.messages ?? []) {
    switch (message.role) {
      case 'system':
        systemParts.push(textOf(message.content))
        break
      case 'developer':
        // Tool-change projections and mid-conversation system updates are
        // route capabilities this wire format does not express; the loop has
        // already projected them away for a route that declares none.
        break
      case 'user': {
        const content = await userContent(message.content, wireContext)
        if (content !== undefined) turns.push({ role: 'user', content })
        break
      }
      case 'assistant': {
        const wire = assistantMessage(message, profile)
        if (wire !== undefined) turns.push(wire)
        break
      }
      case 'tool':
        turns.push(toolMessage(message))
        break
      default:
        break
    }
  }
  const messages = []
  const systemText = systemParts.filter(text => text.length > 0).join('\n\n')
  if (systemText.length > 0) messages.push({ role: 'system', content: systemText })
  messages.push(...turns)

  const body = { model: options.model, messages, stream: true }
  const tools = (options.tools ?? []).map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }))
  if (tools.length > 0) body.tools = tools

  const requestedMaxTokens = typeof options.maxTokens === 'number' && options.maxTokens > 0
    ? options.maxTokens
    : model.maxTokens
  // Bailian's current chat models take the OpenAI-compatible output cap name.
  // The model entry is the ceiling: a caller asking for more than the model was
  // configured to emit is clamped rather than trusted.
  body.max_completion_tokens = Math.min(requestedMaxTokens, model.maxTokens)

  if (typeof options.temperature === 'number') {
    body.temperature = Math.min(1.99, Math.max(0, options.temperature))
  }
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop

  const policy = thinkingPolicy(profile, model, context.thinkingUnsupported === true)
  if (policy === 'on') {
    body.enable_thinking = true
    body.thinking_budget = thinkingBudget(profile, model, options.reasoningEffort)
    if (profile.thinking.preserve) body.preserve_thinking = true
  } else if (policy === 'off') {
    // Mixed-thinking models default to ON; "off" must be stated explicitly.
    body.enable_thinking = false
  }

  body.stream_options = { include_usage: true }
  return body
}

/** Advertised reasoning levels for one model entry. */
export function effortsOf(profile, model) {
  if (!thinkingEnabled(profile, model)) return undefined
  const efforts = model.reasoningEfforts.length > 0 ? model.reasoningEfforts : DEFAULT_EFFORTS
  return {
    efforts: efforts.map(effort => ({ id: effort.id, name: effort.name ?? effort.id })),
    ...model.defaultEffort === undefined ? {} : { defaultEffort: model.defaultEffort },
  }
}
