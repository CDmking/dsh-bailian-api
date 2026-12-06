/**
 * Failure vocabulary of the native Bailian engine.
 *
 * A plain Error carrying the harness' own data-backed `failure` snapshot is
 * enough: the runtime trusts that snapshot when its `code` agrees with the
 * error's own `code`, so no `@deepseek-ai/dsh-llm` import (and no second copy
 * of the harness runtime) is needed to raise a classified provider failure.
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

/** HTTP status to harness failure code. */
export function codeForStatus(status) {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 404) return 'NOT_FOUND'
  if (status === 408) return 'TIMEOUT'
  if (status === 429) return 'RATE_LIMIT'
  if (status >= 500) return 'TRANSPORT'
  return 'INVALID_REQUEST'
}

/** Read one provider error message out of a JSON or plain error body. */
export function providerMessage(bodyText) {
  const text = typeof bodyText === 'string' ? bodyText : ''
  try {
    const raw = JSON.parse(text)
    const error = raw?.error
    if (typeof error?.message === 'string' && error.message.length > 0) return error.message
    if (typeof raw?.message === 'string' && raw.message.length > 0) return raw.message
  } catch (_nonJsonBody) {
    // The HTTP status stays authoritative; the body text below still names it.
  }
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 400) : ''
}

/** Parse a `Retry-After` header in seconds when the provider sent one. */
export function retryAfterMs(headers) {
  const raw = headers?.get?.('retry-after')
  if (typeof raw !== 'string' || raw.length === 0) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000)
  const at = Date.parse(raw)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined
}

/**
 * Map one refused HTTP response.
 * @param {number} status - HTTP status code.
 * @param {string} bodyText - response body.
 * @param {Headers} headers - response headers.
 * @returns {BailianError} the classified failure.
 */
export function httpFailure(status, bodyText, headers) {
  const detail = providerMessage(bodyText)
  const code = codeForStatus(status)
  const message = detail.length > 0
    ? `Aliyun Bailian request failed (${status}): ${detail}`
    : `Aliyun Bailian request failed (${status})`
  const after = retryAfterMs(headers)
  return failure(code, message, {
    status,
    ...after === undefined ? {} : { providerRetryAfterMs: after },
  })
}
