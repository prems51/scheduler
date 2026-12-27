import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createPublishConfig, maskConnectionString } from '../src/main/publishConfig.js'
import { schemaSql } from './helpers/publish-db.js'

function fakeEncryption() {
  let available = true
  return {
    adapter: {
      available: () => available,
      encrypt: (text) => Buffer.from(`enc:${text}`, 'utf8').toString('base64'),
      decrypt: (cipher) => {
        const text = Buffer.from(cipher, 'base64').toString('utf8')
        if (!text.startsWith('enc:')) throw new Error('bad ciphertext')
        return text.slice(4)
      }
    },
    setAvailable: (value) => {
      available = value
    }
  }
}

function freshDb() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(schemaSql)
  return db
}

describe('publishConfig environment profiles', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('defaults the active environment to test and masks connection strings', () => {
    const db = freshDb()
    cleanups.push(() => db.close())
    const config = createPublishConfig(db, fakeEncryption().adapter)
    expect(config.getActiveEnvironment()).toBe('test')
    expect(config.getSettings()).toEqual({
      activeEnvironment: 'test',
      environments: {
        test: {
          environment: 'test',
          configured: false,
          database: null,
          connectionStringMasked: null
        },
        production: {
          environment: 'production',
          configured: false,
          database: null,
          connectionStringMasked: null
        }
      }
    })
    expect(maskConnectionString('mongodb://u:p@host:27017/db?x=1')).toBe(
      'mongodb://***@host:27017/db'
    )
    expect(maskConnectionString('not a url')).toBe('••••••••')
  })

  it('stores profiles encrypted, never exposes raw credentials, and allows switching', () => {
    const db = freshDb()
    cleanups.push(() => db.close())
    const config = createPublishConfig(db, fakeEncryption().adapter)
    const raw =
      'mongodb+srv://appuser:s3cretPass@cluster0.example.net/?retryWrites=true&w=majority'

    const saved = config.saveProfile({
      environment: 'test',
      connectionString: raw,
      database: 'classmint_test'
    })
    expect(saved.environments.test.configured).toBe(true)
    expect(saved.environments.test.database).toBe('classmint_test')
    const masked = saved.environments.test.connectionStringMasked
    expect(masked).toContain('mongodb+srv://')
    expect(masked).toContain('cluster0.example.net')
    expect(masked).toContain('***')
    expect(masked).not.toContain('s3cretPass')
    expect(JSON.stringify(saved)).not.toContain('s3cretPass')
    expect(JSON.stringify(saved)).not.toContain('appuser')

    const stored = db
      .prepare("SELECT value FROM app_settings WHERE key = 'publish_profile_test'")
      .get().value
    expect(stored).not.toContain('s3cretPass')
    expect(stored).not.toContain('cluster0.example.net')
    expect(stored).not.toContain(raw)
    expect(config.getProfile('test')).toEqual({
      environment: 'test',
      connectionString: raw,
      database: 'classmint_test'
    })

    config.saveProfile({
      environment: 'production',
      connectionString: 'mongodb://prod-host:27017',
      database: 'classmint_prod'
    })
    expect(config.getActiveEnvironment()).toBe('test')
    const switched = config.setActiveEnvironment('production')
    expect(switched.activeEnvironment).toBe('production')
    expect(config.getActiveEnvironment()).toBe('production')
    expect(config.getSettings().environments.production.connectionStringMasked).toBe(
      'mongodb://prod-host:27017'
    )
    expect(config.getProfile('production').database).toBe('classmint_prod')

    // Removing a saved connection clears it and keeps the other environment.
    const removed = config.removeProfile('production')
    expect(removed.environments.production.configured).toBe(false)
    expect(removed.environments.production.database).toBeNull()
    expect(removed.environments.test.configured).toBe(true)
    expect(config.getProfile('production')).toBeNull()
    expect(
      db.prepare("SELECT value FROM app_settings WHERE key = 'publish_profile_production'").get()
    ).toBeUndefined()
  })

  it('validates profile input and secure storage availability', () => {
    const db = freshDb()
    cleanups.push(() => db.close())
    const fake = fakeEncryption()
    const config = createPublishConfig(db, fake.adapter)

    expect(() => config.setActiveEnvironment('staging')).toThrow(/test.*production/i)
    expect(() => config.getProfile('staging')).toThrow(/test.*production/i)
    expect(() =>
      config.saveProfile({
        environment: 'test',
        connectionString: 'http://example.net',
        database: 'db'
      })
    ).toThrow(/MongoDB/i)
    expect(() =>
      config.saveProfile({
        environment: 'test',
        connectionString: 'mongodb://host',
        database: ''
      })
    ).toThrow(/Database name is required/i)
    expect(() =>
      config.saveProfile({
        environment: 'test',
        connectionString: 'mongodb://host',
        database: 'bad/name'
      })
    ).toThrow(/Database name/i)
    expect(() =>
      config.saveProfile({
        environment: 'test',
        connectionString: 'mongodb://user:pass@host with space',
        database: 'db'
      })
    ).toThrow(/spaces/i)

    fake.setAvailable(false)
    expect(() =>
      config.saveProfile({
        environment: 'test',
        connectionString: 'mongodb://host',
        database: 'db'
      })
    ).toThrow(/Secure storage is not available/i)
  })

  it('degrades safely when stored ciphertext is damaged', () => {
    const db = freshDb()
    cleanups.push(() => db.close())
    const config = createPublishConfig(db, fakeEncryption().adapter)
    config.saveProfile({
      environment: 'test',
      connectionString: 'mongodb://host',
      database: 'db'
    })
    db.prepare("UPDATE app_settings SET value = 'not-valid' WHERE key = 'publish_profile_test'").run()

    const settings = config.getSettings()
    expect(settings.environments.test.configured).toBe(true)
    expect(settings.environments.test.database).toBeNull()
    expect(settings.environments.test.connectionStringMasked).toBe('••••••••')
    expect(() => config.getProfile('test')).toThrow(/decrypted|invalid/i)
  })
})
