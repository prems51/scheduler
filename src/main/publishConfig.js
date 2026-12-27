import { URL } from 'node:url'
import { fail } from './validators.js'

export const PUBLISH_ENVIRONMENTS = Object.freeze(['test', 'production'])
export const DEFAULT_PUBLISH_ENVIRONMENT = 'test'

export const PUBLISH_SETTING_KEYS = Object.freeze({
  activeEnvironment: 'publish_environment',
  profilePrefix: 'publish_profile_'
})

function requireEnvironment(value, field = 'Environment') {
  const environment = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!PUBLISH_ENVIRONMENTS.includes(environment)) {
    fail(`${field} must be "test" or "production".`)
  }
  return environment
}

export function maskConnectionString(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (!['mongodb:', 'mongodb+srv:'].includes(url.protocol) || !url.host) {
      return '••••••••'
    }
    const auth = url.username || url.password ? '***@' : ''
    return `${url.protocol}//${auth}${url.host}${url.pathname}`
  } catch {
    return '••••••••'
  }
}

function validateConnectionString(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) fail('Connection string is required.')
  if (/\s/.test(text)) fail('Connection string must not contain spaces.')
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    fail('Connection string must be a valid MongoDB URL.')
  }
  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol)) {
    fail('Connection string must start with mongodb:// or mongodb+srv://.')
  }
  if (!parsed.host) fail('Connection string must include a host.')
  return text
}

function validateDatabaseName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) fail('Database name is required.')
  if (name.length > 64) fail('Database name must be 64 characters or fewer.')
  if (/[/\\."$*<>:|?\u0000]/.test(name)) {
    fail('Database name contains characters MongoDB does not allow.')
  }
  return name
}

function profileSettingKey(environment) {
  return `${PUBLISH_SETTING_KEYS.profilePrefix}${environment}`
}

/**
 * Create the publication profile configuration service.
 * Credentials live only in the main process; encryption is injected so tests
 * can use a fake and Electron uses safeStorage.
 *
 * encryption: { available(): boolean, encrypt(text): string, decrypt(text): string }
 */
export function createPublishConfig(db, encryption) {
  if (!db) throw new Error('A database is required.')
  if (
    !encryption ||
    typeof encryption.available !== 'function' ||
    typeof encryption.encrypt !== 'function' ||
    typeof encryption.decrypt !== 'function'
  ) {
    throw new Error('A publish encryption adapter is required.')
  }

  const readSetting = (key) => {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key)
    return row ? row.value : null
  }
  const writeSetting = (key, value) => {
    db.prepare(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(key, value)
  }

  function getActiveEnvironment() {
    const stored = readSetting(PUBLISH_SETTING_KEYS.activeEnvironment)
    return PUBLISH_ENVIRONMENTS.includes(stored) ? stored : DEFAULT_PUBLISH_ENVIRONMENT
  }

  function decryptStoredProfile(environment) {
    const cipher = readSetting(profileSettingKey(environment))
    if (!cipher) return null
    let plain
    try {
      plain = encryption.decrypt(cipher)
    } catch {
      fail('The stored publish connection could not be decrypted. Save the profile again.')
    }
    let parsed
    try {
      parsed = JSON.parse(plain)
    } catch {
      fail('The stored publish connection is invalid. Save the profile again.')
    }
    if (!parsed || typeof parsed.connectionString !== 'string' || typeof parsed.database !== 'string') {
      fail('The stored publish connection is invalid. Save the profile again.')
    }
    return {
      environment,
      connectionString: parsed.connectionString,
      database: parsed.database
    }
  }

  function getProfile(environmentValue) {
    const environment = requireEnvironment(environmentValue)
    return decryptStoredProfile(environment)
  }

  function describeProfile(environment) {
    const cipher = readSetting(profileSettingKey(environment))
    if (!cipher) {
      return {
        environment,
        configured: false,
        database: null,
        connectionStringMasked: null
      }
    }
    try {
      const profile = decryptStoredProfile(environment)
      return {
        environment,
        configured: true,
        database: profile.database,
        connectionStringMasked: maskConnectionString(profile.connectionString)
      }
    } catch {
      // The Settings screen must stay usable even if a saved ciphertext is
      // damaged or secure storage is temporarily unavailable. Never expose raw.
      return {
        environment,
        configured: true,
        database: null,
        connectionStringMasked: '••••••••'
      }
    }
  }

  function getSettings() {
    const activeEnvironment = getActiveEnvironment()
    const environments = {}
    for (const environment of PUBLISH_ENVIRONMENTS) {
      environments[environment] = describeProfile(environment)
    }
    return { activeEnvironment, environments }
  }

  function saveProfile(payload = {}) {
    const environment = requireEnvironment(payload.environment)
    const connectionString = validateConnectionString(payload.connectionString)
    const database = validateDatabaseName(payload.database)
    if (!encryption.available()) {
      fail('Secure storage is not available, so the publish connection cannot be saved.')
    }
    let encrypted
    try {
      encrypted = encryption.encrypt(JSON.stringify({ connectionString, database }))
    } catch {
      fail('Secure storage failed to encrypt the publish connection.')
    }
    if (typeof encrypted !== 'string' || !encrypted) {
      fail('Secure storage failed to encrypt the publish connection.')
    }
    writeSetting(profileSettingKey(environment), encrypted)
    return getSettings()
  }

  function setActiveEnvironment(value) {
    const environment = requireEnvironment(value)
    writeSetting(PUBLISH_SETTING_KEYS.activeEnvironment, environment)
    return getSettings()
  }

  function removeProfile(environmentValue) {
    const environment = requireEnvironment(environmentValue)
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(profileSettingKey(environment))
    return getSettings()
  }

  return {
    getActiveEnvironment,
    getProfile,
    getSettings,
    saveProfile,
    setActiveEnvironment,
    removeProfile
  }
}
