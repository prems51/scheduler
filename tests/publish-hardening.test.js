import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyPublishError,
  isTransientPublishError,
  withPublishRetry
} from '../src/main/publishErrors.js'
import { publishSection } from '../src/main/publishService.js'
import { createMemoryPublishStore } from '../src/main/publishStoreMemory.js'
import { createPublishDb } from './helpers/publish-db.js'

const NOW1 = '2026-12-25T10:30:00.000Z'

function networkError(message = 'connection refused') {
  const error = new Error(message)
  error.name = 'MongoNetworkError'
  error.code = 'ECONNREFUSED'
  return error
}

describe('publish error classification', () => {
  it('gives clear messages for auth, timeout and offline errors', () => {
    const auth = new Error('bad auth : authentication failed')
    auth.code = 18
    const timeout = new Error('operation timed out')
    timeout.name = 'MongoNetworkTimeoutError'
    const offline = networkError('connection refused')
    const dns = new Error('getaddrinfo ENOTFOUND cluster.example.net')
    dns.code = 'ENOTFOUND'

    expect(isTransientPublishError(auth)).toBe(false)
    expect(isTransientPublishError(timeout)).toBe(true)
    expect(isTransientPublishError(offline)).toBe(true)
    expect(classifyPublishError(auth)).toMatch(/rejected the login/i)
    expect(classifyPublishError(timeout)).toMatch(/did not answer in time/i)
    expect(classifyPublishError(offline)).toMatch(/cannot be reached/i)
    expect(classifyPublishError(dns)).toMatch(/cannot be reached/i)
  })

  it('never exposes connection strings or passwords', () => {
    const error = new Error(
      'connect failed to mongodb+srv://scheduler_writer:superSecret@cluster.example.net/db'
    )
    const message = classifyPublishError(error)
    expect(message).not.toContain('superSecret')
    expect(message).not.toContain('cluster.example.net')
    expect(message).toContain('[redacted]')

    const auth = new Error('mongodb://writer:anotherSecret@host Authentication failed')
    auth.code = 18
    const authMessage = classifyPublishError(auth)
    expect(authMessage).not.toContain('anotherSecret')
    expect(authMessage).not.toContain('host')
  })

  it('treats unknown errors as non-transient and keeps their sanitized message', () => {
    const error = new Error('simulated outage')
    expect(isTransientPublishError(error)).toBe(false)
    expect(classifyPublishError(error)).toBe('simulated outage')
    expect(classifyPublishError(null)).toMatch(/failed/i)
  })
})

describe('withPublishRetry backoff', () => {
  it('retries transient errors with exponential backoff and succeeds', async () => {
    const delays = []
    let calls = 0
    const result = await withPublishRetry(
      async () => {
        calls += 1
        if (calls < 3) throw networkError()
        return 'ok'
      },
      {
        attempts: 3,
        baseDelayMs: 250,
        maxDelayMs: 2000,
        sleep: async (ms) => {
          delays.push(ms)
        }
      }
    )
    expect(result).toBe('ok')
    expect(calls).toBe(3)
    expect(delays).toEqual([250, 500])
  })

  it('caps the delay and gives up after the last attempt', async () => {
    const delays = []
    let calls = 0
    await expect(
      withPublishRetry(
        async () => {
          calls += 1
          throw Object.assign(new Error('timed out'), { name: 'MongoNetworkTimeoutError' })
        },
        {
          attempts: 4,
          baseDelayMs: 100,
          maxDelayMs: 250,
          sleep: async (ms) => {
            delays.push(ms)
          }
        }
      )
    ).rejects.toThrow(/timed out/)
    expect(calls).toBe(4)
    expect(delays).toEqual([100, 200, 250])
  })

  it('does not retry auth failures or cancelled work', async () => {
    let calls = 0
    const delays = []
    const auth = Object.assign(new Error('Authentication failed'), { code: 18 })
    await expect(
      withPublishRetry(
        async () => {
          calls += 1
          throw auth
        },
        {
          attempts: 3,
          sleep: async (ms) => {
            delays.push(ms)
          }
        }
      )
    ).rejects.toThrow(/Authentication failed/)
    expect(calls).toBe(1)
    expect(delays).toEqual([])

    calls = 0
    await expect(
      withPublishRetry(
        async () => {
          calls += 1
          throw networkError()
        },
        {
          attempts: 3,
          isCancelled: () => true,
          sleep: async (ms) => {
            delays.push(ms)
          }
        }
      )
    ).rejects.toThrow(/connection refused/)
    expect(calls).toBe(1)
    expect(delays).toEqual([])
  })
})

describe('publishService hardening', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('retries a transient store failure and publishes successfully', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const base = createMemoryPublishStore()
    const delays = []
    let failures = 2
    const flakyStore = {
      ...base,
      async upsert(kind, document, options) {
        if (failures > 0) {
          failures -= 1
          throw networkError('connection reset')
        }
        return base.upsert(kind, document, options)
      }
    }
    const result = await publishSection(db, flakyStore, 1, 10, {
      environment: 'test',
      now: NOW1,
      sleep: async (ms) => {
        delays.push(ms)
      }
    })
    expect(result.result).toBe('published')
    expect(result.revision).toBe(1)
    expect(delays).toEqual([250, 500])
    expect((await base.getMeta('section', result.schedule_key)).revision).toBe(1)
  })

  it('keeps local data and records a clear message after a permanent outage', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const slotsBefore = db.prepare('SELECT COUNT(*) AS count FROM slots').get().count
    const store = {
      async getMeta() {
        return null
      },
      async upsert() {
        throw Object.assign(
          new Error('connect failed mongodb://writer:topSecret@host/db'),
          { name: 'MongoNetworkError', code: 'ECONNREFUSED' }
        )
      }
    }
    const result = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1,
      retryAttempts: 2,
      sleep: async () => {}
    })
    expect(result.result).toBe('failed')
    expect(result.error).toMatch(/cannot be reached/i)
    expect(result.error).not.toContain('topSecret')

    const row = db
      .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
      .get(result.schedule_key)
    expect(row.status).toBe('failed')
    expect(row.last_error).toMatch(/cannot be reached/i)
    expect(row.last_error).not.toContain('topSecret')

    const slotsAfter = db.prepare('SELECT COUNT(*) AS count FROM slots').get().count
    expect(slotsAfter).toBe(slotsBefore)
    const log = db.prepare("SELECT detail FROM publish_log WHERE result = 'failed'").all()
    expect(log.length).toBeGreaterThan(0)
    expect(log.every((entry) => !String(entry.detail).includes('topSecret'))).toBe(true)
  })
})
