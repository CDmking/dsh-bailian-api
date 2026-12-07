/**
 * Failure classification: status plus the provider's own body code decide the
 * harness code and the message the user sees.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { codeForStatus, httpFailure, providerCode, retryAfterMs } from '../src/errors.js'

/** Build response headers from a plain record. */
function headers(record = {}) {
  return new Headers(record)
}

test('maps a 403 model denial to INVALID_REQUEST, not AUTH', () => {
  const failure = httpFailure(
    403,
    JSON.stringify({ error: { code: 'Model.AccessDenied', message: 'Access denied for model qwen4-max' } }),
    headers(),
    { kind: 'chat', model: 'qwen4-max' },
  )
  assert.equal(failure.code, 'INVALID_REQUEST')
  assert.match(failure.message, /Access to model "qwen4-max" was denied/)
  assert.match(failure.message, /workspace and model access/)
  assert.match(failure.message, /Access denied for model qwen4-max/)
  assert.doesNotMatch(failure.message, /API key/)
})

test('maps an arrearage 403 to ACCOUNT_QUOTA', () => {
  const failure = httpFailure(
    403,
    JSON.stringify({ error: { code: 'Arrearage', message: 'Arrearage' } }),
    headers(),
  )
  assert.equal(failure.code, 'ACCOUNT_QUOTA')
  assert.match(failure.message, /cannot pay/)
})

test('keeps an invalid-key 403 classified as AUTH', () => {
  const failure = httpFailure(
    403,
    JSON.stringify({ error: { code: 'InvalidApiKey', message: 'InvalidApiKey' } }),
    headers(),
  )
  assert.equal(failure.code, 'AUTH')
})

test('classifies a missing catalog separately from a missing model', () => {
  const listing = httpFailure(404, 'not found', headers(), { kind: 'listing' })
  assert.equal(listing.code, 'HTTP_404')
  assert.match(listing.message, /no \/api\/v1\/models listing/)

  const model = httpFailure(
    404,
    JSON.stringify({ error: { code: 'model_not_found', message: 'model qwen-ghost not found' } }),
    headers(),
    { kind: 'chat', model: 'qwen-ghost' },
  )
  assert.equal(model.code, 'UNKNOWN_MODEL')
  assert.match(model.message, /qwen-ghost/)
})

test('maps server errors to SERVER and keeps the message actionable', () => {
  const failure = httpFailure(503, 'upstream unavailable', headers())
  assert.equal(failure.code, 'SERVER')
  assert.match(failure.message, /server error \(HTTP 503\)/)
  assert.match(failure.message, /Retry shortly/)
  assert.ok(failure.message.length <= 300)
})

test('reports a rate-limit delay when the provider sends one', () => {
  const failure = httpFailure(429, JSON.stringify({ error: { message: 'Throttling' } }), headers({ 'retry-after': '2' }))
  assert.equal(failure.code, 'RATE_LIMIT')
  assert.equal(failure.failure.providerRetryAfterMs, 2000)
  assert.match(failure.message, /Retry in 2s/)
})

test('drops an expired Retry-After instead of zeroing the failure snapshot', () => {
  const past = new Date(Date.now() - 60_000).toUTCString()
  assert.equal(retryAfterMs(headers({ 'retry-after': past })), undefined)
  const failure = httpFailure(429, 'slow down', headers({ 'retry-after': past }))
  assert.equal(failure.code, 'RATE_LIMIT')
  assert.equal('providerRetryAfterMs' in failure.failure, false)
  assert.match(failure.message, /Retry shortly/)
})

test('exposes provider body codes and the baseline status mapping', () => {
  assert.equal(providerCode(JSON.stringify({ error: { code: 'Model.AccessDenied' } })), 'Model.AccessDenied')
  assert.equal(providerCode('plain text'), undefined)
  assert.equal(codeForStatus(401), 'AUTH')
  assert.equal(codeForStatus(403), 'INVALID_REQUEST')
  assert.equal(codeForStatus(404), 'HTTP_404')
  assert.equal(codeForStatus(408), 'TIMEOUT')
  assert.equal(codeForStatus(429), 'RATE_LIMIT')
  assert.equal(codeForStatus(500), 'SERVER')
  assert.equal(codeForStatus(422), 'INVALID_REQUEST')
})
