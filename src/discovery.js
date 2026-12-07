/**
 * Model discovery for the Bailian route.
 *
 * Settings > Models asks this module which models the endpoint serves. The
 * reply is candidate metadata only: nothing here writes settings or stores a
 * credential. The card sends the endpoint and an optional key typed into the
 * form; when the draft carries no key, the route's stored credential is used
 * so an already-configured provider can refresh its list without retyping it.
 *
 * Bailian publishes a rich model catalog at `GET /api/v1/models` (capabilities,
 * input modalities, context and output limits). Only that native catalog is
 * read: a custom gateway can still serve chat completions, but it cannot feed
 * this card's model picker.
 */

import { failure, httpFailure } from './errors.js'
import { attributionHeaders } from './adapter.js'

/** Largest page the native listing accepts; keeps a 373-model account to four calls. */
const NATIVE_PAGE_SIZE = 100
/** Defensive cap on native pagination: a misbehaving `total` must not loop forever. */
const NATIVE_MAX_PAGES = 50
/** A listing larger than this is refused rather than buffered without bound. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
/** One listing request may run for five minutes before it is aborted. */
const REQUEST_TIMEOUT_MS = 300000

/**
 * The only capability that marks a catalog row as a chat-completions target.
 * `Reasoning`/`VU` are attributes of a text-generation model, but
 * `Realtime-*`/`Omni` rows are separate realtime APIs that fail a chat request;
 * a model that supports both is still listed because `TG` is present.
 */
const CHAT_CAPABILITY = 'TG'

/** A positive integer, or `undefined` when the field is absent or unusable. */
function positive(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** A non-empty string, or `undefined`. */
function label(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Map Bailian's request modalities onto the two kinds the engine's model entry
 * understands. `Text` is added when the endpoint discloses none at all.
 * @param {unknown} requestModality - `inference_metadata.request_modality`.
 * @returns {string[]} `text` and/or `image`.
 */
function inputModalities(requestModality) {
  const disclosed = Array.isArray(requestModality) ? requestModality : []
  const input = []
  if (disclosed.some(value => value === 'Text')) input.push('text')
  if (disclosed.some(value => value === 'Image')) input.push('image')
  return input.length > 0 ? input : ['text']
}

/**
 * Whether one native catalog entry can serve a chat completion. The listing
 * also contains image, video, speech, embedding, and 3D models; offering those
 * in a chat provider's model picker would let the user select a model every
 * request fails on. A row without `capabilities` is not guessed at: the card
 * asks the user to type an id instead, and typing one still works.
 * @param {object} model - one `output.models` entry.
 * @returns {boolean} true when the row belongs in a chat model list.
 */
function isChatModel(model) {
  const capabilities = Array.isArray(model?.capabilities) ? model.capabilities : []
  return capabilities.includes(CHAT_CAPABILITY)
}

/**
 * The native catalog URL for one compatible-mode base. Only Aliyun hosts have
 * the native endpoint; a custom gateway is asked through its own listing.
 * @param {string} baseURL - configured or drafted compatible-mode base.
 * @returns {string|undefined} `https://{origin}/api/v1/models`, or undefined.
 */
function nativeModelsURL(baseURL) {
  let parsed
  try {
    parsed = new URL(baseURL)
  } catch (_invalidURL) {
    return undefined
  }
  // Only the model-studio hosts expose the native catalog: the public
  // `dashscope[-*]` domains and per-workspace `*.maas.aliyuncs.com` gateways.
  // A random `*.aliyuncs.com` host is a custom gateway, not a catalog.
  const nativeHost = /^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$/i.test(parsed.hostname)
    || /^(?:[a-z0-9][a-z0-9_-]*\.)+maas\.aliyuncs\.com$/i.test(parsed.hostname)
  if (!nativeHost) return undefined
  return `${parsed.origin}/api/v1/models`
}

/**
 * Read a response body with a hard byte ceiling. A declared length is checked
 * before transfer; the accumulated total is authoritative because a server
 * may under-declare it.
 * @param {Response} response - one 2xx response.
 * @param {string} url - URL named in failures.
 * @returns {Promise<string>} decoded body.
 */
async function readBounded(response, url) {
  const oversized = () => failure('TRANSPORT', `${url} answered with more than ${MAX_RESPONSE_BYTES} bytes`)
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel()
    throw oversized()
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) throw oversized()
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(body)
}

/** One GET against a listing URL, returning the parsed JSON body. */
async function getJSON(url, key, options) {
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const live = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  const headers = {
    ...attributionHeaders(),
    accept: 'application/json',
    ...key === undefined ? {} : { authorization: `Bearer ${key}` },
  }
  let response
  try {
    response = await fetch(url, { method: 'GET', headers, signal: live, redirect: 'error' })
  } catch (error) {
    if (options.signal?.aborted === true) throw failure('ABORTED', 'model discovery aborted by caller')
    if (timeout.aborted === true) {
      throw failure('TIMEOUT', `model discovery timed out after ${options.timeoutMs} ms`)
    }
    throw failure('TRANSPORT', `could not reach ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    // The listing shares the chat route's classification, but a 404 here means
    // the endpoint has no native catalog at all (HTTP_404), never UNKNOWN_MODEL.
    throw httpFailure(response.status, text, response.headers, { kind: 'listing' })
  }
  const text = await readBounded(response, url)
  try {
    return JSON.parse(text)
  } catch (error) {
    throw failure('TRANSPORT', `${url} did not answer with JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Read the native catalog pages until `total` is covered. Entries are filtered
 * to chat models and deduplicated by id.
 * @param {string} url - native listing URL.
 * @param {string} key - credential.
 * @param {object} options - timeout, signal, and extra headers.
 * @returns {Promise<object[]>} discovered model rows.
 */
async function readNativeCatalog(url, key, options) {
  const models = []
  const seen = new Set()
  for (let page = 1; page <= NATIVE_MAX_PAGES; page += 1) {
    // The native listing has no locale field in the discovery contract yet
    // (OPTIMIZATION-PLAN §7.2); keep the endpoint's documented default.
    const query = new URLSearchParams({
      page_no: String(page),
      page_size: String(NATIVE_PAGE_SIZE),
      language: 'zh-CN',
    })
    const body = await getJSON(`${url}?${query.toString()}`, key, options)
    const output = body?.output
    const listed = Array.isArray(output?.models) ? output.models : []
    for (const model of listed) {
      const id = label(model?.model)
      if (id === undefined || seen.has(id) || !isChatModel(model)) continue
      seen.add(id)
      const contextWindow = positive(model.model_info?.context_window)
      const maxTokens = positive(model.model_info?.max_output_tokens)
      const maxReasoningTokens = positive(model.model_info?.max_reasoning_tokens)
      models.push({
        id,
        name: label(model.name) ?? id,
        ...contextWindow === undefined ? {} : { contextWindow },
        ...maxTokens === undefined ? {} : { maxTokens },
        ...maxReasoningTokens === undefined ? {} : { maxReasoningTokens },
        inputModalities: inputModalities(model.inference_metadata?.request_modality),
      })
    }
    const total = positive(output?.total)
    const pageSize = positive(output?.page_size) ?? NATIVE_PAGE_SIZE
    if (listed.length === 0) break
    if (total !== undefined ? page * pageSize >= total : listed.length < pageSize) break
  }
  return models
}

/**
 * Accept the key that will be put into an Authorization header. Rejecting a
 * local fault here keeps it from being reported as a network failure.
 * @param {string} raw - key from the draft, storage, or environment.
 * @returns {string} trimmed key.
 */
function usableKey(raw) {
  const key = raw.trim()
  if (key.length === 0) {
    throw failure('MISSING_CREDENTIAL', 'the API key is blank; enter it in the card or clear it to probe unauthenticated')
  }
  if (!/^[\x20-\x7E]+$/.test(key)) {
    throw failure('AUTH', 'the API key contains characters no HTTP header can carry; paste the raw key only')
  }
  return key
}

/**
 * Ask one Bailian endpoint which chat models it serves.
 * @param {object} request - `provider`, `baseURL`, and optional one-shot `apiKey`.
 * @param {object} dependencies - live profile, credential lookup, signal.
 * @param {() => object} dependencies.profile - normalized live profile.
 * @param {() => Promise<string|undefined>} dependencies.resolveCredential - stored key lookup.
 * @param {AbortSignal} [dependencies.signal] - caller cancellation.
 * @returns {Promise<object[]>} candidate rows for the card.
 */
export async function discoverBailianModels(request, dependencies) {
  const profile = dependencies.profile()
  const baseURL = (label(request.baseURL) ?? profile.baseURL).replace(/\/+$/, '')
  if (!/^https?:\/\/\S+$/.test(baseURL)) {
    throw failure('INVALID_REQUEST', `"${baseURL}" is not a complete http:// or https:// endpoint`)
  }
  const supplied = label(request.apiKey)
  const stored = supplied === undefined ? await dependencies.resolveCredential() : undefined
  const key = supplied === undefined && stored === undefined ? undefined : usableKey(supplied ?? stored)
  const options = {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal: dependencies.signal,
  }

  const nativeURL = nativeModelsURL(baseURL)
  if (nativeURL === undefined) {
    throw failure(
      'INVALID_REQUEST',
      'model discovery needs an Aliyun Bailian compatible-mode endpoint; a custom gateway can still serve chat requests',
    )
  }
  if (key === undefined) {
    throw failure(
      'MISSING_CREDENTIAL',
      `Aliyun Bailian: no credential for "${profile.apiKeyEnv}". Save an API key in Settings > Models or set ${profile.apiKeyEnv}.`,
    )
  }
  return readNativeCatalog(nativeURL, key, options)
}
