/**
 * Failure vocabulary of the native Bailian engine.
 *
 * A plain Error carrying the harness' own data-backed `failure` snapshot is
 * enough: the runtime trusts that snapshot when its `code` agrees with the
 * error's own `code`, so no `@deepseek-ai/dsh-llm` import (and no second copy
 * of the harness runtime) is needed to raise a classified provider failure.
 *
 * Codes come from `@deepseek-ai/dsh-llm/error`'s `LLM_FAILURE_CODES`, plus the
 * legal external `HTTP_<status>` form. `NOT_FOUND` is deliberately not used:
 * it is not in that vocabulary, so a bare 404 is `HTTP_404`.
 */

/** A provider or transport failure with serializable harness facts beside it. */
export class BailianError extends Error {
  /**
   * @param {string} message - human-readable failure summary.
   * @param {string} code - harness failure code (`AUTH`, `RATE_LIMIT`, ...).
   * @param {Record<string, unknown>} [extra] - status, retry delay, request id.
   */
  constructor(message, code, extra) {
    super(message)
    this.name = 'BailianError'
    this.code = code
    this.failure = Object.freeze({ message, code, ...extra })
  }
}

/**
 * Build one classified failure.
 * @param {string} code - harness failure code.
 * @param {string} message - human-readable summary.
 * @param {Record<string, unknown>} [extra] - optional serializable facts.
 * @returns {BailianError} the failure to throw.
 */
export function failure(code, message, extra) {
  return new BailianError(message, code, extra)
}

/** Provider body codes that mean the credential itself was refused. */
const AUTH_BODY_CODES = new Set([
  'InvalidApiKey',
  'InvalidAuthentication',
  'AuthenticationError',
  'Unauthorized',
  'invalid_api_key',
  'authentication_error',
])

/** Provider body codes/messages that mean billing or quota, not the credential. */
const QUOTA_PATTERN = /arrearage|arrears|insufficient[\s._-]*(?:balance|quota|funds)|account[\s._-]*quota|quota[\s._-]*(?:exceed|exhaust|limit)|balance[\s._-]*not[\s._-]*enough|欠费|余额不足/i

/** Provider body codes/messages that mean a permission problem for one resource. */
const ACCESS_PATTERN = /(?:model[\s._-]*)?(?:access[\s._-]*denied|accessdenied|forbidden)|permission[\s._-]*(?:denied|error)|not[\s._-]*authorized[\s._-]*to[\s._-]*(?:access|use)/i

/** Provider body codes/messages that mean the requested model does not exist. */
const UNKNOWN_MODEL_PATTERN = /(?:model|模型)[\s\S]{0,48}(?:not[\s._-]*(?:found|exist)|does[\s._-]*not[\s._-]*exist|unknown|unsupported|invalid|不存在|未找到)|(?:unknown|invalid)[\s._-]*model|model_not_found/i

/** Read one provider error body as message and code. */
function providerDetail(bodyText) {
  const text = typeof bodyText === 'string' ? bodyText : ''
  let raw
  try {
    raw = JSON.parse(text)
  } catch (_nonJsonBody) {
    raw = undefined
  }
  const error = raw?.error
  const code = typeof error?.code === 'string' && error.code.length > 0
    ? error.code
    : typeof raw?.code === 'string' && raw.code.length > 0 ? raw.code : undefined
  const message = typeof error?.message === 'string' && error.message.length > 0
    ? error.message
    : typeof raw?.message === 'string' && raw.message.length > 0
      ? raw.message
      : text.trim().slice(0, 400)
  return { code, message }
}

/** Read one provider error message out of a JSON or plain error body. */
export function providerMessage(bodyText) {
  return providerDetail(bodyText).message
}

/** Read one provider error code (`error.code`) out of a JSON body. */
export function providerCode(bodyText) {
  return providerDetail(bodyText).code
}

/** Whether a refused response names the thinking switch. */
export function thinkingRefused(bodyText) {
  return /enable_thinking|thinking/i.test(typeof bodyText === 'string' ? bodyText : '')
}

/** Keep a failure message short enough for the chat surface, never empty. */
function clampMessage(text, fallback) {
  const message = text.length > 0 ? text : fallback
  return message.length > 300 ? `${message.slice(0, 297)}...` : message
}

/** Join a primary sentence and the provider's own detail, within the cap. */
function withDetail(primary, detail) {
  return clampMessage(detail.length > 0 ? `${primary} Provider said: ${detail}` : primary, primary)
}

/** HTTP status to harness failure code when the body adds no information. */
export function codeForStatus(status) {
  if (status === 401) return 'AUTH'
  // A 403 is a permission answer unless the body proves otherwise: treating it
  // as AUTH would show "invalid API key" for a workspace/model ACL problem.
  if (status === 403) return 'INVALID_REQUEST'
  if (status === 404) return 'HTTP_404'
  if (status === 408) return 'TIMEOUT'
  if (status === 429) return 'RATE_LIMIT'
  if (status >= 500) return 'SERVER'
  return 'INVALID_REQUEST'
}

/** Classify one refused status using the provider's own body code/message. */
function classify(status, detail, options) {
  const bodyCode = detail.code ?? ''
  const combined = `${bodyCode} ${detail.message}`
  if (status === 401) return 'AUTH'
  if (status === 403) {
    if (AUTH_BODY_CODES.has(bodyCode) || /invalid[\s._-]*(?:api[\s._-]*)?key|invalid[\s._-]*authentication/i.test(combined)) return 'AUTH'
    if (QUOTA_PATTERN.test(combined)) return 'ACCOUNT_QUOTA'
    // Model.AccessDenied, AccessDenied, Forbidden, and unknown 403s all stay
    // INVALID_REQUEST so the UI shows the permission message, not a key error.
    return 'INVALID_REQUEST'
  }
  if (status === 404) {
    if (options?.kind === 'listing') return 'HTTP_404'
    return UNKNOWN_MODEL_PATTERN.test(combined) ? 'UNKNOWN_MODEL' : 'HTTP_404'
  }
  return codeForStatus(status)
}

/** Build the user-facing message for one classified refusal (UX-12). */
function messageFor(status, code, detail, options) {
  const model = typeof options?.model === 'string' && options.model.length > 0 ? `"${options.model}"` : 'this model'
  switch (code) {
    case 'AUTH':
      return `Aliyun Bailian rejected the API key (HTTP ${status}). Update it in Settings > Models.`
    case 'ACCOUNT_QUOTA':
      return withDetail(
        `The Aliyun Bailian account cannot pay for this request (HTTP ${status}). Top up the account or check its quota.`,
        detail.message,
      )
    case 'RATE_LIMIT': {
      const after = retryAfterMs(options?.headers)
      const wait = after === undefined ? 'Retry shortly.' : `Retry in ${Math.max(1, Math.ceil(after / 1000))}s.`
      return `Rate limited by Aliyun Bailian (HTTP ${status}). ${wait}`
    }
    case 'SERVER':
      return `Aliyun Bailian server error (HTTP ${status}). Retry shortly.`
    case 'TIMEOUT':
      return `Aliyun Bailian did not answer in time (HTTP ${status}). Retry shortly.`
    case 'UNKNOWN_MODEL':
      return `Aliyun Bailian does not serve model ${model}. Check the model ID or pick another model.`
    case 'HTTP_404':
      return options?.kind === 'listing'
        ? 'The endpoint has no /api/v1/models listing. Check the base URL.'
        : `Aliyun Bailian answered 404 for this request. Check the endpoint and model ID.`
    default:
      if (status === 403 && ACCESS_PATTERN.test(`${detail.code ?? ''} ${detail.message}`)) {
        return withDetail(`Access to model ${model} was denied. Check the workspace and model access.`, detail.message)
      }
      return withDetail(`Aliyun Bailian rejected the request (HTTP ${status}).`, detail.message)
  }
}

/** Parse a `Retry-After` header in seconds, or of the HTTP-date form. */
export function retryAfterMs(headers) {
  const raw = headers?.get?.('retry-after')
  if (typeof raw !== 'string' || raw.length === 0) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return seconds > 0 ? Math.round(seconds * 1000) : undefined
  const at = Date.parse(raw)
  if (!Number.isFinite(at)) return undefined
  // A past HTTP-date means "retry now"; returning 0 would fail the harness
  // failure-snapshot check (`providerRetryAfterMs > 0`) and discard the whole
  // classified snapshot, so report no delay instead.
  const delay = at - Date.now()
  return delay > 0 ? delay : undefined
}

/**
 * Map one refused HTTP response.
 * @param {number} status - HTTP status code.
 * @param {string} bodyText - response body.
 * @param {Headers} headers - response headers.
 * @param {object} [options] - `kind` (`chat` or `listing`) and the requested `model`.
 * @returns {BailianError} the classified failure.
 */
export function httpFailure(status, bodyText, headers, options) {
  const detail = providerDetail(bodyText)
  const code = classify(status, detail, options)
  const message = messageFor(status, code, detail, { ...options, headers })
  const after = retryAfterMs(headers)
  return failure(code, message, {
    status,
    ...after === undefined ? {} : { providerRetryAfterMs: after },
  })
}
