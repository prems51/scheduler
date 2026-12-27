import { MongoClient } from 'mongodb'
import {
  collectionNameForKind,
  normalizeMeta,
  requireKind,
  sanitizeStoreError,
  toMongoDocument
} from './publishStore.js'

const META_PROJECTION = {
  _id: 0,
  scheduleKey: 1,
  revision: 1,
  contentHash: 1,
  isPublished: 1,
  publishedAt: 1
}

function isDuplicateKeyError(error) {
  if (!error) return false
  if (Number(error.code) === 11000) return true
  if (Array.isArray(error.writeErrors)) {
    return error.writeErrors.some((entry) => Number(entry.code) === 11000)
  }
  return false
}

function normalizeDocument(document) {
  const copy = { ...document }
  if (copy.publishedAt instanceof Date) copy.publishedAt = copy.publishedAt.toISOString()
  return copy
}

function makeClient(connectionString, options, clientFactory) {
  if (typeof clientFactory === 'function') return clientFactory(connectionString, options)
  return new MongoClient(connectionString, options)
}

/**
 * MongoDB-backed PublishStore. It never creates collections or indexes;
 * the database administrator creates them from publish-contract/setup-indexes.md.
 */
export function createMongoPublishStore({
  connectionString,
  database,
  clientFactory,
  serverSelectionTimeoutMS = 5000,
  connectTimeoutMS = 8000,
  socketTimeoutMS = 15000
} = {}) {
  const uri = typeof connectionString === 'string' ? connectionString.trim() : ''
  const dbName = typeof database === 'string' ? database.trim() : ''
  if (!uri) throw new Error('A MongoDB connection string is required.')
  if (!dbName) throw new Error('A MongoDB database name is required.')

  let client = null
  let connected = false

  async function getDb() {
    if (!client) {
      client = makeClient(
        uri,
        { serverSelectionTimeoutMS, connectTimeoutMS, socketTimeoutMS },
        clientFactory
      )
    }
    if (!connected) {
      await client.connect()
      connected = true
    }
    return client.db(dbName)
  }

  async function collectionFor(kind) {
    const db = await getDb()
    return db.collection(collectionNameForKind(kind))
  }

  return {
    async getMeta(kind, scheduleKey) {
      requireKind(kind)
      const collection = await collectionFor(kind)
      const document = await collection.findOne(
        { scheduleKey },
        { projection: META_PROJECTION }
      )
      return normalizeMeta(document)
    },

    async getDocument(kind, scheduleKey) {
      requireKind(kind)
      const collection = await collectionFor(kind)
      const document = await collection.findOne(
        { scheduleKey },
        { projection: { _id: 0 } }
      )
      return document ? normalizeDocument(document) : null
    },

    async upsert(kind, document, { expectedRevision = null } = {}) {
      requireKind(kind)
      if (!document || typeof document.scheduleKey !== 'string' || !document.scheduleKey) {
        throw new Error('A document scheduleKey is required.')
      }
      const collection = await collectionFor(kind)
      const mongoDocument = toMongoDocument(document)
      if (expectedRevision === null || expectedRevision === undefined) {
        try {
          await collection.insertOne(mongoDocument)
          return { ok: true }
        } catch (error) {
          if (isDuplicateKeyError(error)) return { ok: false, conflict: true }
          throw error
        }
      }
      const result = await collection.replaceOne(
        { scheduleKey: mongoDocument.scheduleKey, revision: Number(expectedRevision) },
        mongoDocument,
        { upsert: false }
      )
      if (result.matchedCount === 1) return { ok: true }
      return { ok: false, conflict: true }
    },

    async setPublished(kind, scheduleKey, patch, { expectedRevision = null } = {}) {
      requireKind(kind)
      if (expectedRevision === null || expectedRevision === undefined) {
        throw new Error('expectedRevision is required to change published state.')
      }
      const collection = await collectionFor(kind)
      const publishedAt =
        patch.publishedAt === null || patch.publishedAt === undefined
          ? null
          : new Date(patch.publishedAt)
      if (publishedAt && Number.isNaN(publishedAt.getTime())) {
        throw new Error('publishedAt is not a valid date.')
      }
      const result = await collection.updateOne(
        { scheduleKey, revision: Number(expectedRevision) },
        {
          $set: {
            isPublished: Boolean(patch.isPublished),
            revision: Number(patch.revision),
            publishedAt
          }
        },
        { upsert: false }
      )
      if (result.matchedCount === 1) return { ok: true }
      return { ok: false, conflict: true }
    },

    async listKeys(kind) {
      requireKind(kind)
      const collection = await collectionFor(kind)
      const documents = await collection
        .find({}, { projection: META_PROJECTION })
        .sort({ scheduleKey: 1 })
        .toArray()
      return documents.map(normalizeMeta)
    },

    async close() {
      if (client) {
        try {
          await client.close()
        } finally {
          client = null
          connected = false
        }
      }
    }
  }
}

/** Test a MongoDB connection with a ping. Never returns credentials. */
export async function testMongoConnection(
  profile,
  { clientFactory, serverSelectionTimeoutMS = 5000 } = {}
) {
  const uri = typeof profile?.connectionString === 'string' ? profile.connectionString.trim() : ''
  const dbName = typeof profile?.database === 'string' ? profile.database.trim() : ''
  if (!uri) throw new Error('A MongoDB connection string is required.')
  if (!dbName) throw new Error('A MongoDB database name is required.')
  const started = Date.now()
  let client
  try {
    client = makeClient(uri, { serverSelectionTimeoutMS }, clientFactory)
    await client.connect()
    await client.db(dbName).command({ ping: 1 })
    return {
      environment: profile.environment ?? null,
      database: dbName,
      ok: true,
      latency_ms: Date.now() - started
    }
  } catch (error) {
    throw new Error(`Connection failed: ${sanitizeStoreError(error)}`)
  } finally {
    if (client) {
      try {
        await client.close()
      } catch {
        // closing after a failed connect must not hide the original error
      }
    }
  }
}
