/**
 * The native Aliyun Bailian adapter: one direct `POST /chat/completions`
 * streaming call per model request, translated into the harness' block/chunk
 * vocabulary by `wire.js` and `stream.js`.
 */

import { buildRequestBody, effortsOf } from './wire.js'
import { parseSse, translate } from './stream.js'
import { failure, httpFailure } from './errors.js'

const HARNESS_URL = 'https://github.com/deepseek-ai/deepseek-harness'
const HARNESS_VERSION = typeof process !== 'undefined' && typeof process.env?.DSH_VERSION === 'string' && process.env.DSH_VERSION.length > 0
  ? process.env.DSH_VERSION
  : '0.2.3'
/** One request may run for five minutes before the engine aborts it. */
const REQUEST_TIMEOUT_MS = 300000

/** Attribution header every provider request must carry. */
export function attributionHeaders() {
  return { 'user-agent': `deepseek-harness/${HARNESS_VERSION} (+${HARNESS_URL})` }
}

export class BailianAdapter {
  /**
   * @param {object} dependencies - live profile, service lookup, logger.
   * @param {() => object} dependencies.config - normalized profile.
   * @param {(name: string) => unknown} dependencies.service - `ctx.get` lookup.
   * @param {{warn?: Function}} [dependencies.logger] - harness logger.
   */
  constructor(dependencies) {
    this.dependencies = dependencies
    /**
     * Models this process has already seen refuse `enable_thinking: false`.
     * In-memory only: the durable mark lives in the model entry's
     * `thinkingOffUnsupported`, which the card (or an opt-in auto-memory) writes.
     */
    this.thinkingRejected = new Set()
  }

  /** Chat-completions is a chat route: no streaming tool-update capability is declared. */
  providerInfo(provider) {
    return { id: provider, name: this.dependencies.config().displayName }
  }

  /**
   * No provider-owned image pricing: the harness' neutral heuristic applies.
   * Declared so consumers such as `token-meter` never call a missing method.
   */
  imageRequestPricing(_provider, _model) {
    return undefined
  }

  /**
   * Identity projection: DashScope takes the normalized image bytes unchanged,
   * so the requested target is the image itself.
   */
  imageRequestTarget(_provider, _model, image) {
    return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
  }

  /** Retry policy: the harness defaults (rate limits and 5xx are already retryable). */
  providerRetryPolicy() {
    return undefined
  }

  async listModels(provider) {
    return this.dependencies.config().models.map(model => this.modelInfo(provider, model))
  }

  async resolveModel(provider, model) {
    return this.modelInfo(provider, this.entryOf(model))
  }

  async prepareCall(provider, model) {
    const entry = this.entryOf(model)
    return {
      model: this.modelInfo(provider, entry),
      stream: options => this.generate(options, entry),
    }
  }

  stream(options) {
    return this.generate(options, this.entryOf(options.model))
  }

  /** One catalog entry, or the not-owned failure. */
  entryOf(model) {
    const entry = this.dependencies.config().models.find(candidate => candidate.id === model)
    if (entry === undefined) {
      throw failure('UNKNOWN_MODEL', `Aliyun Bailian model "${model}" is not declared by this provider route`)
    }
    return entry
  }

  /** Advertised metadata for one entry. */
  modelInfo(provider, entry) {
    const profile = this.dependencies.config()
    const reasoning = effortsOf(profile, entry)
    return {
      provider,
      id: entry.id,
      name: entry.name,
      inputModalities: entry.input,
      context: { contextWindow: entry.contextWindow },
      defaultMaxTokens: entry.maxTokens,
      ...reasoning === undefined ? {} : { reasoning },
    }
  }

  /** The request credential, from the credential service or the process environment. */
  async resolveCredential(profile) {
    const ref = profile.apiKeyEnv
    const credentials = this.dependencies.service('credentials')
    if (credentials !== undefined && typeof credentials.resolve === 'function') {
      try {
        const hit = await credentials.resolve(ref)
        if (typeof hit?.value === 'string' && hit.value.length > 0) return hit.value
      } catch (_credentialLookupFailed) {
        // A missing or broken reference falls through to the environment below.
      }
    }
    const fromEnvironment = typeof process !== 'undefined' ? process.env?.[ref] : undefined
    return typeof fromEnvironment === 'string' && fromEnvironment.length > 0 ? fromEnvironment : undefined
  }

  async * generate(options, entry) {
    const profile = this.dependencies.config()
    const signal = options.signal
    signal?.throwIfAborted()
    const apiKey = await this.resolveCredential(profile)
    if (apiKey === undefined) {
      throw failure(
        'MISSING_CREDENTIAL',
        `Aliyun Bailian: no credential for "${profile.apiKeyEnv}". Save an API key in Settings > Models or set ${profile.apiKeyEnv}.`,
      )
    }
    const attachments = this.dependencies.service('attachments')
    const modelKey = `${options.provider ?? profile.provider}:${options.model}`
    const thinkingUnsupported = entry.thinkingOffUnsupported === true || this.thinkingRejected.has(modelKey)
    const body = await buildRequestBody(options, { profile, model: entry, attachments, signal, thinkingUnsupported })
    const headers = {
      ...attributionHeaders(),
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${apiKey}`,
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const live = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const send = async () => {
      try {
        return await fetch(`${profile.baseURL}/chat/completions`, {
          method: 'POST',
          body: JSON.stringify(body),
          headers,
          signal: live,
          redirect: 'error',
        })
      } catch (error) {
        if (signal?.aborted === true) throw failure('ABORTED', 'Aliyun Bailian request aborted')
        if (timeout.aborted === true) {
          throw failure('TIMEOUT', `Aliyun Bailian request timed out after ${REQUEST_TIMEOUT_MS} ms`)
        }
        throw failure('TRANSPORT', `Aliyun Bailian request failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    let response = await send()
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      const classified = httpFailure(response.status, text, response.headers)
      // A model that rejects `enable_thinking: false` (400/422 naming it) is
      // retried once without the field; the refusal is remembered in-process so
      // later requests for this model follow its default directly.
      const refusingThinking = body.enable_thinking === false
        && (response.status === 400 || response.status === 422)
        && /enable_thinking|thinking/i.test(text)
      if (refusingThinking === false) throw classified
      delete body.enable_thinking
      this.thinkingRejected.add(modelKey)
      this.dependencies.logger?.warn?.(
        `dsh-bailian-api: model "${options.model}" rejects enable_thinking:false; following its default thinking mode from now on.`,
      )
      response = await send()
      if (!response.ok) {
        const retryText = await response.text().catch(() => '')
        throw httpFailure(response.status, retryText, response.headers)
      }
    }
    if (response.body === null) throw failure('EMPTY_RESPONSE', 'Aliyun Bailian returned no response body')
    yield* translate(parseSse(response.body, signal))
  }
}
