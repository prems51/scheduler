// publishErrors.js — friendly publish error messages and retry with backoff.
// No Electron imports; the retry sleep can be injected by tests.

import { sanitizeStoreError } from './publishStore.js'

const AUTH_CODES = new Set([18, 13, 8000])
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ENETDOWN',
  'ECONNABORTED'
])
const NETWORK_NAMES = new Set([
  'MongoNetworkError',
  'MongoServerSelectionError',
  'MongoTopologyClosedError',
  'MongoNotConnectedError'
])

function messageOf(error) {
  if (error && typeof error === 'object' && 'message' in error) {
    return String(error.message ?? '')
  }
  return String(error ?? '')
}

function errorCodes(error) {
  const codes = []
  if (error && typeof error === 'object') {
    if (error.code !== undefined && error.code !== null) codes.push(error.code)
    if (error.codeName) codes.push(String(error.codeName))
    if (Array.isArray(error.errorLabels)) codes.push(...error.errorLabels)
    if (error.cause) codes.push(...errorCodes(error.cause))
  }
  return codes.map((value) => String(value))
}

export function isAuthPublishError(error) {
  if (!error) return false
  for (const code of errorCodes(error)) {
    if (['18', '13', '8000', 'AuthenticationFailed', 'Unauthorized'].includes(code)) {
      return true
    }
  }
  if (error && typeof error === 'object' && AUTH_CODES.has(Number(error.code))) return true
  return /authentication failed|bad auth|requires authentication|not authorized|auth.*failed/i.test(
    messageOf(error)
  )
}

export function isTimeoutPublishError(error) {
  if (!error) return false
  if (error.name === 'MongoNetworkTimeoutError' || error.name === 'ServerSelectionTimeoutError') {
    return true
  }
  for (const code of errorCodes(error)) {
    if (code === 'ETIMEDOUT' || code === '50' || code === 'MaxTimeMSExpired') return true
  }
  return /timed? ?out|timeout expired|server selection timed out|socket .*timed out/i.test(
    messageOf(error)
  )
}

export function isNetworkPublishError(error) {
  if (!error) return false
  if (NETWORK_NAMES.has(error.name)) return true
  for (const code of errorCodes(error)) {
    if (NETWORK_CODES.has(code)) return true
  }
  return /server selection timed out|failed to connect|getaddrinfo|network is unreachable|socket closed|connection .*closed|connection refused/i.test(
    messageOf(error)
  )
}

/** True when a retry can reasonably succeed (network, timeout, server selection). */
export function isTransientPublishError(error) {
  if (!error) return false
  if (isAuthPublishError(error)) return false
  return isTimeoutPublishError(error) || isNetworkPublishError(error)
}

/** A clear message for the user. Never includes connection strings or secrets. */
export function classifyPublishError(error) {
  if (!error) return 'The publish action failed. Try again.'
  if (isAuthPublishError(error)) {
    return 'The database rejected the login. Check the connection string in Settings and try again.'
  }
  if (isTimeoutPublishError(error)) {
    return 'The database did not answer in time. Check your connection and try again.'
  }
  if (isNetworkPublishError(error)) {
    return 'The database cannot be reached. Check your internet connection and try again.'
  }
  return sanitizeStoreError(error)
}

function defaultSleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms))
}

/**
 * Runs fn and retries transient errors with exponential backoff.
 * options: { attempts=3, baseDelayMs=250, maxDelayMs=2000, isCancelled, sleep, onRetry }
 */
export async function withPublishRetry(fn, options = {}) {
  const attempts =
    Number.isInteger(options.attempts) && options.attempts > 0 ? options.attempts : 3
  const baseDelayMs =
    Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0
      ? options.baseDelayMs
      : 250
  const maxDelayMs =
    Number.isFinite(options.maxDelayMs) && options.maxDelayMs >= 0
      ? options.maxDelayMs
      : 2000
  const sleep = typeof options.sleep === 'function' ? options.sleep : defaultSleep
  const isCancelled =
    typeof options.isCancelled === 'function' ? options.isCancelled : () => false

  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn(attempt)
    } catch (error) {
      lastError = error
      const finalAttempt = attempt === attempts - 1
      if (finalAttempt || isCancelled() || !isTransientPublishError(error)) {
        throw error
      }
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt)
      if (typeof options.onRetry === 'function') {
        options.onRetry({ attempt: attempt + 1, delay, error })
      }
      await sleep(delay)
    }
  }
  throw lastError
}
